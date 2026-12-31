import { RELAY_BATCH_SCHEMA } from "../protocol/canonical";
import {
  TELEMETRY_VERSION,
  resolveAuthToken,
  type RelayConfig,
} from "../protocol/config";
import { httpGet, httpPost } from "../protocol/http-client";
import { getSpoolSummary, type SpoolSummary } from "./spool";

export interface DoctorCheck {
  name: string;
  status: "pass" | "warn" | "fail" | "info";
  detail: string;
}

export const SPOOL_BACKLOG_FAIL_PENDING = 100;
export const SPOOL_BACKLOG_FAIL_AGE_SECONDS = 300;
export const SPOOL_STALE_WARN_AGE_SECONDS = 300;

function isOldEnough(age: number | null, threshold: number): boolean {
  return age !== null && age >= threshold;
}

function spoolCheckStatus(summary: SpoolSummary): DoctorCheck["status"] {
  const hasActiveFailure =
    summary.pending > 0 && summary.lastErrorClass.length > 0;
  if (
    hasActiveFailure &&
    (summary.pending >= SPOOL_BACKLOG_FAIL_PENDING ||
      isOldEnough(summary.oldestPendingSeconds, SPOOL_BACKLOG_FAIL_AGE_SECONDS))
  ) {
    return "fail";
  }
  const stale =
    summary.pending > 0 &&
    isOldEnough(summary.oldestPendingSeconds, SPOOL_STALE_WARN_AGE_SECONDS);
  if (hasActiveFailure || summary.rejected > 0 || stale) {
    return "warn";
  }
  return "pass";
}

function formatSpoolDetail(summary: SpoolSummary): string {
  const ageSuffix =
    summary.pending > 0 && summary.oldestPendingSeconds !== null
      ? `, oldest_pending=${summary.oldestPendingSeconds}s`
      : "";
  const errSuffix = summary.lastErrorClass
    ? `, last_error=${summary.lastErrorClass}`
    : "";
  return `${summary.pending} pending (${summary.pendingBytes}B)${ageSuffix}, ${summary.rejected} rejected${errSuffix}`;
}

export function checkSpool(config: RelayConfig, nowMs?: number): DoctorCheck {
  const summary = getSpoolSummary(config.stateDir, nowMs);
  return {
    name: "spool",
    status: spoolCheckStatus(summary),
    detail: formatSpoolDetail(summary),
  };
}

function parseJsonObject(buf: Buffer): Record<string, unknown> | null {
  try {
    const parsed: unknown = JSON.parse(buf.toString("utf8"));
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

interface ParsedGatewayHealth {
  statusText: string;
  upstreamStatus: string;
  consecutiveErrors: number;
  lastError: string;
}

function strOf(doc: Record<string, unknown> | null, key: string): string {
  const val = doc?.[key];
  return typeof val === "string" ? val : "";
}

function parseGatewayHealth(body: Buffer): ParsedGatewayHealth {
  const doc = parseJsonObject(body);
  const rawErrors = doc?.["consecutive_upstream_errors"];
  return {
    statusText: strOf(doc, "status"),
    upstreamStatus: strOf(doc, "upstream_status"),
    consecutiveErrors: typeof rawErrors === "number" ? rawErrors : 0,
    lastError: strOf(doc, "last_upstream_error"),
  };
}

function isHealthDegraded(
  httpStatus: number,
  info: ParsedGatewayHealth,
): boolean {
  return (
    httpStatus >= 500 ||
    info.statusText === "degraded" ||
    info.upstreamStatus === "unhealthy" ||
    info.consecutiveErrors > 0
  );
}

function degradedDetail(
  healthUrl: string,
  httpStatus: number,
  info: ParsedGatewayHealth,
): string {
  const parts = [`${healthUrl} -> HTTP ${httpStatus}`];
  if (info.statusText) parts.push(`status=${info.statusText}`);
  if (info.upstreamStatus) parts.push(`upstream_status=${info.upstreamStatus}`);
  if (info.consecutiveErrors > 0) {
    parts.push(`consecutive_upstream_errors=${info.consecutiveErrors}`);
  }
  if (info.lastError) parts.push(`last_error=${info.lastError}`);
  return parts.join(", ");
}

function evaluateGatewayHealth(params: {
  healthUrl: string;
  probeUrl: string;
  probeStatus: number;
  httpStatus: number;
  body: Buffer;
}): DoctorCheck {
  const info = parseGatewayHealth(params.body);
  if (isHealthDegraded(params.httpStatus, info)) {
    const detail = degradedDetail(params.healthUrl, params.httpStatus, info);
    return {
      name: "upstream",
      status: "fail",
      detail: `${params.probeUrl} -> HTTP ${params.probeStatus}, but ${detail}`,
    };
  }
  if (params.httpStatus >= 200 && params.httpStatus < 300) {
    const suffix = info.upstreamStatus
      ? ` (gateway upstream_status=${info.upstreamStatus})`
      : "";
    return {
      name: "upstream",
      status: "pass",
      detail: `${params.probeUrl} -> HTTP ${params.probeStatus}${suffix}`,
    };
  }
  return {
    name: "upstream",
    status: "warn",
    detail: `${params.probeUrl} -> HTTP ${params.probeStatus}, but ${params.healthUrl} -> HTTP ${params.httpStatus}`,
  };
}

async function checkGatewayHealth(
  config: RelayConfig,
  base: string,
  probeUrl: string,
  probeStatus: number,
): Promise<DoctorCheck> {
  const healthUrl = `${base}/healthz`;
  try {
    const healthResp = await httpGet(healthUrl, {
      timeoutMs: Math.min(config.httpTimeoutMs, 3000),
      tls: config.tls,
    });
    return evaluateGatewayHealth({
      healthUrl,
      probeUrl,
      probeStatus,
      httpStatus: healthResp.status,
      body: healthResp.body,
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return {
      name: "upstream",
      status: "fail",
      detail: `${probeUrl} -> HTTP ${probeStatus}, but ${healthUrl} unreachable (${msg})`,
    };
  }
}

export async function checkUpstream(config: RelayConfig): Promise<DoctorCheck> {
  const base = config.endpoint
    .replace(/\/v1\/(?:events|logs|traces|metrics)$/, "")
    .replace(/\/+$/, "");
  const token = resolveAuthToken(config);
  const headers: Record<string, string> = {};
  if (token) headers["Authorization"] = `Bearer ${token}`;

  const probeUrl =
    config.mode === "gateway" ? `${base}/v1/events` : `${base}/v1/logs`;
  const probeBody =
    config.mode === "gateway"
      ? Buffer.from(
          JSON.stringify({
            schema: RELAY_BATCH_SCHEMA,
            host_id: config.hostId,
            relay_version: TELEMETRY_VERSION,
            items: [],
          }),
          "utf8",
        )
      : Buffer.from("{}", "utf8");
  try {
    const resp = await httpPost({
      url: probeUrl,
      body: probeBody,
      contentType: "application/json",
      headers,
      timeoutMs: Math.min(config.httpTimeoutMs, 3000),
      tls: config.tls,
    });
    if (resp.status >= 200 && resp.status < 300) {
      if (config.mode === "gateway") {
        return checkGatewayHealth(config, base, probeUrl, resp.status);
      }
      return {
        name: "upstream",
        status: "pass",
        detail: `${probeUrl} -> HTTP ${resp.status}`,
      };
    }
    return {
      name: "upstream",
      status: "fail",
      detail: `${probeUrl} -> HTTP ${resp.status}`,
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return {
      name: "upstream",
      status: "fail",
      detail: `${probeUrl} unreachable (${msg})`,
    };
  }
}
