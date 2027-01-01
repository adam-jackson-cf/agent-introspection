import {
  unroutedBranchSql,
  type PipelineSourceKey,
} from "../../../packages/facts/rollups-pipeline";
import { type Registry, type RouteSource, type Row } from "../../src/contracts";
import { type Query } from "../clickhouse";

export type Params = Record<string, string>;
export type Unrouted = { list: Row[]; totals: Row[] };

export type CoverageState =
  | "healthy"
  | "idle"
  | "possible break"
  | "no events"
  | "not emitted"
  | "not applicable"
  | "stray (explained)"
  | "stray (unexplained)"
  | "not in use"
  | "not in use, rows present";

export const START = "{start:DateTime64(3, 'UTC')}";
export const WINDOW = `ts >= ${START} AND ts < {end:DateTime64(3, 'UTC')}`;
export const SELECTED = "({harness:String} = '' OR harness = {harness:String})";
export const SOURCES: RouteSource[] = ["spans", "logs", "hooks"];
export const SOURCE_RELATION: Record<RouteSource, string> = {
  spans: "introspection.spans FINAL",
  logs: "introspection.logs FINAL",
  hooks: "introspection.hook_rows",
};

const LIVE_UNROUTED_PROJECTION = (
  source: PipelineSourceKey,
  nameColumn: string,
) => ({
  select: `'${source}' AS source, harness, toString(${nameColumn}) AS name, count() AS n,
    toString(max(ts)) AS last_seen,
    toUInt8(max(ts) >= now64(3) - INTERVAL 7 DAY) AS active_7d`,
  groupBy: "harness, name",
});

const UNROUTED_LIMIT = 40;

export const unroutedQuery = (registry: Registry): string =>
  `SELECT * FROM (${unroutedBranchSql("introspection", registry, `${WINDOW} AND ${SELECTED}`, LIVE_UNROUTED_PROJECTION)}) ORDER BY active_7d DESC, n DESC LIMIT ${UNROUTED_LIMIT}`;

export const unroutedTotalsQuery = (registry: Registry): string =>
  `SELECT harness, count() AS names, sum(n) AS rows, countIf(active_7d = 1) AS active_names, sumIf(n, active_7d = 1) AS active_rows FROM (${unroutedBranchSql("introspection", registry, `${WINDOW} AND ${SELECTED}`, LIVE_UNROUTED_PROJECTION)}) GROUP BY harness`;

const UNEXPLAINED: Record<string, true> = {
  "possible break": true,
  "stray (unexplained)": true,
  "not in use, rows present": true,
};

export const coverageSummary = (rows: Row[]): Row => ({
  cells: rows.length,
  unexplained: rows.filter((row) => UNEXPLAINED[String(row["state"])] === true)
    .length,
});

const STATE_DEFINITIONS: Record<CoverageState, string> = {
  healthy: "The route has rows and no unexplained rows elsewhere.",
  "no events": "No rows; this route only has rows when a rare event happens.",
  idle: "No rows because the harness produced nothing in the window.",
  "not emitted":
    "The harness does not emit this signal yet (known harness gap).",
  "not applicable":
    "The harness does not produce this signal, and no rows exist.",
  "stray (explained)":
    "Rows on another harness's route that a registered stray explains.",
  "possible break":
    "The harness is active and should have rows on this route, but has none.",
  "stray (unexplained)": "Rows on a route that no registered stray explains.",
  "not in use": "This machine does not enable the harness.",
  "not in use, rows present":
    "The harness is not enabled here, but its route still has rows.",
};

export const coverageStates = (rows: Row[]): Row[] =>
  (Object.keys(STATE_DEFINITIONS) as CoverageState[]).map((state) => ({
    state,
    cells: rows.filter((row) => row["state"] === state).length,
    definition: STATE_DEFINITIONS[state],
  }));

export function coverageByView(registry: Registry, rows: Row[]): Row[] {
  const views = [...new Set(rows.map((row) => String(row["view"])))];
  return views.map((view) => {
    const cells = rows.filter((row) => row["view"] === view);
    return {
      view,
      view_title:
        registry.signals.find((entry) => entry.view === view)?.view_title ??
        view,
      cells: cells.length,
      healthy: cells.filter((row) => row["state"] === "healthy").length,
      unexplained: coverageSummary(cells)["unexplained"],
    };
  });
}

export const unroutedSummary = (totals: Row[]): Row => ({
  names: totals.reduce((sum, row) => sum + Number(row["names"] ?? 0), 0),
  rows: totals.reduce((sum, row) => sum + Number(row["rows"] ?? 0), 0),
  active_names: totals.reduce(
    (sum, row) => sum + Number(row["active_names"] ?? 0),
    0,
  ),
  active_rows: totals.reduce(
    (sum, row) => sum + Number(row["active_rows"] ?? 0),
    0,
  ),
});

export const isWholeUtcDayWindow = (params: Params): boolean => {
  const start = params["start"] ?? "";
  const end = params["end"] ?? "";
  return (
    /(?:T| )00:00:00(?:\.000)?Z?$/.test(start) &&
    /(?:T| )00:00:00(?:\.000)?Z?$/.test(end)
  );
};

export const UNROUTED_ROLLUP_QUERY = `SELECT
    source,
    harness,
    name,
    n,
    toString(latest) AS last_seen,
    toUInt8(latest >= now64(3) - INTERVAL 7 DAY) AS active_7d
FROM (
    SELECT
        source,
        harness,
        name,
        toUInt64(sum(rows)) AS n,
        max(last_seen) AS latest
    FROM introspection.daily_unrouted_counts FINAL
    WHERE date >= toDate(${START})
        AND date <= toDate({end:DateTime64(3, 'UTC')} - INTERVAL 1 SECOND)
        AND ${SELECTED}
    GROUP BY source, harness, name
)`;

export function unroutedFromRollupRows(rows: Row[]): Unrouted {
  const sorted = rows.toSorted(
    (a, b) =>
      Number(b["active_7d"] ?? 0) - Number(a["active_7d"] ?? 0) ||
      Number(b["n"] ?? 0) - Number(a["n"] ?? 0),
  );
  const byHarness = new Map<
    string,
    {
      harness: string;
      names: number;
      rows: number;
      active_names: number;
      active_rows: number;
    }
  >();
  for (const row of rows) {
    const harness = String(row["harness"] ?? "");
    const n = Number(row["n"] ?? 0);
    const active = Number(row["active_7d"] ?? 0) === 1;
    const entry = byHarness.get(harness) ?? {
      harness,
      names: 0,
      rows: 0,
      active_names: 0,
      active_rows: 0,
    };
    entry.names += 1;
    entry.rows += n;
    if (active) {
      entry.active_names += 1;
      entry.active_rows += n;
    }
    byHarness.set(harness, entry);
  }
  return {
    list: sorted.slice(0, UNROUTED_LIMIT),
    totals: [...byHarness.values()],
  };
}

export const unroutedRows = async (
  query: Query,
  registry: Registry,
  params: Params,
  options?: { useRollup?: boolean },
): Promise<Unrouted> => {
  if (options?.useRollup && isWholeUtcDayWindow(params)) {
    return unroutedFromRollupRows(await query(UNROUTED_ROLLUP_QUERY, params));
  }
  const [list, totals] = await Promise.all([
    query(unroutedQuery(registry), params),
    query(unroutedTotalsQuery(registry), params),
  ]);
  return { list, totals };
};
