import {
  NOT_SUPPORTED,
  type CanonicalEvent,
  type LlmCallEvent,
} from "../protocol/canonical";
import { computeCanonicalEventId } from "./enrich-common";

interface ClaudeLlmCandidate {
  event: LlmCallEvent;
  requestId: string;
  explicitAttempt: boolean;
  tsMs: number;
}

const MAX_TOOL_CORRELATIONS = 2000;
const CLAUDE_CORR_WINDOW_MS = 60_000;
const CLAUDE_MAX_BUCKET_ITEMS = 64;
const claudeLlmSpanCache = new Map<string, ClaudeLlmCandidate[]>();
const claudeApiLogCache = new Map<string, ClaudeLlmCandidate[]>();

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
    ttft_ms:
      spanEv.ttft_ms !== NOT_SUPPORTED && spanEv.ttft_ms !== null
        ? spanEv.ttft_ms
        : logEv.ttft_ms,
    duration_ms:
      typeof logEv.duration_ms === "number" && logEv.duration_ms > 0
        ? logEv.duration_ms
        : spanEv.duration_ms,
    attempt: Math.max(spanEv.attempt, logEv.attempt),
    outcome: failed ? "failed" : logEv.outcome,
    error_class: logEv.error_class || spanEv.error_class,
  };
}

export function correlateClaudeLlmSpan(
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

export function correlateClaudeApiLog(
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
