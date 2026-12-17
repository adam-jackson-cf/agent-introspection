/**
 * Oh-My-Pi (`oh-my-pi`) tool-result span and tool-failure hook emitters.
 *
 * Parity helpers extracted from `src/agent_introspection/facts/trace_import_omp.py`.
 */

import {
  OMP_HARNESS,
  OMP_PRODUCER,
  textFromOmpContent,
  type OmpCtx,
} from "./trace-import-omp-spans";
import {
  asRecord,
  buildHookRow,
  buildSpanRow,
  makeSpanId,
  makeTraceId,
  nonNegFloat,
  noteSessionTs,
  strOrEmpty,
  tsInWindow,
} from "./trace-import-rows";
import {
  attachExposureStrings,
  detectExposure,
  extractExitCode,
  normalizeFailureSignature,
} from "./trace-import-sanitize";

function emitOmpToolFailure(
  ctx: OmpCtx,
  callKey: string,
  toolName: string,
  outText: string,
  tsNs: bigint,
): [string, string] {
  const [sig, sigHash] = normalizeFailureSignature(outText);
  const fStr: Record<string, string> = {
    tool_use_id: callKey,
    tool_name: toolName,
    failure_signature: sig,
    failure_signature_hash: sigHash,
  };
  attachExposureStrings(fStr, detectExposure(outText, "error_output"), "");
  const exitCode = extractExitCode(outText);
  const fNum: Record<string, number> = { interrupted: 0.0 };
  if (exitCode !== null) fNum["exit_code"] = exitCode;
  ctx.parsed.hook_events.push(
    buildHookRow({
      producer: OMP_PRODUCER,
      sessionId: ctx.sessionId,
      eventType: "tool_failure",
      occurredAtNs: tsNs,
      eventKey: callKey,
      host: ctx.options.hostName,
      attrsString: fStr,
      attrsNumber: fNum,
    }),
  );
  return [sig, sigHash];
}

function resolveToolContext(
  ctx: OmpCtx,
  callId: string,
  toolName: string,
  tsNs: bigint,
): [string, bigint, string, string] {
  const pending = callId ? ctx.pendingTools.get(callId) : undefined;
  if (pending !== undefined) {
    ctx.pendingTools.delete(callId);
    return [
      toolName || pending.toolName,
      pending.startTsNs,
      pending.traceId,
      pending.parentSpanId,
    ];
  }
  const turn = ctx.currentTurn;
  return [
    toolName,
    tsNs,
    turn ? turn.traceId : makeTraceId(OMP_HARNESS, ctx.sessionId, "orphan"),
    turn ? turn.rootSpanId : "",
  ];
}

function computeToolDurNs(
  msg: Readonly<Record<string, unknown>>,
  startNs: bigint,
  tsNs: bigint,
): bigint {
  const details = asRecord(msg["details"]);
  const durMs =
    details !== null ? nonNegFloat(details["totalDurationMs"]) : 0.0;
  if (durMs > 0) return BigInt(Math.trunc(durMs * 1_000_000));
  return tsNs > startNs ? tsNs - startNs : 0n;
}

export function handleOmpToolResultMsg(
  ctx: OmpCtx,
  msg: Readonly<Record<string, unknown>>,
  tsNs: bigint,
): void {
  const callId = strOrEmpty(msg["toolCallId"]).trim();
  const [toolName, startNs, traceId, parentId] = resolveToolContext(
    ctx,
    callId,
    strOrEmpty(msg["toolName"]).trim(),
    tsNs,
  );
  if (ctx.currentTurn !== null && tsNs > ctx.currentTurn.endTsNs) {
    ctx.currentTurn.endTsNs = tsNs;
  }
  if (!toolName || !tsInWindow(tsNs, ctx.options)) return;
  ctx.parsed.tool_calls += 1;
  noteSessionTs(ctx.parsed, tsNs);
  const durNs = computeToolDurNs(msg, startNs, tsNs);
  const isError = msg["isError"] === true;
  const callKey = callId || `tool:${tsNs}:${toolName}`;
  const sig = isError
    ? emitOmpToolFailure(
        ctx,
        callKey,
        toolName,
        textFromOmpContent(msg["content"]),
        tsNs,
      )[0]
    : "";
  ctx.parsed.spans.push(
    buildSpanRow({
      harness: OMP_HARNESS,
      tsNs: startNs,
      traceId,
      spanId: makeSpanId(OMP_HARNESS, ctx.sessionId, `tool:${callKey}`),
      parentSpanId: parentId,
      name: `execute_tool ${toolName}`,
      durationNs: durNs,
      hasError: isError,
      statusCode: isError ? "STATUS_CODE_ERROR" : "STATUS_CODE_OK",
      statusMessage: sig,
      attrsString: {
        "gen_ai.operation.name": "execute_tool",
        "gen_ai.conversation.id": ctx.sessionId,
        "gen_ai.tool.name": toolName,
        "gen_ai.tool.call.id": callKey,
        "pi.gen_ai.tool.status": isError ? "error" : "ok",
        "x.host_name": ctx.options.hostName,
      },
    }),
  );
  if (toolName.toLowerCase() === "task") {
    ctx.parsed.spans.push(
      buildSpanRow({
        harness: OMP_HARNESS,
        tsNs: startNs,
        traceId,
        spanId: makeSpanId(OMP_HARNESS, ctx.sessionId, `subagent:${callKey}`),
        parentSpanId: parentId,
        name: "invoke_agent subagent",
        durationNs: durNs,
        attrsString: {
          "gen_ai.conversation.id": ctx.sessionId,
          "x.host_name": ctx.options.hostName,
        },
      }),
    );
  }
}
