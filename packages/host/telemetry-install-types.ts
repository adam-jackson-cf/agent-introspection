/**
 * Shared types, constants, runtime lookup, and managed file I/O for telemetry installation.
 * Ported from `src/agent_introspection/host/telemetry_install.py`.
 */

import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  accessSync,
  constants as fsConstants,
  mkdirSync,
  readFileSync,
  realpathSync,
  statSync,
} from "node:fs";
import { homedir } from "node:os";
import { delimiter, dirname, isAbsolute, join, resolve } from "node:path";
import { atomicWrite, backup } from "../core/config-writers";
import { MANAGED_RUNTIME, RELAY_BUNDLE } from "./runtime-constants";

export const RELAY_REL_PATH = `${MANAGED_RUNTIME}/${RELAY_BUNDLE}`;
export const GATEWAY_REL_PATH = `${MANAGED_RUNTIME}/gateway.mjs`;
export const RELAY_CONFIG_REL_PATH = ".config/agent-introspection/relay.toml";
export const RELAY_STATE_REL_PATH = ".local/state/agent-introspection/relay";
export const RELAY_PROXY_PLIST_LABEL = "dev.agent-introspection.relay-proxy";
export const GATEWAY_PLIST_LABEL = "dev.agent-introspection.gateway";
export const DEFAULT_PROXY_LISTEN = "127.0.0.1:4319";
export const DEFAULT_GATEWAY_LISTEN = "127.0.0.1:4320";
export const DEFAULT_SIGNOZ_UPSTREAM = "http://127.0.0.1:4318";
export const HOOK_TIMEOUT_SECONDS = 10;
export const OMP_PLUGIN = "agent-introspection-activity";
export const OMP_TIMEOUT_SECONDS = 60;

export type Locator = (name: string) => string | null;

export interface CommandResult {
  readonly returncode: number;
  readonly stdout: string;
  readonly stderr: string;
}

export type CommandRunner = (command: readonly string[]) => CommandResult;

export interface OmpProgram {
  readonly locate: Locator;
  readonly run: CommandRunner;
}

export interface ServiceUnitSpec {
  readonly home: string;
  readonly label: string;
  readonly unitName: string;
  readonly description: string;
  readonly programArgs: readonly string[];
  readonly platformName?: string | null | undefined;
  readonly dryRun?: boolean | undefined;
  readonly activate?: boolean | undefined;
}

export interface GatewayInstallOptions {
  readonly home: string;
  readonly dryRun?: boolean | undefined;
  readonly installService?: boolean | undefined;
  readonly listen?: string | undefined;
  readonly upstream?: string | undefined;
  readonly activateService?: boolean | undefined;
  readonly runtimeBinary?: string | null | undefined;
  readonly platformName?: string | null | undefined;
  readonly authTokenFile?: string | null | undefined;
  readonly disableAuth?: boolean | undefined;
  readonly env?:
    Readonly<Record<string, string | undefined>> | null | undefined;
}

export interface RelayInstallOptions {
  readonly home: string;
  readonly endpoint: string;
  readonly mode?: string | undefined;
  readonly promptExport?: boolean | undefined;
  readonly proxyEnabled?: boolean | undefined;
  readonly proxyListen?: string | undefined;
  readonly proxyUpstream?: string | undefined;
  readonly dryRun?: boolean | undefined;
  readonly runtimeBinary?: string | null | undefined;
  readonly activateService?: boolean | undefined;
}

export interface HarnessHookOptions {
  readonly home: string;
  readonly endpoint?: string | undefined;
  readonly mode?: string | undefined;
  readonly promptExport?: boolean | undefined;
  readonly dryRun?: boolean | undefined;
  readonly omp?: OmpProgram | undefined;
  readonly backedUp?: ReadonlySet<string> | undefined;
  readonly runtimeBinary?: string | null | undefined;
  readonly env?:
    Readonly<Record<string, string | undefined>> | null | undefined;
}

export interface ManagedFileResult {
  readonly path: string;
  readonly action: string;
  readonly backup: string | null;
  readonly sha256?: string;
}

export interface RelaySpoolSummary {
  readonly state_dir: string;
  readonly spool_dir: string;
  readonly pending: number;
  readonly rejected: number;
  readonly last_error_class: string;
}

export class TelemetryInstallError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "TelemetryInstallError";
  }
}

const SHELL_SAFE_RE = /^[\w@%+=:,./-]+$/;

/** POSIX shell-quote a string identically to Python `shlex.quote`. */
export function shlexQuote(value: string): string {
  if (value === "") return "''";
  if (SHELL_SAFE_RE.test(value)) return value;
  return `'${value.replaceAll("'", "'\"'\"'")}'`;
}

export function isRegularFile(targetPath: string): boolean {
  try {
    return statSync(targetPath).isFile();
  } catch {
    return false;
  }
}

export function isDirectory(targetPath: string): boolean {
  try {
    return statSync(targetPath).isDirectory();
  } catch {
    return false;
  }
}

export function isExecutableFile(targetPath: string): boolean {
  if (!isRegularFile(targetPath)) return false;
  try {
    accessSync(targetPath, fsConstants.X_OK);
    return true;
  } catch {
    return false;
  }
}

export function safeRealpath(targetPath: string): string {
  try {
    return realpathSync(targetPath);
  } catch {
    return resolve(targetPath);
  }
}

export function expandHomePath(inputPath: string, home?: string): string {
  const base = home ?? homedir();
  if (inputPath === "~") return base;
  if (inputPath.startsWith("~/") || inputPath.startsWith("~\\")) {
    return join(base, inputPath.slice(2));
  }
  return inputPath;
}

function hasPathSeparator(name: string): boolean {
  return name.includes("/") || name.includes("\\") || isAbsolute(name);
}

/** Locate an executable on PATH, matching Python `shutil.which`. */
export function whichBinary(
  name: string,
  env?: Readonly<Record<string, string | undefined>>,
): string | null {
  if (!name) return null;
  if (hasPathSeparator(name)) {
    return isExecutableFile(name) ? name : null;
  }
  const pathValue = (env ?? process.env)["PATH"] ?? "";
  for (const dir of pathValue.split(delimiter)) {
    if (!dir) continue;
    const candidate = join(dir, name);
    if (isExecutableFile(candidate)) return candidate;
  }
  return null;
}

export function runCommandSync(
  command: readonly string[],
  timeoutMs: number,
): CommandResult {
  const [exe, ...args] = command;
  if (!exe) {
    throw new Error("command must not be empty");
  }
  const res = spawnSync(exe, args, {
    encoding: "utf8",
    timeout: timeoutMs,
    stdio: ["ignore", "pipe", "pipe"],
  });
  if (res.error) throw res.error;
  return {
    returncode: res.status ?? 1,
    stdout: res.stdout ?? "",
    stderr: res.stderr ?? "",
  };
}

export const SYSTEM_OMP: OmpProgram = {
  locate: (name: string) => whichBinary(name),
  run: (command: readonly string[]) =>
    runCommandSync(command, OMP_TIMEOUT_SECONDS * 1000),
};

const JS_FALLBACKS = [
  "/opt/homebrew/bin/node",
  "/opt/homebrew/bin/bun",
  "/usr/local/bin/node",
] as const;

/** Find Node 18+ or Bun for executing `relay.mjs` / `gateway.mjs`. */
export function resolveJsRuntime(locate: Locator = whichBinary): string {
  for (const candidate of ["node", "bun"]) {
    const found = locate(candidate);
    if (found) return found;
  }
  for (const fallback of JS_FALLBACKS) {
    if (isRegularFile(fallback)) return fallback;
  }
  throw new Error("neither `node` (>=18) nor `bun` was found on PATH");
}

export interface WriteManagedFileOptions {
  readonly dryRun?: boolean | undefined;
  readonly backedUp?: ReadonlySet<string> | undefined;
}

function persistManagedFile(
  target: string,
  content: string,
  mode: number,
  current: string | null,
  backedUp: ReadonlySet<string>,
): string | null {
  mkdirSync(dirname(target), { recursive: true });
  const fresh = current !== null && !backedUp.has(safeRealpath(target));
  const backupPath = fresh ? backup(target) : null;
  atomicWrite(target, content, mode);
  return backupPath;
}

export function writeManagedFile(
  target: string,
  content: string,
  mode: number,
  options?: WriteManagedFileOptions,
): ManagedFileResult {
  const existed = isRegularFile(target);
  const current = existed ? readFileSync(target, "utf8") : null;
  const staleMode = existed && (statSync(target).mode & 0o777) !== mode;
  if (current === content && !staleMode) {
    return { path: target, action: "unchanged", backup: null };
  }
  const backupPath = options?.dryRun
    ? null
    : persistManagedFile(
        target,
        content,
        mode,
        current,
        options?.backedUp ?? new Set<string>(),
      );
  const sha256 = createHash("sha256")
    .update(content, "utf8")
    .digest("hex")
    .slice(0, 16);
  return {
    path: target,
    action: current === null ? "add" : "change",
    backup: backupPath,
    sha256,
  };
}
