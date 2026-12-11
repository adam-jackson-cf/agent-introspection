/**
 * Zero-dependency Node 18+ HTTP/HTTPS transport with gzip, mTLS, proxy
 * awareness (HTTP_PROXY / HTTPS_PROXY / NO_PROXY), and strict timeouts.
 */

import { readFileSync } from "node:fs";
import * as http from "node:http";
import * as https from "node:https";
import { gzipSync } from "node:zlib";
import type { EdgeTlsConfig } from "./config";

const MAX_RESPONSE_BYTES = 64 * 1024;

export interface HttpPostOptions {
  url: string;
  body: Buffer;
  contentType: string;
  headers?: Record<string, string>;
  gzip?: boolean;
  timeoutMs: number;
  tls?: EdgeTlsConfig;
}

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

function matchesNoProxy(hostname: string, noProxy: string): boolean {
  const target = hostname.toLowerCase();
  for (const rawEntry of noProxy.split(",")) {
    const entry = rawEntry.trim().toLowerCase();
    if (!entry) continue;
    if (entry === "*") return true;
    const hostOnly = entry.replace(/:\d+$/, "");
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

function buildTlsOptions(tls?: EdgeTlsConfig): Partial<https.RequestOptions> {
  if (!tls) return {};
  const opts: Partial<https.RequestOptions> = {};
  if (tls.caFile) opts.ca = readFileSync(tls.caFile);
  if (tls.certFile) opts.cert = readFileSync(tls.certFile);
  if (tls.keyFile) opts.key = readFileSync(tls.keyFile);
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

function buildRequestOptions(
  target: URL,
  method: "GET" | "POST",
  headers: Record<string, string>,
  options: { timeoutMs: number; tls?: EdgeTlsConfig; proxyUrl?: URL | null },
): { isHttps: boolean; reqOptions: https.RequestOptions } {
  const useHttpProxy = Boolean(options.proxyUrl) && target.protocol === "http:";
  const connectUrl = useHttpProxy ? options.proxyUrl! : target;
  const isHttps = connectUrl.protocol === "https:";
  const path = useHttpProxy
    ? target.toString()
    : `${target.pathname}${target.search}`;
  const reqOptions: https.RequestOptions = {
    protocol: connectUrl.protocol,
    hostname: connectUrl.hostname,
    port: connectUrl.port || (isHttps ? 443 : 80),
    path,
    method,
    headers,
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
  options: { timeoutMs: number; tls?: EdgeTlsConfig; proxyUrl?: URL | null },
): Promise<HttpResponse> {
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
    tls?: EdgeTlsConfig;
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
