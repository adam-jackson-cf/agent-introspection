import { useCallback, useEffect, useRef, useState } from "react";
import type { FacetsResponse, Filters, Registry } from "./contracts";
import {
  clampFiltersForView,
  getJson,
  isFacetsResponse,
  isRegistry,
  isViewResponse,
  readFilters,
} from "./app-state";
import {
  fallbackView,
  matchingSession,
  matchingView,
  readClientCache,
  requestUrl,
  writeClientCache,
  type AppResponse,
  type CachedAppResponse,
} from "./app-data-cache";
import { readLocation, type Location } from "./routes";
import { notifyUrlSync } from "./navigation/arrival-focus";

export { fallbackView, matchingSession, matchingView, requestUrl };

export function useRouting() {
  const [location, setLocation] = useState<Location>(readLocation);
  const [filters, setFilters] = useState<Filters>(readFilters);
  const [navSeq, setNavSeq] = useState(0);
  const navigate = useCallback(
    (path: string, next: Filters, replace = false) => {
      const normalized = clampFiltersForView(next, path);
      window.history[replace ? "replaceState" : "pushState"]({}, "", path);
      setFilters(normalized);
      setLocation(readLocation());
      setNavSeq((seq) => seq + 1);
      notifyUrlSync();
    },
    [],
  );
  useEffect(() => {
    const onPop = () => {
      setLocation(readLocation());
      setFilters(readFilters());
      setNavSeq((seq) => seq + 1);
    };
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, []);
  return { location, filters, navigate, navSeq };
}

const isAbort = (error: Error) => error.name === "AbortError";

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

export type FacetsLoadResult = {
  facets: FacetsResponse;
  error: string;
};

export async function loadFacets(
  attempt: number,
  signal: AbortSignal,
  previous: FacetsResponse = EMPTY_FACETS,
  load: typeof getJson = getJson,
): Promise<FacetsLoadResult> {
  try {
    const body = await load(facetsUrl(attempt), signal);
    if (!isFacetsResponse(body)) {
      return {
        facets: previous,
        error: "Project options could not be refreshed.",
      };
    }
    return { facets: body, error: "" };
  } catch (error) {
    if (error instanceof Error && isAbort(error)) throw error;
    return {
      facets: previous,
      error: "Project options could not be refreshed; showing cached options.",
    };
  }
}

export async function fetchFacets(
  attempt: number,
  signal: AbortSignal,
  load: typeof getJson = getJson,
  previous: FacetsResponse = EMPTY_FACETS,
): Promise<FacetsResponse> {
  const result = await loadFacets(attempt, signal, previous, load);
  return result.facets;
}

function useFacets() {
  const [facets, setFacets] = useState<FacetsResponse>(EMPTY_FACETS);
  const [facetsError, setFacetsError] = useState("");
  const latestFacets = useRef<FacetsResponse>(EMPTY_FACETS);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    const abort = new AbortController();
    loadFacets(attempt, abort.signal, latestFacets.current)
      .then((result) => {
        if (abort.signal.aborted) return;
        latestFacets.current = result.facets;
        setFacets(result.facets);
        setFacetsError(result.error);
      })
      .catch((error: Error) => {
        if (!isAbort(error)) {
          setFacetsError(
            "Project options could not be refreshed; showing cached options.",
          );
        }
      });
    return () => abort.abort();
  }, [attempt]);
  const reload = useCallback(() => {
    setAttempt((count) => count + 1);
  }, []);
  return { facets, facetsError, reloadFacets: reload };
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
  const [refreshToken, setRefreshToken] = useState(0);
  const lastRefreshToken = useRef(0);
  const sequence = useRef(0);
  const pendingCacheBust = useRef(false);
  const clientCache = useRef<Map<string, CachedAppResponse>>(new Map());
  const { registry, registryFailure, reload: reloadRegistry } = useRegistry();
  const { facets, facetsError, reloadFacets } = useFacets();
  const failure = visibleFailure(registryFailure, viewFailure);
  const elapsedSeconds = useElapsed(loading);

  const locationKind = location.kind;
  const targetUrl = requestUrl(location, filters, false);

  const load = useCallback(
    (bustCache = false) => {
      const abort = new AbortController();
      const request = ++sequence.current;
      let timedOut = false;
      const shouldBust = bustCache || pendingCacheBust.current;
      pendingCacheBust.current = false;
      if (!targetUrl) {
        setLoading(false);
        return () => abort.abort();
      }
      if (!shouldBust) {
        const cached = readClientCache(
          clientCache.current,
          targetUrl,
          Date.now(),
        );
        if (cached) {
          setResponse(cached);
          setFailure("");
          setLoading(false);
          markViewReady();
          return () => abort.abort();
        }
      } else {
        clientCache.current.delete(targetUrl);
      }
      const timer = setTimeout(() => {
        timedOut = true;
        abort.abort();
      }, REQUEST_TIMEOUT_MS);
      setLoading(true);
      setFailure("");
      const fetchUrl = shouldBust ? `${targetUrl}&refresh=1` : targetUrl;
      getJson(fetchUrl, abort.signal)
        .then((body) => {
          if (locationKind === "view" && !isViewResponse(body))
            throw new Error("The view response is malformed.");
          if (request === sequence.current) {
            const typed = body as AppResponse;
            writeClientCache(clientCache.current, targetUrl, typed, Date.now());
            setResponse(typed);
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
    },
    [locationKind, targetUrl],
  );
  useEffect(() => {
    const bust = refreshToken !== lastRefreshToken.current;
    lastRefreshToken.current = refreshToken;
    return load(bust);
  }, [load, refreshToken]);

  const viewResponse = matchingView(location, response, filters);
  const sessionResponse = matchingSession(location, response);
  const lastGoodView = fallbackView(location, response, filters, failure);
  const awaiting = loading && !viewResponse && !sessionResponse && !failure;
  const armCacheBust = useCallback(() => {
    pendingCacheBust.current = true;
  }, []);
  const refresh = useCallback(() => {
    reloadRegistry();
    reloadFacets();
    setRefreshToken((token) => token + 1);
  }, [reloadRegistry, reloadFacets]);
  return {
    registry,
    facets,
    facetsError,
    loading,
    elapsedSeconds,
    failure,
    refresh,
    armCacheBust,
    reloadRegistry,
    reloadFacets,
    viewResponse,
    lastGoodView,
    awaiting,
    sessionResponse,
  };
}
