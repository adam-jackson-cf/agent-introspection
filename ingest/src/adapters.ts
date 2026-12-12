/**
 * Per-harness Anti-Corruption Layer adapters converting incoming hook and OTLP
 * payloads into the Canonical Event Specification (`agent-introspection/1`).
 *
 * Each adapter implements `HarnessAdapter` and uses explicit `NOT_SUPPORTED`
 * markers for fields a harness genuinely lacks, plus schema-drift warnings
 * whenever unexpected attribute keys appear.
 */

import {
  CANONICAL_SCHEMA,
  NOT_SUPPORTED,
  type AdapterContext,
  type AdapterResult,
  type CanonicalEvent,
  type HarnessAdapter,
  type SafetyEvent,
} from "../../edge/src/canonical";
import {
  classifyExposureTier,
  commandShape,
  detectGateBypass,
} from "./command-shape";

function str(value: unknown): string {
  return typeof value === "string" ? value : "";
}

const NUMERIC_STRING_RE = /^-?\d+(?:\.\d+)?$/;

function num(value: unknown, fallback = 0): number {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (NUMERIC_STRING_RE.test(trimmed)) {
      const parsed = Number(trimmed);
      if (Number.isFinite(parsed)) return parsed;
    }
  }
  return fallback;
}

function strArray(value: unknown): string[] {
  if (Array.isArray(value)) {
    return value.filter((x): x is string => typeof x === "string");
  }
  if (typeof value === "string" && value.startsWith("[")) {
    try {
      const parsed = JSON.parse(value) as unknown;
      if (Array.isArray(parsed)) {
        return parsed.filter((x): x is string => typeof x === "string");
      }
    } catch {
      return [];
    }
  }
  return [];
}

function baseEnvelope(params: {
  harness: string;
  ts: string;
  sessionId: string;
  rootSessionId?: string;
  turnId?: string;
  workdir?: string;
  ctx: AdapterContext;
}) {
  return {
    schema: CANONICAL_SCHEMA,
    ts: params.ts,
    harness: params.harness,
    harness_version: params.ctx.harnessVersion,
    host_id: params.ctx.hostId,
    session_id: params.sessionId,
    root_session_id: params.rootSessionId || params.sessionId,
    turn_id: params.turnId ?? "",
    workdir: params.workdir ?? "",
    source_mode: params.ctx.sourceMode,
  };
}

function buildSafetyEvents(params: {
  base: ReturnType<typeof baseEnvelope>;
  callId: string;
  kinds: string[];
  surface: string;
  snippet: string;
  targets: string[];
  commandHead: string;
  commandSub?: string;
  segmentCount?: number;
}): SafetyEvent[] {
  const tier = classifyExposureTier({
    targets: params.targets,
    snippet: params.snippet,
    commandHead: params.commandHead,
    ...(params.commandSub !== undefined
      ? { commandSub: params.commandSub }
      : {}),
    ...(params.segmentCount !== undefined
      ? { segmentCount: params.segmentCount }
      : {}),
  });
  const validSurface = (
    [
      "prompt",
      "tool_arguments",
      "tool_output",
      "tool_call",
      "error_output",
      "otel_attr",
    ] as const
  ).includes(params.surface as SafetyEvent["surface"])
    ? (params.surface as SafetyEvent["surface"])
    : "tool_arguments";

  return params.kinds.map((kind) => ({
    ...params.base,
    event_type: "safety_event",
    call_id: params.callId,
    event_family: kind === "email" ? "pii_exposure" : "secret_exposure",
    kind,
    surface: validSurface,
    exposure_tier: tier,
    snippet: params.snippet,
    targets: params.targets,
  }));
}

export interface HookEventInput {
  producer: string;
  session_id: string;
  event_type: string;
  occurred_at: string;
  attrs: Record<string, unknown>;
}

function normalizeHookToolCall(
  harness: string,
  input: HookEventInput,
  ctx: AdapterContext,
): CanonicalEvent[] {
  const attrs = input.attrs;
  const preview = str(attrs["command_preview"]);
  const shape = commandShape(preview);
  const head = str(attrs["command_head"]) || shape.head;
  const sub = str(attrs["command_sub"]) || shape.sub;
  const segments =
    typeof attrs["segments"] === "number" ? attrs["segments"] : shape.segments;
  const kinds =
    strArray(attrs["verification_kinds"]).length > 0
      ? strArray(attrs["verification_kinds"])
      : shape.verification_kinds;
  const gateRun =
    typeof attrs["gate_run"] === "number"
      ? attrs["gate_run"] === 1
      : shape.gate_run === 1;
  const gateBypass =
    typeof attrs["gate_bypass"] === "number"
      ? attrs["gate_bypass"] === 1
      : detectGateBypass(preview, head) === 1;
  const targets = strArray(attrs["targets"]);
  const base = baseEnvelope({
    harness,
    ts: input.occurred_at,
    sessionId: input.session_id,
    workdir: str(attrs["workdir"]),
    ctx,
  });
  const callId = str(attrs["tool_use_id"]);
  const events: CanonicalEvent[] = [
    {
      ...base,
      event_type: "tool_call",
      call_id: callId,
      tool_name: str(attrs["tool_name"]),
      args_hash: str(attrs["arguments_hash"]),
      arguments_length: num(attrs["arguments_length"]),
      targets,
      command_head: head,
      command_sub: sub,
      segment_count: segments,
      verification_kinds: kinds,
      gate_run: gateRun,
      gate_bypass: gateBypass,
    },
  ];
  const expKinds = strArray(attrs["exposure_kinds"]);
  if (expKinds.length > 0) {
    events.push(
      ...buildSafetyEvents({
        base,
        callId,
        kinds: expKinds,
        surface: str(attrs["exposure_surface"]) || "tool_arguments",
        snippet: str(attrs["exposure_snippet"]),
        targets,
        commandHead: head,
        commandSub: sub,
        segmentCount: segments,
      }),
    );
  }
  return events;
}

function normalizeHookToolFailure(
  harness: string,
  input: HookEventInput,
  ctx: AdapterContext,
): CanonicalEvent[] {
  const attrs = input.attrs;
  const base = baseEnvelope({
    harness,
    ts: input.occurred_at,
    sessionId: input.session_id,
    ctx,
  });
  const callId = str(attrs["tool_use_id"]);
  const exitRaw = attrs["exit_code"];
  const exitCode = typeof exitRaw === "number" ? exitRaw : null;
  const events: CanonicalEvent[] = [
    {
      ...base,
      event_type: "tool_result",
      call_id: callId,
      tool_name: str(attrs["tool_name"]),
      outcome: attrs["interrupted"] === 1 ? "aborted" : "failed",
      exit_code: exitCode,
      duration_ms: NOT_SUPPORTED,
      error_signature: str(attrs["failure_signature"]),
      error_signature_hash: str(attrs["failure_signature_hash"]),
      error_class: "",
    },
  ];
  const expKinds = strArray(attrs["exposure_kinds"]);
  if (expKinds.length > 0) {
    events.push(
      ...buildSafetyEvents({
        base,
        callId,
        kinds: expKinds,
        surface: str(attrs["exposure_surface"]) || "error_output",
        snippet: str(attrs["exposure_snippet"]),
        targets: [],
        commandHead: "",
      }),
    );
  }
  return events;
}

function normalizeHookPromptEvent(
  base: ReturnType<typeof baseEnvelope>,
  attrs: Record<string, unknown>,
): CanonicalEvent[] {
  const events: CanonicalEvent[] = [
    {
      ...base,
      event_type: "turn",
      phase: "start",
      duration_ms: NOT_SUPPORTED,
      errored: false,
      interrupted: false,
      thinking_tokens: NOT_SUPPORTED,
      prompt_id: str(attrs["prompt_id"]),
      prompt_hash: "",
    },
  ];
  const expKinds = strArray(attrs["exposure_kinds"]);
  if (expKinds.length > 0) {
    events.push(
      ...buildSafetyEvents({
        base,
        callId: "",
        kinds: expKinds,
        surface: "prompt",
        snippet: str(attrs["exposure_snippet"]),
        targets: [],
        commandHead: "",
      }),
    );
  }
  return events;
}

function optionalNonNegInt(raw: unknown): number | undefined {
  if (typeof raw !== "number" || !Number.isFinite(raw)) return undefined;
  const n = Math.trunc(raw);
  return n >= 0 ? n : undefined;
}

function normalizeHookTurnEnd(
  base: ReturnType<typeof baseEnvelope>,
  eventType: string,
  attrs: Record<string, unknown>,
): CanonicalEvent {
  const latency = attrs["latency_ms"];
  const assistantTextChars = optionalNonNegInt(attrs["assistant_text_chars"]);
  const thinkingChars = optionalNonNegInt(attrs["thinking_chars"]);
  const endsWithQuestion = optionalNonNegInt(attrs["ends_with_question"]);
  const assistantMessages = optionalNonNegInt(attrs["assistant_messages"]);
  return {
    ...base,
    event_type: "turn",
    phase: "end",
    duration_ms: typeof latency === "number" ? latency : NOT_SUPPORTED,
    errored: eventType === "turn_failure",
    interrupted: false,
    thinking_tokens:
      typeof attrs["reasoning_tokens"] === "number"
        ? attrs["reasoning_tokens"]
        : NOT_SUPPORTED,
    prompt_id: str(attrs["prompt_id"]),
    prompt_hash: "",
    response_model: str(attrs["response_model"]),
    stop_reason: str(attrs["stop_reason"]),
    ...(assistantTextChars !== undefined
      ? { assistant_text_chars: assistantTextChars }
      : {}),
    ...(thinkingChars !== undefined ? { thinking_chars: thinkingChars } : {}),
    ...(endsWithQuestion !== undefined
      ? { ends_with_question: endsWithQuestion ? 1 : 0 }
      : {}),
    ...(assistantMessages !== undefined
      ? { assistant_messages: assistantMessages }
      : {}),
  };
}

function normalizeHookOther(
  harness: string,
  input: HookEventInput,
  ctx: AdapterContext,
): CanonicalEvent[] {
  const attrs = input.attrs;
  const base = baseEnvelope({
    harness,
    ts: input.occurred_at,
    sessionId: input.session_id,
    turnId: str(attrs["prompt_id"]),
    ctx,
  });
  if (input.event_type === "prompt_submitted") {
    return normalizeHookPromptEvent(base, attrs);
  }
  if (input.event_type === "turn_stop" || input.event_type === "turn_failure") {
    return [normalizeHookTurnEnd(base, input.event_type, attrs)];
  }
  if (input.event_type === "steer") {
    return [
      {
        ...base,
        event_type: "turn",
        phase: "steer",
        duration_ms: NOT_SUPPORTED,
        errored: false,
        interrupted: false,
        thinking_tokens: NOT_SUPPORTED,
        prompt_id: "",
        prompt_hash: "",
      },
    ];
  }
  return normalizeHookGovernance(base, input, attrs);
}

function normalizeHookGovernance(
  base: ReturnType<typeof baseEnvelope>,
  input: HookEventInput,
  attrs: Record<string, unknown>,
): CanonicalEvent[] {
  if (input.event_type === "compaction") {
    const rawTrigger = str(attrs["trigger"]);
    const trigger =
      rawTrigger === "auto" || rawTrigger === "manual" ? rawTrigger : "unknown";
    return [
      {
        ...base,
        event_type: "compaction",
        trigger,
        tokens_before: NOT_SUPPORTED,
        tokens_after: NOT_SUPPORTED,
      },
    ];
  }
  if (input.event_type === "subagent_start") {
    return [
      {
        ...base,
        event_type: "subagent",
        parent_session_id: input.session_id,
        child_session_id: str(attrs["agent_id"]),
        agent_type: str(attrs["agent_type"]),
      },
    ];
  }
  if (input.event_type === "approval") {
    return [
      {
        ...base,
        event_type: "approval",
        call_id: str(attrs["tool_use_id"]),
        tool_name: str(attrs["tool_name"]),
        decision: attrs["approved"] === 1 ? "approved" : "denied",
        source: "user",
        rule_id: "",
      },
    ];
  }
  return [];
}

function normalizeHookInput(
  harness: string,
  input: HookEventInput,
  ctx: AdapterContext,
): AdapterResult {
  if (input.event_type === "tool_call") {
    return {
      events: normalizeHookToolCall(harness, input, ctx),
      driftWarnings: [],
    };
  }
  if (input.event_type === "tool_failure") {
    return {
      events: normalizeHookToolFailure(harness, input, ctx),
      driftWarnings: [],
    };
  }
  const events = normalizeHookOther(harness, input, ctx);
  const driftWarnings =
    events.length === 0 && input.event_type !== "retry"
      ? [`${harness}: unrecognized hook event_type=${input.event_type}`]
      : [];
  return { events, driftWarnings };
}

export const claudeHookAdapter: HarnessAdapter<HookEventInput> = {
  harness: "claude-code",
  normalize: (input, ctx) => normalizeHookInput("claude-code", input, ctx),
};

export const ompHookAdapter: HarnessAdapter<HookEventInput> = {
  harness: "oh-my-pi",
  normalize: (input, ctx) => normalizeHookInput("oh-my-pi", input, ctx),
};

export interface CodexLogInput {
  harness: string;
  ts: string;
  eventName: string;
  attrs: Record<string, string | number | boolean>;
}

const KNOWN_CODEX_EVENTS = new Set([
  "codex.tool_result",
  "codex.tool_decision",
  "codex.sandbox_outcome",
  "codex.sse_event",
  "codex.user_prompt",
  "codex.agent_communication",
  "codex.startup_phase",
  "codex.turn_ttft",
  "codex.skill_invocation",
]);

function codexToolCallEvent(
  base: ReturnType<typeof baseEnvelope>,
  a: Record<string, string | number | boolean>,
): {
  event: CanonicalEvent;
  head: string;
  sub: string;
  segments: number;
  targets: string[];
} {
  const preview = str(a["x.command_preview"]);
  const shape = commandShape(preview);
  const head = str(a["x.command_head"]) || shape.head;
  const sub = str(a["x.command_sub"]) || shape.sub;
  const segments = num(a["x.segments"], shape.segments);
  const targets = strArray(a["x.targets"]);
  const kinds = strArray(a["x.verification_kinds"]);
  return {
    head,
    sub,
    segments,
    targets,
    event: {
      ...base,
      event_type: "tool_call",
      call_id: str(a["call_id"]),
      tool_name: str(a["tool_name"]),
      args_hash: str(a["x.arguments_hash"]),
      arguments_length: num(a["x.arguments_length"]),
      targets,
      command_head: head,
      command_sub: sub,
      segment_count: segments,
      verification_kinds: kinds.length > 0 ? kinds : shape.verification_kinds,
      gate_run: num(a["x.gate_run"], shape.gate_run) === 1,
      gate_bypass:
        a["x.gate_bypass"] === true ||
        a["x.gate_bypass"] === 1 ||
        str(a["x.gate_bypass"]) === "1" ||
        detectGateBypass(preview, head) === 1,
    },
  };
}

function normalizeCodexToolResult(
  base: ReturnType<typeof baseEnvelope>,
  a: Record<string, string | number | boolean>,
): CanonicalEvent[] {
  const callId = str(a["call_id"]);
  const toolName = str(a["tool_name"]);
  const built = codexToolCallEvent(base, a);
  const exitCode =
    typeof a["x.exit_code"] === "number" ? a["x.exit_code"] : null;
  const failed =
    a["success"] === false ||
    str(a["success"]).toLowerCase() === "false" ||
    (exitCode !== null && exitCode !== 0);
  const events: CanonicalEvent[] = [
    built.event,
    {
      ...base,
      event_type: "tool_result",
      call_id: callId,
      tool_name: toolName,
      outcome: failed ? "failed" : "succeeded",
      exit_code: exitCode,
      duration_ms:
        typeof a["duration_ms"] === "number" ? a["duration_ms"] : NOT_SUPPORTED,
      error_signature: str(a["x.failure_signature"]),
      error_signature_hash: str(a["x.failure_signature_hash"]),
      error_class: "",
    },
  ];
  const expKinds = strArray(a["x.exposure_kinds"]);
  if (expKinds.length > 0) {
    events.push(
      ...buildSafetyEvents({
        base,
        callId,
        kinds: expKinds,
        surface: str(a["x.exposure_surface"]) || "tool_arguments",
        snippet: str(a["x.exposure_snippet"]),
        targets: built.targets,
        commandHead: built.head,
        commandSub: built.sub,
        segmentCount: built.segments,
      }),
    );
  }
  return events;
}

function normalizeCodexGovernance(
  base: ReturnType<typeof baseEnvelope>,
  eventName: string,
  a: Record<string, string | number | boolean>,
): CanonicalEvent[] {
  if (eventName === "codex.tool_decision") {
    const dec = str(a["decision"]).toLowerCase();
    return [
      {
        ...base,
        event_type: "approval",
        call_id: str(a["call_id"]),
        tool_name: str(a["tool_name"]),
        decision:
          dec.includes("approv") || dec === "accept" ? "approved" : "denied",
        source: str(a["source"]).toLowerCase().includes("config")
          ? "policy"
          : "user",
        rule_id: "",
      },
    ];
  }
  if (eventName === "codex.sandbox_outcome") {
    const ok = ["allowed", "ok", "passed", "succeeded", "success"].includes(
      str(a["outcome"]).toLowerCase(),
    );
    return [
      {
        ...base,
        event_type: "approval",
        call_id: str(a["call_id"]),
        tool_name: str(a["tool_name"]),
        decision: ok ? "approved" : "sandbox_denied",
        source: "sandbox",
        rule_id: "",
      },
    ];
  }
  return [];
}

function explicitCodexErrorClass(
  a: Record<string, string | number | boolean>,
): string {
  for (const key of ["error.type", "error_type", "x.error_class"]) {
    const val = str(a[key]);
    if (val) return val;
  }
  return "";
}

function resolveCodexSseErrorClass(params: {
  explicitErr: string;
  isDisconnected: boolean;
  isResponseFailed: boolean;
  errMsg: string;
}): string {
  if (params.explicitErr) return params.explicitErr;
  if (params.isDisconnected) return "stream_disconnected";
  if (params.isResponseFailed) return "response_failed";
  return params.errMsg ? "sse_error" : "";
}

function classifyCodexSseFailure(
  a: Record<string, string | number | boolean>,
): {
  isResponseEvent: boolean;
  isDisconnected: boolean;
  failed: boolean;
  errorClass: string;
} {
  const errMsg = str(a["error.message"]);
  const explicitErr = explicitCodexErrorClass(a);
  const isDisconnected = errMsg
    .toLowerCase()
    .startsWith("stream disconnected before completion");
  const kind = str(a["event.kind"]);
  const isResponseFailed = kind === "response.failed";
  const isResponseEvent =
    "input_token_count" in a ||
    kind === "response.completed" ||
    isResponseFailed ||
    Boolean(errMsg);
  const errorClass = resolveCodexSseErrorClass({
    explicitErr,
    isDisconnected,
    isResponseFailed,
    errMsg,
  });
  return {
    isResponseEvent,
    isDisconnected,
    failed: Boolean(errorClass),
    errorClass,
  };
}

function normalizeCodexSse(
  base: ReturnType<typeof baseEnvelope>,
  a: Record<string, string | number | boolean>,
): CanonicalEvent[] {
  const status = classifyCodexSseFailure(a);
  if (!status.isResponseEvent) return [];
  return [
    {
      ...base,
      event_type: "llm_call",
      model_requested: str(a["model"]),
      model_served: NOT_SUPPORTED,
      reasoning_effort: str(a["model_reasoning_effort"]) || NOT_SUPPORTED,
      service_tier: str(a["service_tier"]) || NOT_SUPPORTED,
      input_tokens: num(a["input_token_count"]),
      cached_input_tokens: num(a["cached_token_count"]),
      cache_creation_tokens: NOT_SUPPORTED,
      cache_ttl_tier: NOT_SUPPORTED,
      output_tokens: num(a["output_token_count"]),
      reasoning_tokens: num(a["reasoning_token_count"]),
      ttft_ms: typeof a["ttft_ms"] === "number" ? a["ttft_ms"] : null,
      duration_ms:
        typeof a["duration_ms"] === "number" ? a["duration_ms"] : null,
      attempt: 1,
      outcome: status.failed ? "failed" : "succeeded",
      error_class: status.errorClass,
      stream_disconnected: status.isDisconnected,
    },
  ];
}

function normalizeCodexUserPrompt(
  base: ReturnType<typeof baseEnvelope>,
  a: Record<string, string | number | boolean>,
  promptExport: boolean,
): CanonicalEvent[] {
  const promptText = promptExport ? str(a["prompt"]) : "";
  const events: CanonicalEvent[] = [
    {
      ...base,
      event_type: "turn",
      phase: "start",
      duration_ms: NOT_SUPPORTED,
      errored: false,
      interrupted: false,
      thinking_tokens: NOT_SUPPORTED,
      prompt_id: str(a["prompt_id"]),
      prompt_hash: str(a["x.prompt_hash"]),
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
  return events;
}

export const codexOtlpAdapter: HarnessAdapter<CodexLogInput> = {
  harness: "codex",
  normalize(input, ctx): AdapterResult {
    const driftWarnings =
      input.eventName && !KNOWN_CODEX_EVENTS.has(input.eventName)
        ? [`codex: unknown event.name=${input.eventName}`]
        : [];
    const a = input.attrs;
    const base = baseEnvelope({
      harness: input.harness || "codex_cli_rs",
      ts: input.ts,
      sessionId: str(a["conversation.id"]),
      workdir: str(a["x.workdir"]),
      ctx,
    });
    if (input.eventName === "codex.tool_result") {
      return { events: normalizeCodexToolResult(base, a), driftWarnings };
    }
    if (input.eventName === "codex.sse_event") {
      return { events: normalizeCodexSse(base, a), driftWarnings };
    }
    if (input.eventName === "codex.user_prompt") {
      return {
        events: normalizeCodexUserPrompt(base, a, ctx.promptExport),
        driftWarnings,
      };
    }
    return {
      events: normalizeCodexGovernance(base, input.eventName, a),
      driftWarnings,
    };
  },
};

function normalizeAgyToolSpan(
  base: ReturnType<typeof baseEnvelope>,
  durationMs: number,
  a: Record<string, string | number | boolean>,
): CanonicalEvent[] {
  const callId = str(a["gen_ai.tool.call.id"]);
  const toolName = str(a["gen_ai.tool.name"]);
  const preview = str(a["agy.command.preview"]);
  const shape = commandShape(preview);
  const head = str(a["agy.command.head"]) || shape.head;
  const targets = strArray(a["agy.tool.targets"]);
  const kinds = strArray(a["agy.command.verification_kinds"]);
  const events: CanonicalEvent[] = [
    {
      ...base,
      event_type: "tool_call",
      call_id: callId,
      tool_name: toolName,
      args_hash: str(a["agy.tool.args_hash"]),
      arguments_length: num(a["agy.tool.args_length"]),
      targets,
      command_head: head,
      command_sub: str(a["agy.command.sub"]) || shape.sub,
      segment_count: num(a["agy.command.segments"], shape.segments),
      verification_kinds: kinds.length > 0 ? kinds : shape.verification_kinds,
      gate_run: a["agy.command.gate_run"] === true || shape.gate_run === 1,
      gate_bypass:
        a["agy.command.gate_bypass"] === true ||
        detectGateBypass(preview, head) === 1,
    },
    {
      ...base,
      event_type: "tool_result",
      call_id: callId,
      tool_name: toolName,
      outcome: str(a["agy.tool.status"]) === "error" ? "failed" : "succeeded",
      exit_code: null,
      duration_ms: durationMs,
      error_signature: str(a["agy.error.signature"]),
      error_signature_hash: str(a["agy.error.signature_hash"]),
      error_class: "",
    },
  ];
  const expKinds = strArray(a["x.exposure_kinds"]);
  if (expKinds.length > 0) {
    events.push(
      ...buildSafetyEvents({
        base,
        callId,
        kinds: expKinds,
        surface: str(a["x.exposure_surface"]) || "tool_arguments",
        snippet: str(a["x.exposure_snippet"]),
        targets,
        commandHead: head,
        commandSub: str(a["agy.command.sub"]) || shape.sub,
        segmentCount: num(a["agy.command.segments"], shape.segments),
      }),
    );
  }
  return events;
}

export interface AgySpanInput {
  name: string;
  ts: string;
  durationMs: number;
  attrs: Record<string, string | number | boolean>;
}

function mapAgyStepOutcome(
  stepStatus: string,
): "succeeded" | "failed" | "cancelled" {
  const upper = stepStatus.toUpperCase();
  if (upper === "CANCELED" || upper === "CANCELLED") return "cancelled";
  if (upper === "ERROR" || upper === "FAILED") return "failed";
  return "succeeded";
}

export const agyAdapter: HarnessAdapter<AgySpanInput> = {
  harness: "antigravity-cli",
  normalize(input, ctx): AdapterResult {
    const a = input.attrs;
    const base = baseEnvelope({
      harness: "antigravity-cli",
      ts: input.ts,
      sessionId: str(a["gen_ai.conversation.id"]),
      rootSessionId:
        str(a["agy.parent_conversation_id"]) ||
        str(a["gen_ai.conversation.id"]),
      workdir: str(a["agy.tool.workdir"]) || str(a["agy.cwd"]),
      ctx,
    });
    if (input.name === "invoke_agent") {
      return {
        events: [
          {
            ...base,
            event_type: "turn",
            phase: "end",
            duration_ms: input.durationMs,
            errored: a["agy.errored"] === true,
            interrupted: a["agy.interrupted"] === true,
            thinking_tokens: NOT_SUPPORTED,
            prompt_id: "",
            prompt_hash: "",
          },
        ],
        driftWarnings: [],
      };
    }
    if (input.name === "chat") {
      const stepStatus = str(a["agy.step_status"]);
      const outcome = mapAgyStepOutcome(stepStatus);
      return {
        events: [
          {
            ...base,
            event_type: "llm_call",
            model_requested: str(a["gen_ai.request.model"]),
            model_served: str(a["gen_ai.response.model"]),
            reasoning_effort: str(a["agy.request.reasoning.effort"]),
            service_tier: NOT_SUPPORTED,
            input_tokens: num(a["gen_ai.usage.input_tokens"]),
            cached_input_tokens: num(a["gen_ai.usage.cache_read.input_tokens"]),
            cache_creation_tokens: NOT_SUPPORTED,
            cache_ttl_tier: NOT_SUPPORTED,
            output_tokens: num(a["gen_ai.usage.output_tokens"]),
            reasoning_tokens: NOT_SUPPORTED,
            ttft_ms: NOT_SUPPORTED,
            duration_ms: input.durationMs,
            attempt: 1,
            outcome,
            error_class: outcome === "succeeded" ? "" : stepStatus,
            stream_disconnected: NOT_SUPPORTED,
          },
        ],
        driftWarnings: [],
      };
    }
    if (input.name.startsWith("execute_tool ")) {
      return {
        events: normalizeAgyToolSpan(base, input.durationMs, a),
        driftWarnings: [],
      };
    }
    return { events: [], driftWarnings: [] };
  },
};

const CLAUDE_API_EVENT_NAMES = new Set([
  "api_request",
  "api_error",
  "api_retries_exhausted",
  "claude_code.api_request",
  "claude_code.api_error",
  "claude_code.api_retries_exhausted",
]);

function resolveClaudeApiErrorClass(
  attrs: Record<string, unknown>,
  eventName: string,
  isErrorEvent: boolean,
): string {
  for (const key of ["error.type", "error_type", "x.error_class", "error"]) {
    const val = str(attrs[key]);
    if (val) return val;
  }
  const statusCode = str(attrs["status_code"]);
  if (statusCode) return `http_${statusCode}`;
  return isErrorEvent ? eventName.replace(/^claude_code\./, "") : "";
}

export function normalizeClaudeApiLog(
  input: CodexLogInput,
  ctx: AdapterContext,
): AdapterResult {
  if (!CLAUDE_API_EVENT_NAMES.has(input.eventName)) {
    return { events: [], driftWarnings: [] };
  }
  const a = input.attrs;
  const base = baseEnvelope({
    harness: "claude-code",
    ts: input.ts,
    sessionId: str(a["session.id"]) || str(a["conversation.id"]),
    turnId: str(a["prompt.id"]),
    workdir: str(a["cwd"]) || str(a["workdir"]),
    ctx,
  });
  const isErrorEvent =
    input.eventName.includes("api_error") ||
    input.eventName.includes("api_retries_exhausted");
  const errClass = resolveClaudeApiErrorClass(a, input.eventName, isErrorEvent);
  const model = str(a["model"]);
  const uncachedInput = num(a["input_tokens"]);
  const cacheRead = num(a["cache_read_tokens"]);
  const cacheCreation = num(a["cache_creation_tokens"]);
  const attempt = Math.max(1, num(a["attempt"], 1));
  return {
    events: [
      {
        ...base,
        event_type: "llm_call",
        model_requested: model,
        model_served: model,
        reasoning_effort: str(a["reasoning_effort"]),
        service_tier: str(a["speed"]) || NOT_SUPPORTED,
        input_tokens: uncachedInput + cacheRead + cacheCreation,
        cached_input_tokens: cacheRead,
        cache_creation_tokens: cacheCreation,
        cache_ttl_tier: NOT_SUPPORTED,
        output_tokens: num(a["output_tokens"]),
        reasoning_tokens: NOT_SUPPORTED,
        ttft_ms: NOT_SUPPORTED,
        duration_ms: num(a["duration_ms"]),
        attempt,
        outcome: isErrorEvent || errClass ? "failed" : "succeeded",
        error_class: errClass,
        stream_disconnected: NOT_SUPPORTED,
      },
    ],
    driftWarnings: [],
  };
}

const CLAUDE_TOOL_RESULT_EVENTS = new Set([
  "tool_result",
  "claude_code.tool_result",
]);

function isClaudeToolFailed(
  a: Record<string, string | number | boolean>,
): boolean {
  const rawSuccess = a["success"];
  if (
    rawSuccess === false ||
    String(rawSuccess ?? "").toLowerCase() === "false"
  ) {
    return true;
  }
  return Boolean(str(a["error.type"]) || str(a["error_type"]));
}

function claudeToolErrorClass(
  a: Record<string, string | number | boolean>,
  failed: boolean,
): string {
  if (!failed) return "";
  for (const key of ["error.type", "error_type", "x.error_class"]) {
    const val = str(a[key]);
    if (val) return val;
  }
  return "tool_error";
}

export function normalizeClaudeToolResultLog(
  input: CodexLogInput,
  ctx: AdapterContext,
): AdapterResult {
  if (!CLAUDE_TOOL_RESULT_EVENTS.has(input.eventName)) {
    return { events: [], driftWarnings: [] };
  }
  const a = input.attrs;
  const failed = isClaudeToolFailed(a);
  const base = baseEnvelope({
    harness: "claude-code",
    ts: input.ts,
    sessionId: str(a["session.id"]) || str(a["conversation.id"]),
    turnId: str(a["prompt.id"]),
    workdir: str(a["cwd"]) || str(a["workdir"]),
    ctx,
  });
  return {
    events: [
      {
        ...base,
        event_type: "tool_result",
        call_id: str(a["tool_use_id"]) || str(a["call_id"]),
        tool_name: str(a["tool_name"]),
        outcome: failed ? "failed" : "succeeded",
        exit_code: failed ? null : 0,
        duration_ms:
          a["duration_ms"] !== undefined
            ? num(a["duration_ms"])
            : NOT_SUPPORTED,
        error_signature: "",
        error_signature_hash: "",
        error_class: claudeToolErrorClass(a, failed),
      },
    ],
    driftWarnings: [],
  };
}

const CLAUDE_TOOL_DECISION_EVENTS = new Set([
  "tool_decision",
  "claude_code.tool_decision",
]);

function mapClaudeDecision(
  raw: string,
): "approved" | "denied" | "policy_blocked" | "sandbox_denied" {
  const lower = raw.toLowerCase();
  if (lower === "policy_blocked" || lower === "blocked") {
    return "policy_blocked";
  }
  if (lower === "sandbox_denied") return "sandbox_denied";
  if (
    lower.startsWith("accept") ||
    lower.startsWith("approv") ||
    lower.startsWith("allow")
  ) {
    return "approved";
  }
  return "denied";
}

function mapClaudeDecisionSource(
  raw: string,
): "user" | "policy" | "sandbox" | "auto" {
  const lower = raw.toLowerCase();
  if (lower.startsWith("user")) return "user";
  if (lower.includes("sandbox")) return "sandbox";
  if (
    lower.includes("config") ||
    lower.includes("policy") ||
    lower.includes("hook") ||
    lower.includes("rule")
  ) {
    return "policy";
  }
  return "auto";
}

export function normalizeClaudeToolDecisionLog(
  input: CodexLogInput,
  ctx: AdapterContext,
): AdapterResult {
  if (!CLAUDE_TOOL_DECISION_EVENTS.has(input.eventName)) {
    return { events: [], driftWarnings: [] };
  }
  const a = input.attrs;
  const base = baseEnvelope({
    harness: "claude-code",
    ts: input.ts,
    sessionId: str(a["session.id"]) || str(a["conversation.id"]),
    turnId: str(a["prompt.id"]),
    workdir: str(a["cwd"]) || str(a["workdir"]),
    ctx,
  });
  return {
    events: [
      {
        ...base,
        event_type: "approval",
        call_id: str(a["tool_use_id"]) || str(a["call_id"]),
        tool_name: str(a["tool_name"]),
        decision: mapClaudeDecision(str(a["decision"])),
        source: mapClaudeDecisionSource(str(a["source"])),
        rule_id: str(a["rule_id"]) || str(a["permission_rule"]),
      },
    ],
    driftWarnings: [],
  };
}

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
  input: CodexLogInput,
  ctx: AdapterContext,
): AdapterResult {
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
  ctx: AdapterContext,
): AdapterResult {
  const a = input.attrs;
  if (!isRootTurnSpan(input.name, Boolean(input.hasParent), a)) {
    return { events: [], driftWarnings: [] };
  }
  const base = baseEnvelope({
    harness: input.harness,
    ts: input.ts,
    sessionId: modelSpanSessionId(a),
    turnId: firstAttrStr(a, ["turn.id", "prompt.id", "prompt_id"]),
    workdir: str(a["cwd"]) || str(a["workdir"]),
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
  ctx: AdapterContext,
): AdapterResult {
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
  ctx: AdapterContext,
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
  ctx: AdapterContext,
): AdapterResult {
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
  ctx: AdapterContext,
): AdapterResult {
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
    workdir: str(a["cwd"]) || str(a["workdir"]),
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
