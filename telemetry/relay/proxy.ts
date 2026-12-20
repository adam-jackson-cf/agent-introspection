/**
 * Mode 2 — Opt-in local loopback OTLP Scrubber Proxy (`relay.mjs proxy`).
 *
 * Strictly binds to loopback (`127.0.0.1` / `::1` / `localhost`), accepts
 * OTLP/HTTP JSON and Protobuf (+ gzip) on `/v1/logs`, `/v1/traces`, and
 * `/v1/metrics`, strips raw payloads/secrets deterministically, forwards
 * upstream, and atomically spools scrubbed payloads when offline.
 *
 * Also supports Option 1B Unix domain socket (`relay.sock`) for sub-3ms warm
 * hook delivery when enabled.
 */

import { existsSync, mkdirSync, unlinkSync } from "node:fs";
import * as http from "node:http";
import * as net from "node:net";
import { dirname } from "node:path";
import { gunzipSync } from "node:zlib";
import {
  assertLoopbackListen,
  TELEMETRY_VERSION,
  resolveAuthToken,
  type RelayConfig,
} from "../protocol/config";
import { httpPost } from "../protocol/http-client";
import {
  scrubOtlpLogsJson,
  scrubOtlpLogsProtobuf,
  scrubOtlpMetricsJson,
  scrubOtlpMetricsProtobuf,
  scrubOtlpTracesJson,
  scrubOtlpTracesProtobuf,
  type ScrubStats,
} from "../protocol/otlp-scrub";
import {
  enforceRingBuffer,
  flushSpool,
  hasPartialSuccessRejections,
  quarantineSpoolItem,
  writeSpoolItem,
  type HttpPoster,
} from "./spool";

const MAX_REQUEST_BYTES = 16 * 1024 * 1024;

export interface ProxyCounters {
  requestsTotal: number;
  forwarded: number;
  spooledOffline: number;
  replayedFromSpool: number;
  quarantined: number;
  droppedParseErrors: number;
  recordsScrubbed: number;
  fieldsStripped: number;
  exposuresTagged: number;
  socketEvents: number;
}

export interface RunningRelayProxy {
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
    try {
      return gunzipSync(raw, { maxOutputLength: MAX_REQUEST_BYTES });
    } catch (err) {
      const code = (err as NodeJS.ErrnoException)?.code;
      if (err instanceof RangeError || code === "ERR_BUFFER_TOO_LARGE") {
        throw new Error("request body too large", { cause: err });
      }
      throw err;
    }
  }
  return raw;
}

function scrubBySignal(
  signal: "logs" | "traces" | "metrics",
  body: Buffer,
  isProtobuf: boolean,
  config: RelayConfig,
): { body: Buffer; stats: ScrubStats } {
  const opts = {
    hostId: config.hostId,
    promptExport: config.otlpProxy.promptExport,
    directEnrich: true,
  };
  if (signal === "logs") {
    return isProtobuf
      ? scrubOtlpLogsProtobuf(body, opts)
      : scrubOtlpLogsJson(body, opts);
  }
  if (signal === "metrics") {
    return isProtobuf
      ? scrubOtlpMetricsProtobuf(body, opts)
      : scrubOtlpMetricsJson(body, opts);
  }
  return isProtobuf
    ? scrubOtlpTracesProtobuf(body, opts)
    : scrubOtlpTracesJson(body, opts);
}

function signalKind(
  signal: "logs" | "traces" | "metrics",
): "otlp_logs" | "otlp_traces" | "otlp_metrics" {
  if (signal === "traces") return "otlp_traces";
  if (signal === "metrics") return "otlp_metrics";
  return "otlp_logs";
}

function spoolScrubbedOtlp(
  config: RelayConfig,
  signal: "logs" | "traces" | "metrics",
  body: Buffer,
  contentType: string,
): void {
  const targetEndpoint = config.otlpProxy.upstream.trim();
  writeSpoolItem(config, signalKind(signal), {
    content_type: contentType,
    body_base64: body.toString("base64"),
    ...(targetEndpoint ? { target_endpoint: targetEndpoint } : {}),
  });
  enforceRingBuffer(config);
}

function quarantineScrubbedOtlp(
  config: RelayConfig,
  signal: "logs" | "traces" | "metrics",
  body: Buffer,
  contentType: string,
): void {
  quarantineSpoolItem(config, signalKind(signal), {
    content_type: contentType,
    body_base64: body.toString("base64"),
  });
}

function shouldRetryStatus(status: number): boolean {
  return status === 401 || status === 403 || status === 429 || status >= 500;
}

async function forwardOrSpool(params: {
  config: RelayConfig;
  signal: "logs" | "traces" | "metrics";
  body: Buffer;
  contentType: string;
  poster: HttpPoster;
  counters: ProxyCounters;
}): Promise<void> {
  const upstreamBase = params.config.otlpProxy.upstream
    .replace(/\/v1\/(?:logs|traces|metrics|events)$/, "")
    .replace(/\/+$/, "");
  const url = `${upstreamBase}/v1/${params.signal}`;
  const token = resolveAuthToken(params.config);
  const headers: Record<string, string> = {
    "X-Introspection-Host": params.config.hostId,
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
      const ct = String(resp.headers["content-type"] ?? "");
      if (hasPartialSuccessRejections(resp.body, ct) === "none") {
        params.counters.forwarded += 1;
        return;
      }
      spoolScrubbedOtlp(
        params.config,
        params.signal,
        params.body,
        params.contentType,
      );
      params.counters.spooledOffline += 1;
      return;
    }
    if (shouldRetryStatus(resp.status)) {
      spoolScrubbedOtlp(
        params.config,
        params.signal,
        params.body,
        params.contentType,
      );
      params.counters.spooledOffline += 1;
      return;
    }
    quarantineScrubbedOtlp(
      params.config,
      params.signal,
      params.body,
      params.contentType,
    );
    params.counters.quarantined += 1;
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

function sendOtlpAck(res: http.ServerResponse, isProtobuf: boolean): void {
  if (isProtobuf) {
    res.writeHead(200, {
      "Content-Type": "application/x-protobuf",
      "Content-Length": 0,
    });
    res.end();
    return;
  }
  sendJson(res, 200, { partialSuccess: {} });
}

function startSocketListener(
  config: RelayConfig,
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
  config: RelayConfig;
  poster: HttpPoster;
  counters: ProxyCounters;
}): Promise<void> {
  const { req, res, config, poster, counters } = params;
  const pathname = (req.url ?? "/").split("?")[0] ?? "/";
  if (req.method === "GET" && pathname === "/healthz") {
    sendJson(res, 200, {
      status: "ok",
      version: TELEMETRY_VERSION,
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
  config: RelayConfig;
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
  } catch (err) {
    if (err instanceof Error && err.message === "request body too large") {
      sendJson(res, 413, { error: "payload_too_large" });
      return;
    }
    counters.droppedParseErrors += 1;
    sendOtlpAck(res, isProtobuf);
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
    sendOtlpAck(res, isProtobuf);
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
  sendOtlpAck(res, isProtobuf);
}

function scrubOrDrop(
  signal: "logs" | "traces" | "metrics",
  decoded: Buffer,
  isProtobuf: boolean,
  config: RelayConfig,
  counters: ProxyCounters,
): Buffer | null {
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

function buildProxyReplayConfig(config: RelayConfig): RelayConfig {
  const upstream = config.otlpProxy.upstream.trim();
  if (config.endpoint.trim() || !upstream) return config;
  return { ...config, endpoint: upstream };
}

function createReplayController(
  replayConfig: RelayConfig,
  poster: HttpPoster,
  counters: ProxyCounters,
  replayMs: number,
): { trigger(): void; stop(): void } {
  let inFlight = false;
  let stopped = false;
  const trigger = (): void => {
    if (stopped || inFlight) return;
    inFlight = true;
    flushSpool(replayConfig, { poster })
      .then((outcome) => {
        counters.replayedFromSpool += outcome.sent;
      })
      .catch(() => {
        // next interval will retry
      })
      .finally(() => {
        inFlight = false;
      });
  };
  const timer = replayMs > 0 ? setInterval(trigger, replayMs) : null;
  timer?.unref();
  if (replayMs > 0) trigger();
  return {
    trigger,
    stop(): void {
      stopped = true;
      if (timer) clearInterval(timer);
    },
  };
}

async function closeServerCleanly(server: net.Server): Promise<void> {
  await new Promise<void>((resolve) => {
    server.close(() => resolve());
    if (server instanceof http.Server) server.closeIdleConnections?.();
  });
}

async function closeSocketServer(
  socketServer: net.Server | null,
  socketPath: string,
): Promise<void> {
  if (!socketServer) return;
  await closeServerCleanly(socketServer);
  try {
    if (existsSync(socketPath)) unlinkSync(socketPath);
  } catch {
    // ignore unlink race
  }
}

export async function startRelayProxy(
  config: RelayConfig,
  options: {
    poster?: HttpPoster;
    enableSocket?: boolean;
    replayIntervalMs?: number;
  } = {},
): Promise<RunningRelayProxy> {
  const { host, port } = assertLoopbackListen(config.otlpProxy.listen);
  const poster = options.poster ?? httpPost;
  const counters: ProxyCounters = {
    requestsTotal: 0,
    forwarded: 0,
    spooledOffline: 0,
    replayedFromSpool: 0,
    quarantined: 0,
    droppedParseErrors: 0,
    recordsScrubbed: 0,
    fieldsStripped: 0,
    exposuresTagged: 0,
    socketEvents: 0,
  };
  const replay = createReplayController(
    buildProxyReplayConfig(config),
    poster,
    counters,
    options.replayIntervalMs ?? 10_000,
  );

  const server = http.createServer((req, res) => {
    const prevForwarded = counters.forwarded;
    handleProxyRequest({ req, res, config, poster, counters })
      .then(() => {
        if (counters.forwarded > prevForwarded) replay.trigger();
      })
      .catch(() => {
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
      replay.stop();
      await closeSocketServer(socketServer, config.otlpProxy.socketPath);
      await closeServerCleanly(server);
    },
  };
}
