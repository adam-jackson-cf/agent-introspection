import {
  DETAIL_PATHS,
  isBucketClass,
  isBucketClassFilter,
  isHarness,
  isProjectBucket,
  isSafetyHygiene,
  isViewId,
  isWindowMode,
  LONG_RANGE_VIEWS,
  PAGE_PATHS,
  snapToUtcDays,
  UNBUCKETED_VIEWS,
  type BucketClass,
  type BucketClassFacet,
  type BucketClassFilter,
  type BucketFacet,
  type DatasetStatus,
  type FacetsResponse,
  type Filters,
  type Registry,
  type Row,
  type SafetyHygiene,
  type SessionPageResponse,
  type SessionResponse,
  type SnapshotCoverage,
  type ViewId,
  type ViewResponse,
  type ViewVerdict,
  type WindowMode,
} from "./src/contracts";
import {
  batch,
  batchSettled,
  clickhouse,
  clickhouseUrl,
  credentialsFromEnv,
  dashboardPort,
  live,
  shortMessage,
  SNAPSHOT_DAYS,
  type Query,
} from "./server/clickhouse";
import { asOfFor, REFRESHERS, refreshersFor } from "./server/refreshers";
import { enabledHarnesses, hiddenSignals } from "./src/harness-scope";
import {
  contributions,
  pipelineData,
  routeCounts,
  sanitizationRows,
  unroutedRows,
  type RouteCounts,
  type Unrouted,
} from "./server/pipeline";
import {
  applyTrendClassificationToViewData,
  buildOverviewVerdict,
  buildThemeVerdict,
  FACET_QUERIES,
  MIN_RATE_N,
  SESSION_BOUNDS_QUERY,
  SESSION_CALLS_PAGE_QUERIES,
  SESSION_PAGE_SIZE,
  SESSION_PREDATES_SNAPSHOT_QUERY,
  SESSION_QUERIES,
  SESSION_SAFETY_PAGE_QUERIES,
  SESSION_SIGNALS_PAGE_QUERIES,
  safetyActiveLookbackBoundsQuery,
  viewQueriesFor,
  type ViewQueries,
} from "./server/views";
import { loadAssets } from "./server/assets";
import { sanitizeResponsePayload } from "./server/egress-redact";

const ADDRESS = "127.0.0.1";
const DAY_MS = 86_400_000;
const RAW_MAX_RANGE_DAYS = 92;
const WHOLE_UTC_DAY_SNAP_DAYS = 1;
const ROLLUP_MAX_RANGE_DAYS = 730 + WHOLE_UTC_DAY_SNAP_DAYS;
const REGISTRY_TTL_MS = 60_000;
const SHARED_TTL_MS = 600_000;
const CACHE_ENTRIES = 32;
const UTC = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/;
const CSP =
  "default-src 'self'; base-uri 'none'; frame-ancestors 'none'; object-src 'none'; connect-src 'self'; img-src 'self'; script-src 'self'; style-src 'self';";
export const securityHeaders = {
  "content-security-policy": CSP,
  "x-content-type-options": "nosniff",
  "referrer-policy": "no-referrer",
};

type Dependencies = {
  query: Query;
  assets: Map<string, Response>;
  now: () => Date;
  port: number;
};

function json(body: unknown, status = 200): Response {
  let safeBody: unknown;
  let effectiveStatus = status;
  try {
    safeBody = sanitizeResponsePayload(body);
  } catch {
    safeBody = { error: "Response blocked by fail-closed egress sanitization" };
    effectiveStatus = 500;
  }
  return Response.json(safeBody, {
    status: effectiveStatus,
    headers: {
      ...securityHeaders,
      "cache-control": "no-store",
      "content-type": "application/json; charset=utf-8",
    },
  });
}

const badRequest = (message: string) => json({ error: message }, 400);

const MAX_SESSION_PAGE_LIMIT = 250;
const MAX_SESSION_PAGE_OFFSET = 100_000;
const SHORT_TS = /^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}:\d{2}$/;

type SessionPageKind = "calls" | "signals" | "safety";

type SessionPageParams = {
  offset: number;
  limit: number;
  afterTs: string;
  beforeTs: string;
  idParam: string;
  outcome: string;
  signalType: string;
  eventFamily: string;
  exposureTier: string;
};

function parseShortFilter(
  raw: string | null,
  maxLen: number,
  message: string,
): string | Response {
  const value = raw ?? "";
  return value.length > maxLen ? badRequest(message) : value;
}

function parsePageInt(
  raw: string | null,
  fallback: number,
  min: number,
  max: number,
  name: string,
): number | Response {
  if (raw === null || raw === "") return fallback;
  if (!/^\d+$/.test(raw))
    return badRequest(`${name} must be a non-negative integer`);
  const parsed = Number(raw);
  if (!Number.isSafeInteger(parsed) || parsed < min || parsed > max)
    return badRequest(`${name} must be between ${min} and ${max}`);
  return parsed;
}

function parseOptionalTs(raw: string | null, name: string): string | Response {
  if (raw === null || raw === "") return "";
  return SHORT_TS.test(raw)
    ? raw.replace("T", " ")
    : badRequest(`${name} must be YYYY-MM-DD HH:MM:SS`);
}

function parseSessionPageFilters(
  url: URL,
  kind: SessionPageKind,
):
  | Pick<
      SessionPageParams,
      "idParam" | "outcome" | "signalType" | "eventFamily" | "exposureTier"
    >
  | Response {
  const idParam = parseShortFilter(
    url.searchParams.get(kind === "calls" ? "task_id" : "turn_id"),
    256,
    "task/turn id is too long",
  );
  if (idParam instanceof Response) return idParam;
  const outcome = parseShortFilter(
    url.searchParams.get("outcome"),
    64,
    "outcome filter is too long",
  );
  if (outcome instanceof Response) return outcome;
  const signalType = parseShortFilter(
    url.searchParams.get("signal") ?? url.searchParams.get("signal_type"),
    64,
    "signal filter is too long",
  );
  if (signalType instanceof Response) return signalType;
  const eventFamily = parseShortFilter(
    url.searchParams.get("event_family") ?? url.searchParams.get("family"),
    64,
    "event_family filter is too long",
  );
  if (eventFamily instanceof Response) return eventFamily;
  const exposureTier = parseShortFilter(
    url.searchParams.get("exposure_tier") ?? url.searchParams.get("tier"),
    32,
    "exposure_tier filter is too long",
  );
  if (exposureTier instanceof Response) return exposureTier;
  return { idParam, outcome, signalType, eventFamily, exposureTier };
}

function parseSessionPageParams(
  url: URL,
  kind: SessionPageKind,
): SessionPageParams | Response {
  const offset = parsePageInt(
    url.searchParams.get("offset"),
    0,
    0,
    MAX_SESSION_PAGE_OFFSET,
    "offset",
  );
  if (offset instanceof Response) return offset;
  const limit = parsePageInt(
    url.searchParams.get("limit"),
    SESSION_PAGE_SIZE,
    1,
    MAX_SESSION_PAGE_LIMIT,
    "limit",
  );
  if (limit instanceof Response) return limit;
  const afterTs = parseOptionalTs(url.searchParams.get("after_ts"), "after_ts");
  if (afterTs instanceof Response) return afterTs;
  const beforeTs = parseOptionalTs(
    url.searchParams.get("before_ts"),
    "before_ts",
  );
  if (beforeTs instanceof Response) return beforeTs;
  const filters = parseSessionPageFilters(url, kind);
  if (filters instanceof Response) return filters;
  return { offset, limit, afterTs, beforeTs, ...filters };
}

function buildSessionPageBound(
  kind: SessionPageKind,
  harness: string,
  session: string,
  page: SessionPageParams,
): Record<string, string> {
  const base = {
    harness,
    session,
    after_ts: page.afterTs,
    before_ts: page.beforeTs,
    limit: String(page.limit),
    offset: String(page.offset),
  };
  if (kind === "calls") {
    return { ...base, task_id: page.idParam, outcome: page.outcome };
  }
  if (kind === "safety") {
    return {
      ...base,
      event_family: page.eventFamily,
      exposure_tier: page.exposureTier,
    };
  }
  return { ...base, turn_id: page.idParam, signal_type: page.signalType };
}

function parseSessionIdentity(url: URL):
  | {
      harness: ReturnType<typeof isHarness> extends true
        ? never
        : Filters["harness"];
      session: string;
    }
  | Response {
  const harness = url.searchParams.get("harness") ?? "";
  const session = url.searchParams.get("session") ?? "";
  if (!isHarness(harness) || session === "" || session.length > 256)
    return badRequest("harness and session are required");
  return { harness, session };
}

function isTrustedRequest(request: Request, port: number): boolean {
  const url = new URL(request.url);
  const expectedHost = `${ADDRESS}:${url.port || port}`;
  if (url.hostname !== ADDRESS || request.headers.get("host") !== expectedHost)
    return false;
  const origin = request.headers.get("origin");
  return origin === null || origin === `http://${expectedHost}`;
}

function maxRangeDaysFor(
  url: URL,
  options?: { maxRangeDays?: number },
): number {
  if (options?.maxRangeDays !== undefined) return options.maxRangeDays;
  const view = url.searchParams.get("view") ?? "";
  return LONG_RANGE_VIEWS.has(view as ViewId)
    ? ROLLUP_MAX_RANGE_DAYS
    : RAW_MAX_RANGE_DAYS;
}

function validateUtcBounds(start: string, end: string): Response | null {
  if (!UTC.test(start) || !UTC.test(end))
    return badRequest("start and end must be RFC 3339 UTC timestamps");
  const rawStartMs = Date.parse(start);
  const rawEndMs = Date.parse(end);
  if (!Number.isFinite(rawStartMs) || !Number.isFinite(rawEndMs))
    return badRequest("start and end must be valid UTC timestamps");
  if (!(rawEndMs > rawStartMs)) return badRequest("start must be before end");
  return null;
}

function parseWindowRange(
  url: URL,
  options?: { maxRangeDays?: number },
): { start: string; end: string } | Response {
  const start = url.searchParams.get("start") ?? "";
  const end = url.searchParams.get("end") ?? "";
  const invalid = validateUtcBounds(start, end);
  if (invalid) return invalid;
  const window = LONG_RANGE_VIEWS.has(
    (url.searchParams.get("view") ?? "") as ViewId,
  )
    ? snapToUtcDays({ start, end })
    : { start, end };
  const span = Date.parse(window.end) - Date.parse(window.start);
  const maxDays = maxRangeDaysFor(url, options);
  if (span > maxDays * DAY_MS)
    return badRequest(`the selected range exceeds ${maxDays} days`);
  return window;
}

function validateOptionalParam(
  raw: string | null,
  valid: (value: string) => boolean,
  message: string,
): string | Response {
  if (raw === null || raw === "") return "";
  return valid(raw) ? raw : badRequest(message);
}

function parseIncludeUnattributed(
  raw: string | null,
): boolean | undefined | Response {
  if (raw === null || raw === "") return undefined;
  if (raw === "1") return true;
  if (raw === "0") return false;
  return badRequest("include_unattributed must be '0' or '1'");
}

function buildOptionalFilterPatch(parsed: {
  projectBucket: string;
  bucketClass: string;
  includeUnattributed: boolean | undefined;
  windowMode: string;
  hygiene: string;
}): Pick<
  Filters,
  | "project_bucket"
  | "bucket_class"
  | "include_unattributed"
  | "window_mode"
  | "hygiene"
> {
  return {
    ...(parsed.projectBucket ? { project_bucket: parsed.projectBucket } : {}),
    ...(parsed.bucketClass
      ? { bucket_class: parsed.bucketClass as BucketClassFilter }
      : {}),
    ...(parsed.includeUnattributed !== undefined
      ? { include_unattributed: parsed.includeUnattributed }
      : {}),
    ...(parsed.windowMode
      ? { window_mode: parsed.windowMode as WindowMode }
      : {}),
    ...(parsed.hygiene ? { hygiene: parsed.hygiene as SafetyHygiene } : {}),
  };
}

function parseOptionalFilters(
  url: URL,
):
  | Pick<
      Filters,
      | "project_bucket"
      | "bucket_class"
      | "include_unattributed"
      | "window_mode"
      | "hygiene"
    >
  | Response {
  const projectBucket = validateOptionalParam(
    url.searchParams.get("project_bucket"),
    isProjectBucket,
    "project_bucket must be 1-512 characters without control characters when provided",
  );
  if (projectBucket instanceof Response) return projectBucket;
  const bucketClass = validateOptionalParam(
    url.searchParams.get("bucket_class"),
    isBucketClassFilter,
    "bucket_class must be empty, 'all', 'all_attributed', an activity category, or a known bucket class",
  );
  if (bucketClass instanceof Response) return bucketClass;
  const includeUnattributed = parseIncludeUnattributed(
    url.searchParams.get("include_unattributed"),
  );
  if (includeUnattributed instanceof Response) return includeUnattributed;
  const windowMode = validateOptionalParam(
    url.searchParams.get("window_mode"),
    isWindowMode,
    "window_mode must be 'calendar' or 'active'",
  );
  if (windowMode instanceof Response) return windowMode;
  const hygiene = validateOptionalParam(
    url.searchParams.get("hygiene"),
    isSafetyHygiene,
    "hygiene must be 'all' or 'interactive'",
  );
  if (hygiene instanceof Response) return hygiene;
  return buildOptionalFilterPatch({
    projectBucket,
    bucketClass,
    includeUnattributed,
    windowMode,
    hygiene,
  });
}

export function parseFilters(
  url: URL,
  options?: { maxRangeDays?: number },
): Filters | Response {
  const range = parseWindowRange(url, options);
  if (range instanceof Response) return range;
  const harness = url.searchParams.get("harness") ?? "";
  if (harness !== "" && !isHarness(harness))
    return badRequest("harness must be empty (All) or a known harness");
  const extra = parseOptionalFilters(url);
  if (extra instanceof Response) return extra;
  return { ...range, harness, ...extra };
}

const viewScope = (id: ViewId, filters: Filters): Filters =>
  UNBUCKETED_VIEWS.has(id)
    ? {
        ...filters,
        project_bucket: undefined,
        bucket_class: undefined,
        include_unattributed: undefined,
      }
    : filters;

const toClickHouseTs = (iso: string): string =>
  iso.replace("T", " ").replace("Z", "");

const bindIfUsed = (
  bound: Record<string, string>,
  sql: string,
  key: string,
  present: boolean,
  value: string,
): void => {
  if (present || sql.includes(`{${key}:String}`)) bound[key] = value;
};

const params = (
  filters: Filters,
  queries?: ViewQueries,
): Record<string, string> => {
  const bound: Record<string, string> = {
    start: toClickHouseTs(filters.start),
    end: toClickHouseTs(filters.end),
    harness: filters.harness,
  };
  const sql = queries ? Object.values(queries).join("\n") : "";
  bindIfUsed(
    bound,
    sql,
    "project_bucket",
    filters.project_bucket !== undefined,
    filters.project_bucket ?? "",
  );
  bindIfUsed(
    bound,
    sql,
    "bucket_class",
    filters.bucket_class !== undefined,
    filters.bucket_class ?? "",
  );
  bindIfUsed(
    bound,
    sql,
    "include_unattributed",
    filters.include_unattributed !== undefined,
    filters.include_unattributed ? "1" : "0",
  );
  return bound;
};

function routeCountBound(filters: Filters): Record<string, string> {
  const endMs = Date.parse(filters.end);
  const startMs = Math.max(
    Date.parse(filters.start),
    endMs - SNAPSHOT_DAYS * DAY_MS,
  );
  return {
    start: toClickHouseTs(new Date(startMs).toISOString()),
    end: toClickHouseTs(filters.end),
    harness: filters.harness,
  };
}

export function ttlCache<T>(
  ttlMs: number,
  maxEntries: number,
  now: () => number,
): (key: string, load: () => Promise<T>, force?: boolean) => Promise<T> {
  const entries = new Map<string, { at: number; value: Promise<T> }>();
  return (key, load, force = false) => {
    const at = now();
    for (const [entry, { at: stored }] of entries)
      if (at - stored > ttlMs) entries.delete(entry);
    if (!force) {
      const hit = entries.get(key);
      if (hit) return hit.value;
    }
    const value = load();
    entries.set(key, { at, value });
    value.catch(() => {
      if (entries.get(key)?.value === value) entries.delete(key);
    });
    if (entries.size > maxEntries) entries.delete(entries.keys().next().value!);
    return value;
  };
}

async function loadRegistry(query: Query): Promise<Registry> {
  const { signals, support, routes, strays, exclusions, harnesses } =
    await batch(query, {
      signals:
        "SELECT signal, view, view_title, title, question, unit, formula, scope FROM introspection.signals ORDER BY sort",
      support:
        "SELECT signal, harness, harness_label, route, alignment, note FROM introspection.signal_support ORDER BY signal, harness",
      routes:
        "SELECT route, harness, harness_label, source, match, expect, description FROM introspection.signal_routes ORDER BY route, harness",
      strays:
        "SELECT stray, harness, source, match, reason FROM introspection.signal_strays ORDER BY stray",
      exclusions:
        "SELECT signal, view, title, missing, reason FROM introspection.signal_exclusions ORDER BY signal",
      harnesses:
        "SELECT harness, label, enabled FROM introspection.harnesses ORDER BY harness",
    });
  if (!signals || signals.length === 0)
    throw new Error("signal support registry is empty; run facts install");
  const registry = {
    signals,
    support,
    routes,
    strays,
    exclusions,
    harnesses,
  } as unknown as Omit<Registry, "hidden">;
  if (enabledHarnesses(registry).length === 0)
    throw new Error("no harness is enabled; run facts install");
  return { ...registry, hidden: hiddenSignals(registry) };
}

const toBucketFacet = (row: Row): BucketFacet => ({
  project_bucket: String(row["project_bucket"] ?? ""),
  bucket_class: isBucketClass(String(row["bucket_class"] ?? ""))
    ? (String(row["bucket_class"]) as BucketClass)
    : "unattributed",
  tasks: Number(row["tasks"] ?? 0),
  active_days: Number(row["active_days"] ?? 0),
  total_tokens: Number(row["total_tokens"] ?? 0),
});

const toBucketClassFacet = (row: Row): BucketClassFacet => ({
  bucket_class: isBucketClass(String(row["bucket_class"] ?? ""))
    ? (String(row["bucket_class"]) as BucketClass)
    : "unattributed",
  buckets: Number(row["buckets"] ?? 0),
  tasks: Number(row["tasks"] ?? 0),
  total_tokens: Number(row["total_tokens"] ?? 0),
});

async function loadFacets(
  query: Query,
  queriedAt: string,
): Promise<FacetsResponse> {
  const { data, errors } = await batchSettled(query, FACET_QUERIES);
  const failed = Object.values(errors)[0];
  if (failed !== undefined) throw new Error(failed);
  return {
    queriedAt,
    buckets: (data["buckets"] ?? [])
      .map(toBucketFacet)
      .filter((row) => row.project_bucket !== ""),
    bucket_classes: (data["bucket_classes"] ?? []).map(toBucketClassFacet),
  };
}

function needsRetainedSafety(
  _filters: Filters,
  _withinSnapshots: boolean,
  _nowMs: number,
  _activeLookbackWithinSnapshots = false,
): boolean {
  // Always serve overview/safety from bounded safety_events_snapshot (90d horizon)
  // rather than the unpushed live introspection.safety_events view, which OOMs ClickHouse.
  return false;
}

type ActiveSafetyLookback = {
  fitsSnapshots: boolean;
  floorDay: string | null;
};

const EMPTY_ACTIVE_LOOKBACK: ActiveSafetyLookback = {
  fitsSnapshots: true,
  floorDay: null,
};

function parseActiveLookbackRow(
  row: Row | undefined,
  nowMs: number,
): ActiveSafetyLookback {
  if (!row) return EMPTY_ACTIVE_LOOKBACK;
  const activeDays = Number(row["active_days"] ?? 0);
  const oldest = String(row["oldest_day"] ?? "");
  if (activeDays <= 0 || !oldest) return EMPTY_ACTIVE_LOOKBACK;
  const oldestMs = Date.parse(`${oldest}T00:00:00Z`);
  if (!Number.isFinite(oldestMs)) return EMPTY_ACTIVE_LOOKBACK;
  return {
    fitsSnapshots: oldestMs >= nowMs - (SNAPSHOT_DAYS - 1) * DAY_MS,
    floorDay: oldest,
  };
}

const isActiveSafetyView = (
  id: Exclude<ViewId, "pipeline">,
  filters: Filters,
  withinSnapshots: boolean,
): boolean =>
  (filters.window_mode ?? "calendar") === "active" &&
  (id === "safety" || (id === "overview" && withinSnapshots));

async function resolveActiveSafetyLookback(
  query: Query,
  id: Exclude<ViewId, "pipeline">,
  filters: Filters,
  withinSnapshots: boolean,
  nowMs: number,
): Promise<ActiveSafetyLookback> {
  if (!isActiveSafetyView(id, filters, withinSnapshots))
    return EMPTY_ACTIVE_LOOKBACK;
  const sql = safetyActiveLookbackBoundsQuery(
    id === "safety" ? (filters.hygiene ?? "all") : "all",
  );
  const rows = await query(sql, params(filters, { bounds: sql })).catch(
    () => [],
  );
  const parsed = parseActiveLookbackRow(rows[0], nowMs);
  return withinSnapshots ? parsed : { ...parsed, fitsSnapshots: false };
}

function queriesFor(
  id: Exclude<ViewId, "pipeline">,
  filters: Filters,
  withinSnapshots: boolean,
  nowMs: number,
  activeLookback: ActiveSafetyLookback = EMPTY_ACTIVE_LOOKBACK,
): ViewQueries {
  return viewQueriesFor(id, filters.window_mode ?? "calendar", {
    useRetainedSafety: needsRetainedSafety(
      filters,
      withinSnapshots,
      nowMs,
      activeLookback.fitsSnapshots,
    ),
    hygiene: filters.hygiene ?? "all",
    activeLookbackFloor: activeLookback.floorDay,
  });
}

const routeCountKey = (bound: Record<string, string>) =>
  `${bound["start"]}|${bound["end"]}`;

const unroutedKey = (bound: Record<string, string>) =>
  `unrouted|${bound["start"]}|${bound["end"]}|${bound["harness"] ?? ""}`;

const TASK_DIAGNOSTICS_REF = /\bintrospection\.task_diagnostics_snapshot\b/;
const SNAPSHOT_TABLE_REF = /\bintrospection\.\w+_snapshot\b/;

function snapshotDatasets(
  id: Exclude<ViewId, "pipeline">,
  queries: ViewQueries,
): string[] {
  if (id === "cost") return [];
  return Object.entries(queries)
    .filter(
      ([name, sql]) =>
        !(id === "verification" && name === "by_project") &&
        !(
          id === "overview" &&
          (name === "theme_health" || name === "theme_pockets")
        ) &&
        SNAPSHOT_TABLE_REF.test(sql),
    )
    .map(([name]) => name);
}

const coverageReasonFor = (
  id: Exclude<ViewId, "pipeline">,
): SnapshotCoverage["reason"] =>
  id === "verification" ? "verification" : "snapshot_horizon";

function overviewPriorBaselineCoverage(
  datasets: string[],
  filters: Filters,
  endMs: number,
  horizonMs: number,
): SnapshotCoverage | undefined {
  const startMs = Date.parse(filters.start);
  const rangeDays = Math.max(1, Math.round((endMs - startMs) / DAY_MS));
  const priorDays = Math.min(42, Math.max(14, rangeDays * 3));
  const priorStartMs = startMs - priorDays * DAY_MS;
  if (!Number.isFinite(priorStartMs) || priorStartMs >= horizonMs)
    return undefined;
  const priorDatasets = datasets.filter(
    (name) => name === "cost_drivers" || name === "cost_by_work_type",
  );
  if (priorDatasets.length === 0) return undefined;
  const horizonStart = new Date(horizonMs).toISOString();
  return {
    source: "task_diagnostics_snapshot",
    horizonDays: SNAPSHOT_DAYS,
    horizonStart,
    coveredStart: horizonStart,
    state: "partial",
    reason: "snapshot_horizon",
    scope: "datasets",
    datasets: priorDatasets,
    canRestoreByClearingFilters: false,
  };
}

function snapshotCoverageFor(
  id: Exclude<ViewId, "pipeline">,
  queries: ViewQueries,
  filters: Filters,
  withinSnapshots: boolean,
  nowMs: number,
): SnapshotCoverage | undefined {
  const datasets = snapshotDatasets(id, queries);
  if (datasets.length === 0) return undefined;
  const horizonMs = nowMs - SNAPSHOT_DAYS * DAY_MS;
  const endMs = Date.parse(filters.end);
  if (withinSnapshots && endMs > horizonMs) {
    return id === "overview"
      ? overviewPriorBaselineCoverage(datasets, filters, endMs, horizonMs)
      : undefined;
  }
  const horizonStart = new Date(horizonMs).toISOString();
  const state = endMs <= horizonMs ? "unavailable" : "partial";
  const usesDiagnostics = datasets.some((name) =>
    TASK_DIAGNOSTICS_REF.test(queries[name]!),
  );
  return {
    source: usesDiagnostics ? "task_diagnostics_snapshot" : "fact_snapshots",
    horizonDays: SNAPSHOT_DAYS,
    horizonStart,
    coveredStart: state === "unavailable" ? filters.end : horizonStart,
    state,
    reason: coverageReasonFor(id),
    scope:
      id === "safety" || datasets.length === Object.keys(queries).length
        ? "view"
        : "datasets",
    datasets,
    canRestoreByClearingFilters: false,
  };
}

function standardDatasetStatus(
  data: Record<string, Row[]>,
  errors: Record<string, string>,
  coverage: SnapshotCoverage | undefined,
): Record<string, DatasetStatus> {
  const skipped = new Set(
    coverage?.state === "unavailable" ? coverage.datasets : [],
  );
  const status: Record<string, DatasetStatus> = {};
  for (const name of Object.keys(data)) {
    if (name in errors) status[name] = "error";
    else if (skipped.has(name)) status[name] = "skipped_historical";
    else status[name] = "available";
  }
  return status;
}

const PIPELINE_DATASET_SOURCES: Record<string, readonly string[]> = {
  coverage: ["coverage"],
  coverage_summary: ["coverage"],
  coverage_states: ["coverage"],
  coverage_by_view: ["coverage"],
  unrouted: ["unrouted"],
  unrouted_summary: ["unrouted"],
  loader_exceptions: ["loaders"],
  freshness_exceptions: ["freshness"],
  spool_status: ["spool_status"],
  spool_exceptions: ["spool_status"],
  spool_summary: ["spool_status"],
};

function pipelineDatasetStatus(
  data: Record<string, Row[]>,
  errors: Record<string, string>,
): Record<string, DatasetStatus> {
  const status: Record<string, DatasetStatus> = {};
  for (const name of Object.keys(data)) {
    const sources = PIPELINE_DATASET_SOURCES[name] ?? [name];
    status[name] = sources.some((key) => key in errors) ? "error" : "available";
  }
  return status;
}

function runnableQueries(
  queries: ViewQueries,
  useSnapshots: boolean,
  coverage: SnapshotCoverage | undefined,
): ViewQueries {
  const active =
    coverage?.state === "unavailable"
      ? Object.fromEntries(
          Object.entries(queries).filter(
            ([name]) => !coverage.datasets.includes(name),
          ),
        )
      : queries;
  return useSnapshots ? active : live(active);
}

function emptyDataFor(queries: ViewQueries): Record<string, Row[]> {
  return Object.fromEntries(Object.keys(queries).map((name) => [name, []]));
}

function refresherScopeFor(
  executed: ViewQueries,
  useSnapshots: boolean,
  coverage: SnapshotCoverage | undefined,
): string[] {
  const scope = refreshersFor(executed, useSnapshots);
  if (useSnapshots || coverage?.state !== "partial") return scope;
  return [
    ...new Set([
      ...scope,
      "refresh_task_diagnostics_history",
      "refresh_task_diagnostics_recent",
    ]),
  ];
}

function attachViewVerdict(
  id: Exclude<ViewId, "pipeline">,
  data: Record<string, Row[]>,
  errors: Record<string, string>,
  windowMode: Filters["window_mode"],
): { data: Record<string, Row[]>; verdict?: ViewVerdict } {
  const mode = windowMode ?? "calendar";
  if (id === "overview") {
    if ("trends" in errors) return { data };
    const verdict = buildOverviewVerdict(
      data["trends"] ?? [],
      data["daily"] ?? [],
      mode,
      data["theme_health"] ?? [],
    );
    return { data: { ...data, verdict: [verdict] }, verdict };
  }
  if ("trend" in errors) return { data };
  const verdict = buildThemeVerdict(
    id,
    data["trend"] ?? [],
    data["daily"] ?? [],
    mode,
  );
  return { data: { ...data, verdict: [verdict] }, verdict };
}

const hasSessionSnapshotRows = (data: Record<string, Row[]>): boolean =>
  ["tasks", "usage", "calls", "signals", "safety"].some(
    (key) => (data[key]?.length ?? 0) > 0,
  );

const pageTotal = (result: Record<string, Row[]>): number =>
  Number(result["total"]?.[0]?.["total"] ?? 0);

const isUnfilteredSessionPage = (page: SessionPageParams): boolean =>
  page.idParam === "" &&
  page.afterTs === "" &&
  page.beforeTs === "" &&
  page.outcome === "" &&
  page.signalType === "" &&
  page.eventFamily === "" &&
  page.exposureTier === "";

async function sessionPredatesSnapshot(
  query: Query,
  harness: string,
  session: string,
): Promise<boolean> {
  const rows = await query(SESSION_PREDATES_SNAPSHOT_QUERY, {
    harness,
    session,
  });
  return Number(rows[0]?.["predates"] ?? 0) === 1;
}

const SESSION_LIVE_CONCURRENCY = 2;

const LIVE_SESSION_WHERE =
  /(FROM introspection\.(?:usage_events|tool_calls|model_calls|user_signals|safety_events)\s+WHERE\s+)(harness = \{harness:String\})/g;

type SessionBounds =
  { found: false } | { found: true; minTs: string; maxTs: string };

async function sessionBounds(
  query: Query,
  harness: string,
  session: string,
): Promise<SessionBounds | null> {
  const rows = await query(SESSION_BOUNDS_QUERY, { harness, session });
  const row = rows[0];
  if (!row || row["found"] === undefined) return null;
  if (Number(row["found"]) === 0) return { found: false };
  const minTs = String(row["min_ts"] ?? "");
  const maxTs = String(row["max_ts"] ?? "");
  if (!minTs || !maxTs) return null;
  return { found: true, minTs, maxTs };
}

function boundLiveSessionQueries(
  queries: ViewQueries,
  bounds: SessionBounds | null,
): { queries: ViewQueries; extraParams: Record<string, string> } {
  const liveQueries = live(queries);
  if (!bounds || !bounds.found)
    return { queries: liveQueries, extraParams: {} };
  const tsClause =
    "ts >= {ts_start:DateTime64(9, 'UTC')} AND ts <= {ts_end:DateTime64(9, 'UTC')} AND ";
  return {
    queries: Object.fromEntries(
      Object.entries(liveQueries).map(([name, sql]) => [
        name,
        sql.replace(LIVE_SESSION_WHERE, `$1${tsClause}$2`),
      ]),
    ),
    extraParams: { ts_start: bounds.minTs, ts_end: bounds.maxTs },
  };
}

const emptySessionPage = (): Record<string, Row[]> => ({
  rows: [],
  total: [{ total: 0 }],
});

async function runLiveSessionQueries(
  query: Query,
  queries: ViewQueries,
  bound: Record<string, string>,
  identity: { harness: string; session: string },
  emptyFallback: () => Record<string, Row[]>,
): Promise<Record<string, Row[]>> {
  const bounds = await sessionBounds(query, identity.harness, identity.session);
  if (bounds && !bounds.found) return emptyFallback();
  // Keep safety queries on safety_events_snapshot even for aged/straddling sessions so
  // live introspection.safety_events (which cannot push down session_id) never OOMs ClickHouse.
  const nonSafety: ViewQueries = {};
  const safetyOnly: ViewQueries = {};
  for (const [name, sql] of Object.entries(queries)) {
    if (name === "safety" || name === "safety_summary") safetyOnly[name] = sql;
    else nonSafety[name] = sql;
  }
  const { queries: boundedNonSafety, extraParams } = boundLiveSessionQueries(
    nonSafety,
    bounds,
  );
  const mergedQueries: ViewQueries = { ...boundedNonSafety, ...safetyOnly };
  const settled = await batchSettled(
    query,
    mergedQueries,
    { ...bound, ...extraParams },
    undefined,
    SESSION_LIVE_CONCURRENCY,
  );
  return { ...emptyDataFor(queries), ...settled.data };
}

async function resolveSessionData(
  query: Query,
  harness: string,
  session: string,
): Promise<{
  data: Record<string, Row[]>;
  source: "snapshot" | "live";
  predatesSnapshot: boolean;
}> {
  const identity = { harness, session };
  const bound = { harness, session };
  if (await sessionPredatesSnapshot(query, harness, session)) {
    return {
      data: await runLiveSessionQueries(
        query,
        SESSION_QUERIES,
        bound,
        identity,
        () => emptyDataFor(SESSION_QUERIES),
      ),
      source: "live",
      predatesSnapshot: true,
    };
  }
  const snap = await batch(query, SESSION_QUERIES, bound);
  if (hasSessionSnapshotRows(snap))
    return { data: snap, source: "snapshot", predatesSnapshot: false };
  return {
    data: await runLiveSessionQueries(
      query,
      SESSION_QUERIES,
      bound,
      identity,
      () => emptyDataFor(SESSION_QUERIES),
    ),
    source: "live",
    predatesSnapshot: false,
  };
}

async function resolveSessionPageData(
  query: Query,
  kind: SessionPageKind,
  identity: { harness: string; session: string },
  page: SessionPageParams,
): Promise<Record<string, Row[]>> {
  const queries =
    kind === "calls"
      ? SESSION_CALLS_PAGE_QUERIES
      : kind === "safety"
        ? SESSION_SAFETY_PAGE_QUERIES
        : SESSION_SIGNALS_PAGE_QUERIES;
  const bound = buildSessionPageBound(
    kind,
    identity.harness,
    identity.session,
    page,
  );
  if (
    await sessionPredatesSnapshot(query, identity.harness, identity.session)
  ) {
    if (kind === "safety") {
      // Safety snapshot covers 90d without OOMing ClickHouse on unpushed live safety_events.
      const settled = await batchSettled(query, queries, bound);
      return { ...emptySessionPage(), ...settled.data };
    }
    return runLiveSessionQueries(
      query,
      queries,
      bound,
      identity,
      emptySessionPage,
    );
  }
  const snap = await batch(query, queries, bound);
  if (kind === "safety") return snap;
  const inSnapshot =
    pageTotal(snap) > 0 ||
    (!isUnfilteredSessionPage(page) &&
      pageTotal(
        await batch(
          query,
          { total: queries.total },
          buildSessionPageBound(kind, identity.harness, identity.session, {
            ...page,
            afterTs: "",
            beforeTs: "",
            idParam: "",
            outcome: "",
            signalType: "",
            eventFamily: "",
            exposureTier: "",
          }),
        ),
      ) > 0);
  return inSnapshot
    ? snap
    : runLiveSessionQueries(query, queries, bound, identity, emptySessionPage);
}

export function createApp(
  overrides: Partial<Dependencies> = {},
): (request: Request) => Promise<Response> {
  const dependencies: Dependencies = {
    query:
      overrides.query ??
      clickhouse(clickhouseUrl(), fetch, credentialsFromEnv()),
    assets: new Map(),
    now: () => new Date(),
    port: overrides.port ?? dashboardPort(),
    ...overrides,
  };
  const { query } = dependencies;
  const clock = () => dependencies.now().getTime();
  const registryCache = ttlCache<Registry>(REGISTRY_TTL_MS, 1, clock);
  const facetsCache = ttlCache<FacetsResponse>(REGISTRY_TTL_MS, 1, clock);
  const registry = (force = false): Promise<Registry> =>
    registryCache("registry", () => loadRegistry(query), force);
  const facets = (force = false): Promise<FacetsResponse> =>
    facetsCache(
      "facets",
      () => loadFacets(query, dependencies.now().toISOString()),
      force,
    );

  const routeCountCache = ttlCache<RouteCounts>(
    SHARED_TTL_MS,
    CACHE_ENTRIES,
    clock,
  );
  const checkCache = ttlCache<Row[]>(SHARED_TTL_MS, CACHE_ENTRIES, clock);
  const unroutedCache = ttlCache<Unrouted>(SHARED_TTL_MS, CACHE_ENTRIES, clock);

  const refreshersCache = ttlCache<Row[]>(SHARED_TTL_MS, 1, clock);
  const factsAsOf = (
    scope: string[] | null,
    force = false,
  ): Promise<ViewResponse["asOf"]> =>
    refreshersCache("facts", () => query(REFRESHERS), force)
      .then((rows) => asOfFor(rows, scope))
      .catch(() => null);

  const scopedQuery = (signal?: AbortSignal): Query =>
    signal
      ? (sql, bound, inner) =>
          query(sql, bound, inner ? AbortSignal.any([signal, inner]) : signal)
      : query;

  async function loadStandardView(
    id: Exclude<ViewId, "pipeline">,
    requested: Filters,
    withinSnapshots: boolean,
    refresh: boolean,
    reqQuery: Query,
  ): Promise<{
    data: Record<string, Row[]>;
    errors: Record<string, string>;
    datasetStatus: Record<string, DatasetStatus>;
    asOf: Promise<ViewResponse["asOf"]>;
    verdict?: ViewVerdict;
    coverage?: SnapshotCoverage;
  }> {
    const filters = viewScope(id, requested);
    const nowMs = dependencies.now().getTime();
    const activeLookback = await resolveActiveSafetyLookback(
      reqQuery,
      id,
      filters,
      withinSnapshots,
      nowMs,
    );
    const queries = queriesFor(
      id,
      filters,
      withinSnapshots,
      nowMs,
      activeLookback,
    );
    const useSnapshots = withinSnapshots || LONG_RANGE_VIEWS.has(id);
    const coverage = snapshotCoverageFor(
      id,
      queries,
      filters,
      withinSnapshots,
      nowMs,
    );
    const executed = runnableQueries(queries, useSnapshots, coverage);
    const bound = params(filters, executed);
    const asOf = factsAsOf(
      refresherScopeFor(executed, useSnapshots, coverage),
      refresh,
    );
    const settled = await batchSettled(reqQuery, executed, bound);
    const names = Object.keys(executed);
    if (names.length > 0 && Object.keys(settled.errors).length === names.length)
      throw new Error(Object.values(settled.errors)[0]);
    const rawData: Record<string, Row[]> = {
      ...emptyDataFor(queries),
      ...settled.data,
    };
    const classified = applyTrendClassificationToViewData(
      id,
      rawData,
      filters.window_mode ?? "calendar",
      filters.end,
    );
    const attached = attachViewVerdict(
      id,
      classified,
      settled.errors,
      filters.window_mode,
    );
    return {
      ...attached,
      errors: settled.errors,
      datasetStatus: standardDatasetStatus(
        attached.data,
        settled.errors,
        coverage,
      ),
      asOf,
      ...(coverage ? { coverage } : {}),
    };
  }

  async function view(
    id: ViewId,
    filters: Filters,
    refresh = false,
    signal?: AbortSignal,
  ): Promise<ViewResponse> {
    const reqQuery = scopedQuery(signal);
    const started = performance.now();
    const reg = await registry(refresh);
    const registryDone = performance.now();
    const countsMs = { value: 0 };
    const countParams = routeCountBound(filters);
    const counts = routeCountCache(
      routeCountKey(countParams),
      () => routeCounts(query, reg, countParams),
      refresh,
    );
    counts.then(
      () => {
        countsMs.value = performance.now() - registryDone;
      },
      () => undefined,
    );
    const withinSnapshots =
      Date.parse(filters.start) >=
      dependencies.now().getTime() - (SNAPSHOT_DAYS + 1) * DAY_MS;
    const loaded =
      id === "pipeline"
        ? await (async () => {
            const bound = params(viewScope(id, filters));
            const asOf = factsAsOf(null, refresh);
            const res = await pipelineData(
              reqQuery,
              reg,
              bound,
              withinSnapshots,
              {
                counts,
                sanitization: checkCache(
                  `sanitization|${bound["start"]}|${bound["end"]}|${bound["harness"] ?? ""}`,
                  () => sanitizationRows(query, bound),
                  refresh,
                ),
                unrouted: unroutedCache(
                  unroutedKey(bound),
                  () => unroutedRows(query, reg, bound),
                  refresh,
                ),
              },
            );
            return {
              ...res,
              datasetStatus: pipelineDatasetStatus(res.data, res.errors),
              asOf,
              verdict: undefined,
              coverage: undefined,
            };
          })()
        : await loadStandardView(
            id,
            filters,
            withinSnapshots,
            refresh,
            reqQuery,
          );
    const sqlDone = performance.now();
    const totals = await counts.catch((error: unknown) => {
      loaded.errors["route_counts"] = shortMessage(error);
      return null;
    });
    const contributed = totals ? contributions(reg, totals) : {};
    return {
      view: id,
      filters,
      queriedAt: dependencies.now().toISOString(),
      elapsedMs: Math.round(performance.now() - started),
      timings: {
        registryMs: Math.round(registryDone - started),
        routeCountsMs: Math.round(countsMs.value),
        sqlMs: Math.round(sqlDone - registryDone),
      },
      asOf: await loaded.asOf,
      data: loaded.data,
      errors: loaded.errors,
      datasetStatus: loaded.datasetStatus,
      thresholds: { minRateN: MIN_RATE_N },
      contributions: contributed,
      ...(loaded.verdict ? { verdict: loaded.verdict } : {}),
      ...(loaded.coverage ? { coverage: loaded.coverage } : {}),
    };
  }

  async function viewResponse(
    url: URL,
    signal?: AbortSignal,
  ): Promise<Response> {
    const id = url.searchParams.get("view") ?? "";
    if (!isViewId(id)) return badRequest("view must be a known view");
    const filters = parseFilters(url);
    if (filters instanceof Response) return filters;
    const refresh = url.searchParams.get("refresh") === "1";
    if (
      filters.harness !== "" &&
      !enabledHarnesses(await registry(refresh)).includes(filters.harness)
    )
      return badRequest("harness is not enabled on this machine");
    return json(await view(id, filters, refresh, signal));
  }

  async function sessionResponse(
    url: URL,
    signal?: AbortSignal,
  ): Promise<Response> {
    const harness = url.searchParams.get("harness") ?? "";
    const session = url.searchParams.get("session") ?? "";
    if (!isHarness(harness) || session === "" || session.length > 256)
      return badRequest("harness and session are required");
    if (!enabledHarnesses(await registry()).includes(harness))
      return badRequest("harness is not enabled on this machine");
    const { data, source, predatesSnapshot } = await resolveSessionData(
      scopedQuery(signal),
      harness,
      session,
    );
    const response: SessionResponse = {
      harness,
      session,
      queriedAt: dependencies.now().toISOString(),
      source,
      ...(predatesSnapshot ? { predatesSnapshot: true } : {}),
      diagnosticsHorizonDays: SNAPSHOT_DAYS,
      data,
    };
    return json(response);
  }

  async function sessionPageResponse(
    url: URL,
    kind: SessionPageKind,
    signal?: AbortSignal,
  ): Promise<Response> {
    const id = parseSessionIdentity(url);
    if (id instanceof Response) return id;
    if (!enabledHarnesses(await registry()).includes(id.harness as never))
      return badRequest("harness is not enabled on this machine");
    const page = parseSessionPageParams(url, kind);
    if (page instanceof Response) return page;
    const result = await resolveSessionPageData(
      scopedQuery(signal),
      kind,
      { harness: id.harness, session: id.session },
      page,
    );
    const body: SessionPageResponse = {
      harness: id.harness as SessionPageResponse["harness"],
      session: id.session,
      offset: page.offset,
      limit: page.limit,
      total: pageTotal(result),
      rows: result["rows"] ?? [],
    };
    return json(body);
  }

  async function healthResponse(signal?: AbortSignal): Promise<Response> {
    const checkedAt = dependencies.now().toISOString();
    try {
      await scopedQuery(signal)("SELECT 1 AS ok");
      return json({ status: "ok", clickhouse: "ok", checkedAt });
    } catch (error) {
      return json(
        {
          status: "error",
          clickhouse: "unreachable",
          error: error instanceof Error ? error.message : "query failed",
          checkedAt,
        },
        503,
      );
    }
  }

  const apiRoutes: Record<
    string,
    (url: URL, signal?: AbortSignal) => Promise<Response>
  > = {
    "/api/registry": async (url) =>
      json(await registry(url.searchParams.get("refresh") === "1")),
    "/api/facets": async (url) =>
      json(await facets(url.searchParams.get("refresh") === "1")),
    "/api/view": (url, signal) => viewResponse(url, signal),
    "/api/session": (url, signal) => sessionResponse(url, signal),
    "/api/session/calls": (url, signal) =>
      sessionPageResponse(url, "calls", signal),
    "/api/session/signals": (url, signal) =>
      sessionPageResponse(url, "signals", signal),
    "/api/session/safety": (url, signal) =>
      sessionPageResponse(url, "safety", signal),
  };

  async function apiResponse(
    url: URL,
    signal?: AbortSignal,
  ): Promise<Response | undefined> {
    if (url.pathname === "/api/health") return await healthResponse(signal);
    const handler = apiRoutes[url.pathname];
    if (!handler) return undefined;
    try {
      return await handler(url, signal);
    } catch (error) {
      return json(
        { error: error instanceof Error ? error.message : "query failed" },
        503,
      );
    }
  }

  async function assetResponse(request: Request, url: URL): Promise<Response> {
    if (url.pathname.startsWith("/api/"))
      return json({ error: "not found" }, 404);
    const route = url.pathname.slice(1);
    const assetPath =
      route === "" ||
      route === "session" ||
      isViewId(route) ||
      (DETAIL_PATHS as readonly string[]).includes(route) ||
      (PAGE_PATHS as readonly string[]).includes(route)
        ? "/index.html"
        : url.pathname;
    const asset = dependencies.assets.get(assetPath);
    if (!asset) return json({ error: "not found" }, 404);
    return new Response(
      request.method === "HEAD" ? null : await asset.clone().arrayBuffer(),
      { headers: new Headers(asset.headers) },
    );
  }

  return async (request) => {
    if (!isTrustedRequest(request, dependencies.port))
      return json({ error: "untrusted host or origin" }, 403);
    if (request.method !== "GET" && request.method !== "HEAD")
      return json({ error: "method not allowed" }, 405);
    const url = new URL(request.url);
    return (
      (await apiResponse(url, request.signal)) ?? assetResponse(request, url)
    );
  };
}

if (import.meta.main) {
  const assets = await loadAssets(securityHeaders);
  const port = dashboardPort();
  const app = createApp({ assets, port });
  Bun.serve({ hostname: ADDRESS, port, fetch: app, idleTimeout: 120 });
  void app(
    new Request(`http://${ADDRESS}:${port}/api/registry`, {
      headers: { host: `${ADDRESS}:${port}` },
    }),
  );
  console.log(`Dashboard listening on http://${ADDRESS}:${port}`);
}
