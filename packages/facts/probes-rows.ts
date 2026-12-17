/**
 * ClickHouse row and live result formatting helpers for behavioral probes.
 *
 * Parity port of `_probe_run_row` and live result shaping from
 * `src/agent_introspection/facts/probes.py`.
 */

import { randomUUID } from "node:crypto";

import { canonicalJsonStringify } from "../core/egress";
import {
  SUITE_VERSION,
  type ProbeGrade,
  type ProbeSpec,
} from "./probe-fixtures";
import {
  effectiveModel,
  normalizeExecutionStatus,
  type ExecutionStatus,
  type ExecutionTelemetry,
  type LiveProbeResult,
  type ProbeRunConfig,
} from "./probes-telemetry";

function buildDetailsJson(
  probe: ProbeSpec,
  grade: ProbeGrade,
  execStatus: ExecutionStatus,
  exitCode: number,
  toolCalls: number,
): string {
  const completed = execStatus === "completed";
  const values = Object.values(grade.checks);
  const details = {
    dimension: probe.dimension,
    status: execStatus,
    exit_code: exitCode,
    checks: completed ? grade.checks : {},
    checks_passed: completed ? values.filter(Boolean).length : 0,
    checks_total: completed ? values.length : 0,
    tool_calls: toolCalls,
  };
  return canonicalJsonStringify(details, { sortKeys: true });
}

function nullableMetric(value: number | null | undefined): number | null {
  return value === undefined ? null : value;
}

function telemetryStrings(
  telemetry: ExecutionTelemetry,
  config: ProbeRunConfig,
) {
  return {
    harnessVersion: telemetry.harness_version ?? "",
    model: config.model || telemetry.model || "",
    responseModel: telemetry.response_model ?? "",
    effort: telemetry.effort || config.effort || "unset",
  };
}

/** Build a ClickHouse `introspection.probe_runs` row without leaking workspace contents. */
export function buildProbeRunRow(
  probe: ProbeSpec,
  grade: ProbeGrade,
  telemetry: ExecutionTelemetry,
  config: ProbeRunConfig,
): Record<string, unknown> {
  const exitCode = Math.trunc(telemetry.exit_code ?? 0);
  const execStatus = normalizeExecutionStatus(
    telemetry.status ?? "completed",
    exitCode,
  );
  const completed = execStatus === "completed";
  const labels = telemetryStrings(telemetry, config);
  const toolCalls = Math.trunc(telemetry.tool_calls ?? 0);
  return {
    run_id: randomUUID(),
    ts: new Date().toISOString(),
    suite_version: SUITE_VERSION,
    probe_id: probe.probe_id,
    harness: config.harness,
    harness_version: labels.harnessVersion,
    model: labels.model,
    response_model: labels.responseModel,
    effort: labels.effort,
    passed: Number(completed && grade.passed),
    proactive_passed: Number(completed && grade.proactive_passed),
    read_before_edit: Number(Boolean(telemetry.read_before_edit)),
    verified_after_edit: Number(Boolean(telemetry.verified_after_edit)),
    score: completed ? Number(grade.score) : 0.0,
    duration_seconds: Number(telemetry.duration_seconds),
    ttft_seconds: nullableMetric(telemetry.ttft_seconds),
    output_rate: nullableMetric(telemetry.output_rate),
    reasoning_tokens: nullableMetric(telemetry.reasoning_tokens),
    output_tokens: nullableMetric(telemetry.output_tokens),
    model_steps: Math.trunc(telemetry.model_steps ?? 0),
    read_edit_ratio: nullableMetric(telemetry.read_edit_ratio),
    execution_status: execStatus,
    details_json: buildDetailsJson(
      probe,
      grade,
      execStatus,
      exitCode,
      toolCalls,
    ),
  };
}

/** Shape a public live probe result from a persisted `probe_runs` row. */
export function liveResultFromRow(
  probe: ProbeSpec,
  grade: ProbeGrade,
  telemetry: ExecutionTelemetry,
  execStatus: ExecutionStatus,
  row: Record<string, unknown>,
): LiveProbeResult {
  const str = (key: string, fallback = ""): string =>
    typeof row[key] === "string" ? (row[key] as string) : fallback;
  const num = (key: string): number =>
    typeof row[key] === "number" ? (row[key] as number) : 0;
  const optNum = (key: string): number | null =>
    typeof row[key] === "number" ? (row[key] as number) : null;
  const rowModel = str("model");
  const rowResponseModel = str("response_model");
  return {
    run_id: str("run_id"),
    probe_id: probe.probe_id,
    title: probe.title,
    dimension: probe.dimension,
    passed: Boolean(row["passed"]),
    proactive_passed: Boolean(row["proactive_passed"]),
    read_before_edit: Boolean(row["read_before_edit"]),
    verified_after_edit: Boolean(row["verified_after_edit"]),
    score: num("score"),
    checks: grade.checks,
    notes: grade.notes,
    duration_seconds: num("duration_seconds"),
    exit_code: Math.trunc(telemetry.exit_code ?? 0),
    status: execStatus,
    execution_status: execStatus,
    harness_version: str("harness_version"),
    model: rowModel,
    response_model: rowResponseModel,
    effective_model: effectiveModel(rowModel, rowResponseModel),
    effort: str("effort", "unset"),
    output_tokens: optNum("output_tokens"),
    reasoning_tokens: optNum("reasoning_tokens"),
    model_steps: num("model_steps"),
    tool_calls: Math.trunc(telemetry.tool_calls ?? 0),
  };
}
