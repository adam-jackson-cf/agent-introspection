/**
 * Turn-state management and emission helpers for Claude Code trace import.
 *
 * Parity port of turn emission logic in
 * `src/agent_introspection/facts/trace_import_claude.py`.
 */

import {
  MAX_STEP_DURATION_NS,
  buildHookRow,
  buildLogRow,
  buildSpanRow,
  clampStepDurationNs,
  makeLogId,
  makeSpanId,
  makeTraceId,
  noteSessionTs,
  tsInWindow,
  type ParseOptions,
  type ParsedSession,
} from "./trace-import-rows";
import { sanitizeWorkdir, sha256Hex } from "./trace-import-sanitize";

export const CLAUDE_HARNESS = "claude-code";

export interface AssistantMsg {
  readonly msgId: string;
  readonly firstTsNs: bigint;
  lastTsNs: bigint;
  readonly prevTsNs: bigint;
  model: string;
  effort: string;
  speed: string;
  stopReason: string;
  agentId: string;
  inputTokens: number;
  cacheReadTokens: number;
  cacheCreationTokens: number;
  cache5mTokens: number;
  cache1hTokens: number;
  outputTokens: number;
  thinkingTokens: number;
}

export interface TurnState {
  readonly index: number;
  readonly promptId: string;
  readonly traceId: string;
  readonly interactionSpanId: string;
  readonly startTsNs: bigint;
  lastTsNs: bigint;
  readonly workdir: string;
  interrupted: boolean;
  readonly assistantOrder: string[];
  readonly assistants: Map<string, AssistantMsg>;
}

export interface PendingClaudeTool {
  readonly toolName: string;
  readonly startTsNs: bigint;
  readonly traceId: string;
}

export interface ClaudeCtx {
  sessionId: string;
  readonly options: ParseOptions;
  readonly parsed: ParsedSession;
  workdir: string;
  version: string;
  readonly subagentId: string;
  turnCounter: number;
  currentTurn: TurnState | null;
  readonly pendingTools: Map<string, PendingClaudeTool>;
  readonly seenToolResults: Set<string>;
  lastEventTsNs: bigint | null;
}

export function addClaudeHook(
  ctx: ClaudeCtx,
  head: readonly [string, bigint, string],
  attrsString: Readonly<Record<string, string>>,
  attrsNumber?: Readonly<Record<string, number>>,
): void {
  const [eventType, tsNs, eventKey] = head;
  ctx.parsed.hook_events.push(
    buildHookRow({
      producer: CLAUDE_HARNESS,
      sessionId: ctx.sessionId,
      eventType,
      occurredAtNs: tsNs,
      eventKey,
      host: ctx.options.hostName,
      attrsString,
      attrsNumber: attrsNumber ?? {},
    }),
  );
}

export function addClaudeLog(
  ctx: ClaudeCtx,
  head: readonly [string, bigint, string, string],
  attrsString: Readonly<Record<string, string>>,
  attrsNumber?: Readonly<Record<string, number>>,
  extra: readonly [string, string] = ["", "INFO"],
): void {
  const [eventName, tsNs, key, traceId] = head;
  const [spanId, severity] = extra;
  ctx.parsed.logs.push(
    buildLogRow({
      harness: CLAUDE_HARNESS,
      tsNs,
      logId: makeLogId(CLAUDE_HARNESS, ctx.sessionId, key),
      traceId,
      spanId,
      eventName,
      severity,
      attrsString,
      attrsNumber: attrsNumber ?? {},
    }),
  );
}

export function newClaudeTurn(
  ctx: ClaudeCtx,
  tsNs: bigint,
  promptId: string,
): TurnState {
  ctx.turnCounter += 1;
  const pid =
    promptId ||
    sha256Hex(`${ctx.sessionId}:${ctx.turnCounter}:${tsNs}`).slice(0, 16);
  const key = `turn:${ctx.turnCounter}:${pid}`;
  return {
    index: ctx.turnCounter,
    promptId: pid,
    traceId: makeTraceId(CLAUDE_HARNESS, ctx.sessionId, key),
    interactionSpanId: makeSpanId(
      CLAUDE_HARNESS,
      ctx.sessionId,
      `interaction:${key}`,
    ),
    startTsNs: tsNs,
    lastTsNs: tsNs,
    workdir: ctx.workdir,
    interrupted: false,
    assistantOrder: [],
    assistants: new Map(),
  };
}

function buildAssistantAttrs(
  ctx: ClaudeCtx,
  turn: TurnState,
  msg: AssistantMsg,
): [Record<string, string>, Record<string, string>] {
  const sAttrs: Record<string, string> = {
    "session.id": ctx.sessionId,
    model: msg.model,
    "x.host_name": ctx.options.hostName,
  };
  const lAttrs: Record<string, string> = {
    ...sAttrs,
    "prompt.id": turn.promptId,
  };
  for (const [key, val] of [
    ["effort", msg.effort],
    ["speed", msg.speed],
    ["agent_id", msg.agentId],
  ] as const) {
    if (val) {
      sAttrs[key] = val;
      lAttrs[key] = val;
    }
  }
  if (ctx.version) {
    sAttrs["x.service_version"] = ctx.version;
    lAttrs["x.service_version"] = ctx.version;
  }
  const wd = sanitizeWorkdir(turn.workdir || ctx.workdir);
  if (wd) sAttrs["cwd"] = wd;
  return [sAttrs, lAttrs];
}

function emitAssistant(
  ctx: ClaudeCtx,
  turn: TurnState,
  msg: AssistantMsg,
  idx: number,
): void {
  ctx.parsed.model_calls += 1;
  noteSessionTs(ctx.parsed, msg.lastTsNs);
  const spanId = makeSpanId(
    CLAUDE_HARNESS,
    ctx.sessionId,
    `llm:${turn.index}:${msg.msgId}`,
  );
  let dur = clampStepDurationNs(msg.prevTsNs, msg.lastTsNs);
  if (dur === 0n && msg.lastTsNs > msg.firstTsNs) {
    const delta = msg.lastTsNs - msg.firstTsNs;
    dur = delta > MAX_STEP_DURATION_NS ? MAX_STEP_DURATION_NS : delta;
  }
  const [sAttrs, lAttrs] = buildAssistantAttrs(ctx, turn, msg);
  ctx.parsed.spans.push(
    buildSpanRow({
      harness: CLAUDE_HARNESS,
      tsNs: msg.firstTsNs,
      traceId: turn.traceId,
      spanId,
      parentSpanId: turn.interactionSpanId,
      name: "claude_code.llm_request",
      durationNs: dur,
      attrsString: sAttrs,
      attrsNumber: { output_tokens: msg.outputTokens, attempt: 1.0 },
      attrsBool: { success: true },
    }),
  );
  const lNum: Record<string, number> = {
    input_tokens: msg.inputTokens,
    cache_read_tokens: msg.cacheReadTokens,
    cache_creation_tokens: msg.cacheCreationTokens,
    output_tokens: msg.outputTokens,
    duration_ms: Number(dur) / 1_000_000.0,
  };
  if (msg.cache5mTokens > 0 || msg.cache1hTokens > 0) {
    lNum["cache_creation_5m_tokens"] = msg.cache5mTokens;
    lNum["cache_creation_1h_tokens"] = msg.cache1hTokens;
  }
  addClaudeLog(
    ctx,
    [
      "api_request",
      msg.lastTsNs,
      `api:${turn.index}:${idx}:${msg.msgId}`,
      turn.traceId,
    ],
    lAttrs,
    lNum,
    [spanId, "INFO"],
  );
}

function emitInteractionSpan(ctx: ClaudeCtx, turn: TurnState): void {
  const wd = sanitizeWorkdir(turn.workdir || ctx.workdir);
  const iAttrs: Record<string, string> = {
    "session.id": ctx.sessionId,
    "x.host_name": ctx.options.hostName,
  };
  if (wd) iAttrs["cwd"] = wd;
  if (ctx.version) iAttrs["x.service_version"] = ctx.version;
  const turnDur =
    turn.lastTsNs > turn.startTsNs ? turn.lastTsNs - turn.startTsNs : 0n;
  ctx.parsed.spans.push(
    buildSpanRow({
      harness: CLAUDE_HARNESS,
      tsNs: turn.startTsNs,
      traceId: turn.traceId,
      spanId: turn.interactionSpanId,
      parentSpanId: "",
      name: "claude_code.interaction",
      durationNs: turnDur,
      attrsString: iAttrs,
    }),
  );
}

export function flushClaudeTurn(ctx: ClaudeCtx): void {
  const turn = ctx.currentTurn;
  ctx.currentTurn = null;
  if (turn === null || !tsInWindow(turn.startTsNs, ctx.options)) return;
  const msgs = turn.assistantOrder
    .map((mid) => turn.assistants.get(mid))
    .filter(
      (m): m is AssistantMsg =>
        m !== undefined && Boolean(m.model) && m.model !== "<synthetic>",
    );
  if (msgs.length === 0) return;
  ctx.parsed.turns += 1;
  noteSessionTs(ctx.parsed, turn.startTsNs);
  noteSessionTs(ctx.parsed, turn.lastTsNs);
  emitInteractionSpan(ctx, turn);
  let reasoning = 0.0;
  let lastModel = "";
  let lastStop = "";
  for (let idx = 0; idx < msgs.length; idx += 1) {
    const msg = msgs[idx]!;
    emitAssistant(ctx, turn, msg, idx);
    reasoning += msg.thinkingTokens;
    lastModel = msg.model || lastModel;
    lastStop = msg.stopReason || lastStop;
  }
  if (!turn.interrupted) {
    const hStr: Record<string, string> = { prompt_id: turn.promptId };
    if (lastModel) hStr["response_model"] = lastModel;
    if (lastStop) hStr["stop_reason"] = lastStop;
    addClaudeHook(
      ctx,
      ["turn_stop", turn.lastTsNs, `${turn.index}:${turn.promptId}`],
      hStr,
      { reasoning_tokens: reasoning, assistant_messages: msgs.length },
    );
  }
}
