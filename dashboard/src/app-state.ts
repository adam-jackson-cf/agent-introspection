import {
  DEFAULT_BUCKET_CLASS,
  DETAIL_PATHS,
  isBucketClassFilter,
  isHarness,
  isProjectBucket,
  isWindowMode,
  LONG_RANGE_VIEWS,
  PAGE_PATHS,
  snapToUtcDays,
  VIEW_IDS,
  type BucketClassFilter,
  type FacetsResponse,
  type Filters,
  type Registry,
  type SafetyHygiene,
  type ViewId,
  type ViewPath,
  type ViewResponse,
  type WindowMode,
} from "./contracts";
import { isRecord } from "./type-guards";

export { LONG_RANGE_VIEWS };

export const ALL_TIME_DAYS = 730;
export const DEFAULT_DAYS = 14;
export const MAX_STANDARD_RANGE_DAYS = 90;
const MAX_STANDARD_SPAN_MS = MAX_STANDARD_RANGE_DAYS * 86_400_000;

export const STANDARD_PRESETS: Record<string, number> = {
  "Last 24 hours": 1,
  "Last 7 days": 7,
  "Last 14 days": 14,
  "Last 30 days": 30,
  "Last 90 days": 90,
};

export const PRESETS: Record<string, number> = {
  ...STANDARD_PRESETS,
  "Last 180 days": 180,
  "All time": ALL_TIME_DAYS,
};

const STANDARD_RANGE_VIEWS: ReadonlySet<string> = new Set(["pipeline"]);
const VALID_RETURN_PATHS: ReadonlySet<ViewPath> = new Set([
  ...VIEW_IDS,
  ...DETAIL_PATHS,
  ...PAGE_PATHS,
]);

const viewIdFromPath = (path: string): string => {
  const clean = path.split("?")[0]!.replace(/^\//, "");
  return (clean || "overview").split("/")[0]!;
};

export const supportsLongRange = (pathOrView: string): boolean =>
  LONG_RANGE_VIEWS.has(viewIdFromPath(pathOrView) as ViewId);

export const enforcesStandardRange = (pathOrView: string): boolean =>
  STANDARD_RANGE_VIEWS.has(viewIdFromPath(pathOrView));

export const parseReturnViewPath = (
  raw: string | null | undefined,
): ViewPath | null => {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (
    trimmed === "" ||
    trimmed.includes("://") ||
    trimmed.startsWith("//") ||
    trimmed.includes("?") ||
    trimmed.includes("#")
  ) {
    return null;
  }
  const normalized = trimmed.replace(/^\/+/, "");
  return VALID_RETURN_PATHS.has(normalized as ViewPath)
    ? (normalized as ViewPath)
    : null;
};

export const readReturnViewPath = (
  search: string = window.location.search,
): ViewPath | null =>
  parseReturnViewPath(new URLSearchParams(search).get("from"));

export const presetsForView = (pathOrView: string): Record<string, number> =>
  supportsLongRange(pathOrView) ? PRESETS : STANDARD_PRESETS;

const iso = (date: Date) => date.toISOString().replace(/\.\d{3}Z$/, ".000Z");
export const lastDays = (days: number): Pick<Filters, "start" | "end"> => {
  const end = new Date();
  return {
    start: iso(new Date(end.getTime() - days * 86_400_000)),
    end: iso(end),
  };
};
export const presetFor = (
  filters: Filters,
  presets: Record<string, number> = PRESETS,
) =>
  Object.entries(presets).find(([, days]) => days === filters.range)?.[0] ??
  "Custom range";

const FIVE_MIN_MS = 300_000;

const snapShortPreset = (filters: Filters, days: number): Filters => {
  const endMs = Date.parse(filters.end);
  if (!Number.isFinite(endMs)) return filters;
  const snappedEndMs = Math.floor(endMs / FIVE_MIN_MS) * FIVE_MIN_MS;
  const start = iso(new Date(snappedEndMs - days * 86_400_000));
  const end = iso(new Date(snappedEndMs));
  return start === filters.start &&
    end === filters.end &&
    filters.range === days
    ? filters
    : { ...filters, start, end, range: days };
};

export const clampFiltersForView = (
  filters: Filters,
  pathOrView: string,
): Filters => {
  if (supportsLongRange(pathOrView)) return snapToUtcDays(filters);
  if (!enforcesStandardRange(pathOrView)) return filters;
  if (filters.range !== undefined) {
    const days =
      filters.range > MAX_STANDARD_RANGE_DAYS
        ? MAX_STANDARD_RANGE_DAYS
        : filters.range;
    const base =
      days !== filters.range
        ? { ...filters, ...lastDays(days), range: days }
        : filters;
    return days >= 7 ? snapToUtcDays(base) : snapShortPreset(base, days);
  }
  const startMs = Date.parse(filters.start);
  const endMs = Date.parse(filters.end);
  if (
    Number.isFinite(startMs) &&
    Number.isFinite(endMs) &&
    endMs - startMs > MAX_STANDARD_SPAN_MS
  )
    return { ...filters, start: iso(new Date(endMs - MAX_STANDARD_SPAN_MS)) };
  return filters;
};

const readHarness = (
  query: URLSearchParams,
  pathname: string,
): Filters["harness"] => {
  const key =
    pathname.replace(/^\//, "") === "session" ? "filter_harness" : "harness";
  const value = query.get(key) ?? "";
  return isHarness(value) ? value : "";
};

const readWindowMode = (query: URLSearchParams): WindowMode => {
  const value = query.get("window_mode") ?? "";
  return isWindowMode(value) ? value : "calendar";
};

const readBucketClass = (query: URLSearchParams): BucketClassFilter => {
  const value = query.get("bucket_class") ?? "";
  if (value === "all_attributed") return "all";
  return value !== "" && isBucketClassFilter(value)
    ? value
    : DEFAULT_BUCKET_CLASS;
};

const readIncludeUnattributed = (query: URLSearchParams): boolean =>
  query.get("include_unattributed") === "1";

const readProjectBucket = (query: URLSearchParams): string | undefined => {
  const value = query.get("project_bucket") ?? "";
  return isProjectBucket(value) ? value : undefined;
};

const readHygiene = (query: URLSearchParams): SafetyHygiene | undefined => {
  const value = query.get("hygiene") ?? "";
  return value === "interactive" ? "interactive" : undefined;
};

const readScope = (
  query: URLSearchParams,
  pathname: string,
): Pick<
  Filters,
  | "harness"
  | "project_bucket"
  | "bucket_class"
  | "include_unattributed"
  | "window_mode"
  | "hygiene"
> => {
  const projectBucket = readProjectBucket(query);
  const bucketClass = readBucketClass(query);
  const hygiene = readHygiene(query);
  return {
    harness: readHarness(query, pathname),
    window_mode: readWindowMode(query),
    bucket_class: bucketClass,
    include_unattributed: readIncludeUnattributed(query),
    ...(projectBucket ? { project_bucket: projectBucket } : {}),
    ...(hygiene ? { hygiene } : {}),
  };
};

const parseRangeParam = (raw: string | null): number | null => {
  if (raw === null || raw === "") return null;
  if (raw === "all") return ALL_TIME_DAYS;
  const parsed = Number(raw);
  return Object.values(PRESETS).includes(parsed) ? parsed : null;
};

export const readFilters = (
  search: string = window.location.search,
  pathname: string = window.location.pathname,
): Filters => {
  const query = new URLSearchParams(search);
  const scope = readScope(query, pathname);
  const range = parseRangeParam(query.get("range"));
  const start = query.get("start");
  const end = query.get("end");
  const parsed: Filters =
    range !== null
      ? { ...lastDays(range), ...scope, range }
      : start && end
        ? { start, end, ...scope }
        : { ...lastDays(DEFAULT_DAYS), ...scope, range: DEFAULT_DAYS };
  return clampFiltersForView(parsed, pathname);
};

export const filterQuery = (filters: Filters) => {
  const query = new URLSearchParams(
    filters.range === undefined
      ? { start: filters.start, end: filters.end }
      : {
          range:
            filters.range === ALL_TIME_DAYS ? "all" : String(filters.range),
        },
  );
  if (filters.harness !== "") query.set("harness", filters.harness);
  if (filters.bucket_class) query.set("bucket_class", filters.bucket_class);
  if (filters.include_unattributed) query.set("include_unattributed", "1");
  if (filters.project_bucket)
    query.set("project_bucket", filters.project_bucket);
  if (filters.window_mode === "active") query.set("window_mode", "active");
  if (filters.hygiene === "interactive") query.set("hygiene", "interactive");
  return query;
};

export const sessionQuery = (
  filters: Filters,
  harness: string,
  session: string,
  from?: ViewPath | string,
) => {
  const query = filterQuery(filters);
  const filterHarness = query.get("harness");
  query.delete("harness");
  if (filterHarness) query.set("filter_harness", filterHarness);
  query.set("harness", harness);
  query.set("session", session);
  const returnView = parseReturnViewPath(from);
  if (returnView) query.set("from", `/${returnView}`);
  return query;
};

export const apiQuery = (filters: Filters) => {
  const query = new URLSearchParams({
    start: filters.start,
    end: filters.end,
    harness: filters.harness,
  });
  if (filters.project_bucket)
    query.set("project_bucket", filters.project_bucket);
  if (filters.bucket_class) query.set("bucket_class", filters.bucket_class);
  if (filters.include_unattributed) query.set("include_unattributed", "1");
  if (filters.window_mode) query.set("window_mode", filters.window_mode);
  if (filters.hygiene === "interactive") query.set("hygiene", "interactive");
  return query;
};

export const isViewResponse = (value: unknown): value is ViewResponse =>
  isRecord(value) &&
  typeof value["view"] === "string" &&
  isRecord(value["data"]) &&
  isRecord(value["errors"]) &&
  isRecord(value["contributions"]) &&
  isRecord(value["filters"]);

export const isRegistry = (value: unknown): value is Registry =>
  isRecord(value) &&
  Array.isArray(value["signals"]) &&
  Array.isArray(value["support"]) &&
  Array.isArray(value["routes"]) &&
  Array.isArray(value["strays"]) &&
  Array.isArray(value["exclusions"]) &&
  Array.isArray(value["harnesses"]) &&
  Array.isArray(value["hidden"]);

export const isFacetsResponse = (value: unknown): value is FacetsResponse =>
  isRecord(value) &&
  Array.isArray(value["buckets"]) &&
  Array.isArray(value["bucket_classes"]);

export async function getJson(
  url: string,
  signal: AbortSignal,
): Promise<unknown> {
  const response = await fetch(url, { signal });
  const body: unknown = await response.json();
  if (!response.ok)
    throw new Error(
      isRecord(body) && typeof body["error"] === "string"
        ? body["error"]
        : "Request failed",
    );
  return body;
}

export const toInput = (value: string) => value.slice(0, 16);
export const fromInput = (value: string, fallback: string) =>
  value ? `${value}:00.000Z` : fallback;

const MAX_FILTER_UNDO = 20;

export function pushFilterHistory(
  stack: readonly Filters[],
  previous: Filters,
  next: Filters,
): Filters[] {
  if (filterQuery(previous).toString() === filterQuery(next).toString()) {
    return [...stack];
  }
  return [...stack.slice(-(MAX_FILTER_UNDO - 1)), previous];
}

export function popFilterHistory(stack: readonly Filters[]): {
  restored: Filters | null;
  remaining: Filters[];
} {
  if (stack.length === 0) return { restored: null, remaining: [] };
  return {
    restored: stack[stack.length - 1] ?? null,
    remaining: stack.slice(0, -1),
  };
}
