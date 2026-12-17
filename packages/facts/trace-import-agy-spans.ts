/**
 * Antigravity CLI (`antigravity-cli`) parent lookup, tool-span, and turn-flush
 * emitters.
 *
 * Parity helpers extracted from `src/agent_introspection/facts/trace_import_agy.py`.
 */

import { existsSync, statSync } from "node:fs";
import { basename, dirname, join } from "node:path";

import { querySqliteRows } from "../core/sqlite";
import {
  buildSpanRow,
  fileStem,
  makeSpanId,
  makeTraceId,
  noteSessionTs,
  strOrEmpty,
  tsInWindow,
  type ParseOptions,
  type ParsedSession,
} from "./trace-import-rows";
import {
  ATTR_STR_CHARS,
  attachExposureStrings,
  canonicalArgsInfo,
  detectExposure,
  normalizeFailureSignature,
  sanitizeWorkdir,
  targetsJson,
} from "./trace-import-sanitize";

export const AGY_HARNESS = "antigravity-cli";

const PARENT_QUERIES: readonly (readonly [string, string])[] = [
  [
    "SELECT parent_id FROM conversation_parents WHERE conversation_id = ? LIMIT 1",
    "parent_id",
  ],
  [
    "SELECT parent_conversation_id FROM conversation_summaries WHERE conversation_id = ? LIMIT 1",
    "parent_conversation_id",
  ],
];

export interface AgyPendingTool {
  readonly callId: string;
  readonly toolName: string;
  readonly args: Readonly<Record<string, unknown>>;
  readonly startTsNs: bigint;
  readonly stepIdx: number;
}

export interface AgyTurn {
  readonly index: number;
  readonly traceId: string;
  readonly rootSpanId: string;
  readonly startTsNs: bigint;
  endTsNs: bigint;
  model: string;
  effort: string;
  interrupted: boolean;
  errored: boolean;
  chatCount: number;
  readonly pendingTools: AgyPendingTool[];
}

export interface AgyCtx {
  readonly conversationId: string;
  readonly parentConvId: string;
  readonly options: ParseOptions;
  readonly parsed: ParsedSession;
  workdir: string;
  turnCounter: number;
  currentTurn: AgyTurn | null;
  readonly seenSteps: Set<number>;
  lastEventTsNs: bigint | null;
}

export function inferAgyConversationId(filePath: string): string {
  const parts = filePath.split(/[/\\]+/).filter((part) => part.length > 0);
  for (let idx = 0; idx < parts.length; idx += 1) {
    if (parts[idx] === "brain" && idx + 1 < parts.length) {
      return parts[idx + 1] ?? "";
    }
  }
  return basename(filePath) === "transcript.jsonl"
    ? basename(dirname(filePath))
    : fileStem(filePath);
}

function isRegularFile(candidate: string): boolean {
  if (!existsSync(candidate)) return false;
  try {
    return statSync(candidate).isFile();
  } catch {
    return false;
  }
}

export function lookupAgyParentConversation(
  filePath: string,
  conversationId: string,
): string {
  let cur = dirname(filePath);
  let dbPath: string | null = null;
  for (let i = 0; i < 8; i += 1) {
    const candidate = join(cur, "conversation_summaries.db");
    if (isRegularFile(candidate)) {
      dbPath = candidate;
      break;
    }
    const parent = dirname(cur);
    if (parent === cur) break;
    cur = parent;
  }
  if (dbPath === null) return "";
  for (const [sql, col] of PARENT_QUERIES) {
    const found = querySqliteRows(dbPath, sql, [conversationId]);
    const val = found[0]?.[col];
    if (typeof val === "string" && val.trim()) {
      return val.trim();
    }
  }
  return "";
}

export function newAgyTurn(ctx: AgyCtx, tsNs: bigint): AgyTurn {
  ctx.turnCounter += 1;
  const key = `turn:${ctx.turnCounter}:${tsNs}`;
  return {
    index: ctx.turnCounter,
    traceId: makeTraceId(AGY_HARNESS, ctx.conversationId, key),
    rootSpanId: makeSpanId(AGY_HARNESS, ctx.conversationId, `root:${key}`),
    startTsNs: tsNs,
    endTsNs: tsNs,
    model: "",
    effort: "",
    interrupted: false,
    errored: false,
    chatCount: 0,
    pendingTools: [],
  };
}

function populateToolCommandAttrs(
  tool: AgyPendingTool,
  attrsStr: Record<string, string>,
  attrsNum: Record<string, number>,
  attrsBool: Record<string, boolean>,
  info: ReturnType<typeof canonicalArgsInfo>,
): void {
  if (tool.toolName === "run_command" && info.shape !== null) {
    attrsStr["agy.command.head"] = info.shape.head;
    attrsStr["agy.command.sub"] = info.shape.sub;
    attrsStr["agy.command.verification_kinds"] = JSON.stringify([
      ...info.shape.verification_kinds,
    ]);
    attrsNum["agy.command.segments"] = info.shape.segments;
    attrsBool["agy.command.gate_run"] = Boolean(info.shape.gate_run);
    attrsBool["agy.command.gate_bypass"] = Boolean(info.gate_bypass);
  }
  if (tool.toolName === "call_mcp_tool") {
    const srv = strOrEmpty(tool.args["ServerName"]).trim();
    if (srv) attrsStr["agy.tool.mcp_server"] = srv;
  }
}

function applyAgyToolErrorAttrs(
  attrsStr: Record<string, string>,
  info: ReturnType<typeof canonicalArgsInfo>,
  isError: boolean,
  errBody: string,
): string {
  const [sig, sigHash] = isError
    ? normalizeFailureSignature(errBody)
    : ["", ""];
  if (isError && sig) {
    attrsStr["agy.error.signature"] = sig;
    attrsStr["agy.error.signature_hash"] = sigHash;
  }
  const errExp = isError ? detectExposure(errBody, "error_output") : null;
  attachExposureStrings(attrsStr, info.exposure ?? errExp, "x.");
  return sig;
}

function buildAgyToolStrings(
  ctx: AgyCtx,
  tool: AgyPendingTool,
  info: ReturnType<typeof canonicalArgsInfo>,
  isError: boolean,
  errBody: string,
): [Record<string, string>, string] {
  const wd = sanitizeWorkdir(
    tool.args["Cwd"] || tool.args["cwd"] || ctx.workdir,
  );
  const attrsStr: Record<string, string> = {
    "gen_ai.operation.name": "execute_tool",
    "gen_ai.system": "google_antigravity",
    "gen_ai.conversation.id": ctx.conversationId,
    "gen_ai.tool.name": tool.toolName,
    "gen_ai.tool.call.id": tool.callId,
    "agy.tool.status": isError ? "error" : "ok",
    "agy.tool.args_hash": info.args_hash,
    "agy.tool.targets": targetsJson(info.targets, ATTR_STR_CHARS),
    "x.host_name": ctx.options.hostName,
  };
  if (wd) attrsStr["agy.tool.workdir"] = wd;
  if (ctx.parentConvId) {
    attrsStr["agy.parent_conversation_id"] = ctx.parentConvId;
  }
  const sig = applyAgyToolErrorAttrs(attrsStr, info, isError, errBody);
  return [attrsStr, sig];
}

export function emitAgyToolSpan(
  ctx: AgyCtx,
  turn: AgyTurn,
  tool: AgyPendingTool,
  endTsNs: bigint,
  errorText: string | null = null,
): void {
  if (!tsInWindow(endTsNs, ctx.options)) return;
  const isError = errorText !== null;
  ctx.parsed.tool_calls += 1;
  noteSessionTs(ctx.parsed, endTsNs);
  const info = canonicalArgsInfo(tool.args);
  const [attrsStr, sig] = buildAgyToolStrings(
    ctx,
    tool,
    info,
    isError,
    errorText ?? "",
  );
  const attrsNum: Record<string, number> = {
    "agy.step_idx": tool.stepIdx,
    "agy.tool.args_length": info.args_length,
  };
  const attrsBool: Record<string, boolean> = {
    "agy.is_subagent": Boolean(ctx.parentConvId),
  };
  populateToolCommandAttrs(tool, attrsStr, attrsNum, attrsBool, info);
  const durNs = endTsNs > tool.startTsNs ? endTsNs - tool.startTsNs : 0n;
  ctx.parsed.spans.push(
    buildSpanRow({
      harness: AGY_HARNESS,
      tsNs: tool.startTsNs,
      traceId: turn.traceId,
      spanId: makeSpanId(
        AGY_HARNESS,
        ctx.conversationId,
        `tool:${tool.callId}`,
      ),
      parentSpanId: turn.rootSpanId,
      name: `execute_tool ${tool.toolName}`,
      durationNs: durNs,
      hasError: isError,
      statusCode: isError ? "STATUS_CODE_ERROR" : "STATUS_CODE_OK",
      statusMessage: sig,
      attrsString: attrsStr,
      attrsNumber: attrsNum,
      attrsBool,
    }),
  );
}

export function drainAgyPendingTools(
  ctx: AgyCtx,
  turn: AgyTurn,
  endTsNs: bigint,
): void {
  while (turn.pendingTools.length > 0) {
    const tool = turn.pendingTools.shift()!;
    emitAgyToolSpan(ctx, turn, tool, endTsNs);
  }
}

export function flushAgyTurn(ctx: AgyCtx): void {
  const turn = ctx.currentTurn;
  ctx.currentTurn = null;
  if (turn === null) return;
  drainAgyPendingTools(ctx, turn, turn.endTsNs);
  if (turn.chatCount === 0 || !tsInWindow(turn.startTsNs, ctx.options)) return;
  ctx.parsed.turns += 1;
  noteSessionTs(ctx.parsed, turn.startTsNs);
  noteSessionTs(ctx.parsed, turn.endTsNs);
  const wd = sanitizeWorkdir(ctx.workdir);
  const attrsStr: Record<string, string> = {
    "gen_ai.conversation.id": ctx.conversationId,
    "gen_ai.request.model": turn.model,
    "x.host_name": ctx.options.hostName,
  };
  if (turn.effort) attrsStr["agy.request.reasoning.effort"] = turn.effort;
  if (wd) {
    attrsStr["cwd"] = wd;
    attrsStr["agy.tool.workdir"] = wd;
  }
  if (ctx.parentConvId) {
    attrsStr["agy.parent_conversation_id"] = ctx.parentConvId;
  }
  const durNs =
    turn.endTsNs > turn.startTsNs ? turn.endTsNs - turn.startTsNs : 0n;
  ctx.parsed.spans.push(
    buildSpanRow({
      harness: AGY_HARNESS,
      tsNs: turn.startTsNs,
      traceId: turn.traceId,
      spanId: turn.rootSpanId,
      parentSpanId: "",
      name: "invoke_agent",
      durationNs: durNs,
      hasError: turn.errored,
      statusCode: turn.errored ? "STATUS_CODE_ERROR" : "STATUS_CODE_OK",
      attrsString: attrsStr,
      attrsBool: {
        "agy.interrupted": turn.interrupted,
        "agy.errored": turn.errored,
        "agy.is_subagent": Boolean(ctx.parentConvId),
      },
    }),
  );
}
