import {
  VIEW_IDS,
  type Filters,
  type Harness,
  type Row,
  type ViewPath,
} from "../contracts";
import { fmtCount, fmtPct, fmtPp, num, plain, sentenceCase } from "../format";
import { displayHarnessName, harnessOrderRank } from "./pipeline-helpers";

export const COVERAGE_PAGE_SIZE = 20;

export type CoverageTab = "matrix" | "summary";

export const COVERAGE_TABS: readonly { id: CoverageTab; label: string }[] = [
  { id: "matrix", label: "Coverage matrix" },
  { id: "summary", label: "Harness summary" },
];

export const STATE_MARK: Record<string, { mark: string; tone: string }> = {
  healthy: { mark: "✓", tone: "good" },
  "no events": { mark: "○", tone: "neutral" },
  idle: { mark: "○", tone: "neutral" },
  "not applicable": { mark: "·", tone: "neutral" },
  "stray (explained)": { mark: "≈", tone: "warning" },
  "possible break": { mark: "!", tone: "serious" },
  "stray (unexplained)": { mark: "✕", tone: "critical" },
  "not in use": { mark: "–", tone: "neutral" },
  "not in use, rows present": { mark: "!", tone: "warning" },
};

export const UNEXPLAINED_STATES = new Set([
  "stray (unexplained)",
  "possible break",
  "not in use, rows present",
]);

const NO_EVENTS_STATES = new Set(["no events", "idle"]);

export type CanonicalState =
  | "healthy"
  | "no events"
  | "not applicable"
  | "unexplained"
  | "explained";

export const canonicalState = (rawState: string): CanonicalState => {
  if (rawState === "healthy") return "healthy";
  if (UNEXPLAINED_STATES.has(rawState)) return "unexplained";
  if (NO_EVENTS_STATES.has(rawState)) return "no events";
  if (rawState === "stray (explained)") return "explained";
  return "not applicable";
};

export const CANONICAL_SPEC: Record<
  CanonicalState,
  {
    mark: string;
    discKind: "good" | "warning" | "stray" | "critical" | "no-events" | "na";
    keyLabel: string;
    shortLabel: string;
    reason: string;
    rank: number;
  }
> = {
  unexplained: {
    mark: "✕",
    discKind: "critical",
    keyLabel: "Unexplained (action required)",
    shortLabel: "Unexplained",
    reason: "Unexplained foreign rows",
    rank: 0,
  },
  explained: {
    mark: "≈",
    discKind: "stray",
    keyLabel: "Explained stray",
    shortLabel: "Explained stray",
    reason: "Matched by stray rule",
    rank: 1,
  },
  "no events": {
    mark: "○",
    discKind: "no-events",
    keyLabel: "No events (0 in window)",
    shortLabel: "No events",
    reason: "0 events in window",
    rank: 2,
  },
  healthy: {
    mark: "✓",
    discKind: "good",
    keyLabel: "Healthy (own rows, 0 unexplained)",
    shortLabel: "Healthy",
    reason: "Active route, 0 unexplained",
    rank: 3,
  },
  "not applicable": {
    mark: "·",
    discKind: "na",
    keyLabel: "Not applicable",
    shortLabel: "Not applicable",
    reason: "Signal not emitted",
    rank: 4,
  },
};

export const CANONICAL_ORDER: readonly CanonicalState[] = [
  "healthy",
  "no events",
  "not applicable",
  "unexplained",
  "explained",
];

const VALID_STATE_FILTERS = new Set<string>([
  "healthy",
  "no events",
  "not applicable",
  "unexplained",
  "explained",
]);

export const readCoverageStateFilter = (search: string): string => {
  const param = new URLSearchParams(search).get("state") ?? "";
  return VALID_STATE_FILTERS.has(param) ? param : "";
};

export const coverageHref = (
  viewHref: (id: ViewPath, next?: Filters) => string,
  nextFilters: Filters,
  state: string,
): string => {
  const base = viewHref("pipeline/coverage", nextFilters);
  const [pathname, rawQuery = ""] = base.split("?", 2);
  const params = new URLSearchParams(rawQuery);
  if (state) params.set("state", state);
  else params.delete("state");
  const query = params.toString();
  return query ? `${pathname}?${query}` : pathname!;
};

export const viewRank = (view: string): number => {
  const index = (VIEW_IDS as readonly string[]).indexOf(view);
  return index === -1 ? VIEW_IDS.length : index;
};

export const conciseCellReason = (rawState: string): string => {
  if (rawState === "possible break") return "Active harness, 0 rows";
  if (rawState === "not in use, rows present") {
    return "Disabled harness emitted rows";
  }
  if (rawState === "idle") return "Harness idle in window";
  if (rawState === "not in use") return "Harness disabled";
  return CANONICAL_SPEC[canonicalState(rawState)].reason;
};

export function humanizeRouteText(desc: string, routeKey: string): string {
  const source = (desc || routeKey || "").trim();
  if (!source) return "—";
  return source
    .replace(/<([^>]+)>/g, "$1")
    .replace(
      /\b([a-z0-9]+)\.([a-z0-9_]+)\b/gi,
      (_, prefix: string, rest: string) =>
        `${sentenceCase(prefix)} ${rest.replaceAll("_", " ")}`,
    )
    .replace(/\b([a-z]+_[a-z0-9_]+)\b/g, (token) => token.replaceAll("_", " "))
    .replace(/\b([a-z0-9]+)\s+\1\b/gi, "$1")
    .replace(/\s+/g, " ")
    .trim();
}

export function buildRouteDescriptions(
  routes: { harness: string; route: string; description: string }[],
): Map<string, string> {
  const map = new Map<string, string>();
  for (const route of routes) {
    map.set(`${route.harness}:${route.route}`, plain(route.description));
  }
  return map;
}

export function buildCellLookup(rows: Row[]): Map<string, Row> {
  const map = new Map<string, Row>();
  for (const row of rows) {
    map.set(`${String(row["signal"])}:${String(row["harness"])}`, row);
  }
  return map;
}

export interface SignalUrgency {
  unexplained: number;
  explained: number;
  noEvents: number;
  healthy: number;
}

export function signalUrgency(
  signal: string,
  harnesses: readonly Harness[],
  cellLookup: Map<string, Row>,
): SignalUrgency {
  let unexplained = 0;
  let explained = 0;
  let noEvents = 0;
  let healthy = 0;
  for (const harness of harnesses) {
    const entry = cellLookup.get(`${signal}:${harness}`);
    if (!entry) continue;
    const state = canonicalState(String(entry["state"] ?? ""));
    if (state === "unexplained") unexplained += 1;
    else if (state === "explained") explained += 1;
    else if (state === "no events") noEvents += 1;
    else if (state === "healthy") healthy += 1;
  }
  return { unexplained, explained, noEvents, healthy };
}

function searchScore(sig: Row, needle: string): number {
  if (!needle) return 0;
  const title = String(sig["title"] ?? "").toLowerCase();
  const signalId = String(sig["signal"] ?? "").toLowerCase();
  const view = String(sig["view"] ?? "").toLowerCase();
  if (title === needle) return 0;
  if (title.startsWith(needle)) return 1;
  if (title.includes(needle)) return 2;
  if (signalId.includes(needle) || view.includes(needle)) return 3;
  return -1;
}

export function filterAndOrderSignals(args: {
  allSignals: Row[];
  viewFilter: string;
  trimmedSearch: string;
  stateFilter: string;
  harnesses: readonly Harness[];
  cellLookup: Map<string, Row>;
}): Row[] {
  const {
    allSignals,
    viewFilter,
    trimmedSearch,
    stateFilter,
    harnesses,
    cellLookup,
  } = args;
  const matches: { row: Row; score: number; urgency: SignalUrgency }[] = [];
  for (const sig of allSignals) {
    if (viewFilter && String(sig["view"]) !== viewFilter) continue;
    const score = searchScore(sig, trimmedSearch);
    if (score < 0) continue;
    if (stateFilter) {
      const hasState = harnesses.some((harness) => {
        const entry = cellLookup.get(`${String(sig["signal"])}:${harness}`);
        return (
          entry !== undefined &&
          canonicalState(String(entry["state"] ?? "")) === stateFilter
        );
      });
      if (!hasState) continue;
    }
    matches.push({
      row: sig,
      score,
      urgency: signalUrgency(String(sig["signal"]), harnesses, cellLookup),
    });
  }
  return matches
    .toSorted((a, b) => {
      if (trimmedSearch && a.score !== b.score) return a.score - b.score;
      if (b.urgency.unexplained !== a.urgency.unexplained) {
        return b.urgency.unexplained - a.urgency.unexplained;
      }
      if (b.urgency.explained !== a.urgency.explained) {
        return b.urgency.explained - a.urgency.explained;
      }
      if (b.urgency.noEvents !== a.urgency.noEvents) {
        return b.urgency.noEvents - a.urgency.noEvents;
      }
      const vr =
        viewRank(String(a.row["view"])) - viewRank(String(b.row["view"]));
      if (vr !== 0) return vr;
      return String(a.row["title"] ?? "").localeCompare(
        String(b.row["title"] ?? ""),
      );
    })
    .map((m) => m.row);
}

export function countMatchingCells(
  signals: Row[],
  harnesses: readonly Harness[],
  cellLookup: Map<string, Row>,
  stateFilter: string,
): number {
  let count = 0;
  for (const sig of signals) {
    for (const harness of harnesses) {
      const entry = cellLookup.get(`${String(sig["signal"])}:${harness}`);
      if (!entry) continue;
      if (
        !stateFilter ||
        canonicalState(String(entry["state"] ?? "")) === stateFilter
      ) {
        count += 1;
      }
    }
  }
  return count;
}

export function countDistinctHiddenSignals(
  hidden: readonly { signal: string }[],
): number {
  return new Set(hidden.map((h) => h.signal)).size;
}

export function collectInViewStates(
  signals: Row[],
  harnesses: readonly Harness[],
  cellLookup: Map<string, Row>,
): CanonicalState[] {
  const seen = new Set<CanonicalState>();
  for (const sig of signals) {
    for (const harness of harnesses) {
      const entry = cellLookup.get(`${String(sig["signal"])}:${harness}`);
      if (entry) seen.add(canonicalState(String(entry["state"] ?? "")));
    }
  }
  return CANONICAL_ORDER.filter((state) => seen.has(state));
}

export interface HarnessCoverageStats {
  harness: Harness;
  label: string;
  healthy: number;
  applicable: number;
  unexplained: number;
  explained: number;
  noEvents: number;
  notApplicable: number;
  share: number | null;
}

export function computeHarnessStats(
  allRows: Row[],
  harnesses: readonly Harness[],
): HarnessCoverageStats[] {
  const stats = harnesses.map((harness) => {
    const rows = allRows.filter((row) => row["harness"] === harness);
    let healthy = 0;
    let applicable = 0;
    let unexplained = 0;
    let explained = 0;
    let noEvents = 0;
    let notApplicable = 0;
    for (const row of rows) {
      const raw = String(row["state"] ?? "");
      const canon = canonicalState(raw);
      if (raw === "not applicable" || raw === "not in use") {
        notApplicable += 1;
      } else {
        applicable += 1;
      }
      if (canon === "healthy") healthy += 1;
      else if (canon === "unexplained") unexplained += 1;
      else if (canon === "explained") explained += 1;
      else if (canon === "no events") noEvents += 1;
    }
    const share = applicable > 0 ? (100 * healthy) / applicable : null;
    return {
      harness,
      label: displayHarnessName(harness),
      healthy,
      applicable,
      unexplained,
      explained,
      noEvents,
      notApplicable,
      share,
    };
  });
  return stats.toSorted(
    (a, b) =>
      (b.share ?? -1) - (a.share ?? -1) ||
      harnessOrderRank(a.harness) - harnessOrderRank(b.harness),
  );
}

export function medianHarnessShare(
  harnessStats: readonly HarnessCoverageStats[],
): number | null {
  const values = harnessStats
    .map((h) => h.share)
    .filter((s): s is number => s !== null)
    .toSorted((a, b) => a - b);
  if (values.length === 0) return null;
  const mid = Math.floor(values.length / 2);
  return values.length % 2 === 1
    ? values[mid]!
    : (values[mid - 1]! + values[mid]!) / 2;
}

export function summarizeHarnessParity(harnessStats: HarnessCoverageStats[]) {
  const rated = harnessStats.filter((h) => h.share !== null);
  const best = rated[0];
  const worst = rated.length > 1 ? rated[rated.length - 1] : undefined;
  const full100 = rated.filter((h) => (h.share as number) >= 99.95).length;
  const median = medianHarnessShare(rated);
  const bestTied = best
    ? rated.filter(
        (h) => Math.abs((h.share as number) - (best.share as number)) < 0.05,
      )
    : [];
  const worstTied = worst
    ? rated.filter(
        (h) => Math.abs((h.share as number) - (worst.share as number)) < 0.05,
      )
    : [];
  if (best && worst) {
    const spread = (best.share as number) - (worst.share as number);
    return {
      best,
      worst,
      bestTied,
      worstTied,
      spread,
      median,
      ratedCount: rated.length,
      full100,
      heroVal: fmtPp(spread),
    };
  }
  const single = best ? fmtPct(best.share) : "—";
  return {
    best,
    worst: undefined,
    bestTied,
    worstTied: [],
    spread: null,
    median,
    ratedCount: rated.length,
    full100,
    heroVal: single,
  };
}

export interface CoverageOverviewStats {
  totalCells: number;
  applicable: number;
  healthy: number;
  unexplained: number;
  possibleBreaks: number;
  explained: number;
  noEvents: number;
  excluded: number;
  notApplicable: number;
  notInUse: number;
  healthyShare: number | null;
  affectedViews: number;
  totalViews: number;
  affectedHarnesses: number;
}

function tallyCoverageRows(allRows: Row[]) {
  const counts: Record<CanonicalState, number> = {
    healthy: 0,
    unexplained: 0,
    explained: 0,
    "no events": 0,
    "not applicable": 0,
  };
  const rawCounts = { possibleBreaks: 0, notApplicable: 0, notInUse: 0 };
  const views = new Set<string>();
  const badViews = new Set<string>();
  const badHarnesses = new Set<string>();
  for (const row of allRows) {
    const raw = String(row["state"] ?? "");
    const canon = canonicalState(raw);
    const view = String(row["view"] ?? "");
    counts[canon] += 1;
    if (view) views.add(view);
    rawCounts.possibleBreaks += Number(raw === "possible break");
    rawCounts.notApplicable += Number(raw === "not applicable");
    rawCounts.notInUse += Number(raw === "not in use");
    if (canon === "unexplained") {
      if (view) badViews.add(view);
      if (row["harness"]) badHarnesses.add(String(row["harness"]));
    }
  }
  return {
    counts: {
      healthy: counts.healthy,
      unexplained: counts.unexplained,
      possibleBreaks: rawCounts.possibleBreaks,
      explained: counts.explained,
      noEvents: counts["no events"],
      notApplicable: rawCounts.notApplicable,
      notInUse: rawCounts.notInUse,
    },
    views,
    badViews,
    badHarnesses,
  };
}

export function summarizeCoverageOverview(
  data: Record<string, Row[]>,
  allRows: Row[],
): CoverageOverviewStats {
  const summary = data["coverage_summary"]?.[0] ?? {};
  const totalCells = num(summary["cells"]) || allRows.length;
  const { counts, views, badViews, badHarnesses } = tallyCoverageRows(allRows);
  const resolvedUnexplained = num(summary["unexplained"]) || counts.unexplained;
  const excluded = counts.notApplicable + counts.notInUse;
  const applicable = Math.max(0, totalCells - excluded);
  return {
    totalCells,
    applicable,
    healthy: counts.healthy,
    unexplained: resolvedUnexplained,
    possibleBreaks: counts.possibleBreaks,
    explained: counts.explained,
    noEvents: counts.noEvents,
    excluded,
    notApplicable: counts.notApplicable,
    notInUse: counts.notInUse,
    healthyShare: applicable > 0 ? (100 * counts.healthy) / applicable : null,
    affectedViews: badViews.size,
    totalViews: views.size,
    affectedHarnesses: badHarnesses.size,
  };
}

export function formatExclusionSummary(stats: CoverageOverviewStats): string {
  const parts: string[] = [];
  if (stats.notApplicable > 0) {
    parts.push(`${fmtCount(stats.notApplicable)} not applicable`);
  }
  if (stats.notInUse > 0) {
    parts.push(`${fmtCount(stats.notInUse)} not in use`);
  }
  return parts.length > 0 ? parts.join(", ") : "0 excluded";
}
