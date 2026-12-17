/**
 * Codex tool-result, usage-event, and turn-span emitters.
 *
 * Parity helpers extracted from `src/agent_introspection/facts/trace_import_codex.py`.
 */

import {
  asRecord,
  buildLogRow,
  buildSpanRow,
  clampStepDurationNs,
  makeLogId,
  makeSpanId,
  noteSessionTs,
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
import type {
  CodexCtx,
  PendingCall,
  TurnRecord,
  UsageEvent,
} from "./trace-import-codex-events";

function parseRawArgs(rawArgs: string): unknown {
  if (!rawArgs.trim()) return {};
  try {
    return JSON.parse(rawArgs);
  } catch {
    return rawArgs;
  }
}

function resolveCodexWorkdir(
  ctx: CodexCtx,
  call: PendingCall,
  parsedArgs: unknown,
): string {
  const argsMap = asRecord(parsedArgs);
  const argWd = argsMap
    ? sanitizeWorkdir(argsMap["workdir"] || argsMap["cwd"])
    : "";
  return argWd || sanitizeWorkdir(call.workdir || ctx.workdir);
}

function buildToolResultStrings(
  ctx: CodexCtx,
  call: PendingCall,
  parsedArgs: unknown,
  outText: string,
  failed: boolean,
): [Record<string, string>, ReturnType<typeof canonicalArgsInfo>] {
  const info = canonicalArgsInfo(parsedArgs, call.rawArgs);
  const [sig, sigHash] = failed ? normalizeFailureSignature(outText) : ["", ""];
  const shape = info.shape;
  const lStr: Record<string, string> = {
    "conversation.id": ctx.sessionId,
    call_id: call.callId,
    tool_name: call.toolName,
    success: failed ? "false" : "true",
    "x.command_head": shape ? shape.head : "",
    "x.command_sub": shape ? shape.sub : "",
    "x.verification_kinds": JSON.stringify(
      shape ? [...shape.verification_kinds] : [],
    ),
    "x.gate_bypass": String(info.gate_bypass),
    "x.targets": targetsJson(info.targets),
    "x.arguments_hash": info.args_hash,
    "x.failure_signature": sig,
    "x.failure_signature_hash": sigHash,
    "x.host_name": ctx.options.hostName,
  };
  const wd = resolveCodexWorkdir(ctx, call, parsedArgs);
  if (wd) lStr["x.workdir"] = wd;
  if (ctx.version) lStr["x.service_version"] = ctx.version;
  attachExposureStrings(
    lStr,
    info.exposure ?? detectExposure(outText, "tool_output"),
    "x.",
  );
  return [lStr, info];
}

function buildToolResultNumbers(
  call: PendingCall,
  info: ReturnType<typeof canonicalArgsInfo>,
  outText: string,
  exitCode: number | null,
  tsNs: bigint,
): Record<string, number> {
  const outBytes = Buffer.byteLength(outText, "utf8");
  const lNum: Record<string, number> = {
    duration_ms: Math.max(0.0, Number(tsNs - call.tsNs) / 1_000_000.0),
    "x.arguments_length": info.args_length,
    "x.output_length": outBytes,
    "x.output_truncated": outBytes >= 2086 ? 1.0 : 0.0,
    "x.gate_run": info.shape?.gate_run ?? 0,
    "x.segments": info.shape?.segments ?? 0,
  };
  if (exitCode !== null) lNum["x.exit_code"] = exitCode;
  return lNum;
}

export function emitCodexToolResult(
  ctx: CodexCtx,
  call: PendingCall,
  outText: string,
  tsNs: bigint,
): void {
  if (!tsInWindow(tsNs, ctx.options)) return;
  ctx.parsed.tool_calls += 1;
  noteSessionTs(ctx.parsed, tsNs);
  const parsedArgs = parseRawArgs(call.rawArgs);
  const exitCode = extractExitCode(outText);
  const failed =
    (exitCode !== null && exitCode !== 0) ||
    outText.trimStart().toLowerCase().startsWith("error:");
  const [lStr, info] = buildToolResultStrings(
    ctx,
    call,
    parsedArgs,
    outText,
    failed,
  );
  const lNum = buildToolResultNumbers(call, info, outText, exitCode, tsNs);
  ctx.parsed.logs.push(
    buildLogRow({
      harness: ctx.harness,
      tsNs,
      logId: makeLogId(ctx.harness, ctx.sessionId, `tool:${call.callId}`),
      traceId: call.traceId,
      spanId: "",
      eventName: "codex.tool_result",
      severity: failed ? "ERROR" : "INFO",
      attrsString: lStr,
      attrsNumber: lNum,
    }),
  );
}

function emitUsageEvent(ctx: CodexCtx, ev: UsageEvent, idx: number): void {
  const turn = ctx.turnsById.get(ev.turnId);
  if (turn !== undefined) {
    turn.outputTokens += ev.outputTokens;
    turn.reasoningTokens += ev.reasoningTokens;
    turn.model = turn.model || ev.model;
  }
  if (!tsInWindow(ev.tsNs, ctx.options)) return;
  ctx.parsed.model_calls += 1;
  noteSessionTs(ctx.parsed, ev.tsNs);
  const durNs = clampStepDurationNs(ev.prevTsNs, ev.tsNs);
  const startNs = ev.tsNs - durNs;
  const runId = makeSpanId(ctx.harness, ctx.sessionId, `run:${idx}:${ev.key}`);
  const tryId = makeSpanId(ctx.harness, ctx.sessionId, `try:${idx}:${ev.key}`);
  const streamId = makeSpanId(
    ctx.harness,
    ctx.sessionId,
    `stream:${idx}:${ev.key}`,
  );
  const handleId = makeSpanId(
    ctx.harness,
    ctx.sessionId,
    `handle:${idx}:${ev.key}`,
  );
  const baseAttrs: Record<string, string> = {
    "conversation.id": ctx.sessionId,
    "thread.id": ctx.sessionId,
    turn_id: ev.turnId,
    model: ev.model,
    "x.host_name": ctx.options.hostName,
  };
  const tokNums: Record<string, number> = {
    "gen_ai.usage.input_tokens": ev.inputTokens,
    "gen_ai.usage.output_tokens": ev.outputTokens,
  };
  const layers: readonly [
    string,
    string,
    string,
    bigint,
    bigint,
    Record<string, number>,
  ][] = [
    [runId, "", "run_sampling_request", startNs, durNs, {}],
    [tryId, runId, "try_run_sampling_request", startNs, durNs, {}],
    [streamId, tryId, "receiving_stream", startNs, durNs, {}],
    [handleId, streamId, "handle_responses", ev.tsNs, 0n, tokNums],
  ];
  for (const [sid, pid, name, sTs, sDur, nums] of layers) {
    ctx.parsed.spans.push(
      buildSpanRow({
        harness: ctx.harness,
        tsNs: sTs,
        traceId: ev.traceId,
        spanId: sid,
        parentSpanId: pid,
        name,
        durationNs: sDur,
        attrsString: baseAttrs,
        attrsNumber: nums,
      }),
    );
  }
  const lStr: Record<string, string> = {
    "event.kind": "response.completed",
    "conversation.id": ctx.sessionId,
    model: ev.model,
    "x.host_name": ctx.options.hostName,
  };
  if (ev.effort) lStr["model_reasoning_effort"] = ev.effort;
  if (ctx.version) lStr["x.service_version"] = ctx.version;
  const lNum: Record<string, number> = {
    input_token_count: ev.inputTokens,
    cached_token_count: ev.cachedTokens,
    output_token_count: ev.outputTokens,
    reasoning_token_count: ev.reasoningTokens,
  };
  if (
    turn !== undefined &&
    turn.ttftMs !== null &&
    turn.ttftMs < Number(durNs) / 1_000_000.0
  ) {
    lNum["ttft_ms"] = turn.ttftMs;
  }
  ctx.parsed.logs.push(
    buildLogRow({
      harness: ctx.harness,
      tsNs: ev.tsNs,
      logId: makeLogId(ctx.harness, ctx.sessionId, `sse:${idx}:${ev.key}`),
      traceId: ev.traceId,
      spanId: handleId,
      eventName: "codex.sse_event",
      attrsString: lStr,
      attrsNumber: lNum,
    }),
  );
}

function buildCodexTurnAttrs(
  ctx: CodexCtx,
  turn: TurnRecord,
  model: string,
): Record<string, string> {
  const tStr: Record<string, string> = {
    "thread.id": ctx.sessionId,
    "conversation.id": ctx.sessionId,
    "turn.id": turn.turnId,
    model,
    "x.host_name": ctx.options.hostName,
  };
  const effort = turn.effort || ctx.effort;
  if (effort) tStr["codex.turn.reasoning_effort"] = effort;
  const wd = sanitizeWorkdir(turn.workdir || ctx.workdir);
  if (wd) tStr["cwd"] = wd;
  if (ctx.version) tStr["x.service_version"] = ctx.version;
  return tStr;
}

function emitTurnSpan(ctx: CodexCtx, turn: TurnRecord): void {
  const model = turn.model || ctx.model;
  if (
    !model ||
    model === "codex-auto-review" ||
    !tsInWindow(turn.startTsNs, ctx.options)
  ) {
    return;
  }
  ctx.parsed.turns += 1;
  noteSessionTs(ctx.parsed, turn.startTsNs);
  noteSessionTs(ctx.parsed, turn.endTsNs);
  const rawDur =
    turn.endTsNs > turn.startTsNs ? turn.endTsNs - turn.startTsNs : 0n;
  const durNs =
    turn.durationMs !== null
      ? BigInt(Math.trunc(turn.durationMs * 1_000_000))
      : rawDur;
  ctx.parsed.spans.push(
    buildSpanRow({
      harness: ctx.harness,
      tsNs: turn.startTsNs,
      traceId: turn.traceId,
      spanId: makeSpanId(
        ctx.harness,
        ctx.sessionId,
        `turn:${turn.index}:${turn.turnId}`,
      ),
      parentSpanId: "",
      name: "session_task.turn",
      durationNs: durNs,
      attrsString: buildCodexTurnAttrs(ctx, turn, model),
      attrsNumber: {
        "codex.turn.token_usage.output_tokens": turn.outputTokens,
        "codex.turn.token_usage.reasoning_output_tokens": turn.reasoningTokens,
      },
    }),
  );
}

export function emitCodexTurns(ctx: CodexCtx): void {
  const explicitTurns = new Set(ctx.explicitUsage.map((ev) => ev.turnId));
  const fallback = ctx.fallbackUsage.filter(
    (ev) => !explicitTurns.has(ev.turnId),
  );
  const ordered = [...ctx.explicitUsage, ...fallback].sort((a, b) =>
    a.tsNs < b.tsNs ? -1 : a.tsNs > b.tsNs ? 1 : 0,
  );
  for (let idx = 0; idx < ordered.length; idx += 1) {
    emitUsageEvent(ctx, ordered[idx]!, idx);
  }
  for (const turn of ctx.turns) {
    emitTurnSpan(ctx, turn);
  }
}
