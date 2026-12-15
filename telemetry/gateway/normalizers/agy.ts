/**
 * Normalizer for Antigravity CLI spans captured via the relay.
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
} from "./envelope";

function agyToolResultEvent(
  base: ReturnType<typeof baseEnvelope>,
  durationMs: number,
  a: Record<string, string | number | boolean>,
): CanonicalEvent {
  const rawExit = a["agy.command.exit_code"];
  const exitCode =
    typeof rawExit === "number" && Number.isFinite(rawExit) ? rawExit : null;
  const failed =
    str(a["agy.tool.status"]) === "error" ||
    (exitCode !== null && exitCode !== 0);
  return {
    ...base,
    event_type: "tool_result",
    call_id: str(a["gen_ai.tool.call.id"]),
    tool_name: str(a["gen_ai.tool.name"]),
    outcome: failed ? "failed" : "succeeded",
    exit_code: exitCode,
    duration_ms: durationMs,
    error_signature: str(a["agy.error.signature"]),
    error_signature_hash: str(a["agy.error.signature_hash"]),
    error_class: "",
  };
}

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
  const sub = str(a["agy.command.sub"]) || shape.sub;
  const segments = num(a["agy.command.segments"], shape.segments);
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
      command_sub: sub,
      segment_count: segments,
      verification_kinds: kinds.length > 0 ? kinds : shape.verification_kinds,
      gate_run: a["agy.command.gate_run"] === true || shape.gate_run === 1,
      gate_bypass:
        a["agy.command.gate_bypass"] === true ||
        detectGateBypass(preview, head) === 1,
    },
    agyToolResultEvent(base, durationMs, a),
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
        commandSub: sub,
        segmentCount: segments,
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

export const agyNormalizer: TelemetryNormalizer<AgySpanInput> = {
  harness: "antigravity-cli",
  normalize(input, ctx): NormalizerResult {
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
