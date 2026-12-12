/**
 * Normalizers for Claude Code native OTLP log events.
 */

import {
  NOT_SUPPORTED,
  type NormalizerContext,
  type NormalizerResult,
} from "../../protocol/canonical";
import { baseEnvelope, num, str, type OtlpLogInput } from "./envelope";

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
  input: OtlpLogInput,
  ctx: NormalizerContext,
): NormalizerResult {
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
  input: OtlpLogInput,
  ctx: NormalizerContext,
): NormalizerResult {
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
  input: OtlpLogInput,
  ctx: NormalizerContext,
): NormalizerResult {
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
