/**
 * Lock-free atomic disk spool, bounded ring buffer, and single-flight
 * detached background flusher for `relay.mjs`.
 */

import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import {
  closeSync,
  constants,
  existsSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  renameSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import {
  classifyExposureTier,
  commandShape,
  detectGateBypass,
} from "../protocol/command-shape";
import {
  RELAY_BATCH_SCHEMA,
  HOOK_EVENT_SCHEMA,
  SPOOL_STATUS_SCHEMA,
  type RelaySpoolItem,
  type RelaySpoolItemKind,
} from "../protocol/canonical";
import {
  TELEMETRY_VERSION,
  resolveAuthToken,
  type RelayConfig,
} from "../protocol/config";
import {
  httpPost,
  HttpTransportError,
  type HttpPostOptions,
  type HttpPoster,
  type HttpResponse,
} from "../protocol/http-client";

export type { HttpPoster };
import {
  hasProtobufPartialRejections,
  scrubOtlpLogsJson,
  scrubOtlpLogsProtobuf,
  scrubOtlpTracesJson,
  scrubOtlpTracesProtobuf,
} from "../protocol/otlp-scrub";
import { sha256Hex } from "../protocol/metadata";

export const MAX_BATCH_FILES = 50;
export const MAX_GATEWAY_BATCH_BYTES = 12 * 1024 * 1024;
export const MAX_SINGLE_ITEM_BYTES = 20 * 1024 * 1024;
export const DRAIN_BUDGET_MS = 15_000;
const STALE_LOCK_MS = 60_000;

export interface SpoolState {
  sent_total: Record<string, number>;
  last_error_class: string;
  last_flush_ts: string;
}

export interface SpoolSummary {
  pending: number;
  rejected: number;
  pendingBytes: number;
  oldestPendingSeconds: number | null;
  sentTotal: Record<string, number>;
  lastErrorClass: string;
  lastFlushTs: string;
}

export interface FlushOutcome {
  sent: number;
  rejected: number;
  batches: number;
  busy: boolean;
  errorClass: string;
}

export function spoolDir(stateDir: string): string {
  return join(stateDir, "spool");
}

export function rejectedDir(stateDir: string): string {
  return join(stateDir, "spool", "rejected");
}

function lockFilePath(stateDir: string): string {
  return join(stateDir, "flush.lock");
}

function stateFilePath(stateDir: string): string {
  return join(stateDir, "spool-state.json");
}

export function atomicWriteFile(
  destination: string,
  content: string,
  mode = 0o600,
): void {
  const dir = join(destination, "..");
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const tmp = `${destination}.${process.pid}.${randomBytes(4).toString("hex")}.tmp`;
  try {
    writeFileSync(tmp, content, { encoding: "utf8", mode });
    renameSync(tmp, destination);
  } catch (err) {
    try {
      unlinkSync(tmp);
    } catch {
      // ignore cleanup failure
    }
    throw err;
  }
}

export function writeSpoolItem(
  config: RelayConfig,
  kind: RelaySpoolItemKind,
  payload: Record<string, unknown>,
  nowMs = Date.now(),
): string {
  const dir = spoolDir(config.stateDir);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const item: RelaySpoolItem = {
    schema: RELAY_BATCH_SCHEMA,
    kind,
    created_at: new Date(nowMs).toISOString(),
    host_id: config.hostId,
    relay_version: TELEMETRY_VERSION,
    payload,
  };
  const rand = randomBytes(6).toString("hex");
  const filename = `${String(nowMs).padStart(14, "0")}-${process.pid}-${rand}.json`;
  const finalPath = join(dir, filename);
  const tmpPath = join(dir, `.${filename}.tmp`);
  const serialized = `${JSON.stringify(item)}\n`;
  try {
    writeFileSync(tmpPath, serialized, { encoding: "utf8", mode: 0o600 });
    renameSync(tmpPath, finalPath);
  } catch (err) {
    try {
      unlinkSync(tmpPath);
    } catch {
      // ignore cleanup failure
    }
    throw err;
  }
  return finalPath;
}

export function quarantineSpoolItem(
  config: RelayConfig,
  kind: RelaySpoolItemKind,
  payload: Record<string, unknown>,
  nowMs = Date.now(),
): string {
  const dir = rejectedDir(config.stateDir);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const item: RelaySpoolItem = {
    schema: RELAY_BATCH_SCHEMA,
    kind,
    created_at: new Date(nowMs).toISOString(),
    host_id: config.hostId,
    relay_version: TELEMETRY_VERSION,
    payload,
  };
  const rand = randomBytes(6).toString("hex");
  const finalPath = join(
    dir,
    `${String(nowMs).padStart(14, "0")}-${process.pid}-${rand}.json`,
  );
  atomicWriteFile(finalPath, `${JSON.stringify(item)}\n`, 0o600);
  enforceRingBuffer(config, nowMs);
  return finalPath;
}

interface FileMeta {
  path: string;
  size: number;
  mtimeMs: number;
}

function listSpoolFiles(dir: string): FileMeta[] {
  if (!existsSync(dir)) return [];
  let names: string[];
  try {
    names = readdirSync(dir);
  } catch {
    return [];
  }
  const files: FileMeta[] = [];
  for (const name of names) {
    if (!name.endsWith(".json") || name.startsWith(".")) continue;
    const full = join(dir, name);
    try {
      const st = statSync(full);
      if (st.isFile()) {
        files.push({ path: full, size: st.size, mtimeMs: st.mtimeMs });
      }
    } catch {
      // file may have been removed concurrently by flusher
    }
  }
  files.sort((a, b) => a.path.localeCompare(b.path));
  return files;
}

function evictExpiredFiles(
  files: FileMeta[],
  maxAgeMs: number,
  nowMs: number,
): { kept: FileMeta[]; bytes: number; evicted: number } {
  const kept: FileMeta[] = [];
  let bytes = 0;
  let evicted = 0;
  for (const file of files) {
    if (nowMs - file.mtimeMs > maxAgeMs) {
      try {
        unlinkSync(file.path);
        evicted += 1;
      } catch {
        // concurrent delete
      }
      continue;
    }
    bytes += file.size;
    kept.push(file);
  }
  return { kept, bytes, evicted };
}

export function enforceRingBuffer(
  config: RelayConfig,
  nowMs = Date.now(),
): number {
  const maxAgeMs = config.spoolMaxAgeSeconds * 1000;
  const rejected = evictExpiredFiles(
    listSpoolFiles(rejectedDir(config.stateDir)),
    maxAgeMs,
    nowMs,
  );
  const pending = evictExpiredFiles(
    listSpoolFiles(spoolDir(config.stateDir)),
    maxAgeMs,
    nowMs,
  );
  let totalBytes = rejected.bytes + pending.bytes;
  let evicted = rejected.evicted + pending.evicted;
  // Evict oldest quarantined files first so persistent rejections cannot crowd
  // out healthy pending telemetry or escape spoolMaxBytes.
  const evictionOrder = [...rejected.kept, ...pending.kept];
  for (const file of evictionOrder) {
    if (totalBytes <= config.spoolMaxBytes) break;
    try {
      unlinkSync(file.path);
      totalBytes -= file.size;
      evicted += 1;
    } catch {
      // concurrent delete
    }
  }
  return evicted;
}

function isProcessAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === "EPERM";
  }
}

function isLockStale(lockPath: string, nowMs: number): boolean {
  try {
    const st = statSync(lockPath);
    if (nowMs - st.mtimeMs > STALE_LOCK_MS) return true;
    const raw = readFileSync(lockPath, "utf8");
    const parsed = JSON.parse(raw) as { pid?: unknown };
    if (typeof parsed.pid === "number" && !isProcessAlive(parsed.pid)) {
      return true;
    }
    return false;
  } catch {
    return true;
  }
}

export function acquireFlushLock(
  stateDir: string,
  nowMs = Date.now(),
): (() => void) | null {
  mkdirSync(stateDir, { recursive: true, mode: 0o700 });
  const lockPath = lockFilePath(stateDir);
  const body = `${JSON.stringify({ pid: process.pid, ts: nowMs })}\n`;

  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      const fd = openSync(
        lockPath,
        constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY,
        0o600,
      );
      try {
        writeFileSync(fd, body, "utf8");
      } finally {
        closeSync(fd);
      }
      return () => {
        try {
          unlinkSync(lockPath);
        } catch {
          // ignore unlock race
        }
      };
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "EEXIST") return null;
      if (attempt === 0 && isLockStale(lockPath, nowMs)) {
        try {
          unlinkSync(lockPath);
        } catch {
          return null;
        }
        continue;
      }
      return null;
    }
  }
  return null;
}

function parseSentTotals(rawSent: unknown): Record<string, number> {
  const sent: Record<string, number> = {};
  if (!rawSent || typeof rawSent !== "object" || Array.isArray(rawSent)) {
    return sent;
  }
  for (const [k, v] of Object.entries(rawSent)) {
    if (typeof v === "number" && Number.isFinite(v)) sent[k] = v;
  }
  return sent;
}

export function readSpoolState(stateDir: string): SpoolState {
  const empty: SpoolState = {
    sent_total: {},
    last_error_class: "",
    last_flush_ts: "",
  };
  const path = stateFilePath(stateDir);
  if (!existsSync(path)) return empty;
  try {
    const doc = JSON.parse(readFileSync(path, "utf8")) as Record<
      string,
      unknown
    >;
    return {
      sent_total: parseSentTotals(doc["sent_total"]),
      last_error_class:
        typeof doc["last_error_class"] === "string"
          ? doc["last_error_class"]
          : "",
      last_flush_ts:
        typeof doc["last_flush_ts"] === "string" ? doc["last_flush_ts"] : "",
    };
  } catch {
    return empty;
  }
}

function saveSpoolState(stateDir: string, state: SpoolState): void {
  try {
    atomicWriteFile(stateFilePath(stateDir), `${JSON.stringify(state)}\n`);
  } catch {
    // non-fatal metadata write failure
  }
}

export function getSpoolSummary(
  stateDir: string,
  nowMs = Date.now(),
): SpoolSummary {
  const pending = listSpoolFiles(spoolDir(stateDir));
  const rejected = listSpoolFiles(rejectedDir(stateDir));
  let pendingBytes = 0;
  let oldestMs: number | null = null;
  for (const file of pending) {
    pendingBytes += file.size;
    if (oldestMs === null || file.mtimeMs < oldestMs) oldestMs = file.mtimeMs;
  }
  const state = readSpoolState(stateDir);
  return {
    pending: pending.length,
    rejected: rejected.length,
    pendingBytes,
    oldestPendingSeconds:
      oldestMs === null
        ? null
        : Math.max(0, Math.floor((nowMs - oldestMs) / 1000)),
    sentTotal: state.sent_total,
    lastErrorClass: state.last_error_class,
    lastFlushTs: state.last_flush_ts,
  };
}

export function buildSpoolStatusRecord(
  config: RelayConfig,
  nowMs = Date.now(),
): Record<string, unknown> {
  const summary = getSpoolSummary(config.stateDir, nowMs);
  const reportedAt = new Date(nowMs).toISOString();
  const eventId = sha256Hex(
    `${SPOOL_STATUS_SCHEMA}\0${config.hostId}\0${reportedAt}`,
  );
  return {
    schema: SPOOL_STATUS_SCHEMA,
    event_id: eventId,
    reported_at: reportedAt,
    pending: summary.pending,
    rejected: summary.rejected,
    oldest_pending_seconds: summary.oldestPendingSeconds,
    sent_total: { "hook-event": summary.sentTotal["hook_event"] ?? 0 },
    last_error_class: summary.lastErrorClass,
    cli_version: `relay-${TELEMETRY_VERSION}`,
  };
}

type SendDecision = {
  action: "delete" | "reject" | "keep";
  errorClass: string;
};

function hasJsonPartialRejection(doc: Record<string, unknown>): boolean {
  const partial = doc["partialSuccess"];
  if (!partial || typeof partial !== "object" || Array.isArray(partial)) {
    return false;
  }
  const obj = partial as Record<string, unknown>;
  for (const key of [
    "rejectedLogRecords",
    "rejectedSpans",
    "rejectedDataPoints",
  ]) {
    const rej = Number(obj[key] ?? 0);
    if (Number.isFinite(rej) && rej > 0) return true;
  }
  return false;
}

export function hasPartialSuccessRejections(
  body: Buffer,
  contentType: string,
): "none" | "rejected" | "unparseable" {
  if (body.length === 0) return "none";
  if (contentType.toLowerCase().includes("protobuf")) {
    return hasProtobufPartialRejections(body) ? "rejected" : "none";
  }
  const text = body.toString("utf8").trim();
  if (!text) return "none";
  try {
    const doc = JSON.parse(text) as Record<string, unknown>;
    return hasJsonPartialRejection(doc) ? "rejected" : "none";
  } catch {
    return "unparseable";
  }
}

function classifyHttpResponse(resp: HttpResponse): SendDecision {
  if (resp.status >= 200 && resp.status < 300) {
    const ct = String(resp.headers["content-type"] ?? "");
    const status = hasPartialSuccessRejections(resp.body, ct);
    if (status === "rejected") {
      return { action: "reject", errorClass: "partial_success" };
    }
    if (status === "unparseable") {
      return { action: "keep", errorClass: "unparseable_response" };
    }
    return { action: "delete", errorClass: "" };
  }
  if (resp.status === 400) {
    return { action: "reject", errorClass: "rejected_batch" };
  }
  return { action: "keep", errorClass: `http_${resp.status}` };
}

function quarantineFiles(stateDir: string, paths: string[]): void {
  const dest = rejectedDir(stateDir);
  mkdirSync(dest, { recursive: true, mode: 0o700 });
  for (const filePath of paths) {
    const base = filePath.split(/[\\/]/).pop() ?? `${Date.now()}.json`;
    try {
      renameSync(filePath, join(dest, base));
    } catch {
      // ignore race
    }
  }
}

function isoToNano(iso: string): string {
  const ms = Date.parse(iso);
  const safeMs = Number.isFinite(ms) ? ms : Date.now();
  return `${BigInt(Math.trunc(safeMs)) * 1_000_000n}`;
}

function attrStr(key: string, value: string): Record<string, unknown> {
  return { key, value: { stringValue: value } };
}

function applyDirectExposureTier(attrs: Record<string, unknown>): void {
  if (!Array.isArray(attrs["exposure_kinds"]) || attrs["exposure_tier"]) return;
  const targets = Array.isArray(attrs["targets"])
    ? attrs["targets"].filter((t): t is string => typeof t === "string")
    : [];
  const rawSeg = Number(attrs["segments"]);
  attrs["exposure_tier"] = classifyExposureTier({
    targets,
    snippet:
      typeof attrs["exposure_snippet"] === "string"
        ? attrs["exposure_snippet"]
        : "",
    commandHead:
      typeof attrs["command_head"] === "string" ? attrs["command_head"] : "",
    commandSub:
      typeof attrs["command_sub"] === "string" ? attrs["command_sub"] : "",
    ...(Number.isFinite(rawSeg) && rawSeg > 0 ? { segmentCount: rawSeg } : {}),
  });
}

function enrichDirectHookRecord(
  raw: Record<string, unknown>,
): Record<string, unknown> {
  if (raw["schema"] === SPOOL_STATUS_SCHEMA) return raw;
  const rawAttrs = raw["attrs"];
  if (!rawAttrs || typeof rawAttrs !== "object" || Array.isArray(rawAttrs)) {
    return raw;
  }
  const attrs: Record<string, unknown> = {
    ...(rawAttrs as Record<string, unknown>),
  };
  const preview =
    typeof attrs["command_preview"] === "string"
      ? attrs["command_preview"]
      : "";
  if (preview && !attrs["command_head"]) {
    const shape = commandShape(preview);
    attrs["command_head"] = shape.head;
    attrs["command_sub"] = shape.sub;
    attrs["segments"] = shape.segments;
    attrs["verification_kinds"] = shape.verification_kinds;
    attrs["gate_run"] = shape.gate_run;
    attrs["gate_bypass"] = detectGateBypass(preview, shape.head);
  }
  applyDirectExposureTier(attrs);
  delete attrs["command_preview"];
  return { ...raw, attrs };
}

function buildDirectOtlpHookLogs(
  config: RelayConfig,
  items: RelaySpoolItem[],
): Buffer {
  const records = items.map((item) => {
    const rec = enrichDirectHookRecord(item.payload);
    const isStatus = rec["schema"] === SPOOL_STATUS_SCHEMA;
    const eventName = isStatus
      ? "agent_introspection.spool_status"
      : "agent_introspection.hook_event";
    const tsField = isStatus ? "reported_at" : "occurred_at";
    const ts =
      typeof rec[tsField] === "string"
        ? (rec[tsField] as string)
        : item.created_at;
    return {
      timeUnixNano: isoToNano(ts),
      severityText: "INFO",
      body: { stringValue: JSON.stringify(rec) },
      attributes: [
        attrStr("event.name", eventName),
        attrStr(
          "agent_introspection.schema",
          String(rec["schema"] ?? HOOK_EVENT_SCHEMA),
        ),
        attrStr("agent_introspection.event_id", String(rec["event_id"] ?? "")),
      ],
    };
  });
  const doc = {
    resourceLogs: [
      {
        resource: {
          attributes: [
            attrStr("service.name", "agent-introspection"),
            attrStr("host.name", config.hostId),
            attrStr(
              "agent_introspection.cli_version",
              `relay-${TELEMETRY_VERSION}`,
            ),
          ],
        },
        scopeLogs: [
          {
            scope: { name: "agent-introspection.spool" },
            logRecords: records,
          },
        ],
      },
    ],
  };
  return Buffer.from(JSON.stringify(doc), "utf8");
}

function upsertOtlpJsonAttr(
  attrs: Array<Record<string, unknown>>,
  key: string,
  value: Record<string, unknown>,
): void {
  for (const item of attrs) {
    if (item["key"] === key) {
      item["value"] = value;
      return;
    }
  }
  attrs.push({ key, value });
}

function enrichDirectAgySpan(
  span: Record<string, unknown>,
): Record<string, unknown> {
  if (!Array.isArray(span["attributes"])) return span;
  const attrs = (span["attributes"] as Array<Record<string, unknown>>).map(
    (kv) => ({ ...kv }),
  );
  const previewItem = attrs.find((kv) => kv["key"] === "agy.command.preview");
  const previewVal = previewItem?.["value"] as
    | Record<string, unknown>
    | undefined;
  const preview =
    typeof previewVal?.["stringValue"] === "string"
      ? previewVal["stringValue"]
      : "";
  const hasPrecomputed = attrs.some((kv) => kv["key"] === "agy.command.head");
  if (preview && !hasPrecomputed) {
    const shape = commandShape(preview);
    if (shape.head) {
      upsertOtlpJsonAttr(attrs, "agy.command.head", {
        stringValue: shape.head,
      });
    }
    if (shape.sub) {
      upsertOtlpJsonAttr(attrs, "agy.command.sub", { stringValue: shape.sub });
    }
    upsertOtlpJsonAttr(attrs, "agy.command.segments", {
      intValue: String(shape.segments),
    });
    upsertOtlpJsonAttr(attrs, "agy.command.gate_bypass", {
      boolValue: detectGateBypass(preview, shape.head) === 1,
    });
    upsertOtlpJsonAttr(attrs, "agy.command.gate_run", {
      boolValue: shape.gate_run === 1,
    });
    upsertOtlpJsonAttr(attrs, "agy.command.verification_kinds", {
      stringValue: JSON.stringify(shape.verification_kinds),
    });
  }
  return {
    ...span,
    attributes: attrs.filter((kv) => kv["key"] !== "agy.command.preview"),
  };
}

function stripDirectAgyLogPreview(
  lr: Record<string, unknown>,
): Record<string, unknown> {
  if (!Array.isArray(lr["attributes"])) return lr;
  return {
    ...lr,
    attributes: (lr["attributes"] as Array<Record<string, unknown>>).filter(
      (kv) => kv["key"] !== "agy.command.preview",
    ),
  };
}

function buildDirectOtlpAgyPayload(
  kind: "agy_span" | "agy_log",
  items: RelaySpoolItem[],
): Buffer {
  const scope = {
    name: "agent-introspection.relay",
    version: TELEMETRY_VERSION,
  };
  if (kind === "agy_span") {
    const resourceSpans = items.map((item) => {
      const spans = Array.isArray(item.payload["items"])
        ? (item.payload["items"] as Array<Record<string, unknown>>).map(
            enrichDirectAgySpan,
          )
        : [];
      return {
        resource: item.payload["resource"],
        scopeSpans: [{ scope, spans }],
      };
    });
    return Buffer.from(JSON.stringify({ resourceSpans }), "utf8");
  }
  const resourceLogs = items.map((item) => {
    const logRecords = Array.isArray(item.payload["items"])
      ? (item.payload["items"] as Array<Record<string, unknown>>).map(
          stripDirectAgyLogPreview,
        )
      : [];
    return {
      resource: item.payload["resource"],
      scopeLogs: [{ scope, logRecords }],
    };
  });
  return Buffer.from(JSON.stringify({ resourceLogs }), "utf8");
}

function authHeaders(
  config: RelayConfig,
  token: string,
): Record<string, string> {
  const headers: Record<string, string> = {
    "X-Introspection-Host": config.hostId,
    "X-Introspection-Relay-Version": TELEMETRY_VERSION,
  };
  if (token) headers["Authorization"] = `Bearer ${token}`;
  return headers;
}

interface ParsedBatchItem {
  path: string;
  item: RelaySpoolItem;
}

function loadBatch(
  stateDir: string,
  files: FileMeta[],
): { valid: ParsedBatchItem[]; invalidCount: number } {
  const valid: ParsedBatchItem[] = [];
  const invalidPaths: string[] = [];
  for (const file of files) {
    try {
      const parsed = JSON.parse(
        readFileSync(file.path, "utf8"),
      ) as RelaySpoolItem;
      if (
        parsed &&
        typeof parsed === "object" &&
        parsed.schema === RELAY_BATCH_SCHEMA &&
        typeof parsed.kind === "string" &&
        parsed.payload &&
        typeof parsed.payload === "object"
      ) {
        valid.push({ path: file.path, item: parsed });
      } else {
        invalidPaths.push(file.path);
      }
    } catch {
      invalidPaths.push(file.path);
    }
  }
  if (invalidPaths.length > 0) {
    quarantineFiles(stateDir, invalidPaths);
  }
  return { valid, invalidCount: invalidPaths.length };
}

async function postOne(
  poster: HttpPoster,
  options: HttpPostOptions,
): Promise<SendDecision> {
  try {
    const resp = await poster(options);
    return classifyHttpResponse(resp);
  } catch (err) {
    const code =
      err instanceof HttpTransportError
        ? err.code
        : err instanceof Error
          ? err.name
          : "NetworkError";
    return { action: "keep", errorClass: code };
  }
}

async function shipGatewayBatch(
  config: RelayConfig,
  batch: ParsedBatchItem[],
  token: string,
  poster: HttpPoster,
): Promise<SendDecision> {
  const url = config.endpoint.endsWith("/v1/events")
    ? config.endpoint
    : `${config.endpoint}/v1/events`;
  const envelope = {
    schema: RELAY_BATCH_SCHEMA,
    host_id: config.hostId,
    relay_version: TELEMETRY_VERSION,
    items: batch.map((entry) => entry.item),
  };
  return postOne(poster, {
    url,
    body: Buffer.from(JSON.stringify(envelope), "utf8"),
    contentType: "application/json",
    headers: authHeaders(config, token),
    gzip: true,
    timeoutMs: config.httpTimeoutMs,
    tls: config.tls,
  });
}

function rawOtlpPayloadSpec(
  config: RelayConfig,
  kind: RelaySpoolItemKind,
  first: Record<string, unknown>,
): { suffix: string; body: Buffer; contentType: string } {
  const signal =
    kind === "otlp_traces"
      ? "traces"
      : kind === "otlp_metrics"
        ? "metrics"
        : "logs";
  const contentType = String(first["content_type"] ?? "application/json");
  let body: Buffer = Buffer.from(String(first["body_base64"] ?? ""), "base64");
  const isProto = contentType.toLowerCase().includes("protobuf");
  const scrubOpts = {
    hostId: config.hostId,
    promptExport: config.otlpProxy.promptExport,
    directEnrich: true,
  };
  if (kind === "otlp_logs") {
    body = isProto
      ? scrubOtlpLogsProtobuf(body, scrubOpts).body
      : scrubOtlpLogsJson(body, scrubOpts).body;
  } else if (kind === "otlp_traces") {
    body = isProto
      ? scrubOtlpTracesProtobuf(body, scrubOpts).body
      : scrubOtlpTracesJson(body, scrubOpts).body;
  }
  return {
    suffix: `/v1/${signal}`,
    body,
    contentType,
  };
}

function directPayloadSpec(
  config: RelayConfig,
  kind: RelaySpoolItemKind,
  group: ParsedBatchItem[],
): { suffix: string; body: Buffer; contentType: string } {
  const items = group.map((g) => g.item);
  if (kind === "hook_event" || kind === "spool_status") {
    return {
      suffix: "/v1/logs",
      body: buildDirectOtlpHookLogs(config, items),
      contentType: "application/json",
    };
  }
  if (kind === "agy_span" || kind === "agy_log") {
    return {
      suffix: kind === "agy_span" ? "/v1/traces" : "/v1/logs",
      body: buildDirectOtlpAgyPayload(kind, items),
      contentType: "application/json",
    };
  }
  if (kind === "omp_prompt") {
    return {
      suffix: "/v1/logs",
      body: Buffer.from(
        JSON.stringify(items[0]?.payload["otlpBody"] ?? {}),
        "utf8",
      ),
      contentType: "application/json",
    };
  }
  return rawOtlpPayloadSpec(config, kind, items[0]!.payload);
}

async function shipDirectGroup(
  config: RelayConfig,
  kind: RelaySpoolItemKind,
  group: ParsedBatchItem[],
  token: string,
  poster: HttpPoster,
): Promise<SendDecision> {
  const isRawOtlp =
    kind === "otlp_logs" || kind === "otlp_traces" || kind === "otlp_metrics";
  const itemTarget = isRawOtlp
    ? String(group[0]?.item.payload["target_endpoint"] ?? "").trim()
    : "";
  const chosen =
    itemTarget ||
    (isRawOtlp ? config.otlpProxy.upstream.trim() : "") ||
    config.endpoint;
  const base = chosen.replace(/\/v1\/(?:logs|traces|metrics|events)$/, "");
  const spec = directPayloadSpec(config, kind, group);
  return postOne(poster, {
    url: `${base}${spec.suffix}`,
    body: spec.body,
    contentType: spec.contentType,
    headers: authHeaders(config, token),
    gzip: true,
    timeoutMs: config.httpTimeoutMs,
    tls: config.tls,
  });
}

function applyDecision(
  config: RelayConfig,
  entries: ParsedBatchItem[],
  decision: SendDecision,
  state: SpoolState,
  outcome: FlushOutcome,
): boolean {
  outcome.batches += 1;
  const paths = entries.map((e) => e.path);
  if (decision.action === "delete") {
    for (const entry of entries) {
      try {
        unlinkSync(entry.path);
      } catch {
        // already deleted
      }
      state.sent_total[entry.item.kind] =
        (state.sent_total[entry.item.kind] ?? 0) + 1;
    }
    outcome.sent += entries.length;
    state.last_error_class = "";
    state.last_flush_ts = new Date().toISOString();
    return true;
  }
  state.last_error_class = decision.errorClass;
  if (decision.action === "reject") {
    quarantineFiles(config.stateDir, paths);
    enforceRingBuffer(config);
    outcome.rejected += entries.length;
    return true;
  }
  outcome.errorClass = decision.errorClass;
  return false;
}

function splitDirectBatches(
  batch: ParsedBatchItem[],
): Array<{ kind: RelaySpoolItemKind; items: ParsedBatchItem[] }> {
  const grouped = new Map<RelaySpoolItemKind, ParsedBatchItem[]>();
  const singles: Array<{ kind: RelaySpoolItemKind; items: ParsedBatchItem[] }> =
    [];
  for (const entry of batch) {
    const k = entry.item.kind;
    if (
      k === "otlp_logs" ||
      k === "otlp_traces" ||
      k === "otlp_metrics" ||
      k === "omp_prompt"
    ) {
      singles.push({ kind: k, items: [entry] });
      continue;
    }
    const list = grouped.get(k) ?? [];
    list.push(entry);
    grouped.set(k, list);
  }
  const out: Array<{ kind: RelaySpoolItemKind; items: ParsedBatchItem[] }> = [];
  for (const [kind, items] of grouped.entries()) {
    out.push({ kind, items });
  }
  return [...out, ...singles];
}

async function flushDirectBatch(params: {
  config: RelayConfig;
  valid: ParsedBatchItem[];
  token: string;
  poster: HttpPoster;
  state: SpoolState;
  outcome: FlushOutcome;
}): Promise<boolean> {
  for (const group of splitDirectBatches(params.valid)) {
    const decision = await shipDirectGroup(
      params.config,
      group.kind,
      group.items,
      params.token,
      params.poster,
    );
    const keepGoing = applyDecision(
      params.config,
      group.items,
      decision,
      params.state,
      params.outcome,
    );
    saveSpoolState(params.config.stateDir, params.state);
    if (!keepGoing) return false;
  }
  return true;
}

function partitionGatewayBatches(
  entries: ParsedBatchItem[],
  maxBatchBytes: number,
  maxSingleItemBytes: number,
): { batches: ParsedBatchItem[][]; oversized: ParsedBatchItem[] } {
  const batches: ParsedBatchItem[][] = [];
  const oversized: ParsedBatchItem[] = [];
  let current: ParsedBatchItem[] = [];
  let currentBytes = 256;
  for (const entry of entries) {
    const itemBytes = Buffer.byteLength(JSON.stringify(entry.item), "utf8") + 2;
    if (itemBytes > maxSingleItemBytes) {
      oversized.push(entry);
      continue;
    }
    if (current.length > 0 && currentBytes + itemBytes > maxBatchBytes) {
      batches.push(current);
      current = [];
      currentBytes = 256;
    }
    current.push(entry);
    currentBytes += itemBytes;
  }
  if (current.length > 0) batches.push(current);
  return { batches, oversized };
}

async function flushGatewaySubBatch(params: {
  config: RelayConfig;
  batch: ParsedBatchItem[];
  token: string;
  poster: HttpPoster;
  state: SpoolState;
  outcome: FlushOutcome;
}): Promise<boolean> {
  const decision = await shipGatewayBatch(
    params.config,
    params.batch,
    params.token,
    params.poster,
  );
  if (decision.errorClass === "http_413") {
    if (params.batch.length > 1) {
      const mid = Math.ceil(params.batch.length / 2);
      const firstOk = await flushGatewaySubBatch({
        ...params,
        batch: params.batch.slice(0, mid),
      });
      if (!firstOk) return false;
      return flushGatewaySubBatch({
        ...params,
        batch: params.batch.slice(mid),
      });
    }
    const singleDecision: SendDecision = {
      action: "reject",
      errorClass: "payload_too_large",
    };
    const ok = applyDecision(
      params.config,
      params.batch,
      singleDecision,
      params.state,
      params.outcome,
    );
    saveSpoolState(params.config.stateDir, params.state);
    return ok;
  }
  const keepGoing = applyDecision(
    params.config,
    params.batch,
    decision,
    params.state,
    params.outcome,
  );
  saveSpoolState(params.config.stateDir, params.state);
  return keepGoing;
}

function normalizeEndpointBase(url: string): string {
  return url
    .trim()
    .replace(/\/v1\/(?:logs|traces|metrics|events)$/, "")
    .replace(/\/+$/, "");
}

function isRawOtlpKind(kind: RelaySpoolItemKind): boolean {
  return (
    kind === "otlp_logs" || kind === "otlp_traces" || kind === "otlp_metrics"
  );
}

function splitGatewayByDestination(
  config: RelayConfig,
  valid: ParsedBatchItem[],
): {
  gatewayItems: ParsedBatchItem[];
  distinctProxyItems: ParsedBatchItem[];
} {
  const defaultBase = normalizeEndpointBase(config.endpoint);
  const gatewayItems: ParsedBatchItem[] = [];
  const distinctProxyItems: ParsedBatchItem[] = [];
  for (const entry of valid) {
    if (!isRawOtlpKind(entry.item.kind)) {
      gatewayItems.push(entry);
      continue;
    }
    const savedTarget =
      typeof entry.item.payload["target_endpoint"] === "string"
        ? entry.item.payload["target_endpoint"]
        : "";
    const targetBase = normalizeEndpointBase(
      savedTarget || config.otlpProxy.upstream || config.endpoint,
    );
    if (targetBase && targetBase !== defaultBase) {
      distinctProxyItems.push(entry);
    } else {
      gatewayItems.push(entry);
    }
  }
  return { gatewayItems, distinctProxyItems };
}

async function flushOneBatch(params: {
  config: RelayConfig;
  valid: ParsedBatchItem[];
  token: string;
  poster: HttpPoster;
  state: SpoolState;
  outcome: FlushOutcome;
  maxBatchBytes: number | undefined;
  maxSingleItemBytes: number | undefined;
}): Promise<boolean> {
  if (params.config.mode !== "gateway") {
    return flushDirectBatch(params);
  }
  const { gatewayItems, distinctProxyItems } = splitGatewayByDestination(
    params.config,
    params.valid,
  );
  const { batches, oversized } = partitionGatewayBatches(
    gatewayItems,
    params.maxBatchBytes ?? MAX_GATEWAY_BATCH_BYTES,
    params.maxSingleItemBytes ?? MAX_SINGLE_ITEM_BYTES,
  );
  if (oversized.length > 0) {
    quarantineFiles(
      params.config.stateDir,
      oversized.map((e) => e.path),
    );
    enforceRingBuffer(params.config);
    params.outcome.rejected += oversized.length;
    params.state.last_error_class = "payload_too_large";
    saveSpoolState(params.config.stateDir, params.state);
  }
  let gatewayOk = true;
  for (const batch of batches) {
    const keepGoing = await flushGatewaySubBatch({
      config: params.config,
      batch,
      token: params.token,
      poster: params.poster,
      state: params.state,
      outcome: params.outcome,
    });
    if (!keepGoing) {
      gatewayOk = false;
      break;
    }
  }
  let proxyOk = true;
  if (distinctProxyItems.length > 0) {
    proxyOk = await flushDirectBatch({
      config: params.config,
      valid: distinctProxyItems,
      token: params.token,
      poster: params.poster,
      state: params.state,
      outcome: params.outcome,
    });
  }
  return gatewayOk && proxyOk;
}

function withinDrainBudget(
  deadline: number,
  batches: number,
  maxBatches?: number,
): boolean {
  return (
    Date.now() < deadline && (maxBatches === undefined || batches < maxBatches)
  );
}

export async function flushSpool(
  config: RelayConfig,
  options: {
    poster?: HttpPoster;
    budgetMs?: number;
    maxBatches?: number;
    maxBatchBytes?: number;
    maxSingleItemBytes?: number;
  } = {},
): Promise<FlushOutcome> {
  const outcome: FlushOutcome = {
    sent: 0,
    rejected: 0,
    batches: 0,
    busy: false,
    errorClass: "",
  };
  const release = acquireFlushLock(config.stateDir);
  if (!release) {
    outcome.busy = true;
    return outcome;
  }
  const poster = options.poster ?? httpPost;
  const deadline = Date.now() + (options.budgetMs ?? DRAIN_BUDGET_MS);
  const token = resolveAuthToken(config);
  const state = readSpoolState(config.stateDir);

  try {
    enforceRingBuffer(config);
    while (withinDrainBudget(deadline, outcome.batches, options.maxBatches)) {
      const files = listSpoolFiles(spoolDir(config.stateDir)).slice(
        0,
        MAX_BATCH_FILES,
      );
      if (files.length === 0) break;
      const { valid, invalidCount } = loadBatch(config.stateDir, files);
      outcome.rejected += invalidCount;
      if (valid.length === 0) continue;
      const keepGoing = await flushOneBatch({
        config,
        valid,
        token,
        poster,
        state,
        outcome,
        maxBatchBytes: options.maxBatchBytes,
        maxSingleItemBytes: options.maxSingleItemBytes,
      });
      if (!keepGoing) break;
    }
  } finally {
    release();
  }
  return outcome;
}

export function spawnBackgroundFlush(
  relayScriptPath: string,
  configPath?: string,
): void {
  if (!relayScriptPath) return;
  const args = [relayScriptPath, "flush"];
  if (configPath) args.push("--config", configPath);
  try {
    const child = spawn(process.execPath, args, {
      detached: true,
      stdio: "ignore",
    });
    child.unref();
  } catch {
    // fail-open: spooled events remain safely on disk for the next flush
  }
}
