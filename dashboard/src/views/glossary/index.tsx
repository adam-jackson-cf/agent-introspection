import {
  Fragment,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
} from "react";
import {
  VIEW_IDS,
  type Alignment,
  type Registry,
  type SignalDefinition,
  type SignalExclusion,
  type SignalSupport,
  type ViewId,
  type ViewPath,
} from "../../contracts";
import {
  HighlightsStrip,
  HoverTip,
  InfoPopover,
  isPlainClick,
  KeyStrip,
  ThemeIconBadge,
  ViewContext,
} from "../../components";
import { clampFiltersForView } from "../../app-state";
import { fmtCount, fmtPct, plural } from "../../format";
import {
  TREND_THRESHOLD_RULES,
  ALIGNMENT_ORDER,
  ALIGNMENT_SPEC,
  alignmentClass,
  alignmentSortScore,
  buildRankedSearchResults,
  buildSupportBySignal,
  computeSummaryMetrics,
  conceptAnchorId,
  CORE_CONCEPTS,
  countSignalAlignments,
  displayHarnessName,
  enabledHarnessSet,
  GLOSSARY_TABS,
  humanizeRegistryText,
  humanizeRouteName,
  humanizeUnit,
  presentAlignmentKeys,
  readGlossaryUrlState,
  summarizeExclusionReason,
  summarizeFormula,
  syncGlossaryUrlState,
  viewDisplayName,
  viewOrderRank,
  type ConceptTerm,
  type GlossaryTab,
  type SearchMatchItem,
  type SummaryMetrics,
} from "./catalog";
import { SignalLineageSection } from "./lineage";
import "./styles.css";

const SIGNALS_PAGE_SIZE = 20;

type SortState = { key: string; descending: boolean } | null;

const SIGNALS_GUIDE = (
  <ul className="popover-bullets">
    <li>
      <strong>Expand any row (&gt;)</strong> to read the full diagnostic
      question, canonical formula, and per-harness capture table without leaving
      the catalogue.
    </li>
    <li>
      <strong>Alignment marks:</strong> shape-coded counts out of all enabled
      harnesses — green check (aligned), amber triangle (differs), circle (not
      applicable), or diamond (not emitted).
    </li>
    <li>
      <strong>Inspect lineage:</strong> click <strong>Lineage</strong> on any
      signal row to toggle the 4-step capture provenance diagram below.
    </li>
    <li>
      <strong>Instant search:</strong> type in the toolbar search box to rank
      exact and prefix title matches ahead of formula or route mentions across
      all three tabs.
    </li>
  </ul>
);

const CONCEPTS_GUIDE = (
  <ul className="popover-bullets">
    <li>
      <strong>Shared vocabulary:</strong> core definitions apply consistently
      across Overview, Themes, Session, and Health.
    </li>
    <li>
      <strong>Expand any concept (&gt;)</strong> to inspect its full definition,
      filtering rules, and ordered state values.
    </li>
    <li>
      <strong>Jump to view:</strong> click any underlined view name in the Theme
      column to open that dashboard view directly.
    </li>
  </ul>
);

const EXCLUDED_GUIDE = (
  <ul className="popover-bullets">
    <li>
      <strong>Intentional exclusions:</strong> synthetic probes and
      self-selected surveys are filtered out so they never distort interactive
      quality trends.
    </li>
    <li>
      <strong>Expand any row (&gt;)</strong> to read the full exclusion
      rationale and which harnesses omit the signal.
    </li>
  </ul>
);

const SEARCH_GUIDE = (
  <ul className="popover-bullets">
    <li>
      <strong>Ranked relevance:</strong> exact and prefix term matches appear
      first, followed by partial title matches and body mentions in formulas or
      capture routes.
    </li>
    <li>
      <strong>Sortable results:</strong> click any column header to sort; click
      a third time to return to relevance ranking.
    </li>
  </ul>
);

function buildRegistryDataInfo(metrics: SummaryMetrics) {
  return (
    <ul className="popover-bullets">
      <li>
        <strong>Active registry:</strong> {fmtCount(metrics.totalSignals)}{" "}
        active signals ({fmtCount(metrics.harnessSignals)} per-harness and{" "}
        {fmtCount(metrics.systemSignals)} system-wide) plus{" "}
        {fmtCount(metrics.excludedCount)} excluded signals.
      </li>
      <li>
        <strong>Coverage grid reconciliation:</strong>{" "}
        {fmtCount(metrics.visibleHarnessSignals)} visible per-harness signals ×{" "}
        {fmtCount(metrics.enabledHarnesses)} enabled harnesses ={" "}
        {fmtCount(metrics.coverageGridCells)} cells on Coverage grid;{" "}
        {fmtCount(metrics.hiddenHarnessSignals)} signals are hidden on this
        machine (
        {fmtCount(metrics.hiddenHarnessSignals * metrics.enabledHarnesses)}{" "}
        signal-harness pairs omitted from the grid).
      </li>
      <li>
        <strong>Human-readable labels:</strong> technical store names, enum
        codes, and route identifiers are translated into plain language for
        scanning.
      </li>
    </ul>
  );
}

function ExpandChevronIcon({ open }: { open: boolean }) {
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

function HighlightedText({ text, query }: { text: string; query: string }) {
  const needle = query.trim().toLowerCase();
  if (!needle) return <>{text}</>;
  const idx = text.toLowerCase().indexOf(needle);
  if (idx === -1) return <>{text}</>;
  return (
    <>
      {text.slice(0, idx)}
      <mark className="gl-match">{text.slice(idx, idx + needle.length)}</mark>
      {text.slice(idx + needle.length)}
    </>
  );
}

function GlossaryViewLink({
  view,
  className,
  ariaLabel,
  children,
}: {
  view: ViewPath;
  className: string;
  ariaLabel?: string | undefined;
  children: ReactNode;
}) {
  const ctx = useContext(ViewContext);
  const next = ctx ? clampFiltersForView(ctx.filters, view) : undefined;
  const href = ctx ? ctx.viewHref(view, next) : `/${view}`;
  return (
    <a
      className={className}
      href={href}
      aria-label={ariaLabel}
      onClick={
        ctx && next
          ? (event) => {
              if (!isPlainClick(event)) return;
              event.preventDefault();
              ctx.navigate(href, next);
            }
          : undefined
      }
    >
      {children}
    </a>
  );
}

function ThemeCellLink({ theme }: { theme: ViewId }) {
  const viewTitle = viewDisplayName(theme);
  return (
    <span className="gl-theme-cell">
      <ThemeIconBadge theme={theme} />
      <GlossaryViewLink
        className="gl-theme-link"
        view={theme}
        ariaLabel={`Open ${viewTitle} view`}
      >
        {viewTitle}
      </GlossaryViewLink>
    </span>
  );
}

function GlossarySummaryStrip({ metrics }: { metrics: SummaryMetrics }) {
  const hiddenPairs = metrics.hiddenHarnessSignals * metrics.enabledHarnesses;
  return (
    <HighlightsStrip
      className="highlights-strip highlights-strip-4 gl-highlights"
      dataZone="head"
      dataQ="Q30"
      ariaLabel="Full registry summary"
    >
      <article className="highlight-card">
        <div className="highlight-head">
          <span className="highlight-kicker">Signals</span>
          <span className="highlight-tag">
            <span
              className="highlight-dot highlight-dot-context"
              aria-hidden="true"
            />
            Full registry
          </span>
        </div>
        <div className="highlight-title">
          <span className="theme-label-inline">
            <span
              className="theme-icon-badge"
              data-theme="context"
              aria-hidden="true"
            />
            <span>Active signals</span>
          </span>
        </div>
        <div className="highlight-hero">
          {fmtCount(metrics.totalSignals)}
          <span className="highlight-hero-unit">signals</span>
        </div>
        <dl className="highlight-meta-dl">
          <div className="highlight-dl-row">
            <dt className="highlight-meta-dt">Per-harness</dt>
            <dd className="highlight-meta-dd">
              {plural(metrics.harnessSignals, "signal")}
            </dd>
          </div>
          <div className="highlight-dl-row">
            <dt className="highlight-meta-dt">System-wide</dt>
            <dd className="highlight-meta-dd">
              {plural(metrics.systemSignals, "signal")}
            </dd>
          </div>
        </dl>
        <dl className="highlight-dl">
          <div className="highlight-dl-row">
            <dt className="gl-dl-tag gl-dl-tag-ok">Visible</dt>
            <dd>
              <span className="highlight-dl-rate">
                {plural(metrics.visibleHarnessSignals, "signal")}
              </span>
            </dd>
          </div>
          <div className="highlight-dl-row">
            <dt
              className={
                metrics.hiddenHarnessSignals > 0
                  ? "gl-dl-tag gl-dl-tag-warn"
                  : "gl-dl-tag"
              }
            >
              <HoverTip
                align="left"
                underline
                tip={`${fmtCount(metrics.hiddenHarnessSignals)} of the ${fmtCount(metrics.harnessSignals)} per-harness signals are omitted from the Coverage grid on this host because no enabled harness emits them (leaving ${fmtCount(metrics.visibleHarnessSignals)} visible signals).`}
              >
                <span tabIndex={0}>Hidden on host</span>
              </HoverTip>
            </dt>
            <dd>
              <span className="highlight-dl-rate">
                {plural(metrics.hiddenHarnessSignals, "signal")}
              </span>
            </dd>
          </div>
        </dl>
      </article>

      <article className="highlight-card">
        <div className="highlight-head">
          <span className="highlight-kicker">Harnesses</span>
          <span className="highlight-tag">
            <span
              className="highlight-dot highlight-dot-ok"
              aria-hidden="true"
            />
            {fmtCount(metrics.enabledHarnesses)} enabled
          </span>
        </div>
        <div className="highlight-title">
          <span className="theme-label-inline">
            <span className="theme-icon-badge gl-badge-ok" aria-hidden="true" />
            <span>Harness coverage</span>
          </span>
        </div>
        <div className="highlight-hero">
          {fmtCount(metrics.enabledHarnesses)}
          <span className="highlight-hero-unit">harnesses</span>
        </div>
        <dl className="highlight-meta-dl">
          <div className="highlight-dl-row">
            <dt className="highlight-meta-dt">
              Support ({fmtCount(metrics.harnessSignals)} ×{" "}
              {fmtCount(metrics.enabledHarnesses)})
            </dt>
            <dd className="highlight-meta-dd">
              {plural(metrics.supportRows, "pair")}
            </dd>
          </div>
          <div className="highlight-dl-row">
            <dt className="highlight-meta-dt">Grid scope</dt>
            <dd className="highlight-meta-dd">
              {fmtCount(metrics.visibleHarnessSignals)} ×{" "}
              {fmtCount(metrics.enabledHarnesses)}
            </dd>
          </div>
        </dl>
        <dl className="highlight-dl">
          <div className="highlight-dl-row">
            <dt className="gl-dl-tag gl-dl-tag-ok">Coverage grid</dt>
            <dd>
              <GlossaryViewLink
                className="gl-inline-link"
                view="pipeline/coverage"
                ariaLabel="Open Coverage grid"
              >
                {plural(metrics.coverageGridCells, "cell")} →
              </GlossaryViewLink>
            </dd>
          </div>
          <div className="highlight-dl-row">
            <dt
              className={
                hiddenPairs > 0 ? "gl-dl-tag gl-dl-tag-warn" : "gl-dl-tag"
              }
            >
              Hidden ({fmtCount(metrics.hiddenHarnessSignals)} ×{" "}
              {fmtCount(metrics.enabledHarnesses)})
            </dt>
            <dd>
              <span className="highlight-dl-rate">
                {plural(hiddenPairs, "pair")}
              </span>
            </dd>
          </div>
        </dl>
      </article>

      <article className="highlight-card">
        <div className="highlight-head">
          <span className="highlight-kicker">Alignment</span>
          <HoverTip
            align="right"
            tip={`${fmtPct(metrics.alignedSharePct)} (${fmtCount(metrics.alignedRoutes)} of ${fmtCount(metrics.supportRows)} signal-harness pairs) match the canonical formula directly; higher is better.`}
          >
            <span className="highlight-tag" tabIndex={0}>
              <span
                className="highlight-dot highlight-dot-ok"
                aria-hidden="true"
              />
              Higher better
            </span>
          </HoverTip>
        </div>
        <div className="highlight-title">
          <span className="theme-label-inline">
            <span
              className="theme-icon-badge gl-badge-primary"
              aria-hidden="true"
            />
            <span>Pair alignment</span>
          </span>
        </div>
        <div className="highlight-hero">
          {fmtPct(metrics.alignedSharePct)}
          <span className="highlight-hero-unit">aligned</span>
        </div>
        <dl className="highlight-meta-dl">
          <div className="highlight-dl-row">
            <dt className="highlight-meta-dt">Aligned pairs</dt>
            <dd className="highlight-meta-dd">
              {fmtCount(metrics.alignedRoutes)} of{" "}
              {fmtCount(metrics.supportRows)}
            </dd>
          </div>
          <div className="highlight-dl-row">
            <dt className="highlight-meta-dt">
              <HoverTip
                align="left"
                underline
                tip={ALIGNMENT_SPEC.differs.keyLabel}
              >
                <span tabIndex={0}>Differs</span>
              </HoverTip>
            </dt>
            <dd className="highlight-meta-dd">
              {plural(metrics.differsRoutes, "pair")}
            </dd>
          </div>
        </dl>
        <dl className="highlight-dl">
          <div className="highlight-dl-row">
            <dt
              className={
                metrics.notEmittedRoutes > 0
                  ? "gl-dl-tag gl-dl-tag-bad"
                  : "gl-dl-tag"
              }
            >
              <HoverTip
                align="left"
                underline
                tip={ALIGNMENT_SPEC["not emitted"].keyLabel}
              >
                <span tabIndex={0}>Not emitted</span>
              </HoverTip>
            </dt>
            <dd>
              <span className="highlight-dl-rate">
                {plural(metrics.notEmittedRoutes, "pair")}
              </span>
            </dd>
          </div>
          <div className="highlight-dl-row">
            <dt className="gl-dl-tag">
              <HoverTip
                align="left"
                underline
                tip={ALIGNMENT_SPEC["not applicable"].keyLabel}
              >
                <span tabIndex={0}>Not applicable</span>
              </HoverTip>
            </dt>
            <dd>
              <span className="highlight-dl-rate">
                {plural(metrics.notApplicableRoutes, "pair")}
              </span>
            </dd>
          </div>
        </dl>
      </article>

      <article className="highlight-card">
        <div className="highlight-head">
          <span className="highlight-kicker">Reference</span>
          <span className="highlight-tag">
            <span
              className="highlight-dot highlight-dot-models"
              aria-hidden="true"
            />
            {plural(metrics.viewCount, "view")}
          </span>
        </div>
        <div className="highlight-title">
          <span className="theme-label-inline">
            <span
              className="theme-icon-badge"
              data-theme="models"
              aria-hidden="true"
            />
            <span>Core concepts</span>
          </span>
        </div>
        <div className="highlight-hero">
          {fmtCount(metrics.conceptCount)}
          <span className="highlight-hero-unit">concepts</span>
        </div>
        <dl className="highlight-meta-dl">
          <div className="highlight-dl-row">
            <dt className="highlight-meta-dt">Dashboard views</dt>
            <dd className="highlight-meta-dd">
              {plural(metrics.viewCount, "view")}
            </dd>
          </div>
          <div className="highlight-dl-row">
            <dt className="highlight-meta-dt">
              <HoverTip
                align="right"
                underline
                tip="Distinct harness telemetry capture routes (OTel spans, logs, and hook events) mapped into Facts v2."
              >
                <span tabIndex={0}>Capture routes</span>
              </HoverTip>
            </dt>
            <dd className="highlight-meta-dd">
              {plural(metrics.routeCount, "route")}
            </dd>
          </div>
        </dl>
        <dl className="highlight-dl">
          <div className="highlight-dl-row">
            <dt className="gl-dl-tag gl-dl-tag-ok">Health</dt>
            <dd>
              <GlossaryViewLink
                className="gl-inline-link"
                view="pipeline"
                ariaLabel="Open Health view"
              >
                Capture status →
              </GlossaryViewLink>
            </dd>
          </div>
          <div className="highlight-dl-row">
            <dt
              className={
                metrics.excludedCount > 0
                  ? "gl-dl-tag gl-dl-tag-warn"
                  : "gl-dl-tag"
              }
            >
              Excluded
            </dt>
            <dd>
              <span className="highlight-dl-rate">
                {plural(metrics.excludedCount, "signal")}
              </span>
            </dd>
          </div>
        </dl>
      </article>
    </HighlightsStrip>
  );
}

function GlossaryToolbar({
  activeTab,
  isSearching,
  search,
  viewFilter,
  availableViews,
  hasAnyFilter,
  onSelectTab,
  onSearchChange,
  onViewChange,
  onClear,
}: {
  activeTab: GlossaryTab;
  isSearching: boolean;
  search: string;
  viewFilter: string;
  availableViews: readonly { id: ViewId; title: string }[];
  hasAnyFilter: boolean;
  onSelectTab: (tab: GlossaryTab) => void;
  onSearchChange: (val: string) => void;
  onViewChange: (val: string) => void;
  onClear: () => void;
}) {
  const moveTab = (next: GlossaryTab) => {
    onSelectTab(next);
    if (typeof document !== "undefined") {
      document.getElementById(`glossary-tab-${next}`)?.focus();
    }
  };
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const idx = GLOSSARY_TABS.findIndex((t) => t.id === activeTab);
    if (event.key === "ArrowRight") {
      event.preventDefault();
      moveTab(GLOSSARY_TABS[(idx + 1) % GLOSSARY_TABS.length]!.id);
    } else if (event.key === "ArrowLeft") {
      event.preventDefault();
      moveTab(
        GLOSSARY_TABS[(idx - 1 + GLOSSARY_TABS.length) % GLOSSARY_TABS.length]!
          .id,
      );
    } else if (event.key === "Home") {
      event.preventDefault();
      moveTab(GLOSSARY_TABS[0]!.id);
    } else if (event.key === "End") {
      event.preventDefault();
      moveTab(GLOSSARY_TABS[GLOSSARY_TABS.length - 1]!.id);
    }
  };

  return (
    <div
      className="gl-toolbar"
      data-zone="filters"
      data-q="Q30"
      role="region"
      aria-label="Glossary navigation and filters"
    >
      <div
        className="section-tabs"
        role="tablist"
        aria-label="Glossary sections"
        onKeyDown={onKeyDown}
      >
        {GLOSSARY_TABS.map((tab) => {
          const selected = !isSearching && activeTab === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              role="tab"
              id={`glossary-tab-${tab.id}`}
              aria-selected={selected}
              aria-controls={`glossary-tabpanel-${tab.id}`}
              tabIndex={activeTab === tab.id ? 0 : -1}
              className={selected ? "section-tab active" : "section-tab"}
              onClick={() => onSelectTab(tab.id)}
            >
              {tab.label}
            </button>
          );
        })}
      </div>

      <div className="gl-controls">
        <span className="gl-search-wrap">
          <span className="gl-search-icon">
            <SearchIcon />
          </span>
          <input
            type="search"
            className={
              isSearching ? "gl-search-input is-active" : "gl-search-input"
            }
            aria-label="Search concepts, signals, or routes"
            placeholder="Search concepts, signals, routes…"
            value={search}
            onChange={(event) => onSearchChange(event.target.value)}
          />
        </span>

        <select
          className="gl-theme-select"
          aria-label="Filter by dashboard view"
          value={viewFilter}
          onChange={(event) => onViewChange(event.target.value)}
        >
          <option value="">All views</option>
          {availableViews.map((view) => (
            <option key={view.id} value={view.id}>
              {view.title}
            </option>
          ))}
        </select>

        <button
          type="button"
          className={hasAnyFilter ? "gl-clear-btn is-active" : "gl-clear-btn"}
          disabled={!hasAnyFilter}
          onClick={onClear}
        >
          Clear
        </button>
      </div>
    </div>
  );
}

function SortableHeader({
  columnKey,
  label,
  tip,
  tipAlign = "left",
  sort,
  onToggle,
}: {
  columnKey: string;
  label: string;
  tip?: string;
  tipAlign?: "left" | "right";
  sort: SortState;
  onToggle: (key: string) => void;
}) {
  const active = sort?.key === columnKey;
  const ariaSort: "ascending" | "descending" | "none" = active
    ? sort.descending
      ? "descending"
      : "ascending"
    : "none";
  const glyph = active ? (sort.descending ? "▼" : "▲") : "⇅";
  const labelNode = tip ? (
    <HoverTip align={tipAlign} underline tip={tip}>
      <span>{label}</span>
    </HoverTip>
  ) : (
    label
  );
  return (
    <th scope="col" aria-sort={ariaSort}>
      <button
        type="button"
        className="gl-sort-btn"
        onClick={() => onToggle(columnKey)}
      >
        {labelNode}
        <span className="gl-sort-mark" aria-hidden="true">
          {glyph}
        </span>
      </button>
    </th>
  );
}

function AlignmentSummaryChips({
  scope,
  supportRows,
}: {
  scope: SignalDefinition["scope"];
  supportRows: SignalSupport[];
}) {
  if (scope === "system") return null;
  const counts = countSignalAlignments(supportRows);
  if (counts.length === 0) return null;
  return (
    <span className="gl-align-chips-group">
      {counts.map(({ alignment, count }) => {
        const spec = ALIGNMENT_SPEC[alignment];
        const ariaLabel = `${spec.shortLabel}: ${count}`;
        return (
          <span
            key={alignment}
            className={`gl-align-chip gl-align-${alignmentClass(alignment)}`}
            aria-label={ariaLabel}
          >
            <b
              className="gl-align-glyph"
              style={{ color: spec.swatch }}
              aria-hidden="true"
            >
              {spec.glyph}
            </b>
            {count}
          </span>
        );
      })}
    </span>
  );
}

function HarnessSupportRow({
  entry,
  showDetails,
}: {
  entry: SignalSupport;
  showDetails: boolean;
}) {
  const spec = ALIGNMENT_SPEC[entry.alignment as Alignment];
  const routeLabel = entry.route ? humanizeRouteName(entry.route) : "";
  const noteText = entry.note ? humanizeRegistryText(entry.note) : "";
  return (
    <tr>
      <th scope="row" className="gl-harness-th">
        {displayHarnessName(entry.harness, entry.harness_label)}
      </th>
      <td>
        <span
          className={`gl-align-chip gl-align-${alignmentClass(entry.alignment)}`}
        >
          <b
            className="gl-align-glyph"
            style={{ color: spec?.swatch }}
            aria-hidden="true"
          >
            {spec?.glyph}
          </b>
          {spec?.shortLabel ?? entry.alignment}
        </span>
      </td>
      <td className="gl-harness-route">{routeLabel}</td>
      {showDetails && <td className="gl-harness-note">{noteText}</td>}
    </tr>
  );
}

function compareSupportEntries(
  a: SignalSupport,
  b: SignalSupport,
  key: string,
): number {
  if (key === "harness") {
    return displayHarnessName(a.harness, a.harness_label).localeCompare(
      displayHarnessName(b.harness, b.harness_label),
    );
  }
  if (key === "alignment") {
    return (
      ALIGNMENT_ORDER.indexOf(a.alignment as Alignment) -
      ALIGNMENT_ORDER.indexOf(b.alignment as Alignment)
    );
  }
  if (key === "route") {
    return humanizeRouteName(a.route ?? "").localeCompare(
      humanizeRouteName(b.route ?? ""),
    );
  }
  return humanizeRegistryText(a.note ?? "").localeCompare(
    humanizeRegistryText(b.note ?? ""),
  );
}

function SignalDetailDrawer({
  def,
  supportRows,
  isSelected,
}: {
  def: SignalDefinition;
  supportRows: SignalSupport[];
  isSelected: boolean;
}) {
  const [sort, setSort] = useState<SortState>(null);
  const viewTitle = viewDisplayName(def.view);
  const showDetails = supportRows.some((entry) => Boolean(entry.note?.trim()));
  const sortedSupport = useMemo(() => {
    if (!sort) return supportRows;
    const dir = sort.descending ? -1 : 1;
    return supportRows.toSorted(
      (a, b) => compareSupportEntries(a, b, sort.key) * dir,
    );
  }, [supportRows, sort]);

  return (
    <div className="gl-drawer">
      <dl className="gl-drawer-dl">
        <dt>Diagnostic question</dt>
        <dd>{humanizeRegistryText(def.question)}</dd>
        <dt>Canonical formula</dt>
        <dd>{humanizeRegistryText(def.formula)}</dd>
      </dl>

      {def.scope === "harness" && sortedSupport.length > 0 && (
        <table
          className="gl-harness-table"
          aria-label={`Per-harness capture status for ${def.title}`}
        >
          <thead>
            <tr>
              <SortableHeader
                columnKey="harness"
                label="Harness"
                sort={sort}
                onToggle={(k) => setSort((cur) => toggleSortState(cur, k))}
              />
              <SortableHeader
                columnKey="alignment"
                label="Alignment"
                sort={sort}
                onToggle={(k) => setSort((cur) => toggleSortState(cur, k))}
              />
              <SortableHeader
                columnKey="route"
                label="Capture route"
                sort={sort}
                onToggle={(k) => setSort((cur) => toggleSortState(cur, k))}
              />
              {showDetails && (
                <SortableHeader
                  columnKey="details"
                  label="Details"
                  sort={sort}
                  onToggle={(k) => setSort((cur) => toggleSortState(cur, k))}
                />
              )}
            </tr>
          </thead>
          <tbody>
            {sortedSupport.map((entry) => (
              <HarnessSupportRow
                key={entry.harness}
                entry={entry}
                showDetails={showDetails}
              />
            ))}
          </tbody>
        </table>
      )}

      {!isSelected && (
        <div className="gl-drawer-actions">
          <GlossaryViewLink className="gl-inline-link" view={def.view}>
            Open {viewTitle} →
          </GlossaryViewLink>
        </div>
      )}
    </div>
  );
}

function toggleSortState(cur: SortState, key: string): SortState {
  if (cur?.key !== key) return { key, descending: false };
  return cur.descending ? null : { key, descending: true };
}

function sortSignalsList(
  list: SignalDefinition[],
  supportBySignal: Map<string, SignalSupport[]>,
  sort: SortState,
): SignalDefinition[] {
  const defaultOrdered = list.toSorted(
    (a, b) =>
      viewOrderRank(a.view) - viewOrderRank(b.view) ||
      a.title.localeCompare(b.title),
  );
  if (!sort) return defaultOrdered;
  const dir = sort.descending ? -1 : 1;
  return defaultOrdered.toSorted((a, b) => {
    let cmp = 0;
    if (sort.key === "title") cmp = a.title.localeCompare(b.title);
    else if (sort.key === "theme")
      cmp =
        viewOrderRank(a.view) - viewOrderRank(b.view) ||
        a.title.localeCompare(b.title);
    else if (sort.key === "unit")
      cmp = humanizeUnit(a.unit).localeCompare(humanizeUnit(b.unit));
    else if (sort.key === "scope") cmp = a.scope.localeCompare(b.scope);
    else if (sort.key === "formula")
      cmp = summarizeFormula(a.formula, a.signal).localeCompare(
        summarizeFormula(b.formula, b.signal),
      );
    else if (sort.key === "alignment") {
      cmp =
        alignmentSortScore(a, supportBySignal.get(a.signal) ?? []) -
        alignmentSortScore(b, supportBySignal.get(b.signal) ?? []);
    }
    return cmp * dir;
  });
}

const openableViewFilter = (value: string): ViewId | null =>
  value !== "" &&
  value !== "pipeline" &&
  (VIEW_IDS as readonly string[]).includes(value)
    ? (value as ViewId)
    : null;

function SignalsTablePanel({
  signals,
  supportBySignal,
  alignmentFilter,
  viewFilter,
  selectedSignal,
  metrics,
  onAlignmentChange,
  onSelectLineage,
  onClearFilters,
}: {
  signals: SignalDefinition[];
  supportBySignal: Map<string, SignalSupport[]>;
  alignmentFilter: string;
  viewFilter: string;
  selectedSignal: string | null;
  metrics: SummaryMetrics;
  onAlignmentChange: (val: string) => void;
  onSelectLineage: (signalKey: string) => void;
  onClearFilters: () => void;
}) {
  const [sort, setSort] = useState<SortState>(null);
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(new Set());
  const [page, setPage] = useState(0);

  const sorted = useMemo(
    () => sortSignalsList(signals, supportBySignal, sort),
    [signals, supportBySignal, sort],
  );
  const totalPages = Math.max(1, Math.ceil(sorted.length / SIGNALS_PAGE_SIZE));
  const safePage = Math.min(page, totalPages - 1);
  const startIdx = safePage * SIGNALS_PAGE_SIZE;
  const pageRows = sorted.slice(startIdx, startIdx + SIGNALS_PAGE_SIZE);

  const keyAlignments = useMemo(
    () => presentAlignmentKeys(pageRows, supportBySignal),
    [pageRows, supportBySignal],
  );
  const keyItems = keyAlignments.map((key) => ({
    glyph: ALIGNMENT_SPEC[key].glyph,
    swatch: ALIGNMENT_SPEC[key].swatch,
    label: ALIGNMENT_SPEC[key].keyLabel,
  }));

  const alignmentHeader =
    metrics.enabledHarnesses > 0
      ? `Alignment (${fmtCount(metrics.enabledHarnesses)} harnesses)`
      : "Alignment";

  const toggleExpanded = (id: string) => {
    setExpanded((cur) => {
      const next = new Set(cur);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  return (
    <div
      id="glossary-tabpanel-signals"
      role="tabpanel"
      aria-labelledby="glossary-tab-signals"
      className="section-tabpanel"
    >
      <section className="view-section" data-zone="lookup" data-q="Q30">
        <article
          className="panel"
          data-span={12}
          data-zone="lookup"
          data-q="Q30"
        >
          <header className="panel-head">
            <div className="gl-panel-head-title">
              <HoverTip
                align="left"
                underline
                tip="Canonical Facts v2 signal definitions and per-harness alignment across all dashboard views. Expand any row for its full formula and harness capture table."
              >
                <h3 tabIndex={0}>Signal definitions</h3>
              </HoverTip>
            </div>
            <div className="panel-head-actions">
              <select
                className="gl-panel-select"
                aria-label="Filter signals by alignment"
                value={alignmentFilter}
                onChange={(event) => {
                  onAlignmentChange(event.target.value);
                  setPage(0);
                }}
              >
                <option value="">All alignments</option>
                {ALIGNMENT_ORDER.map((key) => (
                  <option key={key} value={key}>
                    {ALIGNMENT_SPEC[key].shortLabel}
                  </option>
                ))}
              </select>
              <InfoPopover
                icon="chart"
                heading="How to read signal definitions"
                label="How to read signal definitions"
              >
                <div className="info-extra">{SIGNALS_GUIDE}</div>
              </InfoPopover>
              <InfoPopover
                icon="data"
                heading="About this registry"
                label="About this registry"
              >
                <div className="info-extra">
                  {buildRegistryDataInfo(metrics)}
                </div>
              </InfoPopover>
            </div>
          </header>

          <div className="panel-body">
            {keyItems.length > 0 && <KeyStrip items={keyItems} />}

            {pageRows.length === 0 ? (
              <div className="gl-empty">
                <p>No signals match the active view or alignment filter.</p>
                <button
                  type="button"
                  className="gl-pager-btn"
                  onClick={onClearFilters}
                >
                  Clear filters
                </button>
              </div>
            ) : (
              <>
                <div
                  className="gl-table-wrap"
                  tabIndex={0}
                  role="region"
                  aria-label="Signal definitions"
                >
                  <table className="gl-table gl-table-signals">
                    <colgroup>
                      <col className="gl-col-signal" />
                      <col className="gl-col-theme" />
                      <col className="gl-col-unit" />
                      <col className="gl-col-scope" />
                      <col className="gl-col-formula" />
                      <col className="gl-col-align" />
                    </colgroup>
                    <thead>
                      <tr>
                        <SortableHeader
                          columnKey="title"
                          label="Signal"
                          sort={sort}
                          onToggle={(k) => {
                            setSort((cur) => toggleSortState(cur, k));
                            setPage(0);
                          }}
                        />
                        <SortableHeader
                          columnKey="theme"
                          label="Theme"
                          tip="Dashboard view where this signal is plotted; click a theme link to open that view."
                          sort={sort}
                          onToggle={(k) => {
                            setSort((cur) => toggleSortState(cur, k));
                            setPage(0);
                          }}
                        />
                        <SortableHeader
                          columnKey="unit"
                          label="Unit"
                          tip="Measurement unit reported for this signal."
                          sort={sort}
                          onToggle={(k) => {
                            setSort((cur) => toggleSortState(cur, k));
                            setPage(0);
                          }}
                        />
                        <SortableHeader
                          columnKey="scope"
                          label="Scope"
                          tip="Per harness signals evaluate separately per coding harness; System signals apply fleet-wide."
                          sort={sort}
                          onToggle={(k) => {
                            setSort((cur) => toggleSortState(cur, k));
                            setPage(0);
                          }}
                        />
                        <SortableHeader
                          columnKey="formula"
                          label="Formula summary"
                          sort={sort}
                          onToggle={(k) => {
                            setSort((cur) => toggleSortState(cur, k));
                            setPage(0);
                          }}
                        />
                        <SortableHeader
                          columnKey="alignment"
                          label={alignmentHeader}
                          tip="Counts of enabled harnesses per alignment state against the canonical formula."
                          tipAlign="right"
                          sort={sort}
                          onToggle={(k) => {
                            setSort((cur) => toggleSortState(cur, k));
                            setPage(0);
                          }}
                        />
                      </tr>
                    </thead>
                    <tbody>
                      {pageRows.map((def) => {
                        const supportRows =
                          supportBySignal.get(def.signal) ?? [];
                        const isOpen = expanded.has(def.signal);
                        const isSelected = selectedSignal === def.signal;
                        return (
                          <Fragment key={def.signal}>
                            <tr
                              className={
                                isOpen ? "gl-row is-expanded" : "gl-row"
                              }
                            >
                              <td>
                                <span id={def.signal} className="gl-term-cell">
                                  <button
                                    type="button"
                                    className="spark-expand-btn"
                                    aria-expanded={isOpen}
                                    aria-label={
                                      isOpen
                                        ? `Hide details for ${def.title}`
                                        : `Show details for ${def.title}`
                                    }
                                    onClick={() => toggleExpanded(def.signal)}
                                  >
                                    <ExpandChevronIcon open={isOpen} />
                                  </button>
                                  <span className="gl-term-title">
                                    {def.title}
                                  </span>
                                </span>
                              </td>
                              <td>
                                <ThemeCellLink theme={def.view} />
                              </td>
                              <td className="gl-cell-nowrap">
                                {humanizeUnit(def.unit)}
                              </td>
                              <td className="gl-cell-nowrap">
                                {def.scope === "harness"
                                  ? "Per harness"
                                  : "System"}
                              </td>
                              <td className="gl-cell-summary">
                                {summarizeFormula(def.formula, def.signal)}
                              </td>
                              <td>
                                <span className="gl-align-cell">
                                  <AlignmentSummaryChips
                                    scope={def.scope}
                                    supportRows={supportRows}
                                  />
                                  <button
                                    type="button"
                                    className="gl-lineage-btn"
                                    aria-pressed={isSelected}
                                    aria-label={
                                      isSelected
                                        ? `Hide provenance for ${def.title}`
                                        : `Inspect provenance for ${def.title}`
                                    }
                                    onClick={() => onSelectLineage(def.signal)}
                                  >
                                    Lineage
                                  </button>
                                </span>
                              </td>
                            </tr>
                            {isOpen && (
                              <tr className="gl-drawer-row">
                                <td className="gl-drawer-cell" colSpan={6}>
                                  <SignalDetailDrawer
                                    def={def}
                                    supportRows={supportRows}
                                    isSelected={isSelected}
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

                {(totalPages > 1 ||
                  openableViewFilter(viewFilter) !== null) && (
                  <div className="gl-table-foot">
                    <span>
                      Showing {fmtCount(startIdx + 1)}–
                      {fmtCount(startIdx + pageRows.length)} of{" "}
                      {plural(sorted.length, "signal")}
                    </span>
                    <div className="gl-pager">
                      {openableViewFilter(viewFilter) !== null && (
                        <GlossaryViewLink
                          className="gl-inline-link"
                          view={openableViewFilter(viewFilter)!}
                        >
                          Open {viewDisplayName(viewFilter)} →
                        </GlossaryViewLink>
                      )}
                      {totalPages > 1 && (
                        <>
                          <button
                            type="button"
                            className="gl-pager-btn"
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
                            className="gl-pager-btn"
                            disabled={safePage >= totalPages - 1}
                            onClick={() =>
                              setPage((p) => Math.min(totalPages - 1, p + 1))
                            }
                          >
                            Next
                          </button>
                        </>
                      )}
                    </div>
                  </div>
                )}
              </>
            )}
          </div>
        </article>
      </section>
    </div>
  );
}

function sortConceptsList(
  concepts: readonly ConceptTerm[],
  sort: SortState,
): ConceptTerm[] {
  const base = [...concepts];
  if (!sort) return base;
  const dir = sort.descending ? -1 : 1;
  return base.toSorted((a, b) => {
    let cmp = 0;
    if (sort.key === "title") cmp = a.title.localeCompare(b.title);
    else if (sort.key === "theme")
      cmp =
        viewOrderRank(a.theme) - viewOrderRank(b.theme) ||
        a.title.localeCompare(b.title);
    else if (sort.key === "summary")
      cmp = a.shortSummary.localeCompare(b.shortSummary);
    return cmp * dir;
  });
}

function ConceptsTablePanel({
  concepts,
  metrics,
  onClearFilters,
}: {
  concepts: readonly ConceptTerm[];
  metrics: SummaryMetrics;
  onClearFilters: () => void;
}) {
  const [sort, setSort] = useState<SortState>(null);
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(new Set());
  const ordered = useMemo(
    () => sortConceptsList(concepts, sort),
    [concepts, sort],
  );
  const toggleExpanded = (id: string) => {
    setExpanded((cur) => {
      const next = new Set(cur);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const showTrendThresholds = concepts.some(
    (concept) => concept.id === "term-longitudinal-trends",
  );

  return (
    <div
      id="glossary-tabpanel-concepts"
      role="tabpanel"
      aria-labelledby="glossary-tab-concepts"
      className="section-tabpanel"
    >
      <section className="view-section" data-zone="lookup" data-q="Q30">
        <article
          className="panel"
          data-span={12}
          data-zone="lookup"
          data-q="Q30"
        >
          <header className="panel-head">
            <div className="gl-panel-head-title">
              <HoverTip
                align="left"
                underline
                tip="Core Facts v2 domain concepts, state hierarchies, and hygiene filters shared across every dashboard view. Expand any row for full definitions and value lists."
              >
                <h3 tabIndex={0}>Core concepts</h3>
              </HoverTip>
            </div>
            <div className="panel-head-actions">
              <InfoPopover
                icon="chart"
                heading="How to read core concepts"
                label="How to read core concepts"
              >
                <div className="info-extra">{CONCEPTS_GUIDE}</div>
              </InfoPopover>
              <InfoPopover
                icon="data"
                heading="About this registry"
                label="About this registry"
              >
                <div className="info-extra">
                  {buildRegistryDataInfo(metrics)}
                </div>
              </InfoPopover>
            </div>
          </header>

          <div className="panel-body">
            {ordered.length === 0 ? (
              <div className="gl-empty">
                <p>No core concepts belong to the selected view.</p>
                <button
                  type="button"
                  className="gl-pager-btn"
                  onClick={onClearFilters}
                >
                  Clear filters
                </button>
              </div>
            ) : (
              <div
                className="gl-table-wrap"
                tabIndex={0}
                role="region"
                aria-label="Core Facts concepts"
              >
                <table className="gl-table">
                  <thead>
                    <tr>
                      <SortableHeader
                        columnKey="title"
                        label="Concept"
                        sort={sort}
                        onToggle={(k) =>
                          setSort((cur) => toggleSortState(cur, k))
                        }
                      />
                      <SortableHeader
                        columnKey="theme"
                        label="Theme"
                        tip="Primary dashboard view where this concept applies."
                        sort={sort}
                        onToggle={(k) =>
                          setSort((cur) => toggleSortState(cur, k))
                        }
                      />
                      <SortableHeader
                        columnKey="summary"
                        label="Summary"
                        sort={sort}
                        onToggle={(k) =>
                          setSort((cur) => toggleSortState(cur, k))
                        }
                      />
                    </tr>
                  </thead>
                  <tbody>
                    {ordered.map((concept) => {
                      const isOpen = expanded.has(concept.id);
                      const viewTitle = viewDisplayName(concept.theme);
                      return (
                        <Fragment key={concept.id}>
                          <tr
                            className={isOpen ? "gl-row is-expanded" : "gl-row"}
                          >
                            <td>
                              <span id={concept.id} className="gl-term-cell">
                                <button
                                  type="button"
                                  className="spark-expand-btn"
                                  aria-expanded={isOpen}
                                  aria-label={
                                    isOpen
                                      ? `Hide definition for ${concept.title}`
                                      : `Show definition for ${concept.title}`
                                  }
                                  onClick={() => toggleExpanded(concept.id)}
                                >
                                  <ExpandChevronIcon open={isOpen} />
                                </button>
                                <span className="gl-term-title">
                                  {concept.title}
                                </span>
                              </span>
                            </td>
                            <td>
                              <ThemeCellLink theme={concept.theme} />
                            </td>
                            <td className="gl-cell-summary">
                              {concept.shortSummary}
                            </td>
                          </tr>
                          {isOpen && (
                            <tr className="gl-drawer-row">
                              <td className="gl-drawer-cell" colSpan={3}>
                                <div className="gl-drawer">
                                  <dl className="gl-drawer-dl">
                                    <dt>Definition</dt>
                                    <dd>{concept.summary}</dd>
                                    <dt>Scope &amp; values</dt>
                                    <dd>{concept.detail}</dd>
                                  </dl>
                                  <div className="gl-drawer-actions">
                                    <GlossaryViewLink
                                      className="gl-inline-link"
                                      view={concept.theme}
                                    >
                                      Open {viewTitle} →
                                    </GlossaryViewLink>
                                  </div>
                                </div>
                              </td>
                            </tr>
                          )}
                        </Fragment>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </article>

        {showTrendThresholds && (
          <article
            id="trend-thresholds"
            className="panel"
            data-span={12}
            data-zone="lookup"
            data-q="Q30"
          >
            <header className="panel-head">
              <div className="gl-panel-head-title">
                <HoverTip
                  align="left"
                  underline
                  tip="Exact thresholds enforced by the longitudinal trend classifier when assigning Resolved, Improving, Stable, Worsening, Episodic spike, and Insufficient history badges."
                >
                  <h3 tabIndex={0}>Trend classification thresholds</h3>
                </HoverTip>
              </div>
            </header>
            <div className="panel-body">
              <dl className="gl-drawer-dl">
                {TREND_THRESHOLD_RULES.map((rule) => (
                  <Fragment key={rule.label}>
                    <dt>{rule.label}</dt>
                    <dd>{rule.detail}</dd>
                  </Fragment>
                ))}
              </dl>
            </div>
          </article>
        )}
      </section>
    </div>
  );
}

function ExcludedTablePanel({
  exclusions,
  metrics,
  onClearFilters,
}: {
  exclusions: readonly SignalExclusion[];
  metrics: SummaryMetrics;
  onClearFilters: () => void;
}) {
  const [sort, setSort] = useState<SortState>(null);
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(new Set());

  const ordered = useMemo(() => {
    const base = [...exclusions];
    if (!sort) return base;
    const dir = sort.descending ? -1 : 1;
    return base.toSorted((a, b) => {
      let cmp = 0;
      if (sort.key === "title") cmp = a.title.localeCompare(b.title);
      else if (sort.key === "theme")
        cmp = viewOrderRank(a.view) - viewOrderRank(b.view);
      else if (sort.key === "reason")
        cmp = summarizeExclusionReason(a).localeCompare(
          summarizeExclusionReason(b),
        );
      return cmp * dir;
    });
  }, [exclusions, sort]);

  const toggleExpanded = (id: string) => {
    setExpanded((cur) => {
      const next = new Set(cur);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  return (
    <div
      id="glossary-tabpanel-excluded"
      role="tabpanel"
      aria-labelledby="glossary-tab-excluded"
      className="section-tabpanel"
    >
      <section className="view-section" data-zone="lookup" data-q="Q30">
        <article
          className="panel"
          data-span={12}
          data-zone="lookup"
          data-q="Q30"
        >
          <header className="panel-head">
            <div className="gl-panel-head-title">
              <HoverTip
                align="left"
                underline
                tip="Signals intentionally omitted across all enabled harnesses so synthetic probes or self-selected surveys never distort quality baselines."
              >
                <h3 tabIndex={0}>Excluded signals</h3>
              </HoverTip>
            </div>
            <div className="panel-head-actions">
              <InfoPopover
                icon="chart"
                heading="How to read excluded signals"
                label="How to read excluded signals"
              >
                <div className="info-extra">{EXCLUDED_GUIDE}</div>
              </InfoPopover>
              <InfoPopover
                icon="data"
                heading="About this registry"
                label="About this registry"
              >
                <div className="info-extra">
                  {buildRegistryDataInfo(metrics)}
                </div>
              </InfoPopover>
            </div>
          </header>

          <div className="panel-body">
            <p className="gl-excluded-intro">
              Globally excluded signals are never collected for any harness
              (synthetic probes or self-selected surveys). Per-harness omissions
              (Not applicable / Not emitted) appear in Signal definitions and
              the Coverage grid.
            </p>
            {ordered.length === 0 ? (
              <div className="gl-empty">
                <p>No excluded signals belong to the selected view.</p>
                <button
                  type="button"
                  className="gl-pager-btn"
                  onClick={onClearFilters}
                >
                  Clear filters
                </button>
              </div>
            ) : (
              <div
                className="gl-table-wrap"
                tabIndex={0}
                role="region"
                aria-label="Excluded signals"
              >
                <table className="gl-table">
                  <thead>
                    <tr>
                      <SortableHeader
                        columnKey="title"
                        label="Signal"
                        sort={sort}
                        onToggle={(k) =>
                          setSort((cur) => toggleSortState(cur, k))
                        }
                      />
                      <SortableHeader
                        columnKey="theme"
                        label="Theme"
                        tip="Dashboard view this excluded signal would otherwise affect."
                        sort={sort}
                        onToggle={(k) =>
                          setSort((cur) => toggleSortState(cur, k))
                        }
                      />
                      <SortableHeader
                        columnKey="reason"
                        label="Exclusion summary"
                        sort={sort}
                        onToggle={(k) =>
                          setSort((cur) => toggleSortState(cur, k))
                        }
                      />
                    </tr>
                  </thead>
                  <tbody>
                    {ordered.map((entry) => {
                      const theme: ViewId = (
                        VIEW_IDS as readonly string[]
                      ).includes(entry.view)
                        ? (entry.view as ViewId)
                        : "pipeline";
                      const isOpen = expanded.has(entry.signal);
                      return (
                        <Fragment key={entry.signal}>
                          <tr
                            className={isOpen ? "gl-row is-expanded" : "gl-row"}
                          >
                            <td>
                              <span className="gl-term-cell">
                                <button
                                  type="button"
                                  className="spark-expand-btn"
                                  aria-expanded={isOpen}
                                  aria-label={
                                    isOpen
                                      ? `Hide exclusion rationale for ${entry.title}`
                                      : `Show exclusion rationale for ${entry.title}`
                                  }
                                  onClick={() => toggleExpanded(entry.signal)}
                                >
                                  <ExpandChevronIcon open={isOpen} />
                                </button>
                                <span className="gl-term-title">
                                  {entry.title}
                                </span>
                              </span>
                            </td>
                            <td>
                              <ThemeCellLink theme={theme} />
                            </td>
                            <td className="gl-cell-summary">
                              {summarizeExclusionReason(entry)}
                            </td>
                          </tr>
                          {isOpen && (
                            <tr className="gl-drawer-row">
                              <td className="gl-drawer-cell" colSpan={3}>
                                <div className="gl-drawer">
                                  <dl className="gl-drawer-dl">
                                    <dt>Exclusion rationale</dt>
                                    <dd>
                                      {humanizeRegistryText(entry.reason)}
                                    </dd>
                                    <dt>Omitted across</dt>
                                    <dd>
                                      {humanizeRegistryText(entry.missing)}
                                    </dd>
                                  </dl>
                                </div>
                              </td>
                            </tr>
                          )}
                        </Fragment>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </article>
      </section>
    </div>
  );
}

function SearchResultDrawer({
  item,
  supportBySignal,
  selectedSignal,
}: {
  item: SearchMatchItem;
  supportBySignal: Map<string, SignalSupport[]>;
  selectedSignal: string | null;
}): ReactNode {
  if (item.signalDef) {
    return (
      <SignalDetailDrawer
        def={item.signalDef}
        supportRows={supportBySignal.get(item.signalDef.signal) ?? []}
        isSelected={selectedSignal === item.signalDef.signal}
      />
    );
  }
  if (item.concept) {
    return (
      <div className="gl-drawer">
        <dl className="gl-drawer-dl">
          <dt>Definition</dt>
          <dd>{item.concept.summary}</dd>
          <dt>Scope &amp; values</dt>
          <dd>{item.concept.detail}</dd>
        </dl>
      </div>
    );
  }
  if (item.exclusion) {
    return (
      <div className="gl-drawer">
        <dl className="gl-drawer-dl">
          <dt>Exclusion rationale</dt>
          <dd>{humanizeRegistryText(item.exclusion.reason)}</dd>
          <dt>Omitted across</dt>
          <dd>{humanizeRegistryText(item.exclusion.missing)}</dd>
        </dl>
      </div>
    );
  }
  return null;
}

const searchAlignmentScore = (
  item: SearchMatchItem,
  supportBySignal: Map<string, SignalSupport[]>,
): number =>
  item.signalDef
    ? alignmentSortScore(
        item.signalDef,
        supportBySignal.get(item.signalDef.signal) ?? [],
      )
    : -2;

function compareSearchItems(
  a: SearchMatchItem,
  b: SearchMatchItem,
  key: string,
  supportBySignal: Map<string, SignalSupport[]>,
): number {
  if (key === "title") return a.title.localeCompare(b.title);
  if (key === "theme") {
    return (
      viewOrderRank(a.theme) - viewOrderRank(b.theme) ||
      a.title.localeCompare(b.title)
    );
  }
  if (key === "kind") return a.kind.localeCompare(b.kind);
  if (key === "summary") return a.summary.localeCompare(b.summary);
  if (key === "alignment") {
    return (
      searchAlignmentScore(a, supportBySignal) -
      searchAlignmentScore(b, supportBySignal)
    );
  }
  return 0;
}

function sortSearchResults(
  items: SearchMatchItem[],
  supportBySignal: Map<string, SignalSupport[]>,
  sort: SortState,
): SearchMatchItem[] {
  if (!sort) return items;
  const dir = sort.descending ? -1 : 1;
  return items.toSorted(
    (a, b) => compareSearchItems(a, b, sort.key, supportBySignal) * dir,
  );
}

function SearchResultsPanel({
  query,
  results,
  alignmentFilter,
  supportBySignal,
  selectedSignal,
  metrics,
  onAlignmentChange,
  onSelectLineage,
  onClear,
}: {
  query: string;
  results: SearchMatchItem[];
  alignmentFilter: string;
  supportBySignal: Map<string, SignalSupport[]>;
  selectedSignal: string | null;
  metrics: SummaryMetrics;
  onAlignmentChange: (val: string) => void;
  onSelectLineage: (signalKey: string) => void;
  onClear: () => void;
}) {
  const [sort, setSort] = useState<SortState>(null);
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(new Set());
  const sorted = useMemo(
    () => sortSearchResults(results, supportBySignal, sort),
    [results, supportBySignal, sort],
  );
  const visible = sorted.slice(0, 50);
  const visibleSignals = useMemo(
    () =>
      visible
        .map((item) => item.signalDef)
        .filter((d): d is SignalDefinition => d !== undefined),
    [visible],
  );
  const searchKeyItems = useMemo(
    () =>
      presentAlignmentKeys(visibleSignals, supportBySignal).map((key) => ({
        glyph: ALIGNMENT_SPEC[key].glyph,
        swatch: ALIGNMENT_SPEC[key].swatch,
        label: ALIGNMENT_SPEC[key].keyLabel,
      })),
    [visibleSignals, supportBySignal],
  );
  const alignmentHeader =
    metrics.enabledHarnesses > 0
      ? `Alignment (${fmtCount(metrics.enabledHarnesses)} harnesses)`
      : "Alignment";

  const toggleExpanded = (id: string) => {
    setExpanded((cur) => {
      const next = new Set(cur);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const signalCount = results.filter((r) => r.kind === "Signal").length;
  const conceptCount = results.filter((r) => r.kind === "Concept").length;
  const excludedCount = results.filter((r) => r.kind === "Excluded").length;

  return (
    <section className="view-section" data-zone="lookup" data-q="Q30">
      <article className="panel" data-span={12} data-zone="lookup" data-q="Q30">
        <header className="panel-head">
          <div className="gl-panel-head-title">
            <HoverTip
              align="left"
              underline
              tip="Ranked instant matches across core concepts, active signals, and excluded signals. Exact and prefix title matches always appear ahead of body or route mentions."
            >
              <h3 tabIndex={0}>Search results ({fmtCount(results.length)})</h3>
            </HoverTip>
            <span className="gl-search-breakdown">
              {fmtCount(signalCount)} signals · {fmtCount(conceptCount)}{" "}
              concepts · {fmtCount(excludedCount)} excluded
            </span>
          </div>
          <div className="panel-head-actions">
            {alignmentFilter !== "" && (
              <select
                className="gl-panel-select"
                aria-label="Filter search results by alignment"
                value={alignmentFilter}
                onChange={(event) => onAlignmentChange(event.target.value)}
              >
                <option value="">All alignments</option>
                {ALIGNMENT_ORDER.map((key) => (
                  <option key={key} value={key}>
                    {ALIGNMENT_SPEC[key].shortLabel}
                  </option>
                ))}
              </select>
            )}
            <InfoPopover
              icon="chart"
              heading="How search ranking works"
              label="How search ranking works"
            >
              <div className="info-extra">{SEARCH_GUIDE}</div>
            </InfoPopover>
            <InfoPopover
              icon="data"
              heading="About this registry"
              label="About this registry"
            >
              <div className="info-extra">{buildRegistryDataInfo(metrics)}</div>
            </InfoPopover>
          </div>
        </header>

        <div className="panel-body">
          {searchKeyItems.length > 0 && <KeyStrip items={searchKeyItems} />}
          {visible.length === 0 ? (
            <div className="gl-empty">
              <p>
                No concepts, signals, or capture routes match &ldquo;
                {query.trim()}&rdquo;.
              </p>
              <button type="button" className="gl-pager-btn" onClick={onClear}>
                Clear search
              </button>
            </div>
          ) : (
            <>
              <div
                className="gl-table-wrap"
                tabIndex={0}
                role="region"
                aria-label="Glossary search results"
              >
                <table className="gl-table">
                  <thead>
                    <tr>
                      <SortableHeader
                        columnKey="title"
                        label="Term"
                        sort={sort}
                        onToggle={(k) =>
                          setSort((cur) => toggleSortState(cur, k))
                        }
                      />
                      <SortableHeader
                        columnKey="theme"
                        label="Theme"
                        tip="Dashboard view where this term is used."
                        sort={sort}
                        onToggle={(k) =>
                          setSort((cur) => toggleSortState(cur, k))
                        }
                      />
                      <SortableHeader
                        columnKey="kind"
                        label="Category"
                        sort={sort}
                        onToggle={(k) =>
                          setSort((cur) => toggleSortState(cur, k))
                        }
                      />
                      <SortableHeader
                        columnKey="summary"
                        label="Summary & match context"
                        sort={sort}
                        onToggle={(k) =>
                          setSort((cur) => toggleSortState(cur, k))
                        }
                      />
                      <SortableHeader
                        columnKey="alignment"
                        label={alignmentHeader}
                        tip="Counts of enabled harnesses per alignment state against the canonical formula."
                        tipAlign="right"
                        sort={sort}
                        onToggle={(k) =>
                          setSort((cur) => toggleSortState(cur, k))
                        }
                      />
                    </tr>
                  </thead>
                  <tbody>
                    {visible.map((item) => {
                      const isOpen = expanded.has(item.id);
                      const def = item.signalDef;
                      const isSelected = def
                        ? selectedSignal === def.signal
                        : false;
                      return (
                        <Fragment key={item.id}>
                          <tr
                            className={isOpen ? "gl-row is-expanded" : "gl-row"}
                          >
                            <td>
                              <span className="gl-term-cell">
                                <button
                                  type="button"
                                  className="spark-expand-btn"
                                  aria-expanded={isOpen}
                                  aria-label={
                                    isOpen
                                      ? `Hide details for ${item.title}`
                                      : `Show details for ${item.title}`
                                  }
                                  onClick={() => toggleExpanded(item.id)}
                                >
                                  <ExpandChevronIcon open={isOpen} />
                                </button>
                                <span className="gl-term-title">
                                  <HighlightedText
                                    text={item.title}
                                    query={query}
                                  />
                                </span>
                              </span>
                            </td>
                            <td>
                              <ThemeCellLink theme={item.theme} />
                            </td>
                            <td className="gl-cell-nowrap gl-kind-text">
                              {item.kind}
                            </td>
                            <td className="gl-cell-summary">
                              <span>
                                <HighlightedText
                                  text={item.summary}
                                  query={query}
                                />
                              </span>
                              {item.matchLabel && item.matchSnippet && (
                                <span className="gl-snippet">
                                  <strong>{item.matchLabel}:</strong>{" "}
                                  <HighlightedText
                                    text={item.matchSnippet}
                                    query={query}
                                  />
                                </span>
                              )}
                            </td>
                            <td>
                              {def ? (
                                <span className="gl-align-cell">
                                  <AlignmentSummaryChips
                                    scope={def.scope}
                                    supportRows={
                                      supportBySignal.get(def.signal) ?? []
                                    }
                                  />
                                  <button
                                    type="button"
                                    className="gl-lineage-btn"
                                    aria-pressed={isSelected}
                                    aria-label={
                                      isSelected
                                        ? `Hide provenance for ${def.title}`
                                        : `Inspect provenance for ${def.title}`
                                    }
                                    onClick={() => onSelectLineage(def.signal)}
                                  >
                                    Lineage
                                  </button>
                                </span>
                              ) : null}
                            </td>
                          </tr>
                          {isOpen && (
                            <tr className="gl-drawer-row">
                              <td className="gl-drawer-cell" colSpan={5}>
                                <SearchResultDrawer
                                  item={item}
                                  supportBySignal={supportBySignal}
                                  selectedSignal={selectedSignal}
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
              <div className="gl-table-foot">
                <span>
                  Showing 1–{fmtCount(visible.length)} of{" "}
                  {plural(results.length, "match", "matches")} ·{" "}
                  {sort ? `Sorted by ${sort.key}` : "Ranked by relevance"}
                  {alignmentFilter !== ""
                    ? " · Signals only (alignment filter)"
                    : ""}
                </span>
                {results.length > visible.length && (
                  <span>Refine search to narrow beyond top 50</span>
                )}
              </div>
            </>
          )}
        </div>
      </article>
    </section>
  );
}

function useConceptHashDeepLink(opts: {
  activeTab: GlossaryTab;
  setActiveTab: (tab: GlossaryTab) => void;
  setSearch: (q: string) => void;
  setViewFilter: (view: string) => void;
  renderVersion: number;
}) {
  const { activeTab, setActiveTab, setSearch, setViewFilter, renderVersion } =
    opts;
  const [hashAnchor, setHashAnchor] = useState<string | null>(() =>
    typeof window === "undefined"
      ? null
      : conceptAnchorId(window.location.hash),
  );
  const scrolledRef = useRef<string | null>(null);

  useEffect(() => {
    if (typeof window === "undefined") return;
    const onHashChange = () => {
      const target = conceptAnchorId(window.location.hash);
      scrolledRef.current = null;
      setHashAnchor(target);
      if (target) {
        setActiveTab("concepts");
        setSearch("");
        setViewFilter("");
      }
    };
    window.addEventListener("hashchange", onHashChange);
    return () => window.removeEventListener("hashchange", onHashChange);
  }, [setActiveTab, setSearch, setViewFilter]);

  useEffect(() => {
    if (typeof document === "undefined" || !hashAnchor) return;
    if (activeTab !== "concepts") {
      setActiveTab("concepts");
      return;
    }
    if (scrolledRef.current === hashAnchor) return;
    const frame = window.requestAnimationFrame(() => {
      const el = document.getElementById(hashAnchor);
      if (!el) return;
      scrolledRef.current = hashAnchor;
      el.scrollIntoView({ behavior: "auto", block: "start" });
    });
    return () => window.cancelAnimationFrame(frame);
  }, [activeTab, hashAnchor, renderVersion, setActiveTab]);
}

export function Glossary({
  registry,
  initialTab,
}: {
  registry: Registry;
  initialTab?: GlossaryTab;
}) {
  const init = useMemo(() => readGlossaryUrlState(initialTab), [initialTab]);
  const [activeTab, setActiveTab] = useState<GlossaryTab>(init.tab);
  const [search, setSearch] = useState<string>(init.q);
  const [viewFilter, setViewFilter] = useState<string>(init.view);
  const [alignmentFilter, setAlignmentFilter] = useState<string>(
    init.alignment,
  );
  const [selectedSignal, setSelectedSignal] = useState<string | null>(
    init.signal,
  );
  const [selectedHarness, setSelectedHarness] = useState<string>("");

  const enabledIds = useMemo(() => enabledHarnessSet(registry), [registry]);
  const supportBySignal = useMemo(
    () => buildSupportBySignal(registry.support, enabledIds),
    [registry.support, enabledIds],
  );
  const metrics = useMemo(() => computeSummaryMetrics(registry), [registry]);

  useEffect(() => {
    if (typeof window === "undefined") return;
    const onPopState = () => {
      const next = readGlossaryUrlState(initialTab);
      setActiveTab(next.tab);
      setSearch(next.q);
      setViewFilter(next.view);
      setAlignmentFilter(next.alignment);
      setSelectedSignal(next.signal);
    };
    window.addEventListener("popstate", onPopState);
    return () => window.removeEventListener("popstate", onPopState);
  }, [initialTab]);

  useEffect(() => {
    syncGlossaryUrlState({
      tab: activeTab,
      q: search,
      view: viewFilter,
      alignment: alignmentFilter,
      signal: selectedSignal,
    });
  }, [activeTab, search, viewFilter, alignmentFilter, selectedSignal]);

  const availableViews = useMemo(
    () =>
      VIEW_IDS.filter(
        (id) =>
          registry.signals.some((s) => s.view === id) ||
          CORE_CONCEPTS.some((c) => c.theme === id),
      ).map((id) => ({ id, title: viewDisplayName(id) })),
    [registry.signals],
  );

  const trimmedSearch = search.trim();
  const isSearching = trimmedSearch !== "";
  const hasAnyFilter =
    isSearching || viewFilter !== "" || alignmentFilter !== "";

  const filteredSignals = useMemo(
    () =>
      registry.signals.filter((def) => {
        if (viewFilter && def.view !== viewFilter) return false;
        if (!alignmentFilter) return true;
        if (def.scope !== "harness") return false;
        const rows = supportBySignal.get(def.signal) ?? [];
        return rows.some((r) => r.alignment === alignmentFilter);
      }),
    [registry.signals, supportBySignal, viewFilter, alignmentFilter],
  );

  const filteredConcepts = useMemo(
    () =>
      viewFilter
        ? CORE_CONCEPTS.filter((c) => c.theme === viewFilter)
        : CORE_CONCEPTS,
    [viewFilter],
  );

  const filteredExclusions = useMemo(
    () =>
      viewFilter
        ? registry.exclusions.filter((e) => e.view === viewFilter)
        : registry.exclusions,
    [registry.exclusions, viewFilter],
  );

  const searchResults = useMemo(
    () =>
      isSearching
        ? buildRankedSearchResults({
            registry,
            supportBySignal,
            query: trimmedSearch,
            viewFilter,
            alignmentFilter,
          })
        : [],
    [
      isSearching,
      registry,
      supportBySignal,
      trimmedSearch,
      viewFilter,
      alignmentFilter,
    ],
  );

  const handleSelectLineage = (signalKey: string) => {
    if (selectedSignal === signalKey) {
      setSelectedSignal(null);
      return;
    }
    setSelectedSignal(signalKey);
    const supportRows = supportBySignal.get(signalKey) ?? [];
    const preferred =
      supportRows.find((entry) => entry.alignment === "aligned") ??
      supportRows[0];
    setSelectedHarness(preferred?.harness ?? "");
    if (typeof document !== "undefined") {
      window.setTimeout(() => {
        document
          .getElementById("glossary-lineage")
          ?.scrollIntoView({ behavior: "smooth" });
      }, 0);
    }
  };

  const selectedDef = useMemo(
    () =>
      selectedSignal
        ? (registry.signals.find((s) => s.signal === selectedSignal) ?? null)
        : null,
    [registry.signals, selectedSignal],
  );
  const selectedSupportRows = useMemo(
    () => (selectedDef ? (supportBySignal.get(selectedDef.signal) ?? []) : []),
    [selectedDef, supportBySignal],
  );
  const activeSupport = useMemo(
    () =>
      selectedSupportRows.find((entry) => entry.harness === selectedHarness) ??
      selectedSupportRows[0] ??
      null,
    [selectedSupportRows, selectedHarness],
  );
  const activeRoute = useMemo(() => {
    if (!activeSupport?.route) return null;
    return (
      registry.routes.find(
        (candidate) =>
          candidate.route === activeSupport.route &&
          candidate.harness === activeSupport.harness,
      ) ?? null
    );
  }, [registry.routes, activeSupport]);

  const clearAllFilters = () => {
    setSearch("");
    setViewFilter("");
    setAlignmentFilter("");
  };

  useConceptHashDeepLink({
    activeTab,
    setActiveTab,
    setSearch,
    setViewFilter,
    renderVersion: filteredConcepts.length + registry.signals.length,
  });

  const handleSelectTab = (tab: GlossaryTab) => {
    setActiveTab(tab);
    if (isSearching) setSearch("");
  };

  return (
    <>
      <GlossarySummaryStrip metrics={metrics} />

      <GlossaryToolbar
        activeTab={activeTab}
        isSearching={isSearching}
        search={search}
        viewFilter={viewFilter}
        availableViews={availableViews}
        hasAnyFilter={hasAnyFilter}
        onSelectTab={handleSelectTab}
        onSearchChange={setSearch}
        onViewChange={setViewFilter}
        onClear={clearAllFilters}
      />

      {isSearching ? (
        <SearchResultsPanel
          query={trimmedSearch}
          results={searchResults}
          alignmentFilter={alignmentFilter}
          supportBySignal={supportBySignal}
          selectedSignal={selectedSignal}
          metrics={metrics}
          onAlignmentChange={setAlignmentFilter}
          onSelectLineage={handleSelectLineage}
          onClear={clearAllFilters}
        />
      ) : activeTab === "signals" ? (
        <SignalsTablePanel
          signals={filteredSignals}
          supportBySignal={supportBySignal}
          alignmentFilter={alignmentFilter}
          viewFilter={viewFilter}
          selectedSignal={selectedSignal}
          metrics={metrics}
          onAlignmentChange={setAlignmentFilter}
          onSelectLineage={handleSelectLineage}
          onClearFilters={clearAllFilters}
        />
      ) : activeTab === "concepts" ? (
        <ConceptsTablePanel
          concepts={filteredConcepts}
          metrics={metrics}
          onClearFilters={clearAllFilters}
        />
      ) : (
        <ExcludedTablePanel
          exclusions={filteredExclusions}
          metrics={metrics}
          onClearFilters={clearAllFilters}
        />
      )}

      {selectedDef !== null && (
        <SignalLineageSection
          selectedDef={selectedDef}
          selectedSupportRows={selectedSupportRows}
          activeSupport={activeSupport}
          activeRoute={activeRoute}
          onSelectHarness={setSelectedHarness}
          onClose={() => setSelectedSignal(null)}
        />
      )}
    </>
  );
}

export default Glossary;
