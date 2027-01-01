import { sqlString } from "../core/clickhouse";
import type { AppendRollupViewSpec } from "./rollups-ddl";
import { pipelineSanitizationRollupSelect } from "./rollups-pipeline/sanitization-sql";
import { daysBeforeToday } from "./schema-constants";

export const PIPELINE_ROLLUP_FILE = "007_pipeline_rollups.sql";
export const PIPELINE_ROLLUP_TABLES = [
  "daily_route_counts",
  "daily_ingest_counts",
  "daily_unrouted_counts",
  "daily_pipeline_sanitization",
] as const;

export type PipelineRollupTable = (typeof PIPELINE_ROLLUP_TABLES)[number];

export interface PipelineRollupRefresherSpec {
  readonly name: string;
  readonly table: PipelineRollupTable;
  readonly kind: "history" | "recent";
  readonly offset_minutes: number;
  readonly lookback_days: number;
}

export interface PipelineRollupRegistryLike {
  readonly routes: readonly Readonly<Record<string, unknown>>[];
  readonly strays: readonly Readonly<Record<string, unknown>>[];
}

export interface PipelineRollupBuildContext {
  readonly database: string;
  readonly registry: PipelineRollupRegistryLike;
  readonly dependsOn: readonly string[];
  readonly recentPeriodMinutes: number;
  readonly recentRetrySettings: string;
  readonly historyRetrySettings: string;
  readonly refreshSettings: string;
}

export const PIPELINE_ROLLUP_REFRESHERS: readonly PipelineRollupRefresherSpec[] =
  [
    {
      name: "refresh_daily_route_counts_history",
      table: "daily_route_counts",
      kind: "history",
      offset_minutes: 165,
      lookback_days: 185,
    },
    {
      name: "refresh_daily_route_counts_recent",
      table: "daily_route_counts",
      kind: "recent",
      offset_minutes: 10,
      lookback_days: 2,
    },
    {
      name: "refresh_daily_ingest_counts_history",
      table: "daily_ingest_counts",
      kind: "history",
      offset_minutes: 175,
      lookback_days: 92,
    },
    {
      name: "refresh_daily_ingest_counts_recent",
      table: "daily_ingest_counts",
      kind: "recent",
      offset_minutes: 12,
      lookback_days: 2,
    },
    {
      name: "refresh_daily_unrouted_counts_history",
      table: "daily_unrouted_counts",
      kind: "history",
      offset_minutes: 185,
      lookback_days: 92,
    },
    {
      name: "refresh_daily_unrouted_counts_recent",
      table: "daily_unrouted_counts",
      kind: "recent",
      offset_minutes: 18,
      lookback_days: 2,
    },
    {
      name: "refresh_daily_pipeline_sanitization_history",
      table: "daily_pipeline_sanitization",
      kind: "history",
      offset_minutes: 195,
      lookback_days: 92,
    },
    {
      name: "refresh_daily_pipeline_sanitization_recent",
      table: "daily_pipeline_sanitization",
      kind: "recent",
      offset_minutes: 19,
      lookback_days: 2,
    },
  ];

export type PipelineSourceKey = "spans" | "logs" | "hooks";
export const PIPELINE_SOURCES: readonly PipelineSourceKey[] = [
  "spans",
  "logs",
  "hooks",
];
const NAME_COLUMN: Record<PipelineSourceKey, string> = {
  spans: "name",
  logs: "event_name",
  hooks: "event_type",
};

function sourceRelation(database: string, source: PipelineSourceKey): string {
  if (source === "spans") return `${database}.spans FINAL`;
  if (source === "logs") return `${database}.logs FINAL`;
  return `${database}.hook_rows`;
}

export function strayCondition(
  registry: PipelineRollupRegistryLike,
  source: PipelineSourceKey,
): string {
  const strays = registry.strays.filter(
    (entry) => String(entry["source"]) === source,
  );
  if (strays.length === 0) return "0";
  return strays
    .map(
      (entry) =>
        `(harness = ${sqlString(String(entry["harness"]))} AND (${String(entry["match"])}))`,
    )
    .join(" OR ");
}

export function routePredicates(
  registry: PipelineRollupRegistryLike,
  source: PipelineSourceKey,
): [string, string][] {
  const unique = new Map<string, string>();
  for (const row of registry.routes) {
    if (String(row["source"]) === source) {
      unique.set(String(row["route"]), String(row["match"]));
    }
  }
  return Array.from(unique.entries());
}

export function unroutedBranchSql(
  database: string,
  registry: PipelineRollupRegistryLike,
  wherePrefix: string,
  buildProjection: (
    source: PipelineSourceKey,
    nameColumn: string,
  ) => { readonly select: string; readonly groupBy: string },
): string {
  return PIPELINE_SOURCES.map((source) => {
    const claimed = registry.routes
      .filter((row) => String(row["source"]) === source)
      .map(
        (row) =>
          `(harness = ${sqlString(String(row["harness"]))} AND (${String(row["match"])}))`,
      )
      .join(" OR ");
    const stray = strayCondition(registry, source);
    const { select, groupBy } = buildProjection(source, NAME_COLUMN[source]);
    return (
      `SELECT ${select}\n` +
      `FROM ${sourceRelation(database, source)}\n` +
      `WHERE ${wherePrefix} AND NOT (${claimed || "0"}) AND NOT (${stray})\n` +
      `GROUP BY ${groupBy}`
    );
  }).join("\nUNION ALL\n");
}

function routeCountsSelect(
  database: string,
  registry: PipelineRollupRegistryLike,
  days: number,
): string {
  const cutoff = daysBeforeToday(days, 3);
  const branches: string[] = [];
  for (const source of PIPELINE_SOURCES) {
    const predicates = routePredicates(registry, source);
    if (predicates.length === 0) continue;
    const stray = strayCondition(registry, source);
    const tuples = predicates
      .map(
        ([route, match]) =>
          `(${sqlString(route)}, toUInt64(countIf(${match})), toUInt64(countIf((${match}) AND NOT (${stray}))))`,
      )
      .join(",\n                ");
    branches.push(`SELECT
    date,
    toLowCardinality(${sqlString(source)}) AS source,
    toLowCardinality(r.1) AS route,
    toLowCardinality(harness) AS harness,
    r.2 AS total_rows,
    r.3 AS unexplained_rows,
    now64(3) AS refreshed_at
FROM (
    SELECT
        toDate(ts, 'UTC') AS date,
        harness,
        [
                ${tuples}
        ] AS pairs
    FROM ${sourceRelation(database, source)}
    WHERE ts >= ${cutoff}
    GROUP BY date, harness
)
ARRAY JOIN pairs AS r
WHERE r.2 > 0`);
  }
  return branches.join("\nUNION ALL\n");
}

function ingestCountsSelect(database: string, days: number): string {
  const cutoff = daysBeforeToday(days, 3);
  return PIPELINE_SOURCES.map(
    (source) => `SELECT
    toDate(ts, 'UTC') AS date,
    toLowCardinality(${sqlString(source)}) AS source,
    toLowCardinality(harness) AS harness,
    toUInt64(count()) AS rows,
    now64(3) AS refreshed_at
FROM ${sourceRelation(database, source)}
WHERE ts >= ${cutoff}
GROUP BY date, harness`,
  ).join("\nUNION ALL\n");
}

const ROLLUP_UNROUTED_PROJECTION = (
  source: PipelineSourceKey,
  nameColumn: string,
) => ({
  select: `
    toDate(ts, 'UTC') AS date,
    toLowCardinality(${sqlString(source)}) AS source,
    toLowCardinality(harness) AS harness,
    toString(${nameColumn}) AS name,
    toUInt64(count()) AS rows,
    toDateTime64(max(ts), 3, 'UTC') AS last_seen,
    now64(3) AS refreshed_at`,
  groupBy: "date, harness, name",
});

export function pipelineRollupViewSpecs(
  ctx: PipelineRollupBuildContext,
): AppendRollupViewSpec[] {
  return PIPELINE_ROLLUP_REFRESHERS.map((refresher) => {
    const schedule =
      refresher.kind === "history"
        ? `EVERY 1 DAY OFFSET ${refresher.offset_minutes} MINUTE`
        : `EVERY ${ctx.recentPeriodMinutes} MINUTE OFFSET ${refresher.offset_minutes} MINUTE`;
    const retrySettings =
      refresher.kind === "history"
        ? ctx.historyRetrySettings
        : ctx.recentRetrySettings;
    const select =
      refresher.table === "daily_route_counts"
        ? routeCountsSelect(ctx.database, ctx.registry, refresher.lookback_days)
        : refresher.table === "daily_ingest_counts"
          ? ingestCountsSelect(ctx.database, refresher.lookback_days)
          : refresher.table === "daily_unrouted_counts"
            ? unroutedBranchSql(
                ctx.database,
                ctx.registry,
                `ts >= ${daysBeforeToday(refresher.lookback_days, 3)}`,
                ROLLUP_UNROUTED_PROJECTION,
              )
            : pipelineSanitizationRollupSelect(
                ctx.database,
                daysBeforeToday(refresher.lookback_days, 3),
              );
    return {
      name: refresher.name,
      table: refresher.table,
      schedule,
      dependsOn: ctx.dependsOn,
      retrySettings,
      select,
      refreshSettings: ctx.refreshSettings,
    };
  });
}
