/**
 * Dashboard HTTP API query operations (`views`, `facets`, `view`, `overview`,
 * `session`, `session-calls`, `session-signals`, `session-safety`).
 *
 * Parity port of the query functions in `src/agent_introspection/cli/dashboard.py`.
 */

import { CliValidationError } from "./args";
import {
  defaultDashboardOpener,
  getObject,
  isPlainObject,
  trimmedResponse,
  viewTitles,
  type JsonObject,
} from "./dashboard-query-client";
import {
  DashboardRuntimeError,
  OVERVIEW_WORKERS,
  createSessionPage,
  type DashboardOpener,
  type DashboardWindow,
  type SessionPage,
} from "./dashboard-query-types";

export { defaultDashboardOpener } from "./dashboard-query-client";

function asObjectArray(value: unknown): JsonObject[] {
  return Array.isArray(value) ? value.filter(isPlainObject) : [];
}

function collectVisibleViews(
  registry: JsonObject,
  hiddenSet: ReadonlySet<string>,
): Array<{ view: string; title: string; signals: JsonObject[] }> {
  const listed = new Map<
    string,
    { view: string; title: string; signals: JsonObject[] }
  >();
  for (const [viewId, title] of viewTitles(registry).entries()) {
    listed.set(viewId, { view: viewId, title, signals: [] });
  }
  for (const signal of asObjectArray(registry["signals"])) {
    const sigId = String(signal["signal"] ?? "");
    if (hiddenSet.has(sigId)) continue;
    listed.get(String(signal["view"] ?? ""))?.signals.push({
      signal: signal["signal"],
      title: signal["title"],
      question: signal["question"],
      unit: signal["unit"],
    });
  }
  return Array.from(listed.values());
}

/** Query `/api/registry` and return visible views, enabled harnesses, and hidden signals. */
export async function views(
  base: string,
  options: {
    readonly refresh?: boolean | undefined;
    readonly opener?: DashboardOpener | undefined;
  } = {},
): Promise<JsonObject> {
  const params = options.refresh ? { refresh: "1" } : undefined;
  const registry = await getObject(
    base,
    "/api/registry",
    params,
    options.opener,
  );
  const rawHidden = asObjectArray(registry["hidden"]);
  const hiddenSet = new Set(rawHidden.map((e) => String(e["signal"] ?? "")));
  const rawHarnesses = asObjectArray(registry["harnesses"]);
  return {
    views: collectVisibleViews(registry, hiddenSet),
    harnesses: rawHarnesses
      .filter((entry) => Number(entry["enabled"]) === 1)
      .map((entry) => String(entry["harness"] ?? "")),
    hidden: rawHidden.map((entry) => ({
      signal: entry["signal"],
      view: entry["view"],
      missing: entry["missing"],
      note: entry["note"],
    })),
  };
}

/** Query `/api/facets` for available project buckets and bucket classes. */
export async function facets(
  base: string,
  options: {
    readonly refresh?: boolean | undefined;
    readonly opener?: DashboardOpener | undefined;
  } = {},
): Promise<JsonObject> {
  const params = options.refresh ? { refresh: "1" } : undefined;
  return getObject(base, "/api/facets", params, options.opener);
}

function viewParams(
  viewId: string,
  window: DashboardWindow,
): Record<string, string> {
  const params: Record<string, string> = {
    view: viewId,
    start: window.start,
    end: window.end,
    harness: window.harness,
  };
  if (window.project_bucket) params["project_bucket"] = window.project_bucket;
  if (window.bucket_class) params["bucket_class"] = window.bucket_class;
  if (window.window_mode) params["window_mode"] = window.window_mode;
  if (window.include_unattributed !== null) {
    params["include_unattributed"] = window.include_unattributed ? "1" : "0";
  }
  if (window.hygiene) params["hygiene"] = window.hygiene;
  if (window.refresh) params["refresh"] = "1";
  return params;
}

/** Query `/api/view` for one dashboard view's datasets. */
export async function view(
  base: string,
  viewId: string,
  window: DashboardWindow,
  rows: number | null,
  opener: DashboardOpener = defaultDashboardOpener,
): Promise<JsonObject> {
  const response = await getObject(
    base,
    "/api/view",
    viewParams(viewId, window),
    opener,
  );
  return trimmedResponse(response, rows);
}

/** Query `/api/session` for one session's drill-down datasets. */
export async function session(
  base: string,
  harness: string,
  sessionId: string,
  rows: number | null,
  opener: DashboardOpener = defaultDashboardOpener,
): Promise<JsonObject> {
  const response = await getObject(
    base,
    "/api/session",
    { harness, session: sessionId },
    opener,
  );
  return trimmedResponse(response, rows);
}

function sessionPageParams(
  harness: string,
  sessionId: string,
  page: SessionPage,
  extras: Readonly<Record<string, string>>,
): Record<string, string> {
  const params: Record<string, string> = { harness, session: sessionId };
  if (page.offset !== null) params["offset"] = String(page.offset);
  if (page.limit !== null) params["limit"] = String(page.limit);
  if (page.after_ts) params["after_ts"] = page.after_ts;
  if (page.before_ts) params["before_ts"] = page.before_ts;
  for (const [key, val] of Object.entries(extras)) {
    if (val) params[key] = val;
  }
  return params;
}

export async function sessionCalls(
  base: string,
  harness: string,
  sessionId: string,
  page?: SessionPage,
  opener: DashboardOpener = defaultDashboardOpener,
): Promise<JsonObject> {
  const opts = page ?? createSessionPage();
  const params = sessionPageParams(harness, sessionId, opts, {
    task_id: opts.task_id,
    outcome: opts.outcome,
  });
  return getObject(base, "/api/session/calls", params, opener);
}

export async function sessionSignals(
  base: string,
  harness: string,
  sessionId: string,
  page?: SessionPage,
  opener: DashboardOpener = defaultDashboardOpener,
): Promise<JsonObject> {
  const opts = page ?? createSessionPage();
  const params = sessionPageParams(harness, sessionId, opts, {
    turn_id: opts.turn_id,
    signal: opts.signal,
  });
  return getObject(base, "/api/session/signals", params, opener);
}

export async function sessionSafety(
  base: string,
  harness: string,
  sessionId: string,
  page?: SessionPage,
  opener: DashboardOpener = defaultDashboardOpener,
): Promise<JsonObject> {
  const opts = page ?? createSessionPage();
  const params = sessionPageParams(harness, sessionId, opts, {
    event_family: opts.family,
    exposure_tier: opts.exposure_tier,
  });
  return getObject(base, "/api/session/safety", params, opener);
}

function missingRoutes(contributions: unknown): string[] {
  if (!isPlainObject(contributions)) return [];
  const out: string[] = [];
  for (const [signal, byHarness] of Object.entries(contributions)) {
    if (!isPlainObject(byHarness)) continue;
    for (const [harness, entry] of Object.entries(byHarness)) {
      if (isPlainObject(entry) && entry["state"] === "route missing") {
        out.push(`${signal} (${harness})`);
      }
    }
  }
  return [...out].sort();
}

async function digestView(
  base: string,
  viewId: string,
  title: string,
  window: DashboardWindow,
  opener: DashboardOpener,
): Promise<JsonObject> {
  let response: JsonObject;
  try {
    response = await view(base, viewId, window, null, opener);
  } catch (error) {
    if (
      error instanceof CliValidationError ||
      error instanceof DashboardRuntimeError
    ) {
      return { view: viewId, title, failed: error.message };
    }
    throw error;
  }
  const rawData = isPlainObject(response["data"]) ? response["data"] : {};
  const datasets: Record<string, number> = {};
  for (const [name, found] of Object.entries(rawData)) {
    datasets[name] = Array.isArray(found) ? found.length : 0;
  }
  return {
    view: viewId,
    title,
    datasets,
    errors: response["errors"],
    route_missing: missingRoutes(response["contributions"]),
    as_of: response["asOf"],
  };
}

async function mapBounded<T, R>(
  items: readonly T[],
  limit: number,
  worker: (item: T) => Promise<R>,
): Promise<R[]> {
  const results = Array.from<R>({ length: items.length });
  let nextIdx = 0;
  async function runWorker(): Promise<void> {
    while (nextIdx < items.length) {
      const idx = nextIdx;
      nextIdx += 1;
      const item = items[idx];
      if (item !== undefined) {
        results[idx] = await worker(item);
      }
    }
  }
  const count = Math.min(limit, items.length);
  await Promise.all(Array.from({ length: count }, () => runWorker()));
  return results;
}

/** Query every registered view concurrently and summarize datasets, errors, and freshness. */
export async function overview(
  base: string,
  window: DashboardWindow,
  opener: DashboardOpener = defaultDashboardOpener,
): Promise<JsonObject> {
  const registryParams = window.refresh ? { refresh: "1" } : undefined;
  const registry = await getObject(
    base,
    "/api/registry",
    registryParams,
    opener,
  );
  const entries = Array.from(viewTitles(registry).entries());
  const digests = await mapBounded(
    entries,
    OVERVIEW_WORKERS,
    ([viewId, title]) => digestView(base, viewId, title, window, opener),
  );
  return {
    window: {
      start: window.start,
      end: window.end,
      harness: window.harness,
      project_bucket: window.project_bucket,
      bucket_class: window.bucket_class,
      window_mode: window.window_mode,
      include_unattributed: window.include_unattributed,
      hygiene: window.hygiene,
    },
    views: digests,
  };
}
