/**
 * Daily anchor rollup refresh, archive backfill, and schema-migration backfill runners.
 *
 * Exact async TypeScript port of `src/agent_introspection/facts/rollups.py`.
 */

import { FactsError, type SqlRunner } from "../core/clickhouse";
import {
  rollupActiveDatesStatement,
  rollupArchiveContextWindow,
  rollupArchiveDayStatements,
  rollupArchiveSetupStatements,
  rollupArchiveTeardownStatements,
} from "./rollups-archive";
import {
  ROLLUP_HISTORY_DAYS,
  ROLLUP_NON_EMPTY_PREDICATE,
  ROLLUP_REFRESHERS,
  ROLLUP_TABLE,
  ROLLUP_TODAY_REFRESHER,
  addUtcDays,
  rollupMigratedColumns,
  toIsoDate,
  type DateInput,
} from "./rollups-ddl";
import { DATABASE } from "./schema-constants";

export * from "./rollups-archive";
export * from "./rollups-ddl";

export interface BackfillDailyRollupsOptions {
  readonly days?: number | undefined;
  readonly startDate?: DateInput | undefined;
  readonly endDate?: DateInput | undefined;
  readonly progress?: ((message: string) => void) | undefined;
  readonly includeRollupDates?: boolean | undefined;
  readonly tombstoneMissing?: boolean | undefined;
}

export interface BackfillDailyRollupsResult {
  readonly start_date: string;
  readonly end_date: string;
  readonly days_processed: number;
  readonly dates: string[];
}

export interface RefreshDailyRollupsOptions {
  readonly includeHistory?: boolean | undefined;
}

export interface BackfillMigratedRollupOptions {
  readonly today?: DateInput | undefined;
  readonly progress?: ((message: string) => void) | undefined;
}

function resolveRollupDates(
  options: BackfillDailyRollupsOptions,
): readonly [string, string] {
  if (options.days !== undefined && options.days < 0) {
    throw new RangeError("days must be non-negative");
  }
  const resolvedEnd =
    options.endDate !== undefined
      ? toIsoDate(options.endDate)
      : toIsoDate(new Date());
  let resolvedStart: string;
  if (options.startDate !== undefined) {
    resolvedStart = toIsoDate(options.startDate);
  } else if (options.days !== undefined) {
    resolvedStart = addUtcDays(resolvedEnd, -options.days);
  } else {
    throw new RangeError("specify days or start_date");
  }
  if (resolvedStart > resolvedEnd) {
    throw new RangeError("start_date must not exceed end_date");
  }
  return [resolvedStart, resolvedEnd];
}

async function fetchActiveDates(
  run: SqlRunner,
  startDate: string,
  endDate: string,
  includeRollupDates: boolean,
): Promise<string[]> {
  const output = await run(
    rollupActiveDatesStatement(startDate, endDate, { includeRollupDates }),
  );
  const dates: string[] = [];
  for (const line of output.split(/\r?\n/)) {
    if (!line.trim()) continue;
    const parsed = JSON.parse(line) as { day?: unknown };
    if (typeof parsed.day === "string") {
      dates.push(toIsoDate(parsed.day));
    }
  }
  return dates;
}

async function runRollupArchiveDay(
  run: SqlRunner,
  day: string,
  contextDates: readonly string[],
  loadedDays: Set<string>,
  tombstoneMissing: boolean,
): Promise<void> {
  const [ctxStart, ctxEnd] = rollupArchiveContextWindow(day);
  const statements = rollupArchiveDayStatements(day, contextDates, loadedDays, {
    tombstoneMissing,
  });
  for (const statement of statements) {
    try {
      await run(statement);
    } catch (error) {
      if (error instanceof FactsError) {
        throw new FactsError(
          `rollup backfill failed for ${day} (rerun is idempotent): ${error.message}`,
        );
      }
      throw error;
    }
  }
  for (const existing of Array.from(loadedDays)) {
    if (existing < ctxStart || existing > ctxEnd) {
      loadedDays.delete(existing);
    }
  }
  for (const ctxDay of contextDates) {
    if (ctxDay >= ctxStart && ctxDay <= ctxEnd) {
      loadedDays.add(ctxDay);
    }
  }
}

async function teardownRollupArchive(
  run: SqlRunner,
  suppressErrors: boolean,
): Promise<void> {
  for (const statement of rollupArchiveTeardownStatements()) {
    try {
      await run(statement);
    } catch (error) {
      if (!(error instanceof FactsError) || !suppressErrors) {
        throw error;
      }
    }
  }
}

/** Refresh the daily anchor rollup materialized views via ClickHouse SYSTEM REFRESH/WAIT. */
export async function refreshDailyRollups(
  run: SqlRunner,
  options: RefreshDailyRollupsOptions = {},
): Promise<{ readonly refreshed: string[] }> {
  const names = options.includeHistory
    ? ROLLUP_REFRESHERS.map((refresher) => refresher.name)
    : [ROLLUP_TODAY_REFRESHER];
  for (const name of names) {
    const target = `${DATABASE}.${name}`;
    await run(`SYSTEM REFRESH VIEW ${target}`);
    await run(`SYSTEM WAIT VIEW ${target}`);
  }
  return { refreshed: [...names] };
}

/** Rebuild daily anchor rollups across active days in the requested date window. */
export async function backfillDailyRollups(
  run: SqlRunner,
  options: BackfillDailyRollupsOptions = {},
): Promise<BackfillDailyRollupsResult> {
  const [resolvedStart, resolvedEnd] = resolveRollupDates(options);
  const includeRollupDates = options.includeRollupDates ?? true;
  const tombstoneMissing = options.tombstoneMissing ?? true;
  const [horizonStart] = rollupArchiveContextWindow(resolvedStart);
  const fetched = await fetchActiveDates(
    run,
    horizonStart,
    addUtcDays(resolvedEnd, 1),
    includeRollupDates,
  );
  // oxlint-disable-next-line unicorn/no-array-sort -- Node 18 compatibility
  const horizonDates = Array.from(new Set(fetched)).sort();
  const activeDates = horizonDates.filter(
    (day) => day >= resolvedStart && day <= resolvedEnd,
  );
  if (activeDates.length === 0) {
    return {
      start_date: resolvedStart,
      end_date: resolvedEnd,
      days_processed: 0,
      dates: [],
    };
  }
  const loadedDays = new Set<string>();
  let failed = false;
  try {
    for (const statement of rollupArchiveSetupStatements()) {
      await run(statement);
    }
    for (let index = 0; index < activeDates.length; index += 1) {
      const day = activeDates[index]!;
      await runRollupArchiveDay(
        run,
        day,
        horizonDates,
        loadedDays,
        tombstoneMissing,
      );
      options.progress?.(
        `facts rollup backfill: ${day} (day ${index + 1}/${activeDates.length})`,
      );
    }
  } catch (error) {
    if (error instanceof FactsError) {
      failed = true;
    }
    throw error;
  } finally {
    await teardownRollupArchive(run, failed);
  }
  return {
    start_date: resolvedStart,
    end_date: resolvedEnd,
    days_processed: activeDates.length,
    dates: activeDates,
  };
}

/** Fetch current column names on `introspection.daily_anchor_rollups`. */
export async function existingRollupColumns(
  run: SqlRunner,
): Promise<Set<string>> {
  const output = await run(
    "SELECT name FROM system.columns " +
      `WHERE database = '${DATABASE}' AND table = '${ROLLUP_TABLE}' FORMAT JSONEachRow`,
  );
  const columns = new Set<string>();
  for (const line of output.split(/\r?\n/)) {
    if (!line.trim()) continue;
    const parsed = JSON.parse(line) as { name?: unknown };
    if (typeof parsed.name === "string") {
      columns.add(parsed.name);
    }
  }
  return columns;
}

function hasAllMigratedColumns(beforeSet: ReadonlySet<string>): boolean {
  for (const col of rollupMigratedColumns()) {
    if (!beforeSet.has(col)) return false;
  }
  return true;
}

function parseFirstDayRow(output: string): string | null {
  for (const line of output.split(/\r?\n/)) {
    if (!line.trim()) continue;
    const parsed = JSON.parse(line) as { day?: unknown };
    return typeof parsed.day === "string" ? parsed.day : null;
  }
  return null;
}

/** Backfill archive rollups older than `ROLLUP_HISTORY_DAYS` when new columns were added. */
export async function backfillMigratedRollupHistory(
  run: SqlRunner,
  columnsBeforeInstall: Iterable<string>,
  options: BackfillMigratedRollupOptions = {},
): Promise<BackfillDailyRollupsResult | null> {
  const beforeSet = new Set(columnsBeforeInstall);
  if (beforeSet.size === 0 || hasAllMigratedColumns(beforeSet)) {
    return null;
  }
  const todayIso =
    options.today !== undefined
      ? toIsoDate(options.today)
      : toIsoDate(new Date());
  const archiveEnd = addUtcDays(todayIso, -(ROLLUP_HISTORY_DAYS + 1));
  const output = await run(
    `SELECT toString(min(date)) AS day FROM ${DATABASE}.${ROLLUP_TABLE} FINAL ` +
      `WHERE date <= toDate('${archiveEnd}') AND ${ROLLUP_NON_EMPTY_PREDICATE} ` +
      "HAVING count() > 0 FORMAT JSONEachRow",
  );
  const firstDay = parseFirstDayRow(output);
  if (firstDay === null) return null;
  return backfillDailyRollups(run, {
    startDate: toIsoDate(firstDay),
    endDate: archiveEnd,
    progress: options.progress,
    includeRollupDates: false,
    tombstoneMissing: true,
  });
}
