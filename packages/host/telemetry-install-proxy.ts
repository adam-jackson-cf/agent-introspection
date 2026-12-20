import { readFileSync } from "node:fs";
import { readTable, updateTable } from "../core/config-writers";
import { parseToml } from "../core/toml";
import { resolveRelayConfigPath } from "./telemetry-install-config";
import {
  DEFAULT_PROXY_LISTEN,
  isRegularFile,
  writeManagedFile,
  type ManagedFileResult,
} from "./telemetry-install-types";

export interface ExistingRelayConfig {
  readonly mode: string | null;
  readonly endpoint: string | null;
  readonly proxyEnabled: boolean;
  readonly proxyEndpoint: string | null;
  readonly proxyUpstream: string | null;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function formatProxyEndpoint(rawListen: unknown): string {
  const trimmed = typeof rawListen === "string" ? rawListen.trim() : "";
  const listen = (trimmed || DEFAULT_PROXY_LISTEN).replace(/\/+$/, "");
  return /^https?:\/\//i.test(listen) ? listen : `http://${listen}`;
}

function trimmedUrlField(
  table: Readonly<Record<string, unknown>> | null,
  key: string,
): string | null {
  const raw = table?.[key];
  const cleaned = typeof raw === "string" ? raw.trim().replace(/\/+$/, "") : "";
  return cleaned || null;
}

/**
 * Inspect an existing `relay.toml` so `harness configure` preserves active
 * gateway / local OTLP-proxy settings instead of resetting them to `:4318`.
 */
export function readExistingRelayConfig(
  configPath: string,
): ExistingRelayConfig | null {
  if (!isRegularFile(configPath)) return null;
  try {
    const relay = asRecord(
      parseToml(readFileSync(configPath, "utf8"))["relay"],
    );
    if (!relay) return null;
    const mode = typeof relay["mode"] === "string" ? relay["mode"] : null;
    const endpoint = trimmedUrlField(relay, "endpoint");
    const proxy = asRecord(relay["otlp_proxy"]);
    const proxyEnabled = proxy?.["enabled"] === true;
    const proxyEndpoint = proxyEnabled
      ? formatProxyEndpoint(proxy["listen"])
      : null;
    const proxyUpstream = trimmedUrlField(proxy, "upstream");
    return { mode, endpoint, proxyEnabled, proxyEndpoint, proxyUpstream };
  } catch {
    return null;
  }
}

export function resolveEffectiveHarnessEndpoint(
  collectorOtlpEndpoint: string | null | undefined,
  home: string,
  env?: Readonly<Record<string, string | undefined>> | null,
): string | null | undefined {
  const existing = readExistingRelayConfig(resolveRelayConfigPath(home, env));
  if (existing?.proxyEndpoint) return existing.proxyEndpoint;
  return collectorOtlpEndpoint;
}

export function shouldPreserveRelayConfig(
  configPath: string,
  mode: string | undefined,
): boolean {
  if (mode != null) return false;
  const existing = readExistingRelayConfig(configPath);
  return (
    existing !== null && (existing.mode === "gateway" || existing.proxyEnabled)
  );
}

const SIGNAL_ENDPOINTS = [
  ["OTEL_EXPORTER_OTLP_LOGS_ENDPOINT", "/v1/logs"],
  ["OTEL_EXPORTER_OTLP_TRACES_ENDPOINT", "/v1/traces"],
  ["OTEL_EXPORTER_OTLP_METRICS_ENDPOINT", "/v1/metrics"],
] as const;

const SIGNAL_PROTOCOLS = [
  "OTEL_EXPORTER_OTLP_LOGS_PROTOCOL",
  "OTEL_EXPORTER_OTLP_TRACES_PROTOCOL",
  "OTEL_EXPORTER_OTLP_METRICS_PROTOCOL",
] as const;

function applyExistingSignalEndpoints(
  existing: Readonly<Record<string, unknown>>,
  base: string,
  values: Record<string, unknown>,
): void {
  for (const [key, suffix] of SIGNAL_ENDPOINTS) {
    if (Object.hasOwn(existing, key)) values[key] = `${base}${suffix}`;
  }
}

export function wireClaudeProxyEndpoint(
  settingsPath: string,
  proxyListen: string,
  options?: { dryRun?: boolean | undefined },
): ManagedFileResult {
  const before = isRegularFile(settingsPath)
    ? readFileSync(settingsPath, "utf8")
    : "{}\n";
  const existing = before ? readTable(before, "json", "env") : {};
  const base = `http://${proxyListen}`;
  const values: Record<string, unknown> = {
    OTEL_EXPORTER_OTLP_ENDPOINT: base,
    OTEL_EXPORTER_OTLP_PROTOCOL: "http/protobuf",
  };
  applyExistingSignalEndpoints(existing, base, values);
  for (const key of SIGNAL_PROTOCOLS) {
    if (Object.hasOwn(existing, key)) values[key] = "http/protobuf";
  }
  return writeManagedFile(
    settingsPath,
    updateTable(before, "json", "env", values).text,
    0o600,
    { dryRun: options?.dryRun },
  );
}

export function wireOmpProxyEndpoint(
  ompEnvPath: string,
  proxyListen: string,
  options?: {
    configPath?: string | null | undefined;
    dryRun?: boolean | undefined;
  },
): ManagedFileResult {
  const before = isRegularFile(ompEnvPath)
    ? readFileSync(ompEnvPath, "utf8")
    : "";
  const existing = before ? readTable(before, "dotenv", "") : {};
  const base = `http://${proxyListen}`;
  const values: Record<string, unknown> = { OTEL_EXPORTER_OTLP_ENDPOINT: base };
  if (options?.configPath) {
    values["AGENT_INTROSPECTION_RELAY_CONFIG"] = options.configPath;
  }
  applyExistingSignalEndpoints(existing, base, values);
  return writeManagedFile(
    ompEnvPath,
    updateTable(before, "dotenv", "", values).text,
    0o600,
    { dryRun: options?.dryRun },
  );
}

export function wireCodexProxyEndpoint(
  codexConfigPath: string,
  proxyListen: string,
  options?: { dryRun?: boolean | undefined },
): ManagedFileResult {
  const before = isRegularFile(codexConfigPath)
    ? readFileSync(codexConfigPath, "utf8")
    : "";
  const base = `http://${proxyListen}`;
  const update = updateTable(before, "toml", "otel", {
    exporter: {
      "otlp-http": { endpoint: `${base}/v1/logs`, protocol: "binary" },
    },
    trace_exporter: {
      "otlp-http": { endpoint: `${base}/v1/traces`, protocol: "binary" },
    },
    metrics_exporter: {
      "otlp-http": { endpoint: `${base}/v1/metrics`, protocol: "binary" },
    },
  });
  return writeManagedFile(codexConfigPath, update.text, 0o600, {
    dryRun: options?.dryRun,
  });
}
