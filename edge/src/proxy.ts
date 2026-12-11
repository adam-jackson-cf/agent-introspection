/**
 * Mode 2 — Opt-in local loopback OTLP Scrubber Proxy (`edge.mjs proxy`).
 *
 * Strictly binds to loopback (`127.0.0.1` / `::1` / `localhost`), accepts
 * OTLP/HTTP JSON and Protobuf (+ gzip) on `/v1/logs`, `/v1/traces`, and
 * `/v1/metrics`, strips raw payloads/secrets deterministically, forwards
 * upstream, and atomically spools scrubbed payloads when offline.
 *
 * Also supports Option 1B Unix domain socket (`edge.sock`) for sub-3ms warm
 * hook delivery when enabled.
 */

import { existsSync, mkdirSync, unlinkSync } from "node:fs";
import * as http from "node:http";
import * as net from "node:net";
import { dirname } from "node:path";
import { gunzipSync } from "node:zlib";
import {
  assertLoopbackListen,
  EDGE_VERSION,
  resolveAuthToken,
  type EdgeConfig,
} from "./config";
import { httpPost } from "./http-client";
import {
  scrubOtlpLogsJson,
  scrubOtlpLogsProtobuf,
  scrubOtlpTracesJson,
  scrubOtlpTracesProtobuf,
  type ScrubStats,
} from "./otlp-scrub";
import { writeSpoolItem, type HttpPoster } from "./spool";

const MAX_REQUEST_BYTES = 16 * 1024 * 1024;

export interface ProxyCounters {
  requestsTotal: number;
  forwarded: number;
  spooledOffline: number;
  droppedParseErrors: number;
  recordsScrubbed: number;
  fieldsStripped: number;
  exposuresTagged: number;
  socketEvents: number;
}

export interface RunningEdgeProxy {
  server: http.Server;
  socketServer: net.Server | null;
  url: string;
  counters: ProxyCounters;
  close(): Promise<void>;
}

function readBoundedBody(
  req: http.IncomingMessage,
  maxBytes: number,
): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let total = 0;
    req.on("data", (chunk: Buffer) => {
      total += chunk.length;
      if (total > maxBytes) {
        req.destroy(new Error("request body too large"));
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => resolve(Buffer.concat(chunks)));
    req.on("error", reject);
  });
}

function isProtobufContentType(contentType: string): boolean {
  const lower = contentType.toLowerCase();
  return (
    lower.includes("application/x-protobuf") ||
    lower.includes("application/protobuf")
  );
}

function decodeBody(raw: Buffer, contentEncoding: string): Buffer {
  if (contentEncoding.toLowerCase().includes("gzip")) {
    return gunzipSync(raw);
  }
  return raw;
}

function scrubBySignal(
  signal: "logs" | "traces",
  body: Buffer,
  isProtobuf: boolean,
  config: EdgeConfig,
): { body: Buffer; stats: ScrubStats } {
  const opts = {
    hostId: config.hostId,
    promptExport: config.otlpProxy.promptExport,
  };
  if (signal === "logs") {
    return isProtobuf
      ? scrubOtlpLogsProtobuf(body, opts)
      : scrubOtlpLogsJson(body, opts);
  }
  return isProtobuf
    ? scrubOtlpTracesProtobuf(body, opts)
    : scrubOtlpTracesJson(body, opts);
}

function spoolScrubbedOtlp(
  config: EdgeConfig,
  signal: "logs" | "traces" | "metrics",
  body: Buffer,
  contentType: string,
): void {
  const kind =
    signal === "traces"
      ? "otlp_traces"
      : signal === "metrics"
        ? "otlp_metrics"
        : "otlp_logs";
  writeSpoolItem(config, kind, {
    content_type: contentType,
    body_base64: body.toString("base64"),
  });
}

async function forwardOrSpool(params: {
  config: EdgeConfig;
  signal: "logs" | "traces" | "metrics";
  body: Buffer;
  contentType: string;
  poster: HttpPoster;
  counters: ProxyCounters;
}): Promise<void> {
  const upstreamBase = params.config.otlpProxy.upstream
    .replace(/\/v1\/(?:logs|traces|metrics|ingest)$/, "")
    .replace(/\/+$/, "");
  const url = `${upstreamBase}/v1/${params.signal}`;
  const token = resolveAuthToken(params.config);
  const headers: Record<string, string> = {
    "X-Introspection-Host": params.config.hostId,
    "X-Introspection-Edge-Proxy": EDGE_VERSION,
  };
  if (token) headers["Authorization"] = `Bearer ${token}`;

  try {
    const resp = await params.poster({
      url,
      body: params.body,
      contentType: params.contentType,
      headers,
      gzip: true,
      timeoutMs: params.config.httpTimeoutMs,
      tls: params.config.tls,
    });
    if (resp.status >= 200 && resp.status < 300) {
      params.counters.forwarded += 1;
      return;
    }
    if (resp.status === 429 || resp.status >= 500) {
      spoolScrubbedOtlp(
        params.config,
        params.signal,
        params.body,
        params.contentType,
      );
      params.counters.spooledOffline += 1;
    }
  } catch {
    spoolScrubbedOtlp(
      params.config,
      params.signal,
      params.body,
      params.contentType,
    );
    params.counters.spooledOffline += 1;
  }
}

function parseSignalPath(
  pathname: string,
): "logs" | "traces" | "metrics" | null {
  if (pathname === "/v1/logs") return "logs";
  if (pathname === "/v1/traces") return "traces";
  if (pathname === "/v1/metrics") return "metrics";
  return null;
}

function sendJson(
  res: http.ServerResponse,
  status: number,
  body: Record<string, unknown>,
): void {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    "Content-Type": "application/json",
    "Content-Length": Buffer.byteLength(payload),
  });
  res.end(payload);
}

function startSocketListener(
  config: EdgeConfig,
  counters: ProxyCounters,
): net.Server | null {
  const socketPath = config.otlpProxy.socketPath;
  if (!socketPath || process.platform === "win32") return null;
  try {
    mkdirSync(dirname(socketPath), { recursive: true, mode: 0o700 });
    if (existsSync(socketPath)) unlinkSync(socketPath);
  } catch {
    return null;
  }
  const server = net.createServer((conn) => {
    let buffer = "";
    conn.on("data", (chunk: Buffer) => {
      buffer += chunk.toString("utf8");
      if (buffer.length > MAX_REQUEST_BYTES) {
        conn.destroy();
        return;
      }
      let idx = buffer.indexOf("\n");
      while (idx >= 0) {
        const line = buffer.slice(0, idx).trim();
        buffer = buffer.slice(idx + 1);
        if (line) {
          try {
            const parsed = JSON.parse(line) as {
              kind?: string;
              payload?: Record<string, unknown>;
            };
            if (parsed.kind && parsed.payload) {
              writeSpoolItem(
                config,
                parsed.kind as "hook_event",
                parsed.payload,
              );
              counters.socketEvents += 1;
            }
          } catch {
            // drop malformed socket line safely
          }
        }
        idx = buffer.indexOf("\n");
      }
    });
  });
  server.on("error", () => {
    // non-fatal: hooks fall back to direct file spool
  });
  server.listen(socketPath);
  return server;
}

async function handleProxyRequest(params: {
  req: http.IncomingMessage;
  res: http.ServerResponse;
  config: EdgeConfig;
  poster: HttpPoster;
  counters: ProxyCounters;
}): Promise<void> {
  const { req, res, config, poster, counters } = params;
  const pathname = (req.url ?? "/").split("?")[0] ?? "/";
  if (req.method === "GET" && pathname === "/healthz") {
    sendJson(res, 200, {
      status: "ok",
      version: EDGE_VERSION,
      host_id: config.hostId,
      fail_closed: config.otlpProxy.failClosed,
      prompt_export: config.otlpProxy.promptExport,
      counters,
    });
    return;
  }

  const signal = req.method === "POST" ? parseSignalPath(pathname) : null;
  if (!signal) {
    sendJson(res, 404, { error: "not_found" });
    return;
  }

  counters.requestsTotal += 1;
  await processProxySignal({ req, res, signal, config, poster, counters });
}

async function processProxySignal(params: {
  req: http.IncomingMessage;
  res: http.ServerResponse;
  signal: "logs" | "traces" | "metrics";
  config: EdgeConfig;
  poster: HttpPoster;
  counters: ProxyCounters;
}): Promise<void> {
  const { req, res, signal, config, poster, counters } = params;
  let rawBody: Buffer;
  try {
    rawBody = await readBoundedBody(req, MAX_REQUEST_BYTES);
  } catch {
    sendJson(res, 413, { error: "payload_too_large" });
    return;
  }

  const contentType = String(req.headers["content-type"] ?? "application/json");
  const isProtobuf = isProtobufContentType(contentType);
  let decoded: Buffer;
  try {
    decoded = decodeBody(
      rawBody,
      String(req.headers["content-encoding"] ?? ""),
    );
  } catch {
    counters.droppedParseErrors += 1;
    sendJson(res, 200, { partialSuccess: {} });
    return;
  }

  const outboundBody = scrubOrDrop(
    signal,
    decoded,
    isProtobuf,
    config,
    counters,
  );
  if (outboundBody === null) {
    sendJson(res, 200, { partialSuccess: {} });
    return;
  }

  await forwardOrSpool({
    config,
    signal,
    body: outboundBody,
    contentType: isProtobuf ? "application/x-protobuf" : "application/json",
    poster,
    counters,
  });
  sendJson(res, 200, { partialSuccess: {} });
}

function scrubOrDrop(
  signal: "logs" | "traces" | "metrics",
  decoded: Buffer,
  isProtobuf: boolean,
  config: EdgeConfig,
  counters: ProxyCounters,
): Buffer | null {
  if (signal === "metrics") return decoded;
  try {
    const scrubbed = scrubBySignal(signal, decoded, isProtobuf, config);
    counters.recordsScrubbed += scrubbed.stats.recordsProcessed;
    counters.fieldsStripped += scrubbed.stats.fieldsStripped;
    counters.exposuresTagged += scrubbed.stats.exposuresTagged;
    return scrubbed.body;
  } catch {
    counters.droppedParseErrors += 1;
    return config.otlpProxy.failClosed ? null : decoded;
  }
}

export async function startEdgeProxy(
  config: EdgeConfig,
  options: {
    poster?: HttpPoster;
    enableSocket?: boolean;
  } = {},
): Promise<RunningEdgeProxy> {
  const { host, port } = assertLoopbackListen(config.otlpProxy.listen);
  const poster = options.poster ?? httpPost;
  const counters: ProxyCounters = {
    requestsTotal: 0,
    forwarded: 0,
    spooledOffline: 0,
    droppedParseErrors: 0,
    recordsScrubbed: 0,
    fieldsStripped: 0,
    exposuresTagged: 0,
    socketEvents: 0,
  };

  const server = http.createServer((req, res) => {
    handleProxyRequest({ req, res, config, poster, counters }).catch(() => {
      if (!res.headersSent) sendJson(res, 500, { error: "internal_error" });
    });
  });

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, host, () => {
      server.removeListener("error", reject);
      resolve();
    });
  });

  const addr = server.address();
  const actualPort = typeof addr === "object" && addr ? addr.port : port;
  const url = `http://${host.includes(":") ? `[${host}]` : host}:${actualPort}`;
  const socketServer =
    options.enableSocket === true
      ? startSocketListener(config, counters)
      : null;

  return {
    server,
    socketServer,
    url,
    counters,
    async close(): Promise<void> {
      if (socketServer) {
        await new Promise<void>((resolve) =>
          socketServer.close(() => resolve()),
        );
        try {
          if (existsSync(config.otlpProxy.socketPath)) {
            unlinkSync(config.otlpProxy.socketPath);
          }
        } catch {
          // ignore
        }
      }
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}
