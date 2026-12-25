import { useMemo, type ReactNode } from "react";
import {
  isHarness,
  type Filters,
  type Registry,
  type SessionResponse,
  type ViewPath,
  type ViewResponse,
} from "./contracts";
import { ViewContext } from "./components";
import { DayRangeContext } from "./charts";
import { extractViewTaskScope } from "./filter-scope";
import type { Location } from "./routes";
import { Glossary } from "./views/glossary";
import { Session, SessionMissingState } from "./views/session";

type Navigate = (path: string, next: Filters) => void;

const EMPTY_CONTRIBUTIONS = {} as const;
const EMPTY_ERRORS: Record<string, string> = {};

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

export function SessionPageBody(props: {
  harness: string;
  session: string;
  registry: Registry;
  filters: Filters;
  sessionHref: (harness: string, session: string) => string;
  viewHref: (id: ViewPath, next?: Filters) => string;
  navigate: Navigate;
  sessionResponse: SessionResponse | null;
}) {
  const { registry, filters, sessionHref, viewHref, navigate } = props;
  const ctxValue = useMemo(
    () => ({
      registry,
      contributions: EMPTY_CONTRIBUTIONS,
      filters,
      sessionHref,
      minRateN: 0,
      viewHref,
      navigate,
      errors: EMPTY_ERRORS,
    }),
    [registry, filters, sessionHref, viewHref, navigate],
  );
  const invalidSession = isInvalidSessionLocation(props.harness, props.session);
  if (!invalidSession && !props.sessionResponse) return null;
  return (
    <ViewContext.Provider value={ctxValue}>
      {invalidSession ? (
        <SessionMissingState
          harness={props.harness}
          session={props.session}
          registry={registry}
        />
      ) : (
        <Session response={props.sessionResponse!} />
      )}
    </ViewContext.Provider>
  );
}

export function ViewPageBody(props: {
  location: Extract<Location, { kind: "view" }>;
  registry: Registry;
  filters: Filters;
  sessionHref: (harness: string, session: string) => string;
  viewHref: (id: ViewPath, next?: Filters) => string;
  navigate: Navigate;
  viewResponse: ViewResponse;
  filterSlot?: ReactNode;
}) {
  const {
    location,
    registry,
    filters,
    sessionHref,
    viewHref,
    navigate,
    viewResponse,
  } = props;
  const responseFilters = useMemo(
    () => resolveResponseFilters(viewResponse, filters),
    [viewResponse, filters],
  );
  const ctxValue = useMemo(
    () => ({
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
      taskScope: extractViewTaskScope(viewResponse.data),
    }),
    [registry, viewResponse, responseFilters, sessionHref, viewHref, navigate],
  );
  return (
    <ViewContext.Provider value={ctxValue}>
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

export function GlossaryPageBody(props: {
  registry: Registry;
  filters: Filters;
  sessionHref: (harness: string, session: string) => string;
  viewHref: (id: ViewPath, next?: Filters) => string;
  navigate: Navigate;
}) {
  const { registry, filters, sessionHref, viewHref, navigate } = props;
  const ctxValue = useMemo(
    () => ({
      registry,
      contributions: EMPTY_CONTRIBUTIONS,
      filters,
      sessionHref,
      minRateN: 0,
      viewHref,
      navigate,
      errors: EMPTY_ERRORS,
    }),
    [registry, filters, sessionHref, viewHref, navigate],
  );
  return (
    <ViewContext.Provider value={ctxValue}>
      <Glossary registry={registry} />
    </ViewContext.Provider>
  );
}
