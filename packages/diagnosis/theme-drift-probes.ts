/**
 * Behavioral probe aggregation and overall drift status resolution for Stage 2 theme packets.
 *
 * Parity port of probe helpers in `src/agent_introspection/diagnosis/theme_drift.py`.
 */

import { type SqlRow, asInt, asOptFloat, roundHalfEven } from "./sql";

export interface ProbeEntrySummary {
  probe_id: string;
  harness: string;
  model: string;
  effort: string;
  runs: number;
  completed_runs: number;
  timeout_runs: number;
  error_runs: number;
  pass_rate: number | null;
  proactive_pass_rate: number | null;
  recent_runs: number;
  recent_pass_rate: number | null;
  baseline_runs: number;
  baseline_pass_rate: number | null;
  pass_rate_delta: number | null;
  last_run_ts: string;
}

export interface BucketProbeSummary {
  available: boolean;
  total_runs: number;
  completed_runs: number;
  pass_rate: number | null;
  probes: ProbeEntrySummary[];
}

export function strOr(value: unknown, fallback: string): string {
  if (
    value === null ||
    value === undefined ||
    value === "" ||
    value === false ||
    value === 0
  ) {
    return fallback;
  }
  if (Array.isArray(value) && value.length === 0) return fallback;
  return String(value);
}

function optRound4(value: number | null): number | null {
  return value !== null ? roundHalfEven(value, 4) : null;
}

/** Resolve effective model name from `model` or `response_model`. */
export function probeEffectiveModel(row: SqlRow): string {
  const primary = strOr(row["model"], "");
  return primary || strOr(row["response_model"], "");
}

/** Format a single probe aggregate row and return summary tuple. */
export function formatProbeEntry(
  row: SqlRow,
): [ProbeEntrySummary, number, number, number | null] {
  const runs = asInt(row["runs"]);
  const completed =
    row["completed_runs"] !== null && row["completed_runs"] !== undefined
      ? asInt(row["completed_runs"])
      : runs;
  const passRate = completed > 0 ? asOptFloat(row["pass_rate"]) : null;
  const proactiveRate =
    completed > 0 ? asOptFloat(row["proactive_pass_rate"]) : null;
  const recRuns = asInt(row["recent_runs"]);
  const baseRuns = asInt(row["baseline_runs"]);
  const recRate = recRuns > 0 ? asOptFloat(row["recent_pass_rate"]) : null;
  const baseRate = baseRuns > 0 ? asOptFloat(row["baseline_pass_rate"]) : null;
  const delta =
    recRate !== null && baseRate !== null
      ? roundHalfEven(recRate - baseRate, 4)
      : null;
  const entry: ProbeEntrySummary = {
    probe_id: strOr(row["probe_id"], ""),
    harness: strOr(row["harness"], ""),
    model: probeEffectiveModel(row),
    effort: strOr(row["effort"], ""),
    runs,
    completed_runs: completed,
    timeout_runs: asInt(row["timeout_runs"]),
    error_runs: asInt(row["error_runs"]),
    pass_rate: optRound4(passRate),
    proactive_pass_rate: optRound4(proactiveRate),
    recent_runs: recRuns,
    recent_pass_rate: optRound4(recRate),
    baseline_runs: baseRuns,
    baseline_pass_rate: optRound4(baseRate),
    pass_rate_delta: delta,
    last_run_ts: strOr(row["last_run_ts"], ""),
  };
  return [entry, runs, completed, passRate];
}

/** Summarize behavioral probe runs matching the bucket's active `(harness, model)` cohorts. */
export function summarizeBucketProbes(
  rootTasks: readonly SqlRow[],
  probeRows: readonly SqlRow[],
): BucketProbeSummary {
  const cohortPairs = new Set<string>();
  for (const task of rootTasks) {
    const harness = strOr(task["harness"], "");
    const model = probeEffectiveModel(task);
    if (harness && model) cohortPairs.add(JSON.stringify([harness, model]));
  }
  const matched = probeRows.filter((row) =>
    cohortPairs.has(
      JSON.stringify([strOr(row["harness"], ""), probeEffectiveModel(row)]),
    ),
  );
  if (matched.length === 0) {
    return {
      available: false,
      total_runs: 0,
      completed_runs: 0,
      pass_rate: null,
      probes: [],
    };
  }
  let totalRuns = 0;
  let totalCompleted = 0;
  let weightedPass = 0.0;
  const probesOut: ProbeEntrySummary[] = [];
  for (const row of matched) {
    const [entry, runs, completed, passRate] = formatProbeEntry(row);
    totalRuns += runs;
    totalCompleted += completed;
    if (completed > 0 && passRate !== null) {
      weightedPass += passRate * completed;
    }
    probesOut.push(entry);
  }
  return {
    available: totalCompleted > 0,
    total_runs: totalRuns,
    completed_runs: totalCompleted,
    pass_rate:
      totalCompleted > 0
        ? roundHalfEven(weightedPass / totalCompleted, 4)
        : null,
    probes: probesOut,
  };
}

function hasProbeRegression(probes: unknown): boolean {
  if (!Array.isArray(probes)) return false;
  return probes.some((item) => {
    if (item === null || typeof item !== "object" || Array.isArray(item)) {
      return false;
    }
    const delta = asOptFloat(
      (item as Record<string, unknown>)["pass_rate_delta"],
    );
    return delta !== null && delta <= -0.15;
  });
}

export interface DriftStratumLike {
  readonly alert?: unknown;
  readonly status?: unknown;
}

export interface DriftProbeSummaryLike {
  readonly available?: unknown;
  readonly probes?: unknown;
}

/** Resolve overall bucket drift status from stratum alerts and probe regression deltas. */
export function resolveDriftOverallStatus(
  strata: readonly DriftStratumLike[],
  probeSummary: DriftProbeSummaryLike,
): string {
  if (strata.some((s) => Boolean(s.alert))) return "drift_detected";
  if (strata.some((s) => String(s.status ?? "") === "ok")) return "stable";
  if (probeSummary.available) {
    return hasProbeRegression(probeSummary.probes)
      ? "probe_regression"
      : "probe_only";
  }
  return "insufficient_data";
}
