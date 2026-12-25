import type {
  CanonicalEvent,
  LlmCallEvent,
  ToolResultEvent,
} from "../protocol/canonical";
import { computeCanonicalEventId, putBounded } from "./enrich-common";

export {
  correlateClaudeApiLog,
  correlateClaudeLlmSpan,
} from "./enrich-corr-claude";
export {
  correlateClaudeTurnHook,
  correlateClaudeTurnSpan,
} from "./enrich-corr-claude-turn";

interface HookToolCorrelation {
  sessionId: string;
  workdir: string;
  toolName: string;
}

const MAX_TOOL_CORRELATIONS = 2000;
const MAX_BUCKET_ITEMS = 64;
const toolCallCorrelations = new Map<string, HookToolCorrelation>();
const hookToolFailureCache = new Map<string, ToolResultEvent>();
const nativeToolFailureCache = new Map<string, ToolResultEvent>();
const codexSpanDurations = new Map<string, number[]>();
const codexLlmLogCache = new Map<string, LlmCallEvent[]>();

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
  if (list.length > MAX_BUCKET_ITEMS) list.shift();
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

export function correlateCodexSpanDuration(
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

export function correlateCodexLlmDurations(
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

export function correlateHookToolFailures(
  events: CanonicalEvent[],
): CanonicalEvent[] {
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

export function rememberToolCallCorrelation(events: CanonicalEvent[]): void {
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

export function enrichCallEventFromHook(ev: CanonicalEvent): CanonicalEvent {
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

export function correlateNativeToolResults(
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
