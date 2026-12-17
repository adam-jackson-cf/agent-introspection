/**
 * Async ClickHouse HTTP client and SQL chunking/splitting helpers.
 *
 * Parity port of `src/agent_introspection/facts/http.py` using Node >=18
 * native `fetch` with zero third-party runtime dependencies.
 */

import { spawnSync } from "node:child_process";
import {
  ConfigurationError,
  requireHost,
  type AppConfig,
  type MachineConfig,
  type SigNozConfig,
} from "./config";

export const INSERT_CHUNK_ROWS = 300;
export const INSERT_CHUNK_BYTES = 192 * 1024;
const DEFAULT_QUERY_TIMEOUT_MS = 600_000;
const PASSWORD_COMMAND_TIMEOUT_MS = 15_000;

const SQL_TOKEN_RE =
  /--[^\n]*|\/\*[\s\S]*?(?:\*\/|$)|'(?:\\[\s\S]|''|[^'\\])*(?:'|$)|"(?:\\[\s\S]|""|[^"\\])*(?:"|$)|`(?:\\[\s\S]|``|[^`\\])*(?:`|$)|;/g;

export type SqlRunner = (sql: string) => Promise<string>;

export interface CommandResult {
  readonly returncode: number;
  readonly stdout: string;
}

export type LocalCommandRunner = (command: readonly string[]) => CommandResult;
export type FetchLike = (
  input: string,
  init?: RequestInit,
) => Promise<Response>;

export type ClickHouseSigNozConfig = Pick<
  SigNozConfig,
  | "clickhouseUrl"
  | "clickhouseUser"
  | "clickhousePasswordEnv"
  | "clickhousePasswordCommand"
>;

export type ClickHouseMachineConfig = Pick<
  MachineConfig,
  "role" | "additional"
>;

export interface ClickHouseAppConfig {
  readonly signoz: ClickHouseSigNozConfig;
  readonly machine?: ClickHouseMachineConfig | undefined;
}

export interface ClickHouseAccess {
  readonly runCommand?: LocalCommandRunner | undefined;
  readonly fetch?: FetchLike | undefined;
  readonly env?: Readonly<Record<string, string | undefined>> | undefined;
  readonly timeoutMs?: number | undefined;
}

export { ConfigurationError as ClickHouseConfigError };

export class FactsError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "FactsError";
  }
}

export class RefreshStillRunningError extends FactsError {
  constructor(message: string) {
    super(message);
    this.name = "RefreshStillRunningError";
  }
}

export class StatementTimeoutError extends FactsError {
  constructor(message: string) {
    super(message);
    this.name = "StatementTimeoutError";
  }
}

/** Escape a string literal for ClickHouse SQL. */
export function sqlString(value: string): string {
  return `'${value.replaceAll("\\", "\\\\").replaceAll("'", "\\'")}'`;
}

/** Batch JSONEachRow/VALUES lines respecting row and byte chunk caps. */
export function insertChunks(lines: readonly string[]): string[][] {
  const chunks: string[][] = [];
  let size = 0;
  for (const line of lines) {
    const current = chunks[chunks.length - 1];
    if (
      current === undefined ||
      current.length >= INSERT_CHUNK_ROWS ||
      size + line.length > INSERT_CHUNK_BYTES
    ) {
      chunks.push([line]);
      size = line.length + 1;
    } else {
      current.push(line);
      size += line.length + 1;
    }
  }
  return chunks;
}

function hasNonWhitespace(sql: string, from: number, to: number): boolean {
  return to > from && sql.slice(from, to).trim().length > 0;
}

function isSqlComment(token: string): boolean {
  return token.startsWith("--") || token.startsWith("/*");
}

/** Split a SQL script into executable statements, respecting quotes and comments. */
export function splitStatements(sql: string): string[] {
  const statements: string[] = [];
  let start = 0;
  let pos = 0;
  let hasCode = false;
  for (const match of sql.matchAll(SQL_TOKEN_RE)) {
    const mstart = match.index ?? 0;
    const token = match[0];
    const mend = mstart + token.length;
    hasCode = hasCode || hasNonWhitespace(sql, pos, mstart);
    if (token === ";") {
      if (hasCode) statements.push(sql.slice(start, mstart).trim());
      start = mend;
      hasCode = false;
    } else if (!isSqlComment(token)) {
      hasCode = true;
    }
    pos = mend;
  }
  if (hasCode || hasNonWhitespace(sql, pos, sql.length)) {
    statements.push(sql.slice(start).trim());
  }
  return statements;
}

function exceptionLine(text: string): string {
  const lines = text.trim().split(/\r?\n/);
  const found = lines.find((line) => line.includes("DB::Exception"));
  if (found !== undefined) return found;
  return lines.length > 0 ? (lines[lines.length - 1] ?? "") : "";
}

function runLocalCommand(command: readonly string[]): CommandResult {
  const [executable, ...args] = command;
  if (!executable) {
    throw new Error("empty command");
  }
  const res = spawnSync(executable, args, {
    stdio: ["ignore", "pipe", "pipe"],
    encoding: "utf8",
    timeout: PASSWORD_COMMAND_TIMEOUT_MS,
  });
  if (res.error) throw res.error;
  return {
    returncode: res.status ?? 1,
    stdout: typeof res.stdout === "string" ? res.stdout : "",
  };
}

const defaultFetch: FetchLike = (input, init) => fetch(input, init);

export const SYSTEM_CLICKHOUSE: ClickHouseAccess = {
  runCommand: runLocalCommand,
  fetch: defaultFetch,
};

function passwordFromEnv(envVar: string, access: ClickHouseAccess): string {
  const env = access.env ?? process.env;
  const value = env[envVar];
  if (!value) {
    throw new ConfigurationError(
      `environment variable ${envVar} (signoz.clickhouse_password_env) is not set`,
    );
  }
  return value;
}

function passwordFromCommand(
  command: readonly string[],
  access: ClickHouseAccess,
): string {
  const runCommand = access.runCommand ?? runLocalCommand;
  let result: CommandResult;
  try {
    result = runCommand(command);
  } catch {
    throw new ConfigurationError(
      "signoz.clickhouse_password_command could not run",
    );
  }
  const password = result.stdout.trim();
  if (result.returncode !== 0 || !password) {
    throw new ConfigurationError(
      `signoz.clickhouse_password_command printed no password (exit ${result.returncode})`,
    );
  }
  return password;
}

/** Resolve the configured ClickHouse password from env or command. */
export function clickhousePassword(
  signoz: ClickHouseSigNozConfig,
  access: ClickHouseAccess = SYSTEM_CLICKHOUSE,
): string {
  if (signoz.clickhousePasswordEnv != null) {
    return passwordFromEnv(signoz.clickhousePasswordEnv, access);
  }
  if (signoz.clickhousePasswordCommand != null) {
    return passwordFromCommand(signoz.clickhousePasswordCommand, access);
  }
  return "";
}

function isTimeoutFailure(err: unknown, aborted: boolean): boolean {
  if (aborted) return true;
  if (!(err instanceof Error)) return false;
  return err.name === "AbortError" || err.name === "TimeoutError";
}

async function executeStatement(
  url: string,
  authHeader: string,
  statement: string,
  fetchImpl: FetchLike,
  timeoutMs: number,
): Promise<string> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  let response: Response;
  try {
    response = await fetchImpl(url, {
      method: "POST",
      headers: { Authorization: authHeader },
      body: statement,
      signal: controller.signal,
    });
  } catch (err) {
    clearTimeout(timer);
    if (isTimeoutFailure(err, controller.signal.aborted)) {
      throw new StatementTimeoutError("ClickHouse statement timed out");
    }
    const reason = err instanceof Error ? err.message : String(err);
    throw new FactsError(`ClickHouse HTTP request failed: ${reason}`);
  }
  try {
    const body = await response.text();
    if (!response.ok) {
      throw new FactsError(exceptionLine(body));
    }
    return body;
  } catch (err) {
    if (err instanceof FactsError) throw err;
    if (isTimeoutFailure(err, controller.signal.aborted)) {
      throw new StatementTimeoutError("ClickHouse statement timed out");
    }
    const reason = err instanceof Error ? err.message : String(err);
    throw new FactsError(`ClickHouse HTTP request failed: ${reason}`);
  } finally {
    clearTimeout(timer);
  }
}

/** Create an async ClickHouse HTTP SQL runner from app configuration. */
export function httpRunner(
  config: ClickHouseAppConfig,
  access: ClickHouseAccess = SYSTEM_CLICKHOUSE,
): SqlRunner {
  const { signoz } = config;
  const password = clickhousePassword(signoz, access);
  const token = Buffer.from(
    `${signoz.clickhouseUser}:${password}`,
    "utf8",
  ).toString("base64");
  const baseUrl = signoz.clickhouseUrl.replace(/\/+$/, "");
  const url = `${baseUrl}/?wait_end_of_query=1`;
  const authHeader = `Basic ${token}`;
  const fetchImpl = access.fetch ?? defaultFetch;
  const timeoutMs = access.timeoutMs ?? DEFAULT_QUERY_TIMEOUT_MS;

  return async (sql: string): Promise<string> => {
    const parts: string[] = [];
    for (const statement of splitStatements(sql)) {
      parts.push(
        await executeStatement(
          url,
          authHeader,
          statement,
          fetchImpl,
          timeoutMs,
        ),
      );
    }
    return parts.join("");
  };
}

/** Require a host machine configuration and return its ClickHouse HTTP runner. */
export function runner(
  config: AppConfig | ClickHouseAppConfig,
  access: ClickHouseAccess = SYSTEM_CLICKHOUSE,
): SqlRunner {
  const machine = config.machine;
  if (machine && (machine.additional || machine.role === "additional")) {
    requireHost(
      {
        machine: {
          role: "additional",
          exportEndpoint: null,
          additional: true,
        },
      } as AppConfig,
      "this command needs SigNoz's ClickHouse",
    );
  }
  return httpRunner(config, access);
}
