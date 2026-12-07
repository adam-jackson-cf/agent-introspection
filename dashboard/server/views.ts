import {
  BUCKET_CLASSES,
  HARNESSES,
  TREND_STATES,
  VERIFY_DEPTHS,
  type OverviewVerdict,
  type OverviewVerdictTone,
  type Row,
  type TrendState,
  type ViewId,
  type WindowMode,
} from "../src/contracts";
import { SNAPSHOT_DAYS } from "./clickhouse";
import { EFFORT_ORDER, VERIFICATION_KINDS } from "../src/format";

export type ViewQueries = Record<string, string>;

const USAGE_EVENTS_TABLE = "introspection.usage_events_snapshot";
const TASK_OUTCOMES_TABLE = "introspection.task_outcomes_snapshot";
const TOOL_CALLS_TABLE = "introspection.tool_calls_snapshot";
const USER_SIGNALS_TABLE = "introspection.user_signals_snapshot";
const MODEL_CALLS_TABLE = "introspection.model_calls_snapshot";
const MODEL_CALL_ATTEMPTS_TABLE = "introspection.model_call_attempts_snapshot";
const TASK_LABELS_TABLE = "introspection.task_labels_snapshot";
const HOOK_ROWS_TABLE = "introspection.hook_rows";
const TASK_DIAGNOSTICS_TABLE = "introspection.task_diagnostics_snapshot";
const DAILY_ANCHOR_ROLLUPS_TABLE = "introspection.daily_anchor_rollups";

export const MIN_RATE_N = 20;

const START = "{start:DateTime64(3, 'UTC')}";
const END = "{end:DateTime64(3, 'UTC')}";
export const ENABLED_HARNESSES =
  "(SELECT harness FROM introspection.harnesses WHERE enabled = 1)";
const harnessFilter = (column: string): string =>
  `${column} IN ${ENABLED_HARNESSES} AND ({harness:String} = '' OR ${column} = {harness:String})`;
export const HARNESS_FILTER = harnessFilter("harness");

export const escapeClickHouseString = (value: string): string =>
  value.replace(/\\/g, "\\\\").replace(/'/g, "\\'");

export const bucketFilter = (column = "project_bucket"): string =>
  `({project_bucket:String} = '' OR ${column} = {project_bucket:String})`;
export const bucketClassFilter = (column = "bucket_class"): string =>
  `({bucket_class:String} = '' OR ${column} = {bucket_class:String})`;
export const BUCKET_FILTER = bucketFilter("project_bucket");
export const BUCKET_CLASS_FILTER = bucketClassFilter("bucket_class");

export const bucketScope = (alias = ""): string => {
  const prefix = alias ? `${alias}.` : "";
  return `${bucketFilter(`${prefix}project_bucket`)} AND ${bucketClassFilter(`${prefix}bucket_class`)}`;
};

export const inWindow = (ts: string): string =>
  `${ts} >= ${START} AND ${ts} < ${END} AND ${HARNESS_FILTER}`;
const inWindowOf = (alias: string, ts: string): string =>
  `${alias}.${ts} >= ${START} AND ${alias}.${ts} < ${END} AND ${harnessFilter(`${alias}.harness`)}`;
const inBucketWindow = (ts: string): string =>
  `${inWindow(ts)} AND ${bucketScope()}`;
const inBucketWindowOf = (alias: string, ts: string): string =>
  `${inWindowOf(alias, ts)} AND ${bucketScope(alias)}`;
const inRollupWindow = (alias = "r"): string =>
  `${alias}.date >= toDate(${START}) AND ${alias}.date <= toDate(${END} - INTERVAL 1 SECOND) AND ${harnessFilter(`${alias}.harness`)} AND ${bucketScope(alias)}`;
const BUCKET_UNSET =
  "({project_bucket:String} = '' AND {bucket_class:String} = '')";
const CODEX_SPAWN_SESSIONS_TABLE = "introspection.codex_spawn_sessions";
const CODEX_SPAWN_EDGES = `SELECT
        s.harness AS harness,
        s.child_session_id AS child_session_id,
        s.parent_session_id AS parent_session_id,
        s.spawn_ts AS spawn_ts
    FROM ${CODEX_SPAWN_SESSIONS_TABLE} AS s
    LEFT ANTI JOIN (
        SELECT DISTINCT harness, session_id
        FROM ${TASK_DIAGNOSTICS_TABLE}
        WHERE ${HARNESS_FILTER} AND session_id != ''
    ) AS existing_child
        ON existing_child.harness = s.harness AND existing_child.session_id = s.child_session_id
    WHERE ${harnessFilter("s.harness")}
        AND NOT ${BUCKET_UNSET}
        AND s.spawn_ts >= now64(9) - INTERVAL ${SNAPSHOT_DAYS + 1} DAY
        AND s.spawn_ts < ${END}`;
const inSessionWindow = (table: string): string =>
  `${inWindow("ts")} AND (${BUCKET_UNSET} OR (harness, session_id, ts) IN (
        SELECT x.harness, x.session_id, x.ts
        FROM (SELECT harness, session_id, ts, toDateTime64(ts, 9, 'UTC') AS at FROM ${table}
            WHERE ${inWindow("ts")} AND session_id != '' AND NOT ${BUCKET_UNSET}) AS x
        ASOF INNER JOIN (SELECT harness, session_id, toDateTime64(start_ts, 9, 'UTC') AS start_at,
                toDateTime64(end_ts, 9, 'UTC') AS end_at, project_bucket, bucket_class
            FROM ${TASK_DIAGNOSTICS_TABLE} WHERE ${HARNESS_FILTER} AND session_id != '' AND start_ts < ${END}) AS w
            ON w.harness = x.harness AND w.session_id = x.session_id AND x.at >= w.start_at
        WHERE x.at <= w.end_at AND ${bucketScope("w")}) OR (harness, session_id) IN (
        WITH codex_edges AS (${CODEX_SPAWN_EDGES})
        SELECT e.harness, e.child_session_id
        FROM (
            SELECT
                e1.harness AS harness,
                e1.child_session_id AS child_session_id,
                coalesce(
                    nullIf(e4.parent_session_id, ''),
                    nullIf(e3.parent_session_id, ''),
                    nullIf(e2.parent_session_id, ''),
                    e1.parent_session_id
                ) AS ancestor_session_id,
                toDateTime64(multiIf(
                    e4.parent_session_id != '', e4.spawn_ts,
                    e3.parent_session_id != '', e3.spawn_ts,
                    e2.parent_session_id != '', e2.spawn_ts,
                    e1.spawn_ts
                ), 9, 'UTC') AS root_spawn_at
            FROM codex_edges AS e1
            LEFT JOIN codex_edges AS e2
                ON e2.harness = e1.harness AND e2.child_session_id = e1.parent_session_id
            LEFT JOIN codex_edges AS e3
                ON e3.harness = e1.harness AND e3.child_session_id = e2.parent_session_id
            LEFT JOIN codex_edges AS e4
                ON e4.harness = e1.harness AND e4.child_session_id = e3.parent_session_id
        ) AS e
        ASOF INNER JOIN (SELECT harness, session_id, toDateTime64(start_ts, 9, 'UTC') AS start_at,
                toDateTime64(end_ts, 9, 'UTC') AS end_at, project_bucket, bucket_class
            FROM ${TASK_DIAGNOSTICS_TABLE} WHERE ${HARNESS_FILTER} AND session_id != '' AND start_ts < ${END}) AS w
            ON w.harness = e.harness AND w.session_id = e.ancestor_session_id AND e.root_spawn_at >= w.start_at
        WHERE e.root_spawn_at <= w.end_at AND ${bucketScope("w")}))`;
const taskBucketMember = (alias = ""): string => {
  const prefix = alias ? `${alias}.` : "";
  return `(${BUCKET_UNSET} OR (${prefix}harness, ${prefix}task_id) IN (SELECT harness, task_id FROM ${TASK_DIAGNOSTICS_TABLE} WHERE ${HARNESS_FILTER} AND ${bucketScope()}))`;
};
const inTaskWindow = (ts: string): string =>
  `${inWindow(ts)} AND ${taskBucketMember()}`;
const inTaskWindowOf = (alias: string, ts: string): string =>
  `${inWindowOf(alias, ts)} AND ${taskBucketMember(alias)}`;
const inUnbucketedWindow = (ts: string): string =>
  `${inWindow(ts)} AND ${BUCKET_UNSET}`;
const UNATTRIBUTED = "CAST(NULL, 'Nullable(UInt64)')";
const sumUnlessUnattributed = (column: string): string =>
  `if(countIf(${column} IS NULL) > 0, NULL, sum(${column}))`;

const EXPLICIT = "outcome IN ('succeeded', 'failed', 'aborted')";
const NOT_POLLING =
  "tool NOT IN ('wait', 'write_stdin', 'wait_agent', 'wait_threads', 'collaborationwait_agent', 'sleep', 'get_goal', 'get_usage_limits')";
const VERIFIABLE = "shape_v2 = 1 AND tool_family = 'shell'";
const VERIFIED = `${VERIFIABLE} AND notEmpty(verification_kinds)`;
const APPROVALS = "('approved', 'approved_with_amendment', 'accept')";
const OPERATION = "trimBoth(concat(tool, ' ', command_head, ' ', command_sub))";
export const GENERIC_CLASS = String.raw`^(\\w+(Error|Exception)|Traceback \\(most recent call last\\):|Script (failed|error:?))$`;
const ACTIONABLE = `((occurrences >= 3 AND tasks >= 2 AND days >= 2) OR (occurrences >= 5 AND tasks >= 3))
    AND NOT match(failure_class, '${GENERIC_CLASS}')`;
export const EVALUATION_PATH = String.raw`(^|\\W)(/private)?/(tmp|var/folders)(/|$|[^\\w.-])`;
export const AUTOMATED_TEST_SESSION = String.raw`(?i)(^|[^a-z0-9])(pytest|ephemeral|slow[_-]?seam|smoke[_-]?test|e2e[_-]?test|test[_-]?session)($|[^a-z0-9])`;
export const outsideEvaluation = (
  alias: string,
) => `NOT match(${alias}.workdir, '${EVALUATION_PATH}')
        AND NOT match(${alias}.failure_signature, '${EVALUATION_PATH}')
        AND NOT match(${alias}.session_id, '${AUTOMATED_TEST_SESSION}')
        AND (${alias}.harness, ${alias}.session_id) NOT IN (SELECT harness, session_id
            FROM ${TOOL_CALLS_TABLE} WHERE session_id != '' AND workdir != ''
            GROUP BY harness, session_id
            HAVING min(match(workdir, '${EVALUATION_PATH}')) = 1)
        AND NOT (${alias}.harness = 'codex_exec'
            AND (${alias}.session_id = '' OR (${alias}.harness, ${alias}.session_id) NOT IN (
                SELECT harness, session_id FROM ${TOOL_CALLS_TABLE}
                WHERE harness = 'codex_exec' AND session_id != '' AND workdir != ''
                    AND NOT match(workdir, '${EVALUATION_PATH}'))))`;
const NEXT_PROMPT = "harness != 'codex_exec'";

const failures = (
  where: string,
) => `SELECT c.harness AS harness, c.tool_family AS tool_family,
        c.failure_class AS failure_class, c.task_id AS task_id, c.ts AS ts, c.tool AS tool
    FROM ${TOOL_CALLS_TABLE} AS c
    WHERE ${where} AND c.outcome = 'failed' AND c.failure_class != '' AND c.task_id != ''
        AND ${outsideEvaluation("c")}`;

const clusters = (where: string, having: string) => `WITH
    f AS (${failures(where)}),
    h AS (
        SELECT tool_family, failure_class, arraySort(groupArray(concat(harness, ':', toString(n)))) AS breakdown
        FROM (SELECT harness, tool_family, failure_class, count() AS n FROM f GROUP BY harness, tool_family, failure_class)
        GROUP BY tool_family, failure_class
    )
SELECT tool_family, failure_class, concat(tool_family, ' / ', failure_class) AS key,
    count() AS occurrences, uniqExact(harness, task_id) AS tasks,
    uniqExact(toDate(ts, 'Europe/London')) AS days,
    arraySort(groupUniqArray(tool)) AS tools, any(h.breakdown) AS breakdown,
    toString(max(ts)) AS last_seen
FROM f INNER JOIN h USING (tool_family, failure_class)
GROUP BY tool_family, failure_class HAVING ${having}
ORDER BY tasks DESC, occurrences DESC, tool_family, failure_class LIMIT 30`;

const TASK_OUTCOME_COLUMNS = `
    count() AS tasks,
    sum(clean_completion) AS clean_n, count(clean_completion) AS clean_den,
    sum(interrupted) AS interrupted_n, count(interrupted) AS interrupted_den,
    sum(steered) AS steered_n, count(steered) AS steered_den,
    sum(errored) AS errored_n, count(errored) AS errored_den,
    sum(quick_follow_up) AS follow_up_n, count(quick_follow_up) AS follow_up_den`;

export const FRICTION_RATES = [
  "clean",
  "interrupted",
  "steered",
  "errored",
  "follow_up",
]
  .map(
    (key) =>
      `if(${key}_den > 0, 100 * ${key}_n / ${key}_den, NULL) AS ${key}_rate`,
  )
  .join(",\n    ");

const EFFORT_RANK = `if(indexOf(['low', 'medium', 'high', 'xhigh', 'mixed', 'unset'], effort) = 0, 7, indexOf(['low', 'medium', 'high', 'xhigh', 'mixed', 'unset'], effort))`;

const REASONING_USAGE = `SELECT harness, effort, toString(toDate(ts)) AS day, count() AS calls,
        sum(coalesce(reasoning_tokens, 0)) AS reasoning, sum(output_tokens) AS output
    FROM ${USAGE_EVENTS_TABLE} WHERE ${inSessionWindow(USAGE_EVENTS_TABLE)} AND reasoning_tokens IS NOT NULL AND harness != 'claude-code'
    GROUP BY harness, effort, day
    UNION ALL
    SELECT harness, effort, toString(toDate(start_ts)) AS day, count() AS calls,
        sum(coalesce(reasoning_tokens, 0)) AS reasoning, sum(coalesce(output_tokens, 0)) AS output
    FROM ${TASK_OUTCOMES_TABLE} WHERE ${inTaskWindow("start_ts")} AND harness = 'claude-code' AND reasoning_tokens IS NOT NULL
    GROUP BY harness, effort, day`;

const CORRECTED_N = `countIf(${NEXT_PROMPT} AND corrected_next = 1)`;
const CORRECTED_DEN = `countIf(${NEXT_PROMPT} AND corrected_next IS NOT NULL)`;

const rateOf = (numerator: string, denominator: string): string =>
  `if(${denominator} > 0, 100 * ${numerator} / ${denominator}, NULL)`;

const TASK_TYPE_ORDER = [
  "bugfix",
  "feature",
  "refactor",
  "investigate",
  "review",
  "ops",
  "docs",
  "continue",
];

const sqlArray = (items: readonly string[]): string =>
  `[${items.map((item) => `'${item}'`).join(", ")}]`;
const orderRank = (order: readonly string[], column: string): string =>
  `if(indexOf(${sqlArray(order)}, ${column}) = 0, ${order.length + 1}, indexOf(${sqlArray(order)}, ${column}))`;

const harnessRank = (column: string): string => orderRank(HARNESSES, column);

const wilson = (successes: string, n: string): string => {
  const p = `(${successes} / ${n})`;
  const centre = `(${p} + 1.96 * 1.96 / (2 * ${n})) / (1 + 1.96 * 1.96 / ${n})`;
  const margin = `1.96 * sqrt(${p} * (1 - ${p}) / ${n} + 1.96 * 1.96 / (4 * ${n} * ${n})) / (1 + 1.96 * 1.96 / ${n})`;
  return `if(${n} > 0, 100 * greatest(0, ${centre} - ${margin}), NULL) AS clean_lo,
    if(${n} > 0, 100 * least(1, ${centre} + ${margin}), NULL) AS clean_hi`;
};

const caught = (prefix = ""): string =>
  `${prefix}failed > 0 AND arrayExists(t -> t > ${prefix}first_failure, ${prefix}successes)`;

const LONDON_WEEK_OF = (alias: string) =>
  `toDate(${alias}.ts, 'Europe/London') > toDate(${END}, 'Europe/London') - 7 AND ${alias}.ts < ${END} AND ${harnessFilter(`${alias}.harness`)} AND ${bucketScope(alias)}`;

const TREND_ORDER: readonly TrendState[] = [
  "worsening_emerging",
  "episodic_spike",
  "persistent_flat",
  "improving_partial",
  "improving_resolved",
  "insufficient_history",
];

export const FACET_QUERIES: ViewQueries = {
  buckets: `SELECT r.project_bucket AS project_bucket, r.bucket_class AS bucket_class,
    toUInt64(sum(r.tasks)) AS tasks,
    uniqExactIf(r.date, r.tasks > 0) AS active_days,
    round(sum(r.cost_usd), 4) AS cost_usd
FROM ${DAILY_ANCHOR_ROLLUPS_TABLE} AS r FINAL
WHERE r.project_bucket != '' AND r.harness IN ${ENABLED_HARNESSES}
GROUP BY r.project_bucket, r.bucket_class
HAVING tasks > 0
ORDER BY tasks DESC, project_bucket ASC`,
  bucket_classes: `SELECT r.bucket_class AS bucket_class,
    uniqExact(r.project_bucket) AS buckets,
    toUInt64(sum(r.tasks)) AS tasks,
    round(sum(r.cost_usd), 4) AS cost_usd
FROM ${DAILY_ANCHOR_ROLLUPS_TABLE} AS r FINAL
WHERE r.bucket_class != '' AND r.harness IN ${ENABLED_HARNESSES}
GROUP BY r.bucket_class
HAVING tasks > 0
ORDER BY tasks DESC, bucket_class ASC`,
};

const TREND_WINDOW_CALENDAR = `    as_of AS (
        SELECT toDate(${END} - INTERVAL 1 SECOND) AS ref_date
    ),
    windowed AS (
        SELECT
            d.project_bucket AS project_bucket,
            d.bucket_class AS bucket_class,
            d.date AS date,
            d.day_tasks AS day_tasks,
            d.day_tool_calls AS day_tool_calls,
            d.day_failed_tool_calls AS day_failed_tool_calls,
            d.day_edited_source_tasks AS day_edited_source_tasks,
            d.day_verified_tasks AS day_verified_tasks,
            d.day_corrected_next_tasks AS day_corrected_next_tasks,
            d.day_corrected_next_den AS day_corrected_next_den,
            d.day_cost_usd AS day_cost_usd,
            d.day_failure_rate AS day_failure_rate,
            multiIf(
                d.date >= a.ref_date - INTERVAL 13 DAY AND d.date <= a.ref_date, 'recent',
                d.date >= a.ref_date - INTERVAL 55 DAY AND d.date < a.ref_date - INTERVAL 13 DAY, 'prior',
                ''
            ) AS window_bucket
        FROM daily AS d
        CROSS JOIN as_of AS a
        WHERE d.date >= a.ref_date - INTERVAL 55 DAY AND d.date <= a.ref_date
    )`;

const TREND_WINDOW_ACTIVE = `    ranked AS (
        SELECT
            d.project_bucket AS project_bucket,
            d.bucket_class AS bucket_class,
            d.date AS date,
            d.day_tasks AS day_tasks,
            d.day_tool_calls AS day_tool_calls,
            d.day_failed_tool_calls AS day_failed_tool_calls,
            d.day_edited_source_tasks AS day_edited_source_tasks,
            d.day_verified_tasks AS day_verified_tasks,
            d.day_corrected_next_tasks AS day_corrected_next_tasks,
            d.day_corrected_next_den AS day_corrected_next_den,
            d.day_cost_usd AS day_cost_usd,
            d.day_failure_rate AS day_failure_rate,
            row_number() OVER (
                PARTITION BY d.project_bucket, d.bucket_class
                ORDER BY d.date DESC
            ) AS active_day_rank
        FROM daily AS d
    ),
    windowed AS (
        SELECT
            rk.project_bucket AS project_bucket,
            rk.bucket_class AS bucket_class,
            rk.date AS date,
            rk.day_tasks AS day_tasks,
            rk.day_tool_calls AS day_tool_calls,
            rk.day_failed_tool_calls AS day_failed_tool_calls,
            rk.day_edited_source_tasks AS day_edited_source_tasks,
            rk.day_verified_tasks AS day_verified_tasks,
            rk.day_corrected_next_tasks AS day_corrected_next_tasks,
            rk.day_corrected_next_den AS day_corrected_next_den,
            rk.day_cost_usd AS day_cost_usd,
            rk.day_failure_rate AS day_failure_rate,
            multiIf(
                rk.active_day_rank <= 14, 'recent',
                rk.active_day_rank <= 56, 'prior',
                ''
            ) AS window_bucket
        FROM ranked AS rk
        WHERE rk.active_day_rank <= 56
    )`;

export const overviewTrendsQuery = (windowMode: WindowMode): string => `WITH
    daily AS (
        SELECT
            r.project_bucket AS project_bucket,
            r.bucket_class AS bucket_class,
            r.date AS date,
            toUInt64(sum(r.tasks)) AS day_tasks,
            toUInt64(sum(r.tool_calls)) AS day_tool_calls,
            toUInt64(sum(r.failed_tool_calls)) AS day_failed_tool_calls,
            toUInt64(sum(r.edited_source_tasks)) AS day_edited_source_tasks,
            toUInt64(sum(r.verified_tasks)) AS day_verified_tasks,
            toUInt64(sum(r.corrected_next_tasks)) AS day_corrected_next_tasks,
            toUInt64(sum(r.corrected_next_den)) AS day_corrected_next_den,
            toFloat64(sum(r.cost_usd)) AS day_cost_usd,
            if(
                sum(r.tool_calls) > 0,
                toFloat64(sum(r.failed_tool_calls)) / toFloat64(sum(r.tool_calls)),
                0.0
            ) AS day_failure_rate
        FROM ${DAILY_ANCHOR_ROLLUPS_TABLE} AS r FINAL
        WHERE r.tasks > 0 AND r.is_clean_interactive = 1
            AND r.date <= toDate(${END} - INTERVAL 1 SECOND)
            AND ${harnessFilter("r.harness")} AND ${bucketScope("r")}
        GROUP BY r.project_bucket, r.bucket_class, r.date
        HAVING day_tasks > 0
    ),
${windowMode === "active" ? TREND_WINDOW_ACTIVE : TREND_WINDOW_CALENDAR},
    agg AS (
        SELECT
            w.project_bucket AS project_bucket,
            w.bucket_class AS bucket_class,
            toUInt64(count()) AS active_days,
            toUInt64(countIf(w.window_bucket = 'recent')) AS recent_active_days,
            toUInt64(countIf(w.window_bucket = 'prior')) AS prior_active_days,
            toUInt64(sum(w.day_tasks)) AS tasks,
            toUInt64(sumIf(w.day_tasks, w.window_bucket = 'recent')) AS recent_tasks,
            toUInt64(sumIf(w.day_tasks, w.window_bucket = 'prior')) AS prior_tasks,
            toUInt64(sumIf(w.day_tool_calls, w.window_bucket = 'recent')) AS recent_tool_calls,
            toUInt64(sumIf(w.day_tool_calls, w.window_bucket = 'prior')) AS prior_tool_calls,
            toUInt64(sumIf(w.day_failed_tool_calls, w.window_bucket = 'recent')) AS recent_failed_tool_calls,
            toUInt64(sumIf(w.day_failed_tool_calls, w.window_bucket = 'prior')) AS prior_failed_tool_calls,
            toUInt64(sumIf(w.day_edited_source_tasks, w.window_bucket = 'recent')) AS recent_edited_source_tasks,
            toUInt64(sumIf(w.day_edited_source_tasks, w.window_bucket = 'prior')) AS prior_edited_source_tasks,
            toUInt64(sumIf(w.day_verified_tasks, w.window_bucket = 'recent')) AS recent_verified_tasks,
            toUInt64(sumIf(w.day_verified_tasks, w.window_bucket = 'prior')) AS prior_verified_tasks,
            toUInt64(sumIf(w.day_corrected_next_tasks, w.window_bucket = 'recent')) AS recent_corrected_next_tasks,
            toUInt64(sumIf(w.day_corrected_next_tasks, w.window_bucket = 'prior')) AS prior_corrected_next_tasks,
            toUInt64(sumIf(w.day_corrected_next_den, w.window_bucket = 'recent')) AS recent_corrected_next_den,
            toUInt64(sumIf(w.day_corrected_next_den, w.window_bucket = 'prior')) AS prior_corrected_next_den,
            toFloat64(sumIf(w.day_cost_usd, w.window_bucket = 'recent')) AS recent_cost_usd,
            toFloat64(sumIf(w.day_cost_usd, w.window_bucket = 'prior')) AS prior_cost_usd,
            toUInt64(maxIf(w.day_failed_tool_calls, w.window_bucket = 'recent')) AS recent_max_day_failed,
            groupArrayIf(w.day_failure_rate, w.window_bucket = 'recent' AND w.day_tool_calls > 0) AS recent_day_rates
        FROM windowed AS w
        GROUP BY w.project_bucket, w.bucket_class
    ),
    scored AS (
        SELECT
            a.project_bucket AS project_bucket,
            a.bucket_class AS bucket_class,
            a.active_days AS active_days,
            a.recent_active_days AS recent_active_days,
            a.prior_active_days AS prior_active_days,
            a.tasks AS tasks,
            a.recent_tasks AS recent_tasks,
            a.prior_tasks AS prior_tasks,
            if(
                a.recent_tool_calls > 0,
                toNullable(toFloat64(a.recent_failed_tool_calls) / toFloat64(a.recent_tool_calls)),
                CAST(NULL, 'Nullable(Float64)')
            ) AS recent_failure_rate,
            if(
                a.prior_tool_calls > 0,
                toNullable(toFloat64(a.prior_failed_tool_calls) / toFloat64(a.prior_tool_calls)),
                CAST(NULL, 'Nullable(Float64)')
            ) AS prior_failure_rate,
            if(
                a.recent_edited_source_tasks > 0,
                toNullable(toFloat64(a.recent_verified_tasks) / toFloat64(a.recent_edited_source_tasks)),
                CAST(NULL, 'Nullable(Float64)')
            ) AS recent_verify_rate,
            if(
                a.prior_edited_source_tasks > 0,
                toNullable(toFloat64(a.prior_verified_tasks) / toFloat64(a.prior_edited_source_tasks)),
                CAST(NULL, 'Nullable(Float64)')
            ) AS prior_verify_rate,
            if(
                a.recent_corrected_next_den > 0,
                toNullable(toFloat64(a.recent_corrected_next_tasks) / toFloat64(a.recent_corrected_next_den)),
                CAST(NULL, 'Nullable(Float64)')
            ) AS recent_correction_rate,
            if(
                a.prior_corrected_next_den > 0,
                toNullable(toFloat64(a.prior_corrected_next_tasks) / toFloat64(a.prior_corrected_next_den)),
                CAST(NULL, 'Nullable(Float64)')
            ) AS prior_correction_rate,
            if(
                a.recent_tasks > 0,
                toNullable(a.recent_cost_usd / toFloat64(a.recent_tasks)),
                CAST(NULL, 'Nullable(Float64)')
            ) AS recent_cost_per_task,
            if(
                a.prior_tasks > 0,
                toNullable(a.prior_cost_usd / toFloat64(a.prior_tasks)),
                CAST(NULL, 'Nullable(Float64)')
            ) AS prior_cost_per_task,
            if(
                a.recent_tool_calls > 0 AND a.prior_tool_calls > 0 AND a.prior_failed_tool_calls > 0,
                toNullable(
                    (toFloat64(a.recent_failed_tool_calls) / toFloat64(a.recent_tool_calls))
                    / (toFloat64(a.prior_failed_tool_calls) / toFloat64(a.prior_tool_calls))
                ),
                CAST(NULL, 'Nullable(Float64)')
            ) AS rate_ratio,
            toUInt64(
                arrayCount(
                    rate -> rate >= greatest(
                        if(
                            a.prior_tool_calls > 0,
                            toFloat64(a.prior_failed_tool_calls) / toFloat64(a.prior_tool_calls),
                            0.0
                        ) * 1.5,
                        if(
                            a.prior_tool_calls > 0,
                            toFloat64(a.prior_failed_tool_calls) / toFloat64(a.prior_tool_calls),
                            0.0
                        ) + 0.05
                    ),
                    a.recent_day_rates
                )
            ) AS recent_elevated_days,
            if(
                a.recent_failed_tool_calls > 0,
                toFloat64(a.recent_max_day_failed) / toFloat64(a.recent_failed_tool_calls),
                0.0
            ) AS recent_spike_day_share
        FROM agg AS a
    )
SELECT
    s.project_bucket AS project_bucket,
    s.bucket_class AS bucket_class,
    toLowCardinality('${windowMode === "active" ? "active_days" : "calendar"}') AS window_mode,
    s.active_days AS active_days,
    s.recent_active_days AS recent_active_days,
    s.prior_active_days AS prior_active_days,
    s.tasks AS tasks,
    s.recent_tasks AS recent_tasks,
    s.prior_tasks AS prior_tasks,
    s.recent_failure_rate * 100.0 AS recent_failure_rate,
    s.prior_failure_rate * 100.0 AS prior_failure_rate,
    s.recent_verify_rate * 100.0 AS recent_verify_rate,
    s.prior_verify_rate * 100.0 AS prior_verify_rate,
    s.recent_correction_rate * 100.0 AS recent_correction_rate,
    s.prior_correction_rate * 100.0 AS prior_correction_rate,
    s.recent_cost_per_task AS recent_cost_per_task,
    s.prior_cost_per_task AS prior_cost_per_task,
    s.rate_ratio AS rate_ratio,
    toLowCardinality(
        multiIf(
            s.tasks < 20
                OR s.active_days < 14
                OR s.recent_tasks = 0
                OR s.prior_tasks = 0
                OR isNull(s.recent_failure_rate)
                OR isNull(s.prior_failure_rate), 'insufficient_history',
            (
                (coalesce(s.prior_failure_rate, 0.0) = 0.0 AND coalesce(s.recent_failure_rate, 0.0) >= 0.03)
                OR (
                    coalesce(s.prior_failure_rate, 0.0) > 0.0
                    AND coalesce(s.rate_ratio, 0.0) >= 1.25
                    AND (coalesce(s.recent_failure_rate, 0.0) - coalesce(s.prior_failure_rate, 0.0)) >= 0.02
                )
            )
                AND s.recent_active_days >= 4
                AND s.recent_elevated_days <= 2
                AND s.recent_spike_day_share >= 0.50, 'episodic_spike',
            (coalesce(s.prior_failure_rate, 0.0) = 0.0 AND coalesce(s.recent_failure_rate, 0.0) >= 0.03)
                OR (
                    coalesce(s.prior_failure_rate, 0.0) > 0.0
                    AND coalesce(s.rate_ratio, 0.0) >= 1.25
                    AND (coalesce(s.recent_failure_rate, 0.0) - coalesce(s.prior_failure_rate, 0.0)) >= 0.02
                ), 'worsening_emerging',
            coalesce(s.prior_failure_rate, 0.0) >= 0.03
                AND (
                    coalesce(s.recent_failure_rate, 0.0) <= 0.01
                    OR (coalesce(s.rate_ratio, 1.0) <= 0.40 AND coalesce(s.recent_failure_rate, 0.0) <= 0.02)
                ), 'improving_resolved',
            coalesce(s.prior_failure_rate, 0.0) > 0.0
                AND coalesce(s.rate_ratio, 1.0) <= 0.75
                AND (coalesce(s.prior_failure_rate, 0.0) - coalesce(s.recent_failure_rate, 0.0)) >= 0.02, 'improving_partial',
            'persistent_flat'
        )
    ) AS trend_state
FROM scored AS s
ORDER BY ${orderRank(TREND_ORDER, "trend_state")}, s.tasks DESC, s.project_bucket ASC`;

const OVERVIEW_DAILY = `SELECT toString(r.date) AS day,
    toUInt64(sum(r.tasks)) AS tasks,
    toUInt64(sum(r.tool_calls)) AS tool_calls,
    toUInt64(sum(r.failed_tool_calls)) AS failed_tool_calls,
    toUInt64(sum(r.edited_source_tasks)) AS edited_source_tasks,
    toUInt64(sum(r.verified_tasks)) AS verified_tasks,
    toUInt64(sum(r.abandoned_red_verify_tasks)) AS abandoned_red_verify_tasks,
    toUInt64(sum(r.corrected_next_tasks)) AS corrected_next_tasks,
    toUInt64(sum(r.corrected_next_den)) AS corrected_next_den,
    round(sum(r.cost_usd), 4) AS cost_usd,
    round(sum(r.subagent_cost_usd), 4) AS subagent_cost_usd,
    if(sum(r.tool_calls) > 0, 100 * sum(r.failed_tool_calls) / sum(r.tool_calls), NULL) AS failure_rate,
    if(sum(r.edited_source_tasks) > 0, 100 * sum(r.verified_tasks) / sum(r.edited_source_tasks), NULL) AS verify_rate,
    if(sum(r.corrected_next_den) > 0, 100 * sum(r.corrected_next_tasks) / sum(r.corrected_next_den), NULL) AS correction_rate
FROM ${DAILY_ANCHOR_ROLLUPS_TABLE} AS r FINAL
WHERE ${inRollupWindow("r")}
GROUP BY r.date
HAVING tasks > 0
ORDER BY r.date ASC`;

const OVERVIEW_TIER_SUMMARY = `SELECT r.bucket_class AS bucket_class,
    uniqExact(r.project_bucket) AS buckets,
    uniqExactIf(r.date, r.tasks > 0) AS active_days,
    toUInt64(sum(r.tasks)) AS tasks,
    toUInt64(sum(r.edited_source_tasks)) AS edited_source_tasks,
    toUInt64(sum(r.verified_tasks)) AS verified_tasks,
    toUInt64(sum(r.abandoned_red_verify_tasks)) AS abandoned_red_verify_tasks,
    toUInt64(sum(r.tool_calls)) AS tool_calls,
    toUInt64(sum(r.failed_tool_calls)) AS failed_tool_calls,
    toUInt64(sum(r.corrected_next_tasks)) AS corrected_next_tasks,
    toUInt64(sum(r.corrected_next_den)) AS corrected_next_den,
    round(sum(r.cost_usd), 4) AS cost_usd,
    round(sum(r.subagent_cost_usd), 4) AS subagent_cost_usd,
    if(sum(r.tool_calls) > 0, 100 * sum(r.failed_tool_calls) / sum(r.tool_calls), NULL) AS failure_rate,
    if(sum(r.edited_source_tasks) > 0, 100 * sum(r.verified_tasks) / sum(r.edited_source_tasks), NULL) AS verify_rate,
    if(sum(r.corrected_next_den) > 0, 100 * sum(r.corrected_next_tasks) / sum(r.corrected_next_den), NULL) AS correction_rate
FROM ${DAILY_ANCHOR_ROLLUPS_TABLE} AS r FINAL
WHERE ${inRollupWindow("r")}
GROUP BY r.bucket_class
ORDER BY ${orderRank(BUCKET_CLASSES, "bucket_class")}, tasks DESC`;

export const overviewQueries = (windowMode: WindowMode): ViewQueries => ({
  trends: overviewTrendsQuery(windowMode),
  daily: OVERVIEW_DAILY,
  tier_summary: OVERVIEW_TIER_SUMMARY,
});

const plural = (n: number, word: string): string =>
  n === 1 ? word : `${word}s`;

type TrendCounts = Record<TrendState, number>;

function countTrends(trends: Row[]): {
  counts: TrendCounts;
  tasks: number;
  recentTasks: number;
  maxActiveDays: number;
} {
  const counts: TrendCounts = {
    improving_resolved: 0,
    improving_partial: 0,
    persistent_flat: 0,
    worsening_emerging: 0,
    episodic_spike: 0,
    insufficient_history: 0,
  };
  let tasks = 0;
  let recentTasks = 0;
  let maxActiveDays = 0;
  for (const row of trends) {
    const raw = String(row["trend_state"] ?? "insufficient_history");
    const state: TrendState = (TREND_STATES as readonly string[]).includes(raw)
      ? (raw as TrendState)
      : "insufficient_history";
    counts[state] += 1;
    tasks += Number(row["tasks"] ?? 0);
    recentTasks += Number(row["recent_tasks"] ?? 0);
    const active = Number(row["active_days"] ?? 0);
    if (active > maxActiveDays) maxActiveDays = active;
  }
  return { counts, tasks, recentTasks, maxActiveDays };
}

function verdictSummary(
  counts: TrendCounts,
  total: number,
  windowLabel: string,
): { tone: OverviewVerdictTone; headline: string } {
  const improving = counts.improving_resolved + counts.improving_partial;
  const classified = total - counts.insufficient_history;
  if (total === 0)
    return {
      tone: "insufficient",
      headline:
        "Insufficient history in the selected scope (0 buckets in daily rollups).",
    };
  if (classified === 0)
    return {
      tone: "insufficient",
      headline: `Insufficient history across ${total} ${plural(total, "bucket")} (<20 tasks or <14 active days in ${windowLabel}).`,
    };
  if (counts.worsening_emerging > 0)
    return {
      tone: "worsening",
      headline: `${counts.worsening_emerging} ${plural(counts.worsening_emerging, "bucket")} worsening (${windowLabel}); ${counts.episodic_spike} episodic, ${counts.persistent_flat} flat, ${improving} improving.`,
    };
  if (counts.episodic_spike > 0)
    return {
      tone: "episodic",
      headline: `${counts.episodic_spike} ${plural(counts.episodic_spike, "bucket")} showing an episodic spike (${windowLabel}); 0 worsening, ${counts.persistent_flat} flat, ${improving} improving.`,
    };
  if (improving > 0)
    return {
      tone: "improving",
      headline: `${improving} ${plural(improving, "bucket")} improving and ${counts.persistent_flat} flat (${windowLabel}); 0 worsening.`,
    };
  return {
    tone: "flat",
    headline: `All ${counts.persistent_flat} classified ${plural(counts.persistent_flat, "bucket")} steady (${windowLabel}); 0 worsening.`,
  };
}

export function buildOverviewVerdict(
  trends: Row[],
  daily: Row[],
  windowMode: WindowMode,
): OverviewVerdict {
  const { counts, tasks, recentTasks, maxActiveDays } = countTrends(trends);
  const windowLabel =
    windowMode === "active"
      ? "14 active days vs. prior 42"
      : "14d vs. prior 42d";
  const { tone, headline } = verdictSummary(counts, trends.length, windowLabel);
  return {
    tone,
    window_mode: windowMode,
    headline,
    buckets_total: trends.length,
    ...counts,
    tasks,
    recent_tasks: recentTasks,
    active_days: Math.max(daily.length, maxActiveDays),
  };
}

const TAIL_START = `greatest(${START}, ${END} - INTERVAL ${SNAPSHOT_DAYS} DAY, now64(3) - INTERVAL ${SNAPSHOT_DAYS} DAY)`;

const COST_SESSION_ROLLUP = `SELECT d.harness AS harness, d.session_id AS session_id,
    argMax(d.project_bucket, d.start_ts) AS project_bucket,
    argMax(d.bucket_class, d.start_ts) AS bucket_class,
    argMax(d.model, d.start_ts) AS model,
    count() AS tasks,
    sum(coalesce(d.duration_seconds, 0.0)) AS duration_seconds,
    sum(coalesce(d.cost_usd, 0.0)) AS cost_usd,
    sum(coalesce(d.subagent_cost_usd, 0.0)) AS subagent_cost_usd,
    toString(min(d.start_ts)) AS started
FROM ${TASK_DIAGNOSTICS_TABLE} AS d
WHERE d.start_ts >= ${TAIL_START}
    AND d.start_ts < ${END}
    AND ${harnessFilter("d.harness")}
    AND ${bucketScope("d")}
    AND d.session_id != ''
GROUP BY d.harness, d.session_id`;

export const VIEW_QUERIES: Record<Exclude<ViewId, "pipeline">, ViewQueries> = {
  overview: overviewQueries("calendar"),
  verification: {
    kpi: `SELECT harness,
    count() AS tasks,
    countIf(edited_source_code = 1) AS edited_source_tasks,
    countIf(edited_source_code = 1 AND verified_after_last_edit = 1) AS verified_tasks,
    if(edited_source_tasks > 0, 100 * verified_tasks / edited_source_tasks, NULL) AS verified_rate,
    countIf(edited_source_code = 1 AND abandoned_red_verify = 1) AS abandoned_red_verify,
    if(edited_source_tasks > 0, 100 * abandoned_red_verify / edited_source_tasks, NULL) AS abandoned_red_rate,
    countIf(edited_source_code = 1 AND post_edit_vcs_diff = 1) AS post_edit_vcs_diff,
    if(edited_source_tasks > 0, 100 * post_edit_vcs_diff / edited_source_tasks, NULL) AS vcs_diff_rate,
    sum(gate_bypasses) AS gate_bypasses,
    sum(zero_edit_verify_flakes) AS zero_edit_verify_flakes
FROM ${TASK_DIAGNOSTICS_TABLE}
WHERE ${inBucketWindow("start_ts")}
GROUP BY ROLLUP(harness)
ORDER BY harness`,
    verify_depth: `SELECT verify_depth,
    count() AS tasks,
    countIf(edited_source_code = 1) AS edited_source_tasks,
    if(sum(countIf(edited_source_code = 1)) OVER () > 0, 100 * countIf(edited_source_code = 1) / sum(countIf(edited_source_code = 1)) OVER (), NULL) AS share_rate,
    countIf(${NEXT_PROMPT} AND edited_source_code = 1 AND corrected_next = 1) AS corrected_n,
    countIf(${NEXT_PROMPT} AND edited_source_code = 1 AND corrected_next IS NOT NULL) AS corrected_den,
    ${rateOf(`countIf(${NEXT_PROMPT} AND edited_source_code = 1 AND corrected_next = 1)`, `countIf(${NEXT_PROMPT} AND edited_source_code = 1 AND corrected_next IS NOT NULL)`)} AS corrected_rate,
    countIf(abandoned_red_verify = 1) AS abandoned_red_verify
FROM ${TASK_DIAGNOSTICS_TABLE}
WHERE ${inBucketWindow("start_ts")} AND edited_source_code = 1
GROUP BY verify_depth
ORDER BY ${orderRank(VERIFY_DEPTHS, "verify_depth")}, verify_depth`,
    vcs_diff: `SELECT post_edit_vcs_diff,
    count() AS tasks,
    if(sum(count()) OVER () > 0, 100 * count() / sum(count()) OVER (), NULL) AS share_rate,
    countIf(${NEXT_PROMPT} AND corrected_next = 1) AS corrected_n,
    countIf(${NEXT_PROMPT} AND corrected_next IS NOT NULL) AS corrected_den,
    ${rateOf(`countIf(${NEXT_PROMPT} AND corrected_next = 1)`, `countIf(${NEXT_PROMPT} AND corrected_next IS NOT NULL)`)} AS corrected_rate,
    countIf(abandoned_red_verify = 1) AS abandoned_red_verify
FROM ${TASK_DIAGNOSTICS_TABLE}
WHERE ${inBucketWindow("start_ts")} AND edited_source_code = 1
GROUP BY post_edit_vcs_diff
ORDER BY post_edit_vcs_diff DESC`,
    abandoned_tasks: `SELECT harness, session_id, task_id, project_bucket, bucket_class,
    toString(start_ts) AS started, verify_depth, edit_calls, verify_calls,
    failed_tool_calls, count() OVER () AS total_rows
FROM ${TASK_DIAGNOSTICS_TABLE}
WHERE ${inBucketWindow("start_ts")} AND edited_source_code = 1 AND abandoned_red_verify = 1
ORDER BY start_ts DESC
LIMIT 30`,
    policy_denials: `SELECT harness, tool, project_bucket, bucket_class,
    count() AS denied,
    uniqExactIf(task_id, task_id != '') AS tasks,
    toString(max(ts)) AS last_seen,
    count() OVER () AS total_rows
FROM ${TOOL_CALLS_TABLE}
WHERE ${inBucketWindow("ts")} AND outcome = 'policy_blocked'
GROUP BY harness, tool, project_bucket, bucket_class
ORDER BY denied DESC, tool ASC
LIMIT 30`,
    daily: `SELECT toString(toDate(start_ts)) AS day,
    count() AS tasks,
    countIf(edited_source_code = 1) AS edited_source_tasks,
    countIf(edited_source_code = 1 AND verified_after_last_edit = 1) AS verified_tasks,
    countIf(edited_source_code = 1 AND abandoned_red_verify = 1) AS abandoned_red_verify,
    countIf(edited_source_code = 1 AND post_edit_vcs_diff = 1) AS post_edit_vcs_diff,
    if(edited_source_tasks > 0, 100 * verified_tasks / edited_source_tasks, NULL) AS verify_rate,
    if(edited_source_tasks > 0, 100 * post_edit_vcs_diff / edited_source_tasks, NULL) AS vcs_diff_rate,
    if(edited_source_tasks > 0, 100 * abandoned_red_verify / edited_source_tasks, NULL) AS abandoned_red_rate
FROM ${TASK_DIAGNOSTICS_TABLE}
WHERE ${inBucketWindow("start_ts")}
GROUP BY day
ORDER BY day ASC`,
  },
  cost: {
    kpi: `SELECT toUInt64(sum(r.tasks)) AS tasks,
    uniqExactIf(r.date, r.tasks > 0) AS active_days,
    round(sum(r.cost_usd), 4) AS cost_usd,
    round(sum(r.subagent_cost_usd), 4) AS subagent_cost_usd,
    round(greatest(0.0, sum(r.cost_usd) - sum(r.subagent_cost_usd)), 4) AS root_cost_usd,
    if(sum(r.cost_usd) > 0, 100 * sum(r.subagent_cost_usd) / sum(r.cost_usd), NULL) AS subagent_share_rate,
    if(sum(r.tasks) > 0, sum(r.cost_usd) / sum(r.tasks), NULL) AS cost_per_task
FROM ${DAILY_ANCHOR_ROLLUPS_TABLE} AS r FINAL
WHERE ${inRollupWindow("r")}`,
    daily: `SELECT toString(r.date) AS day,
    toUInt64(sum(r.tasks)) AS tasks,
    round(sum(r.cost_usd), 4) AS cost_usd,
    round(sum(r.subagent_cost_usd), 4) AS subagent_cost_usd,
    round(greatest(0.0, sum(r.cost_usd) - sum(r.subagent_cost_usd)), 4) AS root_cost_usd,
    if(sum(r.cost_usd) > 0, 100 * sum(r.subagent_cost_usd) / sum(r.cost_usd), NULL) AS subagent_share_rate,
    if(sum(r.tasks) > 0, sum(r.cost_usd) / sum(r.tasks), NULL) AS cost_per_task
FROM ${DAILY_ANCHOR_ROLLUPS_TABLE} AS r FINAL
WHERE ${inRollupWindow("r")}
GROUP BY r.date
HAVING tasks > 0 OR cost_usd > 0
ORDER BY r.date ASC`,
    by_bucket: `SELECT r.project_bucket AS project_bucket, r.bucket_class AS bucket_class,
    toUInt64(sum(r.tasks)) AS tasks,
    uniqExactIf(r.date, r.tasks > 0) AS active_days,
    round(sum(r.cost_usd), 4) AS cost_usd,
    round(sum(r.subagent_cost_usd), 4) AS subagent_cost_usd,
    if(sum(r.cost_usd) > 0, 100 * sum(r.subagent_cost_usd) / sum(r.cost_usd), NULL) AS subagent_share_rate,
    if(sum(r.tasks) > 0, sum(r.cost_usd) / sum(r.tasks), NULL) AS cost_per_task,
    if(sum(sum(r.cost_usd)) OVER () > 0, 100 * sum(r.cost_usd) / sum(sum(r.cost_usd)) OVER (), NULL) AS share_of_total_rate,
    count() OVER () AS total_rows
FROM ${DAILY_ANCHOR_ROLLUPS_TABLE} AS r FINAL
WHERE ${inRollupWindow("r")}
GROUP BY r.project_bucket, r.bucket_class
HAVING cost_usd > 0 OR tasks > 0
ORDER BY cost_usd DESC, tasks DESC
LIMIT 30`,
    by_class: `SELECT r.bucket_class AS bucket_class,
    uniqExact(r.project_bucket) AS buckets,
    toUInt64(sum(r.tasks)) AS tasks,
    round(sum(r.cost_usd), 4) AS cost_usd,
    round(sum(r.subagent_cost_usd), 4) AS subagent_cost_usd,
    if(sum(r.cost_usd) > 0, 100 * sum(r.subagent_cost_usd) / sum(r.cost_usd), NULL) AS subagent_share_rate,
    if(sum(r.tasks) > 0, sum(r.cost_usd) / sum(r.tasks), NULL) AS cost_per_task,
    if(sum(sum(r.cost_usd)) OVER () > 0, 100 * sum(r.cost_usd) / sum(sum(r.cost_usd)) OVER (), NULL) AS share_of_total_rate
FROM ${DAILY_ANCHOR_ROLLUPS_TABLE} AS r FINAL
WHERE ${inRollupWindow("r")}
GROUP BY r.bucket_class
HAVING cost_usd > 0 OR tasks > 0
ORDER BY cost_usd DESC, ${orderRank(BUCKET_CLASSES, "bucket_class")}`,
    tail_summary: `SELECT count() AS sessions,
    round(sum(cost_usd), 4) AS total_cost_usd,
    countIf(cost_usd >= 50.0 OR duration_seconds >= 3600.0) AS tail_sessions,
    round(sumIf(cost_usd, cost_usd >= 50.0 OR duration_seconds >= 3600.0), 4) AS tail_cost_usd,
    if(sum(cost_usd) > 0, 100 * sumIf(cost_usd, cost_usd >= 50.0 OR duration_seconds >= 3600.0) / sum(cost_usd), NULL) AS tail_cost_share_rate,
    countIf(cost_usd >= 50.0) AS cost_ge_50_sessions,
    countIf(duration_seconds >= 3600.0) AS duration_ge_60m_sessions,
    toString(${TAIL_START}) AS covered_start,
    toUInt8(${TAIL_START} >= ${END}) AS tail_unavailable,
    toUInt8(NOT tail_unavailable AND ${TAIL_START} > ${START}) AS tail_partial
FROM (${COST_SESSION_ROLLUP})`,
    tail_sessions: `SELECT harness, session_id, project_bucket, bucket_class, model, tasks,
    round(duration_seconds, 1) AS duration_seconds,
    round(cost_usd, 4) AS cost_usd,
    round(subagent_cost_usd, 4) AS subagent_cost_usd,
    if(cost_usd > 0, 100 * subagent_cost_usd / cost_usd, NULL) AS subagent_share_rate,
    toUInt8(cost_usd >= 50.0) AS is_cost_tail,
    toUInt8(duration_seconds >= 3600.0) AS is_duration_tail,
    started,
    count() OVER () AS total_rows
FROM (${COST_SESSION_ROLLUP})
WHERE cost_usd >= 50.0 OR duration_seconds >= 3600.0
ORDER BY cost_usd DESC, duration_seconds DESC
LIMIT 30`,
  },
  cache: {
    kpi: `SELECT harness, sum(input_tokens) AS input, sum(cached_input) AS cached,
    sum(coalesce(cache_creation_input, 0)) AS creation, sum(output_tokens) AS output,
    count() AS operations, uniqExact(harness, session_id) AS sessions,
    input - cached AS uncached,
    if(input > 0, 100 * cached / input, NULL) AS cache_rate,
    if(input > 0, 100 * (input - cached) / input, NULL) AS uncached_rate
FROM ${USAGE_EVENTS_TABLE} WHERE ${inSessionWindow(USAGE_EVENTS_TABLE)} GROUP BY harness WITH ROLLUP ORDER BY harness`,
    daily: `SELECT toString(toDate(ts)) AS day, harness, sum(input_tokens) AS input,
    sum(cached_input) AS cached, sum(output_tokens) AS output, input - cached AS uncached,
    if(input > 0, 100 * cached / input, NULL) AS cache_rate
FROM ${USAGE_EVENTS_TABLE} WHERE ${inSessionWindow(USAGE_EVENTS_TABLE)} GROUP BY day, harness WITH ROLLUP HAVING day != '' ORDER BY day, harness`,
    models: `SELECT harness, provider, model, count() AS operations, sum(input_tokens) AS input,
    sum(cached_input) AS cached, sum(coalesce(cache_creation_input, 0)) AS creation, sum(output_tokens) AS output,
    input - cached AS uncached, if(input > 0, 100 * cached / input, NULL) AS cache_rate,
    count() OVER () AS total_rows
FROM ${USAGE_EVENTS_TABLE} WHERE ${inSessionWindow(USAGE_EVENTS_TABLE)} GROUP BY harness, provider, model ORDER BY input DESC LIMIT 40`,
    sessions: `SELECT harness, session_id, arrayStringConcat(arraySort(groupUniqArray(model)), ', ') AS models,
    count() AS operations, sum(input_tokens) AS input, sum(cached_input) AS cached, sum(output_tokens) AS output,
    input - cached AS uncached, if(input > 0, 100 * cached / input, NULL) AS cache_rate,
    toString(min(ts)) AS first_seen, toString(max(ts)) AS last_seen
FROM ${USAGE_EVENTS_TABLE} WHERE ${inSessionWindow(USAGE_EVENTS_TABLE)} GROUP BY harness, session_id
ORDER BY uncached DESC LIMIT 20`,
  },
  effort: {
    usage: `SELECT harness, effort, calls, reasoning, output,
    if(output > 0, 100 * reasoning / output, NULL) AS reasoning_share_rate,
    reasoning / greatest(1, calls) AS per_call,
    if(sum(reasoning) OVER () > 0, 100 * reasoning / sum(reasoning) OVER (), NULL) AS of_all_rate
FROM (
    SELECT harness, effort, sum(calls) AS calls, sum(reasoning) AS reasoning, sum(output) AS output FROM (
    ${REASONING_USAGE}
) GROUP BY harness, effort
) ORDER BY harness, ${EFFORT_RANK}, effort`,
    spend: `SELECT sum(calls) AS calls, sum(reasoning) AS reasoning, sum(output) AS output,
    if(output > 0, 100 * reasoning / output, NULL) AS reasoning_share_rate
FROM (
    ${REASONING_USAGE}
)`,
    outcomes: `SELECT harness, effort, ${TASK_OUTCOME_COLUMNS},
    ${FRICTION_RATES},
    countIf(effort IN ('high', 'xhigh')) AS heavy,
    quantileExact(0.5)(duration_seconds) AS p50_duration, quantileExact(0.9)(duration_seconds) AS p90_duration,
    sum(model_steps) AS steps, sum(t.delegations) AS delegations, count(t.delegations) AS delegations_den,
    sum(coalesce(reasoning_tokens, 0)) AS reasoning, count(reasoning_tokens) AS reasoning_den,
    sum(coalesce(output_tokens, 0)) AS output,
    sumIf(coalesce(output_tokens, 0), reasoning_tokens IS NOT NULL) AS reasoning_output,
    steps / greatest(1, tasks) AS steps_per_task,
    if(delegations_den > 0, delegations / delegations_den, NULL) AS delegations_per_task,
    if(reasoning_den > 0, reasoning / reasoning_den, NULL) AS reasoning_per_task,
    if(reasoning_den > 0 AND reasoning_output > 0, 100 * reasoning / reasoning_output, NULL) AS reasoning_share_rate
FROM ${TASK_OUTCOMES_TABLE} AS t WHERE ${inTaskWindowOf("t", "start_ts")} GROUP BY harness, effort ORDER BY harness, ${EFFORT_RANK}, effort`,
    intervals: `SELECT harness, effort, count() AS tasks,
    sum(clean_completion) AS clean_n, count(clean_completion) AS clean_den,
    if(clean_den > 0, 100 * clean_n / clean_den, NULL) AS clean_rate,
    ${wilson("clean_n", "clean_den")},
    quantilesExact(0.25, 0.5, 0.75)(duration_seconds) AS duration_q,
    count(duration_seconds) AS duration_n,
    duration_q[1] AS p25_duration, duration_q[2] AS p50_duration, duration_q[3] AS p75_duration
FROM ${TASK_OUTCOMES_TABLE} WHERE ${inTaskWindow("start_ts")}
GROUP BY harness, effort ORDER BY ${harnessRank("harness")}, ${EFFORT_RANK}, effort`,
    summary: `SELECT count() AS tasks, countIf(effort IN ('high', 'xhigh')) AS heavy,
    sum(clean_completion) AS clean_n, count(clean_completion) AS clean_den,
    if(clean_den > 0, 100 * clean_n / clean_den, NULL) AS clean_rate,
    if(tasks > 0, 100 * heavy / tasks, NULL) AS heavy_rate
FROM ${TASK_OUTCOMES_TABLE} WHERE ${inTaskWindow("start_ts")}`,
    daily_tasks: `SELECT toString(toDate(start_ts)) AS day, effort, count() AS tasks,
    sum(clean_completion) AS clean_n, count(clean_completion) AS clean_den,
    if(clean_den > 0, 100 * clean_n / clean_den, NULL) AS clean_rate,
    quantileExact(0.5)(duration_seconds) AS p50_duration, avg(model_steps) AS avg_steps
FROM ${TASK_OUTCOMES_TABLE} WHERE ${inTaskWindow("start_ts")} GROUP BY day, effort ORDER BY day, effort`,
    daily_reasoning: `SELECT day, effort, sum(reasoning) AS reasoning FROM (
    ${REASONING_USAGE}
) GROUP BY day, effort ORDER BY day, effort`,
    model_effort: `SELECT harness, model, effort, count() AS tasks,
    sum(clean_completion) AS clean_n, count(clean_completion) AS clean_den,
    if(clean_den > 0, 100 * clean_n / clean_den, NULL) AS clean_rate,
    quantileExact(0.5)(duration_seconds) AS p50_duration, avg(model_steps) AS avg_steps,
    sum(coalesce(reasoning_tokens, 0)) AS reasoning, count(reasoning_tokens) AS reasoning_den,
    sumIf(model_steps, reasoning_tokens IS NOT NULL) AS reasoning_steps,
    if(reasoning_den > 0, reasoning / greatest(1, reasoning_steps), NULL) AS reasoning_per_step
FROM ${TASK_OUTCOMES_TABLE} WHERE ${inTaskWindow("start_ts")} GROUP BY harness, model, effort HAVING tasks >= 3
ORDER BY harness, model, ${EFFORT_RANK}, effort`,
    heaviest: `SELECT harness, session_id, task_id, model, effort, toString(start_ts) AS started,
    duration_seconds, model_steps, reasoning_tokens, output_tokens, clean_completion
FROM ${TASK_OUTCOMES_TABLE} WHERE ${inTaskWindow("start_ts")} AND reasoning_tokens IS NOT NULL
ORDER BY reasoning_tokens DESC LIMIT 25`,
  },
  tools: {
    kpi: `SELECT harness, count() AS calls, countIf(${EXPLICIT}) AS explicit,
    countIf(outcome = 'failed') AS failed, countIf(outcome = 'aborted') AS aborted,
    countIf(outcome = 'unknown') AS unknown, countIf(task_id = '') AS unattributed,
    uniqExactIf(task_id, task_id != '') AS tasks,
    uniqExactIf(task_id, task_id != '' AND outcome = 'failed') AS failed_tasks,
    if(explicit > 0, 100 * failed / explicit, NULL) AS failure_rate,
    if(tasks > 0, 100 * failed_tasks / tasks, NULL) AS tasks_affected_rate
FROM ${TOOL_CALLS_TABLE} WHERE ${inBucketWindow("ts")} GROUP BY ROLLUP(harness) ORDER BY harness`,
    daily: `SELECT toString(toDate(ts)) AS day, harness, count() AS calls,
    countIf(${EXPLICIT}) AS explicit, countIf(outcome = 'failed') AS failed,
    if(explicit > 0, 100 * failed / explicit, NULL) AS failure_rate
FROM ${TOOL_CALLS_TABLE} WHERE ${inBucketWindow("ts")} GROUP BY day, harness ORDER BY day, harness`,
    by_tool: `SELECT harness, tool, count() AS calls, countIf(${EXPLICIT}) AS explicit,
    countIf(outcome = 'failed') AS failed,
    if(explicit > 0, 100 * failed / explicit, NULL) AS failure_rate,
    uniqExactIf(task_id, task_id != '' AND outcome = 'failed') AS failed_tasks, count() OVER () AS total_rows
FROM ${TOOL_CALLS_TABLE} WHERE ${inBucketWindow("ts")} GROUP BY harness, tool ORDER BY failed DESC, calls DESC LIMIT 30`,
    signatures: `SELECT harness, tool, argMax(failure_signature, (ts, session_id)) AS signature, count() AS occurrences,
    uniqExactIf(task_id, task_id != '') AS tasks, uniqExact(session_id) AS sessions,
    toString(max(ts)) AS last_seen, argMax(session_id, (ts, session_id)) AS example_session,
    if(failure_signature_hash != '', failure_signature_hash, failure_signature) AS signature_key,
    count() OVER () AS total_rows
FROM ${TOOL_CALLS_TABLE} WHERE ${inBucketWindow("ts")} AND outcome = 'failed' AND failure_signature != ''
GROUP BY harness, tool, signature_key ORDER BY occurrences DESC LIMIT 30`,
    repeat_summary: `SELECT harness, uniqExactIf(task_id, attempts >= 2) AS repeat_tasks, uniqExact(task_id) AS tasks,
    sumIf(attempts, attempts >= 2) AS repeated_attempts,
    if(tasks > 0, 100 * repeat_tasks / tasks, NULL) AS repeat_rate
FROM (
    SELECT harness, task_id, tool, arguments_hash, count() AS attempts
    FROM ${TOOL_CALLS_TABLE} WHERE ${inBucketWindow("ts")} AND task_id != '' AND arguments_hash != '' AND ${NOT_POLLING}
    GROUP BY harness, task_id, tool, arguments_hash
) GROUP BY ROLLUP(harness) ORDER BY harness`,
    repeated_calls: `WITH
    ordered AS (
        SELECT harness, session_id, task_id, ts, tool, command_head, command_sub, arguments_hash, outcome,
            concat(tool, char(0), arguments_hash) AS call_key,
            lagInFrame(call_key, 1, '') OVER (
                PARTITION BY harness, task_id ORDER BY ts ROWS BETWEEN 1 PRECEDING AND CURRENT ROW
            ) AS previous
        FROM ${TOOL_CALLS_TABLE} WHERE ${inBucketWindow("ts")} AND task_id != '' AND arguments_hash != '' AND ${NOT_POLLING}
    ),
    runs AS (
        SELECT *, sum(toUInt32(call_key != previous)) OVER (
            PARTITION BY harness, task_id ORDER BY ts ROWS BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW
        ) AS run
        FROM ordered
    ),
    sized AS (
        SELECT *, count() OVER (PARTITION BY harness, task_id, run) AS run_length FROM runs
    )
SELECT g.harness AS harness, g.example_session AS example_session, g.tool AS tool,
    g.command AS command, g.attempts AS attempts, g.longest_run AS longest_run, g.failed AS failed,
    g.started AS started, g.total_rows AS total_rows
FROM (
    SELECT harness, tool, task_id, arguments_hash, count() AS attempts, max(run_length) AS longest_run,
        countIf(outcome = 'failed') AS failed,
        any(trimBoth(concat(command_head, ' ', command_sub))) AS command,
        argMax(session_id, ts) AS example_session, toString(min(ts)) AS started,
        count() OVER () AS total_rows
    FROM sized GROUP BY harness, task_id, tool, arguments_hash HAVING attempts >= 2
    ORDER BY failed DESC, longest_run DESC, attempts DESC LIMIT 25
) AS g
ORDER BY failed DESC, longest_run DESC, attempts DESC`,
  },
  friction: {
    kpi: `SELECT harness, ${TASK_OUTCOME_COLUMNS},
    ${FRICTION_RATES},
    if(harness = '', '', arrayStringConcat(arrayFilter(x -> x != '', [
        if(interrupted_den > 0, 'interrupt', ''),
        if(errored_den > 0, 'error', ''),
        if(follow_up_den > 0, 'follow_up', '')
    ]), ', ')) AS observed
FROM ${TASK_OUTCOMES_TABLE} WHERE ${inTaskWindow("start_ts")} GROUP BY ROLLUP(harness) ORDER BY harness`,
    daily: `SELECT toString(toDate(start_ts)) AS day, harness, ${TASK_OUTCOME_COLUMNS},
    ${FRICTION_RATES}
FROM ${TASK_OUTCOMES_TABLE} WHERE ${inTaskWindow("start_ts")} GROUP BY day, harness ORDER BY day, harness`,
    daily_signals: `SELECT toString(toDate(start_ts)) AS day, sum(interrupted) AS interrupt, sum(steered) AS steer
FROM ${TASK_OUTCOMES_TABLE} WHERE ${inTaskWindow("start_ts")} GROUP BY day ORDER BY day`,
    recovery_summary: `WITH ops AS (
    SELECT harness, task_id, ${OPERATION} AS operation,
        minIf(ts, outcome = 'failed') AS first_failure,
        groupArrayIf(ts, outcome = 'succeeded') AS successes
    FROM ${TOOL_CALLS_TABLE} WHERE (harness, task_id) IN (SELECT harness, task_id FROM ${TASK_OUTCOMES_TABLE} WHERE ${inTaskWindow("start_ts")})
        AND task_id != '' AND outcome IN ('failed', 'succeeded')
    GROUP BY harness, task_id, operation HAVING countIf(outcome = 'failed') > 0
)
SELECT harness, count() AS failed_ops,
    countIf(arrayExists(t -> t > first_failure, successes)) AS recovered,
    if(failed_ops > 0, 100 * recovered / failed_ops, NULL) AS recovered_rate,
    quantileExactIf(0.5)(
        dateDiff('millisecond', first_failure, arrayMin(arrayFilter(t -> t > first_failure, successes))) / 1000,
        arrayExists(t -> t > first_failure, successes)
    ) AS p50_recovery_seconds
FROM ops GROUP BY ROLLUP(harness) ORDER BY harness`,
    recovery_ops: `WITH ops AS (
    SELECT harness, task_id, ${OPERATION} AS operation,
        minIf(ts, outcome = 'failed') AS first_failure,
        groupArrayIf(ts, outcome = 'succeeded') AS successes
    FROM ${TOOL_CALLS_TABLE} WHERE (harness, task_id) IN (SELECT harness, task_id FROM ${TASK_OUTCOMES_TABLE} WHERE ${inTaskWindow("start_ts")})
        AND task_id != '' AND outcome IN ('failed', 'succeeded')
    GROUP BY harness, task_id, operation HAVING countIf(outcome = 'failed') > 0
)
SELECT harness, operation, count() AS failed_ops, count() OVER () AS total_rows,
    countIf(arrayExists(t -> t > first_failure, successes)) AS recovered
FROM ops GROUP BY harness, operation ORDER BY failed_ops DESC LIMIT 25`,
    tasks: `WITH failed_calls AS (
    SELECT harness, task_id, argMin(tool, ts) AS failing_tool, argMin(failure_class, ts) AS failure_class,
        count() AS failed_calls
    FROM ${TOOL_CALLS_TABLE} WHERE (harness, task_id) IN (SELECT harness, task_id FROM ${TASK_OUTCOMES_TABLE} WHERE ${inTaskWindow("start_ts")})
        AND task_id != '' AND outcome = 'failed'
    GROUP BY harness, task_id
)
SELECT t.harness AS harness, t.session_id AS session_id, t.task_id AS task_id, t.model AS model,
    t.effort AS effort, toString(t.start_ts) AS started, t.duration_seconds AS duration_seconds,
    t.interrupted AS interrupted, t.steered AS steered, t.errored AS errored, t.quick_follow_up AS quick_follow_up,
    l.task_type AS task_type,
    f.failing_tool AS failing_tool, f.failure_class AS failure_class, f.failed_calls AS failed_calls,
    count() OVER () AS total_rows
FROM ${TASK_OUTCOMES_TABLE} AS t
LEFT JOIN ${TASK_LABELS_TABLE} AS l ON l.harness = t.harness AND l.task_id = t.task_id
LEFT JOIN failed_calls AS f ON f.harness = t.harness AND f.task_id = t.task_id
WHERE ${inTaskWindowOf("t", "start_ts")} AND (t.interrupted = 1 OR t.errored = 1)
ORDER BY t.start_ts DESC LIMIT 25`,
    where_to_look: `SELECT failure_class,
    uniqExact(harness, task_id) AS tasks, count() AS failures,
    arraySort(h -> (${harnessRank("h")}, h), groupUniqArray(harness)) AS harnesses,
    toString(max(ts)) AS last_seen, count() OVER () AS total_rows
FROM ${TOOL_CALLS_TABLE}
WHERE (harness, task_id) IN (
        SELECT harness, task_id FROM ${TASK_OUTCOMES_TABLE}
        WHERE ${inTaskWindow("start_ts")} AND (interrupted = 1 OR errored = 1)
    )
    AND task_id != '' AND outcome = 'failed' AND failure_class != ''
    AND NOT match(failure_class, '${GENERIC_CLASS}')
GROUP BY failure_class ORDER BY tasks DESC, failures DESC LIMIT 25`,
  },
  guardrails: {
    decisions: `SELECT harness, detail AS decision, source, count() AS n,
    toUInt8(detail NOT IN ${APPROVALS}) AS rejected
FROM ${USER_SIGNALS_TABLE} WHERE ${inSessionWindow(USER_SIGNALS_TABLE)} AND signal = 'tool_decision' AND detail != ''
GROUP BY harness, decision, source ORDER BY n DESC`,
    decision_kpi: `SELECT '' AS harness, decided, rejected, by_user,
    if(decided > 0, 100 * rejected / decided, NULL) AS rejection_rate
FROM (
    SELECT count() AS decided, countIf(detail NOT IN ${APPROVALS}) AS rejected,
        countIf(startsWith(lowerUTF8(source), 'user')) AS by_user
    FROM ${USER_SIGNALS_TABLE} WHERE ${inSessionWindow(USER_SIGNALS_TABLE)} AND signal = 'tool_decision' AND detail != ''
)`,
    decision_sources: `SELECT harness, if(source = '', 'unknown', source) AS source_label, count() AS n
FROM ${USER_SIGNALS_TABLE} WHERE ${inSessionWindow(USER_SIGNALS_TABLE)} AND signal = 'tool_decision' AND detail != ''
GROUP BY harness, source_label ORDER BY n DESC`,
    decisions_daily: `SELECT toString(toDate(ts)) AS day, harness, count() AS decisions,
    countIf(detail NOT IN ${APPROVALS}) AS rejected,
    if(decisions > 0, 100 * rejected / decisions, NULL) AS rejection_rate
FROM ${USER_SIGNALS_TABLE} WHERE ${inSessionWindow(USER_SIGNALS_TABLE)} AND signal = 'tool_decision' AND detail != '' GROUP BY day, harness ORDER BY day`,
    sandbox: `SELECT harness, detail AS outcome, tool, count() AS n, count() OVER () AS total_rows
FROM ${USER_SIGNALS_TABLE} WHERE ${inSessionWindow(USER_SIGNALS_TABLE)} AND signal = 'sandbox_outcome'
GROUP BY harness, outcome, tool ORDER BY n DESC LIMIT 30`,
    sandbox_kpi: `SELECT '' AS harness, outcomes, denied FROM (
    SELECT count() AS outcomes, countIf(detail = 'denied') AS denied
    FROM ${USER_SIGNALS_TABLE} WHERE ${inSessionWindow(USER_SIGNALS_TABLE)} AND signal = 'sandbox_outcome'
)`,
    sandbox_daily: `SELECT toString(toDate(ts)) AS day, harness, count() AS outcomes,
    countIf(detail = 'denied') AS denied
FROM ${USER_SIGNALS_TABLE} WHERE ${inSessionWindow(USER_SIGNALS_TABLE)} AND signal = 'sandbox_outcome' GROUP BY day, harness ORDER BY day`,
    bypass: `SELECT '' AS harness, sum(commands) AS commands, sum(bypass) AS bypass, sum(tasks) AS tasks FROM (
    SELECT harness, countIf(command_head != '') AS commands, countIf(gate_bypass = 1) AS bypass,
        uniqExactIf(task_id, gate_bypass = 1 AND task_id != '') AS tasks
    FROM ${TOOL_CALLS_TABLE} WHERE ${inBucketWindow("ts")} GROUP BY harness
)`,
    bypass_calls: `SELECT substring(toString(ts), 1, 16) AS at, harness, session_id, task_id, command_head, command_sub,
    trimBoth(concat(command_head, ' ', command_sub)) AS command, outcome
FROM ${TOOL_CALLS_TABLE} WHERE ${inBucketWindow("ts")} AND gate_bypass = 1 ORDER BY ts DESC LIMIT 25`,
    churn_summary: `SELECT '' AS harness, sum(tasks) AS tasks, sum(pairs) AS pairs FROM (
    SELECT harness, uniqExact(task_id) AS tasks, count() AS pairs FROM (
        SELECT harness, task_id, target,
            uniqExact(concat(tool, ' ', command_head, ' ', command_sub)) AS commands
        FROM ${TOOL_CALLS_TABLE} ARRAY JOIN targets AS target
        WHERE ${inBucketWindow("ts")} AND task_id != ''
        GROUP BY harness, task_id, target HAVING commands >= 3
    ) GROUP BY harness
)`,
    churn: `SELECT harness, session_id, task_id, target,
    uniqExact(concat(tool, ' ', command_head, ' ', command_sub)) AS commands, count() AS calls,
    countIf(outcome = 'failed') AS failed
FROM ${TOOL_CALLS_TABLE} ARRAY JOIN targets AS target
WHERE ${inBucketWindow("ts")} AND task_id != ''
GROUP BY harness, session_id, task_id, target HAVING commands >= 3
ORDER BY commands DESC, calls DESC LIMIT 25`,
    verification_kpi: `SELECT harness, count() AS shell_calls, countIf(notEmpty(verification_kinds)) AS runs,
    countIf(notEmpty(verification_kinds) AND outcome IN ('succeeded', 'failed')) AS explicit,
    countIf(notEmpty(verification_kinds) AND outcome = 'failed') AS failed,
    uniqExactIf(task_id, notEmpty(verification_kinds) AND task_id != '') AS tasks,
    countIf(gate_run = 1) AS gate_runs
FROM ${TOOL_CALLS_TABLE} WHERE ${inBucketWindow("ts")} AND ${VERIFIABLE} GROUP BY ROLLUP(harness) ORDER BY harness`,
    verification_kinds: `WITH ops AS (
    SELECT harness, task_id, kind, countIf(outcome = 'failed') AS failed,
        minIf(ts, outcome = 'failed') AS first_failure,
        groupArrayIf(ts, outcome = 'succeeded') AS successes
    FROM ${TOOL_CALLS_TABLE} ARRAY JOIN verification_kinds AS kind
    WHERE ${inBucketWindow("ts")} AND ${VERIFIED} AND task_id != '' AND outcome IN ('failed', 'succeeded')
    GROUP BY harness, task_id, kind HAVING failed > 0
),
caught AS (SELECT harness, kind, countIf(${caught()}) AS caught FROM ops GROUP BY harness, kind)
SELECT r.harness AS harness, r.kind AS kind, r.runs AS runs, r.explicit AS explicit,
    r.failed AS failed, r.failed_rate AS failed_rate, r.tasks AS tasks,
    coalesce(k.caught, 0) AS caught, r.last_seen AS last_seen
FROM (
    SELECT harness, kind, count() AS runs,
        countIf(outcome IN ('succeeded', 'failed')) AS explicit, countIf(outcome = 'failed') AS failed,
        if(explicit > 0, 100 * failed / explicit, NULL) AS failed_rate,
        uniqExactIf(task_id, task_id != '') AS tasks, toString(max(ts)) AS last_seen
    FROM ${TOOL_CALLS_TABLE} ARRAY JOIN verification_kinds AS kind
    WHERE ${inBucketWindow("ts")} AND ${VERIFIED}
    GROUP BY harness, kind
) AS r
LEFT JOIN caught AS k ON k.harness = r.harness AND k.kind = r.kind
ORDER BY ${orderRank(VERIFICATION_KINDS, "r.kind")}, ${harnessRank("r.harness")}`,
    verification_caught: `WITH ops AS (
    SELECT harness, task_id, kind, countIf(outcome = 'failed') AS failed,
        minIf(ts, outcome = 'failed') AS first_failure,
        groupArrayIf(ts, outcome = 'succeeded') AS successes
    FROM ${TOOL_CALLS_TABLE} ARRAY JOIN verification_kinds AS kind
    WHERE ${inBucketWindow("ts")} AND ${VERIFIED} AND task_id != '' AND outcome IN ('failed', 'succeeded')
    GROUP BY harness, task_id, kind HAVING failed > 0
)
SELECT harness, count() AS failed_kinds, countIf(${caught()}) AS caught,
    if(failed_kinds > 0, 100 * caught / failed_kinds, NULL) AS caught_rate,
    quantileExactIf(0.5)(
        dateDiff('millisecond', first_failure, arrayMin(arrayFilter(t -> t > first_failure, successes))) / 1000,
        arrayExists(t -> t > first_failure, successes)
    ) AS p50_caught_seconds
FROM ops GROUP BY ROLLUP(harness) ORDER BY harness`,
    gate_runs: `SELECT harness, count() AS runs, countIf(outcome = 'failed') AS failed
FROM ${TOOL_CALLS_TABLE} WHERE ${inBucketWindow("ts")} AND ${VERIFIABLE} AND gate_run = 1
GROUP BY harness ORDER BY ${harnessRank("harness")}`,
    policy_refusals_kpi: `SELECT '' AS harness, refused, calls,
    if(calls > 0, 100 * refused / calls, NULL) AS refused_rate
FROM (
    SELECT countIf(outcome = 'policy_blocked') AS refused,
        count() AS calls
    FROM ${TOOL_CALLS_TABLE} WHERE ${inBucketWindow("ts")} AND harness = 'oh-my-pi'
)`,
    policy_refusals_daily: `SELECT toString(toDate(ts)) AS day, harness,
    countIf(outcome = 'policy_blocked') AS refused,
    count() AS calls
FROM ${TOOL_CALLS_TABLE} WHERE ${inBucketWindow("ts")} AND harness = 'oh-my-pi'
GROUP BY day, harness ORDER BY day`,
    policy_refusals_by_tool: `SELECT harness, tool, count() AS refused,
    uniqExactIf(task_id, task_id != '') AS tasks,
    toString(max(ts)) AS last_seen,
    count() OVER () AS total_rows
FROM ${TOOL_CALLS_TABLE} WHERE ${inBucketWindow("ts")} AND harness = 'oh-my-pi' AND outcome = 'policy_blocked'
GROUP BY harness, tool ORDER BY refused DESC, tool LIMIT 30`,
  },
  provider: {
    kpi: `SELECT harness, count() AS calls, countIf(outcome != 'cancelled') AS rated_calls, countIf(outcome = 'failed') AS failed,
    if(rated_calls > 0, 100 * failed / rated_calls, NULL) AS error_rate,
    countIf(outcome = 'cancelled') AS cancelled, countIf(outcome = 'unknown') AS unknown,
    countIf(stream_disconnect = 1) AS disconnects, count(stream_disconnect) AS disconnect_den,
    countIf(attempt > 1) AS retried, count(attempt) AS attempt_den
FROM ${MODEL_CALLS_TABLE} WHERE ${inSessionWindow(MODEL_CALLS_TABLE)} GROUP BY ROLLUP(harness) ORDER BY harness`,
    conformance: `SELECT harness, countIf(response_model != '') AS with_response_model,
    countIf(response_model != '' AND response_model != model) AS mismatched,
    if(with_response_model > 0, 100 * mismatched / with_response_model, NULL) AS mismatch_rate
FROM ${MODEL_CALLS_TABLE} WHERE ${inSessionWindow(MODEL_CALLS_TABLE)} GROUP BY harness HAVING with_response_model > 0 ORDER BY harness`,
    latency: `WITH
    (duration_seconds IS NOT NULL AND duration_seconds > 0 AND output_tokens IS NOT NULL) AS timed,
    (duration_seconds IS NOT NULL AND duration_seconds > 0 AND output_tokens IS NOT NULL AND output_tokens >= 50) AS qualified,
    (duration_seconds IS NOT NULL AND ttft_seconds IS NOT NULL AND duration_seconds > ttft_seconds AND output_tokens IS NOT NULL AND output_tokens >= 50) AS gen_qualified
SELECT model, count() AS calls, count() OVER () AS total_rows,
    quantileExact(0.5)(duration_seconds) AS p50,
    quantileExact(0.95)(duration_seconds) AS p95,
    quantileExact(0.5)(ttft_seconds) AS ttft_p50,
    quantileExact(0.95)(ttft_seconds) AS ttft_p95,
    countIf(timed) AS timed_calls,
    countIf(qualified) AS rate_calls,
    if(timed_calls >= 5, sumIf(output_tokens, timed) / nullIf(sumIf(duration_seconds, timed), 0), NULL) AS output_rate,
    if(rate_calls >= 5, quantileExactIf(0.5)(output_tokens / duration_seconds, qualified), NULL) AS output_rate_p50,
    if(rate_calls >= 5, quantileExactIf(0.1)(output_tokens / duration_seconds, qualified), NULL) AS output_rate_p10,
    countIf(gen_qualified) AS gen_calls,
    if(gen_calls >= 5, quantileExactIf(0.5)(output_tokens / (duration_seconds - ttft_seconds), gen_qualified), NULL) AS tps_p50
FROM ${MODEL_CALLS_TABLE} WHERE ${inSessionWindow(MODEL_CALLS_TABLE)} AND model != ''
GROUP BY model ORDER BY calls DESC LIMIT 30`,
    throughput_kpi: `WITH
    toStartOfHour(least(${END}, now64(3))) AS hour_end,
    hour_end - INTERVAL 1 HOUR AS hour_start,
    (ts >= hour_start AND ts < hour_end) AS in_last_hour,
    (duration_seconds IS NOT NULL AND duration_seconds > 0 AND output_tokens IS NOT NULL) AS timed,
    (duration_seconds IS NOT NULL AND duration_seconds > 0 AND output_tokens IS NOT NULL AND output_tokens >= 50) AS qualified
SELECT
    countIf(timed) AS calls,
    countIf(qualified) AS rate_calls,
    if(calls >= 5, sumIf(output_tokens, timed) / nullIf(sumIf(duration_seconds, timed), 0), NULL) AS output_rate,
    if(rate_calls >= 5, quantileExactIf(0.5)(output_tokens / duration_seconds, qualified), NULL) AS output_rate_p50,
    if(rate_calls >= 5, quantileExactIf(0.1)(output_tokens / duration_seconds, qualified), NULL) AS output_rate_p10,
    countIf(in_last_hour AND timed) AS hour_calls,
    countIf(in_last_hour AND qualified) AS hour_rate_calls,
    if(hour_calls >= 5, sumIf(output_tokens, in_last_hour AND timed) / nullIf(sumIf(duration_seconds, in_last_hour AND timed), 0), NULL) AS hour_output_rate,
    if(hour_rate_calls >= 5, quantileExactIf(0.5)(output_tokens / duration_seconds, in_last_hour AND qualified), NULL) AS hour_output_rate_p50,
    if(hour_rate_calls >= 5, quantileExactIf(0.1)(output_tokens / duration_seconds, in_last_hour AND qualified), NULL) AS hour_output_rate_p10,
    concat(substring(toString(hour_start), 12, 5), '–', substring(toString(hour_end), 12, 5), ' UTC') AS hour_label
FROM ${MODEL_CALLS_TABLE} WHERE ${inSessionWindow(MODEL_CALLS_TABLE)}`,
    throughput_daily: `WITH
    (duration_seconds IS NOT NULL AND duration_seconds > 0 AND output_tokens IS NOT NULL) AS timed,
    (duration_seconds IS NOT NULL AND duration_seconds > 0 AND output_tokens IS NOT NULL AND output_tokens >= 50) AS qualified
SELECT toString(toDate(ts)) AS day, model,
    countIf(timed) AS calls,
    countIf(qualified) AS rate_calls,
    if(calls >= 5, sumIf(output_tokens, timed) / nullIf(sumIf(duration_seconds, timed), 0), NULL) AS output_rate,
    if(rate_calls >= 5, quantileExactIf(0.5)(output_tokens / duration_seconds, qualified), NULL) AS output_rate_p50,
    if(rate_calls >= 5, quantileExactIf(0.1)(output_tokens / duration_seconds, qualified), NULL) AS output_rate_p10
FROM ${MODEL_CALLS_TABLE} WHERE ${inSessionWindow(MODEL_CALLS_TABLE)} AND model != ''
GROUP BY day, model ORDER BY day, model`,
    retries: `SELECT harness, ${sumUnlessUnattributed("extra")} AS extra, ${sumUnlessUnattributed("steps")} AS steps,
    ${sumUnlessUnattributed("attempts")} AS attempts, ${sumUnlessUnattributed("failed_attempts")} AS failed_attempts,
    ${sumUnlessUnattributed("exhausted")} AS exhausted
FROM (
    SELECT harness, toUInt64(if(attempts > steps, attempts - steps, 0)) AS extra, steps, attempts,
        0 AS failed_attempts, 0 AS exhausted
    FROM (
        SELECT harness, countIf(kind = 'run_sampling_request') AS steps,
            countIf(kind = 'try_run_sampling_request') AS attempts
        FROM ${MODEL_CALL_ATTEMPTS_TABLE}
        WHERE ${inUnbucketedWindow("ts")} AND harness LIKE 'codex%' AND kind IN ('run_sampling_request', 'try_run_sampling_request')
        GROUP BY harness
    )
    UNION ALL
    SELECT harness, ${UNATTRIBUTED}, ${UNATTRIBUTED}, ${UNATTRIBUTED}, 0, 0
    FROM ${MODEL_CALLS_TABLE}
    WHERE ${inSessionWindow(MODEL_CALLS_TABLE)} AND harness LIKE 'codex%' AND NOT ${BUCKET_UNSET}
    GROUP BY harness
    UNION ALL
    SELECT 'oh-my-pi', (
        SELECT count() FROM ${HOOK_ROWS_TABLE}
        WHERE ${inSessionWindow(HOOK_ROWS_TABLE)} AND harness = 'oh-my-pi' AND event_type = 'retry' AND attrs_string['phase'] = 'start'
    ), 0, 0, 0, 0
    WHERE (SELECT count() FROM ${MODEL_CALLS_TABLE} WHERE ${inSessionWindow(MODEL_CALLS_TABLE)} AND harness = 'oh-my-pi') > 0
    UNION ALL
    SELECT 'claude-code', (
        SELECT countIf(attempt > 1) FROM ${MODEL_CALLS_TABLE} WHERE ${inSessionWindow(MODEL_CALLS_TABLE)} AND harness = 'claude-code'
    ), 0, 0, if(${BUCKET_UNSET}, (
        SELECT countIf(kind = 'api_error') FROM ${MODEL_CALL_ATTEMPTS_TABLE} WHERE ${inWindow("ts")} AND harness = 'claude-code'
    ), ${UNATTRIBUTED}), if(${BUCKET_UNSET}, (
        SELECT countIf(kind = 'api_retries_exhausted') FROM ${MODEL_CALL_ATTEMPTS_TABLE} WHERE ${inWindow("ts")} AND harness = 'claude-code'
    ), ${UNATTRIBUTED})
    WHERE (SELECT count() FROM ${MODEL_CALLS_TABLE} WHERE ${inSessionWindow(MODEL_CALLS_TABLE)} AND harness = 'claude-code') > 0
) GROUP BY ROLLUP(harness)
ORDER BY multiIf(harness LIKE 'codex%', 0, harness = 'oh-my-pi', 1, harness = 'claude-code', 2, 3), harness`,
    daily: `SELECT toString(toDate(ts)) AS day, harness, countIf(outcome != 'cancelled') AS rated_calls,
    countIf(outcome = 'failed') AS failed, if(rated_calls > 0, 100 * failed / rated_calls, NULL) AS error_rate,
    quantileExact(0.5)(ttft_seconds) AS ttft_p50
FROM ${MODEL_CALLS_TABLE} WHERE ${inSessionWindow(MODEL_CALLS_TABLE)} GROUP BY day, harness ORDER BY day, harness`,
    errors: `SELECT harness, model, error_class, count() AS n, toString(max(ts)) AS last_seen, count() OVER () AS total_rows
FROM ${MODEL_CALLS_TABLE} WHERE ${inSessionWindow(MODEL_CALLS_TABLE)} AND outcome = 'failed'
GROUP BY harness, model, error_class ORDER BY n DESC LIMIT 25`,
  },
  recurrence: {
    targets: `SELECT target, arrayStringConcat(arraySort(groupUniqArray(harness)), ', ') AS harnesses,
    uniqExact(harness, task_id) AS tasks, uniqExact(toDate(ts, 'Europe/London')) AS days,
    count() AS calls, countIf(outcome = 'failed') AS failed, count() OVER () AS total_files
FROM (
    SELECT c.harness AS harness, c.task_id AS task_id, c.ts AS ts, c.outcome AS outcome, target
    FROM ${TOOL_CALLS_TABLE} AS c
    ARRAY JOIN c.targets AS target
    WHERE ${inBucketWindowOf("c", "ts")} AND c.task_id != ''
        AND ${outsideEvaluation("c")}
)
GROUP BY target HAVING tasks >= 2 ORDER BY tasks DESC, calls DESC LIMIT 30`,
    target_summary: `SELECT uniqExact(target) AS targets, uniqExactIf(target, tasks >= 2) AS recurring
FROM (
    SELECT target, uniqExact(harness, task_id) AS tasks
    FROM (
        SELECT c.harness AS harness, c.task_id AS task_id, target
        FROM ${TOOL_CALLS_TABLE} AS c
        ARRAY JOIN c.targets AS target
        WHERE ${inBucketWindowOf("c", "ts")} AND c.task_id != ''
            AND ${outsideEvaluation("c")}
    ) GROUP BY target
)`,
    clusters: clusters(inBucketWindowOf("c", "ts"), "tasks >= 2"),
    cluster_summary: `SELECT count() AS clusters, countIf(tasks >= 2) AS recurring FROM (
    SELECT tool_family, failure_class, uniqExact(harness, task_id) AS tasks
    FROM (${failures(inBucketWindowOf("c", "ts"))})
    GROUP BY tool_family, failure_class
)`,
    actionable: clusters(LONDON_WEEK_OF("c"), ACTIONABLE),
    actionable_summary: `SELECT count() AS actionable FROM (
    SELECT tool_family, failure_class, count() AS occurrences,
        uniqExact(harness, task_id) AS tasks, uniqExact(toDate(ts, 'Europe/London')) AS days
    FROM (${failures(LONDON_WEEK_OF("c"))})
    GROUP BY tool_family, failure_class HAVING ${ACTIONABLE}
)`,
    daily: `SELECT toString(toDate(ts)) AS day, harness, count() AS failures,
    uniqExact(tool_family, failure_class) AS clusters
FROM (${failures(inBucketWindowOf("c", "ts"))})
GROUP BY day, harness ORDER BY day`,
  },
  intent: {
    kpi: `SELECT harness, tasks, all_tasks, greatest(all_tasks, tasks) - tasks AS before_export,
    labelled, corrected_n, corrected_den, frustrated_n, frustrated_den,
    ${rateOf("labelled", "tasks")} AS labelled_rate,
    ${rateOf("corrected_n", "corrected_den")} AS corrected_rate,
    ${rateOf("frustrated_n", "frustrated_den")} AS frustrated_rate
FROM (
    SELECT harness, sum(tasks) AS tasks, sum(all_tasks) AS all_tasks, sum(labelled) AS labelled,
        sum(corrected_n) AS corrected_n, sum(corrected_den) AS corrected_den,
        sum(frustrated_n) AS frustrated_n, sum(frustrated_den) AS frustrated_den
    FROM (
        SELECT harness, 0 AS tasks, count() AS all_tasks, 0 AS labelled, 0 AS corrected_n, 0 AS corrected_den,
            0 AS frustrated_n, 0 AS frustrated_den
        FROM ${TASK_OUTCOMES_TABLE} WHERE ${inTaskWindow("start_ts")} GROUP BY harness
        UNION ALL
        SELECT harness, count(), 0, sum(labelled), ${CORRECTED_N}, ${CORRECTED_DEN},
            countIf(${NEXT_PROMPT} AND sentiment_next = 'frustrated'), countIf(${NEXT_PROMPT} AND sentiment_next != '')
        FROM ${TASK_LABELS_TABLE} WHERE ${inTaskWindow("start_ts")} GROUP BY harness
    ) GROUP BY ROLLUP(harness)
) ORDER BY harness`,
    daily: `SELECT toString(toDate(start_ts)) AS day, harness, ${CORRECTED_N} AS corrected_n,
    ${CORRECTED_DEN} AS corrected_den, ${rateOf(CORRECTED_N, CORRECTED_DEN)} AS corrected_rate
FROM ${TASK_LABELS_TABLE} WHERE ${inTaskWindow("start_ts")} GROUP BY day, harness ORDER BY day, harness`,
    task_types: `SELECT harness, task_type, count() AS tasks
FROM ${TASK_LABELS_TABLE} WHERE ${inTaskWindow("start_ts")} AND labelled = 1
GROUP BY harness, task_type ORDER BY harness, task_type`,
    task_type_mix: `SELECT task_type, tasks, labelled_total, ${rateOf("tasks", "labelled_total")} AS share_rate
FROM (
    SELECT task_type, count() AS tasks, sum(count()) OVER () AS labelled_total
    FROM ${TASK_LABELS_TABLE} WHERE ${inTaskWindow("start_ts")} AND labelled = 1 GROUP BY task_type
) ORDER BY ${orderRank(TASK_TYPE_ORDER, "task_type")}, task_type`,
    correction_kinds: `SELECT harness, correction_kind_next AS correction_kind, count() AS tasks
FROM ${TASK_LABELS_TABLE} WHERE ${inTaskWindow("start_ts")} AND ${NEXT_PROMPT} AND corrected_next = 1
GROUP BY harness, correction_kind ORDER BY harness, correction_kind`,
    correction_kind_totals: `SELECT correction_kind_next AS correction_kind, count() AS tasks
FROM ${TASK_LABELS_TABLE} WHERE ${inTaskWindow("start_ts")} AND ${NEXT_PROMPT} AND corrected_next = 1
GROUP BY correction_kind ORDER BY correction_kind`,
    effort_payoff: `SELECT task_type, effort, count() AS tasks,
    ${CORRECTED_N} AS corrected_n, ${CORRECTED_DEN} AS corrected_den,
    ${rateOf(CORRECTED_N, CORRECTED_DEN)} AS corrected_rate,
    sumIf(clean_completion, ${NEXT_PROMPT}) AS clean_n, countIf(${NEXT_PROMPT} AND clean_completion IS NOT NULL) AS clean_den,
    ${rateOf(`sumIf(clean_completion, ${NEXT_PROMPT})`, `countIf(${NEXT_PROMPT} AND clean_completion IS NOT NULL)`)} AS clean_rate
FROM ${TASK_LABELS_TABLE} WHERE ${inTaskWindow("start_ts")} AND labelled = 1 AND task_type != ''
GROUP BY task_type, effort
ORDER BY ${orderRank(TASK_TYPE_ORDER, "task_type")}, task_type, ${orderRank(EFFORT_ORDER, "effort")}, effort`,
    recent: `SELECT l.harness AS harness, l.session_id AS session_id, l.task_id AS task_id,
    toString(l.start_ts) AS started, l.task_type AS task_type, l.effort AS effort,
    l.correction_kind_next AS correction_kind, l.sentiment_next AS sentiment_next
FROM ${TASK_LABELS_TABLE} AS l
WHERE ${inWindowOf("l", "start_ts")} AND ${taskBucketMember("l")} AND l.harness != 'codex_exec' AND l.corrected_next = 1
ORDER BY l.start_ts DESC LIMIT 25`,
  },
  interventions: {
    cluster_daily: `SELECT toString(toDate(t.start_ts)) AS day, f.harness AS harness, f.tool_family AS tool_family,
    f.failure_class AS failure_class, count() AS occurrences, uniqExact(f.task_id) AS tasks
FROM (${failures(inBucketWindowOf("c", "ts"))}) AS f
INNER JOIN (
    SELECT harness, task_id, min(start_ts) AS start_ts FROM ${TASK_OUTCOMES_TABLE} WHERE ${inTaskWindow("start_ts")} GROUP BY harness, task_id
) AS t ON t.harness = f.harness AND t.task_id = f.task_id
GROUP BY day, harness, tool_family, failure_class ORDER BY day`,
    task_daily: `SELECT toString(toDate(start_ts)) AS day, harness, count() AS tasks
FROM ${TASK_OUTCOMES_TABLE} WHERE ${inTaskWindow("start_ts")} GROUP BY day, harness ORDER BY day`,
    baseline_daily: `SELECT day, sum(f_n) AS failures, sum(t_n) AS tasks, sum(c_n) AS corrected, sum(l_n) AS labelled,
    if(sum(t_n) > 0, 100 * sum(f_n) / sum(t_n), NULL) AS failures_rate,
    if(sum(l_n) > 0, 100 * sum(c_n) / sum(l_n), NULL) AS corrected_rate
FROM (
    SELECT toString(toDate(ts)) AS day, count() AS f_n, toUInt64(0) AS t_n,
        toUInt64(0) AS c_n, toUInt64(0) AS l_n
    FROM (${failures(inBucketWindowOf("c", "ts"))}) GROUP BY day
    UNION ALL
    SELECT toString(toDate(start_ts)) AS day, toUInt64(0) AS f_n, count() AS t_n,
        toUInt64(0) AS c_n, toUInt64(0) AS l_n
    FROM ${TASK_OUTCOMES_TABLE} WHERE ${inTaskWindow("start_ts")} GROUP BY day
    UNION ALL
    SELECT toString(toDate(start_ts)) AS day, toUInt64(0) AS f_n, toUInt64(0) AS t_n,
        ${CORRECTED_N} AS c_n, ${CORRECTED_DEN} AS l_n
    FROM ${TASK_LABELS_TABLE} WHERE ${inTaskWindow("start_ts")} GROUP BY day
)
GROUP BY day HAVING tasks > 0 OR labelled > 0 ORDER BY day`,
  },
};

export const SESSION_QUERIES: ViewQueries = {
  tasks: `SELECT t.task_id AS task_id, toString(t.start_ts) AS started, t.duration_seconds AS duration_seconds,
    t.model AS model, t.effort AS effort, t.model_steps AS model_steps, t.output_tokens AS output_tokens,
    t.reasoning_tokens AS reasoning_tokens, t.interrupted AS interrupted, t.steered AS steered,
    t.errored AS errored, t.quick_follow_up AS quick_follow_up, t.clean_completion AS clean_completion,
    arrayStringConcat(t.friction_observed, ', ') AS observed,
    l.task_type AS task_type, l.corrected_next AS corrected_next, l.correction_kind_next AS correction_kind
FROM ${TASK_OUTCOMES_TABLE} AS t
LEFT JOIN (
    SELECT task_id, task_type, corrected_next, correction_kind_next FROM ${TASK_LABELS_TABLE}
    WHERE harness = {harness:String} AND session_id = {session:String}
) AS l ON l.task_id = t.task_id
WHERE t.harness = {harness:String} AND t.session_id = {session:String} ORDER BY t.start_ts`,
  usage: `SELECT model, effort, count() AS operations, sum(input_tokens) AS input, sum(cached_input) AS cached,
    sum(output_tokens) AS output, sum(reasoning_tokens) AS reasoning
FROM ${USAGE_EVENTS_TABLE} WHERE harness = {harness:String} AND session_id = {session:String}
GROUP BY model, effort ORDER BY input DESC`,
  calls: `SELECT toString(ts) AS at, task_id, tool, outcome, exit_code, duration_ms, command_head, command_sub,
    if(trimBoth(concat(command_head, ' ', command_sub)) = '', '—', trimBoth(concat(command_head, ' ', command_sub))) AS command,
    failure_signature, arrayStringConcat(targets, ', ') AS targets
FROM ${TOOL_CALLS_TABLE} WHERE harness = {harness:String} AND session_id = {session:String} ORDER BY ts LIMIT 500`,
  model_calls: `SELECT outcome, error_class, count() AS n, quantileExact(0.5)(ttft_seconds) AS ttft_p50,
    quantileExact(0.5)(duration_seconds) AS p50
FROM ${MODEL_CALLS_TABLE} WHERE harness = {harness:String} AND session_id = {session:String}
GROUP BY outcome, error_class ORDER BY n DESC`,
  signals: `SELECT toString(ts) AS at, turn_id, signal, if(signal = 'prompt', '', detail) AS detail, source, tool
FROM ${USER_SIGNALS_TABLE} WHERE harness = {harness:String} AND session_id = {session:String} AND signal != 'prompt'
ORDER BY ts LIMIT 500`,
  head_counts: `SELECT
    (SELECT count() FROM ${TASK_OUTCOMES_TABLE} WHERE harness = {harness:String} AND session_id = {session:String}) AS tasks,
    (SELECT count() FROM ${TOOL_CALLS_TABLE} WHERE harness = {harness:String} AND session_id = {session:String}) AS calls,
    (SELECT countIf(outcome = 'failed') FROM ${TOOL_CALLS_TABLE} WHERE harness = {harness:String} AND session_id = {session:String}) AS failed,
    (SELECT count() FROM ${USER_SIGNALS_TABLE} WHERE harness = {harness:String} AND session_id = {session:String} AND signal != 'prompt') AS signals`,
};
