import { fill } from "../core/command-shape";
import {
  enabledHarnesses,
  loadRegistry,
  registryStatements,
  routeCheckStatements,
} from "./registry";
import {
  PIPELINE_ROLLUP_FILE,
  PIPELINE_ROLLUP_REFRESHERS,
  pipelineRollupViewSpecs,
} from "./rollups-pipeline";
import {
  ROLLUP_REFRESHERS,
  appendRollupStatements,
  rollupStatements,
} from "./rollups-ddl";
import {
  BACKFILL_WINDOWS,
  DATABASE,
  HISTORY_RETRY_SETTINGS,
  LOADERS,
  MINUTE_SCHEDULE,
  RECENT_PERIOD_MINUTES,
  RECENT_RETRY_SETTINGS,
  REFRESH_SETTINGS,
  RETIRED_OBJECTS,
  SELECT_FILES,
  SESSION_BUCKETS_REFRESH_SETTINGS,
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
export const CODEX_SESSION_HARNESSES_REFRESHER =
  "refresh_codex_session_harnesses";
export const CODEX_SPAWN_SESSIONS_REFRESHER = "refresh_codex_spawn_sessions";

export const DERIVED_CACHE_REFRESHERS: readonly string[] = [
  SESSION_BUCKETS_REFRESHER,
  CODEX_SESSION_HARNESSES_REFRESHER,
  CODEX_SPAWN_SESSIONS_REFRESHER,
];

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
      `REFRESH EVERY ${RECENT_PERIOD_MINUTES} MINUTE DEPENDS ON ${waits}\n` +
      `SETTINGS ${RECENT_RETRY_SETTINGS}\n` +
      `TO ${DATABASE}.session_buckets_cache EMPTY\n` +
      `AS SELECT * FROM ${DATABASE}.session_buckets\n` +
      `SETTINGS ${SESSION_BUCKETS_REFRESH_SETTINGS}`,
  ];
}

export function derivedCacheStatements(): string[] {
  const waits = LOADERS.filter((loader) => loader.schedule === MINUTE_SCHEDULE)
    .map((loader) => `${DATABASE}.${loader.name}`)
    .join(", ");
  return [
    `DROP VIEW IF EXISTS ${DATABASE}.${CODEX_SESSION_HARNESSES_REFRESHER}`,
    `DROP TABLE IF EXISTS ${DATABASE}.codex_session_harnesses_cache`,
    `CREATE TABLE ${DATABASE}.codex_session_harnesses_cache ENGINE = MergeTree ORDER BY session_id ` +
      `EMPTY AS SELECT * FROM ${DATABASE}.codex_session_harnesses`,
    `CREATE MATERIALIZED VIEW ${DATABASE}.${CODEX_SESSION_HARNESSES_REFRESHER}\n` +
      `REFRESH EVERY ${RECENT_PERIOD_MINUTES} MINUTE OFFSET 3 MINUTE DEPENDS ON ${waits}\n` +
      `SETTINGS ${RECENT_RETRY_SETTINGS}\n` +
      `TO ${DATABASE}.codex_session_harnesses_cache EMPTY\n` +
      `AS SELECT * FROM ${DATABASE}.codex_session_harnesses\n` +
      `SETTINGS ${SESSION_BUCKETS_REFRESH_SETTINGS}`,
    `DROP VIEW IF EXISTS ${DATABASE}.${CODEX_SPAWN_SESSIONS_REFRESHER}`,
    `DROP TABLE IF EXISTS ${DATABASE}.codex_spawn_sessions_cache`,
    `CREATE TABLE ${DATABASE}.codex_spawn_sessions_cache ENGINE = MergeTree ORDER BY (harness, child_session_id) ` +
      `EMPTY AS SELECT * FROM ${DATABASE}.codex_spawn_sessions`,
    `CREATE MATERIALIZED VIEW ${DATABASE}.${CODEX_SPAWN_SESSIONS_REFRESHER}\n` +
      `REFRESH EVERY ${RECENT_PERIOD_MINUTES} MINUTE OFFSET 5 MINUTE DEPENDS ON ${waits}\n` +
      `SETTINGS ${RECENT_RETRY_SETTINGS}\n` +
      `TO ${DATABASE}.codex_spawn_sessions_cache EMPTY\n` +
      `AS SELECT * FROM ${DATABASE}.codex_spawn_sessions\n` +
      `SETTINGS ${SESSION_BUCKETS_REFRESH_SETTINGS}`,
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
  const [sessionBucketsView, primaryViews, ...dependentViews] = VIEW_FILES;
  const minuteLoaders = LOADERS.filter(
    (loader) => loader.schedule === MINUTE_SCHEDULE,
  ).map((loader) => loader.name);
  const dropRollups = [
    ...reversedCopy(PIPELINE_ROLLUP_REFRESHERS).map(
      (refresher) => `DROP VIEW IF EXISTS ${DATABASE}.${refresher.name}`,
    ),
    ...reversedCopy(ROLLUP_REFRESHERS).map(
      (refresher) => `DROP VIEW IF EXISTS ${DATABASE}.${refresher.name}`,
    ),
  ];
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
    ...reversedCopy(DERIVED_CACHE_REFRESHERS).map(
      (name) => `DROP VIEW IF EXISTS ${DATABASE}.${name}`,
    ),
    ...LOADERS.map(
      (loader) => `DROP VIEW IF EXISTS ${DATABASE}.${loader.name}`,
    ),
    ...RETIRED_OBJECTS,
    ...LOADERS.map(loaderDdl),
    ...viewFileStatements(sessionBucketsView),
    ...sessionBucketsCacheStatements(),
    ...viewFileStatements(primaryViews),
    ...derivedCacheStatements(),
    ...dependentStatements,
    ...rollupStatements(),
    ...appendRollupStatements(
      DATABASE,
      loadSqlAsset(PIPELINE_ROLLUP_FILE),
      pipelineRollupViewSpecs({
        database: DATABASE,
        registry,
        dependsOn: [...minuteLoaders, CODEX_SESSION_HARNESSES_REFRESHER],
        recentPeriodMinutes: RECENT_PERIOD_MINUTES,
        recentRetrySettings: RECENT_RETRY_SETTINGS,
        historyRetrySettings: HISTORY_RETRY_SETTINGS,
        refreshSettings: REFRESH_SETTINGS,
      }),
    ),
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
  const cacheDeps = snapshot.cache_deps ?? [];
  const upstreams = upstreamViews(snapshot);
  if (upstreams.length <= 1) {
    return [
      ...cacheDeps,
      ...upstreams.map((view) => snapshotRefreshers(byView.get(view)!)[part]),
    ];
  }
  const deps: string[] = [...cacheDeps];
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
  for (const cacheRefresher of DERIVED_CACHE_REFRESHERS) {
    plan.push([cacheRefresher, minuteLoaders]);
  }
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
  for (const snapshot of composite) {
    for (const part of parts) {
      plan.push([
        snapshotRefreshers(snapshot)[part],
        snapshotPlanDeps(snapshot, part, byView),
      ]);
    }
  }
  for (const refresher of ROLLUP_REFRESHERS) {
    plan.push([refresher.name, refresher.depends_on]);
  }
  for (const refresher of PIPELINE_ROLLUP_REFRESHERS) {
    plan.push([
      refresher.name,
      [...minuteLoaders, CODEX_SESSION_HARNESSES_REFRESHER],
    ]);
  }
  return plan;
}

export function refreshKnownNames(): string[] {
  return [
    ...LOADERS.map((loader) => loader.name),
    ...DERIVED_CACHE_REFRESHERS,
    ...SNAPSHOTS.flatMap((snapshot) => [...snapshotRefreshers(snapshot)]),
    ...ROLLUP_REFRESHERS.map((refresher) => refresher.name),
    ...PIPELINE_ROLLUP_REFRESHERS.map((refresher) => refresher.name),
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
