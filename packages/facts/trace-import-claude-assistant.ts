/**
 * Claude Code assistant-message parsing and tool-call hook emission.
 *
 * Parity helpers extracted from `src/agent_introspection/facts/trace_import_claude.py`.
 */

import {
  asRecord,
  nonNegFloat,
  normalizeEffort,
  shortToken,
  strOrEmpty,
  tsInWindow,
} from "./trace-import-rows";
import {
  attachExposureStrings,
  canonicalArgsInfo,
  detectExposure,
  extractExitCode,
  normalizeFailureSignature,
  sanitizeWorkdir,
  targetsJson,
} from "./trace-import-sanitize";
import {
  addClaudeHook,
  addClaudeLog,
  newClaudeTurn,
  type AssistantMsg,
  type ClaudeCtx,
  type TurnState,
} from "./trace-import-claude-turns";

const DELEGATE_TOOLS: ReadonlySet<string> = new Set([
  "Task",
  "Agent",
  "task",
  "agent",
]);

function updateUsage(
  msg: AssistantMsg,
  usage: Readonly<Record<string, unknown>>,
): void {
  msg.inputTokens = Math.max(
    msg.inputTokens,
    nonNegFloat(usage["input_tokens"]),
  );
  msg.cacheReadTokens = Math.max(
    msg.cacheReadTokens,
    nonNegFloat(usage["cache_read_input_tokens"]),
  );
  msg.cacheCreationTokens = Math.max(
    msg.cacheCreationTokens,
    nonNegFloat(usage["cache_creation_input_tokens"]),
  );
  msg.outputTokens = Math.max(
    msg.outputTokens,
    nonNegFloat(usage["output_tokens"]),
  );
  const details = asRecord(usage["output_tokens_details"]);
  if (details !== null) {
    msg.thinkingTokens = Math.max(
      msg.thinkingTokens,
      nonNegFloat(details["thinking_tokens"]),
    );
  }
  const cacheCr = asRecord(usage["cache_creation"]);
  if (cacheCr !== null) {
    msg.cache5mTokens = Math.max(
      msg.cache5mTokens,
      nonNegFloat(cacheCr["ephemeral_5m_input_tokens"]),
    );
    msg.cache1hTokens = Math.max(
      msg.cache1hTokens,
      nonNegFloat(cacheCr["ephemeral_1h_input_tokens"]),
    );
  }
  const speed = usage["speed"];
  if (typeof speed === "string" && speed.trim()) msg.speed = speed.trim();
}

function buildToolHookAttrs(
  ctx: ClaudeCtx,
  turn: TurnState,
  callId: string,
  toolName: string,
  args: unknown,
): [Record<string, string>, Record<string, number>] {
  const argsMap = asRecord(args);
  const info = canonicalArgsInfo(args);
  const argWd =
    argsMap !== null
      ? sanitizeWorkdir(argsMap["workdir"] || argsMap["cwd"])
      : "";
  const wd = argWd || sanitizeWorkdir(turn.workdir || ctx.workdir);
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
  return [hStr, hNum];
}

function emitToolCallHook(
  ctx: ClaudeCtx,
  turn: TurnState,
  block: Readonly<Record<string, unknown>>,
  tsNs: bigint,
): void {
  const callId = strOrEmpty(block["id"]).trim();
  const toolName = strOrEmpty(block["name"]).trim();
  if (!callId || !toolName || ctx.pendingTools.has(callId)) return;
  ctx.pendingTools.set(callId, {
    toolName,
    startTsNs: tsNs,
    traceId: turn.traceId,
  });
  if (!tsInWindow(tsNs, ctx.options)) return;
  const args = block["input"];
  const [hStr, hNum] = buildToolHookAttrs(ctx, turn, callId, toolName, args);
  addClaudeHook(ctx, ["tool_call", tsNs, callId], hStr, hNum);
  if (DELEGATE_TOOLS.has(toolName)) {
    const argsMap = asRecord(args);
    const sub =
      argsMap !== null
        ? strOrEmpty(argsMap["subagent_type"] || argsMap["type"]).slice(0, 64)
        : "";
    addClaudeHook(ctx, ["subagent_start", tsNs, callId], {
      agent_id: callId,
      agent_type: sub,
      prompt_id: turn.promptId,
    });
  }
}

function resolveAgentId(
  ctx: ClaudeCtx,
  rec: Readonly<Record<string, unknown>>,
): string {
  if (!ctx.subagentId && !rec["isSidechain"]) return "";
  return (
    ctx.subagentId || strOrEmpty(rec["agentId"] || "sidechain").slice(0, 64)
  );
}

function applyAssistantMeta(
  ctx: ClaudeCtx,
  msg: AssistantMsg,
  rec: Readonly<Record<string, unknown>>,
  message: Readonly<Record<string, unknown>>,
): void {
  const model = message["model"];
  if (typeof model === "string" && model.trim()) msg.model = model.trim();
  const effort = normalizeEffort(rec["effort"] || rec["perTurnEffort"]);
  if (effort) msg.effort = effort;
  const stop = shortToken(message["stop_reason"]);
  if (stop) msg.stopReason = stop;
  const agentId = resolveAgentId(ctx, rec);
  if (agentId) msg.agentId = agentId;
  const usage = asRecord(message["usage"]);
  if (usage !== null) updateUsage(msg, usage);
}

function getOrCreateAssistantMsg(
  ctx: ClaudeCtx,
  turn: TurnState,
  msgId: string,
  tsNs: bigint,
): AssistantMsg {
  const existing = turn.assistants.get(msgId);
  if (existing !== undefined) {
    if (tsNs > existing.lastTsNs) existing.lastTsNs = tsNs;
    return existing;
  }
  const created: AssistantMsg = {
    msgId,
    firstTsNs: tsNs,
    lastTsNs: tsNs,
    prevTsNs: ctx.lastEventTsNs ?? turn.startTsNs,
    model: "",
    effort: "",
    speed: "",
    stopReason: "",
    agentId: "",
    inputTokens: 0,
    cacheReadTokens: 0,
    cacheCreationTokens: 0,
    cache5mTokens: 0,
    cache1hTokens: 0,
    outputTokens: 0,
    thinkingTokens: 0,
  };
  turn.assistants.set(msgId, created);
  turn.assistantOrder.push(msgId);
  return created;
}

export function handleClaudeAssistant(
  ctx: ClaudeCtx,
  rec: Readonly<Record<string, unknown>>,
  tsNs: bigint,
): void {
  const message = asRecord(rec["message"]);
  if (message === null) return;
  const turn = ctx.currentTurn ?? newClaudeTurn(ctx, tsNs, "");
  ctx.currentTurn = turn;
  if (tsNs > turn.lastTsNs) turn.lastTsNs = tsNs;
  const msgId = strOrEmpty(
    message["id"] || rec["uuid"] || `step-${turn.assistantOrder.length}`,
  );
  const msg = getOrCreateAssistantMsg(ctx, turn, msgId, tsNs);
  applyAssistantMeta(ctx, msg, rec, message);
  const content = message["content"];
  if (Array.isArray(content)) {
    for (const rawBlock of content) {
      const block = asRecord(rawBlock);
      if (block !== null && block["type"] === "tool_use") {
        emitToolCallHook(ctx, turn, block, tsNs);
      }
    }
  }
}

export function claudeToolResultText(
  block: Readonly<Record<string, unknown>>,
  tur: unknown,
): string {
  const parts: string[] = [];
  const turMap = asRecord(tur);
  if (turMap !== null) {
    for (const key of ["stderr", "stdout", "error"] as const) {
      const val = turMap[key];
      if (typeof val === "string") parts.push(val);
    }
  } else if (typeof tur === "string") {
    parts.push(tur);
  }
  const content = block["content"];
  if (typeof content === "string") {
    parts.push(content);
  } else if (Array.isArray(content)) {
    for (const rawItem of content) {
      const item = asRecord(rawItem);
      if (item !== null && typeof item["text"] === "string") {
        parts.push(item["text"]);
      }
    }
  }
  return parts.filter((p) => p.trim().length > 0).join("\n");
}

export function emitClaudeToolFailure(
  ctx: ClaudeCtx,
  callId: string,
  toolName: string,
  errText: string,
  tsNs: bigint,
): void {
  const [sig, sigHash] = normalizeFailureSignature(errText);
  const exitCode = extractExitCode(errText);
  const fStr: Record<string, string> = {
    tool_use_id: callId,
    tool_name: toolName,
    failure_signature: sig,
    failure_signature_hash: sigHash,
  };
  attachExposureStrings(fStr, detectExposure(errText, "error_output"), "");
  const fNum: Record<string, number> = { interrupted: 0.0 };
  if (exitCode !== null) fNum["exit_code"] = exitCode;
  addClaudeHook(ctx, ["tool_failure", tsNs, callId], fStr, fNum);
}

export function emitClaudeToolDecision(
  ctx: ClaudeCtx,
  rec: Readonly<Record<string, unknown>>,
  meta: readonly [string, string, string, bigint],
): void {
  const perm = asRecord(rec["permissionDecision"]);
  if (perm === null || !perm["decision"]) return;
  const [callId, toolName, traceId, tsNs] = meta;
  addClaudeLog(
    ctx,
    ["tool_decision", tsNs, `tool_decision:${callId}`, traceId],
    {
      "session.id": ctx.sessionId,
      tool_use_id: callId,
      tool_name: toolName,
      decision: strOrEmpty(perm["decision"]),
      source: strOrEmpty(perm["source"] || "config"),
      "x.host_name": ctx.options.hostName,
    },
  );
}
