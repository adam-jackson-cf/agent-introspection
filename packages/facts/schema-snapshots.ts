/**
 * Snapshot DDL, view rendering, RBAC role statements, and snapshot comparison helpers.
 *
 * Parity port of snapshot/view/RBAC builders from `src/agent_introspection/facts/schema.py`.
 */

import { sqlString } from "../core/clickhouse";
import { fill } from "../core/command-shape";
import { EXPOSURE_FIXTURE_MARKER_PATTERN } from "../core/redact";
import { sqlParts as projectBucketsSqlParts } from "./project-buckets-sql";
import { canonicalServiceSql, registryHarnesses } from "./registry";
import {
  BOUNDARY_DAYS,
  DATABASE,
  HISTORY_END_DAYS,
  HISTORY_RETRY_SETTINGS,
  LOADERS,
  MINUTE_SCHEDULE,
  READER_ROLE,
  RECENT_FILTERS,
  RECENT_RETRY_SETTINGS,
  RECENT_START_DAYS,
  REFRESH_SETTINGS,
  SNAPSHOT_DAYS,
  SNAPSHOT_FILTERS,
  SNAPSHOTS,
  daysBeforeToday,
  historySchedule,
  recentSchedule,
  snapshotRefreshers,
  upstreamViews,
  type Snapshot,
} from "./schema-constants";
import { sqlLit, sqlRuleIdExpr } from "./schema-redact";
import { loadSqlAsset } from "./sql-assets";

const IDENTIFIER_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;
const viewTemplateCache = new Map<string, string>();

interface SnapshotRefresherSpec {
  readonly snapshot: Snapshot;
  readonly part: 0 | 1;
  readonly schedule: string;
  readonly table: string;
  readonly keep: string;
  readonly filters: string;
}

function snapshotRefresherDdl(spec: SnapshotRefresherSpec): string {
  const { snapshot, part, schedule, table, keep, filters } = spec;
  const waits = LOADERS.filter(
    (loader) => loader.schedule === MINUTE_SCHEDULE,
  ).map((loader) => `${DATABASE}.${loader.name}`);
  for (const upstreamView of upstreamViews(snapshot)) {
    const upstream = SNAPSHOTS.find((item) => item.view === upstreamView);
    if (upstream === undefined) {
      throw new Error(`unknown upstream snapshot view: ${upstreamView}`);
    }
    waits.push(`${DATABASE}.${snapshotRefreshers(upstream)[part]}`);
  }
  const retry = part === 0 ? HISTORY_RETRY_SETTINGS : RECENT_RETRY_SETTINGS;
  return (
    `CREATE MATERIALIZED VIEW ${DATABASE}.${snapshotRefreshers(snapshot)[part]}\n` +
    `REFRESH ${schedule} DEPENDS ON ${waits.join(", ")}\n` +
    `SETTINGS ${retry}\n` +
    `TO ${table} EMPTY\nAS SELECT * FROM ${DATABASE}.${snapshot.view} WHERE ${keep}\n` +
    `SETTINGS ${REFRESH_SETTINGS}, ${filters}`
  );
}

export function snapshotStatements(snapshot: Snapshot): string[] {
  const base = `${DATABASE}.${snapshot.view}`;
  const column = snapshot.time_column;
  const boundary = daysBeforeToday(BOUNDARY_DAYS);
  const history = `${base}_history`;
  const recent = `${base}_recent`;
  const refreshers = snapshotRefreshers(snapshot);
  return [
    `DROP VIEW IF EXISTS ${DATABASE}.refresh_${snapshot.view}`,
    ...refreshers.map((name) => `DROP VIEW IF EXISTS ${DATABASE}.${name}`),
    `DROP TABLE IF EXISTS ${base}_snapshot`,
    `DROP TABLE IF EXISTS ${history}`,
    `DROP TABLE IF EXISTS ${recent}`,
    `CREATE TABLE ${history} ENGINE = MergeTree ORDER BY ${snapshot.order_by} EMPTY AS SELECT * FROM ${base}`,
    `CREATE TABLE ${recent} ENGINE = MergeTree ORDER BY ${snapshot.order_by} EMPTY AS SELECT * FROM ${base}`,
    `CREATE VIEW ${base}_snapshot AS\n` +
      `SELECT * FROM ${history} WHERE ${column} < ${boundary}\n` +
      "UNION ALL\n" +
      `SELECT * FROM ${recent} WHERE ${column} >= ${boundary}`,
    snapshotRefresherDdl({
      snapshot,
      part: 0,
      schedule: historySchedule(snapshot),
      table: history,
      keep: `${column} < ${daysBeforeToday(HISTORY_END_DAYS)}`,
      filters: SNAPSHOT_FILTERS,
    }),
    snapshotRefresherDdl({
      snapshot,
      part: 1,
      schedule: recentSchedule(snapshot),
      table: recent,
      keep: `${column} >= ${daysBeforeToday(RECENT_START_DAYS)}`,
      filters: RECENT_FILTERS,
    }),
  ];
}

export function renderViewSql(viewsFile: string): string {
  const raw = loadSqlAsset(viewsFile);
  const key = `${viewsFile}\u0000${raw}`;
  const cached = viewTemplateCache.get(key);
  if (cached !== undefined) return cached;
  const services = registryHarnesses().map(sqlString).join(", ");
  const values: Record<string, string> = {
    ...projectBucketsSqlParts(),
    canonical_prompt_harness: canonicalServiceSql("harness"),
    canonical_log_service: canonicalServiceSql(
      "resource.`service.name`::String",
    ),
    exposure_fixture_marker_pattern: sqlLit(EXPOSURE_FIXTURE_MARKER_PATTERN),
    rule_id_from_log: sqlRuleIdExpr("attrs_string", {
      sourceExpr: "attrs_string['source']",
      reasonExpr:
        "concat(attrs_string['reason'], ' ', attrs_string['block_reason'], ' '," +
        " attrs_string['decision_reason'], ' ', attrs_string['error.message'])",
    }),
    rule_id_from_hook: sqlRuleIdExpr("attrs_string", {
      sourceExpr: "attrs_string['source']",
      reasonExpr:
        "concat(attrs_string['reason'], ' ', attrs_string['block_reason'], ' '," +
        " attrs_string['decision_reason'])",
    }),
    rule_id_from_policy_span: sqlRuleIdExpr("attrs_string", {
      extraKeys: [
        "pi.gen_ai.tool.rule_id",
        "pi.gen_ai.tool.policy_id",
        "pi.gen_ai.tool.guard_rule",
      ],
      sourceExpr: "attrs_string['source']",
      reasonExpr:
        "concat(attrs_string['pi.gen_ai.tool.block_reason'], ' '," +
        " attrs_string['reason'], ' ', attrs_string['block_reason'], ' '," +
        " attrs_string['error.message'], ' ', status_message)",
    }),
    services,
  };
  const rendered = fill(raw, values);
  viewTemplateCache.set(key, rendered);
  return rendered;
}

export function viewFileStatements(viewsFile: string): string[] {
  const steps: string[] = [];
  for (const snapshot of SNAPSHOTS) {
    if (snapshot.views_file === viewsFile) {
      steps.push(...snapshotStatements(snapshot));
    }
  }
  return [renderViewSql(viewsFile), ...steps];
}

function validateIdentifier(name: string, label: string): string {
  if (!IDENTIFIER_RE.test(name)) {
    throw new Error(`invalid ClickHouse ${label}: ${JSON.stringify(name)}`);
  }
  return name;
}

export interface ReaderRoleOptions {
  readonly role?: string | undefined;
  readonly user?: string | null | undefined;
  readonly password?: string | null | undefined;
  readonly database?: string | undefined;
}

export function readerRoleStatements(
  options: ReaderRoleOptions = {},
): string[] {
  const safeRole = validateIdentifier(options.role ?? READER_ROLE, "role");
  const safeDb = validateIdentifier(options.database ?? DATABASE, "database");
  const statements = [
    `CREATE ROLE IF NOT EXISTS ${safeRole}`,
    `REVOKE ALL ON *.* FROM ${safeRole}`,
    `GRANT SELECT ON ${safeDb}.* TO ${safeRole}`,
    `GRANT SELECT ON system.view_refreshes TO ${safeRole}`,
  ];
  if (options.user !== undefined && options.user !== null) {
    const safeUser = validateIdentifier(options.user, "user");
    const auth = options.password
      ? `IDENTIFIED WITH sha256_password BY ${sqlString(options.password)}`
      : "NOT IDENTIFIED";
    statements.push(
      `CREATE USER IF NOT EXISTS ${safeUser} ${auth} SETTINGS readonly = 2`,
      `GRANT ${safeRole} TO ${safeUser}`,
      `ALTER USER ${safeUser} DEFAULT ROLE ${safeRole}`,
    );
  }
  return statements;
}

export function safetyEventsSnapshotMigrationStatements(
  database = DATABASE,
): string[] {
  const safeDb = validateIdentifier(database, "database");
  const tables = ["safety_events_history", "safety_events_recent"] as const;
  const columns = [
    "snippet String DEFAULT ''",
    "targets Array(String) DEFAULT []",
    "exposure_tier LowCardinality(String) DEFAULT 'compromise'",
    "call_id String DEFAULT ''",
    "rule_id String DEFAULT ''",
  ] as const;
  const statements: string[] = [];
  for (const table of tables) {
    for (const column of columns) {
      statements.push(
        `ALTER TABLE IF EXISTS ${safeDb}.${table} ADD COLUMN IF NOT EXISTS ${column}`,
      );
    }
  }
  return statements;
}

export function compareStatement(snapshot: Snapshot): string {
  const base = `${DATABASE}.${snapshot.view}`;
  const column = snapshot.time_column;
  const window =
    `${column} >= now64(9) - INTERVAL ${SNAPSHOT_DAYS} DAY` +
    ` AND ${column} < now64(9) - INTERVAL 15 MINUTE`;
  const side = "count() AS rows, toString(sum(cityHash64(*))) AS hash";
  return (
    `SELECT 'snapshot' AS side, ${side} FROM ${base}_snapshot WHERE ${window}\n` +
    "UNION ALL\n" +
    `SELECT 'view' AS side, ${side} FROM ${base} WHERE ${window}\n` +
    `SETTINGS max_threads = 2, ${SNAPSHOT_FILTERS}\n` +
    "FORMAT JSONEachRow"
  );
}
