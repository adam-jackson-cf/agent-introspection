/**
 * ClickHouse SQL builders for telemetry audits, probe runs, and labeler-version markers.
 *
 * Parity port of SQL queries in `src/agent_introspection/diagnosis/theme_audits.py`.
 */

import { sqlString } from "../core/clickhouse";
import { EFFECTIVE_MODEL_SQL } from "../facts/probes";
import { AUTOMATED_TEST_SESSION } from "../facts/project-buckets";
import {
  type ThemeFilterSpec,
  bucketClassClause,
  filteredTaskMembers,
  hygieneClause,
  normalizeThemeFilterSpec,
  taskWhere,
  themeHarnessClause,
  timeClauses,
  toolWhere,
} from "./theme-queries";

export const HOOK_ELIGIBLE_HARNESSES = ["claude-code", "oh-my-pi"] as const;
export const OUTPUT_TRUNCATION_CHARS = 2086;

export function auditToolCompletenessSql(
  spec: ThemeFilterSpec,
  bucket: string,
): string {
  const norm = normalizeThemeFilterSpec(spec);
  let where = toolWhere(norm, bucket, "tc.");
  if (bucket) where += ` AND tc.project_bucket = ${sqlString(bucket)}`;
  return `
SELECT
    if(tc.project_bucket != '', toString(tc.project_bucket), 'unattributed') AS project_bucket,
    count() AS tool_call_rows,
    countIf(tc.host_name != '') AS host_name_filled_rows,
    countIf(tc.output_length IS NULL) AS output_length_null_rows,
    countIf(
        tc.output_length IS NOT NULL AND tc.output_length >= ${OUTPUT_TRUNCATION_CHARS}
    ) AS output_length_truncated_rows
FROM ${norm.database}.tool_calls_snapshot AS tc
WHERE ${where}
GROUP BY project_bucket
FORMAT JSONEachRow
`;
}

export function auditHookOtelParitySql(
  spec: ThemeFilterSpec,
  bucket: string,
): string {
  const norm = normalizeThemeFilterSpec(spec);
  const eligibleSql = HOOK_ELIGIBLE_HARNESSES.map((h) => sqlString(h)).join(
    ", ",
  );
  let tWhere = `${taskWhere(norm)} AND harness IN (${eligibleSql})`;
  if (bucket) tWhere += ` AND project_bucket = ${sqlString(bucket)}`;
  const bucketExpr =
    "if(sb.project_bucket != '', toString(sb.project_bucket), 'unattributed')";
  const classExpr =
    "if(sb.project_bucket != '', toString(sb.bucket_class), 'unattributed')";
  const hookClauses = [
    ...timeClauses(norm, "hr.ts"),
    themeHarnessClause(norm, "hr."),
    `hr.harness IN (${eligibleSql})`,
    `NOT match(hr.session_id, '${AUTOMATED_TEST_SESSION}')`,
    "hr.session_id != ''",
  ];
  if (bucket) hookClauses.push(`${bucketExpr} = ${sqlString(bucket)}`);
  const bclass = bucketClassClause(norm, classExpr);
  if (bclass) hookClauses.push(bclass);
  if (hygieneClause(norm)) {
    const members = filteredTaskMembers(norm, bucket, "harness, session_id");
    hookClauses.push(`(hr.harness, hr.session_id) IN (${members})`);
  }
  const hookWhere = hookClauses.join(" AND ");
  return `
WITH
    otel AS (
        SELECT DISTINCT
            if(project_bucket != '', toString(project_bucket), 'unattributed') AS project_bucket,
            harness,
            session_id
        FROM ${norm.database}.task_diagnostics_snapshot
        WHERE ${tWhere} AND session_id != ''
    ),
    hooks AS (
        SELECT DISTINCT
            ${bucketExpr} AS project_bucket,
            hr.harness AS harness,
            hr.session_id AS session_id
        FROM ${norm.database}.hook_rows AS hr
        LEFT JOIN ${norm.database}.session_buckets_cache AS sb
            ON sb.session_id = hr.session_id
        WHERE ${hookWhere}
    ),
    combined AS (
        SELECT
            coalesce(
                nullIf(o.project_bucket, ''),
                nullIf(h.project_bucket, ''),
                'unattributed'
            ) AS project_bucket,
            toUInt8(o.session_id != '') AS has_otel,
            toUInt8(h.session_id != '') AS has_hook
        FROM otel AS o
        FULL OUTER JOIN hooks AS h
            ON o.harness = h.harness AND o.session_id = h.session_id
    )
SELECT
    project_bucket,
    countIf(has_hook = 1) AS hook_sessions,
    countIf(has_otel = 1) AS otel_sessions,
    countIf(has_hook = 1 AND has_otel = 1) AS hook_otel_matched_sessions
FROM combined
GROUP BY project_bucket
FORMAT JSONEachRow
`;
}

export function themeTelemetryAuditSql(
  spec: ThemeFilterSpec,
  bucket: string,
): string {
  const norm = normalizeThemeFilterSpec(spec);
  let where = taskWhere(norm);
  if (bucket) where += ` AND project_bucket = ${sqlString(bucket)}`;
  return `
WITH
    labels AS (
        SELECT
            session_id,
            ts AS label_ts,
            classifier_version,
            question_version,
            friction_target
        FROM ${norm.database}.prompt_labels FINAL
        WHERE status = 'labelled' AND session_id != ''
    ),
    scoped_tasks AS (
        SELECT
            session_id,
            start_ts,
            least(start_ts + INTERVAL 5 SECOND, end_ts) AS label_before,
            project_bucket,
            labelled
        FROM ${norm.database}.task_diagnostics_snapshot
        WHERE ${where} AND is_subagent = 0
    )
SELECT
    if(t.project_bucket != '', toString(t.project_bucket), 'unattributed') AS project_bucket,
    count() AS total_tasks,
    countIf(t.labelled = 1) AS labelled_tasks,
    countIf(
        o.session_id != ''
        AND o.label_ts >= t.start_ts - INTERVAL 5 SECOND
        AND o.classifier_version >= 2
    ) AS v2_labelled_tasks,
    countIf(
        o.session_id != ''
        AND o.label_ts >= t.start_ts - INTERVAL 5 SECOND
        AND o.question_version != ''
    ) AS question_version_tasks,
    countIf(
        o.session_id != ''
        AND o.label_ts >= t.start_ts - INTERVAL 5 SECOND
        AND o.friction_target != ''
    ) AS friction_target_tasks,
    countIf(toString(t.project_bucket) IN ('', 'unattributed')) AS unattributed_tasks
FROM scoped_tasks AS t
ASOF LEFT JOIN labels AS o
    ON o.session_id = t.session_id AND t.label_before >= o.label_ts
GROUP BY project_bucket
FORMAT JSONEachRow
`;
}

export function probeRunsSql(
  spec: ThemeFilterSpec,
  recentDays: number,
): string {
  const norm = normalizeThemeFilterSpec(spec);
  const clauses = [...timeClauses(norm, "ts"), themeHarnessClause(norm)];
  const recentCond = norm.until
    ? `ts >= parseDateTime64BestEffort(${sqlString(norm.until)}, 6, 'UTC') - INTERVAL ${recentDays} DAY`
    : `ts >= now64(3) - INTERVAL ${recentDays} DAY`;
  const baselineCond = `NOT (${recentCond})`;
  const completedCond = "exec_status = 'completed'";
  const recentCompleted = `(${recentCond}) AND ${completedCond}`;
  const baselineCompleted = `(${baselineCond}) AND ${completedCond}`;
  const where = clauses.join(" AND ");
  return `
WITH filtered AS (
    SELECT
        harness,
        ${EFFECTIVE_MODEL_SQL} AS model,
        effort,
        probe_id,
        ts,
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
        toFloat64(score) AS score_f
    FROM ${norm.database}.probe_runs FINAL
    WHERE ${where}
)
SELECT
    harness,
    model,
    effort,
    probe_id,
    count() AS runs,
    countIf(${completedCond}) AS completed_runs,
    countIf(exec_status = 'timeout') AS timeout_runs,
    countIf(exec_status NOT IN ('completed', 'timeout')) AS error_runs,
    avgIf(passed_f, ${completedCond}) AS pass_rate,
    avgIf(proactive_f, ${completedCond}) AS proactive_pass_rate,
    avgIf(score_f, ${completedCond}) AS mean_score,
    countIf(${recentCompleted}) AS recent_runs,
    avgIf(passed_f, ${recentCompleted}) AS recent_pass_rate,
    countIf(${baselineCompleted}) AS baseline_runs,
    avgIf(passed_f, ${baselineCompleted}) AS baseline_pass_rate,
    toString(max(ts)) AS last_run_ts
FROM filtered
GROUP BY harness, model, effort, probe_id
ORDER BY harness ASC, model ASC, effort ASC, probe_id ASC
FORMAT JSONEachRow
`;
}

export function labelerVersionRegimeMarkersSql(
  spec: ThemeFilterSpec,
  bucket: string,
): string {
  const norm = normalizeThemeFilterSpec(spec);
  let where = taskWhere(norm);
  if (bucket) where += ` AND project_bucket = ${sqlString(bucket)}`;
  const labelTime = timeClauses(norm, "l.ts").join(" AND ");
  return `
WITH
    bucket_sessions AS (
        SELECT DISTINCT
            if(project_bucket != '', toString(project_bucket), 'unattributed') AS project_bucket,
            session_id
        FROM ${norm.database}.task_diagnostics_snapshot
        WHERE ${where} AND session_id != ''
    )
SELECT
    bs.project_bucket AS project_bucket,
    toString(toDate(l.ts)) AS day,
    l.classifier_version AS classifier_version,
    l.question_version AS question_version,
    count() AS label_rows
FROM ${norm.database}.prompt_labels AS l FINAL
INNER JOIN bucket_sessions AS bs
    ON bs.session_id = l.session_id
WHERE l.status = 'labelled' AND l.session_id != '' AND ${labelTime}
GROUP BY project_bucket, day, classifier_version, question_version
ORDER BY project_bucket ASC, day ASC
FORMAT JSONEachRow
`;
}
