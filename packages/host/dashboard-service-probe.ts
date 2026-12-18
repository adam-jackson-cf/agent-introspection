/**
 * Dashboard service runtime detection, paths, manual start command, and HTTP readiness probes.
 * Ported from `src/agent_introspection/host/dashboard_service.py`.
 */

import { spawnSync } from "node:child_process";
import { get as httpGetRequest } from "node:http";
import { dirname, join, resolve } from "node:path";
import { defaultConfigPath, type AppConfig } from "../core/config";
import type { SchedulerCommandResult } from "./schedule-host";
import {
  launchAgentsDir,
  logFile as scheduleLogFile,
  systemdUnitsDir,
} from "./schedule-units";
import {
  expandHomePath,
  isRegularFile,
  safeRealpath,
  shlexQuote,
  whichBinary,
} from "./telemetry-install-types";

export const LABEL = "dev.agent-introspection.dashboard";
export const UNIT = "agent-introspection-dashboard";
export const BUILD_TIMEOUT_SECONDS = 600;
export const READINESS_PATH = "/api/registry";
export const READINESS_TIMEOUT_SECONDS = 2.0;
export const READINESS_MAX_BYTES = 1_048_576;
export const INSTALL_READY_WAIT_SECONDS = 5.0;
export const INSTALL_READY_POLL_SECONDS = 0.25;

export type HttpResponse = readonly [number, Uint8Array | Buffer | string];
export type HttpGet = (url: string) => Promise<HttpResponse> | HttpResponse;
export type BinaryLocator = (name: string) => string | null;
export type BunRunner = (
  command: readonly string[],
  cwd: string,
) => SchedulerCommandResult;

export interface BunProgram {
  readonly locate: BinaryLocator;
  readonly run: BunRunner;
}

export type ReadinessState =
  "ready" | "unreachable" | "backend_error" | "non_dashboard";

export interface ReadinessResult {
  readonly ready: boolean;
  readonly state: ReadinessState;
  readonly status_code: number | null;
  readonly detail: string;
}

export function plistFile(home?: string): string {
  return join(launchAgentsDir(home), `${LABEL}.plist`);
}

export function serviceFile(home?: string): string {
  return join(systemdUnitsDir(home), `${UNIT}.service`);
}

export function logFile(home?: string): string {
  return join(dirname(scheduleLogFile(home)), "dashboard.log");
}

function runBunSync(
  command: readonly string[],
  cwd: string,
): SchedulerCommandResult {
  const [exe, ...args] = command;
  if (!exe) throw new Error("command must not be empty");
  const res = spawnSync(exe, args, {
    cwd,
    encoding: "utf8",
    timeout: BUILD_TIMEOUT_SECONDS * 1000,
    stdio: ["ignore", "pipe", "pipe"],
  });
  if (res.error) throw res.error;
  return {
    returncode: res.status ?? 1,
    stdout: res.stdout ?? "",
    stderr: res.stderr ?? "",
  };
}

export const SYSTEM_BUN: BunProgram = {
  locate: (name: string) => whichBinary(name),
  run: runBunSync,
};

export function dashboardDirectory(repo: string): string {
  const directory = join(resolve(expandHomePath(repo)), "dashboard");
  if (
    !isRegularFile(join(directory, "package.json")) ||
    !isRegularFile(join(directory, "server.ts"))
  ) {
    throw new Error(
      `${repo} is not an agent-introspection checkout (no dashboard/package.json ` +
        "and server.ts): pass --repo <checkout>",
    );
  }
  return directory;
}

/**
 * Return `[executable, entryArg, needsBuild]` for the dashboard service.
 * Uses `bun` + source build when Bun is on PATH; falls back to `node` + pre-built `dist/server.mjs`.
 */
export function resolveDashboardRuntime(
  directory: string,
  program: BunProgram,
): readonly [string, string, boolean] {
  const bun = program.locate("bun");
  if (bun !== null) return [bun, "server.ts", true];
  const prebuilt = join(directory, "dist", "server.mjs");
  const indexHtml = join(directory, "dist", "index.html");
  const node = program.locate("node");
  if (isRegularFile(prebuilt) && isRegularFile(indexHtml) && node !== null) {
    return [node, "dist/server.mjs", false];
  }
  throw new Error(
    "bun not found on PATH and no pre-built dashboard/dist/server.mjs + node available: " +
      "install Node.js >=18 with a pre-built dashboard bundle or install Bun (https://bun.sh)",
  );
}

/** Direct loopback HTTP GET bypassing proxies with bounded body read and timeout. */
export function localHttpGet(url: string): Promise<readonly [number, Buffer]> {
  return new Promise((resolvePromise, rejectPromise) => {
    const req = httpGetRequest(url, { agent: false }, (res) => {
      const statusCode = res.statusCode ?? 0;
      const limit = statusCode >= 400 ? 4096 : READINESS_MAX_BYTES;
      const chunks: Buffer[] = [];
      let total = 0;
      res.on("data", (chunk: Buffer) => {
        if (total >= limit) return;
        const remaining = limit - total;
        const slice =
          chunk.length > remaining ? chunk.subarray(0, remaining) : chunk;
        chunks.push(slice);
        total += slice.length;
      });
      res.on("end", () => {
        resolvePromise([statusCode, Buffer.concat(chunks)]);
      });
      res.on("error", rejectPromise);
    });
    req.setTimeout(Math.round(READINESS_TIMEOUT_SECONDS * 1000), () => {
      req.destroy(new Error("ETIMEDOUT"));
    });
    req.on("error", rejectPromise);
  });
}

function parseJsonObject(
  body: Uint8Array | Buffer | string,
): Record<string, unknown> | null {
  const text =
    typeof body === "string" ? body : Buffer.from(body).toString("utf8");
  try {
    const parsed: unknown = JSON.parse(text);
    if (
      typeof parsed === "object" &&
      parsed !== null &&
      !Array.isArray(parsed)
    ) {
      return parsed as Record<string, unknown>;
    }
    return null;
  } catch {
    return null;
  }
}

function isDashboardRegistryPayload(
  parsed: Record<string, unknown> | null,
): boolean {
  return (
    parsed !== null &&
    Array.isArray(parsed["signals"]) &&
    Array.isArray(parsed["harnesses"])
  );
}

function classifyHttpStatus(
  port: number,
  statusCode: number,
  parsed: Record<string, unknown> | null,
): ReadinessResult {
  if (statusCode === 200) {
    if (isDashboardRegistryPayload(parsed)) {
      return {
        ready: true,
        state: "ready",
        status_code: 200,
        detail: `the dashboard answers on http://127.0.0.1:${port}`,
      };
    }
    return {
      ready: false,
      state: "non_dashboard",
      status_code: 200,
      detail:
        `127.0.0.1:${port} answered HTTP 200 on ${READINESS_PATH} but is not the ` +
        "Agent Introspection dashboard",
    };
  }
  if (statusCode === 503) {
    const rawError = parsed?.["error"];
    const backendError = typeof rawError === "string" ? rawError.trim() : "";
    const suffix = backendError ? ` (${backendError.slice(0, 120)})` : "";
    return {
      ready: false,
      state: "backend_error",
      status_code: 503,
      detail: `the dashboard backend returned HTTP 503 on 127.0.0.1:${port}${suffix}`,
    };
  }
  return {
    ready: false,
    state: "non_dashboard",
    status_code: statusCode,
    detail:
      `127.0.0.1:${port} answered HTTP ${statusCode} on ${READINESS_PATH} ` +
      "(not a healthy dashboard)",
  };
}

export async function checkHttpReadiness(
  port: number,
  httpGet: HttpGet = localHttpGet,
): Promise<ReadinessResult> {
  const url = `http://127.0.0.1:${port}${READINESS_PATH}`;
  let statusCode: number;
  let body: Uint8Array | Buffer | string;
  try {
    [statusCode, body] = await httpGet(url);
  } catch (error) {
    const errName = error instanceof Error ? error.name : "Error";
    return {
      ready: false,
      state: "unreachable",
      status_code: null,
      detail: `nothing answers on 127.0.0.1:${port} (${errName})`,
    };
  }
  return classifyHttpStatus(port, statusCode, parseJsonObject(body));
}

function defaultSleep(seconds: number): Promise<void> {
  return new Promise((resolvePromise) => {
    setTimeout(resolvePromise, Math.max(0, Math.round(seconds * 1000)));
  });
}

export interface WaitHttpReadyOptions {
  readonly httpGet?: HttpGet | undefined;
  readonly timeout?: number | undefined;
  readonly interval?: number | undefined;
  readonly sleep?: ((seconds: number) => Promise<void> | void) | undefined;
}

function resolveWaitOptions(options?: WaitHttpReadyOptions) {
  return {
    httpGet: options?.httpGet ?? localHttpGet,
    timeout: Math.max(0, options?.timeout ?? INSTALL_READY_WAIT_SECONDS),
    interval: options?.interval ?? INSTALL_READY_POLL_SECONDS,
    sleep: options?.sleep ?? defaultSleep,
  };
}

export async function waitHttpReady(
  port: number,
  options?: WaitHttpReadyOptions,
): Promise<ReadinessResult> {
  const { httpGet, timeout, interval, sleep } = resolveWaitOptions(options);
  const deadline = Date.now() + timeout * 1000;
  let readiness = await checkHttpReadiness(port, httpGet);
  while (
    !readiness.ready &&
    readiness.state === "unreachable" &&
    Date.now() < deadline
  ) {
    const remainingSec = (deadline - Date.now()) / 1000;
    if (remainingSec <= 0) break;
    await sleep(Math.min(interval, remainingSec));
    readiness = await checkHttpReadiness(port, httpGet);
  }
  return readiness;
}

export function manualStartCommand(
  config: AppConfig,
  directory: string,
  configPath?: string | null,
): string {
  const envParts: string[] = [];
  if (configPath != null) {
    const resolved = safeRealpath(expandHomePath(configPath));
    if (resolved !== safeRealpath(defaultConfigPath())) {
      envParts.push(`AGENT_INTROSPECTION_CONFIG=${shlexQuote(resolved)}`);
    }
  }
  envParts.push(
    `INTROSPECTION_CLICKHOUSE_USER=${shlexQuote(config.signoz.clickhouseUser)}`,
  );
  envParts.push("INTROSPECTION_CLICKHOUSE_PASSWORD=<password>");
  return `${envParts.join(" ")} bun run --cwd ${shlexQuote(directory)} start`;
}
