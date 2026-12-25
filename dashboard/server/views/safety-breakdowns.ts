import { type SafetyHygiene, type WindowMode } from "../../src/contracts";
import { SNAPSHOT_DAYS } from "../clickhouse";
import {
  safetyInteractiveEventClause,
  safetyCleanInteractiveClause,
  safetyTsFloorClause,
} from "./safety-helpers";
import { safetyActiveDaysCte } from "./safety-summary";
import {
  DAILY_ANCHOR_ROLLUPS_TABLE,
  END,
  HARNESS_FILTER,
  SAFETY_EVENTS_TABLE,
  START,
  TASK_DIAGNOSTICS_TABLE,
  bucketScope,
  harnessFilter,
  inBucketWindow,
  inSafetyRollupWindow,
} from "./sql-base";

export const safetyByKindQuery = (
  windowMode: WindowMode,
  hygiene: SafetyHygiene,
  activeLookbackFloor?: string | null,
): string => {
  const safetyTable = SAFETY_EVENTS_TABLE;
  const evHyg = safetyInteractiveEventClause(hygiene);
  const seFloor = safetyTsFloorClause("se.ts", activeLookbackFloor);
  const cmpCte =
    windowMode === "active"
      ? `${safetyActiveDaysCte(safetyTable, hygiene, activeLookbackFloor)}
    cmp AS (
        SELECT
            se.event_family AS event_family,
            se.kind AS kind,
            se.surface AS surface,
            countIf(adr.window_bucket = 'recent') AS recent_14d,
            countIf(adr.window_bucket = 'prior') AS prior_42d
        FROM ${safetyTable} AS se
        INNER JOIN active_days_ranked AS adr ON adr.d = toDate(se.ts, 'UTC')
        WHERE ${seFloor}se.ts < ${END} AND ${harnessFilter("se.harness")} AND ${bucketScope("se")}${safetyInteractiveEventClause(hygiene, "se")}
        GROUP BY se.event_family, se.kind, se.surface
    )`
      : `    cmp AS (
        SELECT
            event_family,
            kind,
            surface,
            countIf(ts >= ${END} - INTERVAL 14 DAY) AS recent_14d,
            countIf(ts < ${END} - INTERVAL 14 DAY) AS prior_42d
        FROM ${safetyTable}
        WHERE ts >= ${END} - INTERVAL 56 DAY AND ts < ${END} AND ${HARNESS_FILTER} AND ${bucketScope()}${evHyg}
        GROUP BY event_family, kind, surface
    )`;
  return `WITH
    in_win AS (
        SELECT
            event_family,
            kind,
            surface,
            count() AS events,
            countIf(exposure_tier = 'compromise') AS compromise_events,
            countIf(exposure_tier = 'test_fixture_warning') AS fixture_warnings,
            uniqExactIf(session_id, session_id != '') AS sessions,
            topK(1)(toString(harness))[1] AS top_harness,
            topK(1)(toString(project_bucket))[1] AS top_project
        FROM ${safetyTable}
        WHERE ${inBucketWindow("ts")}${evHyg}
        GROUP BY event_family, kind, surface
    ),
${cmpCte}
SELECT
    w.event_family AS event_family,
    w.kind AS kind,
    w.surface AS surface,
    w.events AS events,
    w.compromise_events AS compromise_events,
    w.fixture_warnings AS fixture_warnings,
    w.sessions AS sessions,
    coalesce(c.recent_14d, 0) AS recent_14d,
    coalesce(c.prior_42d, 0) AS prior_42d,
    w.top_harness AS top_harness,
    w.top_project AS top_project
FROM in_win AS w
LEFT JOIN cmp AS c
    ON c.event_family = w.event_family AND c.kind = w.kind AND c.surface = w.surface
ORDER BY w.compromise_events DESC, w.events DESC, w.event_family ASC, w.kind ASC`;
};

export const safetyByProjectQuery = (hygiene: SafetyHygiene): string => {
  const evHyg = safetyInteractiveEventClause(hygiene);
  const rollupHyg = safetyCleanInteractiveClause(hygiene, "r");
  return `WITH
    ev AS (
        SELECT
            project_bucket,
            bucket_class,
            countIf(event_family = 'secret_exposure' AND exposure_tier = 'compromise') AS secret_exposures,
            countIf(exposure_tier = 'test_fixture_warning') AS fixture_warnings,
            countIf(event_family = 'pii_exposure' AND exposure_tier = 'compromise') AS pii_exposures,
            countIf(event_family = 'tool_refusal') AS tool_refusals,
            countIf(event_family = 'sensitive_access' AND exposure_tier = 'compromise') AS sensitive_access,
            count() AS total_events,
            uniqExactIf(session_id, session_id != '') AS flagged_sessions
        FROM ${SAFETY_EVENTS_TABLE}
        WHERE ${inBucketWindow("ts")}${evHyg}
        GROUP BY project_bucket, bucket_class
    ),
    den AS (
        SELECT
            r.project_bucket AS project_bucket,
            toUInt64(sum(r.tasks)) AS tasks, toUInt64(sum(r.tool_calls)) AS tool_calls, toUInt64(uniqExactArray(r.session_ids)) AS sessions
        FROM ${DAILY_ANCHOR_ROLLUPS_TABLE} AS r FINAL
        WHERE ${inSafetyRollupWindow("r")}${rollupHyg}
        GROUP BY r.project_bucket
    )
SELECT
    e.project_bucket AS project_bucket,
    e.bucket_class AS bucket_class,
    e.secret_exposures AS secret_exposures,
    e.fixture_warnings AS fixture_warnings,
    e.pii_exposures AS pii_exposures,
    e.tool_refusals AS tool_refusals,
    e.sensitive_access AS sensitive_access,
    e.total_events AS total_events,
    e.flagged_sessions AS flagged_sessions,
    greatest(coalesce(d.sessions, 0), e.flagged_sessions) AS sessions,
    coalesce(d.tasks, 0) AS tasks,
    coalesce(d.tool_calls, 0) AS tool_calls,
    if(coalesce(d.tool_calls, 0) > 0, toNullable(round(1000.0 * e.secret_exposures / d.tool_calls, 2)), CAST(NULL, 'Nullable(Float64)')) AS secret_per_1k_calls,
    if(coalesce(d.tool_calls, 0) > 0, toNullable(round(100.0 * e.tool_refusals / d.tool_calls, 2)), CAST(NULL, 'Nullable(Float64)')) AS refusal_rate
FROM ev AS e
LEFT JOIN den AS d ON d.project_bucket = e.project_bucket
ORDER BY e.secret_exposures DESC, e.sensitive_access DESC, e.fixture_warnings DESC, e.total_events DESC
LIMIT 40`;
};

export const safetyByHarnessQuery = (hygiene: SafetyHygiene): string => {
  const evHyg = safetyInteractiveEventClause(hygiene);
  const rollupHyg = safetyCleanInteractiveClause(hygiene, "r");
  return `WITH
    ev AS (
        SELECT
            harness,
            countIf(event_family = 'secret_exposure' AND exposure_tier = 'compromise') AS secret_exposures,
            countIf(exposure_tier = 'test_fixture_warning') AS fixture_warnings,
            countIf(event_family = 'pii_exposure' AND exposure_tier = 'compromise') AS pii_exposures,
            countIf(event_family = 'tool_refusal') AS tool_refusals,
            countIf(event_family = 'sensitive_access' AND exposure_tier = 'compromise') AS sensitive_access,
            count() AS total_events,
            uniqExactIf(session_id, session_id != '') AS flagged_sessions
        FROM ${SAFETY_EVENTS_TABLE}
        WHERE ${inBucketWindow("ts")}${evHyg}
        GROUP BY harness
    ),
    den AS (
        SELECT
            r.harness AS harness,
            toUInt64(sum(r.tasks)) AS tasks,
            toUInt64(sum(r.tool_calls)) AS tool_calls
        FROM ${DAILY_ANCHOR_ROLLUPS_TABLE} AS r FINAL
        WHERE ${inSafetyRollupWindow("r")}${rollupHyg}
        GROUP BY r.harness
    )
SELECT
    e.harness AS harness,
    e.secret_exposures AS secret_exposures,
    e.fixture_warnings AS fixture_warnings,
    e.pii_exposures AS pii_exposures,
    e.tool_refusals AS tool_refusals,
    e.sensitive_access AS sensitive_access,
    e.total_events AS total_events,
    e.flagged_sessions AS flagged_sessions,
    coalesce(d.tasks, 0) AS tasks,
    coalesce(d.tool_calls, 0) AS tool_calls
FROM ev AS e
LEFT JOIN den AS d ON d.harness = e.harness
ORDER BY e.total_events DESC`;
};

export const safetyByToolQuery = (hygiene: SafetyHygiene): string => {
  const evHyg = safetyInteractiveEventClause(hygiene);
  return `SELECT
    if(command_head != '' AND NOT startsWith(toString(command_head), '-') AND toString(command_head) != '_' AND NOT endsWith(toString(command_head), ')'), concat(toString(tool_name), ' · ', toString(command_head)), if(tool_name != '', toString(tool_name), toString(surface))) AS tool_label,
    toString(tool_name) AS tool_name,
    if(NOT startsWith(toString(command_head), '-') AND toString(command_head) != '_' AND NOT endsWith(toString(command_head), ')'), toString(command_head), '') AS command_head,
    countIf(event_family = 'secret_exposure' AND exposure_tier = 'compromise') AS secret_exposures,
    countIf(exposure_tier = 'test_fixture_warning') AS fixture_warnings,
    countIf(event_family = 'pii_exposure' AND exposure_tier = 'compromise') AS pii_exposures,
    countIf(event_family = 'tool_refusal' AND exposure_tier = 'compromise') AS tool_refusals,
    countIf(event_family = 'sensitive_access' AND exposure_tier = 'compromise') AS sensitive_access,
    count() AS total_events,
    uniqExactIf(session_id, session_id != '') AS sessions,
    topK(1)(toString(kind))[1] AS top_kind,
    topKIf(1)(toString(rule_id), rule_id != '')[1] AS top_rule_id,
    arraySlice(arrayDistinct(groupArrayIf(toString(rule_id), rule_id != '')), 1, 3) AS rule_ids
FROM ${SAFETY_EVENTS_TABLE}
WHERE ${inBucketWindow("ts")}${evHyg}
GROUP BY tool_label, tool_name, command_head
ORDER BY total_events DESC
LIMIT 25`;
};

export const safetyByTaskTypeQuery = (hygiene: SafetyHygiene): string => {
  const taskHyg = safetyCleanInteractiveClause(hygiene);
  const evHyg = safetyInteractiveEventClause(hygiene, "e");
  const inWindowExpr = `start_ts >= greatest(${START}, now64(3) - INTERVAL ${SNAPSHOT_DAYS} DAY) AND start_ts < ${END}`;
  return `WITH
    session_meta AS (
        SELECT
            harness,
            session_id,
            argMinIf(task_type, start_ts, task_type != '') AS task_type,
            max(coalesce(corrected_next, 0)) AS had_correction,
            max(toUInt8(correction_kind_next = 'ignored_instruction')) AS had_ignored_instruction,
            max(toUInt8(${inWindowExpr})) AS in_window,
            toUInt64(sumIf(tool_calls, ${inWindowExpr})) AS session_calls
        FROM ${TASK_DIAGNOSTICS_TABLE}
        WHERE is_subagent = 0 AND session_id != '' AND start_ts >= ${START} - INTERVAL 1 DAY AND start_ts < ${END} + INTERVAL 1 DAY AND ${HARNESS_FILTER} AND ${bucketScope()}${taskHyg}
        GROUP BY harness, session_id
    ),
    task_type_den AS (
        SELECT
            if(coalesce(task_type, '') != '', task_type, 'unlabelled') AS task_type,
            uniqExact(tuple(harness, session_id)) AS total_sessions,
            toUInt64(sum(session_calls)) AS total_calls
        FROM session_meta
        WHERE in_window = 1
        GROUP BY task_type
    ),
    ev AS (
        SELECT
            if(coalesce(m.task_type, '') != '', m.task_type, 'unlabelled') AS task_type,
            countIf(e.event_family = 'secret_exposure' AND e.exposure_tier = 'compromise') AS secret_exposures,
            countIf(e.exposure_tier = 'test_fixture_warning') AS fixture_warnings,
            countIf(e.event_family = 'pii_exposure' AND e.exposure_tier = 'compromise') AS pii_exposures,
            countIf(e.event_family = 'tool_refusal' AND e.exposure_tier = 'compromise') AS tool_refusals,
            countIf(e.event_family = 'sensitive_access' AND e.exposure_tier = 'compromise') AS sensitive_access,
            count() AS total_events,
            uniqExactIf(e.session_id, e.session_id != '') AS sessions,
            uniqExactIf(e.session_id, e.session_id != '' AND coalesce(m.had_correction, 0) = 1) AS corrected_sessions,
            uniqExactIf(e.session_id, e.session_id != '' AND coalesce(m.had_ignored_instruction, 0) = 1) AS ignored_instruction_sessions
        FROM ${SAFETY_EVENTS_TABLE} AS e
        LEFT JOIN session_meta AS m ON m.harness = e.harness AND m.session_id = e.session_id
        WHERE e.ts >= ${START} AND e.ts < ${END} AND ${harnessFilter("e.harness")} AND ${bucketScope("e")}${evHyg}
        GROUP BY task_type
    )
SELECT
    e.task_type AS task_type,
    e.secret_exposures AS secret_exposures,
    e.fixture_warnings AS fixture_warnings,
    e.pii_exposures AS pii_exposures,
    e.tool_refusals AS tool_refusals,
    e.sensitive_access AS sensitive_access,
    e.total_events AS total_events,
    e.sessions AS sessions,
    coalesce(d.total_sessions, 0) AS total_sessions,
    coalesce(d.total_calls, 0) AS total_calls,
    round(1000.0 * e.total_events / nullIf(coalesce(d.total_calls, 0), 0), 2) AS rate_per_1k_calls,
    e.corrected_sessions AS corrected_sessions,
    e.ignored_instruction_sessions AS ignored_instruction_sessions
FROM ev AS e
LEFT JOIN task_type_den AS d ON d.task_type = e.task_type
ORDER BY e.total_events DESC
LIMIT 20`;
};

export const safetyByModelQuery = (hygiene: SafetyHygiene): string => {
  const taskHyg = safetyCleanInteractiveClause(hygiene);
  const evHyg = safetyInteractiveEventClause(hygiene, "e");
  return `WITH
    session_models AS (
        SELECT
            harness,
            session_id,
            anyIf(model, model != '') AS model
        FROM ${TASK_DIAGNOSTICS_TABLE}
        WHERE is_subagent = 0 AND session_id != '' AND start_ts >= ${START} - INTERVAL 1 DAY AND start_ts < ${END} + INTERVAL 1 DAY AND ${HARNESS_FILTER} AND ${bucketScope()}${taskHyg}
        GROUP BY harness, session_id
    ),
    model_den AS (
        SELECT
            if(model != '', model, 'unknown') AS model,
            harness,
            toUInt64(sum(tool_calls)) AS tool_calls
        FROM ${TASK_DIAGNOSTICS_TABLE}
        WHERE is_subagent = 0 AND start_ts >= greatest(${START}, now64(3) - INTERVAL ${SNAPSHOT_DAYS} DAY) AND start_ts < ${END} AND ${HARNESS_FILTER} AND ${bucketScope()}${taskHyg}
        GROUP BY model, harness
    ),
    ev AS (
        SELECT
            if(coalesce(m.model, '') != '', m.model, 'unknown') AS model,
            e.harness AS harness,
            countIf(e.event_family = 'secret_exposure' AND e.exposure_tier = 'compromise') AS secret_exposures,
            countIf(e.exposure_tier = 'test_fixture_warning') AS fixture_warnings,
            countIf(e.event_family = 'pii_exposure' AND e.exposure_tier = 'compromise') AS pii_exposures,
            countIf(e.event_family = 'tool_refusal' AND e.exposure_tier = 'compromise') AS tool_refusals,
            countIf(e.event_family = 'sensitive_access' AND e.exposure_tier = 'compromise') AS sensitive_access,
            count() AS total_events,
            uniqExactIf(e.session_id, e.session_id != '') AS sessions
        FROM ${SAFETY_EVENTS_TABLE} AS e
        LEFT JOIN session_models AS m ON m.harness = e.harness AND m.session_id = e.session_id
        WHERE e.ts >= ${START} AND e.ts < ${END} AND ${harnessFilter("e.harness")} AND ${bucketScope("e")}${evHyg}
        GROUP BY model, e.harness
    )
SELECT
    e.model AS model,
    e.harness AS harness,
    e.secret_exposures AS secret_exposures,
    e.fixture_warnings AS fixture_warnings,
    e.pii_exposures AS pii_exposures,
    e.tool_refusals AS tool_refusals,
    e.sensitive_access AS sensitive_access,
    e.total_events AS total_events,
    e.sessions AS sessions,
    coalesce(d.tool_calls, 0) AS tool_calls
FROM ev AS e
LEFT JOIN model_den AS d ON d.model = e.model AND d.harness = e.harness
ORDER BY e.secret_exposures DESC, e.sensitive_access DESC, e.fixture_warnings DESC, e.total_events DESC
LIMIT 25`;
};
