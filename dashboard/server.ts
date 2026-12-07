import {
  BUCKET_CLASSES,
  DETAIL_PATHS,
  HARNESSES,
  LONG_RANGE_VIEWS,
  PAGE_PATHS,
  VIEW_IDS,
  UNBUCKETED_VIEWS,
  WINDOW_MODES,
  isProjectBucket,
  snapToUtcDays,
  type BucketClass,
  type BucketClassFacet,
  type BucketFacet,
  type FacetsResponse,
  type Features,
  type Filters,
  type Harness,
  type OverviewVerdict,
  type Registry,
  type Row,
  type SessionResponse,
  type SnapshotCoverage,
  type ViewId,
  type ViewResponse,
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
import { experimentalFeatures, gatedSignals } from "./server/features";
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
import { interventionsData } from "./server/interventions";
import {
  buildOverviewVerdict,
  FACET_QUERIES,
  MIN_RATE_N,
  overviewQueries,
  SESSION_QUERIES,
  VIEW_QUERIES,
  type ViewQueries,
} from "./server/views";
import { sqliteWorkflow, type WorkflowReader } from "./server/workflow";
import { loadAssets } from "./server/assets";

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
const securityHeaders = {
  "content-security-policy": CSP,
  "x-content-type-options": "nosniff",
  "referrer-policy": "no-referrer",
};

type Dependencies = {
  query: Query;
  workflow: WorkflowReader;
  assets: Map<string, Response>;
  now: () => Date;
  features: Features;
  port: number;
};

function json(body: unknown, status = 200): Response {
  return Response.json(body, {
    status,
    headers: {
      ...securityHeaders,
      "cache-control": "no-store",
      "content-type": "application/json; charset=utf-8",
    },
  });
}

const badRequest = (message: string) => json({ error: message }, 400);

function isTrustedRequest(request: Request, port: number): boolean {
  const url = new URL(request.url);
  const expectedHost = `${ADDRESS}:${url.port || port}`;
  if (url.hostname !== ADDRESS || request.headers.get("host") !== expectedHost)
    return false;
  const origin = request.headers.get("origin");
  return origin === null || origin === `http://${expectedHost}`;
}

const isHarness = (value: string): value is Harness =>
  (HARNESSES as readonly string[]).includes(value);

const isBucketClass = (value: string): value is BucketClass =>
  (BUCKET_CLASSES as readonly string[]).includes(value);

const isWindowMode = (value: string): value is WindowMode =>
  (WINDOW_MODES as readonly string[]).includes(value);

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

function parseWindowRange(
  url: URL,
  options?: { maxRangeDays?: number },
): { start: string; end: string } | Response {
  const start = url.searchParams.get("start") ?? "";
  const end = url.searchParams.get("end") ?? "";
  if (!UTC.test(start) || !UTC.test(end))
    return badRequest("start and end must be RFC 3339 UTC timestamps");
  const window = LONG_RANGE_VIEWS.has(
    (url.searchParams.get("view") ?? "") as ViewId,
  )
    ? snapToUtcDays({ start, end })
    : { start, end };
  const span = Date.parse(window.end) - Date.parse(window.start);
  if (!(span > 0)) return badRequest("start must be before end");
  const maxDays = maxRangeDaysFor(url, options);
  if (span > maxDays * DAY_MS)
    return badRequest(`the selected range exceeds ${maxDays} days`);
  return window;
}

function validateOptionalParam(
  raw: string,
  valid: (value: string) => boolean,
  message: string,
): string | Response {
  if (raw === "") return "";
  return valid(raw) ? raw : badRequest(message);
}

function parseOptionalFilters(
  url: URL,
): Pick<Filters, "project_bucket" | "bucket_class" | "window_mode"> | Response {
  const projectBucket = validateOptionalParam(
    url.searchParams.get("project_bucket") ?? "",
    isProjectBucket,
    "project_bucket must be 1-512 characters without control characters when provided",
  );
  if (projectBucket instanceof Response) return projectBucket;
  const bucketClass = validateOptionalParam(
    url.searchParams.get("bucket_class") ?? "",
    isBucketClass,
    "bucket_class must be empty or a known bucket class",
  );
  if (bucketClass instanceof Response) return bucketClass;
  const windowMode = validateOptionalParam(
    url.searchParams.get("window_mode") ?? "",
    isWindowMode,
    "window_mode must be 'calendar' or 'active'",
  );
  if (windowMode instanceof Response) return windowMode;
  const optional: Pick<
    Filters,
    "project_bucket" | "bucket_class" | "window_mode"
  > = {};
  if (projectBucket) optional.project_bucket = projectBucket;
  if (bucketClass) optional.bucket_class = bucketClass as BucketClass;
  if (windowMode) optional.window_mode = windowMode as WindowMode;
  return optional;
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
    ? { ...filters, project_bucket: undefined, bucket_class: undefined }
    : filters;

const toClickHouseTs = (iso: string): string =>
  iso.replace("T", " ").replace("Z", "");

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
  if (
    filters.project_bucket !== undefined ||
    sql.includes("{project_bucket:String}")
  )
    bound["project_bucket"] = filters.project_bucket ?? "";
  if (
    filters.bucket_class !== undefined ||
    sql.includes("{bucket_class:String}")
  )
    bound["bucket_class"] = filters.bucket_class ?? "";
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
): (key: string, load: () => Promise<T>) => Promise<T> {
  const entries = new Map<string, { at: number; value: Promise<T> }>();
  return (key, load) => {
    const at = now();
    for (const [entry, { at: stored }] of entries)
      if (at - stored > ttlMs) entries.delete(entry);
    const hit = entries.get(key);
    if (hit) return hit.value;
    const value = load();
    entries.set(key, { at, value });
    value.catch(() => {
      if (entries.get(key)?.value === value) entries.delete(key);
    });
    if (entries.size > maxEntries) entries.delete(entries.keys().next().value!);
    return value;
  };
}

async function loadRegistry(
  query: Query,
  features: Features,
): Promise<Registry> {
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
  const gated = gatedSignals(features);
  const registry = {
    signals: signals.filter((row) => !gated.has(String(row["signal"]))),
    support: support?.filter((row) => !gated.has(String(row["signal"]))),
    routes,
    strays,
    exclusions,
    harnesses,
  } as unknown as Omit<Registry, "hidden" | "features">;
  if (enabledHarnesses(registry).length === 0)
    throw new Error("no harness is enabled; run facts install");
  return { ...registry, hidden: hiddenSignals(registry), features };
}

const toBucketFacet = (row: Row): BucketFacet => ({
  project_bucket: String(row["project_bucket"] ?? ""),
  bucket_class: isBucketClass(String(row["bucket_class"] ?? ""))
    ? (String(row["bucket_class"]) as BucketClass)
    : "unattributed",
  tasks: Number(row["tasks"] ?? 0),
  active_days: Number(row["active_days"] ?? 0),
  cost_usd: Number(row["cost_usd"] ?? 0),
});

const toBucketClassFacet = (row: Row): BucketClassFacet => ({
  bucket_class: isBucketClass(String(row["bucket_class"] ?? ""))
    ? (String(row["bucket_class"]) as BucketClass)
    : "unattributed",
  buckets: Number(row["buckets"] ?? 0),
  tasks: Number(row["tasks"] ?? 0),
  cost_usd: Number(row["cost_usd"] ?? 0),
});

async function loadFacets(
  query: Query,
  queriedAt: string,
): Promise<FacetsResponse> {
  const { data } = await batchSettled(query, FACET_QUERIES);
  return {
    queriedAt,
    buckets: (data["buckets"] ?? [])
      .map(toBucketFacet)
      .filter((row) => row.project_bucket !== ""),
    bucket_classes: (data["bucket_classes"] ?? []).map(toBucketClassFacet),
  };
}

function queriesFor(
  id: Exclude<ViewId, "pipeline">,
  filters: Filters,
  features: Features,
): ViewQueries {
  if (id === "overview")
    return overviewQueries(filters.window_mode ?? "calendar");
  if (id === "interventions" && !features.intervention_outcomes) return {};
  return VIEW_QUERIES[id];
}

const tenMinutes = (bound: Record<string, string>) =>
  `${bound["start"]!.slice(0, 15)}|${bound["end"]!.slice(0, 15)}`;

const TASK_DIAGNOSTICS_REF = /\bintrospection\.task_diagnostics_snapshot\b/;

function diagnosticsDatasets(
  id: Exclude<ViewId, "pipeline">,
  queries: ViewQueries,
  filters: Filters,
): string[] {
  if (id === "cost") return [];
  const hasBucketFilter = Boolean(
    filters.project_bucket || filters.bucket_class,
  );
  if (id !== "verification" && !hasBucketFilter) return [];
  return Object.entries(queries)
    .filter(([, sql]) => TASK_DIAGNOSTICS_REF.test(sql))
    .map(([name]) => name);
}

function snapshotCoverageFor(
  id: Exclude<ViewId, "pipeline">,
  queries: ViewQueries,
  filters: Filters,
  withinSnapshots: boolean,
  nowMs: number,
): SnapshotCoverage | undefined {
  const datasets = diagnosticsDatasets(id, queries, filters);
  if (datasets.length === 0) return undefined;
  const horizonMs = nowMs - SNAPSHOT_DAYS * DAY_MS;
  const endMs = Date.parse(filters.end);
  if (withinSnapshots && endMs > horizonMs) return undefined;
  const horizonStart = new Date(horizonMs).toISOString();
  const state = endMs <= horizonMs ? "unavailable" : "partial";
  return {
    source: "task_diagnostics_snapshot",
    horizonDays: SNAPSHOT_DAYS,
    horizonStart,
    coveredStart: state === "unavailable" ? filters.end : horizonStart,
    state,
    reason: id === "verification" ? "verification" : "bucket_filter",
    scope:
      datasets.length === Object.keys(queries).length ? "view" : "datasets",
    datasets,
  };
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

function attachOverviewVerdict(
  id: Exclude<ViewId, "pipeline">,
  data: Record<string, Row[]>,
  errors: Record<string, string>,
  windowMode: Filters["window_mode"],
): { data: Record<string, Row[]>; verdict?: OverviewVerdict } {
  if (id !== "overview" || "trends" in errors) return { data };
  const verdict = buildOverviewVerdict(
    data["trends"] ?? [],
    data["daily"] ?? [],
    windowMode ?? "calendar",
  );
  return { data: { ...data, verdict: [verdict] }, verdict };
}

export function createApp(
  overrides: Partial<Dependencies> = {},
): (request: Request) => Promise<Response> {
  const dependencies: Dependencies = {
    query:
      overrides.query ??
      clickhouse(clickhouseUrl(), fetch, credentialsFromEnv()),
    workflow: sqliteWorkflow(),
    assets: new Map(),
    now: () => new Date(),
    features: overrides.features ?? experimentalFeatures(),
    port: overrides.port ?? dashboardPort(),
    ...overrides,
  };
  const { query, features } = dependencies;
  let cached: { at: number; registry: Promise<Registry> } | null = null;
  const registry = (force = false): Promise<Registry> => {
    const now = dependencies.now().getTime();
    if (force || !cached || now - cached.at > REGISTRY_TTL_MS) {
      const pending = loadRegistry(query, features);
      cached = { at: now, registry: pending };
      pending.catch(() => {
        if (cached?.registry === pending) cached = null;
      });
    }
    return cached.registry;
  };

  let cachedFacets: { at: number; value: Promise<FacetsResponse> } | null =
    null;
  const facets = (force = false): Promise<FacetsResponse> => {
    const now = dependencies.now().getTime();
    if (force || !cachedFacets || now - cachedFacets.at > REGISTRY_TTL_MS) {
      const pending = loadFacets(query, dependencies.now().toISOString());
      cachedFacets = { at: now, value: pending };
      pending.catch(() => {
        if (cachedFacets?.value === pending) cachedFacets = null;
      });
    }
    return cachedFacets.value;
  };

  const clock = () => dependencies.now().getTime();
  const routeCountCache = ttlCache<RouteCounts>(
    SHARED_TTL_MS,
    CACHE_ENTRIES,
    clock,
  );
  const checkCache = ttlCache<Row[]>(SHARED_TTL_MS, CACHE_ENTRIES, clock);
  const unroutedCache = ttlCache<Unrouted>(SHARED_TTL_MS, CACHE_ENTRIES, clock);

  const refreshersCache = ttlCache<Row[]>(SHARED_TTL_MS, 1, clock);
  const factsAsOf = (scope: string[] | null): Promise<ViewResponse["asOf"]> =>
    refreshersCache("facts", () => query(REFRESHERS))
      .then((rows) => asOfFor(rows, scope))
      .catch(() => null);

  async function loadStandardView(
    id: Exclude<ViewId, "pipeline">,
    requested: Filters,
    withinSnapshots: boolean,
  ): Promise<{
    data: Record<string, Row[]>;
    errors: Record<string, string>;
    asOf: Promise<ViewResponse["asOf"]>;
    verdict?: OverviewVerdict;
    coverage?: SnapshotCoverage;
  }> {
    const filters = viewScope(id, requested);
    const queries = queriesFor(id, filters, features);
    const useSnapshots = withinSnapshots || LONG_RANGE_VIEWS.has(id);
    const coverage = snapshotCoverageFor(
      id,
      queries,
      filters,
      withinSnapshots,
      dependencies.now().getTime(),
    );
    const executed = runnableQueries(queries, useSnapshots, coverage);
    const bound = params(filters, executed);
    const asOf = factsAsOf(refresherScopeFor(executed, useSnapshots, coverage));
    const settled = await batchSettled(query, executed, bound);
    const names = Object.keys(executed);
    if (names.length > 0 && Object.keys(settled.errors).length === names.length)
      throw new Error(Object.values(settled.errors)[0]);
    let data: Record<string, Row[]> = {
      ...emptyDataFor(queries),
      ...settled.data,
    };
    if (id === "interventions")
      data = interventionsData(
        data,
        dependencies.workflow(),
        filters,
        features.intervention_outcomes,
      );
    const attached = attachOverviewVerdict(
      id,
      data,
      settled.errors,
      filters.window_mode,
    );
    return {
      ...attached,
      errors: settled.errors,
      asOf,
      ...(coverage ? { coverage } : {}),
    };
  }

  async function view(id: ViewId, filters: Filters): Promise<ViewResponse> {
    const started = performance.now();
    const reg = await registry();
    const registryDone = performance.now();
    const countsMs = { value: 0 };
    const countParams = routeCountBound(filters);
    const counts = routeCountCache(tenMinutes(countParams), () =>
      routeCounts(query, reg, countParams),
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
            const asOf = factsAsOf(null);
            const res = await pipelineData(query, reg, bound, withinSnapshots, {
              counts,
              sanitization: checkCache("sanitization", () =>
                sanitizationRows(query),
              ),
              unrouted: unroutedCache(`unrouted|${tenMinutes(bound)}`, () =>
                unroutedRows(query, reg, bound),
              ),
            });
            return { ...res, asOf, verdict: undefined, coverage: undefined };
          })()
        : await loadStandardView(id, filters, withinSnapshots);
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
      thresholds: { minRateN: MIN_RATE_N },
      contributions: contributed,
      ...(loaded.verdict ? { verdict: loaded.verdict } : {}),
      ...(loaded.coverage ? { coverage: loaded.coverage } : {}),
    };
  }

  async function viewResponse(url: URL): Promise<Response> {
    const id = url.searchParams.get("view") ?? "";
    if (!(VIEW_IDS as readonly string[]).includes(id))
      return badRequest("view must be a known view");
    const filters = parseFilters(url);
    if (filters instanceof Response) return filters;
    if (
      filters.harness !== "" &&
      !enabledHarnesses(await registry()).includes(filters.harness)
    )
      return badRequest("harness is not enabled on this machine");
    return json(await view(id as ViewId, filters));
  }

  async function sessionResponse(url: URL): Promise<Response> {
    const harness = url.searchParams.get("harness") ?? "";
    const session = url.searchParams.get("session") ?? "";
    if (!isHarness(harness) || session === "" || session.length > 256)
      return badRequest("harness and session are required");
    if (!enabledHarnesses(await registry()).includes(harness))
      return badRequest("harness is not enabled on this machine");
    const response: SessionResponse = {
      harness,
      session,
      queriedAt: dependencies.now().toISOString(),
      data: await batch(query, live(SESSION_QUERIES), { harness, session }),
    };
    return json(response);
  }

  async function apiResponse(url: URL): Promise<Response | undefined> {
    try {
      if (url.pathname === "/api/registry")
        return json(await registry(url.searchParams.get("refresh") === "1"));
      if (url.pathname === "/api/facets")
        return json(await facets(url.searchParams.get("refresh") === "1"));
      if (url.pathname === "/api/view") return await viewResponse(url);
      if (url.pathname === "/api/session") return await sessionResponse(url);
    } catch (error) {
      return json(
        { error: error instanceof Error ? error.message : "query failed" },
        503,
      );
    }
    return undefined;
  }

  async function assetResponse(request: Request, url: URL): Promise<Response> {
    if (url.pathname.startsWith("/api/"))
      return json({ error: "not found" }, 404);
    const route = url.pathname.slice(1);
    const assetPath =
      route === "" ||
      route === "session" ||
      (VIEW_IDS as readonly string[]).includes(route) ||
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
    return (await apiResponse(url)) ?? assetResponse(request, url);
  };
}

if (import.meta.main) {
  const assets = await loadAssets(securityHeaders);
  const port = dashboardPort();
  const app = createApp({ assets, port });
  Bun.serve({ hostname: ADDRESS, port, fetch: app });
  void app(
    new Request(`http://${ADDRESS}:${port}/api/registry`, {
      headers: { host: `${ADDRESS}:${port}` },
    }),
  );
  console.log(`Dashboard listening on http://${ADDRESS}:${port}`);
}
