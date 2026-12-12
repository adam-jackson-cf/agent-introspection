/**
 * Normalizers for native OTLP prompt logs and model/tool/turn spans across harnesses.
 */

import {
  NOT_SUPPORTED,
  type CanonicalEvent,
  type NormalizerContext,
  type NormalizerResult,
  type SafetyEvent,
} from "../../protocol/canonical";
import {
  baseEnvelope,
  buildSafetyEvents,
  num,
  str,
  strArray,
  type OtlpLogInput,
} from "./envelope";

const NATIVE_USER_PROMPT_EVENTS = new Set([
  "omp.user_prompt",
  "agy.user_prompt",
]);

function resolvePromptHarness(eventName: string, harness: string): string {
  if (eventName === "omp.user_prompt") return "oh-my-pi";
  if (eventName === "agy.user_prompt") return "antigravity-cli";
  return harness;
}

function firstAttrStr(
  a: Record<string, string | number | boolean>,
  keys: readonly string[],
): string {
  for (const key of keys) {
    const val = str(a[key]);
    if (val) return val;
  }
  return "";
}

export function normalizeNativeUserPromptLog(
  input: OtlpLogInput,
  ctx: NormalizerContext,
): NormalizerResult {
  if (!NATIVE_USER_PROMPT_EVENTS.has(input.eventName)) {
    return { events: [], driftWarnings: [] };
  }
  const a = input.attrs;
  const harness = resolvePromptHarness(input.eventName, input.harness);
  const sessionId = firstAttrStr(a, [
    "session.id",
    "gen_ai.conversation.id",
    "conversation.id",
  ]);
  const promptId = firstAttrStr(a, ["prompt_id", "prompt.id"]);
  const base = baseEnvelope({
    harness,
    ts: input.ts,
    sessionId,
    rootSessionId: str(a["agy.parent_conversation_id"]) || sessionId,
    turnId: promptId,
    workdir: firstAttrStr(a, ["cwd", "workdir", "agy.cwd"]),
    ctx,
  });
  const promptText = ctx.promptExport
    ? firstAttrStr(a, ["prompt", "prompt_text", "user_prompt", "agy.prompt"])
    : "";
  const events: CanonicalEvent[] = [
    {
      ...base,
      event_type: "turn",
      phase: "start",
      duration_ms: NOT_SUPPORTED,
      errored: false,
      interrupted: false,
      thinking_tokens: NOT_SUPPORTED,
      prompt_id: promptId,
      prompt_hash: firstAttrStr(a, ["x.prompt_hash", "prompt_hash"]),
      ...(promptText ? { prompt_text: promptText } : {}),
    },
  ];
  const expKinds = strArray(a["x.exposure_kinds"]);
  if (expKinds.length > 0) {
    events.push(
      ...buildSafetyEvents({
        base,
        callId: "",
        kinds: expKinds,
        surface: str(a["x.exposure_surface"]) || "prompt",
        snippet: str(a["x.exposure_snippet"]),
        targets: [],
        commandHead: "",
      }),
    );
  }
  return { events, driftWarnings: [] };
}

export interface NativeModelSpanInput {
  harness: string;
  name: string;
  ts: string;
  durationMs: number;
  statusError: string;
  hasParent?: boolean;
  attrs: Record<string, string | number | boolean>;
}

const MODEL_SPAN_OPS = new Set([
  "chat",
  "generate_content",
  "completion",
  "text_completion",
  "inference",
]);

function isModelSpanAttrs(
  name: string,
  a: Record<string, string | number | boolean>,
): boolean {
  const op = str(a["gen_ai.operation.name"]).toLowerCase();
  const lowerName = name.toLowerCase();
  if (
    op === "invoke_agent" ||
    op === "execute_tool" ||
    lowerName.startsWith("invoke_agent") ||
    lowerName.startsWith("execute_tool")
  ) {
    return false;
  }
  if (MODEL_SPAN_OPS.has(op)) return true;
  if (
    lowerName.startsWith("chat ") ||
    lowerName === "chat" ||
    lowerName.startsWith("generate_content")
  ) {
    return true;
  }
  return (
    a["gen_ai.usage.input_tokens"] !== undefined ||
    a["gen_ai.usage.output_tokens"] !== undefined
  );
}

const SPAN_SESSION_ID_KEYS = [
  "gen_ai.conversation.id",
  "conversation.id",
  "thread.id",
  "session.id",
  "omp.session.id",
] as const;

function modelSpanSessionId(
  a: Record<string, string | number | boolean>,
): string {
  for (const key of SPAN_SESSION_ID_KEYS) {
    const val = str(a[key]);
    if (val) return val;
  }
  return "";
}

const SPAN_REASONING_EFFORT_KEYS = [
  "pi.gen_ai.request.reasoning.effort",
  "omp.gen_ai.request.reasoning.effort",
  "gen_ai.request.reasoning_effort",
  "codex.turn.reasoning_effort",
  "reasoning_effort",
] as const;

function modelSpanReasoningEffort(
  a: Record<string, string | number | boolean>,
): string {
  for (const key of SPAN_REASONING_EFFORT_KEYS) {
    const val = str(a[key]);
    if (val) return val;
  }
  return "";
}

function modelSpanReasoningTokens(
  a: Record<string, string | number | boolean>,
): number | typeof NOT_SUPPORTED {
  for (const key of [
    "gen_ai.usage.reasoning.output_tokens",
    "pi.gen_ai.usage.reasoning.output_tokens",
    "omp.gen_ai.usage.reasoning.output_tokens",
    "gen_ai.usage.reasoning_tokens",
    "codex.turn.token_usage.reasoning_output_tokens",
  ]) {
    if (a[key] !== undefined) return num(a[key]);
  }
  return NOT_SUPPORTED;
}

function modelSpanTtftMs(
  a: Record<string, string | number | boolean>,
): number | typeof NOT_SUPPORTED {
  const raw = a["gen_ai.response.time_to_first_chunk"];
  if (raw === undefined) return NOT_SUPPORTED;
  const seconds = num(raw, -1);
  return seconds >= 0 ? Math.round(seconds * 1000) : NOT_SUPPORTED;
}

function isRootTurnSpan(
  name: string,
  hasParent: boolean,
  a: Record<string, string | number | boolean>,
): boolean {
  const lowerName = name.toLowerCase();
  if (
    lowerName === "session_task.turn" ||
    lowerName === "claude_code.interaction"
  ) {
    return true;
  }
  if (hasParent) return false;
  if (lowerName.startsWith("invoke_agent advisor:")) return false;
  if (lowerName === "invoke_agent") return true;
  const op = str(a["gen_ai.operation.name"]).toLowerCase();
  return op === "invoke_agent" && !lowerName.startsWith("invoke_agent ");
}

function isTurnErrored(
  statusError: string,
  a: Record<string, string | number | boolean>,
): boolean {
  if (statusError || str(a["error.type"])) return true;
  for (const key of ["errored", "omp.errored", "pi.errored"]) {
    if (a[key] === true) return true;
  }
  const outcome = (
    str(a["codex.turn.outcome"]) || str(a["outcome"])
  ).toLowerCase();
  return outcome === "error" || outcome === "failed";
}

function isInterruptedTurn(
  a: Record<string, string | number | boolean>,
): boolean {
  for (const key of [
    "interrupted",
    "omp.interrupted",
    "pi.interrupted",
    "codex.turn.interrupted",
  ]) {
    if (a[key] === true) return true;
  }
  const finish =
    str(a["finish_reason"]) ||
    str(a["gen_ai.response.finish_reasons"]) ||
    str(a["codex.turn.outcome"]);
  return finish.toLowerCase().includes("interrupt");
}

export function normalizeNativeTurnSpan(
  input: NativeModelSpanInput,
  ctx: NormalizerContext,
): NormalizerResult {
  const a = input.attrs;
  if (!isRootTurnSpan(input.name, Boolean(input.hasParent), a)) {
    return { events: [], driftWarnings: [] };
  }
  const base = baseEnvelope({
    harness: input.harness,
    ts: input.ts,
    sessionId: modelSpanSessionId(a),
    turnId: firstAttrStr(a, ["turn.id", "prompt.id", "prompt_id"]),
    workdir: firstAttrStr(a, [
      "x.workdir",
      "workdir",
      "cwd",
      "agy.tool.workdir",
      "agy.cwd",
    ]),
    ctx,
  });
  return {
    events: [
      {
        ...base,
        event_type: "turn",
        phase: "end",
        duration_ms: input.durationMs,
        errored: isTurnErrored(input.statusError, a),
        interrupted: isInterruptedTurn(a),
        thinking_tokens: modelSpanReasoningTokens(a),
        prompt_id: firstAttrStr(a, ["prompt.id", "prompt_id", "turn.id"]),
        prompt_hash: firstAttrStr(a, ["prompt.hash", "prompt_hash"]),
      },
    ],
    driftWarnings: [],
  };
}

function isNativeToolSpan(
  name: string,
  a: Record<string, string | number | boolean>,
): boolean {
  const lower = name.toLowerCase();
  if (lower.startsWith("execute_tool ")) return true;
  return str(a["gen_ai.operation.name"]).toLowerCase() === "execute_tool";
}

const REFUSED_TOOL_STATUSES = new Set(["blocked", "policy_blocked", "refused"]);
const ABORTED_TOOL_STATUSES = new Set(["aborted", "cancelled", "canceled"]);
const FAILED_TOOL_STATUSES = new Set(["error", "failed"]);

function resolveNativeToolOutcome(
  statusError: string,
  a: Record<string, string | number | boolean>,
): {
  outcome: "succeeded" | "failed" | "aborted" | "refused";
  errorClass: string;
} {
  const rawStatus = firstAttrStr(a, [
    "pi.gen_ai.tool.status",
    "omp.gen_ai.tool.status",
    "omp.tool.status",
  ]).toLowerCase();
  if (REFUSED_TOOL_STATUSES.has(rawStatus)) {
    return { outcome: "refused", errorClass: "policy_blocked" };
  }
  if (ABORTED_TOOL_STATUSES.has(rawStatus)) {
    return { outcome: "aborted", errorClass: "aborted" };
  }
  const hasErr =
    FAILED_TOOL_STATUSES.has(rawStatus) ||
    Boolean(statusError || str(a["error.type"])) ||
    a["is_error"] === true ||
    a["error"] === true;
  if (hasErr) {
    return {
      outcome: "failed",
      errorClass: str(a["error.type"]) || statusError || "tool_error",
    };
  }
  return { outcome: "succeeded", errorClass: "" };
}

export function normalizeNativeToolSpan(
  input: NativeModelSpanInput,
  ctx: NormalizerContext,
): NormalizerResult {
  const a = input.attrs;
  if (!isNativeToolSpan(input.name, a)) {
    return { events: [], driftWarnings: [] };
  }
  const { outcome, errorClass } = resolveNativeToolOutcome(
    input.statusError,
    a,
  );
  const base = baseEnvelope({
    harness: input.harness,
    ts: input.ts,
    sessionId: modelSpanSessionId(a),
    turnId: firstAttrStr(a, ["turn.id", "prompt.id"]),
    workdir: firstAttrStr(a, ["cwd", "workdir"]),
    ctx,
  });
  const toolName =
    firstAttrStr(a, ["gen_ai.tool.name", "tool_name"]) ||
    input.name.replace(/^execute_tool\s+/i, "");
  return {
    events: [
      {
        ...base,
        event_type: "tool_result",
        call_id: firstAttrStr(a, [
          "gen_ai.tool.call.id",
          "tool_use_id",
          "call_id",
        ]),
        tool_name: toolName,
        outcome,
        exit_code: outcome === "succeeded" ? 0 : null,
        duration_ms: input.durationMs,
        error_signature: "",
        error_signature_hash: "",
        error_class: errorClass,
      },
    ],
    driftWarnings: [],
  };
}

function isAuthoritativeNativeModelSpan(input: NativeModelSpanInput): boolean {
  if (input.name === "handle_responses" || input.harness.startsWith("codex")) {
    return false;
  }
  return isModelSpanAttrs(input.name, input.attrs);
}

export function normalizeSpanSafetyEvents(
  input: NativeModelSpanInput,
  ctx: NormalizerContext,
): SafetyEvent[] {
  const a = input.attrs;
  const expKinds = strArray(a["x.exposure_kinds"]);
  if (expKinds.length === 0) return [];
  const sessionId = modelSpanSessionId(a);
  const base = baseEnvelope({
    harness: input.harness,
    ts: input.ts,
    sessionId,
    rootSessionId: str(a["agy.parent_conversation_id"]) || sessionId,
    turnId: firstAttrStr(a, [
      "turn.id",
      "prompt.id",
      "prompt_id",
      "agy.turn.id",
    ]),
    workdir: firstAttrStr(a, ["cwd", "workdir", "agy.cwd"]),
    ctx,
  });
  return buildSafetyEvents({
    base,
    callId: firstAttrStr(a, [
      "gen_ai.tool.call.id",
      "tool_use_id",
      "call_id",
      "agy.call_id",
    ]),
    kinds: expKinds,
    surface: str(a["x.exposure_surface"]) || "error_output",
    snippet: str(a["x.exposure_snippet"]),
    targets: strArray(a["x.targets"]).length
      ? strArray(a["x.targets"])
      : strArray(a["agy.targets"]).length
        ? strArray(a["agy.targets"])
        : strArray(a["agy.tool.targets"]),
    commandHead: firstAttrStr(a, ["x.command_head", "agy.command.head"]),
    commandSub: firstAttrStr(a, ["x.command_sub", "agy.command.sub"]),
    segmentCount: num(a["x.segments"] ?? a["agy.command.segments"], 1),
  });
}

function resolveClaudeLlmSpanStatus(
  statusError: string,
  a: Record<string, string | number | boolean>,
): { failed: boolean; errorClass: string } {
  const statusCode = num(a["status_code"], 0);
  const explicitFalse =
    a["success"] === false || str(a["success"]).toLowerCase() === "false";
  const failed = Boolean(statusError) || statusCode >= 400 || explicitFalse;
  if (!failed) return { failed: false, errorClass: "" };
  if (statusCode >= 400) {
    return { failed: true, errorClass: `http_${Math.trunc(statusCode)}` };
  }
  const errClass =
    firstAttrStr(a, ["error.type", "error_type", "x.error_class"]) ||
    statusError ||
    "error";
  return { failed: true, errorClass: errClass };
}

export function normalizeClaudeLlmSpan(
  input: NativeModelSpanInput,
  ctx: NormalizerContext,
): NormalizerResult {
  if (input.name !== "claude_code.llm_request") {
    return { events: [], driftWarnings: [] };
  }
  const a = input.attrs;
  const sessionId = modelSpanSessionId(a);
  const base = baseEnvelope({
    harness: "claude-code",
    ts: input.ts,
    sessionId,
    turnId: firstAttrStr(a, ["prompt.id", "prompt_id", "turn.id"]),
    workdir: firstAttrStr(a, ["cwd", "workdir"]),
    ctx,
  });
  const model = firstAttrStr(a, [
    "model",
    "gen_ai.request.model",
    "gen_ai.response.model",
  ]);
  const uncachedInput = num(a["input_tokens"]);
  const cacheRead = num(a["cache_read_tokens"]);
  const cacheCreation = num(a["cache_creation_tokens"]);
  const { failed, errorClass } = resolveClaudeLlmSpanStatus(
    input.statusError,
    a,
  );
  const ttftMs =
    a["ttft_ms"] !== undefined ? num(a["ttft_ms"]) : modelSpanTtftMs(a);
  return {
    events: [
      {
        ...base,
        event_type: "llm_call",
        model_requested: model,
        model_served: model,
        reasoning_effort:
          firstAttrStr(a, ["effort", "reasoning_effort"]) ||
          modelSpanReasoningEffort(a),
        service_tier: str(a["speed"]) || NOT_SUPPORTED,
        input_tokens: uncachedInput + cacheRead + cacheCreation,
        cached_input_tokens: cacheRead,
        cache_creation_tokens: cacheCreation,
        cache_ttl_tier: NOT_SUPPORTED,
        output_tokens:
          a["output_tokens"] !== undefined
            ? num(a["output_tokens"])
            : num(a["gen_ai.usage.output_tokens"]),
        reasoning_tokens: modelSpanReasoningTokens(a),
        ttft_ms: ttftMs,
        duration_ms: input.durationMs,
        attempt: Math.max(1, num(a["attempt"], 1)),
        outcome: failed ? "failed" : "succeeded",
        error_class: errorClass,
        stream_disconnected: NOT_SUPPORTED,
      },
    ],
    driftWarnings: [],
  };
}

export function normalizeNativeModelSpan(
  input: NativeModelSpanInput,
  ctx: NormalizerContext,
): NormalizerResult {
  // Codex llm_call events are authoritatively emitted from codex.sse_event logs
  // (which carry cached/reasoning token splits, service_tier, and disconnect status).
  if (!isAuthoritativeNativeModelSpan(input)) {
    return { events: [], driftWarnings: [] };
  }
  const a = input.attrs;
  const modelReq = str(a["gen_ai.request.model"]) || str(a["model"]);
  const modelRes = str(a["gen_ai.response.model"]) || str(a["model"]);
  const base = baseEnvelope({
    harness: input.harness,
    ts: input.ts,
    sessionId: modelSpanSessionId(a),
    turnId: str(a["turn.id"]) || str(a["prompt.id"]),
    workdir: firstAttrStr(a, [
      "x.workdir",
      "workdir",
      "cwd",
      "agy.tool.workdir",
      "agy.cwd",
    ]),
    ctx,
  });
  const errClass = input.statusError || str(a["error.type"]);
  return {
    events: [
      {
        ...base,
        event_type: "llm_call",
        model_requested: modelReq || modelRes,
        model_served: modelRes || modelReq,
        reasoning_effort: modelSpanReasoningEffort(a),
        service_tier: NOT_SUPPORTED,
        input_tokens: num(a["gen_ai.usage.input_tokens"]),
        cached_input_tokens: num(a["gen_ai.usage.cache_read.input_tokens"]),
        cache_creation_tokens: num(
          a["gen_ai.usage.cache_creation.input_tokens"],
        ),
        cache_ttl_tier: NOT_SUPPORTED,
        output_tokens: num(a["gen_ai.usage.output_tokens"]),
        reasoning_tokens: modelSpanReasoningTokens(a),
        ttft_ms: modelSpanTtftMs(a),
        duration_ms: input.durationMs,
        attempt: 1,
        outcome: errClass ? "failed" : "succeeded",
        error_class: errClass,
        stream_disconnected: NOT_SUPPORTED,
      },
    ],
    driftWarnings: [],
  };
}
