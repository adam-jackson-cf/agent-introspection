import * as http from "node:http";
import * as https from "node:https";
import { promisify } from "node:util";
import { gzip } from "node:zlib";
import type { TlsConfig } from "./config";
import {
  buildTlsOptions,
  HttpTransportError,
  matchesNoProxy,
  openConnectTunnel,
  parseConnectStatus,
  proxyAuthHeader,
  resolveProxyUrl,
  stripIpv6Brackets,
} from "./http-proxy";

export { HttpTransportError, matchesNoProxy };

const MAX_RESPONSE_BYTES = 64 * 1024;
const gzipAsync = promisify(gzip);
const VALID_HEADER_NAME_RE = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/;

function hasHeaderControlChar(value: string): boolean {
  return value.includes("\r") || value.includes("\n") || value.includes("\0");
}

function stripHeaderControlChars(value: string): string {
  return value.replaceAll("\r", "").replaceAll("\n", "").replaceAll("\0", "");
}

export interface HttpPostOptions {
  url: string;
  body: Buffer;
  contentType: string;
  headers?: Record<string, string>;
  gzip?: boolean;
  timeoutMs: number;
  tls?: TlsConfig;
}

export type HttpPoster = (opts: HttpPostOptions) => Promise<HttpResponse>;

export interface HttpResponse {
  status: number;
  body: Buffer;
  headers: http.IncomingHttpHeaders;
}

function collectResponse(
  res: http.IncomingMessage,
  resolve: (value: HttpResponse) => void,
  reject: (err: Error) => void,
): void {
  const chunks: Buffer[] = [];
  let total = 0;
  res.on("data", (chunk: Buffer) => {
    if (total < MAX_RESPONSE_BYTES) {
      const remaining = MAX_RESPONSE_BYTES - total;
      chunks.push(
        chunk.length <= remaining ? chunk : chunk.subarray(0, remaining),
      );
      total += Math.min(chunk.length, remaining);
    }
  });
  res.on("end", () => {
    resolve({
      status: res.statusCode ?? 0,
      body: Buffer.concat(chunks),
      headers: res.headers,
    });
  });
  res.on("error", (err) => {
    reject(new HttpTransportError("ResponseError", err.message));
  });
}

function parseHttpHead(head: string): {
  status: number;
  headers: http.IncomingHttpHeaders;
} {
  const lines = head.split("\r\n");
  const status = parseConnectStatus(lines[0] ?? "");
  const headers: http.IncomingHttpHeaders = {};
  for (let i = 1; i < lines.length; i += 1) {
    const line = lines[i]!;
    const idx = line.indexOf(":");
    if (idx <= 0) continue;
    headers[line.slice(0, idx).trim().toLowerCase()] = line
      .slice(idx + 1)
      .trim();
  }
  return { status, headers };
}

function decodeChunkedBody(raw: Buffer): Buffer {
  const parts: Buffer[] = [];
  let pos = 0;
  while (pos < raw.length) {
    const lineEnd = raw.indexOf("\r\n", pos);
    if (lineEnd < 0) break;
    const sizeHex = raw.slice(pos, lineEnd).toString("latin1").split(";")[0]!;
    const size = Number.parseInt(sizeHex.trim(), 16);
    if (!Number.isFinite(size) || size <= 0) break;
    const start = lineEnd + 2;
    parts.push(raw.subarray(start, start + size));
    pos = start + size + 2;
  }
  return Buffer.concat(parts);
}

export function formatHttpRequestHead(
  target: URL,
  method: "GET" | "POST",
  headers: Record<string, string>,
): string {
  const hostHeader = target.port
    ? `${target.hostname}:${target.port}`
    : target.hostname;
  const path = `${target.pathname || "/"}${target.search}`;
  if (hasHeaderControlChar(path) || hasHeaderControlChar(hostHeader)) {
    throw new HttpTransportError(
      "InvalidHeader",
      "request target contains illegal control characters",
    );
  }
  const lines = [`${method} ${path} HTTP/1.1`, `Host: ${hostHeader}`];
  for (const [k, v] of Object.entries(headers)) {
    const lower = k.toLowerCase();
    if (lower === "host" || lower === "connection") continue;
    if (!VALID_HEADER_NAME_RE.test(k) || hasHeaderControlChar(v)) {
      throw new HttpTransportError(
        "InvalidHeader",
        `invalid HTTP header: ${stripHeaderControlChars(k)}`,
      );
    }
    lines.push(`${k}: ${v}`);
  }
  lines.push("Connection: close", "", "");
  return lines.join("\r\n");
}

function parseRawHttpResponse(raw: Buffer): HttpResponse {
  const sep = raw.indexOf("\r\n\r\n");
  if (sep < 0) {
    throw new HttpTransportError("ResponseError", "malformed HTTP response");
  }
  const { status, headers } = parseHttpHead(
    raw.subarray(0, sep).toString("latin1"),
  );
  const rest = raw.subarray(sep + 4);
  const te = String(headers["transfer-encoding"] ?? "").toLowerCase();
  const decoded = te.includes("chunked") ? decodeChunkedBody(rest) : rest;
  return {
    status,
    headers,
    body: decoded.subarray(0, MAX_RESPONSE_BYTES),
  };
}

async function requestViaConnectProxy(
  target: URL,
  method: "GET" | "POST",
  headers: Record<string, string>,
  payload: Buffer | null,
  options: { timeoutMs: number; tls?: TlsConfig; proxyUrl: URL },
): Promise<HttpResponse> {
  const head = formatHttpRequestHead(target, method, headers);
  const tlsSocket = await openConnectTunnel(
    options.proxyUrl,
    target,
    options.timeoutMs,
    options.tls,
  );
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let total = 0;
    let settled = false;
    const finishErr = (code: string, msg: string): void => {
      if (settled) return;
      settled = true;
      tlsSocket.destroy();
      reject(new HttpTransportError(code, msg));
    };
    tlsSocket.setTimeout(options.timeoutMs, () => {
      finishErr("TimeoutError", "request timed out");
    });
    tlsSocket.on("data", (chunk: Buffer) => {
      if (total < MAX_RESPONSE_BYTES + 16 * 1024) {
        chunks.push(chunk);
        total += chunk.length;
      }
    });
    tlsSocket.on("end", () => {
      if (settled) return;
      settled = true;
      try {
        resolve(parseRawHttpResponse(Buffer.concat(chunks)));
      } catch (err) {
        reject(err instanceof Error ? err : new Error(String(err)));
      }
    });
    tlsSocket.on("error", (err) => {
      const code =
        (err as NodeJS.ErrnoException).code ?? err.name ?? "NetworkError";
      finishErr(code, err.message);
    });
    tlsSocket.write(head);
    if (payload && payload.length > 0) tlsSocket.write(payload);
  });
}

function buildRequestOptions(
  target: URL,
  method: "GET" | "POST",
  headers: Record<string, string>,
  options: { timeoutMs: number; tls?: TlsConfig; proxyUrl?: URL | null },
): { isHttps: boolean; reqOptions: https.RequestOptions } {
  const useHttpProxy = Boolean(options.proxyUrl) && target.protocol === "http:";
  const connectUrl = useHttpProxy ? options.proxyUrl! : target;
  const isHttps = connectUrl.protocol === "https:";
  const path = useHttpProxy
    ? target.toString()
    : `${target.pathname}${target.search}`;
  const reqHeaders = useHttpProxy
    ? { ...proxyAuthHeader(options.proxyUrl!), ...headers }
    : headers;
  const reqOptions: https.RequestOptions = {
    protocol: connectUrl.protocol,
    hostname: stripIpv6Brackets(connectUrl.hostname),
    port: connectUrl.port || (isHttps ? 443 : 80),
    path,
    method,
    headers: reqHeaders,
    timeout: options.timeoutMs,
    ...(isHttps ? buildTlsOptions(options.tls) : {}),
  };
  return { isHttps, reqOptions };
}

function requestDirect(
  target: URL,
  method: "GET" | "POST",
  headers: Record<string, string>,
  payload: Buffer | null,
  options: { timeoutMs: number; tls?: TlsConfig; proxyUrl?: URL | null },
): Promise<HttpResponse> {
  if (options.proxyUrl && target.protocol === "https:") {
    return requestViaConnectProxy(target, method, headers, payload, {
      timeoutMs: options.timeoutMs,
      ...(options.tls ? { tls: options.tls } : {}),
      proxyUrl: options.proxyUrl,
    });
  }
  return new Promise((resolve, reject) => {
    const { isHttps, reqOptions } = buildRequestOptions(
      target,
      method,
      headers,
      options,
    );
    const transport = isHttps ? https : http;
    const req = transport.request(reqOptions, (res) => {
      collectResponse(res, resolve, reject);
    });
    req.on("timeout", () => {
      req.destroy(new HttpTransportError("TimeoutError", "request timed out"));
    });
    req.on("error", (err) => {
      if (err instanceof HttpTransportError) {
        reject(err);
        return;
      }
      const code =
        (err as NodeJS.ErrnoException).code ?? err.name ?? "NetworkError";
      reject(new HttpTransportError(code, err.message));
    });
    if (payload && payload.length > 0) req.write(payload);
    req.end();
  });
}

export async function httpPost(
  options: HttpPostOptions,
): Promise<HttpResponse> {
  let target: URL;
  try {
    target = new URL(options.url);
  } catch {
    throw new HttpTransportError(
      "endpoint_misconfigured",
      `invalid URL: ${options.url}`,
    );
  }
  if (target.protocol !== "http:" && target.protocol !== "https:") {
    throw new HttpTransportError(
      "endpoint_misconfigured",
      `unsupported protocol: ${target.protocol}`,
    );
  }
  const payload = options.gzip ? await gzipAsync(options.body) : options.body;
  const headers: Record<string, string> = {
    "Content-Type": options.contentType,
    "Content-Length": String(payload.length),
    ...options.headers,
  };
  if (options.gzip) {
    headers["Content-Encoding"] = "gzip";
  }
  const proxyUrl = resolveProxyUrl(target);
  return requestDirect(target, "POST", headers, payload, {
    timeoutMs: options.timeoutMs,
    ...(options.tls ? { tls: options.tls } : {}),
    proxyUrl,
  });
}

export async function httpGet(
  url: string,
  options: {
    headers?: Record<string, string>;
    timeoutMs: number;
    tls?: TlsConfig;
  },
): Promise<HttpResponse> {
  let target: URL;
  try {
    target = new URL(url);
  } catch {
    throw new HttpTransportError(
      "endpoint_misconfigured",
      `invalid URL: ${url}`,
    );
  }
  if (target.protocol !== "http:" && target.protocol !== "https:") {
    throw new HttpTransportError(
      "endpoint_misconfigured",
      `unsupported protocol: ${target.protocol}`,
    );
  }
  const proxyUrl = resolveProxyUrl(target);
  return requestDirect(target, "GET", options.headers ?? {}, null, {
    timeoutMs: options.timeoutMs,
    ...(options.tls ? { tls: options.tls } : {}),
    proxyUrl,
  });
}
