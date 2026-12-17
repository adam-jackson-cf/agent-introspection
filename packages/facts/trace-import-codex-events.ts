/**
 * Codex rollout session/turn state and event_msg / token_count handlers.
 *
 * Parity helpers extracted from `src/agent_introspection/facts/trace_import_codex.py`.
 */

import {
  asRecord,
  buildLogRow,
  buildSpanRow,
  makeLogId,
  makeSpanId,
  makeTraceId,
  nonNegFloat,
  parseTimestampNs,
  strOrEmpty,
  tsInWindow,
  type ParseOptions,
  type ParsedSession,
} from "./trace-import-rows";
import { attachExposureStrings, detectExposure } from "./trace-import-sanitize";

export const CODEX_HARNESS_GROUP = "codex";
const HEX32_PREFIX_RE = /^[0-9a-fA-F]{32}/;

export interface TurnRecord {
  readonly index: number;
  readonly turnId: string;
  readonly traceId: string;
  readonly startTsNs: bigint;
  endTsNs: bigint;
  model: string;
  effort: string;
  workdir: string;
  outputTokens: number;
  reasoningTokens: number;
  durationMs: number | null;
  ttftMs: number | null;
}

export interface UsageEvent {
  readonly tsNs: bigint;
  readonly prevTsNs: bigint;
  readonly turnId: string;
  readonly traceId: string;
  readonly model: string;
  readonly effort: string;
  readonly inputTokens: number;
  readonly cachedTokens: number;
  readonly outputTokens: number;
  readonly reasoningTokens: number;
  readonly key: string;
}

export interface PendingCall {
  readonly callId: string;
  readonly toolName: string;
  readonly rawArgs: string;
  readonly tsNs: bigint;
  readonly traceId: string;
  readonly workdir: string;
}

export interface CodexCtx {
  sessionId: string;
  readonly options: ParseOptions;
  readonly parsed: ParsedSession;
  harness: string;
  workdir: string;
  version: string;
  model: string;
  effort: string;
  turnCounter: number;
  currentTurn: TurnRecord | null;
  readonly turns: TurnRecord[];
  readonly turnsById: Map<string, TurnRecord>;
  readonly explicitUsage: UsageEvent[];
  readonly fallbackUsage: UsageEvent[];
  readonly seenFallbackTotals: Set<string>;
  readonly pendingCalls: Map<string, PendingCall>;
  explicitPrevTsNs: bigint | null;
  fallbackPrevTsNs: bigint | null;
}

export function ensureCodexTurn(
  ctx: CodexCtx,
  turnId: string,
  tsNs: bigint,
  traceHint = "",
): TurnRecord {
  const existing = turnId ? ctx.turnsById.get(turnId) : undefined;
  if (existing !== undefined) {
    if (tsNs > existing.endTsNs) existing.endTsNs = tsNs;
    return existing;
  }
  if (!turnId && ctx.currentTurn !== null) {
    if (tsNs > ctx.currentTurn.endTsNs) ctx.currentTurn.endTsNs = tsNs;
    return ctx.currentTurn;
  }
  ctx.turnCounter += 1;
  const tid = turnId || `turn-${ctx.turnCounter}`;
  const traceId = HEX32_PREFIX_RE.test(traceHint)
    ? traceHint.slice(0, 32).toLowerCase()
    : makeTraceId(ctx.harness, ctx.sessionId, `turn:${ctx.turnCounter}:${tid}`);
  const turn: TurnRecord = {
    index: ctx.turnCounter,
    turnId: tid,
    traceId,
    startTsNs: tsNs,
    endTsNs: tsNs,
    model: ctx.model,
    effort: ctx.effort,
    workdir: ctx.workdir,
    outputTokens: 0,
    reasoningTokens: 0,
    durationMs: null,
    ttftMs: null,
  };
  ctx.turns.push(turn);
  ctx.turnsById.set(tid, turn);
  ctx.currentTurn = turn;
  return turn;
}

export function markCodexBoundary(ctx: CodexCtx, tsNs: bigint): void {
  ctx.explicitPrevTsNs = tsNs;
  ctx.fallbackPrevTsNs = tsNs;
}

export function buildCodexUsage(
  ctx: CodexCtx,
  usage: Readonly<Record<string, unknown>>,
  tsNs: bigint,
  turnId: string,
  keyPrev: readonly [string, bigint | null],
): UsageEvent | null {
  const inp = nonNegFloat(usage["input_tokens"]);
  const out = nonNegFloat(usage["output_tokens"]);
  if (inp <= 0 && out <= 0) return null;
  const turn = ensureCodexTurn(ctx, turnId, tsNs);
  const model = turn.model || ctx.model;
  if (!model || model === "codex-auto-review") return null;
  const [key, prevTsNs] = keyPrev;
  return {
    tsNs,
    prevTsNs: prevTsNs ?? turn.startTsNs,
    turnId: turn.turnId,
    traceId: turn.traceId,
    model,
    effort: turn.effort || ctx.effort,
    inputTokens: inp,
    cachedTokens: nonNegFloat(usage["cached_input_tokens"]),
    outputTokens: out,
    reasoningTokens: nonNegFloat(usage["reasoning_output_tokens"]),
    key,
  };
}

function handleTokenCount(
  ctx: CodexCtx,
  payload: Readonly<Record<string, unknown>>,
  tsNs: bigint,
  turnId: string,
): void {
  const info = asRecord(payload["info"]);
  const lastU = info !== null ? asRecord(info["last_token_usage"]) : null;
  if (info === null || lastU === null) return;
  const totU = asRecord(info["total_token_usage"]);
  const totKey =
    totU !== null
      ? `${Math.trunc(nonNegFloat(totU["input_tokens"]))}:${Math.trunc(nonNegFloat(totU["output_tokens"]))}:${Math.trunc(nonNegFloat(totU["total_tokens"]))}`
      : `0:0:${ctx.fallbackUsage.length}`;
  if (totU !== null && ctx.seenFallbackTotals.has(totKey)) return;
  ctx.seenFallbackTotals.add(totKey);
  const key = `tc:${ctx.fallbackUsage.length}:${tsNs}`;
  const ev = buildCodexUsage(ctx, lastU, tsNs, turnId, [
    key,
    ctx.fallbackPrevTsNs,
  ]);
  if (ev !== null) {
    ctx.fallbackUsage.push(ev);
    ctx.fallbackPrevTsNs = tsNs;
  }
}

function emitTurnAborted(ctx: CodexCtx, turn: TurnRecord, tsNs: bigint): void {
  if (tsNs > turn.endTsNs) turn.endTsNs = tsNs;
  if (!tsInWindow(tsNs, ctx.options)) return;
  ctx.parsed.spans.push(
    buildSpanRow({
      harness: ctx.harness,
      tsNs,
      traceId: turn.traceId,
      spanId: makeSpanId(ctx.harness, ctx.sessionId, `int:${turn.turnId}`),
      parentSpanId: "",
      name: "turn/interrupt",
      durationNs: 0n,
      attrsString: {
        "turn.id": turn.turnId,
        "thread.id": ctx.sessionId,
        "x.host_name": ctx.options.hostName,
      },
    }),
  );
}

function emitUserPrompt(
  ctx: CodexCtx,
  turn: TurnRecord,
  text: string,
  tsNs: bigint,
): void {
  if (!tsInWindow(tsNs, ctx.options)) return;
  const lStr: Record<string, string> = {
    "conversation.id": ctx.sessionId,
    "x.prompt_redacted": "1",
    prompt_status: "REDACTED",
    "x.host_name": ctx.options.hostName,
  };
  attachExposureStrings(lStr, detectExposure(text, "prompt"), "x.");
  ctx.parsed.logs.push(
    buildLogRow({
      harness: ctx.harness,
      tsNs,
      logId: makeLogId(
        ctx.harness,
        ctx.sessionId,
        `prompt:${turn.turnId}:${tsNs}`,
      ),
      traceId: turn.traceId,
      spanId: "",
      eventName: "codex.user_prompt",
      attrsString: lStr,
      attrsNumber: { prompt_length: text.length },
    }),
  );
}

function handleTaskComplete(
  ctx: CodexCtx,
  payload: Readonly<Record<string, unknown>>,
  tsNs: bigint,
  turnId: string,
): void {
  const turn = ensureCodexTurn(ctx, turnId, tsNs);
  const dur = nonNegFloat(payload["duration_ms"]);
  if (dur > 0) turn.durationMs = dur;
  const ttft = nonNegFloat(payload["time_to_first_token_ms"]);
  if (ttft > 0) turn.ttftMs = ttft;
  const done = parseTimestampNs(payload["completed_at"]);
  if (done !== null && done > turn.endTsNs) turn.endTsNs = done;
}

export function handleCodexEventMsg(
  ctx: CodexCtx,
  payload: Readonly<Record<string, unknown>>,
  tsNs: bigint,
): void {
  const evType = strOrEmpty(payload["type"]);
  const turnId = strOrEmpty(payload["turn_id"]).trim();
  if (evType === "task_started") {
    const started = parseTimestampNs(payload["started_at"]) ?? tsNs;
    ensureCodexTurn(ctx, turnId, started, strOrEmpty(payload["trace_id"]));
    markCodexBoundary(ctx, started);
  } else if (evType === "task_complete") {
    handleTaskComplete(ctx, payload, tsNs, turnId);
  } else if (evType === "turn_aborted") {
    emitTurnAborted(ctx, ensureCodexTurn(ctx, turnId, tsNs), tsNs);
  } else if (evType === "user_message") {
    emitUserPrompt(
      ctx,
      ensureCodexTurn(ctx, turnId, tsNs),
      strOrEmpty(payload["message"]),
      tsNs,
    );
    markCodexBoundary(ctx, tsNs);
  } else if (evType === "token_count") {
    handleTokenCount(ctx, payload, tsNs, turnId);
  }
}
