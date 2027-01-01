import {
  routePredicates,
  strayCondition,
} from "../../../packages/facts/rollups-pipeline";
import { type Registry, type Row } from "../../src/contracts";
import { batch, type Query } from "../clickhouse";
import {
  isWholeUtcDayWindow,
  SOURCE_RELATION,
  SOURCES,
  START,
  type Params,
} from "./coverage-unrouted";

export type RouteCounts = {
  total: Map<string, Map<string, number>>;
  unexplained: Map<string, Map<string, number>>;
  first: Map<string, Map<string, string>>;
};

const ROUTE_LOOKBACK_DAYS = 90;

export function routeCountQueries(registry: Registry): Record<string, string> {
  const queries: Record<string, string> = {};
  for (const source of SOURCES) {
    const predicates = routePredicates(registry, source);
    if (predicates.length === 0) continue;
    const stray = strayCondition(registry, source);
    const columns = predicates.flatMap(([, match], index) => [
      `countIf((${match}) AND ts >= ${START}) AS t${index}`,
      `countIf((${match}) AND ts >= ${START} AND NOT (${stray})) AS u${index}`,
      `if(countIf((${match}) AND ts < ${START}) = 0, toString(toDate(minIf(ts, ${match}))), '') AS f${index}`,
    ]);
    queries[source] =
      `SELECT harness, ${columns.join(", ")} FROM ${SOURCE_RELATION[source]} WHERE ts >= ${START} - INTERVAL ${ROUTE_LOOKBACK_DAYS} DAY AND ts < {end:DateTime64(3, 'UTC')} GROUP BY harness`;
  }
  return queries;
}

function harnessCounts(rows: Row[], index: number) {
  const totals = new Map<string, number>();
  const rest = new Map<string, number>();
  const first = new Map<string, string>();
  for (const row of rows) {
    totals.set(String(row["harness"]), Number(row[`t${index}`]));
    rest.set(String(row["harness"]), Number(row[`u${index}`]));
    const day = String(row[`f${index}`] ?? "");
    if (Number(row[`t${index}`]) > 0 && day !== "")
      first.set(String(row["harness"]), day);
  }
  return [totals, rest, first] as const;
}

export function countsFromRows(
  registry: Registry,
  rows: Record<string, Row[]>,
): RouteCounts {
  const total = new Map<string, Map<string, number>>();
  const unexplained = new Map<string, Map<string, number>>();
  const first = new Map<string, Map<string, string>>();
  for (const source of SOURCES)
    routePredicates(registry, source).forEach(([route], index) => {
      const [totals, rest, days] = harnessCounts(rows[source] ?? [], index);
      total.set(route, totals);
      unexplained.set(route, rest);
      first.set(route, days);
    });
  return { total, unexplained, first };
}

export const ROUTE_COUNTS_ROLLUP_QUERY = `SELECT
    source,
    route,
    harness,
    toUInt64(sumIf(total_rows, date >= toDate(${START}) AND date <= toDate({end:DateTime64(3, 'UTC')} - INTERVAL 1 SECOND))) AS t,
    toUInt64(sumIf(unexplained_rows, date >= toDate(${START}) AND date <= toDate({end:DateTime64(3, 'UTC')} - INTERVAL 1 SECOND))) AS u,
    if(
        sumIf(total_rows, date < toDate(${START})) = 0,
        toString(minIf(date, total_rows > 0 AND date >= toDate(${START}) AND date <= toDate({end:DateTime64(3, 'UTC')} - INTERVAL 1 SECOND))),
        ''
    ) AS f
FROM introspection.daily_route_counts FINAL
WHERE date >= toDate(${START}) - INTERVAL ${ROUTE_LOOKBACK_DAYS} DAY
    AND date <= toDate({end:DateTime64(3, 'UTC')} - INTERVAL 1 SECOND)
GROUP BY source, route, harness`;

export const ROUTE_COUNTS_PRIOR_ROLLUP_QUERY = `SELECT
    route,
    harness,
    toUInt64(sum(total_rows)) AS prior_rows
FROM introspection.daily_route_counts FINAL
WHERE date >= toDate(${START}) - INTERVAL ${ROUTE_LOOKBACK_DAYS} DAY
    AND date < toDate(${START})
GROUP BY route, harness`;

function routeCountWindowOnlyQueries(
  registry: Registry,
): Record<string, string> {
  const queries: Record<string, string> = {};
  for (const source of SOURCES) {
    const predicates = routePredicates(registry, source);
    if (predicates.length === 0) continue;
    const stray = strayCondition(registry, source);
    const columns = predicates.flatMap(([, match], index) => [
      `countIf(${match}) AS t${index}`,
      `countIf((${match}) AND NOT (${stray})) AS u${index}`,
      `toString(toDate(minIf(ts, ${match}))) AS f${index}`,
    ]);
    queries[source] =
      `SELECT harness, ${columns.join(", ")} FROM ${SOURCE_RELATION[source]} WHERE ts >= ${START} AND ts < {end:DateTime64(3, 'UTC')} GROUP BY harness`;
  }
  return queries;
}

function initRouteCounts(registry: Registry): RouteCounts {
  const total = new Map<string, Map<string, number>>();
  const unexplained = new Map<string, Map<string, number>>();
  const first = new Map<string, Map<string, string>>();
  for (const source of SOURCES) {
    for (const [route] of routePredicates(registry, source)) {
      total.set(route, new Map());
      unexplained.set(route, new Map());
      first.set(route, new Map());
    }
  }
  return { total, unexplained, first };
}

const isRealDay = (day: string): boolean =>
  day !== "" && !day.startsWith("1970");

export function countsFromRollupRows(
  registry: Registry,
  rows: Row[],
): RouteCounts {
  const counts = initRouteCounts(registry);
  for (const row of rows) {
    const route = String(row["route"] ?? "");
    const routeTotal = counts.total.get(route);
    if (!routeTotal) continue;
    const harness = String(row["harness"] ?? "");
    const t = Number(row["t"] ?? 0);
    const day = String(row["f"] ?? "");
    routeTotal.set(harness, t);
    counts.unexplained.get(route)!.set(harness, Number(row["u"] ?? 0));
    if (t > 0 && isRealDay(day)) {
      counts.first.get(route)!.set(harness, day);
    }
  }
  return counts;
}

export async function routeCounts(
  query: Query,
  registry: Registry,
  params: Params,
  options?: { useRollup?: boolean },
): Promise<RouteCounts> {
  if (options?.useRollup) {
    if (isWholeUtcDayWindow(params)) {
      return countsFromRollupRows(
        registry,
        await query(ROUTE_COUNTS_ROLLUP_QUERY, params),
      );
    }
    const [priorRows, windowRows] = await Promise.all([
      query(ROUTE_COUNTS_PRIOR_ROLLUP_QUERY, params),
      batch(query, routeCountWindowOnlyQueries(registry), params),
    ]);
    const counts = countsFromRows(registry, windowRows);
    for (const row of priorRows) {
      if (Number(row["prior_rows"] ?? 0) > 0) {
        counts.first
          .get(String(row["route"] ?? ""))
          ?.delete(String(row["harness"] ?? ""));
      }
    }
    return counts;
  }
  return countsFromRows(
    registry,
    await batch(query, routeCountQueries(registry), params),
  );
}
