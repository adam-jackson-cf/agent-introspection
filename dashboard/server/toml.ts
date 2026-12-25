import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import {
  clickhousePassword,
  type ClickHouseAccess,
} from "../../packages/core/clickhouse";
import {
  DEFAULT_CLICKHOUSE_URL,
  DEFAULT_DASHBOARD_PORT,
  MAX_PORT,
} from "../../packages/core/config";
import {
  parseSimpleToml as parseTomlTables,
  type TomlDoc,
  type TomlTable,
} from "../../packages/core/toml";

export { parseTomlTables };
export type { TomlTable };
export type TomlDocument = TomlDoc;
export type Credentials = { user: string; password: string };

export { DEFAULT_CLICKHOUSE_URL };
export const DEFAULT_PORT = DEFAULT_DASHBOARD_PORT;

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

function parsePasswordCommand(argv: unknown): string[] | null {
  if (!Array.isArray(argv) || argv.length === 0) return null;
  const parts = argv.filter(
    (item): item is string => typeof item === "string" && item.length > 0,
  );
  return parts.length === argv.length && parts[0] ? parts : null;
}

function credentialsFromConfig(
  env: Record<string, string | undefined>,
  readConfig: (path: string) => string | undefined,
  access?: ClickHouseAccess,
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
  const command = parsePasswordCommand(signoz["clickhouse_password_command"]);
  if (command !== null) {
    const cmdPw = clickhousePassword(
      {
        clickhouseUrl: DEFAULT_CLICKHOUSE_URL,
        clickhouseUser: cfgUser,
        clickhousePasswordEnv: null,
        clickhousePasswordCommand: command,
      },
      access,
    );
    return { user: cfgUser, password: cmdPw };
  }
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
  access?: ClickHouseAccess,
): Credentials | undefined {
  const user = env["INTROSPECTION_CLICKHOUSE_USER"];
  const password = envPassword(env);
  if (user || password !== undefined) {
    return { user: user || "default", password: password ?? "" };
  }
  return credentialsFromConfig(env, readConfig, access);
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
