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

import * as http from "node:http";
import type * as net from "node:net";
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
  decodeGzipBody,
  firstHeaderValue,
  isAllowedOtlpContentType,
  isProtobufContentType,
  MAX_REQUEST_BYTES,
  readBoundedBody,
  sendJson,
  sendOtlpAck,
  validateProxyTrust,
} from "./proxy-http";
import { closeSocketServer, startSocketListener } from "./proxy-socket";
import {
  enforceRingBuffer,
  flushSpool,
  hasPartialSuccessRejections,
  quarantineSpoolItem,
  writeSpoolItem,
  type FlushOutcome,
  type HttpPoster,
} from "./spool";

export type ReplayIntervalScheduler = (
  tick: () => void,
  intervalMs: number,
) => () => void;

export interface StartRelayProxyOptions {
  poster?: HttpPoster;
  enableSocket?: boolean;
  replayIntervalMs?: number;
  onReplay?: (outcome: FlushOutcome) => void;
  scheduleInterval?: ReplayIntervalScheduler;
}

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

async function handleProxyRequest(params: {
  req: http.IncomingMessage;
  res: http.ServerResponse;
  config: RelayConfig;
  poster: HttpPoster;
  counters: ProxyCounters;
}): Promise<void> {
  const { req, res, config, poster, counters } = params;
  const untrusted = validateProxyTrust(req);
  if (untrusted) {
    sendJson(res, untrusted.status, { error: untrusted.error });
    return;
  }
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

  if (
    !isAllowedOtlpContentType(firstHeaderValue(req.headers["content-type"]))
  ) {
    sendJson(res, 415, { error: "unsupported_media_type" });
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
    const enc = String(req.headers["content-encoding"] ?? "");
    decoded = await decodeGzipBody(rawBody, enc, MAX_REQUEST_BYTES);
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

function defaultReplayScheduler(
  tick: () => void,
  intervalMs: number,
): () => void {
  const timer = setInterval(tick, intervalMs);
  timer.unref();
  return () => clearInterval(timer);
}

interface ReplayControllerParams {
  replayConfig: RelayConfig;
  poster: HttpPoster;
  counters: ProxyCounters;
  replayMs: number;
  onReplay?: (outcome: FlushOutcome) => void;
  scheduleInterval?: ReplayIntervalScheduler;
}

function createReplayController(params: ReplayControllerParams): {
  trigger(): void;
  stop(): void;
} {
  const { replayConfig, poster, counters, replayMs, onReplay } = params;
  const schedule = params.scheduleInterval ?? defaultReplayScheduler;
  let inFlight = false;
  let stopped = false;
  const trigger = (): void => {
    if (stopped || inFlight) return;
    inFlight = true;
    flushSpool(replayConfig, { poster })
      .then((outcome) => {
        counters.replayedFromSpool += outcome.sent;
        onReplay?.(outcome);
      })
      .catch(() => {
        // next interval will retry
      })
      .finally(() => {
        inFlight = false;
      });
  };
  const cancelTimer = replayMs > 0 ? schedule(trigger, replayMs) : null;
  if (replayMs > 0) trigger();
  return {
    trigger,
    stop(): void {
      stopped = true;
      cancelTimer?.();
    },
  };
}

async function closeServerCleanly(server: http.Server): Promise<void> {
  await new Promise<void>((resolve) => {
    server.close(() => resolve());
    server.closeIdleConnections?.();
  });
}

export async function startRelayProxy(
  config: RelayConfig,
  options: StartRelayProxyOptions = {},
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
  const replay = createReplayController({
    replayConfig: buildProxyReplayConfig(config),
    poster,
    counters,
    replayMs: options.replayIntervalMs ?? 10_000,
    ...(options.onReplay ? { onReplay: options.onReplay } : {}),
    ...(options.scheduleInterval
      ? { scheduleInterval: options.scheduleInterval }
      : {}),
  });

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
      ? await startSocketListener(config, () => {
          counters.socketEvents += 1;
        })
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
