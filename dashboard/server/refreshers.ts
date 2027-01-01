import type { Row, ViewResponse } from "../src/contracts";

export const REFRESHERS = `SELECT view, toString(status) AS status, toString(last_success_time) AS as_of,
    toUInt8(
        exception != ''
        OR (
            status NOT IN ('Running', 'WaitingForDependencies')
            AND next_refresh_time > toDateTime('1970-01-02 00:00:00', 'UTC')
            AND now() > next_refresh_time + INTERVAL 2 MINUTE
        )
    ) AS stale
FROM system.view_refreshes WHERE database = 'introspection'`;

const LOADERS = ["load_spans", "sweep_spans", "load_logs", "sweep_logs"];
const RECORD_LOADERS: Array<[RegExp, string[]]> = [
  [/introspection\.hook_rows\b/, ["load_hook_events", "sweep_hook_events"]],
  [
    /introspection\.(?:session_buckets_cache|(?:hook_executions|delegation_events)(?:_snapshot)?|delegation_topology|instruction_loads)\b/,
    ["refresh_session_buckets"],
  ],
  [
    /introspection\.codex_session_harnesses_cache\b/,
    ["refresh_codex_session_harnesses"],
  ],
  [
    /introspection\.codex_spawn_sessions_cache\b/,
    ["refresh_codex_spawn_sessions"],
  ],
  [
    /introspection\.daily_anchor_rollups\b/,
    [
      "refresh_daily_anchor_rollups_today",
      "refresh_daily_anchor_rollups_history",
    ],
  ],
  [
    /introspection\.daily_route_counts\b/,
    ["refresh_daily_route_counts_recent", "refresh_daily_route_counts_history"],
  ],
  [
    /introspection\.daily_ingest_counts\b/,
    [
      "refresh_daily_ingest_counts_recent",
      "refresh_daily_ingest_counts_history",
    ],
  ],
  [
    /introspection\.daily_unrouted_counts\b/,
    [
      "refresh_daily_unrouted_counts_recent",
      "refresh_daily_unrouted_counts_history",
    ],
  ],
  [
    /introspection\.daily_pipeline_sanitization\b/,
    [
      "refresh_daily_pipeline_sanitization_recent",
      "refresh_daily_pipeline_sanitization_history",
    ],
  ],
];

export const PIPELINE_ROLLUP_REFRESHER_BY_TABLE = {
  daily_route_counts: [
    "refresh_daily_route_counts_recent",
    "refresh_daily_route_counts_history",
  ],
  daily_ingest_counts: [
    "refresh_daily_ingest_counts_recent",
    "refresh_daily_ingest_counts_history",
  ],
  daily_unrouted_counts: [
    "refresh_daily_unrouted_counts_recent",
    "refresh_daily_unrouted_counts_history",
  ],
  daily_pipeline_sanitization: [
    "refresh_daily_pipeline_sanitization_recent",
    "refresh_daily_pipeline_sanitization_history",
  ],
} as const;

export type PipelineRollupKey = keyof typeof PIPELINE_ROLLUP_REFRESHER_BY_TABLE;

const hasCompletedRefresh = (ts: string | undefined): boolean =>
  typeof ts === "string" && ts !== "" && !ts.startsWith("1970");

export function readyPipelineRollups(
  rows: readonly Row[],
): Set<PipelineRollupKey> {
  const ready = new Set<PipelineRollupKey>();
  const byView = new Map<string, string>();
  for (const row of rows) {
    const view = String(row["view"] ?? "");
    const asOf = String(row["as_of"] ?? row["last_success"] ?? "");
    if (view) byView.set(view, asOf);
  }
  for (const [table, refreshers] of Object.entries(
    PIPELINE_ROLLUP_REFRESHER_BY_TABLE,
  ) as [PipelineRollupKey, readonly [string, string]][]) {
    if (refreshers.every((name) => hasCompletedRefresh(byView.get(name)))) {
      ready.add(table);
    }
  }
  return ready;
}
const HISTORY = /_history$/;
const SWEEP = /^sweep_/;

export function refreshersFor(
  queries: Record<string, string>,
  snapshots: boolean,
): string[] {
  const names = new Set(LOADERS);
  const sqls = Object.values(queries);
  for (const [table, loaders] of RECORD_LOADERS)
    if (sqls.some((sql) => table.test(sql)))
      for (const loader of loaders) names.add(loader);
  if (!snapshots) return [...names];
  const views = sqls.flatMap((sql) =>
    [...sql.matchAll(/introspection\.(\w+)_snapshot\b/g)].map(
      ([, view]) => view,
    ),
  );
  for (const view of views) {
    if (!view) continue;
    names.add(`refresh_${view}_history`);
    names.add(`refresh_${view}_recent`);
  }
  return [...names];
}

export function asOfFor(
  rows: Row[],
  scope: string[] | null,
): ViewResponse["asOf"] {
  const inScope = rows.filter(
    (row) => scope === null || scope.includes(String(row["view"])),
  );
  const times = inScope
    .filter(
      (row) =>
        !HISTORY.test(String(row["view"])) && !SWEEP.test(String(row["view"])),
    )
    .map((row) => row["as_of"])
    .filter(
      (at): at is string =>
        typeof at === "string" && at !== "" && !at.startsWith("1970"),
    );
  if (times.length === 0) return null;
  const failing = inScope.filter((row) => Number(row["stale"]) === 1);
  const named = (history: boolean) =>
    failing.some((row) => HISTORY.test(String(row["view"])) === history);
  return {
    at: times.reduce((a, b) => (a < b ? a : b)).replace(" ", "T") + "Z",
    stale: named(false),
    historyStale: named(true),
    failing: failing.map((row) => String(row["view"])).toSorted(),
  };
}
