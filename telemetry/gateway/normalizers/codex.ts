/**
 * Normalizer for Codex native OTLP log events.
 */

import {
  NOT_SUPPORTED,
  type CanonicalEvent,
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
  type OtlpLogInput,
} from "./envelope";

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
  // Documented Codex strays in packages/facts/sql/signal_support.toml.
  "codex.api_request",
  "codex.conversation_starts",
  "codex.guardian_probe_comparison",
  "codex.websocket_connect",
  "codex.websocket_request",
]);

const RUST_TRACING_SOURCE_EVENT_RE = /^event [^\s:]+\.rs:\d+$/;
const isKnownOrIgnoredCodexEvent = (name: string): boolean =>
  KNOWN_CODEX_EVENTS.has(name) || RUST_TRACING_SOURCE_EVENT_RE.test(name);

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

function resolveCodexSessionId(a: Record<string, unknown>): string {
  return (
    str(a["conversation.id"]) ||
    str(a["thread.id"]) ||
    str(a["session.id"]) ||
    str(a["gen_ai.conversation.id"])
  );
}

function resolveCodexWorkdir(a: Record<string, unknown>): string {
  return str(a["x.workdir"]) || str(a["workdir"]) || str(a["cwd"]);
}

export const codexOtlpNormalizer: TelemetryNormalizer<OtlpLogInput> = {
  harness: "codex",
  normalize(input, ctx): NormalizerResult {
    const driftWarnings =
      input.eventName && !isKnownOrIgnoredCodexEvent(input.eventName)
        ? [`codex: unknown event.name=${input.eventName}`]
        : [];
    const a = input.attrs;
    const base = baseEnvelope({
      harness: input.harness || "codex_cli_rs",
      ts: input.ts,
      sessionId: resolveCodexSessionId(a),
      workdir: resolveCodexWorkdir(a),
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
