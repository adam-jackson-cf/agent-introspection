/**
 * Shared CLI context, dependency injection defaults, config loader, and stderr helper.
 *
 * Parity port of `src/agent_introspection/cli/context.py`.
 */

import { loadConfig, type AppConfig } from "../core/config";
import { PACKAGE_VERSION } from "../core/version";
import { SYSTEM_TYPESAFE, type TypeSafeAccess } from "../facts/classify";
import {
  SYSTEM_MACHINE,
  type DashboardOpener,
  type MachineAccess,
} from "../host/doctor";
import { SYSTEM_HOST, type SchedulerHost } from "../host/schedule";
import { SYSTEM_OMP, type OmpProgram } from "../host/telemetry-install";
import { optStrArg, type ParsedArgs } from "./args";

export {
  PACKAGE_VERSION,
  SYSTEM_HOST,
  SYSTEM_MACHINE,
  SYSTEM_OMP,
  SYSTEM_TYPESAFE,
  type DashboardOpener,
  type MachineAccess,
  type OmpProgram,
  type SchedulerHost,
  type TypeSafeAccess,
};

export interface CliContext {
  readonly omp: OmpProgram;
  readonly scheduler: SchedulerHost;
  readonly typesafe: TypeSafeAccess;
  readonly machine: MachineAccess;
  readonly diagnostic: (message: string) => void;
  readonly stdout: (line: string) => void;
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly home?: string | undefined;
}

export type CliContextOverrides = Partial<CliContext>;

export type Handler = (
  args: ParsedArgs,
  ctx: CliContext,
) => Record<string, unknown> | Promise<Record<string, unknown>>;

/** Write a single diagnostic line to stderr. */
export function diagnostic(message: string): void {
  process.stderr.write(`${message}\n`);
}

/** Write a single output line to stdout. */
export function writeStdout(line: string): void {
  process.stdout.write(`${line}\n`);
}

/** Load the AppConfig referenced by `--config` (or default config location). */
export function appConfig(args: ParsedArgs): AppConfig {
  const cfgPath = optStrArg(args, "config");
  return loadConfig(cfgPath ?? undefined);
}

/** Build a `CliContext` merging optional test/caller overrides onto system defaults. */
export function defaultCliContext(
  overrides: CliContextOverrides = {},
): CliContext {
  return {
    omp: overrides.omp ?? SYSTEM_OMP,
    scheduler: overrides.scheduler ?? SYSTEM_HOST,
    typesafe: overrides.typesafe ?? SYSTEM_TYPESAFE,
    machine: overrides.machine ?? SYSTEM_MACHINE,
    diagnostic: overrides.diagnostic ?? diagnostic,
    stdout: overrides.stdout ?? writeStdout,
    env: overrides.env ?? process.env,
    home: overrides.home,
  };
}
