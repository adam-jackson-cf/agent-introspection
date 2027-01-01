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
  clickhouseLanes,
  clickhouseUrl,
  credentialsFromEnv,
  dashboardPort,
  live,
  shortMessage,
  SNAPSHOT_DAYS,
  type Query,
  type QueryLanes,
} from "./server/clickhouse";
import {
  asOfFor,
  readyPipelineRollups,
  REFRESHERS,
  refreshersFor,
} from "./server/refreshers";
import { enabledHarnesses, hiddenSignals } from "./src/harness-scope";
import {
  contributions,
  FRESHNESS,
  isWholeUtcDayWindow,
  PARITY,
  PIPELINE_RAW_SPOOL,
  pipelineData,
  routeCounts,
  SANITIZATION_BY_HARNESS,
  sanitizationBundle,
  sanitizationRows,
  UNREGISTERED_SERVICES,
  unroutedRows,
  type RouteCounts,
  type SanitizationBundle,
  type Unrouted,
} from "./server/pipeline";
import {
  applyTrendClassificationToViewData,
  buildOverviewVerdict,
  buildThemeVerdict,
  FACET_QUERIES,
  MIN_RATE_N,
  safetyActiveLookbackBoundsQuery,
  viewQueriesFor,
  type ViewQueries,
} from "./server/views";
import {
  pageTotal,
  parseSessionIdentity,
  parseSessionPageParams,
  resolveSessionData,
  resolveSessionPageData,
  type SessionPageKind,
} from "./server/session-service";
import { loadAssets, precompressedAssetBody } from "./server/assets";
import { sanitizeResponseJson } from "./server/egress-redact";
import {
  acceptsGzip,
  isTrustedRequest,
  jsonResponse,
  LOOPBACK_ADDRESS,
  maybeCompressResponse,
  preSanitizedJsonResponse,
  resolveAllowedHosts,
  securityHeaders,
} from "./server/trust";

export { resolveAllowedHosts, securityHeaders };

const DAY_MS = 86_400_000;
const RAW_MAX_RANGE_DAYS = 92;
const WHOLE_UTC_DAY_SNAP_DAYS = 1;
const ROLLUP_MAX_RANGE_DAYS = 730 + WHOLE_UTC_DAY_SNAP_DAYS;
const REGISTRY_TTL_MS = 60_000;
const FACETS_TTL_MS = 300_000;
const RAW_PIPELINE_TTL_MS = 60_000;
const SHARED_TTL_MS = 600_000;
const SHARED_FILL_TIMEOUT_MS = 35_000;
const CACHE_ENTRIES = 32;
const UTC = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/;

type CachedPayload<T> = {
  data: T;
  json: string;
  status: number;
};

function toCachedPayload<T>(data: T): CachedPayload<T> {
  try {
    return { data, json: sanitizeResponseJson(data), status: 200 };
  } catch {
    return {
      data,
      json: JSON.stringify({
        error: "Response blocked by fail-closed egress sanitization",
      }),
      status: 500,
    };
  }
}

type Dependencies = {
  query: Query;
  assets: Map<string, Response>;
  now: () => Date;
  port: number | (() => number);
  host?: string;
  allowedHosts?: readonly string[];
};

const badRequest = (message: string) => jsonResponse({ error: message }, 400);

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
    const hit = !force ? entries.get(key) : undefined;
    if (hit) return hit.value;
    const value = load();
    entries.delete(key);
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

type ActiveSafetyLookback = {
  floorDay: string | null;
};

const EMPTY_ACTIVE_LOOKBACK: ActiveSafetyLookback = {
  floorDay: null,
};

function parseActiveLookbackRow(row: Row | undefined): ActiveSafetyLookback {
  if (!row) return EMPTY_ACTIVE_LOOKBACK;
  const activeDays = Number(row["active_days"] ?? 0);
  const oldest = String(row["oldest_day"] ?? "");
  if (activeDays <= 0 || !oldest) return EMPTY_ACTIVE_LOOKBACK;
  const oldestMs = Date.parse(`${oldest}T00:00:00Z`);
  if (!Number.isFinite(oldestMs)) return EMPTY_ACTIVE_LOOKBACK;
  return { floorDay: oldest };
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
): Promise<ActiveSafetyLookback> {
  if (!isActiveSafetyView(id, filters, withinSnapshots))
    return EMPTY_ACTIVE_LOOKBACK;
  const sql = safetyActiveLookbackBoundsQuery(
    id === "safety" ? (filters.hygiene ?? "all") : "all",
  );
  const rows = await query(sql, params(filters, { bounds: sql })).catch(
    () => [],
  );
  return parseActiveLookbackRow(rows[0]);
}

function queriesFor(
  id: Exclude<ViewId, "pipeline">,
  filters: Filters,
  activeLookback: ActiveSafetyLookback = EMPTY_ACTIVE_LOOKBACK,
): ViewQueries {
  return viewQueriesFor(id, filters.window_mode ?? "calendar", {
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
  loader_summary: ["loaders"],
  loader_exceptions: ["loaders"],
  freshness_summary: ["freshness"],
  freshness_exceptions: ["freshness"],
  parity_summary: ["parity"],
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

const scopedLane = (lane: Query, signal?: AbortSignal): Query =>
  signal
    ? (sql, bound, inner) =>
        lane(sql, bound, inner ? AbortSignal.any([signal, inner]) : signal)
    : lane;

const sharedFillQuery = (lane: Query): Query =>
  scopedLane(lane, AbortSignal.timeout(SHARED_FILL_TIMEOUT_MS));

function pipelineAsOfFromLoaders(
  res: { data: Record<string, Row[]>; errors: Record<string, string> },
  refresherRows: Row[],
): ViewResponse["asOf"] {
  const loadersRows = res.data["loaders"] ?? [];
  if (!("loaders" in res.errors) && loadersRows.length > 0) {
    const derived = asOfFor(
      loadersRows.map((row) => ({
        ...row,
        as_of: row["as_of"] ?? row["last_success"],
      })),
      null,
    );
    if (derived) return derived;
  }
  return asOfFor(refresherRows, null);
}

function resolveAssetPath(url: URL): string {
  const route = url.pathname.slice(1);
  return route === "" ||
    route === "session" ||
    isViewId(route) ||
    (DETAIL_PATHS as readonly string[]).includes(route) ||
    (PAGE_PATHS as readonly string[]).includes(route)
    ? "/index.html"
    : url.pathname;
}

export function createApp(
  overrides: Partial<Dependencies> = {},
): (request: Request) => Promise<Response> {
  const lanes: QueryLanes = overrides.query
    ? {
        control: overrides.query,
        view: overrides.query,
        pipeline: overrides.query,
      }
    : clickhouseLanes(clickhouseUrl(), fetch, credentialsFromEnv());
  const dependencies: Dependencies = {
    query: lanes.view,
    assets: new Map(),
    now: () => new Date(),
    port: overrides.port ?? dashboardPort(),
    ...overrides,
  };
  const allowedHosts = new Set(
    resolveAllowedHosts(
      dependencies.host ?? LOOPBACK_ADDRESS,
      dependencies.allowedHosts,
    ),
  );
  const currentPort = (): number =>
    typeof dependencies.port === "function"
      ? dependencies.port()
      : dependencies.port;
  const clock = () => dependencies.now().getTime();
  const registryCache = ttlCache<CachedPayload<Registry>>(
    REGISTRY_TTL_MS,
    1,
    clock,
  );
  const facetsCache = ttlCache<CachedPayload<FacetsResponse>>(
    FACETS_TTL_MS,
    1,
    clock,
  );
  const registryPayload = (force = false): Promise<CachedPayload<Registry>> =>
    registryCache(
      "registry",
      async () => toCachedPayload(await loadRegistry(lanes.control)),
      force,
    );
  const registry = async (force = false): Promise<Registry> =>
    (await registryPayload(force)).data;
  const facetsPayload = (
    force = false,
  ): Promise<CachedPayload<FacetsResponse>> =>
    facetsCache(
      "facets",
      async () =>
        toCachedPayload(
          await loadFacets(lanes.control, dependencies.now().toISOString()),
        ),
      force,
    );

  const routeCountCache = ttlCache<RouteCounts>(
    SHARED_TTL_MS,
    CACHE_ENTRIES,
    clock,
  );
  const checkCache = ttlCache<Row[]>(SHARED_TTL_MS, CACHE_ENTRIES, clock);
  const checkByHarnessCache = ttlCache<Row[]>(
    SHARED_TTL_MS,
    CACHE_ENTRIES,
    clock,
  );
  const sanitizationBundleCache = ttlCache<SanitizationBundle>(
    SHARED_TTL_MS,
    CACHE_ENTRIES,
    clock,
  );
  const unroutedCache = ttlCache<Unrouted>(SHARED_TTL_MS, CACHE_ENTRIES, clock);
  const rawSpoolCache = ttlCache<Row[]>(RAW_PIPELINE_TTL_MS, 1, clock);
  const rawUnregCache = ttlCache<Row[]>(RAW_PIPELINE_TTL_MS, 1, clock);
  const rawFreshnessCache = ttlCache<Row[]>(
    RAW_PIPELINE_TTL_MS,
    CACHE_ENTRIES,
    clock,
  );
  const rawParityCache = ttlCache<Row[]>(
    RAW_PIPELINE_TTL_MS,
    CACHE_ENTRIES,
    clock,
  );

  const refreshersCache = ttlCache<Row[]>(SHARED_TTL_MS, 1, clock);
  const loadRefreshers = (force = false): Promise<Row[]> =>
    refreshersCache("facts", () => lanes.control(REFRESHERS), force).catch(
      () => [],
    );

  function cachedSanitizationChecks(
    sharedQuery: Query,
    bound: Record<string, string>,
    useRollup: boolean,
    refresh: boolean,
  ): { sanitization: Promise<Row[]>; sanitizationByHarness: Promise<Row[]> } {
    const key = `${bound["start"]}|${bound["end"]}|${bound["harness"] ?? ""}`;
    if (useRollup) {
      const bundle = sanitizationBundleCache(
        `san-bundle|${key}`,
        () => sanitizationBundle(sharedQuery, bound, { useRollup: true }),
        refresh,
      );
      return {
        sanitization: bundle.then((b) => b.bySource),
        sanitizationByHarness: bundle.then((b) => b.byHarness),
      };
    }
    return {
      sanitization: checkCache(
        `sanitization|${key}`,
        () => sanitizationRows(sharedQuery, bound),
        refresh,
      ),
      sanitizationByHarness: checkByHarnessCache(
        `sanitization-harness|${key}`,
        () => sharedQuery(SANITIZATION_BY_HARNESS, bound),
        refresh,
      ),
    };
  }

  async function loadPipelineView(args: {
    reg: Registry;
    filters: Filters;
    withinSnapshots: boolean;
    refresh: boolean;
    counts: Promise<RouteCounts>;
    refresherRows: Row[];
    readyRollups: ReturnType<typeof readyPipelineRollups>;
    signal?: AbortSignal | undefined;
  }) {
    const {
      reg,
      filters,
      withinSnapshots,
      refresh,
      counts,
      refresherRows,
      readyRollups,
      signal,
    } = args;
    const bound = params(viewScope("pipeline", filters));
    const sharedQuery = sharedFillQuery(lanes.pipeline);
    const useSanRollup =
      readyRollups.has("daily_pipeline_sanitization") &&
      isWholeUtcDayWindow(bound);
    const useUnroutedRollup = readyRollups.has("daily_unrouted_counts");
    const sanChecks = cachedSanitizationChecks(
      sharedQuery,
      bound,
      useSanRollup,
      refresh,
    );
    const paritySql = withinSnapshots
      ? PARITY
      : live({ parity: PARITY })["parity"]!;
    const keySuffix = `${bound["start"]}|${bound["end"]}|${bound["harness"] ?? ""}`;
    const res = await pipelineData(
      scopedLane(lanes.pipeline, signal),
      reg,
      bound,
      withinSnapshots,
      {
        counts,
        ...sanChecks,
        unrouted: unroutedCache(
          `${unroutedKey(bound)}|r=${useUnroutedRollup ? 1 : 0}`,
          () =>
            unroutedRows(sharedQuery, reg, bound, {
              useRollup: useUnroutedRollup,
            }),
          refresh,
        ),
        rawChecks: {
          spool_status: rawSpoolCache(
            "spool",
            () => sharedQuery(PIPELINE_RAW_SPOOL),
            refresh,
          ),
          unregistered_services: rawUnregCache(
            "unreg",
            () => sharedQuery(UNREGISTERED_SERVICES),
            refresh,
          ),
          freshness: rawFreshnessCache(
            `freshness|${bound["harness"] ?? ""}`,
            () => sharedQuery(FRESHNESS, { harness: bound["harness"] ?? "" }),
            refresh,
          ),
          parity: rawParityCache(
            `parity|${withinSnapshots ? 1 : 0}|${keySuffix}`,
            () => sharedQuery(paritySql, bound),
            refresh,
          ),
        },
        readyRollups,
      },
    );
    return {
      ...res,
      datasetStatus: pipelineDatasetStatus(res.data, res.errors),
      asOf: Promise.resolve(pipelineAsOfFromLoaders(res, refresherRows)),
      verdict: undefined,
      coverage: undefined,
    };
  }

  async function loadStandardView(
    id: Exclude<ViewId, "pipeline">,
    requested: Filters,
    withinSnapshots: boolean,
    refresherRows: Row[],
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
    );
    const queries = queriesFor(id, filters, activeLookback);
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
    const asOf = Promise.resolve(
      asOfFor(
        refresherRows,
        refresherScopeFor(executed, useSnapshots, coverage),
      ),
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
    const started = performance.now();
    const [reg, refresherRows] = await Promise.all([
      registry(refresh),
      loadRefreshers(refresh),
    ]);
    const registryDone = performance.now();
    const readyRollups = readyPipelineRollups(refresherRows);
    const useRouteRollup = readyRollups.has("daily_route_counts");
    const countsMs = { value: 0 };
    const countParams = routeCountBound(filters);
    const counts = routeCountCache(
      `${routeCountKey(countParams)}|r=${useRouteRollup ? 1 : 0}`,
      () =>
        routeCounts(sharedFillQuery(lanes.pipeline), reg, countParams, {
          useRollup: useRouteRollup,
        }),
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
        ? await loadPipelineView({
            reg,
            filters,
            withinSnapshots,
            refresh,
            counts,
            refresherRows,
            readyRollups,
            signal,
          })
        : await loadStandardView(
            id,
            filters,
            withinSnapshots,
            refresherRows,
            scopedLane(lanes.view, signal),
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
    return jsonResponse(await view(id, filters, refresh, signal));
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
      {
        view: scopedLane(lanes.view, signal),
        control: scopedLane(lanes.control, signal),
      },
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
    return jsonResponse(response);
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
      {
        view: scopedLane(lanes.view, signal),
        control: scopedLane(lanes.control, signal),
      },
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
    return jsonResponse(body);
  }

  async function healthResponse(signal?: AbortSignal): Promise<Response> {
    const checkedAt = dependencies.now().toISOString();
    try {
      await scopedLane(lanes.control, signal)("SELECT 1 AS ok");
      return jsonResponse({ status: "ok", clickhouse: "ok", checkedAt });
    } catch (error) {
      return jsonResponse(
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
    "/api/registry": async (url) => {
      const cached = await registryPayload(
        url.searchParams.get("refresh") === "1",
      );
      return preSanitizedJsonResponse(cached.json, cached.status);
    },
    "/api/facets": async (url) => {
      const cached = await facetsPayload(
        url.searchParams.get("refresh") === "1",
      );
      return preSanitizedJsonResponse(cached.json, cached.status);
    },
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
      return jsonResponse(
        { error: error instanceof Error ? error.message : "query failed" },
        503,
      );
    }
  }

  async function assetResponse(request: Request, url: URL): Promise<Response> {
    if (url.pathname.startsWith("/api/"))
      return jsonResponse({ error: "not found" }, 404);
    const asset = dependencies.assets.get(resolveAssetPath(url));
    if (!asset) return jsonResponse({ error: "not found" }, 404);
    const headers = new Headers(asset.headers);
    const precompressed = acceptsGzip(request)
      ? precompressedAssetBody(asset)
      : undefined;
    if (precompressed) {
      headers.set("content-encoding", "gzip");
      headers.set("vary", "Accept-Encoding");
      headers.set("content-length", String(precompressed.byteLength));
      return new Response(
        request.method === "HEAD" ? null : new Uint8Array(precompressed),
        { headers },
      );
    }
    return new Response(
      request.method === "HEAD" ? null : await asset.clone().arrayBuffer(),
      { headers },
    );
  }

  return async (request) => {
    if (!isTrustedRequest(request, currentPort(), allowedHosts))
      return jsonResponse({ error: "untrusted host or origin" }, 403);
    if (request.method !== "GET" && request.method !== "HEAD")
      return jsonResponse({ error: "method not allowed" }, 405);
    const url = new URL(request.url);
    const response =
      (await apiResponse(url, request.signal)) ??
      (await assetResponse(request, url));
    return maybeCompressResponse(request, response);
  };
}

if (import.meta.main) {
  const assets = await loadAssets(securityHeaders);
  const port = dashboardPort();
  const app = createApp({ assets, port });
  Bun.serve({ hostname: LOOPBACK_ADDRESS, port, fetch: app, idleTimeout: 120 });
  void app(
    new Request(`http://${LOOPBACK_ADDRESS}:${port}/api/registry`, {
      headers: { host: `${LOOPBACK_ADDRESS}:${port}` },
    }),
  );
  console.log(`Dashboard listening on http://${LOOPBACK_ADDRESS}:${port}`);
}
