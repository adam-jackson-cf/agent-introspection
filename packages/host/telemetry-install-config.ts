/**
 * Relay config resolution, TOML rendering/merging, spool status, and harness path discovery.
 * Ported from `src/agent_introspection/host/telemetry_install.py` and `cli/telemetry.py`.
 */

import { readdirSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { parseToml } from "../core/toml";
import {
  DEFAULT_GATEWAY_LISTEN,
  DEFAULT_PROXY_LISTEN,
  DEFAULT_SIGNOZ_UPSTREAM,
  expandHomePath,
  isDirectory,
  isRegularFile,
  RELAY_CONFIG_REL_PATH,
  RELAY_STATE_REL_PATH,
  safeRealpath,
  writeManagedFile,
  type ManagedFileResult,
  type RelayInstallOptions,
  type RelaySpoolSummary,
} from "./telemetry-install-types";

type EnvMap = Readonly<Record<string, string | undefined>>;

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Resolve `relay.toml` consistently with `telemetry/protocol/config.ts`. */
export function resolveRelayConfigPath(
  home: string,
  env?: EnvMap | null,
): string {
  if (env == null && safeRealpath(home) !== safeRealpath(homedir())) {
    return join(home, RELAY_CONFIG_REL_PATH);
  }
  const environ = env ?? process.env;
  const explicit = (environ["AGENT_INTROSPECTION_RELAY_CONFIG"] ?? "").trim();
  if (explicit) return expandHomePath(explicit);
  const xdgConfig = (environ["XDG_CONFIG_HOME"] ?? "").trim();
  if (xdgConfig) {
    return join(expandHomePath(xdgConfig), "agent-introspection", "relay.toml");
  }
  return join(home, RELAY_CONFIG_REL_PATH);
}

/** Resolve the relay state directory consistently with `telemetry/protocol/config.ts`. */
export function resolveRelayStateDir(
  home?: string | null,
  env?: EnvMap | null,
): string {
  const resolvedHome = home ?? homedir();
  if (env == null && safeRealpath(resolvedHome) !== safeRealpath(homedir())) {
    return join(resolvedHome, RELAY_STATE_REL_PATH);
  }
  const environ = env ?? process.env;
  const explicit = (
    environ["AGENT_INTROSPECTION_RELAY_STATE_DIR"] ?? ""
  ).trim();
  if (explicit) return expandHomePath(explicit);
  const xdgState = (environ["XDG_STATE_HOME"] ?? "").trim();
  if (xdgState) {
    return join(expandHomePath(xdgState), "agent-introspection", "relay");
  }
  return join(resolvedHome, RELAY_STATE_REL_PATH);
}

function countJsonFiles(dirPath: string): number {
  if (!isDirectory(dirPath)) return 0;
  let count = 0;
  for (const name of readdirSync(dirPath)) {
    if (name.endsWith(".json") && isRegularFile(join(dirPath, name))) {
      count += 1;
    }
  }
  return count;
}

function readLastErrorClass(root: string): string {
  const stateFile = join(root, "spool-state.json");
  if (!isRegularFile(stateFile)) return "";
  try {
    const parsed: unknown = JSON.parse(readFileSync(stateFile, "utf8"));
    if (
      isPlainRecord(parsed) &&
      typeof parsed["last_error_class"] === "string"
    ) {
      return parsed["last_error_class"];
    }
  } catch {
    return "";
  }
  return "";
}

/** Read relay spool pending/rejected counts and last error class without spawning a process. */
export function relaySpoolSummary(
  stateDir?: string | null,
  home?: string | null,
  env?: EnvMap | null,
): RelaySpoolSummary {
  const root = stateDir ?? resolveRelayStateDir(home, env);
  const spoolDir = join(root, "spool");
  const rejectedDir = join(spoolDir, "rejected");
  return {
    state_dir: root,
    spool_dir: spoolDir,
    pending: countJsonFiles(spoolDir),
    rejected: countJsonFiles(rejectedDir),
    last_error_class: readLastErrorClass(root),
  };
}

/** Render a fresh `relay.toml` document matching Python `render_relay_toml`. */
export function renderRelayToml(options: RelayInstallOptions): string {
  const mode = options.mode ?? "gateway";
  const promptExport = options.promptExport ?? false;
  const proxyEnabled = options.proxyEnabled ?? false;
  const proxyListen = options.proxyListen ?? DEFAULT_PROXY_LISTEN;
  const endpoint = options.endpoint.replace(/\/+$/, "");
  const upstream = (options.proxyUpstream || options.endpoint).replace(
    /\/+$/,
    "",
  );
  const lines = [
    "[relay]",
    `endpoint = "${endpoint}"`,
    `mode = "${mode}"`,
    `prompt_export = ${promptExport ? "true" : "false"}`,
    "",
    "[relay.otlp_proxy]",
    `enabled = ${proxyEnabled ? "true" : "false"}`,
    `listen = "${proxyListen}"`,
    `upstream = "${upstream}"`,
    'producers = ["codex", "claude-code", "oh-my-pi"]',
    `prompt_export = ${promptExport ? "true" : "false"}`,
    "fail_closed = true",
    "",
  ];
  return lines.join("\n");
}

function tomlScalar(value: unknown): string {
  if (typeof value === "boolean") return value ? "true" : "false";
  if (typeof value === "number") return String(value);
  if (Array.isArray(value)) {
    return `[${value.map((item) => tomlScalar(item)).join(", ")}]`;
  }
  return JSON.stringify(String(value));
}

function partitionTableEntries(table: Readonly<Record<string, unknown>>) {
  const scalars: Array<readonly [string, unknown]> = [];
  const subtables: Array<readonly [string, Record<string, unknown>]> = [];
  for (const [key, value] of Object.entries(table)) {
    if (isPlainRecord(value)) subtables.push([key, value]);
    else scalars.push([key, value]);
  }
  return { scalars, subtables };
}

function renderTomlTable(
  prefix: string,
  table: Readonly<Record<string, unknown>>,
  out: string[],
): void {
  const { scalars, subtables } = partitionTableEntries(table);
  if (prefix && (scalars.length > 0 || subtables.length === 0)) {
    out.push(`[${prefix}]`);
  }
  for (const [key, value] of scalars) out.push(`${key} = ${tomlScalar(value)}`);
  if (scalars.length > 0 && subtables.length > 0) out.push("");
  for (let i = 0; i < subtables.length; i += 1) {
    const [key, sub] = subtables[i]!;
    renderTomlTable(prefix ? `${prefix}.${key}` : key, sub, out);
    if (i + 1 < subtables.length) out.push("");
  }
}

function ensureSubtable(
  parent: Record<string, unknown>,
  key: string,
): Record<string, unknown> {
  const existing = parent[key];
  const table = isPlainRecord(existing) ? existing : {};
  parent[key] = table;
  return table;
}

/** Merge installer-managed fields into an existing `relay.toml`, preserving custom settings. */
export function mergeRelayToml(
  before: string,
  options: RelayInstallOptions,
): string {
  const doc: Record<string, unknown> = before.trim() ? parseToml(before) : {};
  const relay = ensureSubtable(doc, "relay");
  const endpoint = options.endpoint.replace(/\/+$/, "");
  const upstream = (options.proxyUpstream || options.endpoint).replace(
    /\/+$/,
    "",
  );
  relay["endpoint"] = endpoint;
  relay["mode"] = options.mode ?? "gateway";
  relay["prompt_export"] = options.promptExport ?? false;

  const proxy = ensureSubtable(relay, "otlp_proxy");
  proxy["enabled"] = options.proxyEnabled ?? false;
  proxy["listen"] = options.proxyListen ?? DEFAULT_PROXY_LISTEN;
  proxy["upstream"] = upstream;
  if (!Object.hasOwn(proxy, "producers")) {
    proxy["producers"] = ["codex", "claude-code", "oh-my-pi"];
  }
  proxy["prompt_export"] = options.promptExport ?? false;
  proxy["fail_closed"] = true;

  const lines: string[] = [];
  renderTomlTable("", doc, lines);
  return `${lines.join("\n").trimEnd()}\n`;
}

export function writeRelayConfig(
  options: RelayInstallOptions,
  configPath?: string | null,
): ManagedFileResult {
  const target = configPath ?? join(options.home, RELAY_CONFIG_REL_PATH);
  const content = isRegularFile(target)
    ? mergeRelayToml(readFileSync(target, "utf8"), options)
    : renderRelayToml(options);
  return writeManagedFile(target, content, 0o600, { dryRun: options.dryRun });
}

function dedupePaths(paths: readonly string[]): string[] {
  const seen: string[] = [];
  for (const item of paths) {
    if (!seen.includes(item)) seen.push(item);
  }
  return seen;
}

export function discoverClaudeSettingsPaths(
  home: string,
  env?: EnvMap | null,
): string[] {
  const environ = env ?? process.env;
  const candidates: string[] = [];
  const override = (environ["CLAUDE_CONFIG_DIR"] ?? "").trim();
  if (override) {
    candidates.push(join(expandHomePath(override), "settings.json"));
  }
  candidates.push(join(home, ".claude", "settings.json"));
  return dedupePaths(candidates);
}

export function discoverCodexConfigPaths(
  home: string,
  env?: EnvMap | null,
): string[] {
  const environ = env ?? process.env;
  const candidates: string[] = [];
  const codexHome = (environ["CODEX_HOME"] ?? "").trim();
  if (codexHome) {
    candidates.push(join(expandHomePath(codexHome), "config.toml"));
  }
  const defaultCfg = join(home, ".codex", "config.toml");
  if (isRegularFile(defaultCfg) || !codexHome) {
    candidates.push(defaultCfg);
  }
  const orcaRoot = join(
    home,
    "Library",
    "Application Support",
    "orca",
    "codex-accounts",
  );
  if (isDirectory(orcaRoot)) {
    const accounts = [...readdirSync(orcaRoot)].sort();
    for (const account of accounts) {
      const cfg = join(orcaRoot, account, "home", "config.toml");
      if (isRegularFile(cfg)) candidates.push(cfg);
    }
  }
  return dedupePaths(candidates);
}

export function looksLikeDirectOtlpEndpoint(endpoint: string): boolean {
  const cleaned = endpoint.trim().replace(/\/+$/, "").toLowerCase();
  if (
    cleaned.endsWith("/v1/logs") ||
    cleaned.endsWith("/v1/traces") ||
    cleaned.endsWith("/v1/metrics")
  ) {
    return true;
  }
  return cleaned.includes(":4318");
}

export function resolveInstallEndpointAndMode(
  argsEndpoint?: string | null,
  argsMode?: string | null,
  collectorEndpoint?: string | null,
): readonly [string, string] {
  const defaultGateway = `http://${DEFAULT_GATEWAY_LISTEN}`;
  if (argsMode != null) {
    const fallback =
      argsMode === "gateway" ? defaultGateway : DEFAULT_SIGNOZ_UPSTREAM;
    return [argsEndpoint || collectorEndpoint || fallback, argsMode];
  }
  const endpoint = argsEndpoint || collectorEndpoint || defaultGateway;
  const mode = looksLikeDirectOtlpEndpoint(endpoint)
    ? "direct_otlp"
    : "gateway";
  return [endpoint, mode];
}
