#!/usr/bin/env node
/**
 * Telemetry Gateway (`agent-introspection-gateway`) — Anti-Corruption Layer in
 * front of SigNoz OTel Collector.
 *
 * Endpoints:
 *   GET  /healthz      — service health & telemetry counters
 *   POST /v1/events    — batched relay hook/agy/spool payloads from `relay.mjs`
 *   POST /v1/logs      — native or proxy-scrubbed OTLP logs (JSON/Protobuf/gzip)
 *   POST /v1/traces    — native or proxy-scrubbed OTLP traces (JSON/Protobuf/gzip)
 *   POST /v1/metrics   — OTLP metrics pass-through
 */

import { timingSafeEqual } from "node:crypto";
import { readFileSync } from "node:fs";
import * as http from "node:http";
import { gunzipSync } from "node:zlib";
import {
  RELAY_BATCH_SCHEMA,
  type CanonicalEvent,
  type RelaySpoolItem,
} from "../protocol/canonical";
import {
  TELEMETRY_VERSION,
  parseListenAddress,
  type TlsConfig,
} from "../protocol/config";
import { httpPost, type HttpPoster } from "../protocol/http-client";
import { hasProtobufPartialRejections } from "../protocol/otlp-proto";
import {
  buildCanonicalV1Otlp,
  processRelayBatch,
  processIncomingOtlpLogs,
  processIncomingOtlpMetrics,
  processIncomingOtlpTraces,
} from "./enrich";

const MAX_BODY_BYTES = 24 * 1024 * 1024;

export interface GatewayServerConfig {
  listen: string;
  signozCollectorUrl: string;
  authTokens: string[];
  promptExport: boolean;
  emitCanonicalV1: boolean;
  upstreamTimeoutMs: number;
  tls?: TlsConfig;
}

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
}

export interface RunningGatewayServer {
  server: http.Server;
  url: string;
  counters: GatewayCounters;
  upstreamHealth: GatewayUpstreamHealth;
  recentDriftWarnings: string[];
  close(): Promise<void>;
}

function sendJson(
  res: http.ServerResponse,
  status: number,
  body: Record<string, unknown>,
): void {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    "Content-Type": "application/json",
    "Content-Length": Buffer.byteLength(payload),
  });
  res.end(payload);
}

function readBoundedBody(
  req: http.IncomingMessage,
  maxBytes: number,
): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let total = 0;
    req.on("data", (chunk: Buffer) => {
      total += chunk.length;
      if (total > maxBytes) {
        req.destroy(new Error("request body too large"));
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => resolve(Buffer.concat(chunks)));
    req.on("error", reject);
  });
}

function constantTimeTokenMatch(candidate: string, allowed: string[]): boolean {
  if (allowed.length === 0) return true;
  const candBuf = Buffer.from(candidate, "utf8");
  let matched = false;
  for (const token of allowed) {
    const tokBuf = Buffer.from(token, "utf8");
    if (candBuf.length === tokBuf.length && timingSafeEqual(candBuf, tokBuf)) {
      matched = true;
    }
  }
  return matched;
}

function checkBearerAuth(
  req: http.IncomingMessage,
  authTokens: string[],
): boolean {
  if (authTokens.length === 0) return true;
  const header = String(req.headers["authorization"] ?? "").trim();
  if (!header.toLowerCase().startsWith("bearer ")) return false;
  const candidate = header.slice(7).trim();
  return candidate.length > 0 && constantTimeTokenMatch(candidate, authTokens);
}

function decodeGzipIfNeeded(raw: Buffer, encoding: string): Buffer {
  if (!encoding.toLowerCase().includes("gzip")) return raw;
  try {
    return gunzipSync(raw, { maxOutputLength: MAX_BODY_BYTES });
  } catch (err) {
    const code = (err as NodeJS.ErrnoException)?.code;
    if (err instanceof RangeError || code === "ERR_BUFFER_TOO_LARGE") {
      throw new Error("request body too large", { cause: err });
    }
    throw err;
  }
}

function recordDrift(
  recent: string[],
  warnings: string[],
  counters: GatewayCounters,
): void {
  for (const w of warnings) {
    counters.driftWarnings += 1;
    if (recent.length >= 100) recent.shift();
    recent.push(w);
  }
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

function hasOtlpPartialRejections(body: Buffer, contentType: string): boolean {
  if (body.length === 0) return false;
  if (contentType.toLowerCase().includes("protobuf")) {
    return hasProtobufPartialRejections(body);
  }
  return hasJsonPartialRejections(body);
}

function recordUpstreamOk(health: GatewayUpstreamHealth): void {
  health.consecutiveErrors = 0;
  health.lastOkAt = new Date().toISOString();
}

function recordUpstreamError(
  counters: GatewayCounters,
  health: GatewayUpstreamHealth,
): void {
  counters.upstreamErrors += 1;
  health.consecutiveErrors += 1;
  health.lastErrorAt = new Date().toISOString();
}

async function forwardPayloads(params: {
  baseUrl: string;
  signal: "logs" | "traces" | "metrics";
  payloads: Array<{ body: Buffer; contentType: string }>;
  poster: HttpPoster;
  timeoutMs: number;
  tls?: TlsConfig;
  counters: GatewayCounters;
  upstreamHealth: GatewayUpstreamHealth;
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
      if (
        resp.status < 200 ||
        resp.status >= 300 ||
        hasOtlpPartialRejections(
          resp.body,
          String(resp.headers["content-type"] ?? ""),
        )
      ) {
        recordUpstreamError(params.counters, params.upstreamHealth);
        return false;
      }
      recordUpstreamOk(params.upstreamHealth);
    } catch {
      recordUpstreamError(params.counters, params.upstreamHealth);
      return false;
    }
  }
  return true;
}

async function emitCanonicalIfEnabled(params: {
  config: GatewayServerConfig;
  events: CanonicalEvent[];
  poster: HttpPoster;
  counters: GatewayCounters;
  upstreamHealth: GatewayUpstreamHealth;
}): Promise<boolean> {
  if (!params.config.emitCanonicalV1 || params.events.length === 0) return true;
  const body = buildCanonicalV1Otlp(params.events);
  const ok = await forwardPayloads({
    baseUrl: params.config.signozCollectorUrl,
    signal: "logs",
    payloads: [{ body, contentType: "application/json" }],
    poster: params.poster,
    timeoutMs: params.config.upstreamTimeoutMs,
    ...(params.config.tls ? { tls: params.config.tls } : {}),
    counters: params.counters,
    upstreamHealth: params.upstreamHealth,
  });
  if (ok) params.counters.canonicalEmitted += params.events.length;
  return ok;
}

function parseRelayEnvelope(
  body: Buffer,
  headerHost: string,
): { hostId: string; relayVersion: string; items: RelaySpoolItem[] } | null {
  try {
    const doc = JSON.parse(body.toString("utf8")) as Record<string, unknown>;
    if (
      !doc ||
      typeof doc !== "object" ||
      doc["schema"] !== RELAY_BATCH_SCHEMA ||
      !Array.isArray(doc["items"])
    ) {
      return null;
    }
    const hostId =
      (typeof doc["host_id"] === "string" && doc["host_id"]) ||
      headerHost ||
      "unknown";
    const relayVersion =
      typeof doc["relay_version"] === "string"
        ? doc["relay_version"]
        : TELEMETRY_VERSION;
    return { hostId, relayVersion, items: doc["items"] as RelaySpoolItem[] };
  } catch {
    return null;
  }
}

async function forwardAllSignals(params: {
  enriched: ReturnType<typeof processRelayBatch>;
  config: GatewayServerConfig;
  poster: HttpPoster;
  counters: GatewayCounters;
  upstreamHealth: GatewayUpstreamHealth;
}): Promise<boolean> {
  const { config, poster, counters, upstreamHealth, enriched } = params;
  const groups: Array<{
    signal: "logs" | "traces" | "metrics";
    payloads: Array<{ body: Buffer; contentType: string }>;
  }> = [
    { signal: "logs", payloads: enriched.otlpLogsPayloads },
    { signal: "traces", payloads: enriched.otlpTracesPayloads },
    { signal: "metrics", payloads: enriched.otlpMetricsPayloads },
  ];
  for (const group of groups) {
    const ok = await forwardPayloads({
      baseUrl: config.signozCollectorUrl,
      signal: group.signal,
      payloads: group.payloads,
      poster,
      timeoutMs: config.upstreamTimeoutMs,
      ...(config.tls ? { tls: config.tls } : {}),
      counters,
      upstreamHealth,
    });
    if (!ok) return false;
  }
  return true;
}

async function handleRelayRoute(params: {
  body: Buffer;
  headerHost: string;
  config: GatewayServerConfig;
  poster: HttpPoster;
  counters: GatewayCounters;
  upstreamHealth: GatewayUpstreamHealth;
  recentDrift: string[];
}): Promise<{ status: number; payload: Record<string, unknown> }> {
  const parsed = parseRelayEnvelope(params.body, params.headerHost);
  if (!parsed) {
    params.counters.eventsQuarantined += 1;
    return { status: 400, payload: { code: 3, message: "invalid_envelope" } };
  }
  const enriched = processRelayBatch({
    hostId: parsed.hostId,
    relayVersion: parsed.relayVersion,
    items: parsed.items,
    promptExport: params.config.promptExport,
  });
  recordDrift(params.recentDrift, enriched.driftWarnings, params.counters);
  params.counters.fieldsScrubbed += enriched.scrubbedCount;

  const ok = await forwardAllSignals({
    enriched,
    config: params.config,
    poster: params.poster,
    counters: params.counters,
    upstreamHealth: params.upstreamHealth,
  });
  if (!ok) {
    return {
      status: 502,
      payload: { error: "upstream_collector_unavailable" },
    };
  }

  const canonicalOk = await emitCanonicalIfEnabled({
    config: params.config,
    events: enriched.canonicalEvents,
    poster: params.poster,
    counters: params.counters,
    upstreamHealth: params.upstreamHealth,
  });
  if (!canonicalOk) {
    return {
      status: 502,
      payload: { error: "upstream_canonical_unavailable" },
    };
  }
  params.counters.eventsAccepted += parsed.items.length;
  return {
    status: 200,
    payload: {
      accepted: parsed.items.length,
      canonical: enriched.canonicalEvents.length,
      partialSuccess: {},
    },
  };
}

async function handleOtlpRoute(params: {
  signal: "logs" | "traces" | "metrics";
  body: Buffer;
  contentType: string;
  headerHost: string;
  config: GatewayServerConfig;
  poster: HttpPoster;
  counters: GatewayCounters;
  upstreamHealth: GatewayUpstreamHealth;
  recentDrift: string[];
}): Promise<{ status: number; payload: Record<string, unknown> }> {
  let outBody = params.body;
  let canonical: CanonicalEvent[] = [];

  try {
    if (params.signal === "logs") {
      const processed = processIncomingOtlpLogs(
        params.body,
        params.contentType,
        {
          hostId: params.headerHost,
          promptExport: params.config.promptExport,
        },
      );
      outBody = processed.body;
      canonical = processed.canonicalEvents;
      params.counters.fieldsScrubbed += processed.scrubbedCount;
      recordDrift(params.recentDrift, processed.driftWarnings, params.counters);
    } else if (params.signal === "traces") {
      const processed = processIncomingOtlpTraces(
        params.body,
        params.contentType,
        {
          hostId: params.headerHost,
          promptExport: params.config.promptExport,
        },
      );
      outBody = processed.body;
      canonical = processed.canonicalEvents;
      params.counters.fieldsScrubbed += processed.scrubbedCount;
      recordDrift(params.recentDrift, processed.driftWarnings, params.counters);
    } else if (params.signal === "metrics") {
      const processed = processIncomingOtlpMetrics(
        params.body,
        params.contentType,
        {
          hostId: params.headerHost,
          promptExport: params.config.promptExport,
        },
      );
      outBody = processed.body;
      params.counters.fieldsScrubbed += processed.scrubbedCount;
    }
  } catch {
    params.counters.eventsQuarantined += 1;
    return {
      status: 400,
      payload: { code: 3, message: "invalid_otlp_payload" },
    };
  }

  const ok = await forwardPayloads({
    baseUrl: params.config.signozCollectorUrl,
    signal: params.signal,
    payloads: [{ body: outBody, contentType: params.contentType }],
    poster: params.poster,
    timeoutMs: params.config.upstreamTimeoutMs,
    ...(params.config.tls ? { tls: params.config.tls } : {}),
    counters: params.counters,
    upstreamHealth: params.upstreamHealth,
  });
  if (!ok) {
    return {
      status: 502,
      payload: { error: "upstream_collector_unavailable" },
    };
  }

  const canonicalOk = await emitCanonicalIfEnabled({
    config: params.config,
    events: canonical,
    poster: params.poster,
    counters: params.counters,
    upstreamHealth: params.upstreamHealth,
  });
  if (!canonicalOk) {
    return {
      status: 502,
      payload: { error: "upstream_canonical_unavailable" },
    };
  }
  params.counters.eventsAccepted += 1;
  return { status: 200, payload: { partialSuccess: {} } };
}

function signalForPath(pathname: string): "logs" | "traces" | "metrics" | null {
  if (pathname === "/v1/logs") return "logs";
  if (pathname === "/v1/traces") return "traces";
  return pathname === "/v1/metrics" ? "metrics" : null;
}

async function decodeRequestBody(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  counters: GatewayCounters,
): Promise<Buffer | null> {
  try {
    const rawBody = await readBoundedBody(req, MAX_BODY_BYTES);
    return decodeGzipIfNeeded(
      rawBody,
      String(req.headers["content-encoding"] ?? ""),
    );
  } catch (err) {
    const isTooLarge =
      err instanceof Error && err.message === "request body too large";
    if (!isTooLarge) counters.eventsQuarantined += 1;
    sendJson(res, isTooLarge ? 413 : 400, {
      code: 3,
      message: isTooLarge ? "payload_too_large" : "invalid_body",
    });
    return null;
  }
}

async function handlePostRequest(params: {
  req: http.IncomingMessage;
  res: http.ServerResponse;
  pathname: string;
  config: GatewayServerConfig;
  poster: HttpPoster;
  counters: GatewayCounters;
  upstreamHealth: GatewayUpstreamHealth;
  recentDrift: string[];
}): Promise<void> {
  const {
    req,
    res,
    pathname,
    config,
    poster,
    counters,
    upstreamHealth,
    recentDrift,
  } = params;
  if (!checkBearerAuth(req, config.authTokens)) {
    counters.authRejected += 1;
    sendJson(res, 401, { error: "unauthorized" });
    return;
  }
  counters.requestsTotal += 1;
  const decoded = await decodeRequestBody(req, res, counters);
  if (!decoded) return;

  const headerHost = String(req.headers["x-introspection-host"] ?? "").trim();
  if (pathname === "/v1/events") {
    const result = await handleRelayRoute({
      body: decoded,
      headerHost,
      config,
      poster,
      counters,
      upstreamHealth,
      recentDrift,
    });
    sendJson(res, result.status, result.payload);
    return;
  }

  const signal = signalForPath(pathname);
  if (!signal) {
    sendJson(res, 404, { error: "not_found" });
    return;
  }
  const contentType = String(req.headers["content-type"] ?? "application/json");
  const result = await handleOtlpRoute({
    signal,
    body: decoded,
    contentType,
    headerHost,
    config,
    poster,
    counters,
    upstreamHealth,
    recentDrift,
  });
  if (result.status === 200 && contentType.toLowerCase().includes("protobuf")) {
    res.writeHead(200, {
      "Content-Type": "application/x-protobuf",
      "Content-Length": 0,
    });
    res.end();
    return;
  }
  sendJson(res, result.status, result.payload);
}

function buildHealthResponse(params: {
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
      counters: params.counters,
      recent_drift_warnings: params.recentDriftWarnings.slice(-10),
    },
  };
}

export async function startGatewayServer(
  config: GatewayServerConfig,
  options: { poster?: HttpPoster } = {},
): Promise<RunningGatewayServer> {
  const { host, port } = parseListenAddress(config.listen);
  const poster = options.poster ?? httpPost;
  const startedAt = Date.now();
  const counters: GatewayCounters = {
    requestsTotal: 0,
    eventsAccepted: 0,
    eventsQuarantined: 0,
    fieldsScrubbed: 0,
    canonicalEmitted: 0,
    driftWarnings: 0,
    upstreamErrors: 0,
    authRejected: 0,
  };
  const upstreamHealth: GatewayUpstreamHealth = {
    consecutiveErrors: 0,
    lastOkAt: null,
    lastErrorAt: null,
  };
  const recentDriftWarnings: string[] = [];

  const server = http.createServer((req, res) => {
    const pathname = (req.url ?? "/").split("?")[0] ?? "/";
    if (req.method === "GET" && pathname === "/healthz") {
      const health = buildHealthResponse({
        startedAt,
        signozCollectorUrl: config.signozCollectorUrl,
        counters,
        upstreamHealth,
        recentDriftWarnings,
      });
      sendJson(res, health.status, health.body);
      return;
    }
    if (req.method !== "POST") {
      sendJson(res, 405, { error: "method_not_allowed" });
      return;
    }
    handlePostRequest({
      req,
      res,
      pathname,
      config,
      poster,
      counters,
      upstreamHealth,
      recentDrift: recentDriftWarnings,
    }).catch(() => {
      if (!res.headersSent) sendJson(res, 500, { error: "internal_error" });
    });
  });

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, host, () => {
      server.removeListener("error", reject);
      resolve();
    });
  });

  const addr = server.address();
  const actualPort = typeof addr === "object" && addr ? addr.port : port;
  const url = `http://${host.includes(":") ? `[${host}]` : host}:${actualPort}`;
  return {
    server,
    url,
    counters,
    upstreamHealth,
    recentDriftWarnings,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

function parseTokenText(raw: string): string[] {
  return raw
    .split(/[\r\n,]+/)
    .map((t) => t.trim())
    .filter((t) => t.length > 0 && !t.startsWith("#"));
}

function loadTokensFromFile(filePath: string): string[] {
  const tokens = parseTokenText(readFileSync(filePath, "utf8"));
  if (tokens.length === 0) {
    throw new Error(`auth token file contains no valid tokens: ${filePath}`);
  }
  return tokens;
}

function applyCliArg(
  cfg: GatewayServerConfig,
  arg: string,
  next: string | undefined,
): number {
  if (arg === "--listen" && next) {
    cfg.listen = next;
    return 1;
  }
  if (arg === "--upstream" && next) {
    cfg.signozCollectorUrl = next;
    return 1;
  }
  if (arg === "--auth-token-file") {
    if (!next) {
      throw new Error("--auth-token-file requires a path");
    }
    cfg.authTokens.push(...loadTokensFromFile(next));
    return 1;
  }
  if (arg === "--no-prompt-export") cfg.promptExport = false;
  else if (arg === "--no-canonical-v1") cfg.emitCanonicalV1 = false;
  return 0;
}

function loadEnvAuthTokens(env: NodeJS.ProcessEnv): string[] {
  const tokens: string[] = [];
  const rawEnvTokens = env["INTROSPECTION_GATEWAY_AUTH_TOKENS"];
  if (rawEnvTokens !== undefined) {
    const parsed = parseTokenText(rawEnvTokens);
    if (parsed.length === 0) {
      throw new Error(
        "INTROSPECTION_GATEWAY_AUTH_TOKENS contains no valid tokens",
      );
    }
    tokens.push(...parsed);
  }
  const rawEnvFile = env["INTROSPECTION_GATEWAY_AUTH_TOKEN_FILE"];
  if (rawEnvFile !== undefined) {
    const trimmed = rawEnvFile.trim();
    if (!trimmed) {
      throw new Error("INTROSPECTION_GATEWAY_AUTH_TOKEN_FILE is blank");
    }
    tokens.push(...loadTokensFromFile(trimmed));
  }
  return tokens;
}

export function parseServerCli(
  argv: string[],
  env: NodeJS.ProcessEnv = process.env,
): GatewayServerConfig {
  const authTokens = loadEnvAuthTokens(env);
  const cfg: GatewayServerConfig = {
    listen: env["INTROSPECTION_GATEWAY_LISTEN"] ?? "127.0.0.1:4320",
    signozCollectorUrl:
      env["INTROSPECTION_GATEWAY_UPSTREAM"] ?? "http://127.0.0.1:4318",
    authTokens,
    promptExport: env["INTROSPECTION_GATEWAY_PROMPT_EXPORT"] !== "0",
    emitCanonicalV1: env["INTROSPECTION_GATEWAY_CANONICAL_V1"] !== "0",
    upstreamTimeoutMs: 5000,
  };
  for (let i = 0; i < argv.length; i += 1) {
    i += applyCliArg(cfg, argv[i]!, argv[i + 1]);
  }
  return cfg;
}

if (import.meta.main) {
  const cfg = parseServerCli(process.argv.slice(2));
  const running = await startGatewayServer(cfg);
  process.stdout.write(
    `${JSON.stringify({ status: "listening", url: running.url, upstream: cfg.signozCollectorUrl })}\n`,
  );
  const shutdown = () => {
    running.close().finally(() => process.exit(0));
  };
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
}
