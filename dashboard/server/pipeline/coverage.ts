import {
  HARNESSES,
  type Contribution,
  type ContributionState,
  type Contributions,
  type Harness,
  type Registry,
  type Row,
  type SignalRoute,
} from "../../src/contracts";
import { enabledHarnesses, isHidden } from "../../src/harness-scope";
import { type CoverageState } from "./coverage-unrouted";
import { type RouteCounts } from "./route-counts";

export {
  coverageByView,
  coverageStates,
  coverageSummary,
  isWholeUtcDayWindow,
  SELECTED,
  START,
  UNROUTED_ROLLUP_QUERY,
  unroutedFromRollupRows,
  unroutedQuery,
  unroutedRows,
  unroutedSummary,
  unroutedTotalsQuery,
  WINDOW,
  type CoverageState,
  type Params,
  type Unrouted,
} from "./coverage-unrouted";

export {
  countsFromRollupRows,
  countsFromRows,
  ROUTE_COUNTS_PRIOR_ROLLUP_QUERY,
  ROUTE_COUNTS_ROLLUP_QUERY,
  routeCountQueries,
  routeCounts,
  type RouteCounts,
} from "./route-counts";

const routeOf = (registry: Registry, signal: string, harness: string) =>
  registry.support.find(
    (entry) => entry.signal === signal && entry.harness === harness,
  );

const harnessesWithRows = (registry: Registry, counts: RouteCounts) => {
  const active = new Set<string>();
  for (const route of registry.routes)
    if ((counts.total.get(route.route)?.get(route.harness) ?? 0) > 0)
      active.add(route.harness);
  return active;
};

const hasRoute = (registry: Registry, route: string, harness: Harness) =>
  registry.routes.some(
    (candidate: SignalRoute) =>
      candidate.route === route && candidate.harness === harness,
  );

function foreignCounts(
  registry: Registry,
  counts: RouteCounts,
  signalRoutes: Set<string>,
  own: { route: string; harness: Harness },
): { foreign: number; unexplained: number } {
  let foreign = 0;
  let unexplained = 0;
  const others = [...signalRoutes].filter(
    (route) => route !== own.route && !hasRoute(registry, route, own.harness),
  );
  for (const route of others) {
    foreign += counts.total.get(route)?.get(own.harness) ?? 0;
    unexplained += counts.unexplained.get(route)?.get(own.harness) ?? 0;
  }
  return { foreign, unexplained };
}

type CellCounts = { own: number; foreign: number; unexplained: number };

function notApplicableState(cell: CellCounts): CoverageState {
  if (cell.unexplained > 0 || cell.own > 0) return "stray (unexplained)";
  return cell.foreign > 0 ? "stray (explained)" : "not applicable";
}

function silentState(
  registry: Registry,
  support: Registry["support"][number],
  harness: Harness,
  active: Set<string>,
): CoverageState {
  if (!active.has(harness)) return "idle";
  const expectsEvents = registry.routes.some(
    (route) =>
      route.route === support.route &&
      route.harness === harness &&
      route.expect === "events",
  );
  return expectsEvents ? "no events" : "possible break";
}

function coverageState(
  registry: Registry,
  support: Registry["support"][number],
  harness: Harness,
  active: Set<string>,
  cell: CellCounts,
): CoverageState {
  if (support.alignment === "not applicable") return notApplicableState(cell);
  if (support.alignment === "not emitted") {
    if (cell.own > 0 || cell.unexplained > 0) return "stray (unexplained)";
    if (cell.foreign > 0) return "stray (explained)";
    return "not emitted";
  }
  if (cell.own > 0)
    return cell.unexplained > 0 ? "stray (unexplained)" : "healthy";
  return silentState(registry, support, harness, active);
}

const ownRows = (
  counts: RouteCounts,
  support: Registry["support"][number],
  harness: Harness,
) =>
  support.route === ""
    ? 0
    : (counts.total.get(support.route)?.get(harness) ?? 0);

const CHIP_STATE: Partial<Record<CoverageState, ContributionState>> = {
  healthy: "rows",
  "stray (unexplained)": "rows",
  idle: "no activity",
  "possible break": "route missing",
  "no events": "no events",
  "not emitted": "not applicable",
  "not applicable": "not applicable",
  "stray (explained)": "not applicable",
};

function chip(
  registry: Registry,
  counts: RouteCounts,
  support: Registry["support"][number],
  active: Set<string>,
): Contribution {
  const harness = support.harness;
  const own = ownRows(counts, support, harness);
  if (
    support.alignment === "not applicable" ||
    support.alignment === "not emitted"
  )
    return { state: "not applicable", rows: own, from: null };
  if (own === 0)
    return {
      state: CHIP_STATE[silentState(registry, support, harness, active)]!,
      rows: 0,
      from: null,
    };
  const from = counts.first.get(support.route)?.get(harness) ?? null;
  return { state: "rows", rows: own, from };
}

export function contributions(
  registry: Registry,
  counts: RouteCounts,
): Contributions {
  const active = harnessesWithRows(registry, counts);
  const enabled = enabledHarnesses(registry);
  const result: Contributions = {};
  for (const signal of registry.signals) {
    if (signal.scope !== "harness") continue;
    if (isHidden(registry, signal.signal)) continue;
    const perHarness: Partial<Record<Harness, Contribution>> = {};
    for (const harness of enabled) {
      const support = routeOf(registry, signal.signal, harness);
      if (support)
        perHarness[harness] = chip(registry, counts, support, active);
    }
    result[signal.signal] = perHarness;
  }
  return result;
}

export function coverageGrid(registry: Registry, counts: RouteCounts): Row[] {
  const active = harnessesWithRows(registry, counts);
  const enabled = new Set<string>(enabledHarnesses(registry));
  const rows: Row[] = [];
  for (const signal of registry.signals) {
    if (signal.scope !== "harness" || isHidden(registry, signal.signal))
      continue;
    const signalRoutes = new Set(
      registry.support
        .filter((entry) => entry.signal === signal.signal && entry.route)
        .map((entry) => entry.route),
    );
    for (const harness of HARNESSES) {
      const support = routeOf(registry, signal.signal, harness);
      if (!support) continue;
      const own = ownRows(counts, support, harness);
      const { foreign, unexplained } = foreignCounts(
        registry,
        counts,
        signalRoutes,
        { route: support.route, harness },
      );
      const state: CoverageState = !enabled.has(harness)
        ? own > 0
          ? "not in use, rows present"
          : "not in use"
        : coverageState(registry, support, harness, active, {
            own,
            foreign,
            unexplained,
          });
      rows.push({
        signal: signal.signal,
        title: signal.title,
        view: signal.view,
        harness,
        alignment: support.alignment,
        route: support.route,
        own,
        foreign,
        unexplained,
        state,
      });
    }
  }
  return rows;
}
