/**
 * Canonical Event Specification (`agent-introspection/1`) and compile-time
 * TelemetryNormalizer contract.
 */

export const CANONICAL_SCHEMA = "agent-introspection/1" as const;
export const CANONICAL_SCOPE = "agent-introspection.canonical/1" as const;
export const RELAY_BATCH_SCHEMA = "agent-introspection.relay-batch/1" as const;
export const HOOK_EVENT_SCHEMA = "agent-introspection.hook-event/1" as const;
export const SPOOL_STATUS_SCHEMA =
  "agent-introspection.spool-status/1" as const;

export const NOT_SUPPORTED = "__NOT_SUPPORTED__" as const;
export type NotSupported = typeof NOT_SUPPORTED;
export type SupportedOrMissing<T> = T | NotSupported;

export type SourceMode =
  | "native_otel"
  | "relay_hook"
  | "relay_proxy"
  | "relay_transcript";

export type CanonicalEventType =
  | "turn"
  | "llm_call"
  | "tool_call"
  | "tool_result"
  | "approval"
  | "compaction"
  | "subagent"
  | "safety_event";

export interface CanonicalEnvelopeBase {
  schema: typeof CANONICAL_SCHEMA;
  event_id?: string;
  event_type: CanonicalEventType;
  ts: string;
  harness: string;
  harness_version: string;
  host_id: string;
  session_id: string;
  root_session_id: string;
  turn_id: string;
  workdir: string;
  source_mode: SourceMode;
}

export interface TurnEvent extends CanonicalEnvelopeBase {
  event_type: "turn";
  phase: "start" | "end" | "interrupt" | "steer";
  duration_ms: SupportedOrMissing<number | null>;
  errored: boolean;
  interrupted: boolean;
  thinking_tokens: SupportedOrMissing<number | null>;
  prompt_id: string;
  prompt_hash: string;
  prompt_text?: string;
  response_model?: string;
  stop_reason?: string;
  assistant_text_chars?: number;
  thinking_chars?: number;
  ends_with_question?: number;
  assistant_messages?: number;
}

export interface LlmCallEvent extends CanonicalEnvelopeBase {
  event_type: "llm_call";
  model_requested: string;
  model_served: SupportedOrMissing<string>;
  reasoning_effort: SupportedOrMissing<string>;
  service_tier: SupportedOrMissing<string>;
  input_tokens: number;
  cached_input_tokens: number;
  cache_creation_tokens: SupportedOrMissing<number>;
  cache_ttl_tier: SupportedOrMissing<string>;
  output_tokens: number;
  reasoning_tokens: SupportedOrMissing<number>;
  ttft_ms: SupportedOrMissing<number | null>;
  duration_ms: SupportedOrMissing<number | null>;
  attempt: number;
  outcome: "succeeded" | "failed" | "cancelled";
  error_class: string;
  stream_disconnected: SupportedOrMissing<boolean>;
}

export interface ToolCallEvent extends CanonicalEnvelopeBase {
  event_type: "tool_call";
  call_id: string;
  tool_name: string;
  args_hash: string;
  arguments_length: number;
  targets: string[];
  command_preview?: string;
  command_head: string;
  command_sub: string;
  segment_count: number;
  verification_kinds: string[];
  gate_run: boolean;
  gate_bypass: boolean;
}

export interface ToolResultEvent extends CanonicalEnvelopeBase {
  event_type: "tool_result";
  call_id: string;
  tool_name: string;
  outcome: "succeeded" | "failed" | "aborted" | "refused";
  exit_code: number | null;
  duration_ms: SupportedOrMissing<number | null>;
  error_signature: string;
  error_signature_hash: string;
  error_class: string;
}

export interface ApprovalEvent extends CanonicalEnvelopeBase {
  event_type: "approval";
  call_id: string;
  tool_name: string;
  decision: "approved" | "denied" | "policy_blocked" | "sandbox_denied";
  source: "user" | "policy" | "sandbox" | "auto";
  rule_id: string;
}

export interface CompactionEvent extends CanonicalEnvelopeBase {
  event_type: "compaction";
  trigger: "auto" | "manual" | "unknown";
  tokens_before: SupportedOrMissing<number | null>;
  tokens_after: SupportedOrMissing<number | null>;
}

export interface SubagentEvent extends CanonicalEnvelopeBase {
  event_type: "subagent";
  parent_session_id: string;
  child_session_id: string;
  agent_type: string;
}

export interface SafetyEvent extends CanonicalEnvelopeBase {
  event_type: "safety_event";
  call_id: string;
  event_family:
    | "secret_exposure"
    | "pii_exposure"
    | "tool_refusal"
    | "sensitive_access";
  kind: string;
  surface:
    | "prompt"
    | "tool_arguments"
    | "tool_output"
    | "tool_call"
    | "error_output"
    | "otel_attr";
  exposure_tier: "compromise" | "test_fixture_warning";
  snippet: string;
  targets: string[];
}

export type CanonicalEvent =
  | TurnEvent
  | LlmCallEvent
  | ToolCallEvent
  | ToolResultEvent
  | ApprovalEvent
  | CompactionEvent
  | SubagentEvent
  | SafetyEvent;

export interface NormalizerResult {
  events: CanonicalEvent[];
  driftWarnings: string[];
}

export interface TelemetryNormalizer<TInput = unknown> {
  readonly harness: string;
  normalize(input: TInput, context: NormalizerContext): NormalizerResult;
}

export interface NormalizerContext {
  hostId: string;
  harnessVersion: string;
  sourceMode: SourceMode;
  promptExport: boolean;
}

export type RelaySpoolItemKind =
  | "hook_event"
  | "spool_status"
  | "agy_span"
  | "agy_log"
  | "otlp_logs"
  | "otlp_traces"
  | "otlp_metrics"
  | "omp_prompt";

export interface RelaySpoolItem {
  schema: typeof RELAY_BATCH_SCHEMA;
  kind: RelaySpoolItemKind;
  created_at: string;
  host_id: string;
  relay_version: string;
  payload: Record<string, unknown>;
}
