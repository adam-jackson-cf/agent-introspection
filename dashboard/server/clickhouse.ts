import type { Row } from "../src/contracts";
import { redactErrorText } from "./egress-redact";
import {
  allowRemoteClickHouse,
  clickhouseUrl,
  configPath,
  credentialsFromEnv,
  dashboardPort,
  DEFAULT_PORT,
  readConfigFile,
  type Credentials,
} from "./toml";

export const DEFAULT_CLICKHOUSE_URL = "http://127.0.0.1:8123";

export {
  allowRemoteClickHouse,
  clickhouseUrl,
  configPath,
  credentialsFromEnv,
  dashboardPort,
  DEFAULT_PORT,
  readConfigFile,
  type Credentials,
};

export type Query = (
  sql: string,
  params?: Record<string, string>,
  signal?: AbortSignal,
) => Promise<Row[]>;

type Fetch = (
  input: string | URL,
  init?: RequestInit & { signal?: AbortSignal },
) => Promise<Response>;

export class ClickHouseError extends Error {}

const QUERY_TIMEOUT_MS = 25_000;
export const CLIENT_CONCURRENCY = 3;
export const CONTROL_CONCURRENCY = 2;
export const VIEW_CONCURRENCY = 4;
export const PIPELINE_CONCURRENCY = CLIENT_CONCURRENCY;

export type QueryLanes = {
  control: Query;
  view: Query;
  pipeline: Query;
};

function createSemaphore(limit: number) {
  let active = 0;
  const queue: Array<() => void> = [];
  const release = () => {
    active -= 1;
    const next = queue.shift();
    if (next) {
      active += 1;
      next();
    }
  };
  const acquire = (signal?: AbortSignal): Promise<void> => {
    if (signal?.aborted) return Promise.reject(signal.reason);
    if (active < limit) {
      active += 1;
      return Promise.resolve();
    }
    return new Promise((resolve, reject) => {
      const onAbort = () => {
        const idx = queue.indexOf(grant);
        if (idx >= 0) queue.splice(idx, 1);
        reject(signal!.reason);
      };
      const grant = () => {
        signal?.removeEventListener("abort", onAbort);
        resolve();
      };
      signal?.addEventListener("abort", onAbort, { once: true });
      queue.push(grant);
    });
  };
  return { acquire, release };
}

function isLocalHostname(host: string): boolean {
  return (
    host === "localhost" ||
    host.endsWith(".localhost") ||
    host.endsWith(".orb.local") ||
    host === "[::1]" ||
    /^127(\.\d{1,3}){3}$/.test(host)
  );
}

export function assertLocalAddress(
  baseUrl: string,
  allowRemote = allowRemoteClickHouse(),
): void {
  let parsed: URL;
  try {
    parsed = new URL(baseUrl);
  } catch {
    throw new Error(`ClickHouse address is not a valid URL: ${baseUrl}`);
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error(
      `ClickHouse address must use http:// or https://: ${baseUrl}`,
    );
  }
  const host = parsed.hostname.toLowerCase();
  if (!allowRemote && !isLocalHostname(host)) {
    throw new Error(
      `ClickHouse address ${host} is not local (loopback, localhost, or *.orb.local)`,
    );
  }
}

const isTransientSocketReset = (error: unknown): boolean => {
  if (!(error instanceof Error)) return false;
  const code = (error as Error & { code?: unknown }).code;
  if (code === "ECONNRESET" || code === "EPIPE") return true;
  return /ECONNRESET|socket connection was closed unexpectedly/i.test(
    error.message,
  );
};

async function fetchOnce(
  fetchFn: Fetch,
  url: URL,
  headers: Record<string, string>,
  sql: string,
  signal?: AbortSignal,
): Promise<Response> {
  const timeout = AbortSignal.timeout(QUERY_TIMEOUT_MS);
  return fetchFn(url, {
    method: "POST",
    headers,
    body: sql,
    signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
  });
}

function buildQueryUrl(
  baseUrl: string,
  params: Record<string, string>,
  querySettings?: Record<string, string>,
): URL {
  const url = new URL(baseUrl);
  url.searchParams.set("readonly", "2");
  url.searchParams.set("default_format", "JSON");
  url.searchParams.set("output_format_json_quote_64bit_integers", "0");
  url.searchParams.set("max_execution_time", String(QUERY_TIMEOUT_MS / 1000));
  url.searchParams.set("max_threads", "2");
  url.searchParams.set("max_bytes_before_external_group_by", "1500000000");
  url.searchParams.set("max_bytes_before_external_sort", "1500000000");
  url.searchParams.set("optimize_aggregation_in_order", "1");
  url.searchParams.set("cancel_http_readonly_queries_on_client_close", "1");
  if (querySettings) {
    for (const [name, value] of Object.entries(querySettings))
      url.searchParams.set(name, value);
  }
  for (const [name, value] of Object.entries(params))
    url.searchParams.set(`param_${name}`, value);
  return url;
}

export function clickhouse(
  baseUrl: string,
  fetchFn: Fetch = fetch,
  credentials?: Credentials,
  concurrency = CLIENT_CONCURRENCY,
  querySettings?: Record<string, string>,
): Query {
  assertLocalAddress(baseUrl);
  const headers: Record<string, string> = credentials
    ? {
        Authorization: `Basic ${btoa(`${credentials.user}:${credentials.password}`)}`,
      }
    : {};
  const semaphore = createSemaphore(concurrency);
  return async (sql, params = {}, signal) => {
    await semaphore.acquire(signal);
    try {
      const url = buildQueryUrl(baseUrl, params, querySettings);
      let response: Response;
      try {
        response = await fetchOnce(fetchFn, url, headers, sql, signal);
      } catch (error) {
        if (signal?.aborted || !isTransientSocketReset(error)) throw error;
        response = await fetchOnce(fetchFn, url, headers, sql, signal);
      }
      const text = await response.text();
      if (!response.ok)
        throw new ClickHouseError(
          /Code: \d+\. DB::Exception: [^\n]*/.exec(text)?.[0] ??
            text.slice(0, 300),
        );
      return (JSON.parse(text) as { data: Row[] }).data;
    } finally {
      semaphore.release();
    }
  };
}

export function clickhouseLanes(
  baseUrl: string,
  fetchFn: Fetch = fetch,
  credentials?: Credentials,
): QueryLanes {
  return {
    control: clickhouse(baseUrl, fetchFn, credentials, CONTROL_CONCURRENCY),
    view: clickhouse(baseUrl, fetchFn, credentials, VIEW_CONCURRENCY),
    pipeline: clickhouse(baseUrl, fetchFn, credentials, PIPELINE_CONCURRENCY),
  };
}

export const SNAPSHOT_DAYS = 90;

export const live = (queries: Record<string, string>): Record<string, string> =>
  Object.fromEntries(
    Object.entries(queries).map(([name, sql]) => [
      name,
      sql.replace(/introspection\.(\w+)_snapshot\b/g, (match, view: string) =>
        view === "task_diagnostics" || view === "safety_events"
          ? match
          : `introspection.${view}`,
      ),
    ]),
  );

export const BRANCH_CONCURRENCY = 3;

const ERROR_LIMIT = 200;

export type Settled = {
  data: Record<string, Row[]>;
  errors: Record<string, string>;
};

export const shortMessage = (error: unknown): string =>
  redactErrorText(error instanceof Error ? error.message : String(error))
    .replace(/\s+/g, " ")
    .slice(0, ERROR_LIMIT);

export async function batchSettled(
  query: Query,
  named: Record<string, string>,
  params: Record<string, string> = {},
  signal?: AbortSignal,
  concurrency = BRANCH_CONCURRENCY,
): Promise<Settled> {
  const names = Object.keys(named);
  const data: Record<string, Row[]> = Object.fromEntries(
    names.map((name) => [name, []]),
  );
  const errors: Record<string, string> = {};
  let next = 0;
  const worker = async (): Promise<void> => {
    while (next < names.length) {
      const name = names[next++]!;
      const [outcome] = await Promise.allSettled([
        query(named[name]!, params, signal),
      ]);
      if (outcome.status === "fulfilled") data[name] = outcome.value;
      else errors[name] = shortMessage(outcome.reason);
    }
  };
  await Promise.all(
    Array.from(
      { length: Math.min(Math.max(1, concurrency), names.length) },
      worker,
    ),
  );
  return { data, errors };
}

export async function batch(
  query: Query,
  named: Record<string, string>,
  params: Record<string, string> = {},
  signal?: AbortSignal,
  concurrency = BRANCH_CONCURRENCY,
): Promise<Record<string, Row[]>> {
  const { data, errors } = await batchSettled(
    query,
    named,
    params,
    signal,
    concurrency,
  );
  const failed = Object.values(errors)[0];
  if (failed !== undefined) throw new ClickHouseError(failed);
  return data;
}
