import { Fragment, useEffect, useRef, useState, type ReactNode } from "react";
import {
  ACTIVITY_CATEGORIES,
  ACTIVITY_CATEGORY_CLASSES,
  ATTRIBUTED_BUCKET_CLASSES,
  DEFAULT_BUCKET_CLASS,
  isActivityCategory,
  isHarness,
  UNBUCKETED_VIEWS,
  WINDOW_MODES,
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
  displayHarnessLabel,
  HarnessSelector,
  HoverTip,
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
import { Glossary } from "./views/glossary";
import { Session, SessionMissingState } from "./views/session";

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
    <aside className="sidebar">
      <div className="sidebar-sticky">
        <nav aria-label="Views">{nav}</nav>
      </div>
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
  status?: ReactNode;
  onRefresh: () => void;
}) {
  const { parent, showMobileNav = true } = props;
  const showCrumb = props.stageTitle !== props.title || parent !== undefined;
  return (
    <>
      <header className="topbar" data-zone="nav">
        <div className="topbar-inner">
          <div className="topbar-left">
            <span
              className={
                props.showBrand
                  ? "brand brand-inline"
                  : "brand brand-inline brand-mobile-only"
              }
            >
              <span className="mark" />
              Agent <span>introspection</span>
            </span>
            <span className="topbar-sep" aria-hidden="true" />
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
            {props.status}
            <button className="refresh" onClick={props.onRefresh}>
              ↻ Refresh
            </button>
          </div>
        </div>
      </header>
      {showMobileNav && (
        <nav className="mobile-nav" aria-label="Views" data-zone="nav">
          <div className="mobile-nav-inner">{props.nav}</div>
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
  const details = (
    <div className="live-details">
      <dl className="live-dl">
        <div className="live-dl-row">
          <dt>Total</dt>
          <dd>{fmtMs(elapsedMs)}</dd>
        </div>
        <div className="live-dl-row">
          <dt>SQL</dt>
          <dd>{timings.sqlMs} ms</dd>
        </div>
        <div className="live-dl-row">
          <dt>Registry</dt>
          <dd>{timings.registryMs} ms</dd>
        </div>
        <div className="live-dl-row">
          <dt>Route counts</dt>
          <dd>{timings.routeCountsMs} ms</dd>
        </div>
        <div className="live-dl-row">
          <dt>Queried</dt>
          <dd>{queriedAt.slice(11, 19)} UTC</dd>
        </div>
      </dl>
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
  );
  return (
    <HoverTip align="right" tip={details}>
      <div className="live" tabIndex={0}>
        <div className="live-summary" aria-live="polite">
          {asOf ? (
            <span className={asOf.stale ? "as-of-stale" : undefined}>
              Data as of {shortTime(asOf.at)} UTC
              {asOf.stale ? " · stale" : ""}
              {asOf.historyStale ? " · history stale" : ""}
            </span>
          ) : (
            <span>Queried {shortTime(queriedAt)} UTC</span>
          )}
        </div>
      </div>
    </HoverTip>
  );
}

export function LiveStatus(props: {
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
  titleAction?: ReactNode;
}) {
  const { location, title, heading } = props;
  const eyebrow =
    location.kind === "view"
      ? groupOf(location.view.id)
      : location.kind === "glossary"
        ? "Overview"
        : "Drill-down";
  const showEyebrow = eyebrow !== title;
  return (
    <div className="head" data-zone="header">
      <div className="head-main">
        {showEyebrow && <div className="eyebrow">{eyebrow}</div>}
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

function BucketClassSelect(props: {
  value: BucketClassFilter;
  onChange: (value: BucketClassFilter) => void;
}) {
  const { value, onChange } = props;
  return (
    <div className="filter">
      <label htmlFor="bucket-class">
        <HoverTip
          align="right"
          underline
          tip="Group projects by work type (such as code generation vs docs) to keep baselines comparable."
        >
          Category
        </HoverTip>
      </label>
      <select
        id="bucket-class"
        value={value}
        onChange={(event) => onChange(event.target.value as BucketClassFilter)}
      >
        <optgroup label="Activity categories">
          {ACTIVITY_CATEGORIES.map((category) => (
            <option key={category} value={category}>
              {bucketClassLabel(category)}
            </option>
          ))}
          <option value="all">{bucketClassLabel("all")}</option>
        </optgroup>
        <optgroup label="Specific classes">
          {ATTRIBUTED_BUCKET_CLASSES.map((cls) => (
            <option key={cls} value={cls}>
              {bucketClassLabel(cls)}
            </option>
          ))}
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
      <label htmlFor="include-unattributed">
        <HoverTip
          align="right"
          underline
          tip="Include or exclude sessions that could not be matched to a specific repository or project."
        >
          Unattributed
        </HoverTip>
      </label>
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
  query?: string;
  onChange: (value: string) => void;
}) {
  const {
    value,
    bucketClass,
    includeUnattributed,
    facets,
    query = "",
    onChange,
  } = props;
  const needle = query.trim().toLowerCase();
  const visible = facets.buckets.filter(
    (entry) =>
      matchesBucketClassFilter(
        entry.bucket_class,
        bucketClass,
        includeUnattributed,
      ) &&
      (needle === "" || entry.project_bucket.toLowerCase().includes(needle)),
  );
  const hasCurrent =
    value !== "" && visible.some((entry) => entry.project_bucket === value);
  return (
    <div className="filter">
      <label htmlFor="project-bucket">
        <HoverTip
          align="right"
          underline
          tip="Focus all metrics and charts on a single repository or project bucket."
        >
          Project
        </HoverTip>
      </label>
      <select
        id="project-bucket"
        value={value}
        onChange={(event) => onChange(event.target.value)}
      >
        <option value="">All projects ({visible.length})</option>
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
      <label htmlFor="window-mode">
        <HoverTip
          align="right"
          underline
          tip="Compare fixed UTC calendar dates (14d vs prior 42d) or active coding days only."
        >
          Window mode
        </HoverTip>
      </label>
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
  projectQuery: string;
  onClassChange: (nextClass: BucketClassFilter) => void;
  onUnattributedChange: (include: boolean) => void;
  onBucketChange: (value: string) => void;
}) {
  return (
    <>
      <BucketClassSelect
        value={props.bucketClass}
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
        query={props.projectQuery}
        onChange={props.onBucketChange}
      />
    </>
  );
}

function FilterActions(props: {
  isDirty: boolean;
  unbucketed: boolean;
  facetsError: string;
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
          All projects: this view is not filtered by project
        </p>
      )}
      {!props.unbucketed && props.facetsError && (
        <p className="scope" role="status" data-facets-error="1">
          {props.facetsError}
        </p>
      )}
    </div>
  );
}

const rangeFilterTip = (harness: Filters["harness"]): string =>
  `Rolling N-day presets span N+1 inclusive UTC calendar dates including today (e.g. Last 14 days = 15 UTC dates). ${
    harness === ""
      ? "All harnesses combines rows across enabled harnesses."
      : "Filtered to one harness; unsupported signals note N/A."
  }`;

const SHORT_RANGE_LABEL: Record<string, string> = {
  "Last 24 hours": "24h",
  "Last 7 days": "7d",
  "Last 14 days": "14d",
  "Last 30 days": "30d",
  "Last 90 days": "90d",
  "Last 180 days": "180d",
  "All history": "All",
};

const QUICK_RANGE_KEYS = [
  "Last 7 days",
  "Last 14 days",
  "Last 30 days",
  "Last 90 days",
  "Last 180 days",
  "All history",
];

function countActiveNonDefaultFilters(
  filters: Filters,
  caps: ReturnType<typeof viewCapabilities>,
): number {
  let count = 0;
  if (filters.harness !== "") count += 1;
  if (
    caps.supportsWindowMode &&
    (filters.window_mode ?? "calendar") !== "calendar"
  )
    count += 1;
  if (caps.supportsBuckets) {
    if ((filters.bucket_class ?? DEFAULT_BUCKET_CLASS) !== DEFAULT_BUCKET_CLASS)
      count += 1;
    if (filters.include_unattributed) count += 1;
    if (filters.project_bucket) count += 1;
  }
  return count;
}

function buildScopeSummary(
  filters: Filters,
  facets: FacetsResponse,
  caps: ReturnType<typeof viewCapabilities>,
): string {
  const harnessPart =
    filters.harness === "" ? "" : displayHarnessLabel(filters.harness);
  if (!caps.supportsBuckets) {
    return harnessPart || "All harnesses";
  }
  const bucketClass = filters.bucket_class ?? DEFAULT_BUCKET_CLASS;
  const includeUnattributed = Boolean(filters.include_unattributed);
  const matching = facets.buckets.filter((entry) =>
    matchesBucketClassFilter(
      entry.bucket_class,
      bucketClass,
      includeUnattributed,
    ),
  );
  const projectPart = filters.project_bucket
    ? filters.project_bucket
    : matching.length > 0
      ? `${matching.length} in category`
      : "All projects";
  const parts = [bucketClassLabel(bucketClass), projectPart];
  if (harnessPart) parts.push(harnessPart);
  if (caps.supportsWindowMode && filters.window_mode === "active") {
    parts.push("Active days");
  }
  return parts.join(" · ");
}

function FilterIconSvg() {
  return (
    <svg
      width="14"
      height="14"
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M2.5 3.5H13.5L9.5 8.2V12.5L6.5 11V8.2L2.5 3.5Z" />
    </svg>
  );
}

function QuickRangePills({
  presets,
  rangeLabel,
  tip,
  onSelect,
}: {
  presets: Record<string, number>;
  rangeLabel: string;
  tip: string;
  onSelect: (days: number) => void;
}) {
  const keys = QUICK_RANGE_KEYS.filter((k) => k in presets);
  return (
    <div className="aa-range-group">
      <HoverTip align="left" tip={tip}>
        <div
          className="aa-segmented"
          role="group"
          aria-label="Time range (UTC)"
        >
          {keys.map((label) => {
            const active = rangeLabel === label;
            return (
              <button
                key={label}
                type="button"
                className={active ? "aa-seg-btn active" : "aa-seg-btn"}
                aria-pressed={active}
                title={label}
                onClick={() => onSelect(presets[label]!)}
              >
                {SHORT_RANGE_LABEL[label] ?? label}
              </button>
            );
          })}
        </div>
      </HoverTip>
    </div>
  );
}

function RangePresetSelect({
  presets,
  rangeLabel,
  filters,
  setCustom,
  setRange,
  change,
}: {
  presets: Record<string, number>;
  rangeLabel: string;
  filters: Filters;
  setCustom: (custom: boolean) => void;
  setRange: (days: number) => void;
  change: (next: Filters) => void;
}) {
  return (
    <div className="filter">
      <label htmlFor="range">
        <HoverTip align="left" underline tip={rangeFilterTip(filters.harness)}>
          Time range · UTC
        </HoverTip>
      </label>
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
  );
}

function usePopoverDismiss(
  open: boolean,
  ref: React.RefObject<HTMLDivElement | null>,
  onClose: () => void,
) {
  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: MouseEvent) => {
      if (!ref.current?.contains(event.target as Node)) onClose();
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    document.addEventListener("mousedown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("mousedown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [open, ref, onClose]);
}

function ScopeFilterPopover(props: {
  open: boolean;
  onClose: () => void;
  unbucketed: boolean;
  supportsWindowMode: boolean;
  isDirty: boolean;
  presets: Record<string, number>;
  rangeLabel: string;
  filters: Filters;
  harnesses: readonly Harness[];
  facets: FacetsResponse;
  projectQuery: string;
  onProjectQuery: (q: string) => void;
  setCustom: (custom: boolean) => void;
  setRange: (days: number) => void;
  change: (next: Filters) => void;
  onClassChange: (nextClass: BucketClassFilter) => void;
  onUnattributedChange: (include: boolean) => void;
  onClear: () => void;
}) {
  const bucketClass = props.filters.bucket_class ?? DEFAULT_BUCKET_CLASS;
  const includeUnattributed = Boolean(props.filters.include_unattributed);
  const projectBucket = props.filters.project_bucket ?? "";
  const windowMode = props.filters.window_mode ?? "calendar";
  return (
    <div
      className="aa-filter-popover"
      role="region"
      aria-label="Scope filters"
      hidden={!props.open}
    >
      <div className="aa-filter-grid">
        <RangePresetSelect
          presets={props.presets}
          rangeLabel={props.rangeLabel}
          filters={props.filters}
          setCustom={props.setCustom}
          setRange={props.setRange}
          change={props.change}
        />
        {props.supportsWindowMode && (
          <WindowModeSelect
            value={windowMode}
            onChange={(nextMode) =>
              props.change({ ...props.filters, window_mode: nextMode })
            }
          />
        )}
        <HarnessSelector
          value={props.filters.harness}
          harnesses={props.harnesses}
          onChange={(harness) => props.change({ ...props.filters, harness })}
        />
        {!props.unbucketed && (
          <BucketFilters
            bucketClass={bucketClass}
            includeUnattributed={includeUnattributed}
            projectBucket={projectBucket}
            facets={props.facets}
            projectQuery={props.projectQuery}
            onClassChange={props.onClassChange}
            onUnattributedChange={props.onUnattributedChange}
            onBucketChange={(value) =>
              props.change({
                ...props.filters,
                project_bucket: value || undefined,
              })
            }
          />
        )}
      </div>
      {!props.unbucketed && (
        <div className="aa-filter-search-wrap">
          <input
            type="search"
            className="aa-filter-search"
            placeholder="Filter project dropdown..."
            aria-label="Filter projects"
            value={props.projectQuery}
            onChange={(event) => props.onProjectQuery(event.target.value)}
          />
        </div>
      )}
      <div className="aa-filter-foot">
        <button
          type="button"
          className="aa-filter-reset"
          disabled={!props.isDirty}
          onClick={props.onClear}
        >
          Reset to default
        </button>
        <button
          type="button"
          className="aa-filter-done"
          onClick={props.onClose}
        >
          Done
        </button>
      </div>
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
  const [open, setOpen] = useState(false);
  const [projectQuery, setProjectQuery] = useState("");
  const popoverRef = useRef<HTMLDivElement>(null);
  usePopoverDismiss(open, popoverRef, () => setOpen(false));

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
  const unbucketed = !caps.supportsBuckets;
  const isDirty = isFilterBarDirty(filters, custom, viewId);
  const rangeLabel = custom ? "Custom range" : presetFor(filters, presets);
  const activeCount = countActiveNonDefaultFilters(filters, caps);
  const scopeSummary = buildScopeSummary(filters, facets, caps);
  const handleClear = () => {
    setCustom(false);
    setProjectQuery("");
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
    <div
      className="filters aa-filters"
      aria-label="Filters"
      data-zone="filters"
      ref={popoverRef}
    >
      <QuickRangePills
        presets={presets}
        rangeLabel={rangeLabel}
        tip={rangeFilterTip(filters.harness)}
        onSelect={(days) => {
          setCustom(false);
          setRange(days);
        }}
      />
      <div className="aa-filter-right">
        <FilterActions
          isDirty={isDirty}
          unbucketed={unbucketed}
          facetsError={facetsError}
          onClear={handleClear}
        />
        <div className="aa-filter-anchor">
          <button
            type="button"
            className={open ? "aa-filter-trigger open" : "aa-filter-trigger"}
            aria-expanded={open}
            aria-haspopup="dialog"
            onClick={() => setOpen((v) => !v)}
          >
            <FilterIconSvg />
            <span className="aa-filter-summary">{scopeSummary}</span>
            {activeCount > 0 && (
              <span className="aa-filter-badge">{activeCount}</span>
            )}
            <span className="aa-filter-caret" aria-hidden="true">
              ▾
            </span>
          </button>
          <ScopeFilterPopover
            open={open}
            onClose={() => setOpen(false)}
            unbucketed={unbucketed}
            supportsWindowMode={caps.supportsWindowMode}
            isDirty={isDirty}
            presets={presets}
            rangeLabel={rangeLabel}
            filters={filters}
            harnesses={harnesses}
            facets={facets}
            projectQuery={projectQuery}
            onProjectQuery={setProjectQuery}
            setCustom={setCustom}
            setRange={setRange}
            change={change}
            onClassChange={handleClassChange}
            onUnattributedChange={handleUnattributedChange}
            onClear={handleClear}
          />
        </div>
      </div>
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

const DATASET_LABELS: Record<string, string> = {
  cost_by_work_type: "Token volume by work type",
  cost_drivers: "Theme cost drivers",
  regimes: "Behavioral regimes",
  friction_targets: "Friction attribution",
  correction_kinds: "Correction kinds",
  handoff_and_specificity: "Handoff intent & specificity",
  tasks: "Recent tasks",
  policy_denials: "Policy denials",
  bypass_calls: "Gate bypass calls",
  abandoned_tasks: "Abandoned red-check tasks",
  verify_depth: "Verification depth",
  vcs_diff: "Post-edit VCS diff",
  verification_kinds: "Verification kinds",
  provider_latency: "Provider latency",
  provider_retries: "Provider retries",
  delegation_summary: "Subagent delegation",
  probe_summary: "Probe summary",
  uncached_sessions: "Uncached sessions",
  long_tail: "Long-tail sessions",
  by_tier_ttl: "Service tier & cache TTL",
  repeated_calls: "Repeated tool calls",
  error_categories: "Error categories",
  env_by_host: "Environment failures by host",
  mcp_servers: "MCP server reliability",
  instruction_loads: "Instruction loads",
};

function formatDatasetList(datasets: readonly string[]): string {
  return datasets
    .map((key) => DATASET_LABELS[key] ?? key.replaceAll("_", " "))
    .join(", ");
}

function coverageMessage(coverage: SnapshotCoverage): string {
  const since = coverage.horizonStart.slice(0, 10);
  const days = coverage.horizonDays;
  const datasetNames = formatDatasetList(coverage.datasets);
  if (coverage.reason === "verification")
    return coverage.state === "unavailable"
      ? coverage.datasets.includes("policy_denials")
        ? `Verification diagnostics use the ${days}-day live snapshot (from ${since}). The selected range ends before that horizon, so task verification metrics and policy denials are unavailable; rollup KPIs and daily trends remain available. Choose a range ending after ${since}, or open Overview or Cost for older history.`
        : `Verification diagnostics use the ${days}-day live snapshot (from ${since}). The selected range ends before that horizon, so task verification metrics are unavailable; policy denials remain available. Choose a range ending after ${since}, or open Overview or Cost for older history.`
      : `Verification diagnostics cover ${since} onward only (${days}-day live snapshot horizon); tasks earlier in the selected range are excluded.`;
  if (coverage.reason === "snapshot_horizon")
    return coverage.state === "unavailable"
      ? `Detailed tables (${datasetNames}) use the ${days}-day live snapshot (from ${since}) and are unavailable for ranges ending before that horizon; rollup KPIs and daily trends remain available.`
      : `Detailed tables (${datasetNames}) cover ${since} onward only (${days}-day live snapshot horizon); rollup KPIs and daily trends cover the full selected range.`;
  const restoreHint = canClearFiltersToRestore(coverage)
    ? " Clear the project or category filter for unfiltered history, or open Overview or Cost for project-scoped history."
    : "";
  if (coverage.state === "partial")
    return `Snapshot-backed data on this view covers ${since} onward only (${days}-day live snapshot horizon); earlier activity in the selected range is excluded.${restoreHint}`;
  if (coverage.scope === "datasets")
    return `Snapshot-backed panels (${datasetNames}) use the ${days}-day live snapshot (from ${since}). The selected range ends before that horizon, so those panels are unavailable; other panels remain available.${restoreHint}`;
  return `Snapshot-backed data on this view uses the ${days}-day live snapshot (from ${since}). The selected range ends before that horizon, so those metrics are unavailable.${restoreHint}`;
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

const isInvalidSessionLocation = (harness: string, session: string): boolean =>
  !harness.trim() || !session.trim() || !isHarness(harness);

function SessionPageBody(props: {
  harness: string;
  session: string;
  registry: Registry;
  filters: Filters;
  sessionHref: (harness: string, session: string) => string;
  viewHref: (id: ViewPath, next?: Filters) => string;
  navigate: Navigate;
  sessionResponse: SessionResponse | null;
}) {
  const invalidSession = isInvalidSessionLocation(props.harness, props.session);
  if (!invalidSession && !props.sessionResponse) return null;
  return (
    <ViewContext.Provider
      value={{
        registry: props.registry,
        contributions: {},
        filters: props.filters,
        sessionHref: props.sessionHref,
        minRateN: 0,
        viewHref: props.viewHref,
        navigate: props.navigate,
        errors: {},
      }}
    >
      {invalidSession ? (
        <SessionMissingState
          harness={props.harness}
          session={props.session}
          registry={props.registry}
        />
      ) : (
        <Session response={props.sessionResponse!} />
      )}
    </ViewContext.Provider>
  );
}

export function PageBody(props: {
  location: Location;
  registry: Registry | null;
  filters: Filters;
  sessionHref: (harness: string, session: string) => string;
  viewHref: (id: ViewPath, next?: Filters) => string;
  navigate: Navigate;
  viewResponse: ViewResponse | null;
  sessionResponse: SessionResponse | null;
  filterSlot?: ReactNode;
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
            <location.view.component
              data={viewResponse.data}
              filterSlot={props.filterSlot}
            />
          )}
        </DayRangeContext.Provider>
      </ViewContext.Provider>
    );
  }
  if (location.kind === "glossary") {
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
        <Glossary registry={registry} />
      </ViewContext.Provider>
    );
  }
  if (location.kind === "session") {
    return (
      <SessionPageBody
        harness={location.harness}
        session={location.session}
        registry={registry}
        filters={filters}
        sessionHref={sessionHref}
        viewHref={viewHref}
        navigate={navigate}
        sessionResponse={sessionResponse}
      />
    );
  }
  return null;
}
