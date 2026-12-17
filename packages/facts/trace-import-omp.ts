/**
 * Streaming local JSONL session parser for Oh-My-Pi (`oh-my-pi`).
 *
 * Parity port of `src/agent_introspection/facts/trace_import_omp.py`.
 */

import {
  OMP_HARNESS,
  emitOmpChatSpan,
  emitOmpToolCallHook,
  flushOmpTurn,
  newOmpTurn,
  textFromOmpContent,
  type OmpCtx,
} from "./trace-import-omp-spans";
import { handleOmpToolResultMsg } from "./trace-import-omp-tools";
import {
  asRecord,
  buildLogRow,
  createParsedSession,
  fileStem,
  forEachJsonlRecord,
  makeLogId,
  nonNegFloat,
  normalizeEffort,
  parseTimestampNs,
  safeSourceLabel,
  strOrEmpty,
  tsInWindow,
  type ParseOptions,
  type ParsedSession,
} from "./trace-import-rows";
import { attachExposureStrings, detectExposure } from "./trace-import-sanitize";

function computeAssistantTiming(
  msg: Readonly<Record<string, unknown>>,
  tsNs: bigint,
): [bigint, bigint, bigint] {
  const durMs = nonNegFloat(msg["duration"]);
  const completedNs = parseTimestampNs(msg["completedAt"]);
  const startNs = parseTimestampNs(msg["timestamp"]) ?? tsNs;
  let durNs = 0n;
  if (durMs > 0) {
    durNs = BigInt(Math.trunc(durMs * 1_000_000));
  } else if (completedNs !== null && completedNs >= startNs) {
    durNs = completedNs - startNs;
  }
  const candA = startNs + durNs;
  const candB = completedNs ?? tsNs;
  return [startNs, durNs, candA > candB ? candA : candB];
}

const OMP_ABORT_STOPS: ReadonlySet<string> = new Set([
  "aborted",
  "cancelled",
  "canceled",
]);
const OMP_ERR_STOPS: ReadonlySet<string> = new Set(["error", "failed"]);

function recordOmpStopCounts(turn: OmpCtx["currentTurn"], stop: string): void {
  if (turn === null) return;
  if (OMP_ABORT_STOPS.has(stop)) turn.abortedChats += 1;
  else if (OMP_ERR_STOPS.has(stop)) turn.errorChats += 1;
}

function emitAssistantToolCalls(
  ctx: OmpCtx,
  content: unknown,
  endNs: bigint,
): void {
  const turn = ctx.currentTurn;
  if (turn === null || !Array.isArray(content)) return;
  for (const rawBlock of content) {
    const block = asRecord(rawBlock);
    if (
      block !== null &&
      (block["type"] === "toolCall" || block["type"] === "tool_use")
    ) {
      emitOmpToolCallHook(ctx, turn, block, endNs);
    }
  }
}

function updateTurnModelMeta(
  turn: NonNullable<OmpCtx["currentTurn"]>,
  model: string,
  provider: string,
  endNs: bigint,
): void {
  if (endNs > turn.endTsNs) turn.endTsNs = endNs;
  if (model) {
    turn.model = turn.model || model;
    turn.responseModel = model;
  }
  if (provider) turn.provider = provider;
}

function handleAssistantMsg(
  ctx: OmpCtx,
  msg: Readonly<Record<string, unknown>>,
  tsNs: bigint,
  entryId: string,
): void {
  const turn = ctx.currentTurn ?? newOmpTurn(ctx, tsNs);
  ctx.currentTurn = turn;
  const model = strOrEmpty(msg["model"] || ctx.model).trim();
  const provider = strOrEmpty(
    msg["provider"] || turn.provider || "anthropic",
  ).trim();
  const [startNs, durNs, endNs] = computeAssistantTiming(msg, tsNs);
  updateTurnModelMeta(turn, model, provider, endNs);
  recordOmpStopCounts(turn, strOrEmpty(msg["stopReason"]).trim().toLowerCase());
  const usage = asRecord(msg["usage"]);
  if (usage !== null && model) {
    turn.chatCount += 1;
    if (tsInWindow(startNs, ctx.options)) {
      emitOmpChatSpan(ctx, turn, msg, usage, [startNs, durNs, entryId]);
    }
  }
  emitAssistantToolCalls(ctx, msg["content"], endNs);
}

function handleUserMsg(
  ctx: OmpCtx,
  msg: Readonly<Record<string, unknown>>,
  tsNs: bigint,
): void {
  const text = textFromOmpContent(msg["content"]);
  flushOmpTurn(ctx);
  const turn = newOmpTurn(ctx, tsNs);
  ctx.currentTurn = turn;
  if (!tsInWindow(tsNs, ctx.options)) return;
  const lStr: Record<string, string> = {
    "session.id": ctx.sessionId,
    "x.prompt_redacted": "1",
    prompt_status: "REDACTED",
    "x.host_name": ctx.options.hostName,
  };
  attachExposureStrings(lStr, detectExposure(text, "prompt"), "x.");
  ctx.parsed.logs.push(
    buildLogRow({
      harness: OMP_HARNESS,
      tsNs,
      logId: makeLogId(
        OMP_HARNESS,
        ctx.sessionId,
        `prompt:${turn.index}:${tsNs}`,
      ),
      traceId: turn.traceId,
      spanId: turn.rootSpanId,
      eventName: "omp.user_prompt",
      attrsString: lStr,
      attrsNumber: { prompt_length: text.length },
    }),
  );
}

function handleMessageEntry(
  ctx: OmpCtx,
  rec: Readonly<Record<string, unknown>>,
): void {
  const msg = asRecord(rec["message"]);
  const tsNs =
    parseTimestampNs(rec["timestamp"]) ??
    (msg !== null ? parseTimestampNs(msg["timestamp"]) : null);
  if (msg === null || tsNs === null) return;
  const role = msg["role"];
  if (role === "user") handleUserMsg(ctx, msg, tsNs);
  else if (role === "assistant") {
    handleAssistantMsg(ctx, msg, tsNs, strOrEmpty(rec["id"]));
  } else if (role === "toolResult") {
    handleOmpToolResultMsg(ctx, msg, tsNs);
  }
}

function handleSessionEntry(
  ctx: OmpCtx,
  rec: Readonly<Record<string, unknown>>,
): void {
  const sid = strOrEmpty(rec["id"]).trim();
  if (sid) {
    ctx.sessionId = sid;
    ctx.parsed.session_id = sid;
  }
  const cwd = rec["cwd"];
  if (typeof cwd === "string" && cwd.trim()) ctx.workdir = cwd.trim();
}

function captureRuntimeVersion(
  ctx: OmpCtx,
  rec: Readonly<Record<string, unknown>>,
): void {
  if (ctx.version) return;
  const ver = asRecord(rec["runtime"])?.["version"];
  if (typeof ver === "string") ctx.version = ver.trim().slice(0, 64);
}

function handleEntry(
  ctx: OmpCtx,
  rec: Readonly<Record<string, unknown>>,
): void {
  captureRuntimeVersion(ctx, rec);
  const recType = rec["type"];
  if (recType === "session") handleSessionEntry(ctx, rec);
  else if (recType === "model_change") {
    const model = rec["model"];
    if (typeof model === "string" && model.trim()) ctx.model = model.trim();
  } else if (recType === "thinking_level_change") {
    ctx.effort = normalizeEffort(rec["thinkingLevel"]) || ctx.effort;
  } else if (recType === "message") {
    handleMessageEntry(ctx, rec);
  }
}

export function parseOmpFile(
  filePath: string,
  options: ParseOptions,
): ParsedSession | null {
  const stem = fileStem(filePath);
  const parsed = createParsedSession(
    OMP_HARNESS,
    OMP_HARNESS,
    stem,
    safeSourceLabel(filePath),
  );
  const ctx: OmpCtx = {
    sessionId: stem,
    options,
    parsed,
    workdir: "",
    version: "",
    model: "",
    effort: "",
    turnCounter: 0,
    currentTurn: null,
    pendingTools: new Map(),
  };
  forEachJsonlRecord(filePath, parsed, (rec) => {
    handleEntry(ctx, rec);
  });
  flushOmpTurn(ctx);
  return parsed.spans.length > 0 ||
    parsed.logs.length > 0 ||
    parsed.hook_events.length > 0
    ? parsed
    : null;
}
