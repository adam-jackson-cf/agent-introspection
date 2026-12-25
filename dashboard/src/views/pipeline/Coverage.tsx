import {
  Fragment,
  useEffect,
  useMemo,
  useState,
  type KeyboardEvent,
} from "react";
import { DataTable } from "../../charts";
import type { Harness, Registry, Row } from "../../contracts";
import {
  HighlightsStrip,
  HoverTip,
  Panel,
  Section,
  ThemeIconBadge,
  useView,
  ViewLink,
} from "../../components";
import {
  compareNullableNumber,
  fmtCount,
  fmtPct,
  num,
  plural,
} from "../../format";
import { VIEW_TITLES } from "../../routes-types";
import {
  buildCellLookup,
  buildRouteDescriptions,
  buildSupportAlignmentLookup,
  CANONICAL_SPEC,
  canonicalState,
  collectInViewStates,
  computeHarnessStats,
  conciseCellReason,
  countDistinctHiddenSignals,
  countMatchingCells,
  COVERAGE_PAGE_SIZE,
  COVERAGE_TABS,
  coverageHref,
  filterAndOrderSignals,
  formatExclusionSummary,
  humanizeRouteText,
  isMeasuredRow,
  readCoverageStateFilter,
  scopedCoverageHarnesses,
  STATE_MARK,
  summarizeCoverageOverview,
  summarizeHarnessParity,
  viewRank,
  type CanonicalState,
  type CoverageOverviewStats,
  type CoverageTab,
  type HarnessCoverageStats,
} from "./coverage-model";
import {
  displayHarnessName,
  fmtCompactUtcRange,
  harnessOrderRank,
} from "./model";
import { HighlightTag, type HighlightDotTone } from "./highlights";
import "./styles.css";

export { coverageHref, readCoverageStateFilter, STATE_MARK };

const MATRIX_GUIDE = (
  <ul className="popover-bullets">
    <li>
      <strong>Urgency-first rows:</strong> signals with unexplained foreign rows
      or zero events float to the top so issues appear immediately above the
      fold without hunting through collapsed groups.
    </li>
    <li>
      <strong>Expand any row or cell</strong> to open a recessed per-harness
      route table showing own rows, foreign rows, unexplained counts, and plain
      reasons.
    </li>
    <li>
      <strong>Filter &amp; paginate:</strong> narrow by dashboard view, cell
      state (synced to the URL), or signal search; click any column header to
      sort.
    </li>
  </ul>
);

const SUMMARY_GUIDE = (
  <ul className="popover-bullets">
    <li>
      <strong>Healthy / applicable (0–100%):</strong> share of applicable
      emitted signal routes that are healthy for that harness (excluding not
      applicable, not emitted, and disabled signals).
    </li>
    <li>
      <strong>Measured / total signals (0–100%):</strong> share of all
      per-harness registry signals (including hidden, not emitted, and not
      applicable signals) actually measured on that harness. Compare both bars
      to spot 100% health on a smaller signal subset.
    </li>
    <li>
      <strong>Reference tick (|):</strong> marks the overall applicable healthy
      share across all harnesses in scope.
    </li>
    <li>
      <strong>Expand any harness (&gt;)</strong> to inspect its per-view health
      and signal coverage counts, or click <strong>Matrix →</strong> to filter
      the matrix to that harness.
    </li>
  </ul>
);

export function StateChip({ state }: { state: string }) {
  const spec = STATE_MARK[state] ?? { mark: "?", tone: "neutral" };
  return (
    <span className={`state-chip ${spec.tone}`}>
      <b aria-hidden="true">{spec.mark}</b>
      {state}
    </span>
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
      signals={["pipeline.coverage"]}
      source={["coverage", "route_counts"]}
      span={span}
      zone="summary"
      dataQ="Q28"
      hideContributors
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

function CoverageMarkDisc({ state }: { state: CanonicalState }) {
  const spec = CANONICAL_SPEC[state];
  return (
    <span
      className={`pl-mark-disc pl-mark-${spec.discKind}`}
      aria-hidden="true"
    >
      {spec.mark}
    </span>
  );
}

function ExpandIcon({ open }: { open: boolean }) {
  return (
    <svg
      className={open ? "spark-expand-icon is-open" : "spark-expand-icon"}
      width="12"
      height="12"
      viewBox="0 0 12 12"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M4.2 2.5L7.8 6L4.2 9.5" />
    </svg>
  );
}

function SearchIcon() {
  return (
    <svg
      width="13"
      height="13"
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <circle cx="7" cy="7" r="4.8" />
      <path d="M10.8 10.8L14 14" />
    </svg>
  );
}

function HighlightedTitle({ text, query }: { text: string; query: string }) {
  const needle = query.trim().toLowerCase();
  if (!needle) return <>{text}</>;
  const idx = text.toLowerCase().indexOf(needle);
  if (idx === -1) return <>{text}</>;
  return (
    <>
      {text.slice(0, idx)}
      <mark className="pl-match">{text.slice(idx, idx + needle.length)}</mark>
      {text.slice(idx + needle.length)}
    </>
  );
}

function integrityCardSpec(
  unavailable: boolean,
  hasUnexplained: boolean,
): { dot: HighlightDotTone; label: string; dataState: string } {
  if (unavailable) {
    return {
      dot: "warn",
      label: "Unavailable",
      dataState: "insufficient",
    };
  }
  if (hasUnexplained) {
    return {
      dot: "bad",
      label: "Investigate",
      dataState: "worsening",
    };
  }
  return {
    dot: "ok",
    label: "Healthy",
    dataState: "improving",
  };
}

function IntegrityCard({
  stats,
  harnessCount,
  unavailable,
  rangeLabel,
  onFilterState,
}: {
  stats: CoverageOverviewStats;
  harnessCount: number;
  unavailable: boolean;
  rangeLabel: string;
  onFilterState: (state: string) => void;
}) {
  const { filters, viewHref } = useView();
  const hasUnexplained = stats.unexplained > 0;
  const spec = integrityCardSpec(unavailable, hasUnexplained);
  return (
    <article className="highlight-card" data-state={spec.dataState}>
      <div className="highlight-head">
        <span className="highlight-kicker">Route integrity</span>
        <HighlightTag dot={spec.dot} label={spec.label} />
      </div>
      <div className="highlight-title">
        <HoverTip
          align="left"
          tip="Cells with foreign rows not matched by a registered stray rule, active routes with zero rows, or disabled routes emitting rows."
        >
          <span className="theme-label-inline" tabIndex={0}>
            <ThemeIconBadge theme="verification" />
            <span>Unexplained cells</span>
          </span>
        </HoverTip>
      </div>
      <div className="highlight-hero">
        {unavailable ? "—" : fmtCount(stats.unexplained)}
        <span className="highlight-hero-unit">
          of {fmtCount(stats.totalCells)} cells
        </span>
      </div>
      <dl className="highlight-meta-dl">
        <div className="highlight-dl-row">
          <dt className="highlight-meta-dt">Affected views</dt>
          <dd
            className={
              stats.affectedViews > 0
                ? "highlight-meta-dd pl-dd-bad"
                : "highlight-meta-dd"
            }
          >
            {fmtCount(stats.affectedViews)} of {fmtCount(stats.totalViews)}{" "}
            views
          </dd>
        </div>
        <div className="highlight-dl-row">
          <dt className="highlight-meta-dt">Affected harnesses</dt>
          <dd
            className={
              stats.affectedHarnesses > 0
                ? "highlight-meta-dd pl-dd-bad"
                : "highlight-meta-dd"
            }
          >
            {fmtCount(stats.affectedHarnesses)} of {fmtCount(harnessCount)}{" "}
            harnesses
          </dd>
        </div>
      </dl>
      <dl className="highlight-dl">
        <div className="highlight-dl-row">
          <dt className="highlight-meta-dt">Window</dt>
          <dd className="highlight-meta-dd">{rangeLabel}</dd>
        </div>
        {unavailable ? (
          <div className="highlight-dl-row">
            <dt className="highlight-meta-dt">Status</dt>
            <dd className="highlight-meta-dd pl-dd-warn">
              Route counts failed
            </dd>
          </div>
        ) : hasUnexplained ? (
          <div className="highlight-dl-row">
            <dt className="highlight-meta-dt">Action</dt>
            <dd className="highlight-meta-dd">
              <a
                className="view-link pl-link"
                href={coverageHref(viewHref, filters, "unexplained")}
                onClick={(event) => {
                  event.preventDefault();
                  onFilterState("unexplained");
                }}
              >
                Filter unexplained →
              </a>
            </dd>
          </div>
        ) : (
          <div className="highlight-dl-row">
            <dt className="highlight-meta-dt">Applicable cells</dt>
            <dd className="highlight-meta-dd">
              {fmtCount(stats.applicable)} of {fmtCount(stats.totalCells)} cells
            </dd>
          </div>
        )}
      </dl>
    </article>
  );
}

function ApplicableCoverageCard({
  stats,
  onFilterState,
}: {
  stats: CoverageOverviewStats;
  onFilterState: (state: string) => void;
}) {
  const { filters, viewHref } = useView();
  const hasIssues = stats.unexplained > 0;
  return (
    <article className="highlight-card">
      <div className="highlight-head">
        <span className="highlight-kicker">Healthy coverage</span>
        <HighlightTag
          dot={hasIssues ? "warn" : "ok"}
          label={hasIssues ? "Watch" : "Clean"}
        />
      </div>
      <div className="highlight-title">
        <span className="theme-label-inline">
          <ThemeIconBadge theme="tools" />
          <HoverTip
            align="left"
            tip="Healthy capture cells as a share of all applicable signal-by-harness combinations. Higher is better ↑."
          >
            <span tabIndex={0}>Healthy capture</span>
          </HoverTip>
        </span>
      </div>
      <div className="highlight-hero">
        {fmtPct(stats.healthyShare)}
        <span className="highlight-hero-unit">applicable (higher better)</span>
      </div>
      <dl className="highlight-meta-dl">
        <div className="highlight-dl-row">
          <dt className="highlight-meta-dt">Healthy</dt>
          <dd className="highlight-meta-dd">
            {fmtCount(stats.healthy)} of {fmtCount(stats.applicable)} cells
          </dd>
        </div>
        <div className="highlight-dl-row">
          <dt className="highlight-meta-dt">
            <HoverTip
              align="left"
              underline
              tip="Expected signal routes with zero events in the selected window (normal for rare events)."
            >
              <span tabIndex={0}>No events</span>
            </HoverTip>
          </dt>
          <dd className="highlight-meta-dd">
            {stats.noEvents > 0 ? (
              <a
                className="view-link pl-link"
                href={coverageHref(viewHref, filters, "no events")}
                onClick={(event) => {
                  event.preventDefault();
                  onFilterState("no events");
                }}
              >
                {plural(stats.noEvents, "cell")} →
              </a>
            ) : (
              "0 cells"
            )}
          </dd>
        </div>
      </dl>
      <dl className="highlight-dl">
        <div className="highlight-dl-row">
          <dt className="highlight-meta-dt">
            <HoverTip
              align="left"
              underline
              tip="Foreign-route rows matched by a registered stray rule (documented cross-harness leakage)."
            >
              <span tabIndex={0}>Explained stray</span>
            </HoverTip>
          </dt>
          <dd className="highlight-meta-dd">
            {plural(stats.explained, "cell")}
          </dd>
        </div>
        <div className="highlight-dl-row">
          <dt className="highlight-meta-dt">
            <HoverTip
              align="left"
              underline
              tip="Active harnesses emitting zero rows on an expected capture route."
            >
              <span tabIndex={0}>Possible breaks</span>
            </HoverTip>
          </dt>
          <dd
            className={
              stats.possibleBreaks > 0
                ? "highlight-meta-dd pl-dd-bad"
                : "highlight-meta-dd"
            }
          >
            {plural(stats.possibleBreaks, "cell")}
          </dd>
        </div>
      </dl>
    </article>
  );
}

function HarnessFocusLink({
  item,
  tiedCount,
  tiedNames,
  stateFilter,
  onFocus,
}: {
  item: HarnessCoverageStats | undefined;
  tiedCount: number;
  tiedNames: string;
  stateFilter: string;
  onFocus: (harness: Harness) => void;
}) {
  const { filters, viewHref } = useView();
  if (!item) return <span className="highlight-dl-rate">—</span>;
  const href = coverageHref(
    viewHref,
    { ...filters, harness: item.harness },
    stateFilter,
  );
  return (
    <>
      <a
        className="view-link pl-link"
        href={href}
        aria-label={`Filter coverage matrix to ${item.label}`}
        title={
          tiedCount > 1
            ? `Tied at ${fmtPct(item.share)} (${fmtCount(item.measured)}/${fmtCount(item.totalSignals)} signals measured): ${tiedNames}. Click to filter matrix to ${item.label}.`
            : `Filter matrix to ${item.label} (${fmtCount(item.measured)}/${fmtCount(item.totalSignals)} signals measured)`
        }
        onClick={(event) => {
          event.preventDefault();
          onFocus(item.harness);
        }}
      >
        {item.label}
      </a>
      {tiedCount > 1 && (
        <span className="pl-tied-note">({tiedCount} tied)</span>
      )}
    </>
  );
}

function HarnessParityCard({
  harnessStats,
  stateFilter,
  onFocusHarness,
}: {
  harnessStats: HarnessCoverageStats[];
  stateFilter: string;
  onFocusHarness: (harness: Harness) => void;
}) {
  const info = summarizeHarnessParity(harnessStats);
  const harnessTag =
    info.ratedCount > 1
      ? plural(info.ratedCount, "harness", "harnesses")
      : "Single harness";
  return (
    <article className="highlight-card">
      <div className="highlight-head">
        <span className="highlight-kicker">Harness parity</span>
        <HighlightTag dot="models" label={harnessTag} />
      </div>
      <div className="highlight-title">
        <span className="theme-label-inline">
          <ThemeIconBadge theme="models" />
          <HoverTip
            align="right"
            tip="Difference in healthy capture rate between highest and lowest enabled harnesses. Lower is more consistent ↓."
          >
            <span tabIndex={0}>Harness spread</span>
          </HoverTip>
        </span>
      </div>
      <div className="highlight-hero">
        {info.heroVal}
        <span className="highlight-hero-unit">
          {info.spread !== null ? "spread (lower better)" : "selected harness"}
        </span>
      </div>
      <dl className="highlight-meta-dl">
        <div className="highlight-dl-row">
          <dt className="highlight-meta-dt">At 100% healthy</dt>
          <dd className="highlight-meta-dd">
            {fmtCount(info.full100)} of {fmtCount(info.ratedCount)} harnesses
          </dd>
        </div>
        <div className="highlight-dl-row">
          <dt className="highlight-meta-dt">Median share</dt>
          <dd className="highlight-meta-dd">{fmtPct(info.median)}</dd>
        </div>
      </dl>
      <dl className="highlight-dl">
        <div className="highlight-dl-row">
          <dt className="pocket-tag pocket-tag-best">Best</dt>
          <dd>
            <HarnessFocusLink
              item={info.best}
              tiedCount={info.bestTied.length}
              tiedNames={info.bestTied.map((h) => h.label).join(", ")}
              stateFilter={stateFilter}
              onFocus={onFocusHarness}
            />
            {info.best && (
              <span className="highlight-dl-rate">
                {fmtPct(info.best.share)}
              </span>
            )}
          </dd>
        </div>
        <div className="highlight-dl-row">
          <dt className="pocket-tag pocket-tag-worst">Worst</dt>
          <dd>
            <HarnessFocusLink
              item={info.worst}
              tiedCount={info.worstTied.length}
              tiedNames={info.worstTied.map((h) => h.label).join(", ")}
              stateFilter={stateFilter}
              onFocus={onFocusHarness}
            />
            {info.worst && (
              <span className="highlight-dl-rate">
                {fmtPct(info.worst.share)}
              </span>
            )}
          </dd>
        </div>
      </dl>
    </article>
  );
}

function CoverageHighlights({
  stats,
  harnessStats,
  signalCount,
  harnessCount,
  unavailable,
  rangeLabel,
  stateFilter,
  onFilterState,
  onFocusHarness,
}: {
  stats: CoverageOverviewStats;
  harnessStats: HarnessCoverageStats[];
  signalCount: number;
  harnessCount: number;
  unavailable: boolean;
  rangeLabel: string;
  stateFilter: string;
  onFilterState: (state: string) => void;
  onFocusHarness: (harness: Harness) => void;
}) {
  const { filters, registry, viewHref, navigate } = useView();
  const distinctHidden = countDistinctHiddenSignals(registry.hidden);
  const totalRegistrySignals = registry.signals.length;
  const systemSignals = registry.signals.filter(
    (s) => s.scope === "system",
  ).length;
  const glossaryHref = viewHref("glossary", filters);
  return (
    <HighlightsStrip
      className="highlights-strip highlights-strip-4 pl-highlights"
      dataZone="head"
      dataQ="Q28"
      ariaLabel="Coverage grid summary"
    >
      <IntegrityCard
        stats={stats}
        harnessCount={harnessCount}
        unavailable={unavailable}
        rangeLabel={rangeLabel}
        onFilterState={onFilterState}
      />
      <ApplicableCoverageCard stats={stats} onFilterState={onFilterState} />
      <article className="highlight-card">
        <div className="highlight-head">
          <span className="highlight-kicker">Registry matrix</span>
          <HighlightTag
            dot="context"
            label={plural(stats.totalViews, "view")}
          />
        </div>
        <div className="highlight-title">
          <span className="theme-label-inline">
            <ThemeIconBadge theme="context" />
            <HoverTip
              align="right"
              tip="Signals currently visible in this coverage matrix before local state filtering."
            >
              <span tabIndex={0}>Visible signals</span>
            </HoverTip>
          </span>
        </div>
        <div className="highlight-hero">
          {fmtCount(signalCount)}
          <span className="highlight-hero-unit">
            visible (of {fmtCount(totalRegistrySignals)} in Glossary)
          </span>
        </div>
        <dl className="highlight-meta-dl">
          <div className="highlight-dl-row">
            <dt className="highlight-meta-dt">System-wide</dt>
            <dd className="highlight-meta-dd">
              +{plural(systemSignals, "signal")}
            </dd>
          </div>
          <div className="highlight-dl-row">
            <dt className="highlight-meta-dt">
              <HoverTip
                align="left"
                underline
                tip={`${fmtCount(distinctHidden)} distinct signals (${fmtCount(registry.hidden.length)} harness-specific omissions) are hidden on this host because no enabled harness emits them. Excluded cells: ${stats.notInUse > 0 || stats.notEmitted > 0 ? formatExclusionSummary(stats) : plural(stats.notApplicable, "cell")}.`}
              >
                <span tabIndex={0}>Hidden on host</span>
              </HoverTip>
            </dt>
            <dd className="highlight-meta-dd">
              +{plural(distinctHidden, "signal")}
            </dd>
          </div>
        </dl>
        <dl className="highlight-dl">
          <div className="highlight-dl-row">
            <dt className="highlight-meta-dt">
              <HoverTip
                align="left"
                underline
                tip="Registry signals excluded globally because no currently supported harness produces them."
              >
                <span tabIndex={0}>Global exclusions</span>
              </HoverTip>
            </dt>
            <dd className="highlight-meta-dd">
              {plural(registry.exclusions.length, "signal")}
            </dd>
          </div>
          <div className="highlight-dl-row">
            <dt className="highlight-meta-dt">Full registry</dt>
            <dd className="highlight-meta-dd">
              <a
                className="view-link pl-link"
                href={glossaryHref}
                onClick={(event) => {
                  event.preventDefault();
                  navigate(glossaryHref, filters);
                }}
              >
                View all {fmtCount(totalRegistrySignals)} in Glossary →
              </a>
            </dd>
          </div>
        </dl>
      </article>
      <HarnessParityCard
        harnessStats={harnessStats}
        stateFilter={stateFilter}
        onFocusHarness={onFocusHarness}
      />
    </HighlightsStrip>
  );
}

function CoverageToolbar({
  activeTab,
  viewFilter,
  stateFilter,
  search,
  availableViews,
  titleFor,
  hasLocalFilter,
  onSelectTab,
  onViewChange,
  onStateChange,
  onSearchChange,
  onClear,
}: {
  activeTab: CoverageTab;
  viewFilter: string;
  stateFilter: string;
  search: string;
  availableViews: string[];
  titleFor: (view: string) => string;
  hasLocalFilter: boolean;
  onSelectTab: (tab: CoverageTab) => void;
  onViewChange: (view: string) => void;
  onStateChange: (state: string) => void;
  onSearchChange: (q: string) => void;
  onClear: () => void;
}) {
  const moveTab = (next: CoverageTab) => {
    onSelectTab(next);
    if (typeof document !== "undefined") {
      document.getElementById(`coverage-tab-${next}`)?.focus();
    }
  };
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const idx = COVERAGE_TABS.findIndex((t) => t.id === activeTab);
    if (event.key === "ArrowRight" || event.key === "ArrowLeft") {
      event.preventDefault();
      moveTab(COVERAGE_TABS[(idx + 1) % COVERAGE_TABS.length]!.id);
    } else if (event.key === "Home") {
      event.preventDefault();
      moveTab(COVERAGE_TABS[0]!.id);
    } else if (event.key === "End") {
      event.preventDefault();
      moveTab(COVERAGE_TABS[COVERAGE_TABS.length - 1]!.id);
    }
  };

  return (
    <div
      className="pl-toolbar"
      data-zone="filters"
      data-q="Q28"
      role="region"
      aria-label="Coverage grid navigation and filters"
    >
      <div
        className="section-tabs"
        role="tablist"
        aria-label="Coverage views"
        onKeyDown={onKeyDown}
      >
        {COVERAGE_TABS.map((tab) => {
          const selected = activeTab === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              role="tab"
              id={`coverage-tab-${tab.id}`}
              aria-selected={selected}
              aria-controls={`coverage-tabpanel-${tab.id}`}
              tabIndex={selected ? 0 : -1}
              className={selected ? "section-tab active" : "section-tab"}
              onClick={() => onSelectTab(tab.id)}
            >
              {tab.label}
            </button>
          );
        })}
      </div>

      {activeTab === "matrix" && (
        <div className="pl-toolbar-right">
          <select
            className="pl-select"
            aria-label="Filter by view"
            value={viewFilter}
            onChange={(event) => onViewChange(event.target.value)}
          >
            <option value="">All views</option>
            {availableViews.map((view) => (
              <option key={view} value={view}>
                {titleFor(view)}
              </option>
            ))}
          </select>

          <select
            className="pl-select"
            aria-label="Filter by state"
            value={stateFilter}
            onChange={(event) => onStateChange(event.target.value)}
          >
            <option value="">All states</option>
            <option value="healthy">Healthy</option>
            <option value="no events">No events</option>
            <option value="not emitted">Not emitted</option>
            <option value="not applicable">Not applicable</option>
            <option value="unexplained">Unexplained</option>
            <option value="explained">Explained stray</option>
          </select>

          <span className="pl-search-wrap">
            <span className="pl-search-icon">
              <SearchIcon />
            </span>
            <input
              type="search"
              className={
                search.trim() ? "pl-search-input is-active" : "pl-search-input"
              }
              aria-label="Search signal name"
              placeholder="Search signal..."
              value={search}
              onChange={(event) => onSearchChange(event.target.value)}
            />
          </span>

          <button
            type="button"
            className={
              hasLocalFilter ? "pl-clear-btn is-active" : "pl-clear-btn"
            }
            disabled={!hasLocalFilter}
            onClick={onClear}
          >
            Clear
          </button>
        </div>
      )}
    </div>
  );
}

type MatrixSortState = { key: string; desc: boolean } | null;

function DrawerHarnessRow({
  harness,
  entry,
  routeDescriptions,
  highlighted,
}: {
  harness: Harness;
  entry: Row | undefined;
  routeDescriptions: Map<string, string>;
  highlighted: boolean;
}) {
  const rawState = String(entry?.["state"] ?? "not applicable");
  const canon = canonicalState(rawState);
  const routeKey = String(entry?.["route"] ?? "");
  const rawDesc = routeDescriptions.get(`${harness}:${routeKey}`) || routeKey;
  const routeLabel = humanizeRouteText(rawDesc, routeKey);
  const fmtEntry = (k: string) => (entry ? fmtCount(num(entry[k])) : "—");
  return (
    <tr className={highlighted ? "is-highlighted" : undefined}>
      <th scope="row">{displayHarnessName(harness)}</th>
      <td>
        <span className="pl-key-item">
          <CoverageMarkDisc state={canon} />
          {CANONICAL_SPEC[canon].shortLabel}
        </span>
      </td>
      <td>
        <div className="pl-drawer-route" title={rawDesc || undefined}>
          {routeLabel}
        </div>
      </td>
      <td className="pl-td-num">{fmtEntry("own")}</td>
      <td className="pl-td-num">{fmtEntry("foreign")}</td>
      <td className="pl-td-num">{fmtEntry("unexplained")}</td>
      <td>
        <span className="pl-drawer-reason">{conciseCellReason(rawState)}</span>
      </td>
    </tr>
  );
}

function SignalDrawerTable({
  signal,
  harnesses,
  cellLookup,
  routeDescriptions,
  highlightedHarness,
}: {
  signal: string;
  harnesses: readonly Harness[];
  cellLookup: Map<string, Row>;
  routeDescriptions: Map<string, string>;
  highlightedHarness: Harness | null;
}) {
  return (
    <div className="pl-drawer">
      <table
        className="pl-drawer-subtable"
        aria-label={`Per-harness route counts for ${signal}`}
      >
        <thead>
          <tr>
            <th scope="col">Harness</th>
            <th scope="col">State</th>
            <th scope="col">Capture route</th>
            <th scope="col" className="pl-th-num">
              Own rows
            </th>
            <th scope="col" className="pl-th-num">
              <HoverTip
                align="right"
                underline
                tip="Rows arriving on another harness's registered route."
              >
                <span tabIndex={0}>Foreign</span>
              </HoverTip>
            </th>
            <th scope="col" className="pl-th-num">
              <HoverTip
                align="right"
                underline
                tip="Foreign rows not explained by a registered stray rule (action required)."
              >
                <span tabIndex={0}>Unexplained</span>
              </HoverTip>
            </th>
            <th scope="col">Reason</th>
          </tr>
        </thead>
        <tbody>
          {harnesses.map((harness) => (
            <DrawerHarnessRow
              key={harness}
              harness={harness}
              entry={cellLookup.get(`${signal}:${harness}`)}
              routeDescriptions={routeDescriptions}
              highlighted={highlightedHarness === harness}
            />
          ))}
        </tbody>
      </table>
    </div>
  );
}

function cellStateRank(
  signal: unknown,
  harnessKey: string,
  cellLookup: Map<string, Row>,
): number {
  const entry = cellLookup.get(`${String(signal)}:${harnessKey}`);
  return entry
    ? CANONICAL_SPEC[canonicalState(String(entry["state"] ?? ""))].rank
    : 9;
}

function compareMatrixSignals(
  a: Row,
  b: Row,
  sort: NonNullable<MatrixSortState>,
  cellLookup: Map<string, Row>,
): number {
  const dir = sort.desc ? -1 : 1;
  if (sort.key === "signal") {
    return (
      String(a["title"] ?? "").localeCompare(String(b["title"] ?? "")) * dir
    );
  }
  if (sort.key === "view") {
    const cmp =
      viewRank(String(a["view"])) - viewRank(String(b["view"])) ||
      String(a["title"] ?? "").localeCompare(String(b["title"] ?? ""));
    return cmp * dir;
  }
  return (
    (cellStateRank(a["signal"], sort.key, cellLookup) -
      cellStateRank(b["signal"], sort.key, cellLookup)) *
    dir
  );
}

function CoverageMatrixPanel({
  filteredSignals,
  harnesses,
  cellLookup,
  routeDescriptions,
  inViewStates,
  titleFor,
  stateFilter,
  search,
  onClearFilters,
}: {
  filteredSignals: Row[];
  harnesses: readonly Harness[];
  cellLookup: Map<string, Row>;
  routeDescriptions: Map<string, string>;
  inViewStates: CanonicalState[];
  titleFor: (view: string) => string;
  stateFilter: string;
  search: string;
  onClearFilters: () => void;
}) {
  const [sort, setSort] = useState<MatrixSortState>(null);
  const [page, setPage] = useState(0);
  const [expanded, setExpanded] = useState<{
    signal: string;
    harness: Harness | null;
  } | null>(null);

  useEffect(() => {
    setPage(0);
    setExpanded(null);
  }, [filteredSignals.length, search]);

  const toggleSort = (key: string) =>
    setSort((cur) => {
      if (cur?.key !== key) return { key, desc: false };
      return cur.desc ? null : { key, desc: true };
    });

  const sortedSignals = useMemo(
    () =>
      sort
        ? filteredSignals.toSorted((a, b) =>
            compareMatrixSignals(a, b, sort, cellLookup),
          )
        : filteredSignals,
    [filteredSignals, sort, cellLookup],
  );

  const matchingCells = useMemo(
    () =>
      stateFilter
        ? countMatchingCells(sortedSignals, harnesses, cellLookup, stateFilter)
        : 0,
    [sortedSignals, harnesses, cellLookup, stateFilter],
  );

  const totalPages = Math.max(
    1,
    Math.ceil(sortedSignals.length / COVERAGE_PAGE_SIZE),
  );
  const safePage = Math.min(page, totalPages - 1);
  const startIdx = safePage * COVERAGE_PAGE_SIZE;
  const pageSignals = sortedSignals.slice(
    startIdx,
    startIdx + COVERAGE_PAGE_SIZE,
  );
  const colSpan = harnesses.length + 2;

  const ariaSort = (key: string): "ascending" | "descending" | "none" =>
    sort?.key === key ? (sort.desc ? "descending" : "ascending") : "none";
  const glyph = (key: string) =>
    sort?.key === key ? (sort.desc ? "▼" : "▲") : "⇅";

  const toggleSignal = (signal: string, harness: Harness | null) =>
    setExpanded((cur) =>
      cur && cur.signal === signal && cur.harness === harness
        ? null
        : { signal, harness },
    );

  const MATRIX_HARNESS_COL_WIDTH: Partial<Record<Harness, string>> = {
    "oh-my-pi": "9.5%",
    "codex-app-server": "13.5%",
    codex_cli_rs: "9.5%",
    codex_exec: "9.5%",
    "claude-code": "10%",
    "antigravity-cli": "12%",
  };

  function matrixHarnessWidth(harness: Harness, count: number): string {
    if (count <= 1) return "24%";
    if (count === 6 && MATRIX_HARNESS_COL_WIDTH[harness]) {
      return MATRIX_HARNESS_COL_WIDTH[harness]!;
    }
    return `${(64 / count).toFixed(2)}%`;
  }

  return (
    <Panel
      id="coverage-matrix"
      title="Signal by harness coverage matrix"
      signals={["pipeline.coverage"]}
      source={["coverage", "route_counts"]}
      span={12}
      zone="map"
      dataQ="Q28"
      hideContributors
      chartGuide={MATRIX_GUIDE}
      infoExtra={
        <ul className="popover-bullets">
          <li>
            <strong>Own rows:</strong> telemetry arriving on the capture route
            registered for that harness and signal.
          </li>
          <li>
            <strong>Foreign rows:</strong> rows arriving on another
            harness&apos;s route; marked <strong>Unexplained</strong> unless a
            registered stray rule explains them.
          </li>
        </ul>
      }
    >
      <div className="pl-key-bar">
        <div className="pl-key-items">
          {inViewStates.map((state) => (
            <span className="pl-key-item" key={state}>
              <CoverageMarkDisc state={state} />
              {CANONICAL_SPEC[state].keyLabel}
            </span>
          ))}
        </div>
        <span className="pl-key-meta">
          {sort
            ? `Sorted by ${sort.key === "signal" || sort.key === "view" ? sort.key : displayHarnessName(sort.key)}`
            : "Order: non-healthy first"}
        </span>
      </div>

      {sortedSignals.length === 0 ? (
        <div className="pl-action-strip">
          <p className="empty">
            No coverage cells match the current view, state, or signal filter.
          </p>
          <button
            type="button"
            className="pl-clear-btn is-active"
            onClick={onClearFilters}
          >
            Reset matrix filters
          </button>
        </div>
      ) : (
        <>
          <div className="pl-table-wrap">
            <table
              className="pl-table pl-table-fixed"
              role="grid"
              aria-label="Signal by harness coverage matrix"
            >
              <colgroup>
                <col style={{ width: harnesses.length > 1 ? "26%" : "52%" }} />
                <col style={{ width: harnesses.length > 1 ? "10%" : "24%" }} />
                {harnesses.map((harness) => (
                  <col
                    key={harness}
                    style={{
                      width: matrixHarnessWidth(harness, harnesses.length),
                    }}
                  />
                ))}
              </colgroup>
              <thead>
                <tr>
                  <th scope="col" aria-sort={ariaSort("signal")}>
                    <button
                      type="button"
                      className="pl-sort-btn"
                      onClick={() => toggleSort("signal")}
                    >
                      Signal{" "}
                      <span className="pl-sort-mark" aria-hidden="true">
                        {glyph("signal")}
                      </span>
                    </button>
                  </th>
                  <th scope="col" aria-sort={ariaSort("view")}>
                    <button
                      type="button"
                      className="pl-sort-btn"
                      onClick={() => toggleSort("view")}
                    >
                      View{" "}
                      <span className="pl-sort-mark" aria-hidden="true">
                        {glyph("view")}
                      </span>
                    </button>
                  </th>
                  {harnesses.map((harness) => (
                    <th
                      scope="col"
                      className="pl-th-center"
                      key={harness}
                      aria-sort={ariaSort(harness)}
                    >
                      <button
                        type="button"
                        className="pl-sort-btn"
                        onClick={() => toggleSort(harness)}
                      >
                        {displayHarnessName(harness)}{" "}
                        <span className="pl-sort-mark" aria-hidden="true">
                          {glyph(harness)}
                        </span>
                      </button>
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {pageSignals.map((sig) => {
                  const sigId = String(sig["signal"]);
                  const sigTitle = String(sig["title"] ?? sigId);
                  const sigView = String(sig["view"] ?? "");
                  const isOpen = expanded?.signal === sigId;
                  return (
                    <Fragment key={sigId}>
                      <tr className={isOpen ? "pl-row is-expanded" : "pl-row"}>
                        <td>
                          <span className="pl-row-label">
                            <button
                              type="button"
                              className="pl-expand-btn"
                              aria-expanded={isOpen}
                              aria-label={`${isOpen ? "Collapse" : "Expand"} ${sigTitle} routes`}
                              onClick={() => toggleSignal(sigId, null)}
                            >
                              <ExpandIcon open={isOpen} />
                            </button>
                            <span
                              className="pl-row-label-text"
                              title={sigTitle}
                            >
                              <HighlightedTitle
                                text={sigTitle}
                                query={search}
                              />
                            </span>
                          </span>
                        </td>
                        <td>
                          <span className="pl-view-tag">
                            {titleFor(sigView)}
                          </span>
                        </td>
                        {harnesses.map((harness) => {
                          const entry = cellLookup.get(`${sigId}:${harness}`);
                          if (!entry) {
                            return (
                              <td className="pl-td-center" key={harness} />
                            );
                          }
                          const canon = canonicalState(
                            String(entry["state"] ?? ""),
                          );
                          const isCellSel =
                            isOpen && expanded?.harness === harness;
                          return (
                            <td className="pl-td-center" key={harness}>
                              <button
                                type="button"
                                className={
                                  isCellSel
                                    ? "pl-cell-btn is-selected"
                                    : "pl-cell-btn"
                                }
                                aria-expanded={isCellSel}
                                aria-label={`${sigTitle}, ${displayHarnessName(harness)}: ${CANONICAL_SPEC[canon].shortLabel}`}
                                onClick={() => toggleSignal(sigId, harness)}
                              >
                                <CoverageMarkDisc state={canon} />
                              </button>
                            </td>
                          );
                        })}
                      </tr>
                      {isOpen && (
                        <tr className="pl-drawer-row">
                          <td className="pl-drawer-cell" colSpan={colSpan}>
                            <SignalDrawerTable
                              signal={sigId}
                              harnesses={harnesses}
                              cellLookup={cellLookup}
                              routeDescriptions={routeDescriptions}
                              highlightedHarness={expanded?.harness ?? null}
                            />
                          </td>
                        </tr>
                      )}
                    </Fragment>
                  );
                })}
              </tbody>
            </table>
          </div>

          <div className="pl-table-foot">
            <span>
              Showing {fmtCount(startIdx + 1)}–
              {fmtCount(startIdx + pageSignals.length)} of{" "}
              {plural(sortedSignals.length, "signal")}
              {stateFilter
                ? ` (${plural(matchingCells, "matching cell")})`
                : ""}
            </span>
            {totalPages > 1 && (
              <div className="pl-pager">
                <button
                  type="button"
                  className="pl-pager-btn"
                  disabled={safePage === 0}
                  onClick={() => setPage((p) => Math.max(0, p - 1))}
                >
                  Previous
                </button>
                <span>
                  Page {safePage + 1} of {totalPages}
                </span>
                <button
                  type="button"
                  className="pl-pager-btn"
                  disabled={safePage >= totalPages - 1}
                  onClick={() =>
                    setPage((p) => Math.min(totalPages - 1, p + 1))
                  }
                >
                  Next
                </button>
              </div>
            )}
          </div>
        </>
      )}
    </Panel>
  );
}

type HarnessSortKey =
  "label" | "share" | "measuredShare" | "noEvents" | "unexplained" | "omitted";

type ViewBreakdownCounts = {
  healthy: number;
  applicable: number;
  measuredSignals: Set<string>;
  totalSignals: number;
  noEvents: number;
  unexplained: number;
  notEmitted: number;
  notApplicable: number;
};

function bumpViewCanonical(cur: ViewBreakdownCounts, canon: CanonicalState) {
  if (canon === "healthy") cur.healthy += 1;
  else if (canon === "no events") cur.noEvents += 1;
  else if (canon === "unexplained") cur.unexplained += 1;
}

function resolveViewRowAlignment(
  row: Row,
  sig: string,
  harness: Harness,
  supportAlignment: Map<string, string>,
): string {
  const inline = String(row["alignment"] ?? "");
  return inline || (supportAlignment.get(`${sig}:${harness}`) ?? "");
}

function accumulateViewRow(
  cur: ViewBreakdownCounts,
  row: Row,
  harness: Harness,
  supportAlignment: Map<string, string>,
) {
  const raw = String(row["state"] ?? "");
  const sig = String(row["signal"] ?? "");
  if (raw === "not applicable" || raw === "not in use") cur.notApplicable += 1;
  else if (raw === "not emitted") cur.notEmitted += 1;
  else cur.applicable += 1;
  const alignment = resolveViewRowAlignment(
    row,
    sig,
    harness,
    supportAlignment,
  );
  if (sig && isMeasuredRow(raw, alignment)) cur.measuredSignals.add(sig);
  bumpViewCanonical(cur, canonicalState(raw));
}

function registryViewSignalTotals(
  registry: Pick<Registry, "signals">,
): Map<string, number> {
  const totals = new Map<string, number>();
  for (const sig of registry.signals) {
    if (sig.scope !== "harness") continue;
    totals.set(sig.view, (totals.get(sig.view) ?? 0) + 1);
  }
  return totals;
}

function buildHarnessViewBreakdown(
  allRows: Row[],
  harness: Harness,
  registry: Pick<Registry, "signals" | "support">,
) {
  const supportAlignment = buildSupportAlignmentLookup(registry.support);
  const viewTotals = registryViewSignalTotals(registry);
  const byView = new Map<string, ViewBreakdownCounts>();
  for (const row of allRows) {
    if (row["harness"] !== harness) continue;
    const view = String(row["view"] ?? "");
    const cur = byView.get(view) ?? {
      healthy: 0,
      applicable: 0,
      measuredSignals: new Set<string>(),
      totalSignals: viewTotals.get(view) ?? 0,
      noEvents: 0,
      unexplained: 0,
      notEmitted: 0,
      notApplicable: 0,
    };
    accumulateViewRow(cur, row, harness, supportAlignment);
    byView.set(view, cur);
  }
  for (const counts of byView.values()) {
    counts.totalSignals = Math.max(
      counts.totalSignals,
      counts.measuredSignals.size,
    );
  }
  return [...byView.entries()].toSorted(
    ([a], [b]) => viewRank(a) - viewRank(b),
  );
}

function clampBarWidth(pct: number | null): number {
  return pct === null ? 0 : Math.max(0, Math.min(100, pct));
}

function HarnessViewDrawer({
  item,
  allRows,
  overallTickPct,
  titleFor,
}: {
  item: HarnessCoverageStats;
  allRows: Row[];
  overallTickPct: number | null;
  titleFor: (view: string) => string;
}) {
  const { registry } = useView();
  const breakdown = buildHarnessViewBreakdown(allRows, item.harness, registry);
  const hasNotEmitted = breakdown.some(([, c]) => c.notEmitted > 0);
  return (
    <div className="pl-drawer">
      <table
        className="pl-drawer-subtable"
        aria-label={`${item.label} coverage by view`}
      >
        <thead>
          <tr>
            <th scope="col">View</th>
            <th scope="col">Healthy / applicable</th>
            <th scope="col" className="pl-th-num">
              Measured / total
            </th>
            <th scope="col" className="pl-th-num">
              No events
            </th>
            <th scope="col" className="pl-th-num">
              Unexplained
            </th>
            <th scope="col" className="pl-th-num">
              {hasNotEmitted ? "Not emitted / N/A" : "Not applicable"}
            </th>
          </tr>
        </thead>
        <tbody>
          {breakdown.map(([view, counts]) => {
            const share =
              counts.applicable > 0
                ? (100 * counts.healthy) / counts.applicable
                : null;
            const measured = counts.measuredSignals.size;
            const measuredShare =
              counts.totalSignals > 0
                ? (100 * measured) / counts.totalSignals
                : null;
            const barW = clampBarWidth(share);
            const omitted = counts.notEmitted + counts.notApplicable;
            return (
              <tr key={view}>
                <th scope="row">
                  <span className="pl-view-tag">{titleFor(view)}</span>
                </th>
                <td>
                  <div className="pl-bar-cell pl-bar-cell-compact">
                    <div className="pl-bar-track" aria-hidden="true">
                      {barW > 0 && (
                        <div
                          className="pl-bar-fill"
                          style={{
                            width: `${barW}%`,
                            background:
                              counts.unexplained > 0
                                ? "var(--color-status-possible-break)"
                                : "var(--color-status-healthy)",
                          }}
                        />
                      )}
                      {overallTickPct !== null && (
                        <span
                          className="pl-bar-tick"
                          style={{ left: `${overallTickPct}%` }}
                        />
                      )}
                    </div>
                    <span className="pl-bar-metric">
                      <span className="pl-bar-ratio">
                        {fmtCount(counts.healthy)}/{fmtCount(counts.applicable)}
                      </span>
                      <span className="pl-bar-value">({fmtPct(share)})</span>
                    </span>
                  </div>
                </td>
                <td className="pl-td-num">
                  {fmtCount(measured)}/{fmtCount(counts.totalSignals)} (
                  {fmtPct(measuredShare)})
                </td>
                <td className="pl-td-num">{fmtCount(counts.noEvents)}</td>
                <td className="pl-td-num">{fmtCount(counts.unexplained)}</td>
                <td
                  className="pl-td-num"
                  title={
                    hasNotEmitted
                      ? `${fmtCount(counts.notEmitted)} not emitted, ${fmtCount(counts.notApplicable)} not applicable`
                      : undefined
                  }
                >
                  {fmtCount(omitted)}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

function compareSummaryMetrics(
  a: HarnessCoverageStats,
  b: HarnessCoverageStats,
  key: "share" | "measuredShare",
  dir: "asc" | "desc",
): number {
  const shareDiff = compareNullableNumber(a.share, b.share, dir);
  const covDiff = compareNullableNumber(a.measuredShare, b.measuredShare, dir);
  const countDiff = (a.measured - b.measured) * (dir === "desc" ? -1 : 1);
  if (key === "share") return shareDiff || covDiff || countDiff;
  return covDiff || countDiff || shareDiff;
}

function compareHarnessStats(
  a: HarnessCoverageStats,
  b: HarnessCoverageStats,
  sort: { key: HarnessSortKey; desc: boolean },
): number {
  const dir = sort.desc ? -1 : 1;
  const sortDir = sort.desc ? "desc" : "asc";
  if (sort.key === "label") return a.label.localeCompare(b.label) * dir;
  if (sort.key === "share" || sort.key === "measuredShare") {
    return (
      compareSummaryMetrics(a, b, sort.key, sortDir) ||
      harnessOrderRank(a.harness) - harnessOrderRank(b.harness)
    );
  }
  const diff =
    sort.key === "omitted"
      ? a.notEmitted + a.notApplicable - (b.notEmitted + b.notApplicable)
      : a[sort.key] - b[sort.key];
  return (
    diff * dir || harnessOrderRank(a.harness) - harnessOrderRank(b.harness)
  );
}

function SummaryMetricBar({
  widthPct,
  fillColor,
  tickPct,
  numerator,
  denominator,
  share,
}: {
  widthPct: number;
  fillColor: string;
  tickPct?: number | null | undefined;
  numerator: number;
  denominator: number;
  share: number | null;
}) {
  return (
    <div className="pl-bar-cell">
      <div className="pl-bar-track" aria-hidden="true">
        {widthPct > 0 && (
          <div
            className="pl-bar-fill"
            style={{ width: `${widthPct}%`, background: fillColor }}
          />
        )}
        {tickPct != null && (
          <span className="pl-bar-tick" style={{ left: `${tickPct}%` }} />
        )}
      </div>
      <span className="pl-bar-metric">
        <span className="pl-bar-ratio">
          {fmtCount(numerator)}/{fmtCount(denominator)}
        </span>
        <span className="pl-bar-value">({fmtPct(share)})</span>
      </span>
    </div>
  );
}

function SummarySortTipHeader({
  label,
  tip,
  sortKey,
  ariaSort,
  glyph,
  onToggle,
}: {
  label: string;
  tip: string;
  sortKey: HarnessSortKey;
  ariaSort: "ascending" | "descending" | "none";
  glyph: string;
  onToggle: (key: HarnessSortKey) => void;
}) {
  return (
    <th scope="col" aria-sort={ariaSort}>
      <span className="pl-th-wrap">
        <HoverTip align="left" underline tip={tip}>
          <span tabIndex={0}>{label}</span>
        </HoverTip>
        <button
          type="button"
          className="pl-sort-btn"
          aria-label={`Sort by ${label}`}
          onClick={() => onToggle(sortKey)}
        >
          <span className="pl-sort-mark" aria-hidden="true">
            {glyph}
          </span>
        </button>
      </span>
    </th>
  );
}

function HarnessSummaryRow({
  item,
  isOpen,
  hasNotEmitted,
  overallTickPct,
  matrixHref,
  allRows,
  titleFor,
  onToggleExpand,
  onInspectHarness,
}: {
  item: HarnessCoverageStats;
  isOpen: boolean;
  hasNotEmitted: boolean;
  overallTickPct: number | null;
  matrixHref: string;
  allRows: Row[];
  titleFor: (view: string) => string;
  onToggleExpand: () => void;
  onInspectHarness: (harness: Harness) => void;
}) {
  const healthWidthPct = clampBarWidth(item.share);
  const measuredWidthPct = clampBarWidth(item.measuredShare);
  const omitted = item.notEmitted + item.notApplicable;
  return (
    <Fragment>
      <tr className={isOpen ? "pl-row is-expanded" : "pl-row"}>
        <td>
          <span className="pl-row-label">
            <button
              type="button"
              className="pl-expand-btn"
              aria-expanded={isOpen}
              aria-label={`${isOpen ? "Collapse" : "Expand"} ${item.label} view breakdown`}
              onClick={onToggleExpand}
            >
              <ExpandIcon open={isOpen} />
            </button>
            <span className="pl-row-label-text">{item.label}</span>
          </span>
        </td>
        <td>
          <SummaryMetricBar
            widthPct={healthWidthPct}
            fillColor={
              item.unexplained > 0
                ? "var(--color-status-possible-break)"
                : "var(--color-status-healthy)"
            }
            tickPct={overallTickPct}
            numerator={item.healthy}
            denominator={item.applicable}
            share={item.share}
          />
        </td>
        <td>
          <SummaryMetricBar
            widthPct={measuredWidthPct}
            fillColor="var(--color-cat-5)"
            numerator={item.measured}
            denominator={item.totalSignals}
            share={item.measuredShare}
          />
        </td>
        <td className="pl-td-num">{fmtCount(item.noEvents)}</td>
        <td className="pl-td-num">{fmtCount(item.unexplained)}</td>
        <td
          className="pl-td-num"
          title={
            hasNotEmitted
              ? `${fmtCount(item.notEmitted)} not emitted, ${fmtCount(item.notApplicable)} not applicable`
              : undefined
          }
        >
          {fmtCount(omitted)}
        </td>
        <td className="pl-td-num">
          <a
            className="pl-link"
            href={matrixHref}
            aria-label={`Open ${item.label} in coverage matrix`}
            onClick={(event) => {
              event.preventDefault();
              onInspectHarness(item.harness);
            }}
          >
            Matrix →
          </a>
        </td>
      </tr>
      {isOpen && (
        <tr className="pl-drawer-row">
          <td className="pl-drawer-cell" colSpan={7}>
            <HarnessViewDrawer
              item={item}
              allRows={allRows}
              overallTickPct={overallTickPct}
              titleFor={titleFor}
            />
          </td>
        </tr>
      )}
    </Fragment>
  );
}

function CoverageSummaryTab({
  harnessStats,
  allRows,
  stats,
  stateFilter,
  titleFor,
  onFocusUnexplained,
  onInspectHarness,
}: {
  harnessStats: HarnessCoverageStats[];
  allRows: Row[];
  stats: CoverageOverviewStats;
  stateFilter: string;
  titleFor: (view: string) => string;
  onFocusUnexplained: (harness?: Harness) => void;
  onInspectHarness: (harness: Harness) => void;
}) {
  const { filters, viewHref } = useView();
  const [sort, setSort] = useState<{ key: HarnessSortKey; desc: boolean }>({
    key: "measuredShare",
    desc: true,
  });
  const [expandedHarness, setExpandedHarness] = useState<Harness | null>(null);

  const toggleSort = (key: HarnessSortKey) =>
    setSort((cur) =>
      cur.key === key
        ? { key, desc: !cur.desc }
        : { key, desc: key !== "label" },
    );

  const sorted = harnessStats.toSorted((a, b) =>
    compareHarnessStats(a, b, sort),
  );
  const hasNotEmitted = harnessStats.some((h) => h.notEmitted > 0);
  const totalHarnessSignals = harnessStats[0]?.totalSignals ?? 0;

  const ariaSort = (
    key: HarnessSortKey,
  ): "ascending" | "descending" | "none" =>
    sort.key === key ? (sort.desc ? "descending" : "ascending") : "none";
  const glyph = (key: HarnessSortKey) =>
    sort.key === key ? (sort.desc ? "▼" : "▲") : "⇅";

  const affectedHarnesses = harnessStats
    .filter((h) => h.unexplained > 0)
    .toSorted((a, b) => b.unexplained - a.unexplained);

  const overallTickPct = clampBarWidth(stats.healthyShare);
  const showOverallTick = stats.healthyShare !== null;

  return (
    <Section zone="summary" dataQ="Q28" hideContributors>
      <div className="pl-panel-stack" style={{ gridColumn: "span 12" }}>
        <Panel
          title="Harness signal coverage & health"
          signals={["pipeline.coverage"]}
          source={["coverage", "route_counts"]}
          span={12}
          zone="summary"
          dataQ="Q28"
          hideContributors
          chartGuide={SUMMARY_GUIDE}
          infoExtra={
            <p>
              <strong>Healthy / applicable</strong> measures applicable emitted
              routes ({fmtCount(stats.applicable)} of{" "}
              {fmtCount(stats.totalCells)} cells; excludes{" "}
              {formatExclusionSummary(stats)}).{" "}
              <strong>Measured / total signals</strong> measures all per-harness
              registry signals ({fmtCount(totalHarnessSignals)} total, including
              hidden, not emitted, and not applicable signals).
            </p>
          }
        >
          <div className="pl-key-bar">
            <div className="pl-key-items">
              <span className="pl-key-item">
                <i
                  className="pl-key-swatch"
                  style={{ background: "var(--color-status-healthy)" }}
                />
                Healthy / applicable
              </span>
              <span className="pl-key-item">
                <i
                  className="pl-key-swatch"
                  style={{ background: "var(--color-cat-5)" }}
                />
                Measured / total signals
              </span>
              <span className="pl-key-item">
                <i className="pl-key-track" />
                0–100% scale
              </span>
              {showOverallTick && (
                <span className="pl-key-item">
                  <i className="pl-key-tick" />
                  Overall healthy {fmtPct(stats.healthyShare)}
                </span>
              )}
            </div>
            <span className="pl-key-meta">
              {fmtCount(stats.applicable)} applicable cells ·{" "}
              {fmtCount(totalHarnessSignals)} harness signals across{" "}
              {plural(harnessStats.length, "harness", "harnesses")}
            </span>
          </div>

          {sorted.length === 0 ? (
            <p className="empty">
              No applicable coverage cells in the selected range.
            </p>
          ) : (
            <div className="pl-table-wrap">
              <table
                className="pl-table"
                aria-label="Harness signal coverage and health"
              >
                <thead>
                  <tr>
                    <th scope="col" aria-sort={ariaSort("label")}>
                      <button
                        type="button"
                        className="pl-sort-btn"
                        onClick={() => toggleSort("label")}
                      >
                        Harness{" "}
                        <span className="pl-sort-mark" aria-hidden="true">
                          {glyph("label")}
                        </span>
                      </button>
                    </th>
                    <SummarySortTipHeader
                      label="Healthy / applicable"
                      tip="Share of applicable emitted routes that are healthy (excluding not applicable, not emitted, and disabled signals)."
                      sortKey="share"
                      ariaSort={ariaSort("share")}
                      glyph={glyph("share")}
                      onToggle={toggleSort}
                    />
                    <SummarySortTipHeader
                      label="Measured / total signals"
                      tip="Share of all per-harness registry signals (including hidden, not emitted, and not applicable signals) actually measured on this harness. Compare against Healthy / applicable to distinguish full coverage from 100% health on a smaller signal subset."
                      sortKey="measuredShare"
                      ariaSort={ariaSort("measuredShare")}
                      glyph={glyph("measuredShare")}
                      onToggle={toggleSort}
                    />
                    <th
                      scope="col"
                      className="pl-th-num"
                      aria-sort={ariaSort("noEvents")}
                    >
                      <button
                        type="button"
                        className="pl-sort-btn"
                        onClick={() => toggleSort("noEvents")}
                      >
                        No events{" "}
                        <span className="pl-sort-mark" aria-hidden="true">
                          {glyph("noEvents")}
                        </span>
                      </button>
                    </th>
                    <th
                      scope="col"
                      className="pl-th-num"
                      aria-sort={ariaSort("unexplained")}
                    >
                      <button
                        type="button"
                        className="pl-sort-btn"
                        onClick={() => toggleSort("unexplained")}
                      >
                        Unexplained{" "}
                        <span className="pl-sort-mark" aria-hidden="true">
                          {glyph("unexplained")}
                        </span>
                      </button>
                    </th>
                    <th
                      scope="col"
                      className="pl-th-num"
                      aria-sort={ariaSort("omitted")}
                    >
                      <button
                        type="button"
                        className="pl-sort-btn"
                        onClick={() => toggleSort("omitted")}
                      >
                        {hasNotEmitted ? "Not emitted / N/A" : "Not applicable"}{" "}
                        <span className="pl-sort-mark" aria-hidden="true">
                          {glyph("omitted")}
                        </span>
                      </button>
                    </th>
                    <th scope="col" className="pl-th-num">
                      Matrix
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {sorted.map((item) => (
                    <HarnessSummaryRow
                      key={item.harness}
                      item={item}
                      isOpen={expandedHarness === item.harness}
                      hasNotEmitted={hasNotEmitted}
                      overallTickPct={showOverallTick ? overallTickPct : null}
                      matrixHref={coverageHref(
                        viewHref,
                        { ...filters, harness: item.harness },
                        stateFilter,
                      )}
                      allRows={allRows}
                      titleFor={titleFor}
                      onToggleExpand={() =>
                        setExpandedHarness((cur) =>
                          cur === item.harness ? null : item.harness,
                        )
                      }
                      onInspectHarness={onInspectHarness}
                    />
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Panel>

        {stats.unexplained > 0 && (
          <Panel
            title="Investigate unexplained cells"
            signals={["pipeline.coverage"]}
            source={["coverage", "route_counts"]}
            span={12}
            zone="next"
            dataQ="Q28"
            hideContributors
          >
            <div className="pl-action-strip">
              <a
                className="pl-link"
                href={coverageHref(viewHref, filters, "unexplained")}
                onClick={(event) => {
                  event.preventDefault();
                  onFocusUnexplained();
                }}
              >
                Show all {plural(stats.unexplained, "unexplained cell")} →
              </a>
              <ul className="pl-action-links" aria-label="Affected harnesses">
                {affectedHarnesses.map((stat) => (
                  <li key={stat.harness}>
                    <a
                      className="pl-link"
                      href={coverageHref(
                        viewHref,
                        { ...filters, harness: stat.harness },
                        "unexplained",
                      )}
                      onClick={(event) => {
                        event.preventDefault();
                        onFocusUnexplained(stat.harness);
                      }}
                    >
                      {stat.label} (
                      {plural(stat.unexplained, "unexplained cell")}) →
                    </a>
                  </li>
                ))}
              </ul>
            </div>
          </Panel>
        )}
      </div>
    </Section>
  );
}

const EMPTY_COVERAGE_ROWS: Row[] = [];

export function PipelineCoverage({
  data,
  initialTab,
}: {
  data: Record<string, Row[]>;
  initialTab?: CoverageTab | undefined;
}) {
  const { filters, registry, viewHref, navigate, errors } = useView();
  const [activeTab, setActiveTab] = useState<CoverageTab>(
    initialTab ?? "matrix",
  );
  const [viewFilter, setViewFilter] = useState<string>("");
  const [stateFilter, setStateFilter] = useState<string>(() =>
    typeof window === "undefined"
      ? ""
      : readCoverageStateFilter(window.location.search),
  );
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
    if (typeof window !== "undefined")
      navigate(coverageHref(viewHref, filters, nextState), filters);
  };

  const rawRows = data["coverage"] ?? EMPTY_COVERAGE_ROWS;
  const harnesses = useMemo(
    () => scopedCoverageHarnesses(registry, rawRows, filters.harness),
    [registry, rawRows, filters.harness],
  );
  const allRows = useMemo(() => {
    const allowed = new Set<string>(harnesses);
    return rawRows.filter((row) => allowed.has(String(row["harness"] ?? "")));
  }, [rawRows, harnesses]);

  const routeDescriptions = useMemo(
    () => buildRouteDescriptions(registry.routes),
    [registry.routes],
  );
  const titleFor = (view: string): string =>
    registry.signals.find((entry) => entry.view === view)?.view_title ??
    VIEW_TITLES[view as keyof typeof VIEW_TITLES] ??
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
      filterAndOrderSignals({
        allSignals,
        viewFilter,
        trimmedSearch,
        stateFilter,
        harnesses,
        cellLookup,
      }),
    [allSignals, viewFilter, trimmedSearch, stateFilter, harnesses, cellLookup],
  );
  const inViewStates = useMemo(
    () => collectInViewStates(filteredSignals, harnesses, cellLookup),
    [filteredSignals, harnesses, cellLookup],
  );
  const overviewStats = useMemo(
    () => summarizeCoverageOverview(data, allRows, rawRows.length),
    [data, allRows, rawRows.length],
  );
  const harnessStats = useMemo(
    () => computeHarnessStats(allRows, harnesses, registry),
    [allRows, harnesses, registry],
  );

  const hasLocalFilter =
    viewFilter !== "" || stateFilter !== "" || trimmedSearch !== "";
  const coverageUnavailable = "route_counts" in errors || "coverage" in errors;
  const rangeLabel = fmtCompactUtcRange(filters.start, filters.end);

  const clearLocalFilters = () => {
    setViewFilter("");
    setSearch("");
    updateStateFilter("");
  };

  const focusUnexplained = (harness?: Harness) => {
    setViewFilter("");
    setSearch("");
    setActiveTab("matrix");
    setStateFilter("unexplained");
    const next =
      harness !== undefined && filters.harness !== harness
        ? { ...filters, harness }
        : filters;
    navigate(coverageHref(viewHref, next, "unexplained"), next);
  };

  const inspectHarness = (harness: Harness) => {
    setActiveTab("matrix");
    const next = { ...filters, harness };
    navigate(coverageHref(viewHref, next, stateFilter), next);
  };

  return (
    <>
      <CoverageHighlights
        stats={overviewStats}
        harnessStats={harnessStats}
        signalCount={allSignals.length}
        harnessCount={harnesses.length}
        unavailable={coverageUnavailable}
        rangeLabel={rangeLabel}
        stateFilter={stateFilter}
        onFilterState={(state) => {
          setActiveTab("matrix");
          updateStateFilter(state);
        }}
        onFocusHarness={inspectHarness}
      />

      <CoverageToolbar
        activeTab={activeTab}
        viewFilter={viewFilter}
        stateFilter={stateFilter}
        search={search}
        availableViews={availableViews}
        titleFor={titleFor}
        hasLocalFilter={hasLocalFilter}
        onSelectTab={setActiveTab}
        onViewChange={(val) => {
          setViewFilter(val);
          if (activeTab !== "matrix") setActiveTab("matrix");
        }}
        onStateChange={(val) => {
          updateStateFilter(val);
          if (activeTab !== "matrix") setActiveTab("matrix");
        }}
        onSearchChange={(val) => {
          setSearch(val);
          if (activeTab !== "matrix") setActiveTab("matrix");
        }}
        onClear={clearLocalFilters}
      />

      <div
        id={`coverage-tabpanel-${activeTab}`}
        role="tabpanel"
        aria-labelledby={`coverage-tab-${activeTab}`}
        className="section-tabpanel"
      >
        {activeTab === "matrix" ? (
          <Section zone="map" dataQ="Q28" hideContributors>
            <CoverageMatrixPanel
              filteredSignals={filteredSignals}
              harnesses={harnesses}
              cellLookup={cellLookup}
              routeDescriptions={routeDescriptions}
              inViewStates={inViewStates}
              titleFor={titleFor}
              stateFilter={stateFilter}
              search={search}
              onClearFilters={clearLocalFilters}
            />
          </Section>
        ) : (
          <CoverageSummaryTab
            harnessStats={harnessStats}
            allRows={allRows}
            stats={overviewStats}
            stateFilter={stateFilter}
            titleFor={titleFor}
            onFocusUnexplained={focusUnexplained}
            onInspectHarness={inspectHarness}
          />
        )}
      </div>
    </>
  );
}

export default PipelineCoverage;
