/**
 * Deterministic IDs and ClickHouse row builders for local trace import.
 *
 * Parity port of `src/agent_introspection/facts/trace_import_rows.py`.
 */

import { MIN_EPOCH_NS, formatTsNs, formatTsUs } from "./trace-import-rows-time";
import {
  HOOK_FORBIDDEN_KEYS,
  LOG_FORBIDDEN_KEYS,
  SIGNATURE_CHARS,
  SPAN_FORBIDDEN_KEYS,
  sanitizeAttrMap,
  sanitizeText,
  sha256Hex,
} from "./trace-import-sanitize";

export {
  HARNESS_ALIASES,
  MAX_STEP_DURATION_NS,
  MIN_EPOCH_NS,
  NS_PER_SEC,
  SUPPORTED_HARNESSES,
  asRecord,
  clampStepDurationNs,
  defaultHostName,
  fileStem,
  forEachJsonlRecord,
  formatTsNs,
  formatTsUs,
  nonNegFloat,
  normalizeEffort,
  normalizeHarnessName,
  parseTimestampNs,
  safeSourceLabel,
  shortToken,
  strOrEmpty,
  tsInWindow,
  type ParseOptions,
  type SupportedHarness,
} from "./trace-import-rows-time";

const UNLIMITED_X_TARGETS: ReadonlySet<string> = new Set(["x.targets"]);
const UNLIMITED_TARGETS: ReadonlySet<string> = new Set(["targets"]);

export interface SpanSpec {
  readonly harness: string;
  readonly tsNs: bigint;
  readonly traceId: string;
  readonly spanId: string;
  readonly parentSpanId: string;
  readonly name: string;
  readonly durationNs: bigint;
  readonly hasError?: boolean | undefined;
  readonly statusCode?: string | undefined;
  readonly statusMessage?: string | undefined;
  readonly attrsString?: Readonly<Record<string, string>> | undefined;
  readonly attrsNumber?: Readonly<Record<string, number>> | undefined;
  readonly attrsBool?: Readonly<Record<string, boolean>> | undefined;
}

export interface LogSpec {
  readonly harness: string;
  readonly tsNs: bigint;
  readonly logId: string;
  readonly traceId: string;
  readonly spanId: string;
  readonly eventName: string;
  readonly severity?: string | undefined;
  readonly attrsString?: Readonly<Record<string, string>> | undefined;
  readonly attrsNumber?: Readonly<Record<string, number>> | undefined;
  readonly attrsBool?: Readonly<Record<string, boolean>> | undefined;
}

export interface HookSpec {
  readonly producer: string;
  readonly sessionId: string;
  readonly eventType: string;
  readonly occurredAtNs: bigint;
  readonly eventKey: string;
  readonly host: string;
  readonly attrsString?: Readonly<Record<string, string>> | undefined;
  readonly attrsNumber?: Readonly<Record<string, number>> | undefined;
}

export interface SpanRow {
  readonly harness: string;
  readonly ts: string;
  readonly trace_id: string;
  readonly span_id: string;
  readonly parent_span_id: string;
  readonly name: string;
  readonly duration_ns: number;
  readonly has_error: boolean;
  readonly status_code: string;
  readonly status_message: string;
  readonly attrs_string: Record<string, string>;
  readonly attrs_number: Record<string, number>;
  readonly attrs_bool: Record<string, boolean>;
}

export interface LogRow {
  readonly harness: string;
  readonly ts: string;
  readonly log_id: string;
  readonly trace_id: string;
  readonly span_id: string;
  readonly event_name: string;
  readonly severity: string;
  readonly attrs_string: Record<string, string>;
  readonly attrs_number: Record<string, number>;
  readonly attrs_bool: Record<string, boolean>;
}

export interface HookRow {
  readonly event_id: string;
  readonly producer: string;
  readonly session_id: string;
  readonly event_type: string;
  readonly occurred_at: string;
  readonly attrs_string: Record<string, string>;
  readonly attrs_number: Record<string, number>;
  readonly host: string;
}

export interface ParsedSession {
  readonly harness_group: string;
  harness: string;
  session_id: string;
  readonly source_file: string;
  min_ts_ns: bigint | null;
  max_ts_ns: bigint | null;
  turns: number;
  model_calls: number;
  tool_calls: number;
  malformed_lines: number;
  readonly spans: SpanRow[];
  readonly logs: LogRow[];
  readonly hook_events: HookRow[];
}

export function createParsedSession(
  harnessGroup: string,
  harness: string,
  sessionId: string,
  sourceFile: string,
): ParsedSession {
  return {
    harness_group: harnessGroup,
    harness,
    session_id: sessionId,
    source_file: sourceFile,
    min_ts_ns: null,
    max_ts_ns: null,
    turns: 0,
    model_calls: 0,
    tool_calls: 0,
    malformed_lines: 0,
    spans: [],
    logs: [],
    hook_events: [],
  };
}

export function noteSessionTs(session: ParsedSession, tsNs: bigint): void {
  if (tsNs < MIN_EPOCH_NS) return;
  if (session.min_ts_ns === null || tsNs < session.min_ts_ns) {
    session.min_ts_ns = tsNs;
  }
  if (session.max_ts_ns === null || tsNs > session.max_ts_ns) {
    session.max_ts_ns = tsNs;
  }
}

export function makeTraceId(
  harness: string,
  sessionId: string,
  key: string,
): string {
  return sha256Hex(
    `trace-import:trace\0${harness}\0${sessionId}\0${key}`,
  ).slice(0, 32);
}

export function makeSpanId(
  harness: string,
  sessionId: string,
  key: string,
): string {
  return sha256Hex(`trace-import:span\0${harness}\0${sessionId}\0${key}`).slice(
    0,
    16,
  );
}

export function makeLogId(
  harness: string,
  sessionId: string,
  key: string,
): string {
  return sha256Hex(`trace-import:log\0${harness}\0${sessionId}\0${key}`).slice(
    0,
    32,
  );
}

export function makeHookEventId(
  producer: string,
  sessionId: string,
  eventType: string,
  key: string,
): string {
  return sha256Hex(
    `trace-import:hook\0${producer}\0${sessionId}\0${eventType}\0${key}`,
  );
}

function cleanNumbers(
  raw: Readonly<Record<string, number>> | undefined,
): Record<string, number> {
  const out: Record<string, number> = {};
  if (raw === undefined) return out;
  for (const [key, value] of Object.entries(raw)) {
    if (typeof value === "number" && Number.isFinite(value)) {
      out[key] = value;
    }
  }
  return out;
}

function cleanBools(
  raw: Readonly<Record<string, boolean>> | undefined,
): Record<string, boolean> {
  const out: Record<string, boolean> = {};
  if (raw === undefined) return out;
  for (const [key, value] of Object.entries(raw)) {
    out[key] = Boolean(value);
  }
  return out;
}

export function buildSpanRow(spec: SpanSpec): SpanRow {
  const cleanStatus = sanitizeText(spec.statusMessage ?? "", SIGNATURE_CHARS);
  const cleanStrings = sanitizeAttrMap(
    spec.attrsString ?? {},
    SPAN_FORBIDDEN_KEYS,
    UNLIMITED_X_TARGETS,
  );
  if (cleanStatus && !Object.hasOwn(cleanStrings, "x.status_hash")) {
    cleanStrings["x.status_hash"] = sha256Hex(cleanStatus).slice(0, 16);
  }
  const dur = spec.durationNs < 0n ? 0n : spec.durationNs;
  return {
    harness: spec.harness,
    ts: formatTsNs(spec.tsNs),
    trace_id: spec.traceId,
    span_id: spec.spanId,
    parent_span_id: spec.parentSpanId,
    name: sanitizeText(spec.name, 128),
    duration_ns: Number(dur),
    has_error: Boolean(spec.hasError),
    status_code: spec.statusCode ?? "STATUS_CODE_OK",
    status_message: cleanStatus,
    attrs_string: cleanStrings,
    attrs_number: cleanNumbers(spec.attrsNumber),
    attrs_bool: cleanBools(spec.attrsBool),
  };
}

export function buildLogRow(spec: LogSpec): LogRow {
  const cleanStrings = sanitizeAttrMap(
    spec.attrsString ?? {},
    LOG_FORBIDDEN_KEYS,
    UNLIMITED_X_TARGETS,
  );
  return {
    harness: spec.harness,
    ts: formatTsNs(spec.tsNs),
    log_id: spec.logId,
    trace_id: spec.traceId,
    span_id: spec.spanId,
    event_name: spec.eventName,
    severity: spec.severity ?? "INFO",
    attrs_string: cleanStrings,
    attrs_number: cleanNumbers(spec.attrsNumber),
    attrs_bool: cleanBools(spec.attrsBool),
  };
}

export function buildHookRow(spec: HookSpec): HookRow {
  const cleanStrings = sanitizeAttrMap(
    spec.attrsString ?? {},
    HOOK_FORBIDDEN_KEYS,
    UNLIMITED_TARGETS,
  );
  return {
    event_id: makeHookEventId(
      spec.producer,
      spec.sessionId,
      spec.eventType,
      spec.eventKey,
    ),
    producer: spec.producer,
    session_id: spec.sessionId,
    event_type: spec.eventType,
    occurred_at: formatTsUs(spec.occurredAtNs),
    attrs_string: cleanStrings,
    attrs_number: cleanNumbers(spec.attrsNumber),
    host: sanitizeText(spec.host, 64),
  };
}
