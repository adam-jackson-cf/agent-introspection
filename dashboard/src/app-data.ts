import { useCallback, useEffect, useRef, useState } from "react";
import type {
  FacetsResponse,
  Filters,
  Registry,
  SessionResponse,
  ViewResponse,
} from "./contracts";
import {
  apiQuery,
  clampFiltersForView,
  getJson,
  isFacetsResponse,
  isRegistry,
  isViewResponse,
  readFilters,
} from "./app-state";
import { readLocation, type Location } from "./routes";

type AppResponse = ViewResponse | SessionResponse;

export function useRouting() {
  const [location, setLocation] = useState<Location>(readLocation);
  const [filters, setFilters] = useState<Filters>(readFilters);
  const navigate = useCallback(
    (path: string, next: Filters, replace = false) => {
      const normalized = clampFiltersForView(next, path);
      window.history[replace ? "replaceState" : "pushState"]({}, "", path);
      setFilters(normalized);
      setLocation(readLocation());
    },
    [],
  );
  useEffect(() => {
    const onPop = () => {
      setLocation(readLocation());
      setFilters(readFilters());
    };
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, []);
  return { location, filters, navigate };
}

const requestUrl = (location: Location, filters: Filters) => {
  if (location.kind === "view")
    return `/api/view?view=${location.view.id}&${apiQuery(filters)}`;
  if (location.kind === "session")
    return `/api/session?${new URLSearchParams({ harness: location.harness, session: location.session })}`;
  return null;
};

const isAbort = (error: Error) => error.name === "AbortError";

const filterKey = (filters: Filters): string =>
  [
    filters.start,
    filters.end,
    filters.harness,
    filters.project_bucket ?? "",
    filters.bucket_class ?? "",
    filters.include_unattributed ? "1" : "0",
    filters.window_mode ?? "calendar",
  ].join("\0");

const sameFilters = (a: Filters, b: Filters) => filterKey(a) === filterKey(b);

export const matchingView = (
  location: Location,
  response: AppResponse | null,
  filters: Filters,
) =>
  location.kind === "view" &&
  response &&
  "view" in response &&
  response.view === location.view.id &&
  sameFilters(response.filters, filters)
    ? response
    : null;

export const matchingSession = (
  location: Location,
  response: AppResponse | null,
) =>
  location.kind === "session" &&
  response &&
  "session" in response &&
  response.harness === location.harness &&
  response.session === location.session
    ? response
    : null;

export const visibleFailure = (registryFailure: string, viewFailure: string) =>
  registryFailure || viewFailure;

export const registryUrl = (attempt: number) =>
  attempt > 0 ? "/api/registry?refresh=1" : "/api/registry";

export async function fetchRegistry(
  attempt: number,
  signal: AbortSignal,
  load: typeof getJson = getJson,
): Promise<Registry> {
  const body = await load(registryUrl(attempt), signal);
  if (!isRegistry(body)) throw new Error("The registry response is malformed.");
  return body;
}

function useRegistry() {
  const [registry, setRegistry] = useState<Registry | null>(null);
  const [failure, setFailure] = useState("");
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    const abort = new AbortController();
    fetchRegistry(attempt, abort.signal)
      .then((body) => {
        setRegistry(body);
        setFailure("");
      })
      .catch((error: Error) => {
        if (!isAbort(error)) setFailure(error.message);
      });
    return () => abort.abort();
  }, [attempt]);
  const reload = useCallback(() => {
    setAttempt((count) => count + 1);
  }, []);
  return { registry, registryFailure: failure, reload };
}

export const facetsUrl = (attempt: number) =>
  attempt > 0 ? "/api/facets?refresh=1" : "/api/facets";

export const EMPTY_FACETS: FacetsResponse = {
  queriedAt: "",
  buckets: [],
  bucket_classes: [],
};

export async function fetchFacets(
  attempt: number,
  signal: AbortSignal,
  load: typeof getJson = getJson,
): Promise<FacetsResponse> {
  try {
    const body = await load(facetsUrl(attempt), signal);
    return isFacetsResponse(body) ? body : EMPTY_FACETS;
  } catch {
    return EMPTY_FACETS;
  }
}

function useFacets() {
  const [facets, setFacets] = useState<FacetsResponse>(EMPTY_FACETS);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    const abort = new AbortController();
    void fetchFacets(attempt, abort.signal).then((body) => {
      if (!abort.signal.aborted) setFacets(body);
    });
    return () => abort.abort();
  }, [attempt]);
  const reload = useCallback(() => {
    setAttempt((count) => count + 1);
  }, []);
  return { facets, reloadFacets: reload };
}

export const REQUEST_TIMEOUT_MS = 120_000;
const TIMEOUT_MESSAGE = `Query timed out after ${REQUEST_TIMEOUT_MS / 1000} s`;

function useElapsed(loading: boolean) {
  const [seconds, setSeconds] = useState(0);
  useEffect(() => {
    setSeconds(0);
    if (!loading) return;
    const began = performance.now();
    const timer = setInterval(
      () => setSeconds(Math.floor((performance.now() - began) / 1000)),
      1000,
    );
    return () => clearInterval(timer);
  }, [loading]);
  return seconds;
}

function markViewReady() {
  if (performance.getEntriesByName("view-ready").length > 0) return;
  performance.mark("view-ready");
  performance.measure("view-ready", { start: 0, end: "view-ready" });
}

export function useAppData(location: Location, filters: Filters) {
  const [response, setResponse] = useState<AppResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [viewFailure, setFailure] = useState("");
  const sequence = useRef(0);
  const { registry, registryFailure, reload: reloadRegistry } = useRegistry();
  const { facets, reloadFacets } = useFacets();
  const failure = visibleFailure(registryFailure, viewFailure);
  const elapsedSeconds = useElapsed(loading);

  const load = useCallback(() => {
    const abort = new AbortController();
    const request = ++sequence.current;
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      abort.abort();
    }, REQUEST_TIMEOUT_MS);
    setLoading(true);
    setFailure("");
    const url = requestUrl(location, filters);
    if (!url) {
      clearTimeout(timer);
      setLoading(false);
      return () => abort.abort();
    }
    getJson(url, abort.signal)
      .then((body) => {
        if (location.kind === "view" && !isViewResponse(body))
          throw new Error("The view response is malformed.");
        if (request === sequence.current) {
          setResponse(body as AppResponse);
          markViewReady();
        }
      })
      .catch((error: Error) => {
        if (request !== sequence.current) return;
        if (timedOut) setFailure(TIMEOUT_MESSAGE);
        else if (!isAbort(error)) setFailure(error.message);
      })
      .finally(() => {
        clearTimeout(timer);
        if (request === sequence.current) setLoading(false);
      });
    return () => abort.abort();
  }, [filters, location]);
  useEffect(() => load(), [load]);

  const viewResponse = matchingView(location, response, filters);
  const sessionResponse = matchingSession(location, response);
  const lastGoodView =
    failure &&
    !viewResponse &&
    location.kind === "view" &&
    response &&
    "view" in response &&
    response.view === location.view.id
      ? response
      : null;
  const awaiting = loading && !viewResponse && !sessionResponse && !failure;
  const refresh = useCallback(() => {
    reloadRegistry();
    reloadFacets();
    return load();
  }, [reloadRegistry, reloadFacets, load]);
  return {
    registry,
    facets,
    loading,
    elapsedSeconds,
    failure,
    refresh,
    reloadRegistry,
    reloadFacets,
    viewResponse,
    lastGoodView,
    awaiting,
    sessionResponse,
  };
}
