/**
 * Sliding-window archive SQL statement builders for daily anchor rollup backfills.
 *
 * Parity port of archive helpers in `src/agent_introspection/facts/rollups.py`.
 */

import { FactsError, splitStatements } from "../core/clickhouse";
import {
  ROLLUP_ARCHIVE_DIAGNOSTICS_VIEW,
  ROLLUP_ARCHIVE_SESSION_BUCKET_VIEWS,
  ROLLUP_ARCHIVE_SESSION_BUCKETS_TABLE,
  ROLLUP_ARCHIVE_VIEWS,
  ROLLUP_NON_EMPTY_PREDICATE,
  ROLLUP_TABLE,
  addUtcDays,
  renderRollupSelect,
  toIsoDate,
  type DateInput,
} from "./rollups-ddl";
import {
  DATABASE,
  REFRESH_SETTINGS,
  SNAPSHOT_DAYS,
  SNAPSHOTS,
  type Snapshot,
} from "./schema-constants";
import { renderViewSql } from "./schema-snapshots";

const SESSION_BUCKETS_REF_RE = new RegExp(
  `\\b${DATABASE}\\.session_buckets\\b`,
  "g",
);

function rollupArchiveSnapshots(): readonly Snapshot[] {
  const byView = new Map(
    SNAPSHOTS.map((snapshot) => [snapshot.view, snapshot]),
  );
  return ROLLUP_ARCHIVE_VIEWS.map((view) => {
    const snapshot = byView.get(view);
    if (snapshot === undefined) {
      throw new Error(`missing archive snapshot definition: ${view}`);
    }
    return snapshot;
  });
}

function rollupRawFilters(startDay: string, endDay: string): string {
  const padStart = `${addUtcDays(startDay, -1)} 00:00:00`;
  const padEnd = `${addUtcDays(endDay, 2)} 00:00:00`;
  const tsBound =
    `ts >= toDateTime64('${padStart}', 9, 'UTC') AND ts < toDateTime64('${padEnd}', 9, 'UTC')`.replaceAll(
      "'",
      "\\'",
    );
  const hookBound = (
    `occurred_at >= toDateTime64('${padStart}', 6, 'UTC') ` +
    `AND occurred_at < toDateTime64('${padEnd}', 6, 'UTC')`
  ).replaceAll("'", "\\'");
  return (
    `additional_table_filters = {'${DATABASE}.spans': '${tsBound}', ` +
    `'${DATABASE}.logs': '${tsBound}', ` +
    `'${DATABASE}.hook_events': '${hookBound}', ` +
    `'${DATABASE}.prompt_labels': '${tsBound}'}`
  );
}

export function rollupArchiveContextWindow(
  day: DateInput,
): readonly [string, string] {
  const iso = toIsoDate(day);
  return [addUtcDays(iso, -(SNAPSHOT_DAYS - 1)), iso];
}

export function rollupArchiveSourceViewSql(view: string): string {
  const allowed: readonly string[] = ROLLUP_ARCHIVE_SESSION_BUCKET_VIEWS;
  if (!allowed.includes(view)) {
    throw new RangeError(`unsupported archive source view: ${view}`);
  }
  const header = `CREATE OR REPLACE VIEW ${DATABASE}.${view} AS`;
  const archiveHeader = `CREATE OR REPLACE VIEW ${DATABASE}.${view}_archive_src AS`;
  for (const statement of splitStatements(renderViewSql("003_views.sql"))) {
    if (statement.includes(header)) {
      if (!statement.match(SESSION_BUCKETS_REF_RE)) {
        throw new FactsError(
          `003_views.sql view ${view} missing ${DATABASE}.session_buckets`,
        );
      }
      const replaced = statement.replace(header, () => archiveHeader);
      return replaced.replace(
        SESSION_BUCKETS_REF_RE,
        `${DATABASE}.${ROLLUP_ARCHIVE_SESSION_BUCKETS_TABLE}`,
      );
    }
  }
  throw new FactsError(`003_views.sql missing expected ${view} view header`);
}

function rollupArchiveSourceView(view: string): string {
  const allowed: readonly string[] = ROLLUP_ARCHIVE_SESSION_BUCKET_VIEWS;
  return allowed.includes(view) ? `${view}_archive_src` : view;
}

export function rollupArchiveDiagnosticsViewSql(): string {
  let sql = renderViewSql("005_diagnostics.sql");
  const header = `CREATE OR REPLACE VIEW ${DATABASE}.task_diagnostics AS`;
  const archiveHeader = `CREATE OR REPLACE VIEW ${DATABASE}.${ROLLUP_ARCHIVE_DIAGNOSTICS_VIEW} AS`;
  if (!sql.includes(header)) {
    throw new FactsError(
      "005_diagnostics.sql missing expected task_diagnostics view header",
    );
  }
  sql = sql.replace(header, () => archiveHeader);
  for (const view of ROLLUP_ARCHIVE_VIEWS) {
    sql = sql.replaceAll(
      `${DATABASE}.${view}_snapshot`,
      `${DATABASE}.${view}_archive`,
    );
  }
  const tasksFrom = `        FROM ${DATABASE}.task_outcomes_archive\n    ),\n    task_windows AS (`;
  if (!sql.includes(tasksFrom)) {
    throw new FactsError(
      "005_diagnostics.sql missing expected tasks CTE before task_windows",
    );
  }
  const hygieneCutoff =
    "toDateTime64(addDays(toDate({hygiene_end:String}), 1), 9, 'UTC')";
  const tasksFiltered =
    `        FROM ${DATABASE}.task_outcomes_archive\n` +
    `        WHERE start_ts < ${hygieneCutoff}\n` +
    "    ),\n" +
    "    task_windows AS (";
  sql = sql.replace(tasksFrom, () => tasksFiltered);
  return sql.replace(
    SESSION_BUCKETS_REF_RE,
    `${DATABASE}.${ROLLUP_ARCHIVE_SESSION_BUCKETS_TABLE}`,
  );
}

export function rollupArchiveSetupStatements(): string[] {
  const snapshots = rollupArchiveSnapshots();
  return [
    `DROP VIEW IF EXISTS ${DATABASE}.${ROLLUP_ARCHIVE_DIAGNOSTICS_VIEW}`,
    ...ROLLUP_ARCHIVE_SESSION_BUCKET_VIEWS.map(
      (view) => `DROP VIEW IF EXISTS ${DATABASE}.${view}_archive_src`,
    ),
    `DROP TABLE IF EXISTS ${DATABASE}.${ROLLUP_ARCHIVE_SESSION_BUCKETS_TABLE} SYNC`,
    ...snapshots.map(
      (snapshot) =>
        `DROP TABLE IF EXISTS ${DATABASE}.${snapshot.view}_archive SYNC`,
    ),
    `CREATE TABLE ${DATABASE}.${ROLLUP_ARCHIVE_SESSION_BUCKETS_TABLE}` +
      " ENGINE = MergeTree ORDER BY session_id" +
      ` EMPTY AS SELECT * FROM ${DATABASE}.session_buckets`,
    ...snapshots.map(
      (snapshot) =>
        `CREATE TABLE ${DATABASE}.${snapshot.view}_archive ENGINE = MergeTree` +
        ` PARTITION BY toYYYYMMDD(${snapshot.time_column}, 'UTC') ORDER BY ${snapshot.order_by}` +
        ` EMPTY AS SELECT * FROM ${DATABASE}.${snapshot.view}`,
    ),
    ...ROLLUP_ARCHIVE_SESSION_BUCKET_VIEWS.map(rollupArchiveSourceViewSql),
    rollupArchiveDiagnosticsViewSql(),
  ];
}

export function rollupArchiveTeardownStatements(): string[] {
  const snapshots = rollupArchiveSnapshots();
  return [
    `DROP VIEW IF EXISTS ${DATABASE}.${ROLLUP_ARCHIVE_DIAGNOSTICS_VIEW}`,
    ...ROLLUP_ARCHIVE_SESSION_BUCKET_VIEWS.map(
      (view) => `DROP VIEW IF EXISTS ${DATABASE}.${view}_archive_src`,
    ),
    `DROP TABLE IF EXISTS ${DATABASE}.${ROLLUP_ARCHIVE_SESSION_BUCKETS_TABLE} SYNC`,
    ...snapshots.map(
      (snapshot) =>
        `DROP TABLE IF EXISTS ${DATABASE}.${snapshot.view}_archive SYNC`,
    ),
  ];
}

function rollupArchiveLoadDayStatements(day: string): string[] {
  const dayStart = `${day} 00:00:00`;
  const dayEnd = `${addUtcDays(day, 1)} 00:00:00`;
  const dayFilters = rollupRawFilters(day, day);
  return rollupArchiveSnapshots().map(
    (snapshot) =>
      `INSERT INTO ${DATABASE}.${snapshot.view}_archive\n` +
      `SELECT * FROM ${DATABASE}.${rollupArchiveSourceView(snapshot.view)}\n` +
      `WHERE ${snapshot.time_column} >= toDateTime64('${dayStart}', 9, 'UTC')` +
      ` AND ${snapshot.time_column} < toDateTime64('${dayEnd}', 9, 'UTC')\n` +
      `SETTINGS ${REFRESH_SETTINGS}, ${dayFilters}`,
  );
}

function rollupArchiveDropDayStatements(day: string): string[] {
  const partition = day.replaceAll("-", "");
  return rollupArchiveSnapshots().map(
    (snapshot) =>
      `ALTER TABLE ${DATABASE}.${snapshot.view}_archive DROP PARTITION '${partition}'`,
  );
}

function rollupArchiveInsertDayStatement(
  day: string,
  ctxFilters: string,
  tombstoneMissing: boolean,
): string {
  const select = renderRollupSelect({
    sourceView: `${DATABASE}.${ROLLUP_ARCHIVE_DIAGNOSTICS_VIEW}(hygiene_end = '${day}')`,
    whereClause: `WHERE toDate(start_ts, 'UTC') = toDate('${day}')`,
    rollupDateFilter: `date = toDate('${day}')`,
    tombstoneMissing,
  });
  return (
    `INSERT INTO ${DATABASE}.${ROLLUP_TABLE}\n${select}\n` +
    `SETTINGS ${REFRESH_SETTINGS}, ${ctxFilters}`
  );
}

function sortedStrings(values: Iterable<string>): string[] {
  const copy = Array.from(values);
  // oxlint-disable-next-line unicorn/no-array-sort -- Node 18 compatibility
  copy.sort();
  return copy;
}

function appendContextLoads(
  statements: string[],
  activeInCtx: readonly string[],
  loaded: ReadonlySet<string>,
  nextDay: string | null,
): void {
  for (const loadDay of activeInCtx) {
    if (!loaded.has(loadDay)) {
      statements.push(...rollupArchiveLoadDayStatements(loadDay));
    }
  }
  if (nextDay !== null) {
    statements.push(...rollupArchiveLoadDayStatements(nextDay));
  }
}

export function rollupArchiveDayStatements(
  day: DateInput,
  contextDates: readonly DateInput[],
  loadedDays: Iterable<DateInput> = [],
  options: { readonly tombstoneMissing?: boolean } = {},
): string[] {
  const isoDay = toIsoDate(day);
  const [ctxStart, ctxEnd] = rollupArchiveContextWindow(isoDay);
  const nextDay = addUtcDays(ctxEnd, 1);
  const ctxFilters = rollupRawFilters(ctxStart, ctxEnd);
  const loaded = new Set(Array.from(loadedDays, toIsoDate));
  const contextSet = new Set(contextDates.map(toIsoDate));
  const activeInCtx = sortedStrings(
    Array.from(contextSet).filter((d) => d >= ctxStart && d <= ctxEnd),
  );
  const loadNextDay = contextSet.has(nextDay);
  const expired = sortedStrings(
    Array.from(loaded).filter((d) => d < ctxStart || d > ctxEnd),
  );
  const statements: string[] = [];
  for (const oldDay of expired) {
    statements.push(...rollupArchiveDropDayStatements(oldDay));
  }
  statements.push(
    `TRUNCATE TABLE ${DATABASE}.${ROLLUP_ARCHIVE_SESSION_BUCKETS_TABLE}`,
  );
  if (activeInCtx.length > 0 || loadNextDay) {
    statements.push(
      `INSERT INTO ${DATABASE}.${ROLLUP_ARCHIVE_SESSION_BUCKETS_TABLE}\n` +
        `SELECT * FROM ${DATABASE}.session_buckets\n` +
        `SETTINGS ${REFRESH_SETTINGS}, ${ctxFilters}`,
    );
  }
  appendContextLoads(
    statements,
    activeInCtx,
    loaded,
    loadNextDay ? nextDay : null,
  );
  statements.push(
    rollupArchiveInsertDayStatement(
      isoDay,
      ctxFilters,
      options.tombstoneMissing ?? true,
    ),
  );
  if (loadNextDay) {
    statements.push(...rollupArchiveDropDayStatements(nextDay));
  }
  return statements;
}

export function rollupActiveDatesStatement(
  startDate: DateInput,
  endDate: DateInput,
  options: { readonly includeRollupDates?: boolean } = {},
): string {
  const startIso = toIsoDate(startDate);
  const endIso = toIsoDate(endDate);
  const startTs = `${startIso} 00:00:00`;
  const endExcl = `${addUtcDays(endIso, 1)} 00:00:00`;
  const branches = [
    `SELECT toDate(ts, 'UTC') AS d FROM ${DATABASE}.spans ` +
      `WHERE ts >= toDateTime64('${startTs}', 9, 'UTC') ` +
      `AND ts < toDateTime64('${endExcl}', 9, 'UTC')`,
    `SELECT toDate(ts, 'UTC') AS d FROM ${DATABASE}.logs ` +
      `WHERE ts >= toDateTime64('${startTs}', 9, 'UTC') ` +
      `AND ts < toDateTime64('${endExcl}', 9, 'UTC')`,
  ];
  if (options.includeRollupDates ?? true) {
    branches.push(
      `SELECT date AS d FROM ${DATABASE}.${ROLLUP_TABLE} FINAL ` +
        `WHERE date >= toDate('${startIso}') ` +
        `AND date <= toDate('${endIso}') AND ${ROLLUP_NON_EMPTY_PREDICATE}`,
    );
  }
  return (
    `SELECT DISTINCT toString(d) AS day FROM (${branches.join(" UNION DISTINCT ")}) ORDER BY d ` +
    `SETTINGS ${REFRESH_SETTINGS} FORMAT JSONEachRow`
  );
}
