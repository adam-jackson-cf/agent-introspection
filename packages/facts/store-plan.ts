/**
 * Facts store install/verify statement plans, refresh dependency DAG, and backfill counts.
 *
 * Parity port of planning/SQL helpers in `src/agent_introspection/facts/store.py`.
 */

import { fill } from "../core/command-shape";
import {
  enabledHarnesses,
  loadRegistry,
  registryStatements,
  routeCheckStatements,
} from "./registry";
import { ROLLUP_REFRESHERS, rollupStatements } from "./rollups-ddl";
import {
  BACKFILL_WINDOWS,
  DATABASE,
  LOADERS,
  MINUTE_SCHEDULE,
  RECENT_PERIOD_MINUTES,
  RECENT_RETRY_SETTINGS,
  REFRESH_SETTINGS,
  RETIRED_OBJECTS,
  SELECT_FILES,
  SNAPSHOTS,
  VIEW_FILES,
  snapshotRefreshers,
  upstreamViews,
  type Snapshot,
} from "./schema-constants";
import { loaderDdl, renderSelect } from "./schema-ddl";
import { viewFileStatements } from "./schema-snapshots";
import { loadSqlAsset } from "./sql-assets";

export const VERIFY_PREFIX = `${DATABASE}_verify`;
export const VERIFY_STALE_SECONDS = 3600;
export const REFRESH_WAIT_BUDGET_SECONDS = 30 * 60;
export const REFRESH_RETRY_PAUSE_SECONDS = 20;
export const SESSION_BUCKETS_REFRESHER = "refresh_session_buckets";

const DATABASE_REFERENCE_RE = new RegExp(`\\b${DATABASE}(?=[.;])`, "g");
const REFRESH_SCHEDULE_RE =
  /REFRESH EVERY \d+ (?:MINUTE|HOUR|DAY)((?: OFFSET \d+ (?:MINUTE|HOUR))?)/g;

const BACKFILL_TIME_COLUMNS: Readonly<
  Record<string, readonly [string, number]>
> = {
  spans: ["ts", 9],
  logs: ["ts", 9],
};

export type RefreshPlanStep = readonly [string, readonly string[]];

export function sessionBucketsCacheStatements(): string[] {
  const waits = LOADERS.filter((loader) => loader.schedule === MINUTE_SCHEDULE)
    .map((loader) => `${DATABASE}.${loader.name}`)
    .join(", ");
  return [
    `DROP VIEW IF EXISTS ${DATABASE}.${SESSION_BUCKETS_REFRESHER}`,
    `DROP TABLE IF EXISTS ${DATABASE}.session_buckets_cache`,
    `CREATE TABLE ${DATABASE}.session_buckets_cache ENGINE = MergeTree ORDER BY session_id ` +
      `EMPTY AS SELECT * FROM ${DATABASE}.session_buckets`,
    `CREATE MATERIALIZED VIEW ${DATABASE}.${SESSION_BUCKETS_REFRESHER}\n` +
      `REFRESH EVERY ${RECENT_PERIOD_MINUTES} MINUTE OFFSET 0 MINUTE DEPENDS ON ${waits}\n` +
      `SETTINGS ${RECENT_RETRY_SETTINGS}\n` +
      `TO ${DATABASE}.session_buckets_cache EMPTY\n` +
      `AS SELECT * FROM ${DATABASE}.session_buckets\n` +
      `SETTINGS ${REFRESH_SETTINGS}`,
  ];
}

function reversedCopy<T>(items: readonly T[]): T[] {
  const out: T[] = [];
  for (let i = items.length - 1; i >= 0; i -= 1) {
    out.push(items[i]!);
  }
  return out;
}

export function installStatements(
  enabled: readonly string[] | null = null,
): string[] {
  const registry = loadRegistry();
  const harnesses = enabledHarnesses(registry, enabled);
  const [primaryViews, ...dependentViews] = VIEW_FILES;
  const dropRollups = reversedCopy(ROLLUP_REFRESHERS).map(
    (refresher) => `DROP VIEW IF EXISTS ${DATABASE}.${refresher.name}`,
  );
  const dropSnapshots: string[] = [];
  for (const snapshot of reversedCopy(SNAPSHOTS)) {
    for (const name of [
      ...snapshotRefreshers(snapshot),
      `refresh_${snapshot.view}`,
    ]) {
      dropSnapshots.push(`DROP VIEW IF EXISTS ${DATABASE}.${name}`);
    }
  }
  const dependentStatements: string[] = [];
  for (const viewsFile of dependentViews) {
    dependentStatements.push(...viewFileStatements(viewsFile));
  }
  return [
    loadSqlAsset("001_tables.sql"),
    ...dropRollups,
    ...dropSnapshots,
    `DROP VIEW IF EXISTS ${DATABASE}.${SESSION_BUCKETS_REFRESHER}`,
    ...LOADERS.map(
      (loader) => `DROP VIEW IF EXISTS ${DATABASE}.${loader.name}`,
    ),
    ...RETIRED_OBJECTS,
    ...LOADERS.map(loaderDdl),
    ...viewFileStatements(primaryViews),
    ...sessionBucketsCacheStatements(),
    ...dependentStatements,
    ...rollupStatements(),
    ...routeCheckStatements(registry),
    loadSqlAsset("002_registry.sql"),
    ...registryStatements(registry, harnesses),
  ];
}

export function scratchDatabaseName(now?: number): string {
  const seconds = Math.trunc(now === undefined ? Date.now() / 1000 : now);
  return `${VERIFY_PREFIX}_${seconds}_${process.pid}`;
}

export function verifyStatements(
  enabled: readonly string[] | null = null,
  database?: string,
): string[] {
  const targetDb = database || scratchDatabaseName();
  const rewrite = (statement: string): string => {
    const rewritten = statement.replace(DATABASE_REFERENCE_RE, targetDb);
    return rewritten.replace(REFRESH_SCHEDULE_RE, "REFRESH EVERY 1 YEAR$1");
  };
  return [
    `DROP DATABASE IF EXISTS ${targetDb} SYNC`,
    ...installStatements(enabled).map(rewrite),
  ];
}

function snapshotPlanDeps(
  snapshot: Snapshot,
  part: 0 | 1,
  byView: ReadonlyMap<string, Snapshot>,
): readonly string[] {
  const upstreams = upstreamViews(snapshot);
  if (upstreams.length <= 1) {
    return upstreams.map((view) => snapshotRefreshers(byView.get(view)!)[part]);
  }
  const deps: string[] = [];
  for (const upstream of upstreams) {
    deps.push(...snapshotRefreshers(byView.get(upstream)!));
  }
  return deps;
}

export function refreshPlan(): RefreshPlanStep[] {
  const minuteLoaders = LOADERS.filter(
    (loader) => loader.schedule === MINUTE_SCHEDULE,
  ).map((loader) => loader.name);
  const plan: RefreshPlanStep[] = minuteLoaders.map((name) => [name, []]);
  plan.push([SESSION_BUCKETS_REFRESHER, minuteLoaders]);
  const byView = new Map(
    SNAPSHOTS.map((snapshot) => [snapshot.view, snapshot]),
  );
  const primary = SNAPSHOTS.filter((s) => upstreamViews(s).length <= 1);
  const composite = SNAPSHOTS.filter((s) => upstreamViews(s).length > 1);
  const parts: readonly (0 | 1)[] = [0, 1];
  for (const part of parts) {
    for (const snapshot of primary) {
      plan.push([
        snapshotRefreshers(snapshot)[part],
        snapshotPlanDeps(snapshot, part, byView),
      ]);
    }
  }
  for (const part of parts) {
    for (const snapshot of composite) {
      plan.push([
        snapshotRefreshers(snapshot)[part],
        snapshotPlanDeps(snapshot, part, byView),
      ]);
    }
  }
  for (const refresher of ROLLUP_REFRESHERS) {
    plan.push([refresher.name, refresher.depends_on]);
  }
  return plan;
}

export function refreshKnownNames(): string[] {
  return [
    ...LOADERS.map((loader) => loader.name),
    SESSION_BUCKETS_REFRESHER,
    ...SNAPSHOTS.flatMap((snapshot) => [...snapshotRefreshers(snapshot)]),
    ...ROLLUP_REFRESHERS.map((refresher) => refresher.name),
  ];
}

export function backfillCountStatement(
  target: string,
  startSql: string,
  endSql: string,
): string {
  if (target === "hook_events" || target === "canonical_events") {
    const window = fill(BACKFILL_WINDOWS[target]!, {
      start: startSql,
      end: endSql,
    });
    const source = renderSelect(SELECT_FILES[target]!, window).trimEnd();
    return (
      `SELECT count() FROM ${DATABASE}.${target} FINAL ` +
      `WHERE event_id IN (SELECT DISTINCT event_id FROM (${source})) ` +
      `SETTINGS ${REFRESH_SETTINGS}`
    );
  }
  const spec = BACKFILL_TIME_COLUMNS[target];
  if (spec === undefined) {
    throw new Error(`unknown backfill count target: ${target}`);
  }
  const [timeCol, precision] = spec;
  return (
    `SELECT count() FROM ${DATABASE}.${target} FINAL ` +
    `WHERE ${timeCol} >= toDateTime64('${startSql}', ${precision}, 'UTC') ` +
    `AND ${timeCol} < toDateTime64('${endSql}', ${precision}, 'UTC')`
  );
}
