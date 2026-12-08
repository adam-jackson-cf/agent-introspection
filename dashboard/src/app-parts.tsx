import { Fragment, type ReactNode } from "react";
import {
  ACTIVITY_CATEGORIES,
  ACTIVITY_CATEGORY_CLASSES,
  ATTRIBUTED_BUCKET_CLASSES,
  DEFAULT_BUCKET_CLASS,
  isActivityCategory,
  UNBUCKETED_VIEWS,
  WINDOW_MODES,
  type ActivityCategory,
  type BucketClass,
  type BucketClassFilter,
  type FacetsResponse,
  type Filters,
  type Harness,
  type Registry,
  type SessionResponse,
  type SnapshotCoverage,
  type ViewId,
  type ViewPath,
  type ViewResponse,
  type WindowMode,
} from "./contracts";
import {
  HarnessSelector,
  InfoPopover,
  ViewContext,
  isPlainClick,
} from "./components";
import {
  clampFiltersForView,
  DEFAULT_DAYS,
  fromInput,
  lastDays,
  presetFor,
  presetsForView,
  toInput,
} from "./app-state";
import { DayRangeContext } from "./charts";
import { bucketClassLabel, fmtMs, shortTime, windowModeLabel } from "./format";
import {
  groupOf,
  NAV_STAGES,
  stageOfLocation,
  VIEWS,
  type Location,
} from "./routes";
import { Glossary } from "./views/Glossary";
import { Session } from "./views/Session";

export type Navigate = (path: string, next: Filters) => void;

function NavLink(props: {
  title: string;
  current: boolean;
  href: string;
  onOpen: () => void;
}) {
  const { title, current, href, onOpen } = props;
  return (
    <a
      className={`nav${current ? " active" : ""}`}
      href={href}
      aria-current={current ? "page" : undefined}
      onClick={(event) => {
        if (!isPlainClick(event)) return;
        event.preventDefault();
        onOpen();
      }}
    >
      <span>{title}</span>
    </a>
  );
}

export function StageNav(props: {
  location: Location;
  filters: Filters;
  viewHref: (id: ViewPath, next?: Filters) => string;
  navigate: Navigate;
}) {
  const { location, filters, viewHref, navigate } = props;
  const activeStage = stageOfLocation(location);
  return (
    <nav className="stage-nav" aria-label="Diagnostic stages">
      {NAV_STAGES.map((stage) => {
        const current = stage.id === activeStage.id;
        const next = clampFiltersForView(filters, stage.defaultPath);
        const href = viewHref(stage.defaultPath, next);
        return (
          <a
            key={stage.id}
            className={`stage-tab${current ? " active" : ""}`}
            href={href}
            aria-current={current ? "page" : undefined}
            onClick={(event) => {
              if (!isPlainClick(event)) return;
              event.preventDefault();
              navigate(href, next);
            }}
          >
            {stage.title}
          </a>
        );
      })}
    </nav>
  );
}

export function ViewNav(props: {
  location: Location;
  filters: Filters;
  viewHref: (id: ViewPath, next?: Filters) => string;
  navigate: Navigate;
}) {
  const { location, filters, viewHref, navigate } = props;
  const activeStage = stageOfLocation(location);
  const current = location.kind === "view" ? location.view.id : null;
  const currentDetail =
    location.kind === "view" ? (location.detail?.id ?? null) : null;
  const stageViews = activeStage.views
    .map((id) => VIEWS.find((view) => view.id === id))
    .filter((view): view is (typeof VIEWS)[number] => view !== undefined);
  return (
    <div className="nav-group" role="group" aria-label={activeStage.title}>
      <div className="nav-group-title">{activeStage.title}</div>
      {stageViews.map((view) => {
        const next = clampFiltersForView(filters, view.id);
        const href = viewHref(view.id, next);
        return (
          <Fragment key={view.id}>
            <NavLink
              title={view.navTitle ?? view.title}
              current={current === view.id && currentDetail === null}
              href={href}
              onOpen={() => navigate(href, next)}
            />
            {(view.details ?? []).map((detail) => {
              const detailPath = `${view.id}/${detail.id}` as ViewPath;
              const detailNext = clampFiltersForView(filters, detailPath);
              const detailHref = viewHref(detailPath, detailNext);
              return (
                <NavLink
                  key={detailPath}
                  title={detail.title}
                  current={current === view.id && currentDetail === detail.id}
                  href={detailHref}
                  onOpen={() => navigate(detailHref, detailNext)}
                />
              );
            })}
          </Fragment>
        );
      })}
      {activeStage.includesGlossary && (
        <NavLink
          title="Glossary"
          current={location.kind === "glossary"}
          href={viewHref("glossary", clampFiltersForView(filters, "glossary"))}
          onOpen={() => {
            const next = clampFiltersForView(filters, "glossary");
            navigate(viewHref("glossary", next), next);
          }}
        />
      )}
    </div>
  );
}

export function Sidebar({ nav }: { nav: React.ReactNode }) {
  return (
    <aside className="sidebar" data-zone="nav">
      <div className="brand">
        <span className="mark" />
        Agent <span>introspection</span>
      </div>
      <nav aria-label="Views">{nav}</nav>
      <p className="note">
        Definitions, coverage, and ingestion health across enabled harnesses.
      </p>
    </aside>
  );
}

export function Topbar(props: {
  stageTitle: string;
  title: string;
  showBrand?: boolean;
  showMobileNav?: boolean;
  parent?: { title: string; href: string; onOpen: () => void } | undefined;
  stages: React.ReactNode;
  nav: React.ReactNode;
  onRefresh: () => void;
}) {
  const { parent, showMobileNav = true } = props;
  const showCrumb = props.stageTitle !== props.title || parent !== undefined;
  return (
    <>
      <header className="topbar" data-zone="nav">
        <div className="topbar-left">
          {props.showBrand && (
            <span className="brand brand-inline">
              <span className="mark" />
              Agent <span>introspection</span>
            </span>
          )}
          {props.stages}
        </div>
        <div className="topbar-right">
          {showCrumb && (
            <div className="crumb">
              {props.stageTitle} /{" "}
              {parent && (
                <>
                  <a
                    href={parent.href}
                    onClick={(event) => {
                      if (!isPlainClick(event)) return;
                      event.preventDefault();
                      parent.onOpen();
                    }}
                  >
                    {parent.title}
                  </a>{" "}
                  /{" "}
                </>
              )}
              <b>{props.title}</b>
            </div>
          )}
          <button className="refresh" onClick={props.onRefresh}>
            ↻ Refresh
          </button>
        </div>
      </header>
      {showMobileNav && (
        <nav className="mobile-nav" aria-label="Views" data-zone="nav">
          {props.nav}
        </nav>
      )}
    </>
  );
}

const headingQuestion = (location: Location) => {
  if (location.kind === "view")
    return location.detail?.question ?? location.view.question;
  if (location.kind === "glossary")
    return "What each signal asks, how it is computed, and how each harness produces it.";
  if (location.kind === "session")
    return "Tasks, usage, tool calls, and user signals for one session.";
  return `${window.location.pathname} is not a view.`;
};

function ViewLiveStatus({ response }: { response: ViewResponse }) {
  const { timings, asOf, elapsedMs, queriedAt } = response;
  return (
    <div className="live">
      <div className="live-summary" aria-live="polite">
        {asOf && (
          <span className={asOf.stale ? "as-of-stale" : undefined}>
            Data as of {shortTime(asOf.at)} UTC
            {asOf.stale ? " · stale" : ""}
            {asOf.historyStale ? " · history stale" : ""}
          </span>
        )}
        <span className="live-query">Query {fmtMs(elapsedMs)}</span>
      </div>
      <InfoPopover label="Query timing details">
        <div className="live-details">
          <p>
            Registry: {timings.registryMs} ms · Route counts:{" "}
            {timings.routeCountsMs} ms · SQL: {timings.sqlMs} ms · Queried{" "}
            {queriedAt.slice(11, 19)} UTC
          </p>
          {asOf?.stale && (
            <p className="as-of-stale">
              Freshness is older than the refresh schedule.
            </p>
          )}
          {asOf?.historyStale && (
            <p className="as-of-stale">
              Older history has not been refreshed recently.
            </p>
          )}
        </div>
      </InfoPopover>
    </div>
  );
}

function LiveStatus(props: {
  loading: boolean;
  elapsedSeconds: number;
  failure: string;
  viewResponse: ViewResponse | null;
  sessionResponse: SessionResponse | null;
}) {
  const { loading, elapsedSeconds, failure, viewResponse, sessionResponse } =
    props;
  if (loading) {
    return (
      <div className="live">
        <span aria-live="polite">Loading…</span>
        {elapsedSeconds > 0 && (
          <span aria-hidden="true" className="live-sep">
            {elapsedSeconds} s
          </span>
        )}
      </div>
    );
  }
  if (failure) {
    return (
      <div className="live">
        <span aria-live="polite">Query failed</span>
      </div>
    );
  }
  if (viewResponse) return <ViewLiveStatus response={viewResponse} />;
  if (sessionResponse) {
    return (
      <div className="live">
        <span aria-live="polite">
          Queried {shortTime(sessionResponse.queriedAt)} UTC
        </span>
      </div>
    );
  }
  return null;
}

export function PageHead(props: {
  location: Location;
  title: string;
  heading: React.RefObject<HTMLHeadingElement | null>;
  loading: boolean;
  elapsedSeconds: number;
  failure: string;
  viewResponse: ViewResponse | null;
  sessionResponse: SessionResponse | null;
  titleAction?: ReactNode;
}) {
  const { location, title, heading, loading, failure, viewResponse } = props;
  return (
    <div className="head" data-zone="header">
      <div className="head-main">
        <div className="eyebrow">
          {location.kind === "view"
            ? groupOf(location.view.id)
            : location.kind === "glossary"
              ? "Overview"
              : "Drill-down"}
        </div>
        <div className="head-title-row">
          <h1 ref={heading} tabIndex={-1}>
            {title}
          </h1>
          {props.titleAction && (
            <div className="head-action">{props.titleAction}</div>
          )}
        </div>
        <p>{headingQuestion(location)}</p>
      </div>
      <LiveStatus
        loading={loading}
        elapsedSeconds={props.elapsedSeconds}
        failure={failure}
        viewResponse={viewResponse}
        sessionResponse={props.sessionResponse}
      />
    </div>
  );
}

function CustomRange(props: {
  filters: Filters;
  change: (next: Filters) => void;
}) {
  const { filters, change } = props;
  return (
    <div className="custom-range">
      <input
        type="datetime-local"
        aria-label="Start (UTC)"
        value={toInput(filters.start)}
        onChange={(event) =>
          change({
            ...filters,
            start: fromInput(event.target.value, filters.start),
            range: undefined,
          })
        }
      />
      <input
        type="datetime-local"
        aria-label="End (UTC)"
        value={toInput(filters.end)}
        onChange={(event) =>
          change({
            ...filters,
            end: fromInput(event.target.value, filters.end),
            range: undefined,
          })
        }
      />
    </div>
  );
}

const matchesBucketClassFilter = (
  entryClass: BucketClass,
  filter: BucketClassFilter,
  includeUnattributed: boolean,
): boolean => {
  if (entryClass === "unattributed") {
    return includeUnattributed || filter === "unattributed";
  }
  if (filter === "" || filter === "all" || filter === "all_attributed") {
    return true;
  }
  if (isActivityCategory(filter)) {
    return ACTIVITY_CATEGORY_CLASSES[filter].includes(entryClass);
  }
  return entryClass === filter;
};

const categoryCount = (
  counts: Map<BucketClass, number>,
  category: ActivityCategory,
): number =>
  ACTIVITY_CATEGORY_CLASSES[category].reduce(
    (sum, cls) => sum + (counts.get(cls) ?? 0),
    0,
  );

function BucketClassSelect(props: {
  value: BucketClassFilter;
  facets: FacetsResponse;
  onChange: (value: BucketClassFilter) => void;
}) {
  const { value, facets, onChange } = props;
  const counts = new Map(
    facets.bucket_classes.map((entry) => [entry.bucket_class, entry.tasks]),
  );
  const hasCounts = facets.bucket_classes.length > 0;
  const attributedTotal = ATTRIBUTED_BUCKET_CLASSES.reduce(
    (sum, cls) => sum + (counts.get(cls) ?? 0),
    0,
  );
  return (
    <div className="filter">
      <label htmlFor="bucket-class">Category</label>
      <select
        id="bucket-class"
        value={value}
        onChange={(event) => onChange(event.target.value as BucketClassFilter)}
      >
        <optgroup label="Activity categories">
          {ACTIVITY_CATEGORIES.map((category) => (
            <option key={category} value={category}>
              {bucketClassLabel(category)}
              {hasCounts ? ` (${categoryCount(counts, category)})` : ""}
            </option>
          ))}
          <option value="all">
            {bucketClassLabel("all")}
            {hasCounts ? ` (${attributedTotal})` : ""}
          </option>
        </optgroup>
        <optgroup label="Specific classes">
          {ATTRIBUTED_BUCKET_CLASSES.map((cls) => {
            const count = counts.get(cls);
            return (
              <option key={cls} value={cls}>
                {bucketClassLabel(cls)}
                {count !== undefined ? ` (${count})` : ""}
              </option>
            );
          })}
        </optgroup>
      </select>
    </div>
  );
}

function UnattributedSelect(props: {
  value: boolean;
  onChange: (include: boolean) => void;
}) {
  return (
    <div className="filter">
      <label htmlFor="include-unattributed">Unattributed</label>
      <select
        id="include-unattributed"
        value={props.value ? "1" : "0"}
        onChange={(event) => props.onChange(event.target.value === "1")}
      >
        <option value="0">Excluded</option>
        <option value="1">Included</option>
      </select>
    </div>
  );
}

function ProjectBucketSelect(props: {
  value: string;
  bucketClass: BucketClassFilter;
  includeUnattributed: boolean;
  facets: FacetsResponse;
  onChange: (value: string) => void;
}) {
  const { value, bucketClass, includeUnattributed, facets, onChange } = props;
  const visible = facets.buckets.filter((entry) =>
    matchesBucketClassFilter(
      entry.bucket_class,
      bucketClass,
      includeUnattributed,
    ),
  );
  const hasCurrent =
    value !== "" && visible.some((entry) => entry.project_bucket === value);
  return (
    <div className="filter">
      <label htmlFor="project-bucket">Project bucket</label>
      <select
        id="project-bucket"
        value={value}
        onChange={(event) => onChange(event.target.value)}
      >
        <option value="">All buckets</option>
        {value !== "" && !hasCurrent && <option value={value}>{value}</option>}
        {visible.map((entry) => (
          <option key={entry.project_bucket} value={entry.project_bucket}>
            {entry.project_bucket}
          </option>
        ))}
      </select>
    </div>
  );
}

function WindowModeSelect(props: {
  value: WindowMode;
  onChange: (value: WindowMode) => void;
}) {
  return (
    <div className="filter">
      <label htmlFor="window-mode">Window mode</label>
      <select
        id="window-mode"
        value={props.value}
        onChange={(event) => props.onChange(event.target.value as WindowMode)}
      >
        {WINDOW_MODES.map((mode) => (
          <option key={mode} value={mode}>
            {windowModeLabel(mode)}
          </option>
        ))}
      </select>
    </div>
  );
}

export const viewCapabilities = (viewId: ViewId) => ({
  supportsWindowMode: viewId !== "pipeline",
  supportsBuckets: !UNBUCKETED_VIEWS.has(viewId),
});

const isBucketScopeDirty = (filters: Filters): boolean =>
  Boolean(filters.project_bucket) ||
  Boolean(filters.include_unattributed) ||
  (filters.bucket_class ?? DEFAULT_BUCKET_CLASS) !== DEFAULT_BUCKET_CLASS;

const isFilterBarDirty = (
  filters: Filters,
  custom: boolean,
  viewId: ViewId,
): boolean => {
  const caps = viewCapabilities(viewId);
  const modeDirty =
    caps.supportsWindowMode &&
    (filters.window_mode ?? "calendar") !== "calendar";
  return (
    filters.harness !== "" ||
    custom ||
    filters.range !== DEFAULT_DAYS ||
    modeDirty ||
    (caps.supportsBuckets && isBucketScopeDirty(filters))
  );
};

const bucketStillVisible = (
  facets: FacetsResponse,
  projectBucket: string,
  bucketClass: BucketClassFilter,
  includeUnattributed: boolean,
): boolean =>
  facets.buckets.some(
    (entry) =>
      entry.project_bucket === projectBucket &&
      matchesBucketClassFilter(
        entry.bucket_class,
        bucketClass,
        includeUnattributed,
      ),
  );

function BucketFilters(props: {
  bucketClass: BucketClassFilter;
  includeUnattributed: boolean;
  projectBucket: string;
  facets: FacetsResponse;
  onClassChange: (nextClass: BucketClassFilter) => void;
  onUnattributedChange: (include: boolean) => void;
  onBucketChange: (value: string) => void;
}) {
  return (
    <>
      <BucketClassSelect
        value={props.bucketClass}
        facets={props.facets}
        onChange={props.onClassChange}
      />
      <UnattributedSelect
        value={props.includeUnattributed}
        onChange={props.onUnattributedChange}
      />
      <ProjectBucketSelect
        value={props.projectBucket}
        bucketClass={props.bucketClass}
        includeUnattributed={props.includeUnattributed}
        facets={props.facets}
        onChange={props.onBucketChange}
      />
    </>
  );
}

function FilterActions(props: {
  isDirty: boolean;
  unbucketed: boolean;
  facetsError: string;
  harness: Filters["harness"];
  onClear: () => void;
}) {
  return (
    <div className="filter-actions">
      <button
        type="button"
        className="filter-clear"
        disabled={!props.isDirty}
        onClick={props.onClear}
      >
        Clear
      </button>
      {props.unbucketed && (
        <p className="scope" data-scope="unbucketed">
          All projects: this view is not filtered by bucket
        </p>
      )}
      {!props.unbucketed && props.facetsError && (
        <p className="scope" role="status" data-facets-error="1">
          {props.facetsError}
        </p>
      )}
      <InfoPopover label="About time range and harness filters">
        <p className="scope">
          Rolling N-day presets span N+1 inclusive UTC calendar dates including
          today (for example, Last 14 days covers 14d + today = 15 UTC dates).
        </p>
        <p className="scope">
          {props.harness === ""
            ? "All = the union of each enabled harness's rows for the same signal"
            : "One harness: signals not applicable to it say so, never zero"}
        </p>
      </InfoPopover>
    </div>
  );
}

export function FilterBar(props: {
  viewId?: ViewId;
  filters: Filters;
  harnesses: readonly Harness[];
  facets: FacetsResponse;
  facetsError?: string;
  custom: boolean;
  setCustom: (custom: boolean) => void;
  setRange: (days: number) => void;
  change: (next: Filters) => void;
}) {
  const {
    viewId = "overview",
    filters,
    harnesses,
    facets,
    facetsError = "",
    custom,
    setCustom,
    setRange,
    change,
  } = props;
  const presets = presetsForView(viewId);
  const caps = viewCapabilities(viewId);
  const bucketClass = filters.bucket_class ?? DEFAULT_BUCKET_CLASS;
  const includeUnattributed = Boolean(filters.include_unattributed);
  const projectBucket = filters.project_bucket ?? "";
  const handleClassChange = (nextClass: BucketClassFilter) => {
    const resolved = nextClass || DEFAULT_BUCKET_CLASS;
    const keepBucket = bucketStillVisible(
      facets,
      projectBucket,
      resolved,
      includeUnattributed,
    );
    change({
      ...filters,
      bucket_class: resolved,
      project_bucket: keepBucket ? filters.project_bucket : undefined,
    });
  };
  const handleUnattributedChange = (nextInclude: boolean) => {
    const keepBucket = bucketStillVisible(
      facets,
      projectBucket,
      bucketClass,
      nextInclude,
    );
    change({
      ...filters,
      include_unattributed: nextInclude,
      project_bucket: keepBucket ? filters.project_bucket : undefined,
    });
  };
  const windowMode = filters.window_mode ?? "calendar";
  const unbucketed = !caps.supportsBuckets;
  const isDirty = isFilterBarDirty(filters, custom, viewId);
  const rangeLabel = custom ? "Custom range" : presetFor(filters, presets);
  const handleClear = () => {
    setCustom(false);
    change({
      ...lastDays(DEFAULT_DAYS),
      range: DEFAULT_DAYS,
      harness: "",
      bucket_class: DEFAULT_BUCKET_CLASS,
      include_unattributed: false,
      window_mode: "calendar",
    });
  };
  return (
    <div className="filters" aria-label="Filters" data-zone="filters">
      <div className="filter">
        <label htmlFor="range">Time range · UTC</label>
        <select
          id="range"
          title="Rolling N-day presets span N+1 inclusive UTC calendar dates including today"
          value={rangeLabel}
          onChange={(event) => {
            const preset = presets[event.target.value];
            setCustom(preset === undefined);
            if (preset !== undefined) setRange(preset);
          }}
        >
          {[...Object.keys(presets), "Custom range"].map((label) => (
            <option key={label}>{label}</option>
          ))}
        </select>
        {rangeLabel === "Custom range" && (
          <CustomRange filters={filters} change={change} />
        )}
      </div>
      {caps.supportsWindowMode && (
        <WindowModeSelect
          value={windowMode}
          onChange={(nextMode) => change({ ...filters, window_mode: nextMode })}
        />
      )}
      <HarnessSelector
        value={filters.harness}
        harnesses={harnesses}
        onChange={(harness) => change({ ...filters, harness })}
      />
      {!unbucketed && (
        <BucketFilters
          bucketClass={bucketClass}
          includeUnattributed={includeUnattributed}
          projectBucket={projectBucket}
          facets={facets}
          onClassChange={handleClassChange}
          onUnattributedChange={handleUnattributedChange}
          onBucketChange={(value) =>
            change({ ...filters, project_bucket: value || undefined })
          }
        />
      )}
      <FilterActions
        isDirty={isDirty}
        unbucketed={unbucketed}
        facetsError={facetsError}
        harness={filters.harness}
        onClear={handleClear}
      />
    </div>
  );
}

export function Notices(props: {
  location: Location;
  failure: string;
  onRetry: () => void;
}) {
  return (
    <>
      {props.failure && (
        <div className="state-notice" role="alert">
          <div className="state-notice-row">
            <div>
              <b>Query failed. Try a shorter range or retry.</b>
              <span>{props.failure}</span>
            </div>
            <button className="refresh" onClick={props.onRetry}>
              Retry
            </button>
          </div>
        </div>
      )}
      {props.location.kind === "unknown" && (
        <div className="state-notice" role="alert">
          <b>Unknown view</b>
          <span>Select a view from the navigation.</span>
        </div>
      )}
    </>
  );
}

const canClearFiltersToRestore = (coverage: SnapshotCoverage): boolean =>
  coverage.canRestoreByClearingFilters === true ||
  (coverage.reason === "bucket_filter" &&
    coverage.canRestoreByClearingFilters !== false);

function coverageMessage(coverage: SnapshotCoverage): string {
  const since = coverage.horizonStart.slice(0, 10);
  const days = coverage.horizonDays;
  if (coverage.reason === "verification")
    return coverage.state === "unavailable"
      ? coverage.datasets.includes("policy_denials")
        ? `Verification diagnostics use the ${days}-day snapshot (from ${since}). The selected range ends before that horizon, so task verification metrics and policy denials are unavailable; rollup KPIs and daily trends remain available. Choose a range ending after ${since}, or open Overview or Cost for older history.`
        : `Verification diagnostics use the ${days}-day task_diagnostics_snapshot (from ${since}). The selected range ends before that horizon, so task verification metrics are unavailable; policy denials remain available. Choose a range ending after ${since}, or open Overview or Cost for older history.`
      : `Verification diagnostics cover ${since} onward only (${days}-day task_diagnostics_snapshot horizon); tasks earlier in the selected range are excluded.`;
  if (coverage.reason === "snapshot_horizon")
    return coverage.state === "unavailable"
      ? `Detailed tables (${coverage.datasets.join(", ")}) use the ${days}-day snapshot (from ${since}) and are unavailable for ranges ending before that horizon; rollup KPIs and daily trends remain available.`
      : `Detailed tables (${coverage.datasets.join(", ")}) cover ${since} onward only (${days}-day snapshot horizon); rollup KPIs and daily trends cover the full selected range.`;
  const restoreHint = canClearFiltersToRestore(coverage)
    ? " Clear the project or class filter for unfiltered history, or open Overview or Cost for bucket-scoped history."
    : "";
  if (coverage.state === "partial")
    return `Snapshot-backed data on this view covers ${since} onward only (${days}-day task_diagnostics_snapshot horizon); earlier activity in the selected range is excluded.${restoreHint}`;
  if (coverage.scope === "datasets")
    return `Snapshot-backed datasets (${coverage.datasets.join(", ")}) use the ${days}-day task_diagnostics_snapshot (from ${since}). The selected range ends before that horizon, so those panels are unavailable; other panels remain available.${restoreHint}`;
  return `Snapshot-backed data on this view uses the ${days}-day task_diagnostics_snapshot (from ${since}). The selected range ends before that horizon, so those metrics are unavailable.${restoreHint}`;
}

export function CoverageNotice({
  response,
}: {
  response: ViewResponse | null;
}) {
  if (!response?.coverage) return null;
  return (
    <p
      className="range-notice"
      role="status"
      data-coverage={response.coverage.state}
    >
      {coverageMessage(response.coverage)}
    </p>
  );
}

export function RangeNotice({ response }: { response: ViewResponse | null }) {
  if (
    !response ||
    response.coverage?.state === "unavailable" ||
    !Object.values(response.data).every((rows) => rows.length === 0)
  )
    return null;
  return (
    <p className="range-notice">
      No data for this view in the selected range or harness.
    </p>
  );
}

export function PartialNotice({ response }: { response: ViewResponse | null }) {
  const failed = Object.keys(response?.errors ?? {});
  if (failed.length === 0) return null;
  return (
    <p className="range-notice" role="status">
      {failed.length} of this view&apos;s datasets could not be loaded (
      {failed.join(", ")}). Panels built from them show the failure; the rest is
      unaffected.
    </p>
  );
}

export function LoadingSkeleton() {
  return (
    <div className="skeleton" role="status">
      <p className="skeleton-label">Loading the view…</p>
      <div className="skeleton-kpis">
        <i />
        <i />
        <i />
        <i />
      </div>
      <i className="skeleton-chart" />
      <i className="skeleton-table" />
    </div>
  );
}

const resolveResponseFilters = (
  viewResponse: ViewResponse,
  filters: Filters,
): Filters => {
  const sameWindow =
    viewResponse.filters.start === filters.start &&
    viewResponse.filters.end === filters.end;
  return {
    ...viewResponse.filters,
    ...(sameWindow && filters.range !== undefined
      ? { range: filters.range }
      : {}),
  };
};

export function PageBody(props: {
  location: Location;
  registry: Registry | null;
  filters: Filters;
  sessionHref: (harness: string, session: string) => string;
  viewHref: (id: ViewPath, next?: Filters) => string;
  navigate: Navigate;
  viewResponse: ViewResponse | null;
  sessionResponse: SessionResponse | null;
}) {
  const { location, registry, filters, sessionHref } = props;
  const { viewHref, navigate } = props;
  const { viewResponse, sessionResponse } = props;
  if (!registry) return null;
  if (location.kind === "view" && viewResponse) {
    const responseFilters = resolveResponseFilters(viewResponse, filters);
    return (
      <ViewContext.Provider
        value={{
          registry,
          contributions: viewResponse.contributions,
          errors: viewResponse.errors,
          filters: responseFilters,
          sessionHref,
          minRateN: viewResponse.thresholds.minRateN,
          viewHref,
          navigate,
          coverage: viewResponse.coverage,
          datasetStatus: viewResponse.datasetStatus,
        }}
      >
        <DayRangeContext.Provider value={responseFilters}>
          {location.detail ? (
            <location.detail.component data={viewResponse.data} />
          ) : (
            <location.view.component data={viewResponse.data} />
          )}
        </DayRangeContext.Provider>
      </ViewContext.Provider>
    );
  }
  if (location.kind === "glossary") return <Glossary registry={registry} />;
  if (location.kind === "session" && sessionResponse)
    return (
      <ViewContext.Provider
        value={{
          registry,
          contributions: {},
          filters,
          sessionHref,
          minRateN: 0,
          viewHref,
          navigate,
          errors: {},
        }}
      >
        <Session response={sessionResponse} />
      </ViewContext.Provider>
    );
  return null;
}
