/**
 * Streaming local transcript parser for Antigravity CLI (`antigravity-cli`).
 *
 * Parity port of `src/agent_introspection/facts/trace_import_agy.py`.
 */

import {
  AGY_HARNESS,
  drainAgyPendingTools,
  emitAgyToolSpan,
  flushAgyTurn,
  inferAgyConversationId,
  lookupAgyParentConversation,
  newAgyTurn,
  type AgyCtx,
  type AgyTurn,
} from "./trace-import-agy-spans";
import {
  asRecord,
  buildLogRow,
  buildSpanRow,
  clampStepDurationNs,
  createParsedSession,
  forEachJsonlRecord,
  makeLogId,
  makeSpanId,
  nonNegFloat,
  normalizeEffort,
  noteSessionTs,
  parseTimestampNs,
  safeSourceLabel,
  strOrEmpty,
  tsInWindow,
  type ParseOptions,
  type ParsedSession,
} from "./trace-import-rows";
import {
  attachExposureStrings,
  detectExposure,
  sanitizeWorkdir,
} from "./trace-import-sanitize";

const CWD_LINE_RE =
  /(?:Command Working Directory:\s*|Active Workspaces:\s*\n-\s*)([^\r\n]+)/;
const ERROR_STATUSES: ReadonlySet<string> = new Set([
  "ERROR",
  "FAILED",
  "CANCELED",
  "CANCELLED",
]);

function buildPlannerChatAttrs(
  ctx: AgyCtx,
  model: string,
  status: string,
): Record<string, string> {
  const sStr: Record<string, string> = {
    "gen_ai.operation.name": "chat",
    "gen_ai.system": "google_antigravity",
    "gen_ai.provider.name": "google_antigravity",
    "gen_ai.conversation.id": ctx.conversationId,
    "gen_ai.request.model": model,
    "gen_ai.response.model": model,
    "agy.step_status": status,
    "x.host_name": ctx.options.hostName,
  };
  const effort = normalizeEffort(model);
  if (effort) sStr["agy.request.reasoning.effort"] = effort;
  const wd = sanitizeWorkdir(ctx.workdir);
  if (wd) sStr["cwd"] = wd;
  if (ctx.parentConvId) sStr["agy.parent_conversation_id"] = ctx.parentConvId;
  return sStr;
}

function hasNonEmptyThinking(rec: Readonly<Record<string, unknown>>): boolean {
  const thinking = rec["thinking"];
  return typeof thinking === "string" && thinking.trim().length > 0;
}

function emitPlannerChat(
  ctx: AgyCtx,
  turn: AgyTurn,
  rec: Readonly<Record<string, unknown>>,
  tsNs: bigint,
  stepIdx: number,
): void {
  const model = strOrEmpty(rec["model"]).trim();
  const uncached = nonNegFloat(rec["input_tokens"]);
  const cacheRead = nonNegFloat(rec["cache_read_tokens"]);
  const output = nonNegFloat(rec["output_tokens"]);
  if (!model || (uncached + cacheRead <= 0 && output <= 0)) return;
  turn.chatCount += 1;
  if (!tsInWindow(tsNs, ctx.options)) return;
  ctx.parsed.model_calls += 1;
  noteSessionTs(ctx.parsed, tsNs);
  const status = strOrEmpty(rec["status"] || "DONE").trim();
  const isErr = ERROR_STATUSES.has(status.toUpperCase());
  const durNs = clampStepDurationNs(ctx.lastEventTsNs ?? turn.startTsNs, tsNs);
  const tcCount = Array.isArray(rec["tool_calls"])
    ? rec["tool_calls"].length
    : 0;
  ctx.parsed.spans.push(
    buildSpanRow({
      harness: AGY_HARNESS,
      tsNs: tsNs - durNs,
      traceId: turn.traceId,
      spanId: makeSpanId(
        AGY_HARNESS,
        ctx.conversationId,
        `chat:${turn.index}:${stepIdx}`,
      ),
      parentSpanId: turn.rootSpanId,
      name: "chat",
      durationNs: durNs,
      hasError: isErr,
      statusCode: isErr ? "STATUS_CODE_ERROR" : "STATUS_CODE_OK",
      statusMessage: isErr ? status : "",
      attrsString: buildPlannerChatAttrs(ctx, model, status),
      attrsNumber: {
        "gen_ai.usage.input_tokens": uncached + cacheRead,
        "gen_ai.usage.cache_read.input_tokens": cacheRead,
        "gen_ai.usage.output_tokens": output,
        "agy.usage.uncached_input_tokens": uncached,
        "agy.step_index": stepIdx,
        "agy.tool_call_count": tcCount,
      },
      attrsBool: { "agy.has_thinking": hasNonEmptyThinking(rec) },
    }),
  );
}

function queuePlannerTools(
  turn: AgyTurn,
  rec: Readonly<Record<string, unknown>>,
  tsNs: bigint,
  stepIdx: number,
): void {
  const toolCalls = rec["tool_calls"];
  if (!Array.isArray(toolCalls)) return;
  for (let tcIdx = 0; tcIdx < toolCalls.length; tcIdx += 1) {
    const tc = asRecord(toolCalls[tcIdx]);
    if (tc === null) continue;
    const name = strOrEmpty(tc["name"]).trim();
    if (!name) continue;
    const args = asRecord(tc["args"]) ?? {};
    const callId = strOrEmpty(tc["id"] || `step-${stepIdx}-tc-${tcIdx}`);
    turn.pendingTools.push({
      callId,
      toolName: name,
      args,
      startTsNs: tsNs,
      stepIdx,
    });
  }
}

function applyPlannerStatus(turn: AgyTurn, rawStatus: unknown): void {
  const upper = strOrEmpty(rawStatus || "DONE")
    .trim()
    .toUpperCase();
  if (upper === "CANCELED" || upper === "CANCELLED") turn.interrupted = true;
  else if (upper === "ERROR" || upper === "FAILED") turn.errored = true;
}

function handlePlannerResponse(
  ctx: AgyCtx,
  rec: Readonly<Record<string, unknown>>,
  tsNs: bigint,
): void {
  const stepIdx = rec["step_index"];
  if (
    typeof stepIdx !== "number" ||
    !Number.isInteger(stepIdx) ||
    ctx.seenSteps.has(stepIdx)
  ) {
    return;
  }
  ctx.seenSteps.add(stepIdx);
  const turn = ctx.currentTurn ?? newAgyTurn(ctx, tsNs);
  ctx.currentTurn = turn;
  drainAgyPendingTools(ctx, turn, tsNs);
  if (tsNs > turn.endTsNs) turn.endTsNs = tsNs;
  const model = strOrEmpty(rec["model"]).trim();
  turn.model = turn.model || model;
  turn.effort = turn.effort || normalizeEffort(model);
  applyPlannerStatus(turn, rec["status"]);
  emitPlannerChat(ctx, turn, rec, tsNs, stepIdx);
  queuePlannerTools(turn, rec, tsNs, stepIdx);
}

function handleGeneric(
  ctx: AgyCtx,
  rec: Readonly<Record<string, unknown>>,
  tsNs: bigint,
): void {
  const turn = ctx.currentTurn;
  if (turn === null) return;
  if (tsNs > turn.endTsNs) turn.endTsNs = tsNs;
  if (turn.pendingTools.length === 0) return;
  const tool = turn.pendingTools.shift()!;
  const status = strOrEmpty(rec["status"]).toUpperCase();
  const exitCode = rec["exit_code"];
  const failed =
    status === "ERROR" ||
    status === "FAILED" ||
    (typeof exitCode === "number" &&
      Number.isInteger(exitCode) &&
      exitCode !== 0);
  const errText = failed ? strOrEmpty(rec["content"]) : null;
  emitAgyToolSpan(ctx, turn, tool, tsNs, errText);
}

function handleUserInput(
  ctx: AgyCtx,
  rec: Readonly<Record<string, unknown>>,
  tsNs: bigint,
): void {
  flushAgyTurn(ctx);
  const turn = newAgyTurn(ctx, tsNs);
  ctx.currentTurn = turn;
  if (!tsInWindow(tsNs, ctx.options)) return;
  const text = strOrEmpty(rec["content"]);
  const lStr: Record<string, string> = {
    "gen_ai.conversation.id": ctx.conversationId,
    "session.id": ctx.conversationId,
    "x.prompt_redacted": "1",
    prompt_status: "REDACTED",
    "x.host_name": ctx.options.hostName,
  };
  if (ctx.parentConvId) lStr["agy.parent_conversation_id"] = ctx.parentConvId;
  attachExposureStrings(lStr, detectExposure(text, "prompt"), "x.");
  ctx.parsed.logs.push(
    buildLogRow({
      harness: AGY_HARNESS,
      tsNs,
      logId: makeLogId(
        AGY_HARNESS,
        ctx.conversationId,
        `prompt:${turn.index}:${tsNs}`,
      ),
      traceId: turn.traceId,
      spanId: turn.rootSpanId,
      eventName: "agy.user_prompt",
      attrsString: lStr,
      attrsNumber: { "agy.prompt_length": text.length },
    }),
  );
}

function dispatchAgyRecord(
  ctx: AgyCtx,
  rec: Readonly<Record<string, unknown>>,
): void {
  const recType = strOrEmpty(rec["type"]);
  if (recType === "SYSTEM_MESSAGE" && !ctx.workdir) {
    const match = CWD_LINE_RE.exec(strOrEmpty(rec["content"]));
    if (match?.[1]) ctx.workdir = match[1].trim();
    return;
  }
  const tsNs = parseTimestampNs(rec["created_at"]);
  if (tsNs === null) return;
  if (recType === "USER_INPUT") handleUserInput(ctx, rec, tsNs);
  else if (recType === "PLANNER_RESPONSE") {
    handlePlannerResponse(ctx, rec, tsNs);
  } else if (recType === "GENERIC") handleGeneric(ctx, rec, tsNs);
  ctx.lastEventTsNs = tsNs;
}

export function parseAgyFile(
  filePath: string,
  options: ParseOptions,
): ParsedSession | null {
  const convId = inferAgyConversationId(filePath);
  const parentId = lookupAgyParentConversation(filePath, convId);
  const parsed = createParsedSession(
    AGY_HARNESS,
    AGY_HARNESS,
    convId,
    safeSourceLabel(filePath),
  );
  const ctx: AgyCtx = {
    conversationId: convId,
    parentConvId: parentId,
    options,
    parsed,
    workdir: "",
    turnCounter: 0,
    currentTurn: null,
    seenSteps: new Set(),
    lastEventTsNs: null,
  };
  forEachJsonlRecord(filePath, parsed, (rec) => {
    dispatchAgyRecord(ctx, rec);
  });
  flushAgyTurn(ctx);
  return parsed.spans.length > 0 ||
    parsed.logs.length > 0 ||
    parsed.hook_events.length > 0
    ? parsed
    : null;
}
