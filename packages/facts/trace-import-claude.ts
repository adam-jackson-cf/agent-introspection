/**
 * Streaming local JSONL trace parser for Claude Code (`claude-code`).
 *
 * Parity port of `src/agent_introspection/facts/trace_import_claude.py`.
 */

import { basename, dirname } from "node:path";

import {
  claudeToolResultText,
  emitClaudeToolDecision,
  emitClaudeToolFailure,
  handleClaudeAssistant,
} from "./trace-import-claude-assistant";
import {
  CLAUDE_HARNESS,
  addClaudeHook,
  addClaudeLog,
  flushClaudeTurn,
  newClaudeTurn,
  type ClaudeCtx,
} from "./trace-import-claude-turns";
import {
  asRecord,
  createParsedSession,
  fileStem,
  forEachJsonlRecord,
  noteSessionTs,
  parseTimestampNs,
  safeSourceLabel,
  strOrEmpty,
  tsInWindow,
  type ParseOptions,
  type ParsedSession,
} from "./trace-import-rows";
import { attachExposureStrings, detectExposure } from "./trace-import-sanitize";

const INTERRUPT_PREFIX = "[Request interrupted by user";

function extractPromptText(message: Readonly<Record<string, unknown>>): string {
  const content = message["content"];
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  const parts: string[] = [];
  for (const rawBlock of content) {
    const block = asRecord(rawBlock);
    if (
      block !== null &&
      block["type"] === "text" &&
      typeof block["text"] === "string"
    ) {
      parts.push(block["text"]);
    }
  }
  return parts.join("\n");
}

function isPromptEntry(
  rec: Readonly<Record<string, unknown>>,
  message: Readonly<Record<string, unknown>> | null,
): boolean {
  if (
    Boolean(rec["isMeta"]) ||
    Boolean(rec["isSidechain"]) ||
    Object.hasOwn(rec, "toolUseResult") ||
    message === null
  ) {
    return false;
  }
  const content = message["content"];
  if (
    Array.isArray(content) &&
    content.some((b) => {
      const recBlock = asRecord(b);
      return recBlock !== null && recBlock["type"] === "tool_result";
    })
  ) {
    return false;
  }
  return extractPromptText(message).trim().length > 0;
}

function popPendingTool(
  ctx: ClaudeCtx,
  callId: string,
  tsNs: bigint,
): [string, bigint, string] {
  const pending = ctx.pendingTools.get(callId);
  ctx.pendingTools.delete(callId);
  if (pending !== undefined) {
    return [pending.toolName, pending.startTsNs, pending.traceId];
  }
  return ["unknown", tsNs, ctx.currentTurn?.traceId ?? ""];
}

function buildToolResultAttrs(
  ctx: ClaudeCtx,
  callId: string,
  toolName: string,
  isError: boolean,
  interrupted: boolean,
): Record<string, string> {
  const lStr: Record<string, string> = {
    "session.id": ctx.sessionId,
    tool_use_id: callId,
    tool_name: toolName,
    success: isError ? "false" : "true",
    "x.host_name": ctx.options.hostName,
  };
  if (isError) lStr["error_type"] = interrupted ? "interrupted" : "tool_error";
  return lStr;
}

function emitToolResult(
  ctx: ClaudeCtx,
  block: Readonly<Record<string, unknown>>,
  rec: Readonly<Record<string, unknown>>,
  tsNs: bigint,
): void {
  const callId = strOrEmpty(block["tool_use_id"]).trim();
  if (!callId || ctx.seenToolResults.has(callId)) return;
  ctx.seenToolResults.add(callId);
  const [toolName, startNs, traceId] = popPendingTool(ctx, callId, tsNs);
  if (!tsInWindow(tsNs, ctx.options)) return;
  ctx.parsed.tool_calls += 1;
  noteSessionTs(ctx.parsed, tsNs);
  const tur = rec["toolUseResult"];
  const interrupted = asRecord(tur)?.["interrupted"] === true;
  const isError = block["is_error"] === true || interrupted;
  const lStr = buildToolResultAttrs(
    ctx,
    callId,
    toolName,
    isError,
    interrupted,
  );
  const durMs = Math.max(0.0, Number(tsNs - startNs) / 1_000_000.0);
  addClaudeLog(
    ctx,
    ["tool_result", tsNs, `tool_result:${callId}`, traceId],
    lStr,
    { duration_ms: durMs },
    ["", isError ? "ERROR" : "INFO"],
  );
  if (isError) {
    emitClaudeToolFailure(
      ctx,
      callId,
      toolName,
      claudeToolResultText(block, tur),
      tsNs,
    );
  }
  emitClaudeToolDecision(ctx, rec, [callId, toolName, traceId, tsNs]);
}

function drainUserToolResults(
  ctx: ClaudeCtx,
  message: Readonly<Record<string, unknown>> | null,
  rec: Readonly<Record<string, unknown>>,
  tsNs: bigint,
): void {
  if (message === null || !Array.isArray(message["content"])) return;
  for (const rawBlock of message["content"]) {
    const block = asRecord(rawBlock);
    if (block !== null && block["type"] === "tool_result") {
      emitToolResult(ctx, block, rec, tsNs);
    }
  }
  if (ctx.currentTurn !== null && tsNs > ctx.currentTurn.lastTsNs) {
    ctx.currentTurn.lastTsNs = tsNs;
  }
}

function handleUser(
  ctx: ClaudeCtx,
  rec: Readonly<Record<string, unknown>>,
  tsNs: bigint,
): void {
  const message = asRecord(rec["message"]);
  drainUserToolResults(ctx, message, rec, tsNs);
  if (!isPromptEntry(rec, message) || message === null) return;
  const text = extractPromptText(message);
  if (text.trimStart().startsWith(INTERRUPT_PREFIX)) {
    if (ctx.currentTurn !== null) {
      ctx.currentTurn.interrupted = true;
      if (tsNs > ctx.currentTurn.lastTsNs) ctx.currentTurn.lastTsNs = tsNs;
    }
    return;
  }
  flushClaudeTurn(ctx);
  const pid = strOrEmpty(rec["promptId"] || rec["turnPromptId"]).trim();
  const turn = newClaudeTurn(ctx, tsNs, pid);
  ctx.currentTurn = turn;
  if (!tsInWindow(tsNs, ctx.options)) return;
  const exp = detectExposure(text, "prompt");
  const lStr: Record<string, string> = {
    "session.id": ctx.sessionId,
    "prompt.id": turn.promptId,
    "x.prompt_redacted": "1",
    prompt_status: "REDACTED",
    "x.host_name": ctx.options.hostName,
  };
  attachExposureStrings(lStr, exp, "x.");
  addClaudeLog(
    ctx,
    [
      "user_prompt",
      tsNs,
      `prompt:${turn.index}:${turn.promptId}`,
      turn.traceId,
    ],
    lStr,
    { prompt_length: text.length },
    [turn.interactionSpanId, "INFO"],
  );
  const hStr: Record<string, string> = { prompt_id: turn.promptId };
  attachExposureStrings(hStr, exp, "");
  addClaudeHook(
    ctx,
    ["prompt_submitted", tsNs, `${turn.index}:${turn.promptId}`],
    hStr,
    { prompt_length: text.length, turn_open: 0.0 },
  );
}

function nonEmptyStr(val: unknown): string {
  return typeof val === "string" ? val.trim() : "";
}

function updateSessionMeta(
  ctx: ClaudeCtx,
  rec: Readonly<Record<string, unknown>>,
  stem: string,
): void {
  const sid = nonEmptyStr(rec["sessionId"] || rec["session_id"]);
  if (sid && ctx.sessionId === stem) {
    ctx.sessionId = sid;
    ctx.parsed.session_id = sid;
  }
  const cwd = nonEmptyStr(rec["cwd"]);
  if (cwd && !ctx.workdir) ctx.workdir = cwd;
  const ver = nonEmptyStr(rec["version"]);
  if (ver && !ctx.version) ctx.version = ver.slice(0, 64);
}

export function parseClaudeFile(
  filePath: string,
  options: ParseOptions,
): ParsedSession | null {
  const stem = fileStem(filePath);
  const parsed = createParsedSession(
    CLAUDE_HARNESS,
    CLAUDE_HARNESS,
    stem,
    safeSourceLabel(filePath),
  );
  const parentName = basename(dirname(filePath));
  const ctx: ClaudeCtx = {
    sessionId: stem,
    options,
    parsed,
    workdir: "",
    version: "",
    subagentId: parentName === "subagents" ? stem.slice(0, 64) : "",
    turnCounter: 0,
    currentTurn: null,
    pendingTools: new Map(),
    seenToolResults: new Set(),
    lastEventTsNs: null,
  };
  forEachJsonlRecord(filePath, parsed, (rec) => {
    updateSessionMeta(ctx, rec, stem);
    const tsNs = parseTimestampNs(rec["timestamp"]);
    if (tsNs === null) return;
    const recType = rec["type"];
    if (recType === "user") handleUser(ctx, rec, tsNs);
    else if (recType === "assistant") handleClaudeAssistant(ctx, rec, tsNs);
    ctx.lastEventTsNs = tsNs;
  });
  flushClaudeTurn(ctx);
  return parsed.spans.length > 0 ||
    parsed.logs.length > 0 ||
    parsed.hook_events.length > 0
    ? parsed
    : null;
}
