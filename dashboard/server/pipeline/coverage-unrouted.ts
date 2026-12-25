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
const NAME_COLUMN: Record<RouteSource, string> = {
  spans: "name",
  logs: "event_name",
  hooks: "event_type",
};

export const strayCondition = (
  registry: Registry,
  source: RouteSource,
): string => {
  const strays = registry.strays.filter((stray) => stray.source === source);
  return strays.length === 0
    ? "0"
    : strays
        .map((stray) => `(harness = '${stray.harness}' AND (${stray.match}))`)
        .join(" OR ");
};

const unroutedParts = (registry: Registry) =>
  SOURCES.map((source) => {
    const claimed = registry.routes
      .filter((route) => route.source === source)
      .map((route) => `(harness = '${route.harness}' AND (${route.match}))`);
    return `SELECT '${source}' AS source, harness, toString(${NAME_COLUMN[source]}) AS name, count() AS n,
    toString(max(ts)) AS last_seen,
    toUInt8(max(ts) >= now64(3) - INTERVAL 7 DAY) AS active_7d
FROM ${SOURCE_RELATION[source]}
WHERE ${WINDOW} AND ${SELECTED} AND NOT (${claimed.join(" OR ") || "0"}) AND NOT (${strayCondition(registry, source)})
GROUP BY harness, name`;
  }).join(" UNION ALL ");

const UNROUTED_LIMIT = 40;

export const unroutedQuery = (registry: Registry): string =>
  `SELECT * FROM (${unroutedParts(registry)}) ORDER BY active_7d DESC, n DESC LIMIT ${UNROUTED_LIMIT}`;

export const unroutedTotalsQuery = (registry: Registry): string =>
  `SELECT harness, count() AS names, sum(n) AS rows, countIf(active_7d = 1) AS active_names, sumIf(n, active_7d = 1) AS active_rows FROM (${unroutedParts(registry)}) GROUP BY harness`;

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

export const unroutedRows = async (
  query: Query,
  registry: Registry,
  params: Params,
): Promise<Unrouted> => {
  const list = await query(unroutedQuery(registry), params);
  const totals = await query(unroutedTotalsQuery(registry), params);
  return { list, totals };
};
