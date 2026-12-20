import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { isLocalHost } from "../core/config";

const GATEWAY_PLIST_LABEL = "dev.agent-introspection.gateway";
const DEFAULT_GATEWAY_LISTEN = "127.0.0.1:4320";

export interface GatewayHealthEvaluation {
  readonly status: "pass" | "warn" | "fail";
  readonly detail: string;
  readonly fix: string;
  readonly extra: Record<string, unknown>;
}

interface ParsedGatewayHealth {
  readonly status: string;
  readonly upstreamStatus: string;
  readonly signozCollector: string;
  readonly consecutiveErrors: number;
  readonly lastError: string;
  readonly driftWarnings: number;
  readonly eventsQuarantined: number;
  readonly latestDriftWarning: string;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function strField(rec: Record<string, unknown> | null, key: string): string {
  const val = rec?.[key];
  return typeof val === "string" ? val : "";
}

function numField(rec: Record<string, unknown> | null, key: string): number {
  const val = Number(rec?.[key] ?? 0);
  return Number.isFinite(val) ? val : 0;
}

function latestStringEntry(value: unknown): string {
  if (!Array.isArray(value)) return "";
  const items = value.filter((v): v is string => typeof v === "string");
  return items[items.length - 1] ?? "";
}

function normalizeLoopbackUrl(raw: string): string {
  const trimmed = raw.trim().replace(/\/+$/, "");
  const full = /^https?:\/\//i.test(trimmed)
    ? trimmed
    : `http://${trimmed || DEFAULT_GATEWAY_LISTEN}`;
  try {
    const parsed = new URL(full);
    const host = parsed.hostname.replace(/^\[|\]$/g, "");
    if (host === "0.0.0.0" || host === "::" || host === "") {
      parsed.hostname = "127.0.0.1";
    }
    return parsed.origin;
  } catch {
    return `http://${DEFAULT_GATEWAY_LISTEN}`;
  }
}

function readUnitListen(path: string, pattern: RegExp): string | null {
  if (!existsSync(path)) return null;
  try {
    return (
      pattern.exec(readFileSync(path, "utf8"))?.[1]?.trim() ||
      DEFAULT_GATEWAY_LISTEN
    );
  } catch {
    return DEFAULT_GATEWAY_LISTEN;
  }
}

export function resolveLocalGatewayUrl(
  home: string,
  relay: {
    readonly mode: string | null;
    readonly endpoint: string | null;
  } | null,
): string | null {
  const plistListen = readUnitListen(
    join(home, "Library", "LaunchAgents", `${GATEWAY_PLIST_LABEL}.plist`),
    /<string>--listen<\/string>\s*<string>([^<]+)<\/string>/i,
  );
  if (plistListen !== null) return normalizeLoopbackUrl(plistListen);
  const unitListen = readUnitListen(
    join(
      home,
      ".config",
      "systemd",
      "user",
      "agent-introspection-gateway.service",
    ),
    /--listen(?:=|\s+)['"]?([^\s'"]+)['"]?/,
  );
  if (unitListen !== null) return normalizeLoopbackUrl(unitListen);
  if (relay?.mode !== "gateway" || !relay.endpoint) return null;
  const cleaned = relay.endpoint.replace(
    /\/v1\/(?:events|logs|traces|metrics)$/,
    "",
  );
  try {
    const host = new URL(cleaned).hostname.replace(/^\[|\]$/g, "");
    return isLocalHost(host) ? normalizeLoopbackUrl(cleaned) : null;
  } catch {
    return null;
  }
}

function parseJsonRecord(rawText: string): Record<string, unknown> | null {
  try {
    return asRecord(JSON.parse(rawText));
  } catch {
    return null;
  }
}

function parseGatewayHealthBody(rawText: string): ParsedGatewayHealth {
  const doc = parseJsonRecord(rawText);
  const counters = asRecord(doc?.["counters"]);
  return {
    status: strField(doc, "status"),
    upstreamStatus: strField(doc, "upstream_status"),
    signozCollector: strField(doc, "signoz_collector"),
    consecutiveErrors: numField(doc, "consecutive_upstream_errors"),
    lastError: strField(doc, "last_upstream_error"),
    driftWarnings: numField(counters, "driftWarnings"),
    eventsQuarantined: numField(counters, "eventsQuarantined"),
    latestDriftWarning: latestStringEntry(doc?.["recent_drift_warnings"]),
  };
}

function buildGatewayExtra(
  url: string,
  httpStatus: number,
  info: ParsedGatewayHealth,
): Record<string, unknown> {
  return {
    url,
    http_status: httpStatus,
    upstream_status: info.upstreamStatus,
    consecutive_upstream_errors: info.consecutiveErrors,
    ...(info.lastError ? { last_upstream_error: info.lastError } : {}),
    drift_warnings: info.driftWarnings,
    events_quarantined: info.eventsQuarantined,
  };
}

function isGatewayDegraded(
  httpStatus: number,
  info: ParsedGatewayHealth,
): boolean {
  return (
    httpStatus >= 500 ||
    info.status === "degraded" ||
    info.upstreamStatus === "unhealthy" ||
    info.consecutiveErrors > 0
  );
}

function degradedEvaluation(
  url: string,
  httpStatus: number,
  info: ParsedGatewayHealth,
  extra: Record<string, unknown>,
): GatewayHealthEvaluation {
  const parts = [
    `HTTP ${httpStatus}`,
    ...(info.upstreamStatus ? [`upstream_status=${info.upstreamStatus}`] : []),
    `consecutive_upstream_errors=${info.consecutiveErrors}`,
    ...(info.lastError ? [`last_error=${info.lastError}`] : []),
    ...(info.signozCollector ? [`upstream=${info.signozCollector}`] : []),
  ];
  return {
    status: "fail",
    detail: `telemetry gateway at ${url} is degraded (${parts.join(", ")})`,
    fix:
      "check the upstream SigNoz OTel collector and " +
      "~/.local/state/agent-introspection/relay/logs/dev.agent-introspection.gateway.err.log; " +
      "if loopback :4318 resets connections on Docker/OrbStack, restart signoz-otel-collector",
    extra,
  };
}

function warningNotes(info: ParsedGatewayHealth): string[] {
  const notes: string[] = [];
  if (info.eventsQuarantined > 0) {
    notes.push(`${info.eventsQuarantined} quarantined event(s)`);
  }
  if (info.driftWarnings > 0) {
    const sample = info.latestDriftWarning
      ? ` (latest: ${info.latestDriftWarning})`
      : "";
    notes.push(`${info.driftWarnings} drift warning(s)${sample}`);
  }
  return notes;
}

export function evaluateGatewayHealthResponse(
  url: string,
  httpStatus: number,
  rawText: string,
): GatewayHealthEvaluation {
  const info = parseGatewayHealthBody(rawText);
  const extra = buildGatewayExtra(url, httpStatus, info);
  if (isGatewayDegraded(httpStatus, info)) {
    return degradedEvaluation(url, httpStatus, info, extra);
  }
  if (httpStatus < 200 || httpStatus >= 300) {
    return {
      status: "fail",
      detail: `telemetry gateway at ${url}/healthz returned HTTP ${httpStatus}`,
      fix: "check the dev.agent-introspection.gateway service and its logs",
      extra,
    };
  }
  const notes = warningNotes(info);
  const upstreamLabel = info.upstreamStatus || "ok";
  if (notes.length > 0) {
    return {
      status: "warn",
      detail:
        `telemetry gateway at ${url} is ok ` +
        `(upstream_status=${upstreamLabel}), ` +
        `but recorded ${notes.join(" and ")}`,
      fix: "inspect GET /healthz on the gateway for quarantined payloads or unrecognized producer events",
      extra,
    };
  }
  return {
    status: "pass",
    detail: `telemetry gateway at ${url} is ok (upstream_status=${upstreamLabel})`,
    fix: "",
    extra,
  };
}
