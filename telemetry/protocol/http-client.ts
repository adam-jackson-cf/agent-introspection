/**
 * Zero-dependency Node 18+ HTTP/HTTPS transport with gzip, mTLS, proxy
 * awareness (HTTP_PROXY / HTTPS_PROXY / NO_PROXY), and strict timeouts.
 */

import { readFileSync } from "node:fs";
import * as http from "node:http";
import * as https from "node:https";
import * as net from "node:net";
import * as tls from "node:tls";
import { gzipSync } from "node:zlib";
import type { TlsConfig } from "./config";

const MAX_RESPONSE_BYTES = 64 * 1024;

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

export class HttpTransportError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = "HttpTransportError";
    this.code = code;
  }
}

function normalizeNoProxyHost(entry: string): string {
  const trimmed = entry.trim().toLowerCase();
  if (trimmed.startsWith("[")) {
    const end = trimmed.indexOf("]");
    return end > 1 ? trimmed.slice(1, end) : trimmed;
  }
  const firstColon = trimmed.indexOf(":");
  const lastColon = trimmed.lastIndexOf(":");
  if (firstColon > 0 && firstColon === lastColon) {
    return trimmed.slice(0, firstColon);
  }
  return trimmed;
}

export function matchesNoProxy(hostname: string, noProxy: string): boolean {
  const target = stripIpv6Brackets(hostname.trim().toLowerCase());
  for (const rawEntry of noProxy.split(",")) {
    const entry = rawEntry.trim().toLowerCase();
    if (!entry) continue;
    if (entry === "*") return true;
    const hostOnly = normalizeNoProxyHost(entry);
    if (hostOnly.startsWith(".")) {
      if (target === hostOnly.slice(1) || target.endsWith(hostOnly))
        return true;
    } else if (target === hostOnly || target.endsWith(`.${hostOnly}`)) {
      return true;
    }
  }
  return false;
}

function proxyEnvForProtocol(protocol: string, env: NodeJS.ProcessEnv): string {
  if (protocol === "https:") {
    return env["HTTPS_PROXY"] ?? env["https_proxy"] ?? "";
  }
  return env["HTTP_PROXY"] ?? env["http_proxy"] ?? "";
}

function resolveProxyUrl(
  target: URL,
  env: NodeJS.ProcessEnv = process.env,
): URL | null {
  const noProxy = env["NO_PROXY"] ?? env["no_proxy"] ?? "";
  if (noProxy && matchesNoProxy(target.hostname, noProxy)) return null;
  const raw = proxyEnvForProtocol(target.protocol, env).trim();
  if (!raw) return null;
  try {
    return new URL(raw);
  } catch {
    return null;
  }
}

function buildTlsOptions(tlsConfig?: TlsConfig): Partial<https.RequestOptions> {
  if (!tlsConfig) return {};
  const opts: Partial<https.RequestOptions> = {};
  if (tlsConfig.caFile) opts.ca = readFileSync(tlsConfig.caFile);
  if (tlsConfig.certFile) opts.cert = readFileSync(tlsConfig.certFile);
  if (tlsConfig.keyFile) opts.key = readFileSync(tlsConfig.keyFile);
  return opts;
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

function proxyAuthHeader(proxyUrl: URL): Record<string, string> {
  if (!proxyUrl.username && !proxyUrl.password) return {};
  const user = decodeURIComponent(proxyUrl.username);
  const pass = decodeURIComponent(proxyUrl.password);
  const encoded = Buffer.from(`${user}:${pass}`, "utf8").toString("base64");
  return { "Proxy-Authorization": `Basic ${encoded}` };
}

function parseConnectStatus(head: string): number {
  const firstLine = head.split("\r\n", 1)[0] ?? "";
  const match = /^HTTP\/\d+\.\d+\s+(\d{3})/.exec(firstLine);
  return match ? Number(match[1]) : 0;
}

function buildConnectRequest(authority: string, proxyUrl: URL): string {
  const auth = proxyAuthHeader(proxyUrl)["Proxy-Authorization"];
  const lines = [`CONNECT ${authority} HTTP/1.1`, `Host: ${authority}`];
  if (auth) lines.push(`Proxy-Authorization: ${auth}`);
  lines.push("Connection: keep-alive", "", "");
  return lines.join("\r\n");
}

function stripIpv6Brackets(hostname: string): string {
  return hostname.startsWith("[") && hostname.endsWith("]")
    ? hostname.slice(1, -1)
    : hostname;
}

function tlsServername(hostname: string): string | undefined {
  const clean = stripIpv6Brackets(hostname);
  return net.isIP(clean) === 0 ? clean : undefined;
}

function openProxySocket(proxyUrl: URL, tlsConfig?: TlsConfig): net.Socket {
  const proxyIsHttps = proxyUrl.protocol === "https:";
  const host = stripIpv6Brackets(proxyUrl.hostname);
  const port = Number(proxyUrl.port || (proxyIsHttps ? 443 : 80));
  if (proxyIsHttps) {
    const servername = tlsServername(proxyUrl.hostname);
    return tls.connect({
      host,
      port,
      ...(servername ? { servername } : {}),
      ...buildTlsOptions(tlsConfig),
    });
  }
  return net.connect({ host, port });
}

function openConnectTunnel(
  proxyUrl: URL,
  target: URL,
  timeoutMs: number,
  tlsConfig?: TlsConfig,
): Promise<tls.TLSSocket> {
  return new Promise((resolve, reject) => {
    const authority = `${target.hostname}:${target.port || "443"}`;
    const socket = openProxySocket(proxyUrl, tlsConfig);
    let settled = false;
    let buf = "";

    const fail = (code: string, msg: string): void => {
      if (settled) return;
      settled = true;
      socket.destroy();
      reject(new HttpTransportError(code, msg));
    };

    const onData = (chunk: Buffer): void => {
      buf += chunk.toString("latin1");
      const headerEnd = buf.indexOf("\r\n\r\n");
      if (headerEnd < 0) {
        if (buf.length > 16 * 1024) {
          fail("ProxyConnectError", "proxy CONNECT response too large");
        }
        return;
      }
      socket.removeListener("data", onData);
      const status = parseConnectStatus(buf.slice(0, headerEnd));
      if (status !== 200) {
        fail("ProxyConnectError", `proxy CONNECT failed with status ${status}`);
        return;
      }
      settled = true;
      socket.setTimeout(0);
      const targetSni = tlsServername(target.hostname);
      resolve(
        tls.connect({
          socket,
          ...(targetSni ? { servername: targetSni } : {}),
          ...buildTlsOptions(tlsConfig),
        }),
      );
    };

    socket.setTimeout(timeoutMs, () => {
      fail("TimeoutError", "proxy CONNECT timed out");
    });
    socket.on("error", (err) => {
      const code =
        (err as NodeJS.ErrnoException).code ?? err.name ?? "ProxyError";
      fail(code, err.message);
    });
    socket.on("close", () => {
      fail("ProxyConnectError", "proxy closed before CONNECT completed");
    });
    socket.on("data", onData);
    socket.write(buildConnectRequest(authority, proxyUrl));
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

function formatHttpRequestHead(
  target: URL,
  method: "GET" | "POST",
  headers: Record<string, string>,
): string {
  const hostHeader = target.port
    ? `${target.hostname}:${target.port}`
    : target.hostname;
  const path = `${target.pathname || "/"}${target.search}`;
  const lines = [`${method} ${path} HTTP/1.1`, `Host: ${hostHeader}`];
  for (const [k, v] of Object.entries(headers)) {
    const lower = k.toLowerCase();
    if (lower === "host" || lower === "connection") continue;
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
    tlsSocket.write(formatHttpRequestHead(target, method, headers));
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
  const payload = options.gzip ? gzipSync(options.body) : options.body;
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
  const proxyUrl = resolveProxyUrl(target);
  return requestDirect(target, "GET", options.headers ?? {}, null, {
    timeoutMs: options.timeoutMs,
    ...(options.tls ? { tls: options.tls } : {}),
    proxyUrl,
  });
}
