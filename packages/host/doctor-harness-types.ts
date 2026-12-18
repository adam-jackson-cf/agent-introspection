/**
 * Shared types, constants, and guard wrappers for harness doctor checks.
 * Ported from `src/agent_introspection/host/doctor_harness.py`.
 */

import { homedir } from "node:os";
import type { AppConfig } from "../core/config";
import {
  installedVersion as defaultInstalledVersion,
  locateBinary,
  type ConfigFile,
} from "./profiles";

export const STATUSES = ["pass", "warn", "fail", "off", "info"] as const;
export type CheckStatus = (typeof STATUSES)[number];

export const VERSION_TIMEOUT_SECONDS = 5;
export const LAST_SEEN_DAYS = 7;
export const RAISED_FIX =
  "the check could not run: fix the cause its error class names, then rerun doctor";
export const MISSING = "missing";

const STATUS_RANK: Readonly<Record<string, number>> = {
  pass: 0,
  info: 1,
  off: 2,
  warn: 3,
  fail: 4,
};

export interface Check {
  readonly name: string;
  readonly status: string;
  readonly detail: string;
  readonly fix: string;
  readonly [key: string]: unknown;
}

export type Which = (binary: string) => string | null;
export type VersionProbe = (argv: readonly string[]) => string;

export interface VersionRunResult {
  readonly stdout: string;
  readonly stderr: string;
  readonly returncode?: number | undefined;
}

export type VersionRunner = (argv: readonly string[]) => VersionRunResult;

export interface HarnessProbes {
  readonly which: Which;
  readonly version: VersionProbe;
  readonly environ: Readonly<Record<string, string | undefined>>;
  readonly home: string;
}

export interface TelemetryServiceCounts {
  spans: number;
  logs: number;
  last_seen: number;
}

export interface HostResourceCounts {
  total_spans: number;
  with_host: number;
}

export interface Telemetry {
  readonly counts: Readonly<Record<string, Readonly<TelemetryServiceCounts>>>;
  readonly divergence: Readonly<Record<string, number>>;
  readonly hostResources: Readonly<
    Record<string, Readonly<HostResourceCounts>>
  >;
  readonly divergenceError: string;
  readonly hostResourcesError: string;
  readonly skipped: string;
  readonly error: string;
}

export interface HarnessContext {
  readonly config: AppConfig;
  readonly enabled: readonly string[];
  readonly telemetry: Telemetry;
  readonly probes: HarnessProbes;
  readonly now: number;
  readonly configPath?: string | null | undefined;
}

export interface LoadedFile {
  readonly spec: ConfigFile;
  readonly path: string;
  readonly document: Readonly<Record<string, unknown>>;
  readonly table: Readonly<Record<string, unknown>>;
  readonly error: string;
}

export const SYSTEM_HARNESS: HarnessProbes = {
  which: (binary: string) => locateBinary(binary),
  version: (argv: readonly string[]) => defaultInstalledVersion(argv),
  get environ(): Readonly<Record<string, string | undefined>> {
    return process.env;
  },
  get home(): string {
    return homedir();
  },
};

export function createTelemetry(partial: Partial<Telemetry> = {}): Telemetry {
  return {
    counts: partial.counts ?? {},
    divergence: partial.divergence ?? {},
    hostResources: partial.hostResources ?? {},
    divergenceError: partial.divergenceError ?? "",
    hostResourcesError: partial.hostResourcesError ?? "",
    skipped: partial.skipped ?? "",
    error: partial.error ?? "",
  };
}

export function isPlainRecord(
  value: unknown,
): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function compareCodePoints(a: string, b: string): number {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

/** Structural value equality matching Python `==` for config tables and scalars. */
export function deepEqual(left: unknown, right: unknown): boolean {
  if (Object.is(left, right)) return true;
  if (Array.isArray(left) && Array.isArray(right)) {
    return (
      left.length === right.length &&
      left.every((item, idx) => deepEqual(item, right[idx]))
    );
  }
  if (!isPlainRecord(left) || !isPlainRecord(right)) return false;
  const leftKeys = Object.keys(left);
  const rightKeys = Object.keys(right);
  if (leftKeys.length !== rightKeys.length) return false;
  return leftKeys.every(
    (key) => Object.hasOwn(right, key) && deepEqual(left[key], right[key]),
  );
}

export function errorTypeName(error: unknown): string {
  if (error instanceof Error && error.name) return error.name;
  return "Error";
}

export function check(
  name: string,
  status: string,
  detail: string,
  fix = "",
  extra?: Readonly<Record<string, unknown>>,
): Check {
  return { name, status, detail, fix, ...extra };
}

export function guarded(
  name: string,
  produce: () => Check | readonly Check[],
  extra?: Readonly<Record<string, unknown>>,
): Check[] {
  let result: Check | readonly Check[];
  try {
    result = produce();
  } catch (error) {
    return [
      check(
        name,
        "fail",
        `the check raised ${errorTypeName(error)}`,
        RAISED_FIX,
        extra,
      ),
    ];
  }
  const items = Array.isArray(result) ? result : [result];
  return items.map((item) => ({ ...item, ...extra }));
}

export async function guardedAsync(
  name: string,
  produce: () => Promise<Check | readonly Check[]>,
  extra?: Readonly<Record<string, unknown>>,
): Promise<Check[]> {
  let result: Check | readonly Check[];
  try {
    result = await produce();
  } catch (error) {
    return [
      check(
        name,
        "fail",
        `the check raised ${errorTypeName(error)}`,
        RAISED_FIX,
        extra,
      ),
    ];
  }
  const items = Array.isArray(result) ? result : [result];
  return items.map((item) => ({ ...item, ...extra }));
}

export function worst(statuses: Iterable<string>): string {
  let best = "pass";
  let bestRank = -1;
  for (const status of statuses) {
    const rank = STATUS_RANK[status] ?? 0;
    if (rank > bestRank) {
      bestRank = rank;
      best = status;
    }
  }
  return best;
}
