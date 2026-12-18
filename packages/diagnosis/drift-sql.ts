/**
 * ClickHouse SQL query builders for PCA Q + MEWMA and control-chart drift analysis.
 *
 * Parity port of `src/agent_introspection/diagnosis/drift_sql.py`.
 */

import { sqlString } from "../core/clickhouse";
import { AUTOMATED_TEST_SESSION } from "../facts/project-buckets";
import {
  type DriftSpec,
  type FilterSpec,
  driftTotalDays,
  spawnedChildSessionsExclusion,
  taskWhere,
} from "./filters";
import { harnessClause } from "./sql";

export const MULTIVARIATE_ROWS_PER_WINDOW = 5_000;
export const STOP_HOOK_ROWS_PER_WINDOW = 10_000;

export function driftGroupCols(byEffort: boolean): readonly [string, string] {
  if (byEffort) {
    return ["model, harness, effort", "model, harness, effort"];
  }
  return ["model, harness, '' AS effort", "model, harness"];
}

export function driftFilterSpec(cfg: DriftSpec): FilterSpec {
  return {
    days: driftTotalDays(cfg),
    harness: cfg.harness ?? "",
    bucket: cfg.bucket ?? "",
    bucketClass: cfg.bucketClass ?? "",
    includeUnattributed: cfg.includeUnattributed ?? false,
    includeAllClasses: cfg.includeAllClasses ?? false,
    model: cfg.model ?? "",
    database: cfg.database,
  };
}

export function driftTaskStrataSql(cfg: DriftSpec): string {
  const [selectCols, groupCols] = driftGroupCols(cfg.byEffort ?? false);
  const where =
    taskWhere(driftFilterSpec(cfg), { structuralClean: true }) +
    " AND model != '' AND " +
    spawnedChildSessionsExclusion();
  return `
SELECT
    ${selectCols},
    if(task_type = '', 'unlabelled', task_type) AS task_type,
    if(start_ts >= now() - INTERVAL ${cfg.recentDays} DAY, 'recent', 'baseline') AS window,
    count() AS tasks,
    countIf(corrected_next = 1) AS corrected_n,
    countIf(corrected_next IS NOT NULL) AS corrected_den,
    countIf(sentiment_next = 'frustrated') AS frustrated_n,
    countIf(sentiment_next != '') AS frustrated_den,
    countIf(has_loop = 1) AS loop_n,
    countIf(cache_cliff = 1) AS cache_cliff_n,
    quantileExactIf(0.5)(min_cache_rate, min_cache_rate IS NOT NULL) AS min_cache_rate_p50,
    quantileExactIf(0.5)(reasoning_per_step, reasoning_per_step IS NOT NULL)
        AS reasoning_per_step_p50,
    quantileExactIf(0.5)(reasoning_share, reasoning_share IS NOT NULL) AS reasoning_share_p50,
    quantileExact(0.5)(model_steps) AS model_steps_p50,
    quantileExactIf(0.5)(read_edit_ratio, edited_code = 1 AND read_edit_ratio IS NOT NULL)
        AS read_edit_ratio_p50,
    quantileExactIf(0.5)(reads_before_first_edit, edited_code = 1)
        AS reads_before_edit_p50,
    countIf(edited_code = 1 AND blind_edited_files > 0) AS blind_edit_n,
    countIf(edited_code = 1) AS edited_den,
    countIf(edited_code = 1 AND verified_after_last_edit = 1) AS verified_after_edit_n,
    countIf(last_verify_passed = 1) AS green_at_stop_n,
    countIf(last_verify_passed IS NOT NULL) AS green_at_stop_den,
    countIf(followed_by_continue = 1) AS continue_tax_n,
    countIf(followed_by_continue IS NOT NULL) AS continue_tax_den,
    countIf(ask_user_calls > 0) AS ask_user_n,
    countIf(correction_kind_next = 'incomplete') AS incomplete_correction_n,
    countIf(proactive_gap_next >= 0.5) AS proactive_gap_n,
    countIf(proactive_gap_next IS NOT NULL) AS proactive_gap_den
FROM ${cfg.database}.task_diagnostics_snapshot
WHERE ${where}
GROUP BY ${groupCols}, task_type, window
FORMAT JSONEachRow
`;
}

export function driftCallGroupCols(
  byEffort: boolean,
): readonly [string, string] {
  if (byEffort) {
    return [
      "mc.model AS model, mc.harness AS harness, t.effort AS effort",
      "mc.model, mc.harness, t.effort",
    ];
  }
  return [
    "mc.model AS model, mc.harness AS harness, '' AS effort",
    "mc.model, mc.harness",
  ];
}

export function driftCallWhere(cfg: DriftSpec, alias = "mc."): string {
  const clauses = [
    `${alias}ts >= now() - INTERVAL ${driftTotalDays(cfg)} DAY`,
    harnessClause(cfg.harness ?? "", cfg.database, alias),
    `NOT match(${alias}session_id, '${AUTOMATED_TEST_SESSION}')`,
    `${alias}session_id != ''`,
    `${alias}model != ''`,
  ];
  if (cfg.model) {
    clauses.push(`${alias}model = ${sqlString(cfg.model)}`);
  }
  return clauses.join(" AND ");
}

export function driftScopedTasksCte(cfg: DriftSpec): string {
  const where =
    taskWhere(driftFilterSpec(cfg), { structuralClean: true }) +
    " AND model != '' AND session_id != '' AND " +
    spawnedChildSessionsExclusion();
  return `WITH scoped_tasks AS (
    SELECT
        harness,
        session_id,
        model,
        effort,
        start_ts,
        end_ts
    FROM ${cfg.database}.task_diagnostics_snapshot
    WHERE ${where}
)`;
}

export function driftCallsSql(cfg: DriftSpec): string {
  const [selectCols, groupCols] = driftCallGroupCols(cfg.byEffort ?? false);
  const where = driftCallWhere(cfg, "mc.");
  return `
${driftScopedTasksCte(cfg)}
SELECT
    ${selectCols},
    if(mc.ts >= now() - INTERVAL ${cfg.recentDays} DAY, 'recent', 'baseline') AS window,
    count() AS calls,
    countIf(mc.outcome != 'cancelled') AS rated_calls,
    countIf(mc.outcome = 'failed') AS failed_calls,
    quantileExactIf(0.5)(
        mc.ttft_seconds, mc.ttft_seconds IS NOT NULL AND mc.ttft_seconds > 0
    ) AS ttft_p50,
    quantileExactIf(0.5)(
        mc.output_tokens / mc.duration_seconds,
        mc.duration_seconds IS NOT NULL
            AND mc.duration_seconds >= 0.1
            AND mc.output_tokens IS NOT NULL
            AND mc.output_tokens >= 50
    ) AS output_rate
FROM ${cfg.database}.model_calls_snapshot AS mc
ASOF INNER JOIN scoped_tasks AS t
    ON t.harness = mc.harness
    AND t.session_id = mc.session_id
    AND t.model = mc.model
    AND mc.ts >= t.start_ts
WHERE ${where} AND mc.ts <= t.end_ts
GROUP BY ${groupCols}, window
FORMAT JSONEachRow
`;
}

export function driftDailyTasksSql(cfg: DriftSpec): string {
  const [selectCols, groupCols] = driftGroupCols(cfg.byEffort ?? false);
  const where =
    taskWhere(driftFilterSpec(cfg), { structuralClean: true }) +
    " AND model != '' AND " +
    spawnedChildSessionsExclusion();
  return `
SELECT
    toString(toDate(start_ts)) AS day,
    ${selectCols},
    if(start_ts >= now() - INTERVAL ${cfg.recentDays} DAY, 'recent', 'baseline') AS window,
    if(
        countIf(corrected_next IS NOT NULL) > 0,
        100.0 * countIf(corrected_next = 1) / countIf(corrected_next IS NOT NULL),
        NULL
    ) AS corrected_rate,
    quantileExactIf(0.5)(reasoning_per_step, reasoning_per_step IS NOT NULL)
        AS reasoning_per_step_p50,
    quantileExactIf(0.5)(read_edit_ratio, edited_code = 1 AND read_edit_ratio IS NOT NULL)
        AS read_edit_ratio_p50,
    if(
        countIf(edited_code = 1) > 0,
        100.0 * countIf(edited_code = 1 AND verified_after_last_edit = 1)
            / countIf(edited_code = 1),
        NULL
    ) AS verified_after_edit_rate
FROM ${cfg.database}.task_diagnostics_snapshot
WHERE ${where}
GROUP BY day, ${groupCols}, window
ORDER BY day ASC
FORMAT JSONEachRow
`;
}

export function driftDailyCallsSql(cfg: DriftSpec): string {
  const [selectCols, groupCols] = driftCallGroupCols(cfg.byEffort ?? false);
  const where = driftCallWhere(cfg, "mc.");
  return `
${driftScopedTasksCte(cfg)}
SELECT
    toString(toDate(mc.ts)) AS day,
    ${selectCols},
    if(mc.ts >= now() - INTERVAL ${cfg.recentDays} DAY, 'recent', 'baseline') AS window,
    quantileExactIf(0.5)(
        mc.ttft_seconds, mc.ttft_seconds IS NOT NULL AND mc.ttft_seconds > 0
    ) AS ttft_p50,
    quantileExactIf(0.5)(
        mc.output_tokens / mc.duration_seconds,
        mc.duration_seconds IS NOT NULL
            AND mc.duration_seconds >= 0.1
            AND mc.output_tokens IS NOT NULL
            AND mc.output_tokens >= 50
    ) AS output_rate
FROM ${cfg.database}.model_calls_snapshot AS mc
ASOF INNER JOIN scoped_tasks AS t
    ON t.harness = mc.harness
    AND t.session_id = mc.session_id
    AND t.model = mc.model
    AND mc.ts >= t.start_ts
WHERE ${where} AND mc.ts <= t.end_ts
GROUP BY day, ${groupCols}, window
ORDER BY day ASC
FORMAT JSONEachRow
`;
}

export function driftMultivariateTasksSql(cfg: DriftSpec): string {
  const where =
    taskWhere(driftFilterSpec(cfg), { structuralClean: true }) +
    " AND model != '' AND " +
    spawnedChildSessionsExclusion();
  const cohort = "harness, model, effort, service_tier, drift_window";
  return `
SELECT
    harness,
    model,
    effort,
    service_tier,
    drift_window AS window,
    window_total,
    duration_seconds,
    model_steps,
    tool_calls,
    failed_tool_calls,
    reasoning_per_step,
    min_cache_rate,
    peak_input_tokens,
    cost_usd
FROM (
    SELECT
        *,
        count() OVER (PARTITION BY ${cohort}) AS window_total
    FROM (
        SELECT
            harness,
            model,
            effort,
            service_tier,
            start_ts,
            task_id,
            if(start_ts >= now() - INTERVAL ${cfg.recentDays} DAY, 'recent', 'baseline')
                AS drift_window,
            duration_seconds,
            model_steps,
            tool_calls,
            failed_tool_calls,
            coalesce(reasoning_per_step, 0.0) AS reasoning_per_step,
            coalesce(min_cache_rate, 0.0) AS min_cache_rate,
            coalesce(peak_input_tokens, 0.0) AS peak_input_tokens,
            cost_usd
        FROM ${cfg.database}.task_diagnostics_snapshot
        WHERE ${where}
    )
    ORDER BY start_ts DESC, task_id DESC
    LIMIT ${MULTIVARIATE_ROWS_PER_WINDOW} BY ${cohort}
)
ORDER BY start_ts ASC, task_id ASC
FORMAT JSONEachRow
`;
}

export function driftStopHookSql(cfg: DriftSpec): string {
  return `
SELECT hook_window AS window, latency_ms
FROM (
    SELECT
        ts,
        if(ts >= now() - INTERVAL ${cfg.recentDays} DAY, 'recent', 'baseline') AS hook_window,
        multiIf(
            mapContains(attrs_number, 'latency_ms'), attrs_number['latency_ms'],
            mapContains(attrs_number, 'duration_ms'), attrs_number['duration_ms'],
            toFloat64OrNull(attrs_string['latency_ms'])
        ) AS latency_ms
    FROM ${cfg.database}.hook_rows
    WHERE ts >= now() - INTERVAL ${driftTotalDays(cfg)} DAY
        AND ${harnessClause(cfg.harness ?? "", cfg.database)}
        AND NOT match(session_id, '${AUTOMATED_TEST_SESSION}')
        AND event_type = 'turn_stop'
        AND (
            mapContains(attrs_number, 'latency_ms')
            OR mapContains(attrs_number, 'duration_ms')
            OR mapContains(attrs_string, 'latency_ms')
        )
)
ORDER BY ts DESC
LIMIT ${STOP_HOOK_ROWS_PER_WINDOW} BY hook_window
FORMAT JSONEachRow
`;
}
