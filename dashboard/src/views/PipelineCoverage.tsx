import { useEffect, useMemo, useState } from "react";
import { DataTable, TrackedBarList, type TrackedBarRow } from "../charts";
import {
  HARNESSES,
  VIEW_IDS,
  type Filters,
  type Harness,
  type Row,
  type ViewPath,
} from "../contracts";
import {
  HarnessName,
  HeadContext,
  InfoPopover,
  KeyStrip,
  Panel,
  Section,
  useView,
  ViewLink,
} from "../components";
import {
  fmtCount,
  fmtPct,
  formatUtcRange,
  HARNESS_LABEL,
  num,
  plain,
  plural,
} from "../format";
import { VIEWS } from "../routes";

const viewRank = (view: string): number => {
  const index = (VIEW_IDS as readonly string[]).indexOf(view);
  return index === -1 ? VIEW_IDS.length : index;
};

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

const UNEXPLAINED_STATES = new Set([
  "stray (unexplained)",
  "possible break",
  "not in use, rows present",
]);

const NO_EVENTS_STATES = new Set(["no events", "idle"]);

type CanonicalState =
  | "healthy"
  | "no events"
  | "not applicable"
  | "unexplained"
  | "explained";

const canonicalState = (rawState: string): CanonicalState => {
  if (rawState === "healthy") return "healthy";
  if (UNEXPLAINED_STATES.has(rawState)) return "unexplained";
  if (NO_EVENTS_STATES.has(rawState)) return "no events";
  if (rawState === "stray (explained)") return "explained";
  return "not applicable";
};

const CANONICAL_SPEC: Record<
  CanonicalState,
  { mark: string; tone: string; swatch: string; label: string; reason: string }
> = {
  healthy: {
    mark: "✓",
    tone: "good",
    swatch: "var(--color-status-healthy)",
    label: "Healthy — own rows, 0 unexplained",
    reason: "Route has own rows and zero unexplained foreign rows",
  },
  "no events": {
    mark: "○",
    tone: "neutral",
    swatch: "var(--color-status-no-events)",
    label: "No events — 0 rows on route",
    reason: "Expected route has no rows in the selected window",
  },
  "not applicable": {
    mark: "·",
    tone: "neutral",
    swatch: "var(--color-status-not-emitted)",
    label: "Not applicable — omitted by harness",
    reason: "Harness does not emit this signal",
  },
  unexplained: {
    mark: "✕",
    tone: "critical",
    swatch: "var(--color-status-stray-unexplained)",
    label: "Unexplained — foreign rows or broken route",
    reason: "Unexplained foreign rows on another harness's route",
  },
  explained: {
    mark: "≈",
    tone: "warning",
    swatch: "var(--color-status-stray-explained)",
    label: "Explained stray — registered rule",
    reason: "Foreign rows explained by a registered stray rule",
  },
};

const CANONICAL_ORDER: readonly CanonicalState[] = [
  "healthy",
  "no events",
  "not applicable",
  "unexplained",
  "explained",
];

export function StateChip({ state }: { state: string }) {
  const spec = STATE_MARK[state] ?? { mark: "?", tone: "neutral" };
  return (
    <span className={`state-chip ${spec.tone}`}>
      <b aria-hidden="true">{spec.mark}</b>
      {state}
    </span>
  );
}

const VALID_STATE_FILTERS = new Set([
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

const initialStateFilter = (): string => {
  if (typeof window === "undefined") return "";
  return readCoverageStateFilter(window.location.search);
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

const reasonForCell = (rawState: string): string => {
  if (rawState === "possible break")
    return "Active harness emitted zero rows on an expected route";
  if (rawState === "not in use, rows present")
    return "Disabled harness has unexpected rows on its route";
  if (rawState === "idle")
    return "Harness produced no activity in the selected window";
  return CANONICAL_SPEC[canonicalState(rawState)].reason;
};

function CoverageCellView(props: {
  entry: Row | undefined;
  signalTitle: string;
  harness: Harness;
  routeDescription: string;
}) {
  const { entry, signalTitle, harness, routeDescription } = props;
  if (!entry) return null;
  const rawState = String(entry["state"] ?? "");
  const canon = canonicalState(rawState);
  const spec = CANONICAL_SPEC[canon];
  const routeKey = String(entry["route"] ?? "");
  const routeLabel = routeDescription
    ? `${routeDescription} (${routeKey})`
    : routeKey || "No route";
  return (
    <details className="cell-detail">
      <summary
        aria-label={`${signalTitle}, ${HARNESS_LABEL[harness]}: ${canon}`}
        title={`${HARNESS_LABEL[harness]}: ${canon}`}
      >
        <span className={`state-chip ${spec.tone}`}>
          <b aria-hidden="true">{spec.mark}</b>
        </span>
      </summary>
      <dl className="turn-node-dl">
        <dt>State</dt>
        <dd>{canon}</dd>
        <dt>Route</dt>
        <dd>{routeLabel}</dd>
        <dt>Own rows</dt>
        <dd>{fmtCount(num(entry["own"]))}</dd>
        <dt>Foreign rows</dt>
        <dd>{fmtCount(num(entry["foreign"]))}</dd>
        <dt>Unexplained</dt>
        <dd>{fmtCount(num(entry["unexplained"]))}</dd>
        <dt>Reason</dt>
        <dd>{reasonForCell(rawState)}</dd>
      </dl>
    </details>
  );
}

export function CoverageSummary(props: {
  data: Record<string, Row[]>;
  span: 4 | 12;
  linked: boolean;
  signals?: string[];
}) {
  const { data, span, linked } = props;
  const cells = num(data["coverage_summary"]?.[0]?.["cells"]);
  const states = data["coverage_states"] ?? [];
  const healthy = num(
    states.find((row) => row["state"] === "healthy")?.["cells"],
  );
  const others = states.filter(
    (row) => row["state"] !== "healthy" && num(row["cells"]) > 0,
  );
  return (
    <Panel
      title="Coverage by view"
      subtitle="Signal × harness cells for the selected window"
      signals={["pipeline.coverage"]}
      source={["coverage", "route_counts"]}
      span={span}
      zone="summary"
      dataQ="Q28"
    >
      <p className="coverage-total">
        <strong>{fmtCount(healthy)}</strong> healthy of {fmtCount(cells)} signal
        × harness cells
      </p>
      {others.length > 0 && (
        <ul className="coverage-states" aria-label="Cells by state">
          {others.map((row) => (
            <li key={String(row["state"])}>
              <StateChip state={String(row["state"])} />
              <span>{fmtCount(num(row["cells"]))}</span>
            </li>
          ))}
        </ul>
      )}
      <div className="coverage-views">
        <DataTable
          columns={[
            {
              key: "view_title",
              label: "View",
              render: (row) =>
                linked ? (
                  <ViewLink view="pipeline/coverage">
                    {String(row["view_title"])}
                  </ViewLink>
                ) : (
                  String(row["view_title"])
                ),
            },
            {
              key: "healthy",
              label: "Healthy",
              numeric: true,
              render: (row) =>
                `${fmtCount(num(row["healthy"]))} / ${fmtCount(num(row["cells"]))}`,
            },
            { key: "unexplained", label: "Unexplained", numeric: true },
          ]}
          rows={data["coverage_by_view"] ?? []}
          label="Coverage by view"
        />
      </div>
    </Panel>
  );
}

interface HarnessCoverageStats {
  harness: Harness;
  healthy: number;
  applicable: number;
  unexplained: number;
  noEvents: number;
  share: number | null;
}

interface CoverageViewGroup {
  view: string;
  title: string;
  signals: Row[];
}

function buildRouteDescriptions(
  routes: { harness: string; route: string; description: string }[],
): Map<string, string> {
  const map = new Map<string, string>();
  for (const route of routes) {
    map.set(`${route.harness}:${route.route}`, plain(route.description));
  }
  return map;
}

function buildCellLookup(rows: Row[]): Map<string, Row> {
  const map = new Map<string, Row>();
  for (const row of rows) {
    map.set(`${String(row["signal"])}:${String(row["harness"])}`, row);
  }
  return map;
}

function filterCoverageSignals(args: {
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
  return allSignals.filter((sig) => {
    if (viewFilter && String(sig["view"]) !== viewFilter) return false;
    if (trimmedSearch) {
      const haystack =
        `${String(sig["title"] ?? "")} ${String(sig["signal"] ?? "")}`.toLowerCase();
      if (!haystack.includes(trimmedSearch)) return false;
    }
    if (!stateFilter) return true;
    return harnesses.some((harness) => {
      const entry = cellLookup.get(`${String(sig["signal"])}:${harness}`);
      return (
        entry !== undefined &&
        canonicalState(String(entry["state"] ?? "")) === stateFilter
      );
    });
  });
}

function summarizeCoverageTotals(
  data: Record<string, Row[]>,
  allRows: Row[],
): { totalCells: number; unexplainedTotal: number } {
  const summary = data["coverage_summary"]?.[0] ?? {};
  const totalCells = num(summary["cells"]) || allRows.length;
  const unexplainedTotal =
    num(summary["unexplained"]) ||
    allRows.filter((row) => UNEXPLAINED_STATES.has(String(row["state"] ?? "")))
      .length;
  return { totalCells, unexplainedTotal };
}

function groupCoverageViews(
  filteredSignals: Row[],
  titleFor: (view: string) => string,
): CoverageViewGroup[] {
  const present = [
    ...new Set(filteredSignals.map((row) => String(row["view"]))),
  ].toSorted((a, b) => {
    if (a === "pipeline") return -1;
    if (b === "pipeline") return 1;
    return viewRank(a) - viewRank(b) || a.localeCompare(b);
  });
  return present.map((view) => ({
    view,
    title: titleFor(view),
    signals: filteredSignals.filter((row) => String(row["view"]) === view),
  }));
}

function collectInViewStates(
  filteredSignals: Row[],
  harnesses: readonly Harness[],
  cellLookup: Map<string, Row>,
) {
  const seen = new Set<CanonicalState>();
  for (const sig of filteredSignals) {
    for (const harness of harnesses) {
      const entry = cellLookup.get(`${String(sig["signal"])}:${harness}`);
      if (entry) seen.add(canonicalState(String(entry["state"] ?? "")));
    }
  }
  return CANONICAL_ORDER.filter((state) => seen.has(state)).map((state) => ({
    glyph: CANONICAL_SPEC[state].mark,
    swatch: CANONICAL_SPEC[state].swatch,
    label: CANONICAL_SPEC[state].label,
    state,
  }));
}

function computeHarnessStats(
  allRows: Row[],
  harnesses: readonly Harness[],
): HarnessCoverageStats[] {
  const stats = harnesses.map((harness) => {
    const rows = allRows.filter((row) => row["harness"] === harness);
    let healthy = 0;
    let applicable = 0;
    let unexplained = 0;
    let noEvents = 0;
    for (const row of rows) {
      const raw = String(row["state"] ?? "");
      const canon = canonicalState(raw);
      if (raw !== "not applicable" && raw !== "not in use") {
        applicable += 1;
      }
      if (canon === "healthy") healthy += 1;
      if (canon === "unexplained") unexplained += 1;
      if (canon === "no events") noEvents += 1;
    }
    const share = applicable > 0 ? (100 * healthy) / applicable : null;
    return { harness, healthy, applicable, unexplained, noEvents, share };
  });
  return stats.toSorted(
    (a, b) =>
      (b.share ?? -1) - (a.share ?? -1) ||
      HARNESS_LABEL[a.harness].localeCompare(HARNESS_LABEL[b.harness]),
  );
}

interface CellEligibilitySummary {
  applicable: number;
  notApplicable: number;
  notInUse: number;
  excluded: number;
}

function summarizeCellEligibility(allRows: Row[]): CellEligibilitySummary {
  let applicable = 0;
  let notApplicable = 0;
  let notInUse = 0;
  for (const row of allRows) {
    const raw = String(row["state"] ?? "");
    if (raw === "not applicable") notApplicable += 1;
    else if (raw === "not in use") notInUse += 1;
    else applicable += 1;
  }
  return {
    applicable,
    notApplicable,
    notInUse,
    excluded: notApplicable + notInUse,
  };
}

function formatExclusionBreakdown(e: CellEligibilitySummary): string {
  const parts: string[] = [];
  if (e.notApplicable > 0) {
    parts.push(`${fmtCount(e.notApplicable)} not applicable`);
  }
  if (e.notInUse > 0) parts.push(`${fmtCount(e.notInUse)} not in use`);
  return parts.length > 0 ? parts.join(" + ") : "0 excluded";
}

function buildHealthyBarRows(stats: HarnessCoverageStats[]): TrackedBarRow[] {
  return stats.map((stat) => ({
    key: stat.harness,
    label: <HarnessName value={stat.harness} />,
    bars: [
      {
        value: stat.share,
        max: 100,
        color: "var(--color-status-healthy)",
        label: fmtPct(stat.share),
        title: `${fmtCount(stat.healthy)} / ${fmtCount(stat.applicable)} applicable cells healthy`,
      },
    ],
    columns: [plural(stat.applicable, "cell")],
    detail: [
      {
        label: "Healthy",
        value: `${fmtCount(stat.healthy)} / ${fmtCount(stat.applicable)} (${fmtPct(stat.share)})`,
      },
      { label: "Unexplained", value: fmtCount(stat.unexplained) },
      { label: "No events", value: fmtCount(stat.noEvents) },
    ],
  }));
}

function CoverageVerdictBanner({
  unexplainedTotal,
  totalCells,
  unavailable = false,
}: {
  unexplainedTotal: number;
  totalCells: number;
  unavailable?: boolean;
}) {
  if (unavailable) {
    return (
      <div
        className="verdict-banner verdict-insufficient"
        data-zone="head"
        data-q="Q28"
        data-state="insufficient"
        role="status"
      >
        <div className="verdict-main">
          <span className="verdict-badge" data-state="insufficient">
            <b aria-hidden="true">!</b>
            Unavailable
          </span>
          <p className="verdict-headline">
            Route counts could not be loaded; coverage health cannot be
            verified.
          </p>
        </div>
      </div>
    );
  }
  const hasUnexplained = unexplainedTotal > 0;
  return (
    <div
      className={`verdict-banner ${hasUnexplained ? "verdict-worsening" : "verdict-improving"}`}
      data-zone="head"
      data-q="Q28"
      role="status"
    >
      <div className="verdict-main">
        <span
          className="verdict-badge"
          data-state={hasUnexplained ? "worsening" : "improving"}
        >
          <b aria-hidden="true">{hasUnexplained ? "✕" : "✓"}</b>
          {hasUnexplained ? "Needs investigation" : "Healthy"}
        </span>
        <p className="verdict-headline">
          {hasUnexplained
            ? `${fmtCount(unexplainedTotal)} of ${fmtCount(totalCells)} signal-by-harness cells have unexplained foreign rows and require investigation.`
            : `All ${fmtCount(totalCells)} signal-by-harness cells have zero unexplained foreign rows.`}
        </p>
      </div>
      <div className="verdict-aside">
        <InfoPopover label="About coverage verdict states">
          <div className="verdict-gate-note">
            <p>
              <strong>Needs investigation</strong> triggers when any cell has
              unexplained foreign rows (rows arriving on another harness&apos;s
              route without a registered stray rule), a possible break, or rows
              on a disabled route.
            </p>
            <p>
              <strong>Healthy</strong> means zero unexplained cells across all
              visible signal-by-harness combinations.
            </p>
          </div>
        </InfoPopover>
      </div>
    </div>
  );
}

function countGroupUnexplained(
  signals: Row[],
  harnesses: readonly Harness[],
  cellLookup: Map<string, Row>,
): number {
  let count = 0;
  for (const sig of signals) {
    for (const harness of harnesses) {
      const entry = cellLookup.get(`${String(sig["signal"])}:${harness}`);
      if (
        entry &&
        canonicalState(String(entry["state"] ?? "")) === "unexplained"
      ) {
        count += 1;
      }
    }
  }
  return count;
}

function CoverageMatrixGroups({
  groupedViews,
  harnesses,
  cellLookup,
  routeDescriptions,
  expandFiltered,
  hasLocalFilter,
  stateFilter,
  viewFilter,
}: {
  groupedViews: CoverageViewGroup[];
  harnesses: readonly Harness[];
  cellLookup: Map<string, Row>;
  routeDescriptions: Map<string, string>;
  expandFiltered: boolean;
  hasLocalFilter: boolean;
  stateFilter: string;
  viewFilter: string;
}) {
  const [sortDir, setSortDir] = useState<"ascending" | "descending">(
    "ascending",
  );
  if (groupedViews.length === 0) {
    return (
      <p className="empty">
        No coverage cells match the current view, state, or signal filter.
      </p>
    );
  }
  const toggleSort = () =>
    setSortDir((cur) => (cur === "ascending" ? "descending" : "ascending"));
  return (
    <>
      {groupedViews.map((group) => {
        const orderedSignals =
          sortDir === "ascending"
            ? group.signals
            : [...group.signals].toReversed();
        const groupUnexplained = countGroupUnexplained(
          group.signals,
          harnesses,
          cellLookup,
        );
        const isDefaultOpen = expandFiltered || groupUnexplained > 0;
        return (
          <details
            key={`${group.view}-${hasLocalFilter ? "f" : "d"}-${stateFilter}-${viewFilter}-${groupUnexplained > 0 ? "u" : "h"}`}
            className="l2-fold"
            open={isDefaultOpen || undefined}
            data-q="Q28"
          >
            <summary>
              <span>{group.title}</span>
              <span className="fold-count session-link-wrap">
                {groupUnexplained > 0 && (
                  <span className="state-chip critical">
                    <b aria-hidden="true">✕</b>
                    {plural(groupUnexplained, "unexplained cell")}
                  </span>
                )}
                <span>{plural(group.signals.length, "signal")}</span>
              </span>
            </summary>
            <div className="l2-fold-body">
              <div className="table-wrap coverage no-scroll-trap">
                <table
                  role="grid"
                  aria-label={`${group.title} coverage matrix`}
                >
                  <thead>
                    <tr>
                      <th scope="col" aria-sort={sortDir}>
                        <button
                          type="button"
                          className="sort-btn"
                          onClick={toggleSort}
                        >
                          Signal {sortDir === "ascending" ? "▲" : "▼"}
                        </button>
                      </th>
                      {harnesses.map((harness) => (
                        <td className="matrix-row-label" key={harness}>
                          {HARNESS_LABEL[harness]}
                        </td>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {orderedSignals.map((sig) => (
                      <tr key={String(sig["signal"])}>
                        <td className="matrix-row-label">
                          {String(sig["title"])}
                        </td>
                        {harnesses.map((harness) => {
                          const entry = cellLookup.get(
                            `${String(sig["signal"])}:${harness}`,
                          );
                          const routeKey = String(entry?.["route"] ?? "");
                          return (
                            <td key={harness}>
                              <CoverageCellView
                                entry={entry}
                                signalTitle={String(sig["title"] ?? "")}
                                harness={harness}
                                routeDescription={
                                  routeDescriptions.get(
                                    `${harness}:${routeKey}`,
                                  ) ?? ""
                                }
                              />
                            </td>
                          );
                        })}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          </details>
        );
      })}
    </>
  );
}

function InvestigateUnexplainedPanel({
  unexplainedTotal,
  affectedHarnesses,
  focusUnexplained,
}: {
  unexplainedTotal: number;
  affectedHarnesses: HarnessCoverageStats[];
  focusUnexplained: (harness?: Harness) => void;
}) {
  const { filters, viewHref } = useView();
  return (
    <Panel
      title="Investigate unexplained cells"
      subtitle="Filter the coverage matrix to cells needing route investigation"
      signals={["pipeline.coverage"]}
      source={["coverage", "route_counts"]}
      span={6}
      zone="next"
      dataQ="Q28"
      hideContributors
    >
      {unexplainedTotal === 0 ? (
        <p className="empty">
          Zero unexplained coverage cells in the selected window.
        </p>
      ) : (
        <>
          <div>
            <a
              className="view-link"
              href={coverageHref(viewHref, filters, "unexplained")}
              onClick={(event) => {
                event.preventDefault();
                focusUnexplained();
              }}
            >
              Show all {plural(unexplainedTotal, "unexplained cell")} →
            </a>
          </div>
          {affectedHarnesses.length > 0 && (
            <>
              <p className="scope">
                Affected harnesses (ordered by unexplained cell count):
              </p>
              <ul className="coverage-states" aria-label="Affected harnesses">
                {affectedHarnesses.map((stat) => (
                  <li key={stat.harness}>
                    <a
                      className="view-link"
                      href={coverageHref(
                        viewHref,
                        {
                          ...filters,
                          harness: stat.harness,
                        },
                        "unexplained",
                      )}
                      onClick={(event) => {
                        event.preventDefault();
                        focusUnexplained(stat.harness);
                      }}
                    >
                      {HARNESS_LABEL[stat.harness]} (
                      {plural(stat.unexplained, "unexplained cell")}) →
                    </a>
                  </li>
                ))}
              </ul>
            </>
          )}
        </>
      )}
    </Panel>
  );
}

export function PipelineCoverage({ data }: { data: Record<string, Row[]> }) {
  const { filters, registry, viewHref, navigate, errors } = useView();
  const [viewFilter, setViewFilter] = useState<string>("");
  const [stateFilter, setStateFilter] = useState<string>(initialStateFilter);
  const [search, setSearch] = useState<string>("");

  useEffect(() => {
    if (typeof window === "undefined") return;
    const syncState = () =>
      setStateFilter(readCoverageStateFilter(window.location.search));
    window.addEventListener("popstate", syncState);
    return () => window.removeEventListener("popstate", syncState);
  }, []);

  const updateStateFilter = (nextState: string) => {
    setStateFilter(nextState);
    if (typeof window !== "undefined") {
      navigate(coverageHref(viewHref, filters, nextState), filters);
    }
  };

  const allRows = data["coverage"] ?? [];
  const harnesses: readonly Harness[] =
    filters.harness === "" ? HARNESSES : [filters.harness];

  const routeDescriptions = useMemo(
    () => buildRouteDescriptions(registry.routes),
    [registry.routes],
  );
  const titleFor = (view: string): string =>
    registry.signals.find((entry) => entry.view === view)?.view_title ??
    VIEWS.find((entry) => entry.id === view)?.title ??
    view;

  const allSignals = useMemo(
    () => [
      ...new Map(allRows.map((row) => [String(row["signal"]), row])).values(),
    ],
    [allRows],
  );
  const availableViews = useMemo(
    () =>
      [...new Set(allSignals.map((row) => String(row["view"])))].toSorted(
        (a, b) => viewRank(a) - viewRank(b) || a.localeCompare(b),
      ),
    [allSignals],
  );
  const cellLookup = useMemo(() => buildCellLookup(allRows), [allRows]);
  const trimmedSearch = search.trim().toLowerCase();
  const filteredSignals = useMemo(
    () =>
      filterCoverageSignals({
        allSignals,
        viewFilter,
        trimmedSearch,
        stateFilter,
        harnesses,
        cellLookup,
      }),
    [allSignals, viewFilter, trimmedSearch, stateFilter, harnesses, cellLookup],
  );

  const groupedViews = useMemo(
    () => groupCoverageViews(filteredSignals, titleFor),
    [filteredSignals],
  );

  const inViewStates = useMemo(
    () => collectInViewStates(filteredSignals, harnesses, cellLookup),
    [filteredSignals, harnesses, cellLookup],
  );

  const { totalCells, unexplainedTotal } = summarizeCoverageTotals(
    data,
    allRows,
  );
  const eligibility = useMemo(
    () => summarizeCellEligibility(allRows),
    [allRows],
  );
  const exclusionBreakdown = formatExclusionBreakdown(eligibility);

  const harnessStats = useMemo(
    () => computeHarnessStats(allRows, harnesses),
    [allRows, harnesses],
  );
  const healthyBarRows = buildHealthyBarRows(harnessStats);
  const affectedHarnesses = harnessStats
    .filter((stat) => stat.unexplained > 0)
    .toSorted(
      (a, b) =>
        b.unexplained - a.unexplained ||
        HARNESS_LABEL[a.harness].localeCompare(HARNESS_LABEL[b.harness]),
    );

  const hasLocalFilter =
    viewFilter !== "" || stateFilter !== "" || trimmedSearch !== "";
  const expandFiltered = hasLocalFilter && filteredSignals.length <= 50;

  const focusUnexplained = (harness?: Harness) => {
    setViewFilter("");
    setSearch("");
    setStateFilter("unexplained");
    const next =
      harness !== undefined && filters.harness !== harness
        ? { ...filters, harness }
        : filters;
    navigate(coverageHref(viewHref, next, "unexplained"), next);
    document
      .getElementById("coverage-matrix")
      ?.scrollIntoView({ behavior: "smooth" });
  };

  const coverageUnavailable = "route_counts" in errors || "coverage" in errors;
  const rangeLabel = formatUtcRange(filters);

  return (
    <>
      <CoverageVerdictBanner
        unexplainedTotal={unexplainedTotal}
        totalCells={totalCells}
        unavailable={coverageUnavailable}
      />

      <HeadContext
        dataQ="Q28"
        rows={[
          { label: "Range", value: rangeLabel },
          {
            label: "Signals",
            value: (
              <span className="session-link-wrap">
                <span>
                  {plural(allSignals.length, "visible harness-scoped signal")}
                </span>
                <InfoPopover label="About hidden registry signals">
                  <p className="scope">
                    {fmtCount(registry.hidden.length)} registry signals are
                    hidden on this machine because an enabled harness does not
                    emit them; {fmtCount(registry.exclusions.length)} additional
                    signals are excluded across all harnesses.
                  </p>
                </InfoPopover>
              </span>
            ),
          },
          {
            label: "Harnesses",
            value: plural(harnesses.length, "harness", "harnesses"),
          },
          {
            label: "Applicable cells",
            value: `${fmtCount(eligibility.applicable)} of ${fmtCount(totalCells)}`,
          },
          {
            label: "Excluded cells",
            value: exclusionBreakdown,
          },
        ]}
      />

      <Section zone="map" dataQ="Q28" hideContributors>
        <Panel
          id="coverage-matrix"
          title="Signal by harness coverage matrix"
          subtitle="Own rows on expected routes vs. unexplained foreign rows; expand any cell for route counts"
          signals={["pipeline.coverage"]}
          source={["coverage", "route_counts"]}
          span={12}
          zone="map"
          dataQ="Q28"
          hideContributors
          infoExtra={
            <>
              <p>
                <strong>Own rows</strong> are telemetry rows arriving on the
                capture route registered for that harness and signal.
              </p>
              <p>
                <strong>Foreign rows</strong> arrive on another harness&apos;s
                route; they are marked <strong>unexplained</strong> unless a
                registered stray rule accounts for them.
              </p>
            </>
          }
        >
          <div
            className="inline-controls"
            data-zone="filters"
            data-q="Q28"
            role="region"
            aria-label="Coverage matrix filters"
          >
            <select
              aria-label="Filter by view"
              value={viewFilter}
              onChange={(event) => setViewFilter(event.target.value)}
            >
              <option value="">All views</option>
              {availableViews.map((view) => (
                <option key={view} value={view}>
                  {titleFor(view)}
                </option>
              ))}
            </select>
            <select
              aria-label="Filter by state"
              value={stateFilter}
              onChange={(event) => updateStateFilter(event.target.value)}
            >
              <option value="">All states</option>
              <option value="healthy">Healthy</option>
              <option value="no events">No events</option>
              <option value="not applicable">Not applicable</option>
              <option value="unexplained">Unexplained</option>
            </select>
            <input
              type="search"
              aria-label="Search signal name"
              placeholder="Search signal..."
              value={search}
              onChange={(event) => setSearch(event.target.value)}
            />
            {hasLocalFilter && (
              <button
                type="button"
                className="refresh"
                onClick={() => {
                  setViewFilter("");
                  setSearch("");
                  updateStateFilter("");
                }}
              >
                Clear
              </button>
            )}
          </div>
          <KeyStrip items={inViewStates} />
          <CoverageMatrixGroups
            groupedViews={groupedViews}
            harnesses={harnesses}
            cellLookup={cellLookup}
            routeDescriptions={routeDescriptions}
            expandFiltered={expandFiltered}
            hasLocalFilter={hasLocalFilter}
            stateFilter={stateFilter}
            viewFilter={viewFilter}
          />
        </Panel>
      </Section>

      <Section
        title="Coverage summary and next steps"
        zone="summary"
        dataQ="Q28"
        hideContributors
      >
        <Panel
          title="Healthy share of applicable cells by harness"
          subtitle="Share of applicable cells healthy per harness (ignores matrix-only filters)"
          signals={["pipeline.coverage"]}
          source={["coverage", "route_counts"]}
          span={6}
          zone="summary"
          dataQ="Q28"
          hideContributors
          infoExtra={
            <p>
              Applicable cells include Healthy, No events, Explained stray, and
              Unexplained states ({fmtCount(eligibility.applicable)} of{" "}
              {fmtCount(totalCells)} cells). Excludes {exclusionBreakdown}.
            </p>
          }
        >
          <KeyStrip
            items={[
              {
                swatch: "var(--color-status-healthy)",
                label: "Healthy share of applicable cells",
              },
              {
                swatch: "var(--color-raised)",
                label: "Unfilled track: 0..100% scale",
              },
            ]}
          />
          <TrackedBarList
            labelHeader="Harness"
            barHeaders={["Healthy share"]}
            columnHeaders={["Applicable"]}
            rows={healthyBarRows}
            empty="No applicable coverage cells in the selected range."
          />
        </Panel>

        <InvestigateUnexplainedPanel
          unexplainedTotal={unexplainedTotal}
          affectedHarnesses={affectedHarnesses}
          focusUnexplained={focusUnexplained}
        />
      </Section>
    </>
  );
}

export default PipelineCoverage;
