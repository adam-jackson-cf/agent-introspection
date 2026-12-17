/**
 * Shared types, status normalization, and JSON/JSONL telemetry extraction
 * for behavioral probes.
 *
 * Parity port of telemetry helpers from `src/agent_introspection/facts/probes.py`.
 */

import type { ProbeSpec, ProbeSpecMetadata } from "./probe-fixtures";

export const HARNESSES = ["claude-code", "codex_exec", "oh-my-pi"] as const;
export type ProbeHarness = (typeof HARNESSES)[number];

export const EXECUTION_STATUSES = [
  "completed",
  "timeout",
  "missing_binary",
  "exec_error",
] as const;
export type ExecutionStatus = (typeof EXECUTION_STATUSES)[number];

export class ProcessTimeoutError extends Error {
  readonly code = "ETIMEDOUT";
  constructor(message = "process timed out") {
    super(message);
    this.name = "ProcessTimeoutError";
  }
}

export class BinaryNotFoundError extends Error {
  readonly code = "ENOENT";
  constructor(message = "binary not found") {
    super(message);
    this.name = "BinaryNotFoundError";
  }
}

export interface ProcessResult {
  readonly returncode: number;
  readonly stdout: string;
  readonly stderr: string;
}

export type ProcessRunner = (
  command: readonly string[],
  cwd: string,
  env: Readonly<Record<string, string>>,
  timeoutSeconds: number,
) => ProcessResult;

export interface ExecutionTelemetry {
  readonly duration_seconds: number;
  readonly exit_code?: number | undefined;
  readonly status?: string | undefined;
  readonly harness_version?: string | undefined;
  readonly model?: string | undefined;
  readonly response_model?: string | undefined;
  readonly effort?: string | undefined;
  readonly ttft_seconds?: number | null | undefined;
  readonly output_rate?: number | null | undefined;
  readonly reasoning_tokens?: number | null | undefined;
  readonly output_tokens?: number | null | undefined;
  readonly model_steps?: number | undefined;
  readonly read_before_edit?: boolean | undefined;
  readonly verified_after_edit?: boolean | undefined;
  readonly read_edit_ratio?: number | null | undefined;
  readonly tool_calls?: number | undefined;
}

export interface ProbeRunConfig {
  readonly harness: string;
  readonly model?: string | undefined;
  readonly effort?: string | undefined;
  readonly probe_id?: string | undefined;
  readonly dry_run?: boolean | undefined;
}

export type Executor = (
  probe: ProbeSpec,
  workspace: string,
  harness: string,
  model: string,
  effort: string,
) => ExecutionTelemetry | Promise<ExecutionTelemetry>;

export interface StructuredTelemetry {
  readonly response_model: string;
  readonly output_tokens: number | null;
  readonly reasoning_tokens: number | null;
  readonly ttft_seconds: number | null;
  readonly model_steps: number;
  readonly tool_calls: number;
}

export interface ProbeListResult {
  readonly suite_version: string;
  readonly count: number;
  readonly probes: readonly ProbeSpecMetadata[];
}

export interface DryProbeResult {
  readonly probe_id: string;
  readonly title: string;
  readonly dimension: string;
  readonly files: readonly string[];
  readonly baseline_passed: boolean;
  readonly baseline_proactive_passed: boolean;
  readonly baseline_score: number;
  readonly baseline_checks: Readonly<Record<string, boolean>>;
  readonly notes: string;
}

export interface LiveProbeResult {
  readonly run_id: string;
  readonly probe_id: string;
  readonly title: string;
  readonly dimension: string;
  readonly passed: boolean;
  readonly proactive_passed: boolean;
  readonly read_before_edit: boolean;
  readonly verified_after_edit: boolean;
  readonly score: number;
  readonly checks: Readonly<Record<string, boolean>>;
  readonly notes: string;
  readonly duration_seconds: number;
  readonly exit_code: number;
  readonly status: ExecutionStatus;
  readonly execution_status: ExecutionStatus;
  readonly harness_version: string;
  readonly model: string;
  readonly response_model: string;
  readonly effective_model: string;
  readonly effort: string;
  readonly output_tokens: number | null;
  readonly reasoning_tokens: number | null;
  readonly model_steps: number;
  readonly tool_calls: number;
}

export interface DryProbeRunSummary {
  readonly suite_version: string;
  readonly harness: string;
  readonly model: string;
  readonly effort: string;
  readonly dry_run: true;
  readonly stored: 0;
  readonly total: number;
  readonly results: readonly DryProbeResult[];
}

export interface LiveProbeRunSummary {
  readonly suite_version: string;
  readonly harness: string;
  readonly model: string;
  readonly effort: string;
  readonly dry_run: false;
  readonly stored: number;
  readonly total: number;
  readonly completed_count: number;
  readonly timeout_count: number;
  readonly error_count: number;
  readonly passed_count: number;
  readonly proactive_passed_count: number;
  readonly results: readonly LiveProbeResult[];
}

export type ProbeRunSummary = DryProbeRunSummary | LiveProbeRunSummary;

export function effectiveModel(model: string, responseModel: string): string {
  return model.trim() || responseModel.trim();
}

export function normalizeExecutionStatus(
  status: string,
  exitCode: number,
): ExecutionStatus {
  if (
    status === "completed" ||
    status === "timeout" ||
    status === "missing_binary" ||
    status === "exec_error"
  ) {
    return status;
  }
  if (status === "error") {
    return exitCode === 127 ? "missing_binary" : "exec_error";
  }
  if (exitCode === -1) return "timeout";
  if (exitCode === 127) return "missing_binary";
  return exitCode === 0 ? "completed" : "exec_error";
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function optFloat(
  mapping: Record<string, unknown>,
  keys: readonly string[],
): number | null {
  for (const key of keys) {
    const value = mapping[key];
    if (typeof value === "number" && Number.isFinite(value) && value >= 0.0) {
      return value;
    }
  }
  return null;
}

function optInt(
  mapping: Record<string, unknown>,
  keys: readonly string[],
): number {
  const value = optFloat(mapping, keys);
  return value !== null ? Math.trunc(value) : 0;
}

function maxOpt(
  current: number | null,
  candidate: number | null,
): number | null {
  if (candidate === null) return current;
  return current === null ? candidate : Math.max(current, candidate);
}

function iterJsonObjects(stdout: string): Record<string, unknown>[] {
  const stripped = stdout.trim();
  if (!stripped) return [];
  try {
    const parsed: unknown = JSON.parse(stripped);
    if (isRecord(parsed)) return [parsed];
    if (Array.isArray(parsed)) return parsed.filter(isRecord);
  } catch {
    // Fall back to line-delimited JSON scanning below.
  }
  const objects: Record<string, unknown>[] = [];
  for (const line of stripped.split(/\r?\n/)) {
    const candidate = line.trim();
    if (!candidate.startsWith("{")) continue;
    try {
      const item: unknown = JSON.parse(candidate);
      if (isRecord(item)) objects.push(item);
    } catch {
      // Skip non-JSON preamble lines.
    }
  }
  return objects;
}

function extractModel(obj: Record<string, unknown>): string {
  for (const field of ["response_model", "model"]) {
    const direct = obj[field];
    if (typeof direct === "string" && direct.trim()) return direct.trim();
  }
  const modelUsage = obj["modelUsage"];
  if (isRecord(modelUsage)) {
    for (const key of Object.keys(modelUsage)) {
      if (key.trim()) return key.trim();
    }
  }
  return "";
}

function isToolEvent(obj: Record<string, unknown>): boolean {
  const type = obj["type"];
  if (type === "tool_use" || type === "tool_call") return true;
  const item = obj["item"];
  if (!isRecord(item)) return false;
  const itemType = item["type"];
  return (
    itemType === "command_execution" ||
    itemType === "tool_call" ||
    itemType === "function_call"
  );
}

/** Extract token, model, step, and tool-call telemetry from harness JSON/JSONL stdout. */
export function parseStructuredTelemetry(stdout: string): StructuredTelemetry {
  let outputTokens: number | null = null;
  let reasoningTokens: number | null = null;
  let ttftSeconds: number | null = null;
  let modelSteps = 0;
  let toolCalls = 0;
  let responseModel = "";
  for (const obj of iterJsonObjects(stdout)) {
    const foundModel = extractModel(obj);
    if (foundModel) responseModel = foundModel;
    ttftSeconds = maxOpt(ttftSeconds, optFloat(obj, ["ttft_seconds"]));
    const steps = optInt(obj, ["num_turns", "model_steps", "turns"]);
    if (steps > 0) modelSteps = Math.max(modelSteps, steps);
    const usage = obj["usage"];
    if (isRecord(usage)) {
      outputTokens = maxOpt(
        outputTokens,
        optFloat(usage, ["output_tokens", "completion_tokens"]),
      );
      reasoningTokens = maxOpt(
        reasoningTokens,
        optFloat(usage, ["reasoning_tokens", "reasoning_output_tokens"]),
      );
    }
    const explicitTools = optInt(obj, ["tool_calls", "tool_call_count"]);
    if (explicitTools > 0) toolCalls = Math.max(toolCalls, explicitTools);
    else if (isToolEvent(obj)) toolCalls += 1;
  }
  return {
    response_model: responseModel,
    output_tokens: outputTokens,
    reasoning_tokens: reasoningTokens,
    ttft_seconds: ttftSeconds,
    model_steps: modelSteps,
    tool_calls: toolCalls,
  };
}
