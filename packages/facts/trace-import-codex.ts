/**
 * Streaming local JSONL rollout parser for Codex harnesses.
 *
 * Parity port of `src/agent_introspection/facts/trace_import_codex.py`.
 */

import {
  CODEX_HARNESS_GROUP,
  buildCodexUsage,
  ensureCodexTurn,
  handleCodexEventMsg,
  markCodexBoundary,
  type CodexCtx,
} from "./trace-import-codex-events";
import { emitCodexToolResult, emitCodexTurns } from "./trace-import-codex-emit";
import {
  asRecord,
  createParsedSession,
  fileStem,
  forEachJsonlRecord,
  normalizeEffort,
  parseTimestampNs,
  safeSourceLabel,
  strOrEmpty,
  type ParseOptions,
  type ParsedSession,
} from "./trace-import-rows";

const APP_SOURCES: ReadonlySet<string> = new Set([
  "vscode",
  "app-server",
  "app_server",
]);

function nonEmptyString(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function resolveCodexHarness(originator: string, source: unknown): string {
  const orig = originator.trim().toLowerCase();
  const src = typeof source === "string" ? source.trim().toLowerCase() : "";
  if (orig === "codex_exec" || src === "exec") return "codex_exec";
  if (
    orig.includes("desktop") ||
    orig.includes("app") ||
    orig.includes("orca") ||
    APP_SOURCES.has(src)
  ) {
    return "codex-app-server";
  }
  return "codex_cli_rs";
}

function handleCodexSessionMeta(
  ctx: CodexCtx,
  payload: Readonly<Record<string, unknown>>,
  stem: string,
): void {
  const sid = payload["id"] || payload["session_id"];
  ctx.sessionId = typeof sid === "string" && sid.trim() ? sid.trim() : stem;
  const cwd = nonEmptyString(payload["cwd"]);
  if (cwd) ctx.workdir = cwd;
  const ver = nonEmptyString(payload["cli_version"]);
  if (ver) ctx.version = ver.slice(0, 64);
  ctx.harness = resolveCodexHarness(
    strOrEmpty(payload["originator"]),
    payload["source"],
  );
  ctx.parsed.harness = ctx.harness;
  ctx.parsed.session_id = ctx.sessionId;
}

function handleCodexTurnContext(
  ctx: CodexCtx,
  payload: Readonly<Record<string, unknown>>,
  tsNs: bigint,
): void {
  ctx.workdir = nonEmptyString(payload["cwd"]) || ctx.workdir;
  ctx.model = nonEmptyString(payload["model"]) || ctx.model;
  ctx.effort = normalizeEffort(payload["effort"]) || ctx.effort;
  const turnId = strOrEmpty(payload["turn_id"]).trim();
  if (turnId) {
    const turn = ensureCodexTurn(ctx, turnId, tsNs);
    turn.model = ctx.model || turn.model;
    turn.effort = ctx.effort || turn.effort;
    turn.workdir = ctx.workdir || turn.workdir;
  }
  if (ctx.explicitPrevTsNs === null) markCodexBoundary(ctx, tsNs);
}

function handleToolCallItem(
  ctx: CodexCtx,
  payload: Readonly<Record<string, unknown>>,
  itemType: string,
  turnId: string,
  tsNs: bigint,
): void {
  const callId = strOrEmpty(payload["call_id"] || payload["id"]).trim();
  const name = strOrEmpty(payload["name"]).trim();
  if (!callId || !name) return;
  const rawArgs =
    itemType === "function_call" ? payload["arguments"] : payload["input"];
  const turn = ensureCodexTurn(ctx, turnId, tsNs);
  ctx.pendingCalls.set(callId, {
    callId,
    toolName: name,
    rawArgs:
      typeof rawArgs === "string" ? rawArgs : JSON.stringify(rawArgs || {}),
    tsNs,
    traceId: turn.traceId,
    workdir: turn.workdir || ctx.workdir,
  });
}

function handleToolOutputItem(
  ctx: CodexCtx,
  payload: Readonly<Record<string, unknown>>,
  tsNs: bigint,
): void {
  const callId = strOrEmpty(payload["call_id"]).trim();
  const call = ctx.pendingCalls.get(callId);
  if (call === undefined) return;
  ctx.pendingCalls.delete(callId);
  const rawOut = payload["output"];
  const outText =
    typeof rawOut === "string" ? rawOut : JSON.stringify(rawOut || "");
  emitCodexToolResult(ctx, call, outText, tsNs);
  markCodexBoundary(ctx, tsNs);
}

function handleResponseItem(
  ctx: CodexCtx,
  payload: Readonly<Record<string, unknown>>,
  tsNs: bigint,
): void {
  const itemType = strOrEmpty(payload["type"]);
  const meta = asRecord(payload["internal_chat_message_metadata_passthrough"]);
  const turnId = meta !== null ? strOrEmpty(meta["turn_id"]) : "";
  if (itemType === "function_call" || itemType === "custom_tool_call") {
    handleToolCallItem(ctx, payload, itemType, turnId, tsNs);
  } else if (
    itemType === "function_call_output" ||
    itemType === "custom_tool_call_output"
  ) {
    handleToolOutputItem(ctx, payload, tsNs);
  }
}

function handleTokenUsageRecord(
  ctx: CodexCtx,
  payload: Readonly<Record<string, unknown>>,
  tsNs: bigint,
): void {
  const usage = asRecord(payload["usage"]);
  if (usage === null) return;
  const k = `rec:${strOrEmpty(payload["response_id"]) || String(ctx.explicitUsage.length)}`;
  const tid = strOrEmpty(payload["turn_id"]).trim();
  const ev = buildCodexUsage(ctx, usage, tsNs, tid, [k, ctx.explicitPrevTsNs]);
  if (ev !== null) {
    ctx.explicitUsage.push(ev);
    ctx.explicitPrevTsNs = tsNs;
  }
}

function dispatchRecord(
  ctx: CodexCtx,
  rec: Readonly<Record<string, unknown>>,
  stem: string,
): void {
  const recType = rec["type"];
  const payload = asRecord(rec["payload"]);
  if (recType === "session_meta" && payload !== null) {
    handleCodexSessionMeta(ctx, payload, stem);
    return;
  }
  const tsNs = parseTimestampNs(rec["timestamp"]);
  if (tsNs === null || payload === null) return;
  if (recType === "turn_context") {
    handleCodexTurnContext(ctx, payload, tsNs);
  } else if (recType === "token_usage_record") {
    handleTokenUsageRecord(ctx, payload, tsNs);
  } else if (recType === "event_msg") {
    handleCodexEventMsg(ctx, payload, tsNs);
  } else if (recType === "response_item") {
    handleResponseItem(ctx, payload, tsNs);
  }
}

export function parseCodexFile(
  filePath: string,
  options: ParseOptions,
): ParsedSession | null {
  const stem = fileStem(filePath);
  const parsed = createParsedSession(
    CODEX_HARNESS_GROUP,
    "codex_cli_rs",
    stem,
    safeSourceLabel(filePath),
  );
  const ctx: CodexCtx = {
    sessionId: stem,
    options,
    parsed,
    harness: "codex_cli_rs",
    workdir: "",
    version: "",
    model: "",
    effort: "",
    turnCounter: 0,
    currentTurn: null,
    turns: [],
    turnsById: new Map(),
    explicitUsage: [],
    fallbackUsage: [],
    seenFallbackTotals: new Set(),
    pendingCalls: new Map(),
    explicitPrevTsNs: null,
    fallbackPrevTsNs: null,
  };
  forEachJsonlRecord(filePath, parsed, (rec) => {
    dispatchRecord(ctx, rec, stem);
  });
  emitCodexTurns(ctx);
  return parsed.spans.length > 0 ||
    parsed.logs.length > 0 ||
    parsed.hook_events.length > 0
    ? parsed
    : null;
}
