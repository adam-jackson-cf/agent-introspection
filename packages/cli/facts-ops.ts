/**
 * Handlers for `facts sync`, `facts classify`, `facts backup`, `facts restore`,
 * and `facts cluster-errors`.
 *
 * Parity port of helper operations in `src/agent_introspection/cli/facts.py`.
 */

import type { SqlRunner } from "../core/clickhouse";
import type { AppConfig } from "../core/config";
import { redactErrorText } from "../core/egress";
import {
  DEFAULT_RETENTION_DAYS,
  backupFacts,
  defaultBackupDir,
  restoreFacts,
} from "../facts/backup";
import {
  JevUnavailableError,
  apiKey,
  httpPoster,
  run as runClassify,
  type TypeSafeAccess,
} from "../facts/classify";
import {
  DEFAULT_MAX_CLUSTERS,
  DEFAULT_MIN_CLUSTER_COUNT,
  DEFAULT_SIMILARITY_THRESHOLD,
  summarizeErrorClusters,
  type ErrorRecord,
} from "../facts/error-clustering";
import { DATABASE } from "../facts/store";
import {
  CliValidationError,
  boolArg,
  floatArg,
  intArg,
  optStrArg,
  strArg,
  type ParsedArgs,
} from "./args";

const SPOOLED_LOADER = "load_hook_events";

export interface LabelOptions {
  readonly days: number;
  readonly limit: number;
  readonly relabel: boolean;
  readonly retryFailed: boolean;
}

/** Run Jev prompt classification, skipping gracefully if disabled or unavailable. */
export async function runClassifyLabels(
  run: SqlRunner,
  config: AppConfig,
  access: TypeSafeAccess,
  options: LabelOptions,
  diagnostic: (message: string) => void,
): Promise<Record<string, unknown>> {
  const command = config.labelsTypesafeKeyCommand;
  if (command === null) {
    return {
      status: "off",
      reason: "no [labels] typesafe_key_command (optional)",
    };
  }
  try {
    const result = await runClassify(run, {
      days: options.days,
      limit: options.limit,
      key: () => apiKey(command, access),
      post: (body, key) => httpPoster(body, key, access),
      relabel: options.relabel,
      retryFailed: options.retryFailed,
    });
    return result as unknown as Record<string, unknown>;
  } catch (error) {
    if (error instanceof JevUnavailableError) {
      diagnostic(redactErrorText(`prompt labels skipped: ${error.message}`));
      return { status: "skipped", reason: error.message };
    }
    throw error;
  }
}

/** Refresh the spooled hook-events loader and classify newly exported prompts. */
export async function runFactsSync(
  args: ParsedArgs,
  run: SqlRunner,
  config: AppConfig,
  access: TypeSafeAccess,
  diagnostic: (message: string) => void,
): Promise<Record<string, unknown>> {
  await run(`SYSTEM REFRESH VIEW ${DATABASE}.${SPOOLED_LOADER}`);
  await run(`SYSTEM WAIT VIEW ${DATABASE}.${SPOOLED_LOADER}`);
  const labels = await runClassifyLabels(
    run,
    config,
    access,
    {
      days: 2,
      limit: 60,
      relabel: false,
      retryFailed: boolArg(args, "retry_failed"),
    },
    diagnostic,
  );
  return { labels };
}

/** Export raw introspection history older than the retention cutoff. */
export async function runFactsBackup(
  args: ParsedArgs,
  run: SqlRunner,
): Promise<Record<string, unknown>> {
  const targetDir = optStrArg(args, "dir") ?? defaultBackupDir();
  const olderThanDays = intArg(args, "older_than_days", DEFAULT_RETENTION_DAYS);
  try {
    const result = await backupFacts(run, targetDir, { olderThanDays });
    return result as unknown as Record<string, unknown>;
  } catch (error) {
    if (error instanceof RangeError) {
      throw new CliValidationError(error.message, { cause: error });
    }
    throw error;
  }
}

/** Restore raw introspection tables from a backup directory. */
export async function runFactsRestore(
  args: ParsedArgs,
  run: SqlRunner,
): Promise<Record<string, unknown>> {
  const result = await restoreFacts(run, strArg(args, "dir"));
  return result as unknown as Record<string, unknown>;
}

function parseErrorRecord(line: string): ErrorRecord {
  const row = JSON.parse(line) as Record<string, unknown>;
  return {
    signature: String(row["failure_signature"] ?? ""),
    count: Number.parseInt(String(row["n"] ?? "1"), 10) || 1,
    command_head: String(row["command_head"] ?? ""),
    error_category: String(row["error_category"] ?? "other_error"),
    harness: String(row["harness"] ?? ""),
    project_bucket: String(row["project_bucket"] ?? ""),
  };
}

/** Query ClickHouse tool failure signatures and cluster them locally. */
export async function runClusterErrors(
  args: ParsedArgs,
  run: SqlRunner,
): Promise<Record<string, unknown>> {
  const days = Math.max(1, intArg(args, "days", 30));
  const categoryFilter = boolArg(args, "all_categories")
    ? ""
    : "AND error_category = 'other_error'";
  const sql =
    "SELECT failure_signature, command_head, error_category, harness, project_bucket, " +
    "toUInt64(count()) AS n " +
    `FROM ${DATABASE}.tool_calls_snapshot ` +
    "WHERE outcome IN ('failed', 'policy_blocked') AND failure_signature != '' " +
    `AND ts >= now64(9) - INTERVAL ${days} DAY ${categoryFilter} ` +
    "GROUP BY failure_signature, command_head, error_category, harness, project_bucket " +
    "FORMAT JSONEachRow";
  const raw = await run(sql);
  const records = raw
    .split(/\r?\n/)
    .filter((line) => line.trim().length > 0)
    .map(parseErrorRecord);
  try {
    const summary = summarizeErrorClusters(records, {
      similarityThreshold: floatArg(
        args,
        "threshold",
        DEFAULT_SIMILARITY_THRESHOLD,
      ),
      minClusterCount: intArg(args, "min_count", DEFAULT_MIN_CLUSTER_COUNT),
      maxClusters: intArg(args, "max_clusters", DEFAULT_MAX_CLUSTERS),
    });
    return summary as unknown as Record<string, unknown>;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new CliValidationError(message, { cause: error });
  }
}
