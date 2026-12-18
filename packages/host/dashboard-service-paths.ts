/**
 * Dashboard directory discovery, runtime selection, and manual start command formatting.
 */

import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { defaultConfigPath, type AppConfig } from "../core/config";
import type { SchedulerCommandResult } from "./schedule-host";
import {
  expandHomePath,
  isRegularFile,
  safeRealpath,
  shlexQuote,
} from "./telemetry-install-types";

export type BinaryLocator = (name: string) => string | null;
export type BunRunner = (
  command: readonly string[],
  cwd: string,
) => SchedulerCommandResult;

export interface BunProgram {
  readonly locate: BinaryLocator;
  readonly run: BunRunner;
}

export interface DashboardDirectoryOptions {
  readonly cwd?: string | undefined;
  readonly scriptPath?: string | undefined;
  readonly home?: string | undefined;
  readonly env?: Readonly<Record<string, string | undefined>> | undefined;
}

export function isCheckoutDir(directory: string): boolean {
  return (
    isRegularFile(join(directory, "package.json")) &&
    isRegularFile(join(directory, "server.ts"))
  );
}

export function isPrebuiltDir(directory: string): boolean {
  return (
    isRegularFile(join(directory, "server.mjs")) &&
    isRegularFile(join(directory, "index.html"))
  );
}

export function installedDashboardDir(
  home?: string,
  env?: Readonly<Record<string, string | undefined>>,
): string {
  const xdg = (env ?? process.env)["XDG_DATA_HOME"]?.trim();
  if (xdg) {
    return join(
      resolve(expandHomePath(xdg)),
      "agent-introspection",
      "dashboard",
    );
  }
  return join(
    resolve(home ?? homedir()),
    ".local",
    "share",
    "agent-introspection",
    "dashboard",
  );
}

export function installedDashboardCandidates(
  options?: DashboardDirectoryOptions,
): string[] {
  const raw: string[] = [];
  const anchors = [
    options?.scriptPath ?? process.argv[1],
    fileURLToPath(import.meta.url),
  ];
  for (const anchor of anchors) {
    if (!anchor) continue;
    const real = safeRealpath(anchor);
    raw.push(join(dirname(dirname(real)), "dashboard"));
  }
  raw.push(installedDashboardDir(options?.home, options?.env));
  return [...new Set(raw)];
}

export function dashboardDirectory(
  repo?: string | null,
  options?: DashboardDirectoryOptions,
): string {
  if (repo == null) {
    const localCheckout = join(
      resolve(options?.cwd ?? process.cwd()),
      "dashboard",
    );
    if (isCheckoutDir(localCheckout)) return localCheckout;
    for (const candidate of installedDashboardCandidates(options)) {
      if (isPrebuiltDir(candidate)) return candidate;
    }
    throw new Error(
      "no dashboard checkout in current directory and no pre-built dashboard bundle found: " +
        "install @adam-jackson-cf/agent-introspection or pass --repo <checkout>",
    );
  }
  const base = resolve(expandHomePath(repo));
  const checkout = join(base, "dashboard");
  if (isCheckoutDir(checkout)) return checkout;
  if (isPrebuiltDir(base)) return base;
  const built = join(checkout, "dist");
  if (isPrebuiltDir(built)) return built;
  throw new Error(
    `${repo} is not an agent-introspection checkout (no dashboard/package.json ` +
      "and server.ts) or pre-built dashboard bundle: pass --repo <checkout>",
  );
}

/**
 * Return `[executable, entryArg, needsBuild]` for the dashboard service.
 * Uses `node` + `server.mjs` for pre-built bundles; for source checkouts uses
 * `bun` + `server.ts` when Bun is on PATH, falling back to `node` + `dist/server.mjs`.
 */
export function resolveDashboardRuntime(
  directory: string,
  program: BunProgram,
): readonly [string, string, boolean] {
  if (isPrebuiltDir(directory) && !isCheckoutDir(directory)) {
    const node = program.locate("node");
    if (node !== null) return [node, "server.mjs", false];
    const bun = program.locate("bun");
    if (bun !== null) return [bun, "server.mjs", false];
    throw new Error(
      "node not found on PATH for pre-built dashboard bundle: install Node.js >=18",
    );
  }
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

export function manualStartCommand(
  config: AppConfig,
  directory: string,
  configPath?: string | null,
  entry?: string,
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
  if (entry?.endsWith(".mjs")) {
    return `${envParts.join(" ")} node ${shlexQuote(join(directory, entry))}`;
  }
  return `${envParts.join(" ")} bun run --cwd ${shlexQuote(directory)} start`;
}
