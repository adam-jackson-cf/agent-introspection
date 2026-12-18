/**
 * OTLP proxy endpoint configuration writers for Claude Code, OMP, and Codex.
 * Ported from `src/agent_introspection/host/telemetry_install.py`.
 */

import { readFileSync } from "node:fs";
import { readTable, updateTable } from "../core/config-writers";
import {
  isRegularFile,
  writeManagedFile,
  type ManagedFileResult,
} from "./telemetry-install-types";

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
