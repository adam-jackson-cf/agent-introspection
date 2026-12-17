/**
 * Facts store lifecycle operations: install, refresh, sync, backfill, verify, compare, status.
 *
 * Exact async TypeScript port of `src/agent_introspection/facts/store.py`.
 */

import { FactsError, type SqlRunner } from "../core/clickhouse";
import { enabledHarnesses, hiddenSignals, loadRegistry } from "./registry";
import {
  ROLLUP_HISTORY_DAYS,
  ROLLUP_TABLE,
  backfillDailyRollups,
  backfillMigratedRollupHistory,
  existingRollupColumns,
  toIsoDate,
  type BackfillDailyRollupsResult,
} from "./rollups";
import {
  DATABASE,
  LOADERS,
  SELECT_FILES,
  SNAPSHOTS,
  backfillStatement,
  backfillWindows,
  commandShapeSql,
  formatUtcDateTime,
} from "./schema";
import {
  backfillCountStatement,
  installStatements,
  refreshPlan,
} from "./store-plan";
import {
  defaultSleep,
  refreshAll,
  refreshSnapshots,
  type AsyncSleep,
} from "./store-refresh";
import { compareSnapshots, verify, type CompareResult } from "./store-status";

export {
  INSERT_CHUNK_BYTES,
  INSERT_CHUNK_ROWS,
  SYSTEM_CLICKHOUSE,
  FactsError,
  RefreshStillRunningError,
  StatementTimeoutError,
  clickhousePassword,
  httpRunner,
  insertChunks,
  runner,
  splitStatements,
  sqlString,
  type ClickHouseAccess,
  type LocalCommandRunner,
  type SqlRunner,
} from "../core/clickhouse";
export * from "./registry";
export * from "./rollups";
export * from "./schema";
export * from "./store-plan";
export {
  refresh,
  refreshAll,
  refreshNamed,
  refreshSnapshots,
  refreshView,
  refreshWithRetry,
  sync,
  type AsyncSleep,
  type RefreshPlanEntry,
  type RefreshViewOptions,
  type SyncOptions,
  type SyncResult,
} from "./store-refresh";
export {
  dropStaleScratchDatabases,
  status,
  verify,
  type CompareResult,
  type SnapshotCompareEntry,
  type StoreStatus,
  type VerifyOptions,
  type VerifyResult,
} from "./store-status";
export { commandShapeSql, loadRegistry };

const MS_PER_DAY = 86_400_000;

export interface InstallOptions {
  readonly enabled?: readonly string[] | null | undefined;
  readonly sleep?: AsyncSleep | undefined;
}

export interface InstallResult {
  readonly database: string;
  readonly loaders: string[];
  readonly snapshots: string[];
  readonly rollups: string[];
  readonly rollup_migration: BackfillDailyRollupsResult | null;
  readonly registry: { readonly signals: number; readonly support: number };
  readonly harnesses: {
    readonly enabled: string[];
    readonly hidden_signals: string[];
  };
}

export interface BackfillOptions {
  readonly days: number;
  readonly now?: Date | undefined;
  readonly progress?: ((message: string) => void) | undefined;
  readonly sleep?: AsyncSleep | undefined;
}

export interface BackfillResult {
  readonly start: string;
  readonly end: string;
  readonly rows: Record<string, number>;
}

export async function compare(
  run: SqlRunner,
  sleep: AsyncSleep = defaultSleep,
): Promise<CompareResult> {
  return compareSnapshots(run, () => refreshSnapshots(run, sleep));
}

export async function install(
  run: SqlRunner,
  options: InstallOptions = {},
): Promise<InstallResult> {
  const enabled = options.enabled ?? null;
  const sleep = options.sleep ?? defaultSleep;
  await verify(run, { enabled });
  const columnsBeforeInstall = await existingRollupColumns(run);
  for (const statement of installStatements(enabled)) {
    await run(statement);
  }
  await refreshAll(run, refreshPlan(), sleep);
  let rollupMigration: BackfillDailyRollupsResult | null;
  try {
    rollupMigration = await backfillMigratedRollupHistory(
      run,
      columnsBeforeInstall,
    );
  } catch (error) {
    if (error instanceof FactsError) {
      throw new FactsError(
        "rollup columns were added but rebuilding rollups older than " +
          `${ROLLUP_HISTORY_DAYS} days failed; finish it with ` +
          "`agent-introspection facts backfill --days <days of retained history>`: " +
          error.message,
      );
    }
    throw error;
  }
  const registry = loadRegistry();
  const harnesses = enabledHarnesses(registry, enabled);
  const hidden = Array.from(
    new Set(
      hiddenSignals(registry, harnesses).map((row) => String(row["signal"])),
    ),
  );
  return {
    database: DATABASE,
    loaders: LOADERS.map((loader) => loader.name),
    snapshots: SNAPSHOTS.map((snapshot) => `${snapshot.view}_snapshot`),
    rollups: [ROLLUP_TABLE],
    rollup_migration: rollupMigration,
    registry: {
      signals: registry.signals.length,
      support: registry.support.length,
    },
    harnesses: {
      enabled: [...harnesses],
      hidden_signals: hidden,
    },
  };
}

function utcDayFloor(dt: Date): Date {
  return new Date(
    Date.UTC(dt.getUTCFullYear(), dt.getUTCMonth(), dt.getUTCDate()),
  );
}

interface BackfillTableContext {
  readonly target: string;
  readonly windows: readonly [Date, Date][];
  readonly tableNum: number;
  readonly totalTables: number;
  readonly progress?: ((message: string) => void) | undefined;
}

async function backfillTargetTable(
  run: SqlRunner,
  ctx: BackfillTableContext,
): Promise<void> {
  const { target, windows, tableNum, totalTables, progress } = ctx;
  let reported = 0;
  for (let index = 0; index < windows.length; index += 1) {
    const [lower, upper] = windows[index]!;
    try {
      await run(backfillStatement(target, lower, upper));
    } catch (error) {
      if (error instanceof FactsError) {
        throw new FactsError(
          `backfill of ${target} failed for window ${formatUtcDateTime(lower)}` +
            ` to ${formatUtcDateTime(upper)} UTC (rerun is idempotent): ${error.message}`,
        );
      }
      throw error;
    }
    const done = index + 1;
    const bucket = Math.trunc((done * 10) / windows.length);
    if (progress !== undefined && bucket > reported) {
      reported = bucket;
      progress(
        `facts backfill: ${target} (table ${tableNum} of ${totalTables}): ` +
          `${Math.trunc((done * 100) / windows.length)}%`,
      );
    }
  }
}

export async function backfill(
  run: SqlRunner,
  options: BackfillOptions,
): Promise<BackfillResult> {
  const end = options.now ?? new Date();
  const start = utcDayFloor(
    new Date(end.getTime() - options.days * MS_PER_DAY),
  );
  const startSql = formatUtcDateTime(start);
  const endSql = formatUtcDateTime(end);
  const windows = backfillWindows(start, end);
  const targets = Object.keys(SELECT_FILES);
  const counts: Record<string, number> = {};
  for (let idx = 0; idx < targets.length; idx += 1) {
    const target = targets[idx]!;
    await backfillTargetTable(run, {
      target,
      windows,
      tableNum: idx + 1,
      totalTables: targets.length,
      progress: options.progress,
    });
    const rawCount = await run(
      backfillCountStatement(target, startSql, endSql),
    );
    counts[target] = Number.parseInt(rawCount.trim(), 10);
  }
  const archiveEnd = toIsoDate(
    new Date(end.getTime() - (ROLLUP_HISTORY_DAYS + 1) * MS_PER_DAY),
  );
  const startDate = toIsoDate(start);
  if (startDate <= archiveEnd) {
    await backfillDailyRollups(run, {
      startDate,
      endDate: archiveEnd,
      progress: options.progress,
      includeRollupDates: false,
      tombstoneMissing: true,
    });
  }
  await refreshSnapshots(run, options.sleep);
  return {
    start: start.toISOString(),
    end: end.toISOString(),
    rows: counts,
  };
}
