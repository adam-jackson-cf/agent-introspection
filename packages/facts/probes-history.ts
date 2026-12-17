/**
 * Historical probe metrics aggregation and recent-vs-baseline window deltas.
 *
 * Parity port of `history()` from `src/agent_introspection/facts/probes.py`.
 */

import type { SqlRunner } from "../core/clickhouse";
import { PROBES, SUITE_VERSION } from "./probe-fixtures";
import { roundTo } from "./probe-fixtures-runner";
import { buildHistoryQuery } from "./probes-history-sql";

export * from "./probes-history-sql";

const MAX_HISTORY_DAYS = 3650;

const PROBE_DIMENSIONS: ReadonlyMap<string, string> = new Map(
  PROBES.map((probe) => [probe.probe_id, probe.dimension]),
);

export interface ProbeHistoryOptions {
  readonly days?: number | undefined;
  readonly harness?: string | undefined;
  readonly model?: string | undefined;
  readonly probe_id?: string | undefined;
}

export interface ProbeHistoryDelta {
  readonly pass_rate: number | null;
  readonly proactive_pass_rate: number | null;
  readonly median_score: number | null;
  readonly median_duration_seconds: number | null;
  readonly median_reasoning_tokens: number | null;
}

export interface ProbeHistoryEntry {
  readonly probe_id: string;
  readonly dimension: string;
  readonly runs: number;
  readonly completed_runs: number;
  readonly timeout_runs: number;
  readonly error_runs: number;
  readonly effective_models: readonly string[];
  readonly pass_rate: number | null;
  readonly proactive_pass_rate: number | null;
  readonly median_duration_seconds: number | null;
  readonly median_reasoning_tokens: number | null;
  readonly median_score: number | null;
  readonly last_run_ts: string;
  readonly recent_runs: number;
  readonly baseline_runs: number;
  readonly delta: ProbeHistoryDelta;
}

export interface ProbeHistorySummary {
  readonly suite_version: string;
  readonly days: number;
  readonly recent_days: number;
  readonly filters: {
    readonly harness: string;
    readonly model: string;
    readonly probe_id: string;
  };
  readonly total_runs: number;
  readonly completed_runs: number;
  readonly timeout_runs: number;
  readonly error_runs: number;
  readonly overall_pass_rate: number | null;
  readonly overall_proactive_pass_rate: number | null;
  readonly probes: readonly ProbeHistoryEntry[];
}

function safeFloat(value: unknown): number | null {
  if (value === null || value === undefined || typeof value === "boolean") {
    return null;
  }
  const numeric = Number(value);
  return Number.isFinite(numeric) ? numeric : null;
}

function safeInt(value: unknown, fallback = 0): number {
  const numeric = safeFloat(value);
  return numeric === null ? fallback : Math.trunc(numeric);
}

function windowDelta(
  row: Record<string, unknown>,
  metric: string,
  hasBoth: boolean,
  digits = 4,
): number | null {
  if (!hasBoth) return null;
  const recent = safeFloat(row[`recent_${metric}`]);
  const baseline = safeFloat(row[`baseline_${metric}`]);
  if (recent === null || baseline === null) return null;
  return roundTo(recent - baseline, digits);
}

function formatModels(rawModels: unknown): string[] {
  if (!Array.isArray(rawModels)) return [];
  const unique = new Set<string>();
  for (const item of rawModels) {
    const trimmed = String(item).trim();
    if (trimmed) unique.add(trimmed);
  }
  return [...unique].sort();
}

function completedMetric(
  value: unknown,
  hasCompleted: boolean,
  digits = 4,
): number | null {
  if (!hasCompleted) return null;
  return roundTo(safeFloat(value) ?? 0.0, digits);
}

function optionalMetric(
  value: unknown,
  hasCompleted: boolean,
  digits: number,
): number | null {
  if (!hasCompleted) return null;
  const parsed = safeFloat(value);
  return parsed !== null ? roundTo(parsed, digits) : null;
}

function buildDelta(
  row: Record<string, unknown>,
  hasBoth: boolean,
): ProbeHistoryDelta {
  return {
    pass_rate: windowDelta(row, "pass_rate", hasBoth),
    proactive_pass_rate: windowDelta(row, "proactive_pass_rate", hasBoth),
    median_score: windowDelta(row, "median_score", hasBoth),
    median_duration_seconds: windowDelta(
      row,
      "median_duration_seconds",
      hasBoth,
    ),
    median_reasoning_tokens: windowDelta(
      row,
      "median_reasoning_tokens",
      hasBoth,
      2,
    ),
  };
}

function resolveCompletedRuns(
  row: Record<string, unknown>,
  runs: number,
): number {
  const raw = row["completed_runs"];
  return raw != null ? safeInt(raw) : runs;
}

function formatHistoryRow(row: Record<string, unknown>): ProbeHistoryEntry {
  const probeId = String(row["probe_id"] ?? "");
  const runs = safeInt(row["runs"]);
  const completedRuns = resolveCompletedRuns(row, runs);
  const recentRuns = safeInt(row["recent_runs"]);
  const baselineRuns = safeInt(row["baseline_runs"]);
  const hasBoth = recentRuns > 0 && baselineRuns > 0;
  const hasCompleted = completedRuns > 0;
  return {
    probe_id: probeId,
    dimension: PROBE_DIMENSIONS.get(probeId) ?? "",
    runs,
    completed_runs: completedRuns,
    timeout_runs: safeInt(row["timeout_runs"]),
    error_runs: safeInt(row["error_runs"]),
    effective_models: formatModels(row["effective_models"]),
    pass_rate: completedMetric(row["pass_rate"], hasCompleted),
    proactive_pass_rate: completedMetric(
      row["proactive_pass_rate"],
      hasCompleted,
    ),
    median_duration_seconds: completedMetric(
      row["median_duration_seconds"],
      hasCompleted,
    ),
    median_reasoning_tokens: optionalMetric(
      row["median_reasoning_tokens"],
      hasCompleted,
      2,
    ),
    median_score: completedMetric(row["median_score"], hasCompleted),
    last_run_ts: String(row["last_run_ts"] ?? ""),
    recent_runs: recentRuns,
    baseline_runs: baselineRuns,
    delta: buildDelta(row, hasBoth),
  };
}

function weightedRate(
  entries: readonly ProbeHistoryEntry[],
  completedRuns: number,
  pick: (entry: ProbeHistoryEntry) => number | null,
): number | null {
  if (completedRuns <= 0) return null;
  let total = 0;
  for (const entry of entries) {
    const val = pick(entry);
    if (entry.completed_runs > 0 && val !== null) {
      total += val * entry.completed_runs;
    }
  }
  return roundTo(total / completedRuns, 4);
}

function resolveHistoryParams(options: ProbeHistoryOptions = {}) {
  const {
    days = 90,
    harness = "",
    model = "",
    probe_id: probeId = "",
  } = options;
  if (days < 1 || days > MAX_HISTORY_DAYS) {
    throw new Error(`days must be between 1 and ${MAX_HISTORY_DAYS}`);
  }
  return {
    days,
    recentDays: Math.min(7, Math.max(1, Math.floor(days / 3))),
    harness,
    model,
    probeId,
  };
}

/** Query ClickHouse probe history with recent-vs-baseline window deltas. */
export async function probeHistory(
  runSql: SqlRunner,
  options?: ProbeHistoryOptions,
): Promise<ProbeHistorySummary> {
  const params = resolveHistoryParams(options);
  const raw = await runSql(buildHistoryQuery(params));
  const entries = raw
    .split(/\r?\n/)
    .filter((line) => line.trim().length > 0)
    .map((line) =>
      formatHistoryRow(JSON.parse(line) as Record<string, unknown>),
    );
  const totalRuns = entries.reduce((sum, e) => sum + e.runs, 0);
  const completedRuns = entries.reduce((sum, e) => sum + e.completed_runs, 0);
  const timeoutRuns = entries.reduce((sum, e) => sum + e.timeout_runs, 0);
  const errorRuns = entries.reduce((sum, e) => sum + e.error_runs, 0);
  return {
    suite_version: SUITE_VERSION,
    days: params.days,
    recent_days: params.recentDays,
    filters: {
      harness: params.harness,
      model: params.model,
      probe_id: params.probeId,
    },
    total_runs: totalRuns,
    completed_runs: completedRuns,
    timeout_runs: timeoutRuns,
    error_runs: errorRuns,
    overall_pass_rate: weightedRate(entries, completedRuns, (e) => e.pass_rate),
    overall_proactive_pass_rate: weightedRate(
      entries,
      completedRuns,
      (e) => e.proactive_pass_rate,
    ),
    probes: entries,
  };
}
