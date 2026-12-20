import type { CanonicalEvent } from "../protocol/canonical";
import {
  TELEMETRY_VERSION,
  redactCoreSecrets,
  redactHomePaths,
  type TlsConfig,
} from "../protocol/config";
import { HttpTransportError, type HttpPoster } from "../protocol/http-client";
import { hasProtobufPartialRejections } from "../protocol/otlp-proto";
import { buildCanonicalV1Otlp } from "./enrich";

export interface GatewayCounters {
  requestsTotal: number;
  eventsAccepted: number;
  eventsQuarantined: number;
  fieldsScrubbed: number;
  canonicalEmitted: number;
  driftWarnings: number;
  upstreamErrors: number;
  authRejected: number;
}

export interface GatewayUpstreamHealth {
  consecutiveErrors: number;
  lastOkAt: string | null;
  lastErrorAt: string | null;
  lastError: string | null;
}

export interface UpstreamErrorLogger {
  logError: (line: string) => void;
  intervalMs: number;
  lastLoggedAtMs: number;
}

export function sanitizeLogText(raw: string): string {
  return redactHomePaths(redactCoreSecrets(raw, true))
    .replace(/[\r\n\t]+/g, " ")
    .trim()
    .slice(0, 300);
}

export function formatUpstreamError(err: unknown): string {
  if (err instanceof HttpTransportError) {
    const clean = sanitizeLogText(err.message);
    return clean ? `${err.code}: ${clean}` : err.code;
  }
  if (err instanceof Error) {
    const code = (err as NodeJS.ErrnoException).code;
    const prefix = code ? `${err.name}[${code}]` : err.name || "Error";
    const clean = sanitizeLogText(err.message);
    return clean ? `${prefix}: ${clean}` : prefix;
  }
  return sanitizeLogText(String(err)) || "unknown_error";
}

function hasJsonPartialRejections(body: Buffer): boolean {
  try {
    const doc = JSON.parse(body.toString("utf8")) as Record<string, unknown>;
    const ps = doc?.["partialSuccess"];
    if (!ps || typeof ps !== "object" || Array.isArray(ps)) return false;
    const obj = ps as Record<string, unknown>;
    for (const key of [
      "rejectedLogRecords",
      "rejectedSpans",
      "rejectedDataPoints",
    ]) {
      const val = Number(obj[key] ?? 0);
      if (Number.isFinite(val) && val > 0) return true;
    }
    return false;
  } catch {
    return false;
  }
}

export function hasOtlpPartialRejections(
  body: Buffer,
  contentType: string,
): boolean {
  if (body.length === 0) return false;
  if (contentType.toLowerCase().includes("protobuf")) {
    return hasProtobufPartialRejections(body);
  }
  return hasJsonPartialRejections(body);
}

export function recordUpstreamOk(
  health: GatewayUpstreamHealth,
  logger: UpstreamErrorLogger,
  url: string,
): void {
  const prevErrors = health.consecutiveErrors;
  health.consecutiveErrors = 0;
  health.lastOkAt = new Date().toISOString();
  health.lastError = null;
  if (prevErrors > 0) {
    logger.lastLoggedAtMs = 0;
    logger.logError(
      `${health.lastOkAt} upstream recovered url=${sanitizeLogText(url)} after_consecutive_errors=${prevErrors}`,
    );
  }
}

export function recordUpstreamError(
  counters: GatewayCounters,
  health: GatewayUpstreamHealth,
  logger: UpstreamErrorLogger,
  url: string,
  reason: string,
): void {
  const nowMs = Date.now();
  const nowIso = new Date(nowMs).toISOString();
  const cleanReason = sanitizeLogText(reason) || "unknown_error";
  counters.upstreamErrors += 1;
  health.consecutiveErrors += 1;
  health.lastErrorAt = nowIso;
  health.lastError = cleanReason;
  const shouldLog =
    health.consecutiveErrors === 1 ||
    nowMs - logger.lastLoggedAtMs >= logger.intervalMs;
  if (shouldLog) {
    logger.lastLoggedAtMs = nowMs;
    logger.logError(
      `${nowIso} upstream_error url=${sanitizeLogText(url)} consecutive_errors=${health.consecutiveErrors} total_errors=${counters.upstreamErrors} reason=${cleanReason}`,
    );
  }
}

export async function forwardPayloads(params: {
  baseUrl: string;
  signal: "logs" | "traces" | "metrics";
  payloads: Array<{ body: Buffer; contentType: string }>;
  poster: HttpPoster;
  timeoutMs: number;
  tls?: TlsConfig;
  counters: GatewayCounters;
  upstreamHealth: GatewayUpstreamHealth;
  errorLogger: UpstreamErrorLogger;
}): Promise<boolean> {
  const url = `${params.baseUrl.replace(/\/+$/, "")}/v1/${params.signal}`;
  for (const item of params.payloads) {
    try {
      const resp = await params.poster({
        url,
        body: item.body,
        contentType: item.contentType,
        gzip: false,
        timeoutMs: params.timeoutMs,
        ...(params.tls ? { tls: params.tls } : {}),
      });
      if (resp.status < 200 || resp.status >= 300) {
        recordUpstreamError(
          params.counters,
          params.upstreamHealth,
          params.errorLogger,
          url,
          `HTTP ${resp.status}`,
        );
        return false;
      }
      if (
        hasOtlpPartialRejections(
          resp.body,
          String(resp.headers["content-type"] ?? ""),
        )
      ) {
        recordUpstreamError(
          params.counters,
          params.upstreamHealth,
          params.errorLogger,
          url,
          `HTTP ${resp.status} partial_success_rejected`,
        );
        return false;
      }
      recordUpstreamOk(params.upstreamHealth, params.errorLogger, url);
    } catch (err) {
      recordUpstreamError(
        params.counters,
        params.upstreamHealth,
        params.errorLogger,
        url,
        formatUpstreamError(err),
      );
      return false;
    }
  }
  return true;
}

export async function emitCanonicalIfEnabled(params: {
  signozCollectorUrl: string;
  emitCanonicalV1: boolean;
  upstreamTimeoutMs: number;
  tls?: TlsConfig;
  events: CanonicalEvent[];
  poster: HttpPoster;
  counters: GatewayCounters;
  upstreamHealth: GatewayUpstreamHealth;
  errorLogger: UpstreamErrorLogger;
}): Promise<boolean> {
  if (!params.emitCanonicalV1 || params.events.length === 0) return true;
  const body = buildCanonicalV1Otlp(params.events);
  const ok = await forwardPayloads({
    baseUrl: params.signozCollectorUrl,
    signal: "logs",
    payloads: [{ body, contentType: "application/json" }],
    poster: params.poster,
    timeoutMs: params.upstreamTimeoutMs,
    ...(params.tls ? { tls: params.tls } : {}),
    counters: params.counters,
    upstreamHealth: params.upstreamHealth,
    errorLogger: params.errorLogger,
  });
  if (ok) params.counters.canonicalEmitted += params.events.length;
  return ok;
}

export function buildHealthResponse(params: {
  startedAt: number;
  signozCollectorUrl: string;
  counters: GatewayCounters;
  upstreamHealth: GatewayUpstreamHealth;
  recentDriftWarnings: string[];
}): { status: number; body: Record<string, unknown> } {
  const degraded = params.upstreamHealth.consecutiveErrors > 0;
  const upstreamStatus = degraded
    ? "unhealthy"
    : params.upstreamHealth.lastOkAt
      ? "ok"
      : "idle";
  return {
    status: degraded ? 503 : 200,
    body: {
      status: degraded ? "degraded" : "ok",
      upstream_status: upstreamStatus,
      service: "agent-introspection-gateway",
      version: TELEMETRY_VERSION,
      uptime_seconds: Math.floor((Date.now() - params.startedAt) / 1000),
      signoz_collector: params.signozCollectorUrl,
      consecutive_upstream_errors: params.upstreamHealth.consecutiveErrors,
      last_upstream_ok_at: params.upstreamHealth.lastOkAt,
      last_upstream_error_at: params.upstreamHealth.lastErrorAt,
      last_upstream_error: params.upstreamHealth.lastError,
      counters: params.counters,
      recent_drift_warnings: params.recentDriftWarnings.slice(-10),
    },
  };
}
