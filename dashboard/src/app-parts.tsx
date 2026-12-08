import {
  BUCKET_CLASSES,
  UNBUCKETED_VIEWS,
  WINDOW_MODES,
  type BucketClass,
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
  fromInput,
  presetFor,
  presetsForView,
  toInput,
} from "./app-state";
import { DayRangeContext } from "./charts";
import { bucketClassLabel, windowModeLabel } from "./format";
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
          <NavLink
            key={view.id}
            title={view.title}
            current={current === view.id}
            href={href}
            onOpen={() => navigate(href, next)}
          />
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
        One definition per signal for every harness. Harnesses are never ranked;
        each panel&apos;s notes say how each producer reaches the signal.
      </p>
    </aside>
  );
}

export function Topbar(props: {
  stageTitle: string;
  title: string;
  parent?: { title: string; href: string; onOpen: () => void } | undefined;
  stages: React.ReactNode;
  nav: React.ReactNode;
  onRefresh: () => void;
}) {
  const { parent } = props;
  return (
    <>
      <header className="topbar" data-zone="nav">
        {props.stages}
        <div className="topbar-right">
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
          <button className="refresh" onClick={props.onRefresh}>
            ↻ Refresh
          </button>
        </div>
      </header>
      <nav className="mobile-nav" aria-label="Views" data-zone="nav">
        {props.nav}
      </nav>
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

const liveText = (
  loading: boolean,
  failure: string,
  viewResponse: ViewResponse | null,
  sessionResponse: SessionResponse | null,
) => {
  if (loading) return "Loading…";
  if (failure) return "Query failed";
  if (viewResponse)
    return `Queried ${viewResponse.queriedAt.slice(11, 19)} UTC · ${viewResponse.elapsedMs} ms`;
  if (sessionResponse)
    return `Queried ${sessionResponse.queriedAt.slice(11, 19)} UTC`;
  return "";
};

function ViewDetail({ response }: { response: ViewResponse }) {
  const { timings, asOf } = response;
  return (
    <>
      <span className="timings">
        {" "}
        (registry {timings.registryMs} · route counts {timings.routeCountsMs} ·
        SQL {timings.sqlMs} ms)
      </span>
      {asOf && (
        <div className={asOf.stale ? "as-of-stale" : undefined}>
          Data as of {asOf.at.slice(11, 16)} UTC
          {asOf.stale ? " · older than the refresh schedule" : ""}
          {asOf.historyStale ? " · older history not refreshed" : ""}
        </div>
      )}
    </>
  );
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
}) {
  const { location, title, heading, loading, failure, viewResponse } = props;
  return (
    <div className="head" data-zone="header">
      <div>
        <div className="eyebrow">
          {location.kind === "view" && !location.detail
            ? groupOf(location.view.id)
            : location.kind === "glossary"
              ? "Reference"
              : "Drill-down"}
        </div>
        <h1 ref={heading} tabIndex={-1}>
          {title}
        </h1>
        <p>{headingQuestion(location)}</p>
      </div>
      <div className="live">
        <span aria-live="polite">
          {liveText(loading, failure, viewResponse, props.sessionResponse)}
        </span>
        {loading && props.elapsedSeconds > 0 && (
          <span aria-hidden="true"> {props.elapsedSeconds} s</span>
        )}
        {!loading && !failure && viewResponse && (
          <ViewDetail response={viewResponse} />
        )}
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

function BucketClassSelect(props: {
  value: BucketClass | "";
  facets: FacetsResponse;
  onChange: (value: BucketClass | "") => void;
}) {
  const { value, facets, onChange } = props;
  const counts = new Map(
    facets.bucket_classes.map((entry) => [entry.bucket_class, entry.tasks]),
  );
  return (
    <div className="filter">
      <label htmlFor="bucket-class">Bucket class</label>
      <select
        id="bucket-class"
        value={value}
        onChange={(event) => onChange(event.target.value as BucketClass | "")}
      >
        <option value="">All classes</option>
        {BUCKET_CLASSES.map((cls) => {
          const count = counts.get(cls);
          return (
            <option key={cls} value={cls}>
              {bucketClassLabel(cls)}
              {count !== undefined ? ` (${count})` : ""}
            </option>
          );
        })}
      </select>
    </div>
  );
}

function ProjectBucketSelect(props: {
  value: string;
  bucketClass: BucketClass | "";
  facets: FacetsResponse;
  onChange: (value: string) => void;
}) {
  const { value, bucketClass, facets, onChange } = props;
  const visible = facets.buckets.filter(
    (entry) => bucketClass === "" || entry.bucket_class === bucketClass,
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

export function FilterBar(props: {
  viewId?: ViewId;
  filters: Filters;
  harnesses: readonly Harness[];
  facets: FacetsResponse;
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
    custom,
    setCustom,
    setRange,
    change,
  } = props;
  const presets = presetsForView(viewId);
  const bucketClass = filters.bucket_class ?? "";
  const projectBucket = filters.project_bucket ?? "";
  const handleClassChange = (nextClass: BucketClass | "") => {
    const keepBucket =
      nextClass === "" ||
      facets.buckets.some(
        (entry) =>
          entry.project_bucket === projectBucket &&
          entry.bucket_class === nextClass,
      );
    change({
      ...filters,
      bucket_class: nextClass || undefined,
      project_bucket: keepBucket ? filters.project_bucket : undefined,
    });
  };
  return (
    <div className="filters" aria-label="Filters" data-zone="filters">
      <div className="filter">
        <label htmlFor="range">Time range · UTC</label>
        <select
          id="range"
          value={custom ? "Custom range" : presetFor(filters, presets)}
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
        {(custom || presetFor(filters, presets) === "Custom range") && (
          <CustomRange filters={filters} change={change} />
        )}
      </div>
      <WindowModeSelect
        value={filters.window_mode ?? "calendar"}
        onChange={(window_mode) => change({ ...filters, window_mode })}
      />
      <div className="filter-group">
        <HarnessSelector
          value={filters.harness}
          harnesses={harnesses}
          onChange={(harness) => change({ ...filters, harness })}
        />
        <InfoPopover label="What the harness choice covers">
          <p className="scope">
            {filters.harness === ""
              ? "All = the union of each enabled harness's rows for the same signal"
              : "One harness: signals not applicable to it say so, never zero"}
          </p>
        </InfoPopover>
      </div>
      {UNBUCKETED_VIEWS.has(viewId) ? (
        <p className="scope" data-scope="unbucketed">
          All projects: this view is not filtered by bucket
        </p>
      ) : (
        <>
          <BucketClassSelect
            value={bucketClass}
            facets={facets}
            onChange={handleClassChange}
          />
          <ProjectBucketSelect
            value={projectBucket}
            bucketClass={bucketClass}
            facets={facets}
            onChange={(value) =>
              change({ ...filters, project_bucket: value || undefined })
            }
          />
        </>
      )}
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

function coverageMessage(coverage: SnapshotCoverage): string {
  const since = coverage.horizonStart.slice(0, 10);
  const days = coverage.horizonDays;
  if (coverage.reason === "verification")
    return coverage.state === "unavailable"
      ? `Verification diagnostics use the ${days}-day task_diagnostics_snapshot (from ${since}). The selected range ends before that horizon, so task verification metrics are unavailable; policy denials remain available. Choose a range ending after ${since}, or open Overview or Cost for older history.`
      : `Verification diagnostics cover ${since} onward only (${days}-day task_diagnostics_snapshot horizon); tasks earlier in the selected range are excluded.`;
  if (coverage.reason === "snapshot_horizon")
    return coverage.state === "unavailable"
      ? `Detailed tables (${coverage.datasets.join(", ")}) use the ${days}-day snapshot (from ${since}) and are unavailable for ranges ending before that horizon; rollup KPIs and daily trends remain available.`
      : `Detailed tables (${coverage.datasets.join(", ")}) cover ${since} onward only (${days}-day snapshot horizon); rollup KPIs and daily trends cover the full selected range.`;
  if (coverage.state === "partial")
    return `Project-bucket filtering on this view covers ${since} onward only (${days}-day task_diagnostics_snapshot horizon); earlier activity in the selected range is excluded. Clear the project or class filter for unfiltered history, or open Overview or Cost for full bucket-scoped history.`;
  if (coverage.scope === "datasets")
    return `Project-bucket filtering for ${coverage.datasets.join(", ")} uses the ${days}-day task_diagnostics_snapshot (from ${since}). The selected range ends before that horizon, so those panels are unavailable; other panels remain available.`;
  return `Project-bucket filtering on this view uses the ${days}-day task_diagnostics_snapshot (from ${since}). The selected range ends before that horizon, so bucket-filtered metrics are unavailable. Clear the project or class filter for unfiltered history, or open Overview or Cost for bucket-scoped history beyond ${days} days.`;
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
  if (location.kind === "view" && viewResponse)
    return (
      <ViewContext.Provider
        value={{
          registry,
          contributions: viewResponse.contributions,
          errors: viewResponse.errors,
          filters,
          sessionHref,
          minRateN: viewResponse.thresholds.minRateN,
          viewHref,
          navigate,
          coverage: viewResponse.coverage,
        }}
      >
        <DayRangeContext.Provider value={filters}>
          {location.detail ? (
            <location.detail.component data={viewResponse.data} />
          ) : (
            <location.view.component data={viewResponse.data} />
          )}
        </DayRangeContext.Provider>
      </ViewContext.Provider>
    );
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
