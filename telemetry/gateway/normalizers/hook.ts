/**
 * Normalizers for host-captured Claude Code and OMP hook envelopes.
 */

import {
  NOT_SUPPORTED,
  type CanonicalEvent,
  type NormalizerContext,
  type NormalizerResult,
  type TelemetryNormalizer,
} from "../../protocol/canonical";
import { commandShape, detectGateBypass } from "../../protocol/command-shape";
import {
  baseEnvelope,
  buildSafetyEvents,
  num,
  str,
  strArray,
} from "./envelope";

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
  ctx: NormalizerContext,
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
  ctx: NormalizerContext,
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
  ctx: NormalizerContext,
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
  ctx: NormalizerContext,
): NormalizerResult {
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

export const claudeHookNormalizer: TelemetryNormalizer<HookEventInput> = {
  harness: "claude-code",
  normalize: (input, ctx) => normalizeHookInput("claude-code", input, ctx),
};

export const ompHookNormalizer: TelemetryNormalizer<HookEventInput> = {
  harness: "oh-my-pi",
  normalize: (input, ctx) => normalizeHookInput("oh-my-pi", input, ctx),
};
