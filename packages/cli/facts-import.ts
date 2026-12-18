/**
 * CLI handler and option builder for `agent-introspection facts import`.
 *
 * Parity port of `_build_import_options` and `_import_command` in
 * `src/agent_introspection/cli/facts.py`.
 */

import { homedir } from "node:os";
import { join, resolve } from "node:path";

import { FactsError, type SqlRunner } from "../core/clickhouse";
import { ConfigurationError } from "../core/config";
import {
  ROLLUP_HISTORY_DAYS,
  backfillDailyRollups,
  refreshSnapshots,
} from "../facts/store";
import {
  DEFAULT_DAYS,
  discoverSources,
  importTraces,
  parseSourceArg,
  type ImportOptions,
  type SourceOverride,
} from "../facts/trace-import";
import {
  SUPPORTED_HARNESSES,
  normalizeHarnessName,
  type SupportedHarness,
} from "../facts/trace-import-rows";
import {
  CliValidationError,
  boolArg,
  intArg,
  optIntArg,
  optStrArg,
  strListArg,
  type ParsedArgs,
} from "./args";

export function resolveConfigPath(raw: string | null): string | null {
  if (!raw) return null;
  if (raw === "~") return resolve(homedir());
  if (raw.startsWith("~/") || raw.startsWith("~\\")) {
    return resolve(join(homedir(), raw.slice(2)));
  }
  return resolve(raw);
}

function wrapValidation<T>(fn: () => T): T {
  try {
    return fn();
  } catch (error) {
    if (
      error instanceof CliValidationError ||
      error instanceof FactsError ||
      error instanceof ConfigurationError
    ) {
      throw error;
    }
    const message = error instanceof Error ? error.message : String(error);
    throw new CliValidationError(message, { cause: error });
  }
}

function parseSources(rawSources: readonly string[]): SourceOverride[] {
  return rawSources.map((item) => wrapValidation(() => parseSourceArg(item)));
}

function resolveHarnesses(
  rawHarnesses: readonly string[],
  sources: readonly SourceOverride[],
  noDefaults: boolean,
): readonly SupportedHarness[] {
  if (rawHarnesses.length > 0) {
    const normalized = rawHarnesses.map((entry) =>
      wrapValidation(() => normalizeHarnessName(entry)),
    );
    return Array.from(new Set(normalized));
  }
  if (sources.length > 0 && noDefaults) {
    return Array.from(new Set(sources.map((src) => src.harness)));
  }
  return SUPPORTED_HARNESSES;
}

/** Build validated `ImportOptions` from parsed `facts import` CLI arguments. */
export function buildImportOptions(args: ParsedArgs): ImportOptions {
  const rawHarnesses = strListArg(args, "harness");
  const sources = parseSources(strListArg(args, "source"));
  const noDefaults = boolArg(args, "no_defaults");
  const harnesses = resolveHarnesses(rawHarnesses, sources, noDefaults);
  return {
    harnesses,
    sources,
    useDefaults: !noDefaults,
    days: optIntArg(args, "days") ?? DEFAULT_DAYS,
    since: optStrArg(args, "since"),
    until: optStrArg(args, "until"),
    maxFilesPerHarness: Math.max(0, intArg(args, "max_files", 0)),
    hostName: optStrArg(args, "host"),
    dryRun: boolArg(args, "dry_run"),
    includeExisting: boolArg(args, "include_existing"),
    refresh: !boolArg(args, "no_refresh"),
  };
}

/** Execute `facts import` in discover, dry-run, or live ClickHouse mode. */
export async function runImportCommand(
  args: ParsedArgs,
  resolveRunner: () => SqlRunner,
  diagnostic: (message: string) => void,
): Promise<Record<string, unknown>> {
  const options = buildImportOptions(args);
  if (boolArg(args, "discover")) {
    return wrapValidation(() => discoverSources(options)) as unknown as Record<
      string,
      unknown
    >;
  }
  const run = resolveRunner();
  try {
    const report = await importTraces(run, options, {
      progress: diagnostic,
      refreshSnapshots: async (sqlRun) => {
        await refreshSnapshots(sqlRun);
      },
      backfillDailyRollups: async (sqlRun, params) => {
        const res = await backfillDailyRollups(sqlRun, params);
        return res as unknown as Record<string, unknown>;
      },
      rollupHistoryDays: ROLLUP_HISTORY_DAYS,
    });
    return report as unknown as Record<string, unknown>;
  } catch (error) {
    if (
      error instanceof CliValidationError ||
      error instanceof FactsError ||
      error instanceof ConfigurationError
    ) {
      throw error;
    }
    const message = error instanceof Error ? error.message : String(error);
    throw new CliValidationError(message, { cause: error });
  }
}
