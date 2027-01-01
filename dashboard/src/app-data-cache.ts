import {
  isHarness,
  UNBUCKETED_VIEWS,
  type Filters,
  type SessionResponse,
  type ViewId,
  type ViewResponse,
} from "./contracts";
import { apiQuery } from "./app-state";
import type { Location } from "./routes";

export type AppResponse = ViewResponse | SessionResponse;

export const CLIENT_CACHE_TTL_MS = 60_000;
export const CLIENT_CACHE_MAX = 16;

export type CachedAppResponse = {
  at: number;
  body: AppResponse;
};

export const requestUrl = (
  location: Location,
  filters: Filters,
  refresh = false,
) => {
  if (location.kind === "view") {
    const query = UNBUCKETED_VIEWS.has(location.view.id)
      ? new URLSearchParams({
          start: filters.start,
          end: filters.end,
          harness: filters.harness,
        })
      : apiQuery(filters);
    if (refresh) query.set("refresh", "1");
    return `/api/view?view=${location.view.id}&${query}`;
  }
  if (location.kind === "session") {
    const harness = location.harness.trim();
    const session = location.session.trim();
    if (!harness || !session || !isHarness(harness)) return null;
    const query = new URLSearchParams({
      harness,
      session,
    });
    if (refresh) query.set("refresh", "1");
    return `/api/session?${query}`;
  }
  return null;
};

const filterKey = (filters: Filters, unbucketed = false): string =>
  unbucketed
    ? [filters.start, filters.end, filters.harness].join("\0")
    : [
        filters.start,
        filters.end,
        filters.harness,
        filters.project_bucket ?? "",
        filters.bucket_class ?? "",
        filters.include_unattributed ? "1" : "0",
        filters.window_mode ?? "calendar",
        filters.hygiene ?? "",
      ].join("\0");

const sameFilters = (viewId: ViewId, a: Filters, b: Filters) => {
  const unbucketed = UNBUCKETED_VIEWS.has(viewId);
  return filterKey(a, unbucketed) === filterKey(b, unbucketed);
};

export const matchingView = (
  location: Location,
  response: AppResponse | null,
  filters: Filters,
) =>
  location.kind === "view" &&
  response &&
  "view" in response &&
  response.view === location.view.id &&
  sameFilters(location.view.id, response.filters, filters)
    ? response
    : null;

export const fallbackView = (
  location: Location,
  response: AppResponse | null,
  filters: Filters,
  failure: string,
): ViewResponse | null =>
  failure ? matchingView(location, response, filters) : null;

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

export function readClientCache(
  cache: Map<string, CachedAppResponse>,
  key: string,
  now: number,
): AppResponse | null {
  const entry = cache.get(key);
  if (!entry) return null;
  if (now - entry.at > CLIENT_CACHE_TTL_MS) {
    cache.delete(key);
    return null;
  }
  return entry.body;
}

export function writeClientCache(
  cache: Map<string, CachedAppResponse>,
  key: string,
  body: AppResponse,
  now: number,
): void {
  cache.delete(key);
  cache.set(key, { at: now, body });
  if (cache.size > CLIENT_CACHE_MAX) {
    const oldest = cache.keys().next().value;
    if (oldest !== undefined) cache.delete(oldest);
  }
}
