import {
  HARNESSES,
  VIEW_IDS,
  type Filters,
  type Harness,
  type Registry,
  type Row,
  type ViewPath,
} from "../../contracts";
import {
  compareNullableNumber,
  fmtCount,
  fmtPct,
  fmtPp,
  num,
  plain,
  sentenceCase,
} from "../../format";
import { enabledHarnesses } from "../../harness-scope";
import { displayHarnessName, harnessOrderRank } from "./model";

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
  "not emitted": { mark: "◇", tone: "neutral" },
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

export const MEASURED_STATES = new Set([
  "healthy",
  "no events",
  "idle",
  "possible break",
  "stray (unexplained)",
]);

export const MEASURED_ALIGNMENTS = new Set(["aligned", "differs"]);

export function isMeasuredRow(rawState: string, alignment: string): boolean {
  if (!MEASURED_STATES.has(rawState)) return false;
  return alignment === "" || MEASURED_ALIGNMENTS.has(alignment);
}

export type CanonicalState =
  | "healthy"
  | "no events"
  | "not emitted"
  | "not applicable"
  | "unexplained"
  | "explained";

export const canonicalState = (rawState: string): CanonicalState => {
  if (rawState === "healthy") return "healthy";
  if (UNEXPLAINED_STATES.has(rawState)) return "unexplained";
  if (NO_EVENTS_STATES.has(rawState)) return "no events";
  if (rawState === "stray (explained)") return "explained";
  if (rawState === "not emitted") return "not emitted";
  return "not applicable";
};

export const CANONICAL_SPEC: Record<
  CanonicalState,
  {
    mark: string;
    discKind:
      | "good"
      | "warning"
      | "stray"
      | "critical"
      | "no-events"
      | "not-emitted"
      | "na";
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
  "not emitted": {
    mark: "◇",
    discKind: "not-emitted",
    keyLabel: "Not emitted (harness gap)",
    shortLabel: "Not emitted",
    reason: "Harness does not emit signal",
    rank: 4,
  },
  "not applicable": {
    mark: "·",
    discKind: "na",
    keyLabel: "Not applicable",
    shortLabel: "Not applicable",
    reason: "Not applicable to harness",
    rank: 5,
  },
};

export const CANONICAL_ORDER: readonly CanonicalState[] = [
  "healthy",
  "no events",
  "not emitted",
  "not applicable",
  "unexplained",
  "explained",
];

const VALID_STATE_FILTERS = new Set<string>([
  "healthy",
  "no events",
  "not emitted",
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

const isStrayDisabledRow = (row: Row): boolean => {
  const state = String(row["state"] ?? "");
  return (
    state === "not in use, rows present" ||
    UNEXPLAINED_STATES.has(state) ||
    num(row["unexplained"]) > 0
  );
};

export function scopedCoverageHarnesses(
  registry: Pick<Registry, "harnesses">,
  allRows: Row[],
  selectedHarness: Harness | "",
): Harness[] {
  if (selectedHarness !== "") return [selectedHarness];
  if (registry.harnesses.length === 0) return [...HARNESSES];
  const enabled = new Set<Harness>(enabledHarnesses(registry));
  const strayDisabled = new Set<string>();
  for (const row of allRows) {
    const harness = String(row["harness"] ?? "");
    if (
      harness &&
      !enabled.has(harness as Harness) &&
      isStrayDisabledRow(row)
    ) {
      strayDisabled.add(harness);
    }
  }
  return HARNESSES.filter(
    (harness) => enabled.has(harness) || strayDisabled.has(harness),
  );
}

export interface HarnessCoverageStats {
  harness: Harness;
  label: string;
  healthy: number;
  applicable: number;
  measured: number;
  totalSignals: number;
  measuredShare: number | null;
  unexplained: number;
  explained: number;
  noEvents: number;
  notEmitted: number;
  notApplicable: number;
  share: number | null;
}

export function buildSupportAlignmentLookup(
  support: readonly { signal: string; harness: string; alignment: string }[],
): Map<string, string> {
  const map = new Map<string, string>();
  for (const entry of support) {
    map.set(`${entry.signal}:${entry.harness}`, entry.alignment);
  }
  return map;
}

export function resolveHarnessSignalIds(
  allRows: Row[],
  registry?: Pick<Registry, "signals">,
): Set<string> {
  const ids = new Set<string>();
  for (const sig of registry?.signals ?? []) {
    if (sig.scope === "harness") ids.add(sig.signal);
  }
  if (ids.size === 0) {
    for (const row of allRows) {
      const sig = String(row["signal"] ?? "");
      if (sig) ids.add(sig);
    }
  }
  return ids;
}

interface HarnessRowAccumulator {
  healthy: number;
  applicable: number;
  unexplained: number;
  explained: number;
  noEvents: number;
  notEmitted: number;
  notApplicable: number;
  measuredSignals: Set<string>;
}

function rowAlignmentValue(
  row: Row,
  sig: string,
  harness: Harness,
  supportAlignment: Map<string, string>,
): string {
  const inline = String(row["alignment"] ?? "");
  return inline || (supportAlignment.get(`${sig}:${harness}`) ?? "");
}

function bumpCanonicalCount(acc: HarnessRowAccumulator, canon: CanonicalState) {
  if (canon === "healthy") acc.healthy += 1;
  else if (canon === "unexplained") acc.unexplained += 1;
  else if (canon === "explained") acc.explained += 1;
  else if (canon === "no events") acc.noEvents += 1;
}

function accumulateHarnessRow(
  acc: HarnessRowAccumulator,
  row: Row,
  harness: Harness,
  supportAlignment: Map<string, string>,
): void {
  const raw = String(row["state"] ?? "");
  const sig = String(row["signal"] ?? "");
  if (raw === "not applicable" || raw === "not in use") acc.notApplicable += 1;
  else if (raw === "not emitted") acc.notEmitted += 1;
  else acc.applicable += 1;
  const alignment = rowAlignmentValue(row, sig, harness, supportAlignment);
  if (sig && isMeasuredRow(raw, alignment)) acc.measuredSignals.add(sig);
  bumpCanonicalCount(acc, canonicalState(raw));
}

function buildSingleHarnessStats(
  harness: Harness,
  allRows: Row[],
  totalSignalBase: number,
  supportAlignment: Map<string, string>,
): HarnessCoverageStats {
  const acc: HarnessRowAccumulator = {
    healthy: 0,
    applicable: 0,
    unexplained: 0,
    explained: 0,
    noEvents: 0,
    notEmitted: 0,
    notApplicable: 0,
    measuredSignals: new Set<string>(),
  };
  for (const row of allRows) {
    if (row["harness"] === harness) {
      accumulateHarnessRow(acc, row, harness, supportAlignment);
    }
  }
  const measured = acc.measuredSignals.size;
  const totalSignals = Math.max(totalSignalBase, measured);
  return {
    harness,
    label: displayHarnessName(harness),
    healthy: acc.healthy,
    applicable: acc.applicable,
    measured,
    totalSignals,
    measuredShare: totalSignals > 0 ? (100 * measured) / totalSignals : null,
    unexplained: acc.unexplained,
    explained: acc.explained,
    noEvents: acc.noEvents,
    notEmitted: acc.notEmitted,
    notApplicable: acc.notApplicable,
    share: acc.applicable > 0 ? (100 * acc.healthy) / acc.applicable : null,
  };
}

function compareHealthThenCoverage(
  a: HarnessCoverageStats,
  b: HarnessCoverageStats,
): number {
  const shareDiff = compareNullableNumber(a.share, b.share, "desc");
  if (shareDiff !== 0) return shareDiff;
  const covDiff = compareNullableNumber(
    a.measuredShare,
    b.measuredShare,
    "desc",
  );
  if (covDiff !== 0) return covDiff;
  if (b.measured !== a.measured) return b.measured - a.measured;
  return harnessOrderRank(a.harness) - harnessOrderRank(b.harness);
}

export function computeHarnessStats(
  allRows: Row[],
  harnesses: readonly Harness[],
  registry?: Pick<Registry, "signals" | "support">,
): HarnessCoverageStats[] {
  const signalIds = resolveHarnessSignalIds(allRows, registry);
  const supportAlignment = buildSupportAlignmentLookup(registry?.support ?? []);
  const stats = harnesses.map((harness) =>
    buildSingleHarnessStats(harness, allRows, signalIds.size, supportAlignment),
  );
  return stats.toSorted(compareHealthThenCoverage);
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
  const rated = harnessStats
    .filter((h) => h.share !== null)
    .toSorted(compareHealthThenCoverage);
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
  notEmitted: number;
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
    "not emitted": 0,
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
      notEmitted: counts["not emitted"],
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
  rawRowCount = allRows.length,
): CoverageOverviewStats {
  const isScoped = allRows.length < rawRowCount;
  const summary = isScoped ? {} : (data["coverage_summary"]?.[0] ?? {});
  const totalCells = num(summary["cells"]) || allRows.length;
  const { counts, views, badViews, badHarnesses } = tallyCoverageRows(allRows);
  const resolvedUnexplained = num(summary["unexplained"]) || counts.unexplained;
  const excluded = counts.notApplicable + counts.notEmitted + counts.notInUse;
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
    notEmitted: counts.notEmitted,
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
  if (stats.notEmitted > 0) {
    parts.push(`${fmtCount(stats.notEmitted)} not emitted`);
  }
  if (stats.notApplicable > 0) {
    parts.push(`${fmtCount(stats.notApplicable)} not applicable`);
  }
  if (stats.notInUse > 0) {
    parts.push(`${fmtCount(stats.notInUse)} not in use`);
  }
  return parts.length > 0 ? parts.join(", ") : "0 excluded";
}
