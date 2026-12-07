import { useEffect, useRef, useState } from "react";
import type { Filters, ViewPath } from "./contracts";
import { useAppData, useRouting } from "./app-data";
import {
  CoverageNotice,
  FilterBar,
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
  sessionQuery,
} from "./app-state";
import { enabledHarnesses } from "./harness-scope";
import { locationPath, stageOfLocation, type Location } from "./routes";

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
    `/${id}?${filterQuery(clampFiltersForView(next ?? activeFilters, id))}`;
  const sessionHref = (harness: string, session: string) =>
    `/session?${sessionQuery(activeFilters, harness, session)}`;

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
    const next = { ...activeFilters, ...lastDays(activeFilters.range) };
    data.reloadRegistry();
    data.reloadFacets();
    navigate(viewHref(locationPath(location), next), next, true);
  };
  const harnesses = data.registry ? enabledHarnesses(data.registry) : [];
  const stale =
    data.registry !== null &&
    activeFilters.harness !== "" &&
    !harnesses.includes(activeFilters.harness);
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
  const { viewResponse, sessionResponse } = data;

  return (
    <div className="app">
      <a className="skip" href="#content">
        Skip to content
      </a>
      <Sidebar nav={nav} />
      <main className="main">
        <Topbar
          stageTitle={stage.title}
          title={title}
          parent={
            location.kind === "view" && location.detail
              ? {
                  title: location.view.title,
                  href: viewHref(location.view.id),
                  onOpen: () => {
                    const next = clampFiltersForView(
                      activeFilters,
                      location.view.id,
                    );
                    navigate(viewHref(location.view.id, next), next);
                  },
                }
              : undefined
          }
          stages={stages}
          nav={nav}
          onRefresh={refresh}
        />
        <div id="content" className="content" tabIndex={-1}>
          <PageHead
            location={location}
            title={title}
            heading={heading}
            loading={data.loading}
            elapsedSeconds={data.elapsedSeconds}
            failure={data.failure}
            viewResponse={viewResponse}
            sessionResponse={sessionResponse}
            registry={data.registry}
          />
          {location.kind === "view" && (
            <FilterBar
              viewId={location.view.id}
              filters={activeFilters}
              harnesses={harnesses}
              facets={data.facets}
              custom={custom}
              setCustom={setCustom}
              setRange={setRange}
              change={change}
            />
          )}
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
  );
}
