/**
 * Direct loopback HTTP transport and JSON response helpers for the dashboard CLI.
 *
 * Uses `node:http` directly so HTTP_PROXY env vars never hijack loopback `127.0.0.1`
 * requests (matching Python's `build_opener(ProxyHandler({}))`).
 */

import { get as httpGet } from "node:http";

import { CliValidationError } from "./args";
import {
  DashboardRuntimeError,
  DashboardUnavailableError,
  TIMEOUT_SECONDS,
  type DashboardHttpResponse,
  type DashboardOpener,
} from "./dashboard-query-types";

export type JsonObject = Record<string, unknown>;

export function isPlainObject(value: unknown): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Direct loopback `node:http` GET helper (never routes through HTTP_PROXY). */
export function defaultDashboardOpener(
  url: string,
  timeoutSeconds: number,
): Promise<DashboardHttpResponse> {
  return new Promise((resolve, reject) => {
    const req = httpGet(url, { timeout: timeoutSeconds * 1000 }, (res) => {
      const chunks: Buffer[] = [];
      res.on("data", (chunk: Buffer | string) => {
        chunks.push(typeof chunk === "string" ? Buffer.from(chunk) : chunk);
      });
      res.on("end", () => {
        resolve({
          status: res.statusCode ?? 0,
          statusText: res.statusMessage ?? "",
          body: Buffer.concat(chunks).toString("utf8"),
        });
      });
      res.on("error", reject);
    });
    req.on("timeout", () => {
      req.destroy(new Error(`timed out after ${timeoutSeconds}s`));
    });
    req.on("error", reject);
  });
}

function buildQueryUrl(
  base: string,
  path: string,
  params?: Readonly<Record<string, string>>,
): string {
  if (!params || Object.keys(params).length === 0) {
    return `${base}${path}`;
  }
  const qs = new URLSearchParams(params).toString();
  return qs ? `${base}${path}?${qs}` : `${base}${path}`;
}

function parseErrorMessage(body: string, fallback: string): string {
  try {
    const parsed: unknown = JSON.parse(body);
    if (isPlainObject(parsed) && parsed["error"] !== undefined) {
      return String(parsed["error"]);
    }
  } catch {
    // Non-JSON error body; fall back to HTTP status text.
  }
  return fallback;
}

export async function getJson(
  base: string,
  path: string,
  params?: Readonly<Record<string, string>>,
  opener: DashboardOpener = defaultDashboardOpener,
): Promise<unknown> {
  const url = buildQueryUrl(base, path, params);
  let res: DashboardHttpResponse;
  try {
    res = await opener(url, TIMEOUT_SECONDS);
  } catch (error) {
    if (error instanceof DashboardUnavailableError) throw error;
    const reason = error instanceof Error ? error.message : String(error);
    throw new DashboardUnavailableError(
      `no dashboard at ${base} (${reason}); on the SigNoz host run ` +
        "`agent-introspection dashboard install --repo <checkout>`",
      { cause: error },
    );
  }
  if (res.status < 200 || res.status >= 300) {
    const message = parseErrorMessage(res.body, res.statusText);
    if (res.status === 400) {
      throw new CliValidationError(`dashboard refused ${path}: ${message}`);
    }
    throw new DashboardRuntimeError(
      `dashboard ${path} failed (${res.status}): ${message}`,
    );
  }
  try {
    return JSON.parse(res.body) as unknown;
  } catch (error) {
    throw new DashboardRuntimeError(`dashboard ${path} returned invalid JSON`, {
      cause: error,
    });
  }
}

export async function getObject(
  base: string,
  path: string,
  params?: Readonly<Record<string, string>>,
  opener: DashboardOpener = defaultDashboardOpener,
): Promise<JsonObject> {
  const payload = await getJson(base, path, params, opener);
  if (!isPlainObject(payload)) {
    throw new DashboardRuntimeError(
      `dashboard ${path} returned unexpected JSON type`,
    );
  }
  return payload;
}

export function trimmedResponse(
  response: JsonObject,
  rows: number | null,
): JsonObject {
  if (rows === null) return response;
  const rawData = isPlainObject(response["data"]) ? response["data"] : {};
  const sliced: JsonObject = {};
  const truncated: Record<string, number> = {};
  for (const [name, found] of Object.entries(rawData)) {
    if (Array.isArray(found)) {
      if (found.length > rows) truncated[name] = found.length;
      sliced[name] = found.slice(0, rows);
    } else {
      sliced[name] = found;
    }
  }
  return { ...response, data: sliced, truncated };
}

export function viewTitles(registry: JsonObject): Map<string, string> {
  const titles = new Map<string, string>();
  const signals = Array.isArray(registry["signals"]) ? registry["signals"] : [];
  for (const item of signals) {
    if (isPlainObject(item)) {
      titles.set(String(item["view"] ?? ""), String(item["view_title"] ?? ""));
    }
  }
  return titles;
}
