/**
 * Central enrichment & defense-in-depth scrubbing pipeline for
 * `agent-introspection-gateway`.
 *
 * - Runs authoritative `command_shape`, `verification_kinds`, `gate_run`,
 *   `gate_bypass`, and `exposure_tier` enrichment centrally.
 * - Runs central defense-in-depth scrubbing on native OTLP (for laptops not
 *   using local `relay.mjs proxy`) AND strips `command_preview` before
 *   forwarding to SigNoz Collector so zero raw command text enters ClickHouse.
 * - Produces both backward-compatible OTLP payloads AND Canonical Spec v1
 *   (`agent-introspection/1`) OTLP log batches.
 */
import { normalizeHostName as normHost } from "../protocol/host-name";
import {
  CANONICAL_SCOPE,
  HOOK_EVENT_SCHEMA,
  NOT_SUPPORTED,
  SPOOL_STATUS_SCHEMA,
  type NormalizerContext,
  type CanonicalEvent,
  type RelaySpoolItem,
  type LlmCallEvent,
  type ToolResultEvent,
  type TurnEvent,
} from "../protocol/canonical";
import {
  decodeExportLogsRequest,
  decodeExportTracesRequest,
  encodeExportLogsRequest,
  encodeExportTracesRequest,
  type ProtoAnyValue,
  type ProtoKeyValue,
  type ProtoLogRecord,
  type ProtoSpan,
} from "../protocol/otlp-proto";
import {
  isCredentialKey,
  scrubOtlpLogsJson,
  scrubOtlpLogsProtobuf,
  scrubOtlpMetricsJson,
  scrubOtlpMetricsProtobuf,
  scrubOtlpTracesJson,
  scrubOtlpTracesProtobuf,
} from "../protocol/otlp-scrub";
import { redactCoreSecrets, redactHomePaths } from "../protocol/redact";
import { fillCanonicalWorkdirs } from "./session-workdir";
import { sha256Hex } from "../protocol/metadata";
import {
  agyNormalizer,
  claudeHookNormalizer,
  codexOtlpNormalizer,
  normalizeClaudeApiLog,
  normalizeClaudeLlmSpan,
  normalizeClaudeToolDecisionLog,
  normalizeClaudeToolResultLog,
  normalizeNativeModelSpan,
  normalizeNativeToolSpan,
  normalizeNativeTurnSpan,
  normalizeNativeUserPromptLog,
  normalizeSpanSafetyEvents,
  ompHookNormalizer,
  type HookEventInput,
} from "./normalizers";
import {
  classifyExposureTier,
  commandShape,
  detectGateBypass,
} from "../protocol/command-shape";

const SERVICE_ALIASES: Readonly<Record<string, string>> = {
  "Codex Desktop": "codex-app-server",
};

export function canonicalServiceName(serviceName: string): string {
  return SERVICE_ALIASES[serviceName] ?? serviceName;
}

export interface EnrichBatchResult {
  otlpLogsPayloads: Array<{ body: Buffer; contentType: string }>;
  otlpTracesPayloads: Array<{ body: Buffer; contentType: string }>;
  otlpMetricsPayloads: Array<{ body: Buffer; contentType: string }>;
  canonicalEvents: CanonicalEvent[];
  driftWarnings: string[];
  scrubbedCount: number;
}

function isoToNano(iso: string): string {
  const ms = Date.parse(iso);
  const safe = Number.isFinite(ms) ? ms : Date.now();
  return `${BigInt(Math.trunc(safe)) * 1_000_000n}`;
}

function attrStr(key: string, value: string): Record<string, unknown> {
  return { key, value: { stringValue: value } };
}

function attachHookExposureTier(rawAttrs: Record<string, unknown>): void {
  if (!Array.isArray(rawAttrs["exposure_kinds"])) return;
  const rawSeg = Number(rawAttrs["segments"]);
  rawAttrs["exposure_tier"] = classifyExposureTier({
    targets: Array.isArray(rawAttrs["targets"])
      ? (rawAttrs["targets"] as string[])
      : [],
    snippet:
      typeof rawAttrs["exposure_snippet"] === "string"
        ? rawAttrs["exposure_snippet"]
        : "",
    commandHead: String(rawAttrs["command_head"] ?? ""),
    commandSub: String(rawAttrs["command_sub"] ?? ""),
    ...(Number.isFinite(rawSeg) && rawSeg > 0 ? { segmentCount: rawSeg } : {}),
  });
}

function enrichToolCallHookAttrs(rawAttrs: Record<string, unknown>): string {
  const preview =
    typeof rawAttrs["command_preview"] === "string"
      ? rawAttrs["command_preview"]
      : "";
  const hasPrecomputed =
    typeof rawAttrs["command_head"] === "string" &&
    rawAttrs["command_head"].length > 0;
  if (!hasPrecomputed && (preview || !("command_head" in rawAttrs))) {
    const shape = commandShape(preview);
    rawAttrs["command_head"] = shape.head;
    rawAttrs["command_sub"] = shape.sub;
    rawAttrs["segments"] = shape.segments;
    rawAttrs["verification_kinds"] = shape.verification_kinds;
    rawAttrs["gate_run"] = shape.gate_run;
    rawAttrs["gate_bypass"] = detectGateBypass(preview, shape.head);
  }
  attachHookExposureTier(rawAttrs);
  delete rawAttrs["command_preview"];
  return preview;
}

const ALLOWED_HOOK_TOP_KEYS = new Set([
  "schema",
  "event_id",
  "producer",
  "session_id",
  "event_type",
  "occurred_at",
  "attrs",
  "cli_version",
]);

const STRIPPED_HOOK_ATTR_KEYS = new Set([
  "arguments",
  "output",
  "content",
  "body",
  "response",
  "tool_input",
  "tool_response",
  "file_text",
  "old_string",
  "new_string",
  "error",
  "errorMessage",
  "err",
  "authorization",
  "api_key",
  "secret",
  "password",
  "access",
  "refresh",
  "access_token",
  "refresh_token",
  "id_token",
  "user.email",
  "email",
  "db.connection_string",
  "command_preview",
]);

const HOOK_PROMPT_KEYS = new Set([
  "prompt",
  "prompt_text",
  "user_prompt",
  "agy.prompt",
]);

const UNREDACTED_HASH_KEYS = new Set([
  "arguments_hash",
  "error_signature_hash",
  "prompt_hash",
  "tool_use_id",
  "prompt_id",
  "agent_id",
]);

function isStrippedHookAttrKey(key: string, promptExport: boolean): boolean {
  if (STRIPPED_HOOK_ATTR_KEYS.has(key)) return true;
  if (!promptExport && HOOK_PROMPT_KEYS.has(key)) return true;
  return isCredentialKey(key);
}

interface HookToolCorrelation {
  sessionId: string;
  workdir: string;
  toolName: string;
}

interface ClaudeLlmCandidate {
  event: LlmCallEvent;
  requestId: string;
  explicitAttempt: boolean;
  tsMs: number;
}

const MAX_TOOL_CORRELATIONS = 2000;
const CLAUDE_CORR_WINDOW_MS = 60_000;
const CLAUDE_MAX_BUCKET_ITEMS = 64;
const toolCallCorrelations = new Map<string, HookToolCorrelation>();
const hookToolFailureCache = new Map<string, ToolResultEvent>();
const nativeToolFailureCache = new Map<string, ToolResultEvent>();
const codexSpanDurations = new Map<string, number[]>();
const codexLlmLogCache = new Map<string, LlmCallEvent[]>();
const claudeLlmSpanCache = new Map<string, ClaudeLlmCandidate[]>();
const claudeApiLogCache = new Map<string, ClaudeLlmCandidate[]>();
const claudeTurnSpanCache = new Map<string, TurnEvent>();
const claudeTurnHookCache = new Map<string, TurnEvent>();

function putBounded<V>(map: Map<string, V>, key: string, val: V): void {
  map.delete(key);
  map.set(key, val);
  if (map.size > MAX_TOOL_CORRELATIONS) {
    const oldest = map.keys().next().value;
    if (oldest !== undefined) map.delete(oldest);
  }
}

function claudeLlmKey(
  sessionId: string,
  model: string,
  outputTokens: number,
): string {
  return `${sessionId}\0${model}\0${outputTokens}`;
}

function extractClaudeRequestId(
  attrs?: Record<string, string | number | boolean>,
): string {
  if (!attrs) return "";
  for (const key of [
    "request_id",
    "request.id",
    "anthropic.request_id",
    "gen_ai.response.id",
  ]) {
    const val = attrs[key];
    if (typeof val === "string" && val.trim()) return val.trim();
  }
  return "";
}

function parseTsMs(iso: string): number {
  const ms = Date.parse(iso);
  return Number.isFinite(ms) ? ms : Number.NaN;
}

function withinCorrWindow(aMs: number, bMs: number): boolean {
  if (!Number.isFinite(aMs) || !Number.isFinite(bMs)) return true;
  return Math.abs(aMs - bMs) <= CLAUDE_CORR_WINDOW_MS;
}

function pushClaudeCandidate(
  cache: Map<string, ClaudeLlmCandidate[]>,
  key: string,
  cand: ClaudeLlmCandidate,
): void {
  const list = cache.get(key) ?? [];
  list.push(cand);
  if (list.length > CLAUDE_MAX_BUCKET_ITEMS) list.shift();
  cache.delete(key);
  cache.set(key, list);
  if (cache.size > MAX_TOOL_CORRELATIONS) {
    const oldest = cache.keys().next().value;
    if (oldest !== undefined) cache.delete(oldest);
  }
}

function candidateTimeDelta(candMs: number, targetMs: number): number {
  return Number.isFinite(candMs) && Number.isFinite(targetMs)
    ? Math.abs(candMs - targetMs)
    : 0;
}

function findBestCandidate(
  list: ClaudeLlmCandidate[],
  target: { attempt: number; explicitAttempt: boolean; tsMs: number },
  exactOnly: boolean,
): number {
  let bestIdx = -1;
  let bestDelta = Number.POSITIVE_INFINITY;
  for (let i = 0; i < list.length; i += 1) {
    const cand = list[i]!;
    if (!withinCorrWindow(cand.tsMs, target.tsMs)) continue;
    const isExact = cand.event.attempt === target.attempt;
    if (exactOnly ? !isExact : cand.explicitAttempt && target.explicitAttempt) {
      continue;
    }
    const delta = candidateTimeDelta(cand.tsMs, target.tsMs);
    if (delta < bestDelta) {
      bestDelta = delta;
      bestIdx = i;
    }
  }
  return bestIdx;
}

function pickCandidateIndex(
  list: ClaudeLlmCandidate[],
  target: {
    requestId: string;
    attempt: number;
    explicitAttempt: boolean;
    tsMs: number;
  },
): number {
  if (target.requestId) {
    const byReq = list.findIndex((c) => c.requestId === target.requestId);
    if (byReq >= 0) return byReq;
  }
  const exact = findBestCandidate(list, target, true);
  return exact >= 0 ? exact : findBestCandidate(list, target, false);
}

function takeClaudeCandidate(
  cache: Map<string, ClaudeLlmCandidate[]>,
  key: string,
  target: {
    requestId: string;
    attempt: number;
    explicitAttempt: boolean;
    tsMs: number;
  },
): ClaudeLlmCandidate | undefined {
  const list = cache.get(key);
  if (!list || list.length === 0) return undefined;
  const idx = pickCandidateIndex(list, target);
  if (idx < 0) return undefined;
  const [hit] = list.splice(idx, 1);
  if (list.length === 0) cache.delete(key);
  return hit;
}

function pickClaudeTtft(
  spanVal: LlmCallEvent["ttft_ms"],
  logVal: LlmCallEvent["ttft_ms"],
): LlmCallEvent["ttft_ms"] {
  return spanVal !== NOT_SUPPORTED && spanVal !== null ? spanVal : logVal;
}

function pickClaudeDuration(
  spanVal: LlmCallEvent["duration_ms"],
  logVal: LlmCallEvent["duration_ms"],
): LlmCallEvent["duration_ms"] {
  return typeof logVal === "number" && logVal > 0 ? logVal : spanVal;
}

function mergeClaudeLlmFields(
  spanEv: LlmCallEvent,
  logEv: LlmCallEvent,
  eventId: string,
): LlmCallEvent {
  const failed = logEv.outcome === "failed" || spanEv.outcome === "failed";
  return {
    ...logEv,
    event_id: eventId,
    reasoning_effort: spanEv.reasoning_effort || logEv.reasoning_effort,
    service_tier:
      logEv.service_tier !== NOT_SUPPORTED
        ? logEv.service_tier
        : spanEv.service_tier,
    ttft_ms: pickClaudeTtft(spanEv.ttft_ms, logEv.ttft_ms),
    duration_ms: pickClaudeDuration(spanEv.duration_ms, logEv.duration_ms),
    attempt: Math.max(spanEv.attempt, logEv.attempt),
    outcome: failed ? "failed" : logEv.outcome,
    error_class: logEv.error_class || spanEv.error_class,
  };
}

function correlateClaudeLlmSpan(
  events: CanonicalEvent[],
  attrs?: Record<string, string | number | boolean>,
): CanonicalEvent[] {
  const requestId = extractClaudeRequestId(attrs);
  const explicitAttempt = attrs !== undefined && "attempt" in attrs;
  return events.map((ev) => {
    if (ev.event_type !== "llm_call" || ev.harness !== "claude-code") return ev;
    const key = claudeLlmKey(
      ev.session_id,
      ev.model_requested,
      ev.output_tokens,
    );
    const tsMs = parseTsMs(ev.ts);
    const hit = takeClaudeCandidate(claudeApiLogCache, key, {
      requestId,
      attempt: ev.attempt,
      explicitAttempt,
      tsMs,
    });
    if (hit) {
      return mergeClaudeLlmFields(
        ev,
        hit.event,
        hit.event.event_id || computeCanonicalEventId(hit.event),
      );
    }
    const stamped: LlmCallEvent = {
      ...ev,
      event_id: ev.event_id || computeCanonicalEventId(ev),
    };
    pushClaudeCandidate(claudeLlmSpanCache, key, {
      event: stamped,
      requestId,
      explicitAttempt,
      tsMs,
    });
    return stamped;
  });
}

function correlateClaudeApiLog(
  events: CanonicalEvent[],
  attrs?: Record<string, string | number | boolean>,
): CanonicalEvent[] {
  const requestId = extractClaudeRequestId(attrs);
  const explicitAttempt = attrs !== undefined && "attempt" in attrs;
  return events.map((ev) => {
    if (ev.event_type !== "llm_call" || ev.harness !== "claude-code") return ev;
    const key = claudeLlmKey(
      ev.session_id,
      ev.model_requested,
      ev.output_tokens,
    );
    const tsMs = parseTsMs(ev.ts);
    const hit = takeClaudeCandidate(claudeLlmSpanCache, key, {
      requestId,
      attempt: ev.attempt,
      explicitAttempt,
      tsMs,
    });
    if (hit) {
      return mergeClaudeLlmFields(
        hit.event,
        ev,
        hit.event.event_id || computeCanonicalEventId(hit.event),
      );
    }
    const stamped: LlmCallEvent = {
      ...ev,
      event_id: ev.event_id || computeCanonicalEventId(ev),
    };
    pushClaudeCandidate(claudeApiLogCache, key, {
      event: stamped,
      requestId,
      explicitAttempt,
      tsMs,
    });
    return stamped;
  });
}

function takeClaudeTurnMatch(
  cache: Map<string, TurnEvent>,
  sessionId: string,
  promptId: string,
): TurnEvent | undefined {
  const keys = promptId
    ? [`${sessionId}\0${promptId}`, `${sessionId}\0`]
    : [`${sessionId}\0`];
  for (const key of keys) {
    const hit = cache.get(key);
    if (hit) {
      cache.delete(key);
      cache.delete(`${sessionId}\0`);
      if (hit.prompt_id) cache.delete(`${sessionId}\0${hit.prompt_id}`);
      return hit;
    }
  }
  return undefined;
}

function storeClaudeTurn(cache: Map<string, TurnEvent>, ev: TurnEvent): void {
  if (!ev.session_id) return;
  if (ev.prompt_id) putBounded(cache, `${ev.session_id}\0${ev.prompt_id}`, ev);
  putBounded(cache, `${ev.session_id}\0`, ev);
}

function mergeClaudeTurnFields(
  spanEv: TurnEvent,
  hookEv: TurnEvent,
  eventId: string,
): TurnEvent {
  return {
    ...hookEv,
    event_id: eventId,
    duration_ms:
      spanEv.duration_ms !== NOT_SUPPORTED
        ? spanEv.duration_ms
        : hookEv.duration_ms,
    errored: hookEv.errored || spanEv.errored,
    interrupted: hookEv.interrupted || spanEv.interrupted,
    thinking_tokens:
      hookEv.thinking_tokens !== NOT_SUPPORTED
        ? hookEv.thinking_tokens
        : spanEv.thinking_tokens,
    prompt_id: hookEv.prompt_id || spanEv.prompt_id,
    turn_id: hookEv.turn_id || spanEv.turn_id,
    workdir: hookEv.workdir || spanEv.workdir,
  };
}

function correlateClaudeTurnSpan(events: CanonicalEvent[]): CanonicalEvent[] {
  return events.map((ev) => {
    if (
      ev.event_type !== "turn" ||
      ev.phase !== "end" ||
      ev.harness !== "claude-code"
    ) {
      return ev;
    }
    const hit = takeClaudeTurnMatch(
      claudeTurnHookCache,
      ev.session_id,
      ev.prompt_id,
    );
    if (hit) {
      return mergeClaudeTurnFields(
        ev,
        hit,
        hit.event_id || computeCanonicalEventId(hit),
      );
    }
    const stamped: TurnEvent = {
      ...ev,
      event_id: ev.event_id || computeCanonicalEventId(ev),
    };
    storeClaudeTurn(claudeTurnSpanCache, stamped);
    return stamped;
  });
}

function correlateClaudeTurnHook(events: CanonicalEvent[]): CanonicalEvent[] {
  return events.map((ev) => {
    if (
      ev.event_type !== "turn" ||
      ev.phase !== "end" ||
      ev.harness !== "claude-code"
    ) {
      return ev;
    }
    const hit = takeClaudeTurnMatch(
      claudeTurnSpanCache,
      ev.session_id,
      ev.prompt_id,
    );
    if (hit) {
      return mergeClaudeTurnFields(
        hit,
        ev,
        hit.event_id || computeCanonicalEventId(hit),
      );
    }
    const stamped: TurnEvent = {
      ...ev,
      event_id: ev.event_id || computeCanonicalEventId(ev),
    };
    storeClaudeTurn(claudeTurnHookCache, stamped);
    return stamped;
  });
}

function toolFailureKey(
  harness: string,
  sessionId: string,
  callId: string,
): string {
  return `${harness}\0${sessionId}\0${callId}`;
}

function extractCodexSpanSession(
  attrs: Record<string, string | number | boolean>,
): string {
  for (const key of [
    "conversation.id",
    "thread.id",
    "gen_ai.conversation.id",
  ]) {
    const val = attrs[key];
    if (typeof val === "string" && val) return val;
  }
  return "";
}

function pushCodexQueue<V>(cache: Map<string, V[]>, key: string, val: V): void {
  const list = cache.get(key) ?? [];
  list.push(val);
  if (list.length > CLAUDE_MAX_BUCKET_ITEMS) list.shift();
  cache.delete(key);
  cache.set(key, list);
  if (cache.size > MAX_TOOL_CORRELATIONS) {
    const oldest = cache.keys().next().value;
    if (oldest !== undefined) cache.delete(oldest);
  }
}

function shiftCodexQueue<V>(
  cache: Map<string, V[]>,
  key: string,
): V | undefined {
  const list = cache.get(key);
  if (!list || list.length === 0) return undefined;
  const val = list.shift();
  if (list.length === 0) cache.delete(key);
  return val;
}

function correlateCodexSpanDuration(
  harness: string,
  attrs: Record<string, string | number | boolean>,
  durationMs: number,
): CanonicalEvent[] {
  if (durationMs <= 0) return [];
  const sessionId = extractCodexSpanSession(attrs);
  const outTokens = Number(attrs["gen_ai.usage.output_tokens"] ?? -1);
  if (!sessionId || !Number.isFinite(outTokens) || outTokens < 0) return [];
  const key = `${harness}\0${sessionId}\0${outTokens}`;
  const pendingLog = shiftCodexQueue(codexLlmLogCache, key);
  if (pendingLog) {
    return [{ ...pendingLog, duration_ms: durationMs }];
  }
  pushCodexQueue(codexSpanDurations, key, durationMs);
  return [];
}

function correlateCodexLlmDurations(
  events: CanonicalEvent[],
): CanonicalEvent[] {
  return events.map((ev) => {
    if (ev.event_type !== "llm_call" || ev.duration_ms !== null) return ev;
    const key = `${ev.harness}\0${ev.session_id}\0${ev.output_tokens}`;
    const durationMs = shiftCodexQueue(codexSpanDurations, key);
    if (durationMs !== undefined) {
      return { ...ev, duration_ms: durationMs };
    }
    const stamped: LlmCallEvent = {
      ...ev,
      event_id: ev.event_id || computeCanonicalEventId(ev),
    };
    pushCodexQueue(codexLlmLogCache, key, stamped);
    return stamped;
  });
}

function pickToolDuration(
  primary: ToolResultEvent["duration_ms"],
  fallback: ToolResultEvent["duration_ms"],
): ToolResultEvent["duration_ms"] {
  if (typeof primary === "number" && Number.isFinite(primary)) return primary;
  return fallback;
}

function mergeToolFailureEvents(
  hookEv: ToolResultEvent,
  nativeEv: ToolResultEvent,
  eventId: string,
): ToolResultEvent {
  return {
    ...hookEv,
    event_id: eventId,
    host_id: hookEv.host_id || nativeEv.host_id,
    session_id: hookEv.session_id || nativeEv.session_id,
    root_session_id: hookEv.root_session_id || nativeEv.root_session_id,
    workdir: hookEv.workdir || nativeEv.workdir,
    tool_name: hookEv.tool_name || nativeEv.tool_name,
    exit_code: hookEv.exit_code ?? nativeEv.exit_code,
    duration_ms: pickToolDuration(nativeEv.duration_ms, hookEv.duration_ms),
    error_signature: hookEv.error_signature || nativeEv.error_signature,
    error_signature_hash:
      hookEv.error_signature_hash || nativeEv.error_signature_hash,
    error_class: nativeEv.error_class || hookEv.error_class,
  };
}

function correlateHookToolFailures(events: CanonicalEvent[]): CanonicalEvent[] {
  return events.map((ev) => {
    if (
      ev.event_type !== "tool_result" ||
      ev.outcome !== "failed" ||
      !ev.call_id
    ) {
      return ev;
    }
    const corrKey = `${ev.harness}\0${ev.call_id}`;
    if (!toolCallCorrelations.has(corrKey)) {
      putBounded(toolCallCorrelations, corrKey, {
        sessionId: ev.session_id,
        workdir: ev.workdir,
        toolName: ev.tool_name,
      });
    }
    const key = toolFailureKey(ev.harness, ev.session_id, ev.call_id);
    const nativeHit = nativeToolFailureCache.get(key);
    if (nativeHit) {
      nativeToolFailureCache.delete(key);
      return mergeToolFailureEvents(
        ev,
        nativeHit,
        nativeHit.event_id || computeCanonicalEventId(nativeHit),
      );
    }
    const stamped: ToolResultEvent = {
      ...ev,
      event_id: ev.event_id || computeCanonicalEventId(ev),
    };
    putBounded(hookToolFailureCache, key, stamped);
    return stamped;
  });
}

function rememberToolCallCorrelation(events: CanonicalEvent[]): void {
  for (const ev of events) {
    if (ev.event_type !== "tool_call" || !ev.call_id) continue;
    putBounded(toolCallCorrelations, `${ev.harness}\0${ev.call_id}`, {
      sessionId: ev.session_id,
      workdir: ev.workdir,
      toolName: ev.tool_name,
    });
  }
}

function enrichToolResultFromHook(ev: CanonicalEvent): CanonicalEvent {
  if (ev.event_type !== "tool_result" || !ev.call_id) return ev;
  const hit = toolCallCorrelations.get(`${ev.harness}\0${ev.call_id}`);
  if (!hit) return ev;
  return {
    ...ev,
    session_id: ev.session_id || hit.sessionId,
    root_session_id: ev.root_session_id || hit.sessionId,
    workdir: ev.workdir || hit.workdir,
    tool_name: ev.tool_name || hit.toolName,
  };
}

function correlateNativeToolResults(
  events: CanonicalEvent[],
): CanonicalEvent[] {
  return events.map((ev) => {
    const enriched = enrichToolResultFromHook(ev);
    if (
      enriched.event_type !== "tool_result" ||
      enriched.outcome !== "failed" ||
      !enriched.call_id
    ) {
      return enriched;
    }
    const key = toolFailureKey(
      enriched.harness,
      enriched.session_id,
      enriched.call_id,
    );
    const hookHit = hookToolFailureCache.get(key);
    if (hookHit) {
      hookToolFailureCache.delete(key);
      return mergeToolFailureEvents(
        hookHit,
        enriched,
        hookHit.event_id || computeCanonicalEventId(hookHit),
      );
    }
    const stamped: ToolResultEvent = {
      ...enriched,
      event_id: enriched.event_id || computeCanonicalEventId(enriched),
    };
    putBounded(nativeToolFailureCache, key, stamped);
    return stamped;
  });
}

function sanitizeHookAttrValue(
  key: string,
  val: unknown,
  promptExport: boolean,
): unknown {
  if (typeof val === "string") {
    if (UNREDACTED_HASH_KEYS.has(key)) return val;
    return redactHomePaths(redactCoreSecrets(val, true));
  }
  if (Array.isArray(val)) {
    return val.map((item) => sanitizeHookAttrValue(key, item, promptExport));
  }
  if (val && typeof val === "object") {
    return sanitizeHookAttrs(val as Record<string, unknown>, promptExport);
  }
  return val;
}

function sanitizeHookAttrs(
  attrs: Record<string, unknown>,
  promptExport: boolean,
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(attrs)) {
    if (isStrippedHookAttrKey(k, promptExport)) continue;
    out[k] = sanitizeHookAttrValue(k, v, promptExport);
  }
  return out;
}

function filterAllowedHookTopKeys(
  record: Record<string, unknown>,
  safeAttrs: Record<string, unknown>,
): Record<string, unknown> {
  const enriched: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(record)) {
    if (ALLOWED_HOOK_TOP_KEYS.has(k)) enriched[k] = v;
  }
  enriched["attrs"] = safeAttrs;
  return enriched;
}

function enrichHookRecord(
  record: Record<string, unknown>,
  hostId: string,
  promptExport: boolean,
): {
  enriched: Record<string, unknown>;
  canonical: CanonicalEvent[];
  driftWarnings: string[];
} {
  const producer = String(record["producer"] ?? "");
  const eventType = String(record["event_type"] ?? "");
  const rawAttrs =
    record["attrs"] && typeof record["attrs"] === "object"
      ? { ...(record["attrs"] as Record<string, unknown>) }
      : {};
  if (eventType === "tool_call") enrichToolCallHookAttrs(rawAttrs);
  const safeAttrs = sanitizeHookAttrs(rawAttrs, promptExport);
  const enriched = filterAllowedHookTopKeys(record, safeAttrs);
  const input: HookEventInput = {
    producer,
    session_id: String(enriched["session_id"] ?? ""),
    event_type: eventType,
    occurred_at: String(enriched["occurred_at"] ?? new Date().toISOString()),
    attrs: safeAttrs,
  };
  const adapter = producer === "omp" ? ompHookNormalizer : claudeHookNormalizer;
  const res = adapter.normalize(input, {
    hostId,
    harnessVersion: "unknown",
    sourceMode: "relay_hook",
    promptExport,
  });
  const sourceEventId =
    typeof record["event_id"] === "string" ? record["event_id"] : "";
  const stamped = correlateHookToolFailures(
    correlateClaudeTurnHook(
      res.events.map((ev) => ({
        ...ev,
        event_id: computeCanonicalEventId(ev, sourceEventId),
      })),
    ),
  );
  rememberToolCallCorrelation(stamped);
  return { enriched, canonical: stamped, driftWarnings: res.driftWarnings };
}

function extractOtlpScalar(
  val: Record<string, unknown>,
): string | number | boolean | null {
  if (typeof val["stringValue"] === "string") return val["stringValue"];
  if (typeof val["boolValue"] === "boolean") return val["boolValue"];
  if (typeof val["doubleValue"] === "number") return val["doubleValue"];
  if (typeof val["intValue"] === "string") return Number(val["intValue"]);
  if (typeof val["intValue"] === "number") return val["intValue"];
  return null;
}

function kvListToMap(
  attrs: unknown,
): Record<string, string | number | boolean> {
  const out: Record<string, string | number | boolean> = {};
  if (!Array.isArray(attrs)) return out;
  for (const item of attrs) {
    if (!item || typeof item !== "object") continue;
    const obj = item as Record<string, unknown>;
    const key = typeof obj["key"] === "string" ? obj["key"] : "";
    const val = obj["value"] as Record<string, unknown> | undefined;
    if (!key || !val) continue;
    const scalar = extractOtlpScalar(val);
    if (scalar !== null) out[key] = scalar;
  }
  return out;
}

function upsertJsonAttr(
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

function applyAgyCommandShape(
  rawAttrs: Array<Record<string, unknown>>,
  preview: string,
): void {
  if (!preview) return;
  if (rawAttrs.some((kv) => kv["key"] === "agy.command.head")) return;
  const shape = commandShape(preview);
  if (shape.head) {
    upsertJsonAttr(rawAttrs, "agy.command.head", { stringValue: shape.head });
  }
  if (shape.sub) {
    upsertJsonAttr(rawAttrs, "agy.command.sub", { stringValue: shape.sub });
  }
  upsertJsonAttr(rawAttrs, "agy.command.segments", {
    intValue: String(shape.segments),
  });
  upsertJsonAttr(rawAttrs, "agy.command.gate_bypass", {
    boolValue: detectGateBypass(preview, shape.head) === 1,
  });
  upsertJsonAttr(rawAttrs, "agy.command.gate_run", {
    boolValue: shape.gate_run === 1,
  });
  upsertJsonAttr(rawAttrs, "agy.command.verification_kinds", {
    stringValue: JSON.stringify(shape.verification_kinds),
  });
}

function scrubSingleAgySpan(
  span: Record<string, unknown>,
  hostId: string,
  promptExport: boolean,
): void {
  const scrubbed = scrubOtlpTracesJson(
    Buffer.from(
      JSON.stringify({ resourceSpans: [{ scopeSpans: [{ spans: [span] }] }] }),
      "utf8",
    ),
    { hostId, promptExport },
  );
  const doc = JSON.parse(scrubbed.body.toString("utf8")) as {
    resourceSpans?: Array<{
      scopeSpans?: Array<{ spans?: Array<Record<string, unknown>> }>;
    }>;
  };
  const out = doc.resourceSpans?.[0]?.scopeSpans?.[0]?.spans?.[0];
  if (!out) return;
  span["attributes"] = out["attributes"];
  if (out["name"] !== undefined) span["name"] = out["name"];
  if (out["status"] !== undefined) span["status"] = out["status"];
  if (out["events"] !== undefined) span["events"] = out["events"];
}

function enrichAgySpanItem(
  span: Record<string, unknown>,
  hostId: string,
  promptExport: boolean,
): CanonicalEvent[] {
  const rawAttrs = Array.isArray(span["attributes"])
    ? (span["attributes"] as Array<Record<string, unknown>>)
    : [];
  const map = kvListToMap(rawAttrs);
  const preview =
    typeof map["agy.command.preview"] === "string"
      ? map["agy.command.preview"]
      : "";
  applyAgyCommandShape(rawAttrs, preview);
  span["attributes"] = rawAttrs.filter(
    (kv) => kv["key"] !== "agy.command.preview",
  );
  scrubSingleAgySpan(span, hostId, promptExport);
  const enrichedMap = kvListToMap(span["attributes"]);
  const startNs = BigInt(String(span["startTimeUnixNano"] ?? "0") || "0");
  const endNs = BigInt(String(span["endTimeUnixNano"] ?? "0") || "0");
  const durationMs = endNs > startNs ? Number(endNs - startNs) / 1_000_000 : 0;
  const ts =
    startNs > 0n
      ? new Date(Number(startNs / 1_000_000n)).toISOString()
      : new Date().toISOString();
  return agyNormalizer.normalize(
    {
      name: String(span["name"] ?? ""),
      ts,
      durationMs,
      attrs: enrichedMap,
    },
    {
      hostId,
      harnessVersion: "unknown",
      sourceMode: "relay_hook",
      promptExport,
    },
  ).events;
}

function buildHookOtlpEnvelope(
  hostId: string,
  relayVersion: string,
  records: Array<Record<string, unknown>>,
): Buffer {
  const entries = records.map((rec) => {
    const isStatus = rec["schema"] === SPOOL_STATUS_SCHEMA;
    const eventName = isStatus
      ? "agent_introspection.spool_status"
      : "agent_introspection.hook_event";
    const tsField = isStatus ? "reported_at" : "occurred_at";
    const ts =
      typeof rec[tsField] === "string"
        ? (rec[tsField] as string)
        : new Date().toISOString();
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
  return Buffer.from(
    JSON.stringify({
      resourceLogs: [
        {
          resource: {
            attributes: [
              attrStr("service.name", "agent-introspection"),
              attrStr("host.name", hostId),
              attrStr(
                "agent_introspection.cli_version",
                `relay-${relayVersion}`,
              ),
            ],
          },
          scopeLogs: [
            {
              scope: { name: "agent-introspection.spool" },
              logRecords: entries,
            },
          ],
        },
      ],
    }),
    "utf8",
  );
}

const CANONICAL_ID_KEYS = [
  "call_id",
  "tool_name",
  "args_hash",
  "phase",
  "prompt_id",
  "prompt_hash",
  "model_requested",
  "input_tokens",
  "output_tokens",
  "attempt",
  "decision",
  "kind",
  "tier",
  "surface",
  "snippet",
  "snippet_hash",
  "agent_id",
  "outcome",
  "exit_code",
  "trigger",
  "turn_id",
  "root_session_id",
] as const;

export function computeCanonicalEventId(
  ev: CanonicalEvent,
  sourceEventId = "",
): string {
  // Share a deterministic ID across hook and native failure tool_result events
  // for the same call so ReplacingMergeTree collapses out-of-order arrivals.
  if (
    ev.event_type === "tool_result" &&
    ev.outcome === "failed" &&
    ev.call_id
  ) {
    const key = [
      ev.schema,
      ev.event_type,
      ev.harness,
      ev.host_id,
      ev.session_id,
      ev.call_id,
      "failed",
    ].join("\0");
    return `canon_${sha256Hex(key).slice(0, 32)}`;
  }
  const rec = ev as unknown as Record<string, unknown>;
  const parts: string[] = [
    ev.schema,
    ev.event_type,
    ev.harness,
    ev.host_id,
    ev.session_id,
    ev.ts,
    ev.source_mode,
    sourceEventId,
  ];
  for (const key of CANONICAL_ID_KEYS) {
    const val = rec[key];
    if (val !== undefined && val !== null && val !== "") {
      parts.push(`${key}=${String(val)}`);
    }
  }
  return `canon_${sha256Hex(parts.join("\0")).slice(0, 32)}`;
}

export function buildCanonicalV1Otlp(events: CanonicalEvent[]): Buffer {
  const logRecords = fillCanonicalWorkdirs(events).map((ev) => {
    const eventId = ev.event_id || computeCanonicalEventId(ev);
    const stamped = ev.event_id ? ev : { ...ev, event_id: eventId };
    return {
      timeUnixNano: isoToNano(stamped.ts),
      severityText: "INFO",
      body: { stringValue: JSON.stringify(stamped) },
      attributes: [
        attrStr("event.name", `canonical.${stamped.event_type}`),
        attrStr("agent_introspection.schema", stamped.schema),
        attrStr("agent_introspection.event_id", eventId),
        attrStr("agent_introspection.event_type", stamped.event_type),
        attrStr("agent_introspection.harness", stamped.harness),
        attrStr("agent_introspection.session_id", stamped.session_id),
        attrStr("agent_introspection.source_mode", stamped.source_mode),
      ],
    };
  });
  const resource = {
    attributes: [attrStr("service.name", "agent-introspection-canonical")],
  };
  const scope = { name: CANONICAL_SCOPE };
  return Buffer.from(
    JSON.stringify({
      resourceLogs: [{ resource, scopeLogs: [{ scope, logRecords }] }],
    }),
    "utf8",
  );
}

interface BatchAccum {
  result: EnrichBatchResult;
  hookRecords: Array<Record<string, unknown>>;
  agyResourceSpans: Array<Record<string, unknown>>;
  agyResourceLogs: Array<Record<string, unknown>>;
  scope: { name: string; version: string };
  promptExport: boolean;
}

function handleBufferedOtlpItem(
  item: RelaySpoolItem,
  itemHost: string,
  acc: BatchAccum,
): void {
  const raw = Buffer.from(String(item.payload["body_base64"] ?? ""), "base64");
  const contentType = String(
    item.payload["content_type"] ?? "application/json",
  );
  if (item.kind === "otlp_metrics") {
    const processed = processIncomingOtlpMetrics(raw, contentType, {
      hostId: itemHost,
      promptExport: acc.promptExport,
    });
    acc.result.otlpMetricsPayloads.push({ body: processed.body, contentType });
    acc.result.scrubbedCount += processed.scrubbedCount;
    return;
  }
  if (item.kind === "otlp_traces") {
    const processed = processIncomingOtlpTraces(raw, contentType, {
      hostId: itemHost,
      promptExport: acc.promptExport,
    });
    acc.result.otlpTracesPayloads.push({ body: processed.body, contentType });
    acc.result.canonicalEvents.push(...processed.canonicalEvents);
    acc.result.driftWarnings.push(...processed.driftWarnings);
    acc.result.scrubbedCount += processed.scrubbedCount;
    return;
  }
  const processed = processIncomingOtlpLogs(raw, contentType, {
    hostId: itemHost,
    promptExport: acc.promptExport,
  });
  acc.result.otlpLogsPayloads.push({ body: processed.body, contentType });
  acc.result.canonicalEvents.push(...processed.canonicalEvents);
  acc.result.driftWarnings.push(...processed.driftWarnings);
  acc.result.scrubbedCount += processed.scrubbedCount;
}

function handleAgyBatchItem(
  item: RelaySpoolItem,
  itemHost: string,
  acc: BatchAccum,
): void {
  const list = Array.isArray(item.payload["items"])
    ? (item.payload["items"] as Array<Record<string, unknown>>)
    : [];
  if (item.kind === "agy_span") {
    for (const sp of list) {
      acc.result.canonicalEvents.push(
        ...enrichAgySpanItem(sp, itemHost, acc.promptExport),
      );
    }
    acc.agyResourceSpans.push({
      resource: item.payload["resource"],
      scopeSpans: [{ scope: acc.scope, spans: list }],
    });
    return;
  }
  for (const lr of list) {
    if (Array.isArray(lr["attributes"])) {
      lr["attributes"] = (
        lr["attributes"] as Array<Record<string, unknown>>
      ).filter((kv) => kv["key"] !== "agy.command.preview");
    }
  }
  acc.agyResourceLogs.push({
    resource: item.payload["resource"],
    scopeLogs: [{ scope: acc.scope, logRecords: list }],
  });
}

function routeRelayItem(
  item: RelaySpoolItem,
  defaultHost: string,
  acc: BatchAccum,
): void {
  const itemHost = item.host_id || defaultHost;
  if (item.kind === "hook_event") {
    const { enriched, canonical, driftWarnings } = enrichHookRecord(
      item.payload,
      itemHost,
      acc.promptExport,
    );
    acc.hookRecords.push(enriched);
    acc.result.canonicalEvents.push(...canonical);
    acc.result.driftWarnings.push(...driftWarnings);
  } else if (item.kind === "spool_status") {
    acc.hookRecords.push(item.payload);
  } else if (item.kind === "agy_span" || item.kind === "agy_log") {
    handleAgyBatchItem(item, itemHost, acc);
  } else if (item.kind === "omp_prompt") {
    const otlpBody = item.payload["otlpBody"];
    if (otlpBody && typeof otlpBody === "object") {
      const processed = processIncomingOtlpLogs(
        Buffer.from(JSON.stringify(otlpBody), "utf8"),
        "application/json",
        { hostId: itemHost, promptExport: acc.promptExport },
      );
      acc.result.otlpLogsPayloads.push({
        body: processed.body,
        contentType: "application/json",
      });
      acc.result.canonicalEvents.push(...processed.canonicalEvents);
      acc.result.driftWarnings.push(...processed.driftWarnings);
      acc.result.scrubbedCount += processed.scrubbedCount;
    }
  } else {
    handleBufferedOtlpItem(item, itemHost, acc);
  }
}

export function processRelayBatch(params: {
  hostId: string;
  relayVersion: string;
  items: RelaySpoolItem[];
  promptExport: boolean;
}): EnrichBatchResult {
  const acc: BatchAccum = {
    result: {
      otlpLogsPayloads: [],
      otlpTracesPayloads: [],
      otlpMetricsPayloads: [],
      canonicalEvents: [],
      driftWarnings: [],
      scrubbedCount: 0,
    },
    hookRecords: [],
    agyResourceSpans: [],
    agyResourceLogs: [],
    scope: { name: "agent-introspection.relay", version: params.relayVersion },
    promptExport: params.promptExport,
  };
  for (const item of params.items) routeRelayItem(item, params.hostId, acc);
  if (acc.hookRecords.length > 0) {
    acc.result.otlpLogsPayloads.push({
      body: buildHookOtlpEnvelope(
        params.hostId,
        params.relayVersion,
        acc.hookRecords,
      ),
      contentType: "application/json",
    });
  }
  if (acc.agyResourceSpans.length > 0) {
    const scrubbed = scrubOtlpTracesJson(
      Buffer.from(
        JSON.stringify({ resourceSpans: acc.agyResourceSpans }),
        "utf8",
      ),
      { hostId: params.hostId, promptExport: params.promptExport },
    );
    acc.result.scrubbedCount += scrubbed.stats.fieldsStripped;
    acc.result.otlpTracesPayloads.push({
      body: scrubbed.body,
      contentType: "application/json",
    });
  }
  if (acc.agyResourceLogs.length > 0) {
    const processed = processIncomingOtlpLogs(
      Buffer.from(
        JSON.stringify({ resourceLogs: acc.agyResourceLogs }),
        "utf8",
      ),
      "application/json",
      { hostId: params.hostId, promptExport: params.promptExport },
    );
    acc.result.scrubbedCount += processed.scrubbedCount;
    acc.result.otlpLogsPayloads.push({
      body: processed.body,
      contentType: "application/json",
    });
    acc.result.canonicalEvents.push(...processed.canonicalEvents);
    acc.result.driftWarnings.push(...processed.driftWarnings);
  }
  return acc.result;
}

function protoAnyToString(val: ProtoAnyValue | undefined): string {
  if (!val) return "";
  if (val.stringValue !== undefined) return val.stringValue;
  if (val.intValue !== undefined) return val.intValue;
  if (val.doubleValue !== undefined) return String(val.doubleValue);
  return val.boolValue !== undefined ? String(val.boolValue) : "";
}

function getProtoAttr(attrs: ProtoKeyValue[], key: string): string {
  const found = attrs.find((kv) => kv.key === key);
  return found ? protoAnyToString(found.value) : "";
}

function upsertProtoAttr(
  attrs: ProtoKeyValue[],
  key: string,
  value: ProtoAnyValue,
): void {
  for (const kv of attrs) {
    if (kv.key === key) {
      kv.value = value;
      return;
    }
  }
  attrs.push({ key, value });
}

function parseJsonStringArray(raw: string): string[] {
  try {
    const parsed = JSON.parse(raw || "[]") as unknown;
    return Array.isArray(parsed)
      ? parsed.filter((x): x is string => typeof x === "string")
      : [];
  } catch {
    return [];
  }
}

function enrichCodexToolResultAttrs(lr: ProtoLogRecord): void {
  const preview = getProtoAttr(lr.attributes, "x.command_preview");
  const hasPrecomputed = Boolean(getProtoAttr(lr.attributes, "x.command_head"));
  if (preview && !hasPrecomputed) {
    const shape = commandShape(preview);
    upsertProtoAttr(lr.attributes, "x.command_head", {
      stringValue: shape.head,
    });
    upsertProtoAttr(lr.attributes, "x.command_sub", { stringValue: shape.sub });
    upsertProtoAttr(lr.attributes, "x.verification_kinds", {
      stringValue: JSON.stringify(shape.verification_kinds),
    });
    upsertProtoAttr(lr.attributes, "x.gate_bypass", {
      stringValue: String(detectGateBypass(preview, shape.head)),
    });
    upsertProtoAttr(lr.attributes, "x.gate_run", {
      doubleValue: shape.gate_run,
    });
    upsertProtoAttr(lr.attributes, "x.segments", {
      doubleValue: shape.segments,
    });
  }
  if (getProtoAttr(lr.attributes, "x.exposure_kinds")) {
    const rawSeg = Number(getProtoAttr(lr.attributes, "x.segments"));
    const tier = classifyExposureTier({
      targets: parseJsonStringArray(getProtoAttr(lr.attributes, "x.targets")),
      snippet: getProtoAttr(lr.attributes, "x.exposure_snippet"),
      commandHead: getProtoAttr(lr.attributes, "x.command_head"),
      commandSub: getProtoAttr(lr.attributes, "x.command_sub"),
      ...(Number.isFinite(rawSeg) && rawSeg > 0
        ? { segmentCount: rawSeg }
        : {}),
    });
    upsertProtoAttr(lr.attributes, "x.exposure_tier", { stringValue: tier });
  }
  lr.attributes = lr.attributes.filter((kv) => kv.key !== "x.command_preview");
}

function flattenProtoAttrs(
  attrs: ProtoKeyValue[],
): Record<string, string | number | boolean> {
  const flat: Record<string, string | number | boolean> = {};
  for (const kv of attrs) {
    if (kv.value?.stringValue !== undefined)
      flat[kv.key] = kv.value.stringValue;
    else if (kv.value?.doubleValue !== undefined)
      flat[kv.key] = kv.value.doubleValue;
    else if (kv.value?.intValue !== undefined)
      flat[kv.key] = Number(kv.value.intValue);
    else if (kv.value?.boolValue !== undefined)
      flat[kv.key] = kv.value.boolValue;
  }
  return flat;
}

function nanosToIso(nanos: bigint | string | number | undefined): string {
  try {
    if (nanos === undefined || nanos === null || nanos === "") {
      return new Date().toISOString();
    }
    const big =
      typeof nanos === "bigint"
        ? nanos
        : BigInt(typeof nanos === "number" ? Math.trunc(nanos) : nanos);
    if (big <= 0n) return new Date().toISOString();
    const ms = Number(big / 1_000_000n);
    const d = new Date(ms);
    return Number.isNaN(d.getTime())
      ? new Date().toISOString()
      : d.toISOString();
  } catch {
    return new Date().toISOString();
  }
}

function protoLogTimestamp(lr: ProtoLogRecord): string {
  let observed: bigint | undefined;
  for (const f of lr.unknown) {
    if (f.wireType !== 1 || f.raw.length !== 8) continue;
    if (f.fieldNumber === 1) {
      const ns = f.raw.readBigUInt64LE(0);
      if (ns > 0n) return nanosToIso(ns);
    } else if (f.fieldNumber === 11 && observed === undefined) {
      const ns = f.raw.readBigUInt64LE(0);
      if (ns > 0n) observed = ns;
    }
  }
  return nanosToIso(observed);
}

function jsonLogTimestamp(lr: Record<string, unknown>): string {
  const raw = lr["timeUnixNano"] ?? lr["observedTimeUnixNano"];
  if (typeof raw === "string" || typeof raw === "number") {
    return nanosToIso(raw);
  }
  return new Date().toISOString();
}

const CLAUDE_API_EVENTS = new Set([
  "api_request",
  "api_error",
  "api_retries_exhausted",
  "claude_code.api_request",
  "claude_code.api_error",
  "claude_code.api_retries_exhausted",
]);

function isClaudeApiEvent(eventName: string, canonicalSvc: string): boolean {
  if (eventName.startsWith("claude_code.api_")) {
    return CLAUDE_API_EVENTS.has(eventName);
  }
  return (
    CLAUDE_API_EVENTS.has(eventName) &&
    canonicalSvc.toLowerCase().includes("claude")
  );
}

function enrichHookOtlpBody(
  lr: ProtoLogRecord,
  hostId: string,
  promptExport: boolean,
): { canonical: CanonicalEvent[]; driftWarnings: string[] } {
  const raw = lr.body?.stringValue;
  if (typeof raw !== "string") return { canonical: [], driftWarnings: [] };
  const parsed = JSON.parse(raw) as Record<string, unknown>;
  const { enriched, canonical, driftWarnings } = enrichHookRecord(
    parsed,
    hostId,
    promptExport,
  );
  lr.body = { stringValue: JSON.stringify(enriched) };
  return { canonical, driftWarnings };
}

function isClaudeToolResultEvent(
  eventName: string,
  canonicalSvc: string,
): boolean {
  return (
    eventName === "claude_code.tool_result" ||
    (canonicalSvc === "claude-code" && eventName === "tool_result")
  );
}

function isClaudeToolDecisionEvent(
  eventName: string,
  canonicalSvc: string,
): boolean {
  return (
    eventName === "claude_code.tool_decision" ||
    (canonicalSvc === "claude-code" && eventName === "tool_decision")
  );
}

function enrichCallEventFromHook(ev: CanonicalEvent): CanonicalEvent {
  if (
    (ev.event_type !== "tool_result" && ev.event_type !== "approval") ||
    !ev.call_id
  ) {
    return ev;
  }
  const hit = toolCallCorrelations.get(`${ev.harness}\0${ev.call_id}`);
  if (!hit) return ev;
  return {
    ...ev,
    session_id: ev.session_id || hit.sessionId,
    root_session_id: ev.root_session_id || hit.sessionId,
    workdir: ev.workdir || hit.workdir,
    tool_name: ev.tool_name || hit.toolName,
  };
}

function dispatchNativeLog(
  input: {
    harness: string;
    ts: string;
    eventName: string;
    attrs: Record<string, string | number | boolean>;
  },
  ctx: NormalizerContext,
): { canonical: CanonicalEvent[]; driftWarnings: string[] } {
  if (input.harness.startsWith("codex")) {
    const res = codexOtlpNormalizer.normalize(input, ctx);
    return {
      canonical: correlateCodexLlmDurations(res.events),
      driftWarnings: res.driftWarnings,
    };
  }
  if (isClaudeApiEvent(input.eventName, input.harness)) {
    const res = normalizeClaudeApiLog(input, ctx);
    return {
      canonical: correlateClaudeApiLog(res.events, input.attrs),
      driftWarnings: res.driftWarnings,
    };
  }
  if (isClaudeToolResultEvent(input.eventName, input.harness)) {
    const res = normalizeClaudeToolResultLog(input, ctx);
    return {
      canonical: correlateNativeToolResults(res.events),
      driftWarnings: res.driftWarnings,
    };
  }
  if (isClaudeToolDecisionEvent(input.eventName, input.harness)) {
    const res = normalizeClaudeToolDecisionLog(input, ctx);
    return {
      canonical: res.events.map(enrichCallEventFromHook),
      driftWarnings: res.driftWarnings,
    };
  }
  const promptRes = normalizeNativeUserPromptLog(input, ctx);
  return {
    canonical: promptRes.events,
    driftWarnings: promptRes.driftWarnings,
  };
}

function enrichCodexProtoLog(params: {
  lr: ProtoLogRecord;
  serviceName: string;
  hostId: string;
  promptExport: boolean;
  eventTs?: string;
}): { canonical: CanonicalEvent[]; driftWarnings: string[] } {
  const { lr, hostId, promptExport, eventTs } = params;
  const canonicalSvc = canonicalServiceName(params.serviceName);
  const eventName =
    getProtoAttr(lr.attributes, "event.name") || lr.eventName || "";
  if (eventName === "agent_introspection.hook_event") {
    return enrichHookOtlpBody(lr, hostId, promptExport);
  }
  if (eventName === "codex.tool_result") enrichCodexToolResultAttrs(lr);
  return dispatchNativeLog(
    {
      harness: canonicalSvc,
      ts: eventTs || protoLogTimestamp(lr),
      eventName,
      attrs: flattenProtoAttrs(lr.attributes),
    },
    {
      hostId,
      harnessVersion: "unknown",
      sourceMode: "relay_proxy",
      promptExport,
    },
  );
}

function enrichProtoLogRequest(
  scrubbedBody: Buffer,
  defaultHostId: string,
  promptExport: boolean,
): {
  body: Buffer;
  canonicalEvents: CanonicalEvent[];
  driftWarnings: string[];
} {
  const req = decodeExportLogsRequest(scrubbedBody);
  const canonicalEvents: CanonicalEvent[] = [];
  const driftWarnings: string[] = [];
  for (const rl of req.resourceLogs) {
    const resAttrs = rl.resource?.attributes ?? [];
    const svc = getProtoAttr(resAttrs, "service.name");
    const host = normHost(getProtoAttr(resAttrs, "host.name") || defaultHostId);
    for (const sl of rl.scopeLogs) {
      for (const lr of sl.logRecords) {
        const res = enrichCodexProtoLog({
          lr,
          serviceName: svc,
          hostId: host,
          promptExport,
        });
        canonicalEvents.push(...res.canonical);
        driftWarnings.push(...res.driftWarnings);
      }
    }
  }
  return {
    body: encodeExportLogsRequest(req),
    canonicalEvents,
    driftWarnings,
  };
}

function enrichJsonLogEntry(params: {
  lr: Record<string, unknown>;
  svc: string;
  host: string;
  promptExport: boolean;
  canonicalEvents: CanonicalEvent[];
  driftWarnings: string[];
}): void {
  const { lr, svc, host, promptExport, canonicalEvents, driftWarnings } =
    params;
  const protoRec: ProtoLogRecord = {
    attributes: Array.isArray(lr["attributes"])
      ? (lr["attributes"] as ProtoKeyValue[])
      : [],
    unknown: [],
    ...(lr["body"] && typeof lr["body"] === "object"
      ? { body: { ...(lr["body"] as ProtoAnyValue) } }
      : {}),
    ...(typeof lr["eventName"] === "string"
      ? { eventName: lr["eventName"] }
      : {}),
  };
  const res = enrichCodexProtoLog({
    lr: protoRec,
    serviceName: svc,
    hostId: host,
    promptExport,
    eventTs: jsonLogTimestamp(lr),
  });
  lr["attributes"] = protoRec.attributes;
  if (protoRec.body) lr["body"] = protoRec.body;
  canonicalEvents.push(...res.canonical);
  driftWarnings.push(...res.driftWarnings);
}

function enrichJsonResourceLogs(params: {
  rl: Record<string, unknown>;
  defaultHostId: string;
  promptExport: boolean;
  canonicalEvents: CanonicalEvent[];
  driftWarnings: string[];
}): void {
  const { rl, defaultHostId, promptExport, canonicalEvents, driftWarnings } =
    params;
  const resObj = rl["resource"] as Record<string, unknown> | undefined;
  const resAttrs = Array.isArray(resObj?.["attributes"])
    ? (resObj["attributes"] as ProtoKeyValue[])
    : [];
  const svc = getProtoAttr(resAttrs, "service.name");
  const host = getProtoAttr(resAttrs, "host.name") || defaultHostId;
  const scopeLogs = Array.isArray(rl["scopeLogs"])
    ? (rl["scopeLogs"] as Array<Record<string, unknown>>)
    : [];
  for (const sl of scopeLogs) {
    const records = Array.isArray(sl?.["logRecords"])
      ? (sl["logRecords"] as Array<Record<string, unknown>>)
      : [];
    for (const lr of records) {
      enrichJsonLogEntry({
        lr,
        svc,
        host,
        promptExport,
        canonicalEvents,
        driftWarnings,
      });
    }
  }
}

function enrichJsonLogRequest(
  scrubbedBody: Buffer,
  defaultHostId: string,
  promptExport: boolean,
): {
  body: Buffer;
  canonicalEvents: CanonicalEvent[];
  driftWarnings: string[];
} {
  const doc = JSON.parse(scrubbedBody.toString("utf8")) as Record<
    string,
    unknown
  >;
  const canonicalEvents: CanonicalEvent[] = [];
  const driftWarnings: string[] = [];
  const resourceLogs = Array.isArray(doc["resourceLogs"])
    ? (doc["resourceLogs"] as Array<Record<string, unknown>>)
    : [];
  for (const rl of resourceLogs) {
    enrichJsonResourceLogs({
      rl,
      defaultHostId,
      promptExport,
      canonicalEvents,
      driftWarnings,
    });
  }
  return {
    body: Buffer.from(JSON.stringify(doc), "utf8"),
    canonicalEvents,
    driftWarnings,
  };
}

export function processIncomingOtlpLogs(
  payload: Buffer,
  contentType: string,
  options: { hostId: string; promptExport: boolean },
): {
  body: Buffer;
  canonicalEvents: CanonicalEvent[];
  driftWarnings: string[];
  scrubbedCount: number;
} {
  const isProto = contentType.toLowerCase().includes("protobuf");
  const scrubbed = isProto
    ? scrubOtlpLogsProtobuf(payload, options)
    : scrubOtlpLogsJson(payload, options);
  const enriched = isProto
    ? enrichProtoLogRequest(scrubbed.body, options.hostId, options.promptExport)
    : enrichJsonLogRequest(scrubbed.body, options.hostId, options.promptExport);
  return {
    ...enriched,
    scrubbedCount: scrubbed.stats.fieldsStripped,
  };
}

function protoSpanTiming(span: ProtoSpan): {
  ts: string;
  durationMs: number;
} {
  let startNs = 0n;
  let endNs = 0n;
  for (const f of span.unknown) {
    if (f.wireType !== 1 || f.raw.length !== 8) continue;
    if (f.fieldNumber === 7) startNs = f.raw.readBigUInt64LE(0);
    else if (f.fieldNumber === 8) endNs = f.raw.readBigUInt64LE(0);
  }
  const durationMs = endNs > startNs ? Number(endNs - startNs) / 1_000_000 : 0;
  return { ts: nanosToIso(startNs > 0n ? startNs : undefined), durationMs };
}

function protoSpanStatusError(span: ProtoSpan): string {
  if (span.status?.message) return span.status.message;
  for (const f of span.status?.unknown ?? []) {
    if (f.fieldNumber === 3 && f.wireType === 0 && f.raw[0] === 2) {
      return "error";
    }
  }
  return "";
}

function protoSpanHasParent(span: ProtoSpan): boolean {
  return span.unknown.some(
    (f) => f.fieldNumber === 4 && f.wireType === 2 && f.raw.length > 0,
  );
}

function appendSpanSafetyEvents(
  canonical: CanonicalEvent[],
  nativeInput: {
    harness: string;
    name: string;
    ts: string;
    durationMs: number;
    statusError: string;
    hasParent: boolean;
    attrs: Record<string, string | number | boolean>;
  },
  ctx: {
    hostId: string;
    harnessVersion: string;
    sourceMode: "relay_proxy";
    promptExport: boolean;
  },
): CanonicalEvent[] {
  if (canonical.some((e) => e.event_type === "safety_event")) return canonical;
  const safety = normalizeSpanSafetyEvents(nativeInput, ctx);
  return safety.length > 0 ? [...canonical, ...safety] : canonical;
}

function normalizeSpanByService(params: {
  svc: string;
  name: string;
  ts: string;
  durationMs: number;
  statusError: string;
  hasParent: boolean;
  attrs: Record<string, string | number | boolean>;
  host: string;
}): { canonical: CanonicalEvent[]; drift: string[] } {
  const ctx = {
    hostId: params.host,
    harnessVersion: "unknown",
    sourceMode: "relay_proxy" as const,
    promptExport: false,
  };
  const canonicalSvc = canonicalServiceName(params.svc);
  const nativeInput = {
    harness: canonicalSvc,
    name: params.name,
    ts: params.ts,
    durationMs: params.durationMs,
    statusError: params.statusError,
    hasParent: params.hasParent,
    attrs: params.attrs,
  };
  if (canonicalSvc === "antigravity-cli" || canonicalSvc === "agy") {
    const agyRes = agyNormalizer.normalize(
      {
        name: params.name,
        ts: params.ts,
        durationMs: params.durationMs,
        attrs: params.attrs,
      },
      ctx,
    );
    return {
      canonical: appendSpanSafetyEvents(agyRes.events, nativeInput, ctx),
      drift: agyRes.driftWarnings,
    };
  }
  if (canonicalSvc.startsWith("codex") && params.name === "handle_responses") {
    const codexUpdates = correlateCodexSpanDuration(
      canonicalSvc,
      params.attrs,
      params.durationMs,
    );
    return {
      canonical: appendSpanSafetyEvents(codexUpdates, nativeInput, ctx),
      drift: [],
    };
  }
  const turnRes = normalizeNativeTurnSpan(nativeInput, ctx);
  if (turnRes.events.length > 0) {
    return {
      canonical: appendSpanSafetyEvents(
        correlateClaudeTurnSpan(turnRes.events),
        nativeInput,
        ctx,
      ),
      drift: turnRes.driftWarnings,
    };
  }
  const claudeLlmRes = normalizeClaudeLlmSpan(nativeInput, ctx);
  if (claudeLlmRes.events.length > 0) {
    return {
      canonical: appendSpanSafetyEvents(
        correlateClaudeLlmSpan(claudeLlmRes.events, params.attrs),
        nativeInput,
        ctx,
      ),
      drift: claudeLlmRes.driftWarnings,
    };
  }
  const toolRes = normalizeNativeToolSpan(nativeInput, ctx);
  if (toolRes.events.length > 0) {
    return {
      canonical: appendSpanSafetyEvents(
        correlateNativeToolResults(toolRes.events),
        nativeInput,
        ctx,
      ),
      drift: toolRes.driftWarnings,
    };
  }
  const res = normalizeNativeModelSpan(nativeInput, ctx);
  return {
    canonical: appendSpanSafetyEvents(res.events, nativeInput, ctx),
    drift: res.driftWarnings,
  };
}

const SPAN_PREVIEW_KEYS = new Set([
  "agy.command.preview",
  "x.command_preview",
  "command_preview",
]);

function enrichProtoSpanExposureTier(attrs: ProtoKeyValue[]): void {
  if (!getProtoAttr(attrs, "x.exposure_kinds")) return;
  const rawSeg = Number(
    getProtoAttr(attrs, "x.segments") ||
      getProtoAttr(attrs, "agy.command.segments"),
  );
  const tier = classifyExposureTier({
    targets: parseJsonStringArray(
      getProtoAttr(attrs, "x.targets") ||
        getProtoAttr(attrs, "agy.targets") ||
        getProtoAttr(attrs, "agy.tool.targets"),
    ),
    snippet: getProtoAttr(attrs, "x.exposure_snippet"),
    commandHead:
      getProtoAttr(attrs, "x.command_head") ||
      getProtoAttr(attrs, "agy.command.head"),
    commandSub:
      getProtoAttr(attrs, "x.command_sub") ||
      getProtoAttr(attrs, "agy.command.sub"),
    ...(Number.isFinite(rawSeg) && rawSeg > 0 ? { segmentCount: rawSeg } : {}),
  });
  upsertProtoAttr(attrs, "x.exposure_tier", { stringValue: tier });
}

function enrichAndStripProtoSpanPreviews(sp: ProtoSpan): void {
  const preview =
    getProtoAttr(sp.attributes, "agy.command.preview") ||
    getProtoAttr(sp.attributes, "x.command_preview") ||
    getProtoAttr(sp.attributes, "command_preview");
  if (preview && !getProtoAttr(sp.attributes, "agy.command.head")) {
    const shape = commandShape(preview);
    if (shape.head) {
      upsertProtoAttr(sp.attributes, "agy.command.head", {
        stringValue: shape.head,
      });
    }
    if (shape.sub) {
      upsertProtoAttr(sp.attributes, "agy.command.sub", {
        stringValue: shape.sub,
      });
    }
    upsertProtoAttr(sp.attributes, "agy.command.segments", {
      intValue: String(shape.segments),
    });
    upsertProtoAttr(sp.attributes, "agy.command.gate_bypass", {
      boolValue: detectGateBypass(preview, shape.head) === 1,
    });
    upsertProtoAttr(sp.attributes, "agy.command.gate_run", {
      boolValue: shape.gate_run === 1,
    });
    upsertProtoAttr(sp.attributes, "agy.command.verification_kinds", {
      stringValue: JSON.stringify(shape.verification_kinds),
    });
  }
  enrichProtoSpanExposureTier(sp.attributes);
  sp.attributes = sp.attributes.filter((kv) => !SPAN_PREVIEW_KEYS.has(kv.key));
}

function firstMapString(
  map: Record<string, string | number | boolean>,
  keys: readonly string[],
): string {
  for (const key of keys) {
    const val = map[key];
    if (typeof val === "string" && val) return val;
  }
  return "";
}

function enrichJsonSpanExposureTier(
  rawAttrs: Array<Record<string, unknown>>,
  map: Record<string, string | number | boolean>,
): void {
  if (!firstMapString(map, ["x.exposure_kinds"])) return;
  const rawSeg = Number(map["x.segments"] ?? map["agy.command.segments"] ?? 0);
  const tier = classifyExposureTier({
    targets: parseJsonStringArray(
      firstMapString(map, ["x.targets", "agy.targets", "agy.tool.targets"]),
    ),
    snippet: firstMapString(map, ["x.exposure_snippet"]),
    commandHead: firstMapString(map, ["x.command_head", "agy.command.head"]),
    commandSub: firstMapString(map, ["x.command_sub", "agy.command.sub"]),
    ...(Number.isFinite(rawSeg) && rawSeg > 0 ? { segmentCount: rawSeg } : {}),
  });
  upsertJsonAttr(rawAttrs, "x.exposure_tier", { stringValue: tier });
}

function enrichAndStripJsonSpanPreviews(sp: Record<string, unknown>): void {
  if (!Array.isArray(sp["attributes"])) return;
  const rawAttrs = sp["attributes"] as Array<Record<string, unknown>>;
  const map = kvListToMap(rawAttrs);
  const preview = firstMapString(map, [
    "agy.command.preview",
    "x.command_preview",
    "command_preview",
  ]);
  applyAgyCommandShape(rawAttrs, preview);
  enrichJsonSpanExposureTier(rawAttrs, map);
  sp["attributes"] = rawAttrs.filter(
    (kv) => !SPAN_PREVIEW_KEYS.has(String(kv["key"] ?? "")),
  );
}

function extractCanonicalProtoSpan(
  sp: ProtoSpan,
  svc: string,
  host: string,
): { canonical: CanonicalEvent[]; drift: string[] } {
  enrichAndStripProtoSpanPreviews(sp);
  const timing = protoSpanTiming(sp);
  return normalizeSpanByService({
    svc,
    name: sp.name ?? "",
    ts: timing.ts,
    durationMs: timing.durationMs,
    statusError: protoSpanStatusError(sp),
    hasParent: protoSpanHasParent(sp),
    attrs: flattenProtoAttrs(sp.attributes),
    host,
  });
}

function extractCanonicalProtoTraces(
  scrubbedBody: Buffer,
  defaultHostId: string,
): {
  body: Buffer;
  canonicalEvents: CanonicalEvent[];
  driftWarnings: string[];
} {
  const req = decodeExportTracesRequest(scrubbedBody);
  const canonicalEvents: CanonicalEvent[] = [];
  const driftWarnings: string[] = [];
  for (const rs of req.resourceSpans) {
    const resAttrs = rs.resource?.attributes ?? [];
    const svc = getProtoAttr(resAttrs, "service.name") || "unknown";
    const host = normHost(getProtoAttr(resAttrs, "host.name") || defaultHostId);
    for (const ss of rs.scopeSpans) {
      for (const sp of ss.spans) {
        const res = extractCanonicalProtoSpan(sp, svc, host);
        canonicalEvents.push(...res.canonical);
        driftWarnings.push(...res.drift);
      }
    }
  }
  return {
    body: encodeExportTracesRequest(req),
    canonicalEvents,
    driftWarnings,
  };
}

function parseJsonNano(raw: unknown): bigint {
  if (typeof raw !== "string" && typeof raw !== "number") return 0n;
  try {
    return typeof raw === "number" ? BigInt(Math.trunc(raw)) : BigInt(raw);
  } catch {
    return 0n;
  }
}

function jsonSpanStatusError(st: Record<string, unknown> | undefined): string {
  if (!st) return "";
  if (typeof st["message"] === "string" && st["message"]) return st["message"];
  const code = st["code"];
  if (code === 2 || code === "STATUS_CODE_ERROR" || code === "ERROR") {
    return "error";
  }
  return "";
}

function extractCanonicalJsonSpan(
  sp: Record<string, unknown>,
  svc: string,
  host: string,
): { canonical: CanonicalEvent[]; drift: string[] } {
  enrichAndStripJsonSpanPreviews(sp);
  const startNs = parseJsonNano(sp["startTimeUnixNano"]);
  const endNs = parseJsonNano(sp["endTimeUnixNano"]);
  const durationMs = endNs > startNs ? Number(endNs - startNs) / 1_000_000 : 0;
  const st = sp["status"] as Record<string, unknown> | undefined;
  return normalizeSpanByService({
    svc,
    name: String(sp["name"] ?? ""),
    ts: nanosToIso(startNs > 0n ? startNs : undefined),
    durationMs,
    statusError: jsonSpanStatusError(st),
    hasParent: Boolean(
      typeof sp["parentSpanId"] === "string" && sp["parentSpanId"].trim(),
    ),
    attrs: kvListToMap(sp["attributes"]),
    host,
  });
}

function collectJsonResourceSpans(
  rs: Record<string, unknown>,
  defaultHostId: string,
  canonicalEvents: CanonicalEvent[],
  driftWarnings: string[],
): void {
  const resObj = rs["resource"] as Record<string, unknown> | undefined;
  const resMap = kvListToMap(resObj?.["attributes"]);
  const svc = String(resMap["service.name"] ?? "unknown");
  const host = normHost(String(resMap["host.name"] ?? "") || defaultHostId);
  const scopeSpans = Array.isArray(rs["scopeSpans"])
    ? (rs["scopeSpans"] as Array<Record<string, unknown>>)
    : [];
  for (const ss of scopeSpans) {
    const spans = Array.isArray(ss?.["spans"])
      ? (ss["spans"] as Array<Record<string, unknown>>)
      : [];
    for (const sp of spans) {
      const res = extractCanonicalJsonSpan(sp, svc, host);
      canonicalEvents.push(...res.canonical);
      driftWarnings.push(...res.drift);
    }
  }
}

function extractCanonicalJsonTraces(
  scrubbedBody: Buffer,
  defaultHostId: string,
): {
  body: Buffer;
  canonicalEvents: CanonicalEvent[];
  driftWarnings: string[];
} {
  const doc = JSON.parse(scrubbedBody.toString("utf8")) as Record<
    string,
    unknown
  >;
  const canonicalEvents: CanonicalEvent[] = [];
  const driftWarnings: string[] = [];
  const resourceSpans = Array.isArray(doc["resourceSpans"])
    ? (doc["resourceSpans"] as Array<Record<string, unknown>>)
    : [];
  for (const rs of resourceSpans) {
    collectJsonResourceSpans(rs, defaultHostId, canonicalEvents, driftWarnings);
  }
  return {
    body: Buffer.from(JSON.stringify(doc), "utf8"),
    canonicalEvents,
    driftWarnings,
  };
}

export function processIncomingOtlpTraces(
  payload: Buffer,
  contentType: string,
  options: { hostId: string; promptExport: boolean },
): {
  body: Buffer;
  canonicalEvents: CanonicalEvent[];
  driftWarnings: string[];
  scrubbedCount: number;
} {
  const isProto = contentType.toLowerCase().includes("protobuf");
  const scrubbed = isProto
    ? scrubOtlpTracesProtobuf(payload, options)
    : scrubOtlpTracesJson(payload, options);
  const extracted = isProto
    ? extractCanonicalProtoTraces(scrubbed.body, options.hostId)
    : extractCanonicalJsonTraces(scrubbed.body, options.hostId);
  return {
    body: extracted.body,
    canonicalEvents: extracted.canonicalEvents,
    driftWarnings: extracted.driftWarnings,
    scrubbedCount: scrubbed.stats.fieldsStripped,
  };
}

export function processIncomingOtlpMetrics(
  payload: Buffer,
  contentType: string,
  options: { hostId: string; promptExport: boolean },
): {
  body: Buffer;
  scrubbedCount: number;
} {
  const isProto = contentType.toLowerCase().includes("protobuf");
  const scrubbed = isProto
    ? scrubOtlpMetricsProtobuf(payload, options)
    : scrubOtlpMetricsJson(payload, options);
  return {
    body: scrubbed.body,
    scrubbedCount: scrubbed.stats.fieldsStripped,
  };
}

export function redactErrorHeader(value: string): string {
  return redactHomePaths(redactCoreSecrets(value, true)).slice(0, 120);
}
