/**
 * ClickHouse DDL, INSERT, and aggregation SQL builders for behavioral probes.
 *
 * Parity port of SQL templates in `src/agent_introspection/facts/probes.py`.
 */

import { insertChunks, sqlString, type SqlRunner } from "../core/clickhouse";

export const DATABASE = "introspection";
export const EFFECTIVE_MODEL_SQL =
  "coalesce(nullIf(model, ''), response_model)";
export const ENSURE_PROBE_SCHEMA_SQL =
  `ALTER TABLE ${DATABASE}.probe_runs ` +
  "ADD COLUMN IF NOT EXISTS execution_status LowCardinality(String) DEFAULT ''";

export const PROBE_RUNS_STRUCTURE =
  "run_id String, ts DateTime64(3, 'UTC'), suite_version String, probe_id String, " +
  "harness String, harness_version String, model String, response_model String, " +
  "effort String, passed UInt8, proactive_passed UInt8, read_before_edit UInt8, " +
  "verified_after_edit UInt8, score Float32, duration_seconds Float64, " +
  "ttft_seconds Nullable(Float64), output_rate Nullable(Float64), " +
  "reasoning_tokens Nullable(Float64), output_tokens Nullable(Float64), " +
  "model_steps UInt32, read_edit_ratio Nullable(Float64), " +
  "execution_status String, details_json String";

export interface HistoryQueryParams {
  readonly days: number;
  readonly recentDays: number;
  readonly harness: string;
  readonly model: string;
  readonly probeId: string;
}

/** Build chunked ClickHouse INSERT statements for `introspection.probe_runs`. */
export function probeInsertStatements(
  rows: readonly Record<string, unknown>[],
): string[] {
  const first = rows[0];
  if (!first) return [];
  const columns = Object.keys(first).join(", ");
  const lines = rows.map((row) => JSON.stringify(row));
  return insertChunks(lines).map(
    (chunkLines) =>
      `INSERT INTO ${DATABASE}.probe_runs (${columns}) ` +
      `SELECT ${columns} FROM format(JSONEachRow, ` +
      `${sqlString(PROBE_RUNS_STRUCTURE)}, ${sqlString(chunkLines.join("\n"))}) ` +
      "SETTINGS date_time_input_format = 'best_effort'",
  );
}

/** Ensure schema compatibility and persist probe run rows to ClickHouse. */
export async function storeProbeRuns(
  runSql: SqlRunner,
  rows: readonly Record<string, unknown>[],
): Promise<number> {
  if (rows.length === 0) return 0;
  await runSql(ENSURE_PROBE_SCHEMA_SQL);
  for (const statement of probeInsertStatements(rows)) {
    await runSql(statement);
  }
  return rows.length;
}

/** Render the ClickHouse probe history aggregation SQL query. */
export function buildHistoryQuery(params: HistoryQueryParams): string {
  const filters = [`ts >= now64(3) - INTERVAL ${Math.trunc(params.days)} DAY`];
  if (params.harness) filters.push(`harness = ${sqlString(params.harness)}`);
  if (params.model) {
    filters.push(`${EFFECTIVE_MODEL_SQL} = ${sqlString(params.model)}`);
  }
  if (params.probeId) filters.push(`probe_id = ${sqlString(params.probeId)}`);
  const whereClause = filters.join(" AND ");
  const recentCond = `ts >= now64(3) - INTERVAL ${Math.trunc(params.recentDays)} DAY`;
  const baselineCond = `ts < now64(3) - INTERVAL ${Math.trunc(params.recentDays)} DAY`;
  const completedCond = "exec_status = 'completed'";
  const recentCompleted = `${recentCond} AND ${completedCond}`;
  const baselineCompleted = `${baselineCond} AND ${completedCond}`;
  return `
WITH filtered AS (
    SELECT
        probe_id,
        ts,
        ${EFFECTIVE_MODEL_SQL} AS effective_model,
        multiIf(
            execution_status != '', execution_status,
            JSONExtractString(details_json, 'status') = 'error',
                if(JSONExtractInt(details_json, 'exit_code') = 127, 'missing_binary', 'exec_error'),
            JSONExtractString(details_json, 'status') != '',
                JSONExtractString(details_json, 'status'),
            'completed'
        ) AS exec_status,
        toFloat64(passed) AS passed_f,
        toFloat64(proactive_passed) AS proactive_f,
        toFloat64(score) AS score_f,
        duration_seconds,
        reasoning_tokens
    FROM ${DATABASE}.probe_runs FINAL
    WHERE ${whereClause}
)
SELECT
    probe_id,
    count() AS runs,
    countIf(${completedCond}) AS completed_runs,
    countIf(exec_status = 'timeout') AS timeout_runs,
    countIf(exec_status NOT IN ('completed', 'timeout')) AS error_runs,
    groupUniqArrayIf(effective_model, effective_model != '') AS effective_models,
    avgIf(passed_f, ${completedCond}) AS pass_rate,
    avgIf(proactive_f, ${completedCond}) AS proactive_pass_rate,
    quantileIf(0.5)(duration_seconds, ${completedCond}) AS median_duration_seconds,
    quantileIf(0.5)(reasoning_tokens, ${completedCond}) AS median_reasoning_tokens,
    quantileIf(0.5)(score_f, ${completedCond}) AS median_score,
    toString(max(ts)) AS last_run_ts,
    countIf(${recentCompleted}) AS recent_runs,
    avgIf(passed_f, ${recentCompleted}) AS recent_pass_rate,
    avgIf(proactive_f, ${recentCompleted}) AS recent_proactive_pass_rate,
    quantileIf(0.5)(score_f, ${recentCompleted}) AS recent_median_score,
    quantileIf(0.5)(duration_seconds, ${recentCompleted}) AS recent_median_duration_seconds,
    quantileIf(0.5)(reasoning_tokens, ${recentCompleted}) AS recent_median_reasoning_tokens,
    countIf(${baselineCompleted}) AS baseline_runs,
    avgIf(passed_f, ${baselineCompleted}) AS baseline_pass_rate,
    avgIf(proactive_f, ${baselineCompleted}) AS baseline_proactive_pass_rate,
    quantileIf(0.5)(score_f, ${baselineCompleted}) AS baseline_median_score,
    quantileIf(0.5)(duration_seconds, ${baselineCompleted}) AS baseline_median_duration_seconds,
    quantileIf(0.5)(reasoning_tokens, ${baselineCompleted}) AS baseline_median_reasoning_tokens
FROM filtered
GROUP BY probe_id
ORDER BY probe_id
FORMAT JSONEachRow
`.trim();
}
