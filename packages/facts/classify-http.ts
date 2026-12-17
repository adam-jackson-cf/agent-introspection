/**
 * Async TypeSafe AI / Jev HTTP transport and API key command runner.
 *
 * Parity port of the HTTP and key-command layer in
 * `src/agent_introspection/facts/classify.py` using Node >=18 native `fetch`.
 */

import { spawnSync } from "node:child_process";

import type { CommandResult, FetchLike } from "../core/clickhouse";
import { JEV_ENDPOINT } from "./classify-rubric";

export const MAX_ATTEMPTS = 3;
export const WORKERS = 4;
export const TIMEOUT_SECONDS = 15.0;
const KEY_COMMAND_TIMEOUT_MS = 10_000;

export type Poster = (
  body: Uint8Array,
  key: string,
) => Promise<Record<string, unknown>> | Record<string, unknown>;
export type KeySource = () => string | Promise<string>;
export type Clock = () => number;
export type KeyCommandRunner = (command: readonly string[]) => CommandResult;

export interface TypeSafeAccess {
  readonly runKeyCommand?: KeyCommandRunner | undefined;
  readonly fetch?: FetchLike | undefined;
  readonly timeoutMs?: number | undefined;
}

export class JevUnavailableError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "JevUnavailableError";
  }
}

export class DecisionError extends Error {
  readonly reason: string;
  readonly latency_ms: number;

  constructor(reason: string, latencyMs = 0) {
    super(reason);
    this.name = "DecisionError";
    this.reason = reason;
    this.latency_ms = latencyMs;
  }
}

function defaultRunKeyCommand(command: readonly string[]): CommandResult {
  const [executable, ...args] = command;
  if (!executable) {
    throw new Error("empty key command");
  }
  const res = spawnSync(executable, args, {
    stdio: ["ignore", "pipe", "pipe"],
    encoding: "utf8",
    timeout: KEY_COMMAND_TIMEOUT_MS,
  });
  if (res.error) throw res.error;
  return {
    returncode: res.status ?? 1,
    stdout: typeof res.stdout === "string" ? res.stdout : "",
  };
}

const defaultFetch: FetchLike = (input, init) => fetch(input, init);

export const SYSTEM_TYPESAFE: TypeSafeAccess = {
  runKeyCommand: defaultRunKeyCommand,
  fetch: defaultFetch,
};

function commandKey(
  command: readonly string[],
  missing: string,
  access: TypeSafeAccess,
): string {
  const runCmd = access.runKeyCommand ?? defaultRunKeyCommand;
  let result: CommandResult;
  try {
    result = runCmd(command);
  } catch {
    throw new JevUnavailableError(missing);
  }
  const key = result.stdout.trim();
  if (result.returncode !== 0 || !key) {
    throw new JevUnavailableError(missing);
  }
  return key;
}

/** Resolve the TypeSafe AI API key from the configured command without leaking output. */
export function apiKey(
  keyCommand: readonly string[] | null | undefined,
  access: TypeSafeAccess = SYSTEM_TYPESAFE,
): string {
  if (keyCommand == null) {
    throw new JevUnavailableError(
      "no TypeSafe API key: set [labels] typesafe_key_command",
    );
  }
  return commandKey(
    keyCommand,
    "labels.typesafe_key_command printed no TypeSafe API key",
    access,
  );
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

async function closeResponseBody(response: Response): Promise<void> {
  try {
    await response.body?.cancel();
  } catch {
    // Best-effort drain/close on error responses; never surface body contents.
  }
}

async function parseJevResponse(
  response: Response,
): Promise<Record<string, unknown>> {
  if (!response.ok) {
    await closeResponseBody(response);
    const code = response.status;
    if (code === 401 || code === 402 || code === 403) {
      throw new JevUnavailableError(
        `TypeSafe AI refused the key or credit (HTTP ${code})`,
      );
    }
    throw new Error(`Jev returned HTTP ${code}`);
  }
  const parsed: unknown = await response.json();
  if (!isPlainRecord(parsed)) {
    throw new Error("Jev returned non-object JSON");
  }
  return parsed;
}

/** POST a serialized Jev judgment request to TypeSafe AI using native fetch. */
export async function httpPoster(
  body: Uint8Array | string,
  key: string,
  access: TypeSafeAccess = SYSTEM_TYPESAFE,
): Promise<Record<string, unknown>> {
  const fetchImpl = access.fetch ?? defaultFetch;
  const timeoutMs = access.timeoutMs ?? TIMEOUT_SECONDS * 1000;
  const payload =
    typeof body === "string" ? body : new TextDecoder().decode(body);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  let response: Response;
  try {
    response = await fetchImpl(JEV_ENDPOINT, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${key}`,
        "Content-Type": "application/json",
      },
      body: payload,
      signal: controller.signal,
    });
  } catch (err) {
    clearTimeout(timer);
    throw err instanceof Error ? err : new Error(String(err));
  }
  try {
    return await parseJevResponse(response);
  } finally {
    clearTimeout(timer);
  }
}
