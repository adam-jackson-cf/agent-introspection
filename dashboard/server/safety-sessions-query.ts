export type SafetySessionsQueryParams = {
  taskDiagnosticsTable: string;
  safetyEventsTable: string;
  start: string;
  end: string;
  harnessFilter: string;
  eventHarnessFilter: string;
  bucketScope: string;
  eventBucketScope: string;
  taskHygiene: string;
  eventHygiene: string;
};

const VALID_CMD_HEAD =
  "NOT startsWith(toString(e.command_head), '-') AND toString(e.command_head) != '_' AND NOT endsWith(toString(e.command_head), ')')";

export const SAFETY_TOOL_KEY_EXPR = `concat(if(e.tool_name != '', toString(e.tool_name), toString(e.surface)), char(31), if(${VALID_CMD_HEAD}, toString(e.command_head), ''))`;

export const SAFETY_TOOL_LABEL_EXPR = `if(e.command_head != '' AND ${VALID_CMD_HEAD}, concat(toString(e.tool_name), ' · ', toString(e.command_head)), if(e.tool_name != '', toString(e.tool_name), toString(e.surface)))`;

export function buildSafetySessionsQuery(p: SafetySessionsQueryParams): string {
  return `WITH
    session_meta AS (
        SELECT
            harness,
            session_id,
            anyIf(model, model != '') AS model,
            anyIf(task_type, task_type != '') AS task_type,
            max(coalesce(corrected_next, 0)) AS had_correction,
            max(toUInt8(correction_kind_next = 'ignored_instruction')) AS had_ignored_instruction
        FROM ${p.taskDiagnosticsTable}
        WHERE is_subagent = 0 AND session_id != '' AND start_ts >= ${p.start} - INTERVAL 1 DAY AND start_ts < ${p.end} + INTERVAL 1 DAY AND ${p.harnessFilter} AND ${p.bucketScope}${p.taskHygiene}
        GROUP BY harness, session_id
    ),
    base AS (
        SELECT
            toString(max(e.ts)) AS ts,
            e.harness AS harness,
            e.session_id AS session_id,
            any(e.project_bucket) AS project_bucket,
            any(e.bucket_class) AS bucket_class,
            coalesce(m.model, '') AS model,
            coalesce(m.task_type, '') AS task_type,
            countIf(e.event_family = 'secret_exposure' AND e.exposure_tier = 'compromise') AS secret_exposures,
            countIf(e.exposure_tier = 'test_fixture_warning') AS fixture_warnings,
            countIf(e.event_family = 'pii_exposure' AND e.exposure_tier = 'compromise') AS pii_exposures,
            countIf(e.event_family = 'tool_refusal' AND e.exposure_tier = 'compromise') AS tool_refusals,
            countIf(e.event_family = 'sensitive_access' AND e.exposure_tier = 'compromise') AS sensitive_access,
            count() AS total_events,
            arrayStringConcat(arraySlice(groupUniqArray(toString(e.kind)), 1, 5), ', ') AS kinds,
            arrayStringConcat(arraySlice(groupUniqArray(toString(e.surface)), 1, 4), ', ') AS surfaces,
            topK(1)(if(e.command_head != '' AND ${VALID_CMD_HEAD}, concat(toString(e.tool_name), ' · ', toString(e.command_head)), toString(e.tool_name)))[1] AS top_tool,
            groupUniqArray(${SAFETY_TOOL_KEY_EXPR}) AS tool_keys,
            groupUniqArray(${SAFETY_TOOL_LABEL_EXPR}) AS tool_labels,
            coalesce(m.had_correction, 0) AS had_correction,
            coalesce(m.had_ignored_instruction, 0) AS had_ignored_instruction
        FROM ${p.safetyEventsTable} AS e
        LEFT JOIN session_meta AS m ON m.harness = e.harness AND m.session_id = e.session_id
        WHERE e.ts >= ${p.start} AND e.ts < ${p.end} AND ${p.eventHarnessFilter} AND ${p.eventBucketScope} AND e.session_id != ''${p.eventHygiene}
        GROUP BY e.harness, e.session_id, m.model, m.task_type, m.had_correction, m.had_ignored_instruction
    ),
    ranked AS (
        SELECT
            *,
            row_number() OVER (ORDER BY secret_exposures DESC, total_events DESC, ts DESC) AS rn_sec,
            row_number() OVER (ORDER BY fixture_warnings DESC, total_events DESC, ts DESC) AS rn_fix,
            row_number() OVER (ORDER BY pii_exposures DESC, total_events DESC, ts DESC) AS rn_pii,
            row_number() OVER (ORDER BY tool_refusals DESC, total_events DESC, ts DESC) AS rn_ref,
            row_number() OVER (ORDER BY sensitive_access DESC, total_events DESC, ts DESC) AS rn_sens
        FROM base
    )
SELECT
    ts,
    harness,
    session_id,
    project_bucket,
    bucket_class,
    model,
    task_type,
    secret_exposures,
    fixture_warnings,
    pii_exposures,
    tool_refusals,
    sensitive_access,
    total_events,
    kinds,
    surfaces,
    top_tool,
    tool_keys,
    tool_labels,
    had_correction,
    had_ignored_instruction
FROM ranked
WHERE (secret_exposures > 0 AND rn_sec <= 30)
   OR (fixture_warnings > 0 AND rn_fix <= 30)
   OR (pii_exposures > 0 AND rn_pii <= 30)
   OR (tool_refusals > 0 AND rn_ref <= 30)
   OR (sensitive_access > 0 AND rn_sens <= 30)
ORDER BY secret_exposures DESC, sensitive_access DESC, fixture_warnings DESC, pii_exposures DESC, tool_refusals DESC, ts DESC
LIMIT 150`;
}
