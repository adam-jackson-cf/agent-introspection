/**
 * Oh-My-Pi (`oh-my-pi`) turn, chat-span, and tool-call hook emitters.
 *
 * Parity helpers extracted from `src/agent_introspection/facts/trace_import_omp.py`.
 */

import {
  asRecord,
  buildHookRow,
  buildSpanRow,
  makeSpanId,
  makeTraceId,
  nonNegFloat,
  normalizeEffort,
  noteSessionTs,
  strOrEmpty,
  tsInWindow,
  type ParseOptions,
  type ParsedSession,
} from "./trace-import-rows";
import {
  attachExposureStrings,
  canonicalArgsInfo,
  sanitizeWorkdir,
  targetsJson,
} from "./trace-import-sanitize";

export const OMP_HARNESS = "oh-my-pi";
export const OMP_PRODUCER = "omp";

export interface OmpTurn {
  readonly index: number;
  readonly traceId: string;
  readonly rootSpanId: string;
  readonly startTsNs: bigint;
  endTsNs: bigint;
  provider: string;
  model: string;
  responseModel: string;
  abortedChats: number;
  errorChats: number;
  chatCount: number;
}

export interface PendingOmpTool {
  readonly toolName: string;
  readonly startTsNs: bigint;
  readonly traceId: string;
  readonly parentSpanId: string;
}

export interface OmpCtx {
  sessionId: string;
  readonly options: ParseOptions;
  readonly parsed: ParsedSession;
  workdir: string;
  version: string;
  model: string;
  effort: string;
  turnCounter: number;
  currentTurn: OmpTurn | null;
  readonly pendingTools: Map<string, PendingOmpTool>;
}

export function textFromOmpContent(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  const parts: string[] = [];
  for (const rawBlock of content) {
    const block = asRecord(rawBlock);
    if (block !== null && typeof block["text"] === "string") {
      parts.push(block["text"]);
    }
  }
  return parts.join("\n");
}

export function newOmpTurn(ctx: OmpCtx, tsNs: bigint): OmpTurn {
  ctx.turnCounter += 1;
  const key = `run:${ctx.turnCounter}:${tsNs}`;
  return {
    index: ctx.turnCounter,
    traceId: makeTraceId(OMP_HARNESS, ctx.sessionId, key),
    rootSpanId: makeSpanId(OMP_HARNESS, ctx.sessionId, `root:${key}`),
    startTsNs: tsNs,
    endTsNs: tsNs,
    provider: "",
    model: ctx.model,
    responseModel: "",
    abortedChats: 0,
    errorChats: 0,
    chatCount: 0,
  };
}

function buildOmpTurnAttrs(ctx: OmpCtx, turn: OmpTurn): Record<string, string> {
  const attrsStr: Record<string, string> = {
    "gen_ai.conversation.id": ctx.sessionId,
    "gen_ai.provider.name": turn.provider || "anthropic",
    "gen_ai.request.model": turn.model,
    "x.host_name": ctx.options.hostName,
  };
  if (turn.responseModel)
    attrsStr["gen_ai.response.model"] = turn.responseModel;
  const wd = sanitizeWorkdir(ctx.workdir);
  if (wd) attrsStr["cwd"] = wd;
  if (ctx.version) attrsStr["x.service_version"] = ctx.version;
  return attrsStr;
}

export function flushOmpTurn(ctx: OmpCtx): void {
  const turn = ctx.currentTurn;
  ctx.currentTurn = null;
  if (turn === null || turn.chatCount === 0 || !turn.model) return;
  if (!tsInWindow(turn.startTsNs, ctx.options)) return;
  ctx.parsed.turns += 1;
  noteSessionTs(ctx.parsed, turn.startTsNs);
  noteSessionTs(ctx.parsed, turn.endTsNs);
  const durNs =
    turn.endTsNs > turn.startTsNs ? turn.endTsNs - turn.startTsNs : 0n;
  ctx.parsed.spans.push(
    buildSpanRow({
      harness: OMP_HARNESS,
      tsNs: turn.startTsNs,
      traceId: turn.traceId,
      spanId: turn.rootSpanId,
      parentSpanId: "",
      name: "invoke_agent",
      durationNs: durNs,
      hasError: turn.errorChats > 0,
      statusCode: turn.errorChats > 0 ? "STATUS_CODE_ERROR" : "STATUS_CODE_OK",
      attrsString: buildOmpTurnAttrs(ctx, turn),
      attrsNumber: {
        "pi.gen_ai.agent.chats.stop_reason.aborted.count": turn.abortedChats,
        "pi.gen_ai.agent.chats.stop_reason.error.count": turn.errorChats,
      },
    }),
  );
}

export function emitOmpToolCallHook(
  ctx: OmpCtx,
  turn: OmpTurn,
  block: Readonly<Record<string, unknown>>,
  tsNs: bigint,
): void {
  const callId = strOrEmpty(block["id"]).trim();
  const toolName = strOrEmpty(block["name"]).trim();
  if (!callId || !toolName) return;
  ctx.pendingTools.set(callId, {
    toolName,
    startTsNs: tsNs,
    traceId: turn.traceId,
    parentSpanId: turn.rootSpanId,
  });
  if (!tsInWindow(tsNs, ctx.options)) return;
  const args = Object.hasOwn(block, "arguments")
    ? block["arguments"]
    : block["input"];
  const argsMap = asRecord(args);
  const info = canonicalArgsInfo(args);
  const argWd =
    argsMap !== null
      ? sanitizeWorkdir(argsMap["workdir"] || argsMap["cwd"])
      : "";
  const wd = argWd || sanitizeWorkdir(ctx.workdir);
  const hStr: Record<string, string> = {
    tool_use_id: callId,
    tool_name: toolName,
    arguments_hash: info.args_hash,
    targets: targetsJson(info.targets),
  };
  if (wd) hStr["workdir"] = wd;
  const hNum: Record<string, number> = { arguments_length: info.args_length };
  if (info.shape !== null) {
    hStr["command_head"] = info.shape.head;
    hStr["command_sub"] = info.shape.sub;
    hStr["verification_kinds"] = JSON.stringify([
      ...info.shape.verification_kinds,
    ]);
    hNum["segments"] = info.shape.segments;
    hNum["gate_run"] = info.shape.gate_run;
    hNum["gate_bypass"] = info.gate_bypass;
  }
  attachExposureStrings(hStr, info.exposure, "");
  ctx.parsed.hook_events.push(
    buildHookRow({
      producer: OMP_PRODUCER,
      sessionId: ctx.sessionId,
      eventType: "tool_call",
      occurredAtNs: tsNs,
      eventKey: callId,
      host: ctx.options.hostName,
      attrsString: hStr,
      attrsNumber: hNum,
    }),
  );
}

function extractOmpEffort(
  msg: Readonly<Record<string, unknown>>,
  defaultEffort: string,
): string {
  const controls = asRecord(msg["requestControls"]);
  const effMap = controls !== null ? asRecord(controls["effort"]) : null;
  if (effMap !== null) {
    const top = normalizeEffort(effMap["topLevel"] || effMap["tail"]);
    if (top) return top;
  }
  return defaultEffort;
}

const OMP_ABORT_STOPS: ReadonlySet<string> = new Set([
  "aborted",
  "cancelled",
  "canceled",
]);
const OMP_ERR_STOPS: ReadonlySet<string> = new Set(["error", "failed"]);

function applyChatStopAttrs(
  sStr: Record<string, string>,
  stop: string,
  isAborted: boolean,
  isErr: boolean,
): void {
  if (isAborted) sStr["error.type"] = "aborted";
  else if (isErr) sStr["error.type"] = "error";
  else if (stop)
    sStr["gen_ai.response.finish_reasons"] = JSON.stringify([stop]);
}

function chatSpanAttrs(
  ctx: OmpCtx,
  turn: OmpTurn,
  msg: Readonly<Record<string, unknown>>,
  stop: string,
): [Record<string, string>, boolean, boolean] {
  const isAborted = OMP_ABORT_STOPS.has(stop);
  const isErr = isAborted || OMP_ERR_STOPS.has(stop);
  const model = strOrEmpty(msg["model"] || turn.model).trim();
  const sStr: Record<string, string> = {
    "gen_ai.operation.name": "chat",
    "gen_ai.conversation.id": ctx.sessionId,
    "gen_ai.provider.name": strOrEmpty(
      msg["provider"] || turn.provider || "anthropic",
    ),
    "gen_ai.request.model": model,
    "gen_ai.response.model": model,
    "x.host_name": ctx.options.hostName,
  };
  const effort = extractOmpEffort(msg, ctx.effort);
  if (effort) sStr["pi.gen_ai.request.reasoning.effort"] = effort;
  applyChatStopAttrs(sStr, stop, isAborted, isErr);
  const wd = sanitizeWorkdir(ctx.workdir);
  if (wd) sStr["cwd"] = wd;
  if (ctx.version) sStr["x.service_version"] = ctx.version;
  return [sStr, isAborted, isErr];
}

export function emitOmpChatSpan(
  ctx: OmpCtx,
  turn: OmpTurn,
  msg: Readonly<Record<string, unknown>>,
  usage: Readonly<Record<string, unknown>>,
  timing: readonly [bigint, bigint, string],
): void {
  const [startNs, durNs, entryId] = timing;
  const totalInput =
    nonNegFloat(usage["input"]) +
    nonNegFloat(usage["cacheRead"]) +
    nonNegFloat(usage["cacheWrite"]);
  const output = nonNegFloat(usage["output"]);
  if (totalInput <= 0 && output <= 0) return;
  ctx.parsed.model_calls += 1;
  noteSessionTs(ctx.parsed, startNs);
  const stop = strOrEmpty(msg["stopReason"]).trim().toLowerCase();
  const [sStr, isAborted, isErr] = chatSpanAttrs(ctx, turn, msg, stop);
  const sNum: Record<string, number> = {
    "gen_ai.usage.input_tokens": totalInput,
    "gen_ai.usage.cache_read.input_tokens": nonNegFloat(usage["cacheRead"]),
    "gen_ai.usage.cache_creation.input_tokens": nonNegFloat(
      usage["cacheWrite"],
    ),
    "gen_ai.usage.output_tokens": output,
    "gen_ai.usage.reasoning.output_tokens": nonNegFloat(usage["reasoning"]),
  };
  const ttftMs = nonNegFloat(msg["ttft"]);
  if (ttftMs > 0) sNum["gen_ai.response.time_to_first_chunk"] = ttftMs / 1000.0;
  const cost = asRecord(usage["cost"]);
  const totalCost = cost !== null ? nonNegFloat(cost["total"]) : 0.0;
  if (totalCost > 0) sNum["pi.gen_ai.cost.estimated_usd"] = totalCost;
  ctx.parsed.spans.push(
    buildSpanRow({
      harness: OMP_HARNESS,
      tsNs: startNs,
      traceId: turn.traceId,
      spanId: makeSpanId(
        OMP_HARNESS,
        ctx.sessionId,
        `chat:${turn.index}:${entryId}:${startNs}`,
      ),
      parentSpanId: turn.rootSpanId,
      name: "chat",
      durationNs: durNs,
      hasError: isErr,
      statusCode: isErr ? "STATUS_CODE_ERROR" : "STATUS_CODE_OK",
      statusMessage: isAborted ? "Interrupted by user" : "",
      attrsString: sStr,
      attrsNumber: sNum,
    }),
  );
}
