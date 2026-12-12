import { useEffect, useRef, useState, type ReactNode } from "react";
import type { Filters, ViewPath } from "./contracts";
import { useAppData, useRouting } from "./app-data";
import { isPlainClick } from "./components";
import {
  CoverageNotice,
  FilterBar,
  LiveStatus,
  LoadingSkeleton,
  Notices,
  PageBody,
  PageHead,
  PartialNotice,
  RangeNotice,
  Sidebar,
  StageNav,
  Topbar,
  ViewNav,
} from "./app-parts";
import {
  clampFiltersForView,
  filterQuery,
  lastDays,
  presetFor,
  presetsForView,
  readFilters,
  readReturnViewPath,
  sessionQuery,
} from "./app-state";
import { enabledHarnesses } from "./harness-scope";
import { locationPath, stageOfLocation, VIEWS, type Location } from "./routes";
import { readCoverageStateFilter } from "./views/pipeline/Coverage";

const locationTitle = (location: Location) => {
  if (location.kind === "view")
    return location.detail?.title ?? location.view.title;
  if (location.kind === "glossary") return "Glossary";
  return location.kind === "session" ? "Session" : "Unknown view";
};

const effectiveViewFilters = (location: Location, filters: Filters): Filters =>
  location.kind === "view"
    ? clampFiltersForView(filters, location.view.id)
    : filters;

const isCustomRange = (location: Location, filters: Filters): boolean =>
  presetFor(
    filters,
    location.kind === "view" ? presetsForView(location.view.id) : undefined,
  ) === "Custom range";

const isStaleHarness = (
  registry: ReturnType<typeof useAppData>["registry"],
  harness: Filters["harness"],
  harnesses: string[],
): boolean =>
  registry !== null && harness !== "" && !harnesses.includes(harness);

const stageNavItemCount = (stage: ReturnType<typeof stageOfLocation>): number =>
  stage.views.reduce((total, id) => {
    const view = VIEWS.find((entry) => entry.id === id);
    return total + 1 + (view?.details?.length ?? 0);
  }, 0) + (stage.includesGlossary ? 1 : 0);

const stageHasSidebar = (stage: ReturnType<typeof stageOfLocation>): boolean =>
  stageNavItemCount(stage) > 1;

const topbarTitle = (location: Location, fallback: string): string =>
  location.kind === "view" && !location.detail
    ? location.view.id === "overview"
      ? location.view.title
      : (location.view.navTitle ?? location.view.title)
    : fallback;

const currentReturnPath = (location: Location): ViewPath | undefined => {
  if (location.kind === "view") return locationPath(location);
  if (location.kind === "glossary") return "glossary";
  if (location.kind === "session") {
    return readReturnViewPath() ?? undefined;
  }
  return undefined;
};

const topbarParent = (
  location: Location,
  activeFilters: Filters,
  viewHref: (id: ViewPath, next?: Filters) => string,
  navigate: (url: string, next: Filters, replace?: boolean) => void,
) => {
  if (location.kind !== "view" || !location.detail) return undefined;
  return {
    title: location.view.navTitle ?? location.view.title,
    href: viewHref(location.view.id),
    onOpen: () => {
      const next = clampFiltersForView(activeFilters, location.view.id);
      navigate(viewHref(location.view.id, next), next);
    },
  };
};

function HeadActionLink(props: {
  href: string;
  onOpen: () => void;
  children: string;
}) {
  return (
    <a
      className="head-action-link"
      href={props.href}
      onClick={(event) => {
        if (!isPlainClick(event)) return;
        event.preventDefault();
        props.onOpen();
      }}
    >
      {props.children}
    </a>
  );
}

const pageTitleAction = (
  location: Location,
  stage: ReturnType<typeof stageOfLocation>,
  activeFilters: Filters,
  viewHref: (id: ViewPath, next?: Filters) => string,
  navigate: (url: string, next: Filters, replace?: boolean) => void,
): ReactNode => {
  const linkTo = (target: ViewPath, label: string) => {
    const next = clampFiltersForView(activeFilters, target);
    const href = viewHref(target, next);
    return (
      <HeadActionLink href={href} onOpen={() => navigate(href, next)}>
        {label}
      </HeadActionLink>
    );
  };
  if (location.kind === "view") {
    if (location.view.id === "overview")
      return linkTo("pipeline", "Open Health →");
    if (stage.id === "themes") {
      const next = clampFiltersForView(activeFilters, "glossary");
      const base = viewHref("glossary", next);
      const sep = base.includes("?") ? "&" : "?";
      const href = `${base}${sep}view=${encodeURIComponent(location.view.id)}`;
      return (
        <HeadActionLink href={href} onOpen={() => navigate(href, next)}>
          Open Glossary →
        </HeadActionLink>
      );
    }
    if (location.view.id === "pipeline") {
      return location.detail
        ? linkTo("pipeline", "Back to Health overview →")
        : linkTo("pipeline/coverage", "Open Coverage grid →");
    }
  }
  if (location.kind === "glossary") {
    return linkTo("pipeline", "Open Health →");
  }
  if (location.kind === "session") {
    const returnView = readReturnViewPath();
    const target: ViewPath = returnView ?? "overview";
    const next = clampFiltersForView(activeFilters, target);
    const href = viewHref(target, next);
    return (
      <HeadActionLink
        href={href}
        onOpen={() => {
          if (
            !returnView &&
            window.history.length > 1 &&
            document.referrer.startsWith(window.location.origin)
          ) {
            window.history.back();
            return;
          }
          navigate(href, next);
        }}
      >
        Back →
      </HeadActionLink>
    );
  }
  return undefined;
};

const isSameTargetView = (
  id: ViewPath,
  currentLocation: Location | undefined,
): boolean => {
  if (!currentLocation) return false;
  if (currentLocation.kind === "glossary") return id === "glossary";
  return (
    currentLocation.kind === "view" && locationPath(currentLocation) === id
  );
};

function readSameViewTabParams(
  id: ViewPath,
  currentLocation: Location | undefined,
  currentSearch: string | undefined,
): URLSearchParams {
  const extra = new URLSearchParams();
  if (currentSearch === undefined || !isSameTargetView(id, currentLocation)) {
    return extra;
  }
  const params = new URLSearchParams(currentSearch);
  const tab = params.get("tab");
  if (tab) extra.set("tab", tab);
  const sub = id === "pipeline" ? params.get("sub") : null;
  if (sub) extra.set("sub", sub);
  const state =
    id === "pipeline/coverage" ? readCoverageStateFilter(currentSearch) : "";
  if (state) extra.set("state", state);
  return extra;
}

export function buildViewHref(
  id: ViewPath,
  filters: Filters,
  currentLocation?: Location,
  currentSearch?: string,
): string {
  const query = filterQuery(clampFiltersForView(filters, id));
  const extra = readSameViewTabParams(id, currentLocation, currentSearch);
  const extraStr = extra.toString();
  if (!extraStr) return `/${id}?${query}`;
  const separator = query ? "&" : "";
  return `/${id}?${query}${separator}${extraStr}`;
}

const shellClasses = (showSidebar: boolean) => ({
  app: showSidebar ? "app" : "app no-sidebar",
  shell: showSidebar ? "app-shell has-sidebar" : "app-shell",
});

export default function App() {
  const { location, filters, navigate } = useRouting();
  const activeFilters = effectiveViewFilters(location, filters);
  const [custom, setCustom] = useState(() =>
    isCustomRange(location, readFilters()),
  );
  useEffect(() => {
    setCustom(isCustomRange(location, activeFilters));
  }, [activeFilters, location]);
  const data = useAppData(location, activeFilters);
  const heading = useRef<HTMLHeadingElement>(null);

  const viewHref = (id: ViewPath, next?: Filters) =>
    buildViewHref(
      id,
      next ?? activeFilters,
      location,
      typeof window === "undefined" ? "" : window.location.search,
    );
  const sessionHref = (harness: string, session: string) =>
    `/session?${sessionQuery(activeFilters, harness, session, currentReturnPath(location))}`;

  const title = locationTitle(location);
  useEffect(() => {
    document.title = `${title} · Agent introspection`;
    heading.current?.focus();
  }, [title]);

  const change = (next: Filters) => {
    if (location.kind !== "view") return;
    const target = locationPath(location);
    const clamped = clampFiltersForView(next, target);
    navigate(viewHref(target, clamped), clamped);
  };
  const setRange = (days: number) =>
    change({ ...activeFilters, ...lastDays(days), range: days });
  const refresh = () => {
    if (activeFilters.range === undefined || location.kind !== "view") {
      data.refresh();
      return;
    }
    const target = locationPath(location);
    const next = clampFiltersForView(
      { ...activeFilters, ...lastDays(activeFilters.range) },
      target,
    );
    if (next.start === activeFilters.start && next.end === activeFilters.end) {
      data.refresh();
      return;
    }
    data.reloadRegistry();
    data.reloadFacets();
    data.armCacheBust();
    navigate(viewHref(target, next), next, true);
  };
  const harnesses = data.registry ? enabledHarnesses(data.registry) : [];
  const stale = isStaleHarness(data.registry, activeFilters.harness, harnesses);
  useEffect(() => {
    if (location.kind !== "view") return;
    if (activeFilters !== filters) {
      navigate(
        viewHref(locationPath(location), activeFilters),
        activeFilters,
        true,
      );
      return;
    }
    if (stale) {
      const next = { ...activeFilters, harness: "" as const };
      navigate(viewHref(locationPath(location), next), next, true);
    }
  });

  const stages = (
    <StageNav
      location={location}
      filters={activeFilters}
      viewHref={viewHref}
      navigate={navigate}
    />
  );
  const nav = (
    <ViewNav
      location={location}
      filters={activeFilters}
      viewHref={viewHref}
      navigate={navigate}
    />
  );
  const stage = stageOfLocation(location);
  const showSidebar = stageHasSidebar(stage);
  const { viewResponse, sessionResponse } = data;
  const parent = topbarParent(location, activeFilters, viewHref, navigate);
  const titleAction = pageTitleAction(
    location,
    stage,
    activeFilters,
    viewHref,
    navigate,
  );

  const filterBar =
    location.kind === "view" ? (
      <FilterBar
        viewId={location.view.id}
        filters={activeFilters}
        harnesses={harnesses}
        facets={data.facets}
        facetsError={data.facetsError}
        custom={custom}
        setCustom={setCustom}
        setRange={setRange}
        change={change}
      />
    ) : null;
  const liveStatus = (
    <LiveStatus
      loading={data.loading}
      elapsedSeconds={data.elapsedSeconds}
      failure={data.failure}
      viewResponse={viewResponse}
      sessionResponse={sessionResponse}
    />
  );

  const cls = shellClasses(showSidebar);
  return (
    <div className={cls.app}>
      <a className="skip" href="#content">
        Skip to content
      </a>
      <Topbar
        stageTitle={stage.title}
        title={topbarTitle(location, title)}
        showBrand
        showMobileNav={showSidebar}
        parent={parent}
        stages={stages}
        nav={nav}
        status={liveStatus}
        onRefresh={refresh}
      />
      <div className={cls.shell}>
        {showSidebar && <Sidebar nav={nav} />}
        <main className="main">
          <div id="content" className="content" tabIndex={-1}>
            <PageHead
              location={location}
              title={title}
              heading={heading}
              titleAction={titleAction}
            />
            {filterBar}
            <Notices
              location={location}
              failure={data.failure}
              onRetry={refresh}
            />
            <PartialNotice response={viewResponse} />
            <CoverageNotice response={viewResponse} />
            <RangeNotice response={viewResponse} />
            <div className={data.lastGoodView ? "stale-data" : undefined}>
              <PageBody
                location={location}
                registry={data.registry}
                filters={activeFilters}
                sessionHref={sessionHref}
                viewHref={viewHref}
                navigate={navigate}
                viewResponse={viewResponse ?? data.lastGoodView}
                sessionResponse={sessionResponse}
              />
            </div>
            {data.awaiting && <LoadingSkeleton />}
          </div>
        </main>
      </div>
    </div>
  );
}
