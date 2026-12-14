import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

/**
 * Minimal zero-dependency TOML table reader and dashboard config helpers.
 * Works identically under Node.js >=18 and Bun without `Bun.TOML`.
 */

export type TomlTable = Record<string, unknown>;
export type TomlDocument = Record<string, TomlTable>;
export type Credentials = { user: string; password: string };

export const DEFAULT_CLICKHOUSE_URL = "http://127.0.0.1:8123";
export const DEFAULT_PORT = 4173;
const MAX_PORT = 65_535;

function parseQuotedString(trimmed: string): string | null {
  if (trimmed.length < 2) return null;
  if (trimmed.startsWith('"') && trimmed.endsWith('"')) {
    try {
      return JSON.parse(trimmed) as string;
    } catch {
      return trimmed.slice(1, -1);
    }
  }
  if (trimmed.startsWith("'") && trimmed.endsWith("'")) {
    return trimmed.slice(1, -1);
  }
  return null;
}

function parseScalar(raw: string): unknown {
  const trimmed = raw.trim();
  const str = parseQuotedString(trimmed);
  if (str !== null) return str;
  if (trimmed === "true") return true;
  if (trimmed === "false") return false;
  if (/^-?\d+(?:\.\d+)?$/.test(trimmed)) return Number(trimmed);
  if (trimmed.startsWith("[") && trimmed.endsWith("]")) {
    const inner = trimmed.slice(1, -1).trim();
    return inner ? inner.split(",").map((part) => parseScalar(part)) : [];
  }
  return trimmed;
}

function advanceQuote(
  state: { inDouble: boolean; inSingle: boolean; escaped: boolean },
  ch: string,
): boolean {
  if (state.escaped) {
    state.escaped = false;
    return true;
  }
  if (ch === "\\" && state.inDouble) {
    state.escaped = true;
    return true;
  }
  if (ch === '"' && !state.inSingle) state.inDouble = !state.inDouble;
  else if (ch === "'" && !state.inDouble) state.inSingle = !state.inSingle;
  return false;
}

function stripComment(line: string): string {
  const state = { inDouble: false, inSingle: false, escaped: false };
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i]!;
    if (advanceQuote(state, ch)) continue;
    if (ch === "#" && !state.inDouble && !state.inSingle) {
      return line.slice(0, i);
    }
  }
  return line;
}

export function parseTomlTables(text: string): TomlDocument {
  const doc: TomlDocument = {};
  let section = "";
  for (const rawLine of text.split(/\r?\n/)) {
    const line = stripComment(rawLine).trim();
    if (!line) continue;
    const match = /^\[([^\]]+)\]$/.exec(line);
    if (match?.[1]) {
      section = match[1].trim();
      doc[section] ??= {};
      continue;
    }
    const eq = line.indexOf("=");
    if (eq <= 0) continue;
    const key = line.slice(0, eq).trim();
    const val = line.slice(eq + 1).trim();
    const target = (doc[section] ??= {});
    target[key] = parseScalar(val);
  }
  return doc;
}

export const readConfigFile = (path: string): string | undefined =>
  existsSync(path) ? readFileSync(path, "utf8") : undefined;

export function configPath(env: Record<string, string | undefined>): string {
  return (
    env["AGENT_INTROSPECTION_CONFIG"] ||
    join(env["HOME"] ?? homedir(), ".config/agent-introspection/config.toml")
  );
}

function readPasswordFile(path: string): string | undefined {
  if (!path || !existsSync(path)) return undefined;
  return readFileSync(path, "utf8").trim();
}

function readPasswordCommand(argv: unknown): string | undefined {
  if (!Array.isArray(argv) || argv.length === 0) return undefined;
  const parts = argv.filter(
    (item): item is string => typeof item === "string" && item.length > 0,
  );
  if (parts.length !== argv.length || !parts[0]) return undefined;
  return execFileSync(parts[0], parts.slice(1), {
    encoding: "utf8",
    timeout: 5_000,
    stdio: ["ignore", "pipe", "ignore"],
  }).trim();
}

function credentialsFromConfig(
  env: Record<string, string | undefined>,
  readConfig: (path: string) => string | undefined,
): Credentials | undefined {
  const text = readConfig(configPath(env));
  const signoz = text ? parseTomlTables(text)["signoz"] : undefined;
  if (!signoz) return undefined;
  const cfgUser =
    typeof signoz["clickhouse_user"] === "string"
      ? signoz["clickhouse_user"]
      : "default";
  const pwEnvName =
    typeof signoz["clickhouse_password_env"] === "string"
      ? signoz["clickhouse_password_env"]
      : "";
  if (pwEnvName && env[pwEnvName]) {
    return { user: cfgUser, password: env[pwEnvName]! };
  }
  const cmdPw = readPasswordCommand(signoz["clickhouse_password_command"]);
  if (cmdPw !== undefined) return { user: cfgUser, password: cmdPw };
  return cfgUser !== "default" ? { user: cfgUser, password: "" } : undefined;
}

function envPassword(
  env: Record<string, string | undefined>,
): string | undefined {
  const directPw = env["INTROSPECTION_CLICKHOUSE_PASSWORD"];
  if (directPw) return directPw;
  const pwFile = env["INTROSPECTION_CLICKHOUSE_PASSWORD_FILE"]?.trim();
  return pwFile ? readPasswordFile(pwFile) : undefined;
}

export function credentialsFromEnv(
  env: Record<string, string | undefined> = process.env,
  readConfig: (path: string) => string | undefined = readConfigFile,
): Credentials | undefined {
  const user = env["INTROSPECTION_CLICKHOUSE_USER"];
  const password = envPassword(env);
  if (user || password !== undefined) {
    return { user: user || "default", password: password ?? "" };
  }
  return credentialsFromConfig(env, readConfig);
}

function configuredUrl(text: string | undefined): unknown {
  if (text === undefined) return undefined;
  const config = parseTomlTables(text);
  if (config["dashboard"]?.["clickhouse_url"] !== undefined) {
    throw new Error(
      "[dashboard] clickhouse_url is retired: move it to [signoz] clickhouse_url",
    );
  }
  return config["signoz"]?.["clickhouse_url"];
}

export function allowRemoteClickHouse(
  env: Record<string, string | undefined> = process.env,
  readConfig: (path: string) => string | undefined = readConfigFile,
): boolean {
  if (env["INTROSPECTION_ALLOW_REMOTE_CLICKHOUSE"] === "1") return true;
  const text = readConfig(configPath(env));
  if (!text) return false;
  return parseTomlTables(text)["signoz"]?.["allow_remote_clickhouse"] === true;
}

export function clickhouseUrl(
  env: Record<string, string | undefined> = process.env,
  readConfig: (path: string) => string | undefined = readConfigFile,
): string {
  if (env["INTROSPECTION_CLICKHOUSE_URL"]) {
    return env["INTROSPECTION_CLICKHOUSE_URL"];
  }
  const url = configuredUrl(readConfig(configPath(env)));
  return typeof url === "string" && url !== "" ? url : DEFAULT_CLICKHOUSE_URL;
}

export function dashboardPort(
  env: Record<string, string | undefined> = process.env,
  readConfig: (path: string) => string | undefined = readConfigFile,
): number {
  const path = configPath(env);
  const text = readConfig(path);
  const port =
    text === undefined
      ? undefined
      : parseTomlTables(text)["dashboard"]?.["port"];
  if (port === undefined) return DEFAULT_PORT;
  if (
    typeof port !== "number" ||
    !Number.isInteger(port) ||
    port < 1 ||
    port > MAX_PORT
  ) {
    throw new Error(
      `[dashboard] port in ${path} must be a TCP port from 1 to ${MAX_PORT}`,
    );
  }
  return port;
}
