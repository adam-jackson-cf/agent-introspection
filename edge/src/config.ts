/**
 * Zero-dependency TOML config loader for `edge.mjs`.
 *
 * Reads `~/.config/agent-introspection/edge.toml`, falling back cleanly to
 * `~/.config/agent-introspection/config.toml` and environment overrides.
 */

import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { homedir, hostname } from "node:os";
import { join } from "node:path";

export { redactCoreSecrets, redactHomePaths } from "./redact-core";

export const EDGE_VERSION = "0.1.0";
export const DEFAULT_ENDPOINT = "http://127.0.0.1:4318";
export const DEFAULT_PROXY_LISTEN = "127.0.0.1:4319";
export const DEFAULT_SPOOL_MAX_BYTES = 50 * 1024 * 1024;
export const DEFAULT_SPOOL_MAX_AGE_SECONDS = 24 * 3600;
export const DEFAULT_HTTP_TIMEOUT_MS = 5000;

export type EdgeDeliveryMode = "ingest" | "direct_otlp";

export interface OtlpProxyConfig {
  enabled: boolean;
  listen: string;
  upstream: string;
  producers: string[];
  promptExport: boolean;
  failClosed: boolean;
  socketPath: string;
}

export interface EdgeTlsConfig {
  caFile: string;
  certFile: string;
  keyFile: string;
}

export interface EdgeConfig {
  endpoint: string;
  mode: EdgeDeliveryMode;
  hostId: string;
  stateDir: string;
  promptExport: boolean;
  authTokenEnv: string;
  authTokenCommand: string[];
  tls: EdgeTlsConfig;
  spoolMaxBytes: number;
  spoolMaxAgeSeconds: number;
  httpTimeoutMs: number;
  otlpProxy: OtlpProxyConfig;
  configPath: string;
}

type TomlSection = Record<string, unknown>;
export type TomlDoc = Record<string, TomlSection>;

interface QuoteState {
  inSingle: boolean;
  inDouble: boolean;
  escaped: boolean;
}

function stepQuoteState(state: QuoteState, ch: string): boolean {
  if (state.escaped) {
    state.escaped = false;
    return true;
  }
  if (ch === "\\" && state.inDouble) {
    state.escaped = true;
    return true;
  }
  if (ch === "'" && !state.inDouble) state.inSingle = !state.inSingle;
  else if (ch === '"' && !state.inSingle) state.inDouble = !state.inDouble;
  return false;
}

function stripTomlComment(line: string): string {
  const state: QuoteState = {
    inSingle: false,
    inDouble: false,
    escaped: false,
  };
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i]!;
    if (stepQuoteState(state, ch)) continue;
    if (ch === "#" && !state.inSingle && !state.inDouble)
      return line.slice(0, i);
  }
  return line;
}

function parseTomlString(raw: string): string | null {
  if (raw.startsWith('"') && raw.endsWith('"') && raw.length >= 2) {
    try {
      return JSON.parse(raw) as string;
    } catch {
      return raw.slice(1, -1);
    }
  }
  if (raw.startsWith("'") && raw.endsWith("'") && raw.length >= 2) {
    return raw.slice(1, -1);
  }
  return null;
}

function splitArrayItems(inner: string): string[] {
  const items: string[] = [];
  let current = "";
  const state: QuoteState = {
    inSingle: false,
    inDouble: false,
    escaped: false,
  };
  for (const ch of inner) {
    if (stepQuoteState(state, ch)) {
      current += ch;
      continue;
    }
    if (ch === "," && !state.inSingle && !state.inDouble) {
      if (current.trim()) items.push(current.trim());
      current = "";
      continue;
    }
    current += ch;
  }
  if (current.trim()) items.push(current.trim());
  return items;
}

function parseTomlValue(raw: string): unknown {
  const trimmed = raw.trim();
  const str = parseTomlString(trimmed);
  if (str !== null) return str;
  if (trimmed === "true") return true;
  if (trimmed === "false") return false;
  if (/^-?\d+(?:\.\d+)?$/.test(trimmed)) return Number(trimmed);
  if (trimmed.startsWith("[") && trimmed.endsWith("]")) {
    const inner = trimmed.slice(1, -1).trim();
    if (!inner) return [];
    return splitArrayItems(inner).map((item) => parseTomlValue(item));
  }
  return trimmed;
}

export function parseSimpleToml(text: string): TomlDoc {
  const doc: TomlDoc = { "": {} };
  let currentSection = "";
  for (const rawLine of text.split(/\r?\n/)) {
    const line = stripTomlComment(rawLine).trim();
    if (!line) continue;
    const sectionMatch = /^\[([^\]]+)\]$/.exec(line);
    if (sectionMatch?.[1]) {
      currentSection = sectionMatch[1].trim();
      doc[currentSection] ??= {};
      continue;
    }
    const eq = line.indexOf("=");
    if (eq <= 0) continue;
    const key = line.slice(0, eq).trim();
    const val = line.slice(eq + 1).trim();
    const section = (doc[currentSection] ??= {});
    section[key] = parseTomlValue(val);
  }
  return doc;
}

function asString(value: unknown, fallback = ""): string {
  return typeof value === "string" && value.trim().length > 0
    ? value.trim()
    : fallback;
}

function asBool(value: unknown, fallback: boolean): boolean {
  return typeof value === "boolean" ? value : fallback;
}

function asPositiveInt(value: unknown, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) && value > 0
    ? Math.floor(value)
    : fallback;
}

function asStringArray(value: unknown, fallback: string[]): string[] {
  if (!Array.isArray(value)) return fallback;
  const filtered = value.filter(
    (item): item is string => typeof item === "string" && item.length > 0,
  );
  return filtered.length > 0 ? filtered : fallback;
}

export function isLoopbackHost(host: string): boolean {
  const clean = host
    .trim()
    .toLowerCase()
    .replace(/^\[|\]$/g, "");
  return (
    clean === "127.0.0.1" ||
    clean === "::1" ||
    clean === "localhost" ||
    clean.startsWith("127.")
  );
}

export function parseListenAddress(listen: string): {
  host: string;
  port: number;
} {
  const trimmed = listen.trim();
  const ipv6Match = /^\[([^\]]+)\]:(\d+)$/.exec(trimmed);
  if (ipv6Match?.[1] && ipv6Match[2]) {
    return { host: ipv6Match[1], port: Number(ipv6Match[2]) };
  }
  const idx = trimmed.lastIndexOf(":");
  if (idx <= 0) {
    throw new Error(`invalid listen address: ${listen}`);
  }
  const host = trimmed.slice(0, idx);
  const port = Number(trimmed.slice(idx + 1));
  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    throw new Error(`invalid listen port: ${listen}`);
  }
  return { host, port };
}

export function assertLoopbackListen(listen: string): {
  host: string;
  port: number;
} {
  const parsed = parseListenAddress(listen);
  if (!isLoopbackHost(parsed.host)) {
    throw new Error(
      `edge proxy listen host must be loopback (got ${parsed.host})`,
    );
  }
  return parsed;
}

function defaultStateDir(env: NodeJS.ProcessEnv, home: string): string {
  const explicit = env["AGENT_INTROSPECTION_EDGE_STATE_DIR"]?.trim();
  if (explicit) return explicit;
  const xdgState = env["XDG_STATE_HOME"]?.trim();
  const base = xdgState || join(home, ".local", "state");
  return join(base, "introspection-edge");
}

function defaultConfigPaths(
  env: NodeJS.ProcessEnv,
  home: string,
): { edgeToml: string; legacyToml: string } {
  const xdgConfig = env["XDG_CONFIG_HOME"]?.trim();
  const base = xdgConfig || join(home, ".config");
  const edgeToml =
    env["AGENT_INTROSPECTION_EDGE_CONFIG"]?.trim() ||
    join(base, "agent-introspection", "edge.toml");
  const legacyToml =
    env["AGENT_INTROSPECTION_CONFIG"]?.trim() ||
    join(base, "agent-introspection", "config.toml");
  return { edgeToml, legacyToml };
}

function readTomlSafe(path: string): TomlDoc | null {
  try {
    if (!existsSync(path)) return null;
    return parseSimpleToml(readFileSync(path, "utf8"));
  } catch {
    return null;
  }
}

function legacyEndpoint(legacy: TomlDoc | null): string {
  if (!legacy) return "";
  const machine = legacy["machine"];
  const signoz = legacy["signoz"];
  const hooks = legacy["hooks"];
  const direct =
    asString(machine?.["export_endpoint"]) ||
    asString(signoz?.["otlp_endpoint"]);
  if (direct) return direct.replace(/\/+$/, "");
  const logsUrl = asString(hooks?.["otlp_logs_endpoint"]);
  if (logsUrl) return logsUrl.replace(/\/v1\/logs\/?$/, "").replace(/\/+$/, "");
  return "";
}

function inferDeliveryMode(
  explicitMode: string,
  endpoint: string,
): EdgeDeliveryMode {
  if (explicitMode === "ingest" || explicitMode === "direct_otlp") {
    return explicitMode;
  }
  if (endpoint.endsWith("/v1/ingest")) return "ingest";
  return "direct_otlp";
}

function expandHomePath(raw: string, home: string): string {
  if (raw === "~") return home;
  if (raw.startsWith("~/")) return join(home, raw.slice(2));
  return raw;
}

function buildProxyConfig(
  proxySec: TomlSection,
  endpoint: string,
  promptExport: boolean,
  stateDir: string,
  home: string,
): OtlpProxyConfig {
  return {
    enabled: asBool(proxySec["enabled"], false),
    listen: asString(proxySec["listen"], DEFAULT_PROXY_LISTEN),
    upstream: asString(proxySec["upstream"], endpoint).replace(/\/+$/, ""),
    producers: asStringArray(proxySec["producers"], [
      "codex",
      "claude-code",
      "oh-my-pi",
    ]),
    promptExport: asBool(proxySec["prompt_export"], promptExport),
    failClosed: asBool(proxySec["fail_closed"], true),
    socketPath: expandHomePath(
      asString(proxySec["socket_path"], join(stateDir, "edge.sock")),
      home,
    ),
  };
}

function defaultHostId(): string {
  return (hostname().split(".")[0] ?? "unknown").trim() || "unknown";
}

function resolveEndpoint(
  env: NodeJS.ProcessEnv,
  edgeSec: TomlSection,
  legacyDoc: TomlDoc | null,
): string {
  const raw =
    env["AGENT_INTROSPECTION_EDGE_ENDPOINT"]?.trim() ||
    asString(edgeSec["endpoint"]) ||
    legacyEndpoint(legacyDoc) ||
    DEFAULT_ENDPOINT;
  return raw.replace(/\/+$/, "");
}

function buildTlsConfig(tlsSec: TomlSection, home: string): EdgeTlsConfig {
  return {
    caFile: expandHomePath(asString(tlsSec["ca_file"]), home),
    certFile: expandHomePath(asString(tlsSec["cert_file"]), home),
    keyFile: expandHomePath(asString(tlsSec["key_file"]), home),
  };
}

function getSection(doc: TomlDoc | null, name: string): TomlSection {
  return doc?.[name] ?? {};
}

function resolveModeInput(
  env: NodeJS.ProcessEnv,
  edgeSec: TomlSection,
): string {
  return (
    env["AGENT_INTROSPECTION_EDGE_MODE"]?.trim() || asString(edgeSec["mode"])
  );
}

export function loadEdgeConfig(
  options: {
    configPath?: string;
    env?: NodeJS.ProcessEnv;
    home?: string;
  } = {},
): EdgeConfig {
  const env = options.env ?? process.env;
  const home = options.home ?? homedir();
  const defaults = defaultConfigPaths(env, home);
  const edgePath = options.configPath ?? defaults.edgeToml;
  const edgeDoc = readTomlSafe(edgePath);
  const edgeSec = edgeDoc?.["edge"] ?? getSection(edgeDoc, "");

  const endpoint = resolveEndpoint(
    env,
    edgeSec,
    readTomlSafe(defaults.legacyToml),
  );
  const stateDir = expandHomePath(
    asString(edgeSec["state_dir"], defaultStateDir(env, home)),
    home,
  );
  const promptExport = asBool(
    edgeSec["prompt_export"],
    env["AGENT_INTROSPECTION_EDGE_PROMPT_EXPORT"] === "1",
  );

  return {
    endpoint,
    mode: inferDeliveryMode(resolveModeInput(env, edgeSec), endpoint),
    hostId: asString(edgeSec["host_id"], defaultHostId()),
    stateDir,
    promptExport,
    authTokenEnv: asString(edgeSec["auth_token_env"]),
    authTokenCommand: asStringArray(edgeSec["auth_token_command"], []),
    tls: buildTlsConfig(getSection(edgeDoc, "edge.tls"), home),
    spoolMaxBytes: asPositiveInt(
      edgeSec["spool_max_bytes"],
      DEFAULT_SPOOL_MAX_BYTES,
    ),
    spoolMaxAgeSeconds: asPositiveInt(
      edgeSec["spool_max_age_seconds"],
      DEFAULT_SPOOL_MAX_AGE_SECONDS,
    ),
    httpTimeoutMs: asPositiveInt(
      edgeSec["http_timeout_ms"],
      DEFAULT_HTTP_TIMEOUT_MS,
    ),
    otlpProxy: buildProxyConfig(
      getSection(edgeDoc, "edge.otlp_proxy"),
      endpoint,
      promptExport,
      stateDir,
      home,
    ),
    configPath: edgePath,
  };
}

export function resolveAuthToken(
  config: EdgeConfig,
  env: NodeJS.ProcessEnv = process.env,
): string {
  const directEnv = env["AGENT_INTROSPECTION_EDGE_AUTH_TOKEN"]?.trim();
  if (directEnv) return directEnv;
  if (config.authTokenEnv) {
    const val = env[config.authTokenEnv]?.trim();
    if (val) return val;
  }
  if (config.authTokenCommand.length > 0) {
    const [cmd, ...args] = config.authTokenCommand;
    if (!cmd) return "";
    try {
      return execFileSync(cmd, args, {
        encoding: "utf8",
        timeout: 2000,
        stdio: ["ignore", "pipe", "ignore"],
      }).trim();
    } catch {
      return "";
    }
  }
  return "";
}
