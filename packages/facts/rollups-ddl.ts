import { FactsError, splitStatements } from "../core/clickhouse";
import { fill } from "../core/command-shape";
import {
  DATABASE,
  HISTORY_FIRST_OFFSET_MINUTES,
  HISTORY_OFFSET_STEP_MINUTES,
  HISTORY_RETRY_SETTINGS,
  REFRESH_SETTINGS,
  SNAPSHOTS,
  SWEEP_RETRY_SETTINGS,
} from "./schema-constants";
import { loadSqlAsset } from "./sql-assets";

export type DateInput = Date | string;

export interface RollupRefresher {
  readonly name: string;
  readonly schedule: string;
  readonly retry_settings: string;
  readonly depends_on: readonly string[];
  readonly where_clause: string;
  readonly rollup_date_filter: string;
}

function rollupCutoffDate(days: number): string {
  return `toDate(now64(9) - INTERVAL ${days} DAY, 'UTC')`;
}

export const ROLLUP_TABLE = "daily_anchor_rollups";
export const ROLLUP_FILE = "006_rollups.sql";
export const ROLLUP_SELECT_FILE = "select_daily_rollups.sql";
export const ROLLUP_ARCHIVE_VIEWS = [
  "usage_events",
  "task_outcomes",
  "tool_calls",
  "model_calls",
] as const;
export const ROLLUP_ARCHIVE_SESSION_BUCKETS_TABLE = "session_buckets_archive";
export const ROLLUP_ARCHIVE_SESSION_BUCKET_VIEWS = [
  "task_outcomes",
  "tool_calls",
] as const;
export const ROLLUP_ARCHIVE_DIAGNOSTICS_VIEW = "task_diagnostics_archive";
export const ROLLUP_TODAY_REFRESHER = "refresh_daily_anchor_rollups_today";
export const ROLLUP_HISTORY_REFRESHER = "refresh_daily_anchor_rollups_history";
export const ROLLUP_HISTORY_DAYS = 89;
export const ROLLUP_TODAY_DAYS = 2;
export const ROLLUP_TODAY_OFFSET_MINUTES = 39;
export const ROLLUP_HISTORY_OFFSET_MINUTES =
  HISTORY_FIRST_OFFSET_MINUTES + HISTORY_OFFSET_STEP_MINUTES * SNAPSHOTS.length;

const ROLLUP_ADDED_COLUMN_RE = new RegExp(
  `ALTER TABLE ${DATABASE}\\.${ROLLUP_TABLE} ADD COLUMN IF NOT EXISTS (\\w+)`,
  "g",
);
const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const MS_PER_DAY = 86_400_000;

const pad2 = (n: number): string => String(n).padStart(2, "0");

export function toIsoDate(value: DateInput): string {
  if (typeof value === "string") {
    if (!ISO_DATE_RE.test(value)) {
      throw new RangeError(`invalid ISO date: ${JSON.stringify(value)}`);
    }
    return value;
  }
  return (
    `${value.getUTCFullYear()}-${pad2(value.getUTCMonth() + 1)}-` +
    pad2(value.getUTCDate())
  );
}

export function addUtcDays(isoDate: string, days: number): string {
  const ms = Date.parse(`${isoDate}T00:00:00Z`) + days * MS_PER_DAY;
  return toIsoDate(new Date(ms));
}

export function rollupNonEmptyPredicate(alias = ""): string {
  const columns = ["tasks", "cost_usd", "input_tokens", "output_tokens"];
  return `(${columns.map((col) => `${alias}${col} > 0`).join(" OR ")})`;
}

export const ROLLUP_NON_EMPTY_PREDICATE = rollupNonEmptyPredicate();

export const ROLLUP_REFRESHERS: readonly RollupRefresher[] = [
  {
    name: ROLLUP_HISTORY_REFRESHER,
    schedule: `EVERY 1 DAY OFFSET ${ROLLUP_HISTORY_OFFSET_MINUTES} MINUTE`,
    retry_settings: HISTORY_RETRY_SETTINGS,
    depends_on: [
      "refresh_task_diagnostics_history",
      "refresh_task_diagnostics_recent",
    ],
    where_clause: `WHERE toDate(start_ts, 'UTC') >= ${rollupCutoffDate(ROLLUP_HISTORY_DAYS)}`,
    rollup_date_filter: `date >= ${rollupCutoffDate(ROLLUP_HISTORY_DAYS)}`,
  },
  {
    name: ROLLUP_TODAY_REFRESHER,
    schedule: `EVERY 1 HOUR OFFSET ${ROLLUP_TODAY_OFFSET_MINUTES} MINUTE`,
    retry_settings: SWEEP_RETRY_SETTINGS,
    depends_on: ["refresh_task_diagnostics_recent"],
    where_clause: `WHERE toDate(start_ts, 'UTC') >= ${rollupCutoffDate(ROLLUP_TODAY_DAYS)}`,
    rollup_date_filter: `date >= ${rollupCutoffDate(ROLLUP_TODAY_DAYS)}`,
  },
];

export interface RenderRollupSelectOptions {
  readonly sourceView: string;
  readonly whereClause: string;
  readonly rollupDateFilter: string;
  readonly tombstoneMissing?: boolean;
}

export function renderRollupSelect(options: RenderRollupSelectOptions): string {
  let template = loadSqlAsset(ROLLUP_SELECT_FILE).trim();
  if (options.tombstoneMissing === false) {
    const marker = "\nUNION ALL\n";
    const idx = template.indexOf(marker);
    if (idx < 0) {
      throw new FactsError(
        `${ROLLUP_SELECT_FILE} missing expected tombstone UNION ALL`,
      );
    }
    template = template.slice(0, idx);
  }
  return fill(template, {
    source_view: options.sourceView,
    where_clause: options.whereClause,
    rollup_date_filter: options.rollupDateFilter,
    non_empty_predicate: ROLLUP_NON_EMPTY_PREDICATE,
  });
}

export interface AppendRollupViewSpec {
  readonly name: string;
  readonly table: string;
  readonly schedule: string;
  readonly dependsOn: readonly string[];
  readonly retrySettings: string;
  readonly select: string;
  readonly refreshSettings: string;
}

export function appendRollupViewDdl(
  database: string,
  view: AppendRollupViewSpec,
): string {
  const waits = view.dependsOn.map((dep) => `${database}.${dep}`).join(", ");
  return (
    `CREATE MATERIALIZED VIEW ${database}.${view.name}\n` +
    `REFRESH ${view.schedule} DEPENDS ON ${waits}\n` +
    `SETTINGS ${view.retrySettings}\n` +
    `APPEND TO ${database}.${view.table} EMPTY\n` +
    `AS\n${view.select}\n` +
    `SETTINGS ${view.refreshSettings}`
  );
}

export function appendRollupStatements(
  database: string,
  ddlSql: string,
  views: readonly AppendRollupViewSpec[],
): string[] {
  return [
    ...views.map((view) => `DROP VIEW IF EXISTS ${database}.${view.name}`),
    ...splitStatements(ddlSql),
    ...views.map((view) => appendRollupViewDdl(database, view)),
  ];
}

function rollupRefresherSpec(refresher: RollupRefresher): AppendRollupViewSpec {
  return {
    name: refresher.name,
    table: ROLLUP_TABLE,
    schedule: refresher.schedule,
    dependsOn: refresher.depends_on,
    retrySettings: refresher.retry_settings,
    select: renderRollupSelect({
      sourceView: `${DATABASE}.task_diagnostics_snapshot`,
      whereClause: refresher.where_clause,
      rollupDateFilter: refresher.rollup_date_filter,
    }),
    refreshSettings: REFRESH_SETTINGS,
  };
}

export function rollupRefresherDdl(refresher: RollupRefresher): string {
  return appendRollupViewDdl(DATABASE, rollupRefresherSpec(refresher));
}

export function rollupStatements(): string[] {
  return appendRollupStatements(
    DATABASE,
    loadSqlAsset(ROLLUP_FILE),
    ROLLUP_REFRESHERS.map(rollupRefresherSpec),
  );
}

export function rollupMigratedColumns(): Set<string> {
  const cols = new Set<string>();
  const raw = loadSqlAsset(ROLLUP_FILE);
  for (const match of raw.matchAll(ROLLUP_ADDED_COLUMN_RE)) {
    if (match[1]) cols.add(match[1]);
  }
  return cols;
}
