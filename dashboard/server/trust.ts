import { gzip } from "node:zlib";
import { promisify } from "node:util";
import { sanitizeResponseJson } from "./egress-redact";

const gzipAsync = promisify(gzip);
const MIN_COMPRESS_BYTES = 1024;

export const LOOPBACK_ADDRESS = "127.0.0.1";

const CSP =
  "default-src 'self'; base-uri 'none'; frame-ancestors 'none'; object-src 'none'; connect-src 'self'; img-src 'self'; script-src 'self'; style-src 'self';";

export const securityHeaders = {
  "content-security-policy": CSP,
  "x-content-type-options": "nosniff",
  "referrer-policy": "no-referrer",
};

export function preSanitizedJsonResponse(
  safeJson: string,
  status = 200,
): Response {
  return new Response(safeJson, {
    status,
    headers: {
      ...securityHeaders,
      "cache-control": "no-store",
      "content-type": "application/json; charset=utf-8",
    },
  });
}

export function jsonResponse(body: unknown, status = 200): Response {
  let safeJson: string;
  let effectiveStatus = status;
  try {
    safeJson = sanitizeResponseJson(body);
  } catch {
    safeJson = JSON.stringify({
      error: "Response blocked by fail-closed egress sanitization",
    });
    effectiveStatus = 500;
  }
  return preSanitizedJsonResponse(safeJson, effectiveStatus);
}

export function acceptsGzip(request: Request): boolean {
  const header = request.headers.get("accept-encoding");
  return header !== null && /\bgzip\b/i.test(header);
}

export async function maybeCompressResponse(
  request: Request,
  response: Response,
): Promise<Response> {
  if (!acceptsGzip(request)) return response;
  if (response.headers.has("content-encoding")) return response;
  if (request.method === "HEAD") return response;
  const raw = Buffer.from(await response.arrayBuffer());
  if (raw.byteLength < MIN_COMPRESS_BYTES) {
    return new Response(raw, {
      status: response.status,
      headers: new Headers(response.headers),
    });
  }
  const compressed = await gzipAsync(raw, { level: 1 });
  const headers = new Headers(response.headers);
  headers.set("content-encoding", "gzip");
  headers.set("vary", "Accept-Encoding");
  headers.set("content-length", String(compressed.byteLength));
  return new Response(compressed, { status: response.status, headers });
}

function normalizeAllowedHost(entry: string): string {
  return entry.trim().toLowerCase();
}

const WILDCARD_BIND_HOSTS = new Set(["0.0.0.0", "::", "[::]"]);

function addBindHosts(hosts: Set<string>, bindHost: string): void {
  const cleanBind = normalizeAllowedHost(bindHost);
  if (WILDCARD_BIND_HOSTS.has(cleanBind)) {
    hosts.add("localhost");
    hosts.add("[::1]");
    return;
  }
  if (cleanBind === "") return;
  const formatted =
    cleanBind.includes(":") && !cleanBind.startsWith("[")
      ? `[${cleanBind}]`
      : cleanBind;
  hosts.add(formatted);
}

function addNormalizedEntries(
  hosts: Set<string>,
  entries: readonly string[],
): void {
  for (const item of entries) {
    const clean = normalizeAllowedHost(item);
    if (clean !== "") hosts.add(clean);
  }
}

export function resolveAllowedHosts(
  bindHost: string = LOOPBACK_ADDRESS,
  explicit?: readonly string[],
  env: Record<string, string | undefined> = process.env,
): string[] {
  const hosts = new Set<string>([LOOPBACK_ADDRESS]);
  addBindHosts(hosts, bindHost);
  const envRaw = env["INTROSPECTION_DASHBOARD_ALLOWED_HOSTS"] ?? "";
  addNormalizedEntries(hosts, envRaw.split(","));
  addNormalizedEntries(hosts, explicit ?? []);
  return [...hosts];
}

function entryMatchesHost(
  entry: string,
  normalizedUrlHost: string,
  normalizedHeader: string,
  port: number,
): boolean {
  if (entry.includes(":") && !entry.startsWith("[")) {
    return normalizedHeader === entry;
  }
  if (normalizedUrlHost !== entry) return false;
  if (normalizedHeader === `${entry}:${port}`) return true;
  return (port === 80 || port === 443) && normalizedHeader === entry;
}

function isHostAllowed(
  urlHostname: string,
  hostHeader: string,
  port: number,
  allowedHosts: ReadonlySet<string>,
): boolean {
  const normalizedUrlHost = urlHostname.toLowerCase();
  const normalizedHeader = hostHeader.toLowerCase();
  for (const entry of allowedHosts) {
    if (entryMatchesHost(entry, normalizedUrlHost, normalizedHeader, port)) {
      return true;
    }
  }
  return false;
}

export function isTrustedRequest(
  request: Request,
  port: number,
  allowedHosts: ReadonlySet<string>,
): boolean {
  let url: URL;
  try {
    url = new URL(request.url);
  } catch {
    return false;
  }
  const hostHeader = request.headers.get("host");
  if (!hostHeader) return false;
  const effectivePort = url.port ? Number(url.port) : port;
  if (!Number.isInteger(effectivePort) || effectivePort < 1) return false;
  if (!isHostAllowed(url.hostname, hostHeader, effectivePort, allowedHosts)) {
    return false;
  }
  const origin = request.headers.get("origin");
  if (origin === null) return true;
  const normalizedHost = hostHeader.toLowerCase();
  return (
    origin.toLowerCase() === `http://${normalizedHost}` ||
    origin.toLowerCase() === `https://${normalizedHost}`
  );
}
