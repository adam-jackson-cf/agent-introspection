import {
  ACTIVITY_CATEGORY_CLASSES,
  HARNESSES,
  type ActivityCategory,
  type TrendState,
} from "../../src/contracts";
import { EFFORT_ORDER } from "../../src/format";
import { SNAPSHOT_DAYS } from "../clickhouse";

export type ViewQueries = Record<string, string>;

export const USAGE_EVENTS_TABLE = "introspection.usage_events_snapshot";
export const TOOL_CALLS_TABLE = "introspection.tool_calls_snapshot";
export const USER_SIGNALS_TABLE = "introspection.user_signals_snapshot";
export const MODEL_CALLS_TABLE = "introspection.model_calls_snapshot";
export const MODEL_CALL_ATTEMPTS_TABLE =
  "introspection.model_call_attempts_snapshot";
export const TASK_DIAGNOSTICS_TABLE = "introspection.task_diagnostics_snapshot";
export const DAILY_ANCHOR_ROLLUPS_TABLE = "introspection.daily_anchor_rollups";
export const HOOK_EXECUTIONS_TABLE = "introspection.hook_executions_snapshot";
export const DELEGATION_EVENTS_TABLE =
  "introspection.delegation_events_snapshot";
export const INSTRUCTION_EVENTS_TABLE =
  "introspection.instruction_events_snapshot";
export const PROBE_RUNS_TABLE = "introspection.probe_runs";
export const CODEX_SPAWN_SESSIONS_TABLE =
  "introspection.codex_spawn_sessions_cache";
export const SAFETY_EVENTS_TABLE = "introspection.safety_events_snapshot";

export const probeExecError = (alias = ""): string => {
  const p = alias ? `${alias}.` : "";
  return `(${p}execution_status IN ('timeout', 'missing_binary', 'exec_error') OR (${p}execution_status = '' AND (JSONExtractString(${p}details_json, 'status') IN ('error', 'timeout', 'missing_binary', 'exec_error') OR JSONExtract(${p}details_json, 'exit_code', 'Nullable(Int64)') IN (-1, 127))))`;
};

export const MIN_RATE_N = 20;

export const START = "{start:DateTime64(3, 'UTC')}";
export const END = "{end:DateTime64(3, 'UTC')}";
export const TAIL_START = `greatest(${START}, ${END} - INTERVAL ${SNAPSHOT_DAYS} DAY, now64(3) - INTERVAL ${SNAPSHOT_DAYS} DAY)`;
export const ENABLED_HARNESSES =
  "(SELECT harness FROM introspection.harnesses WHERE enabled = 1)";
export const harnessFilter = (column: string): string =>
  `${column} IN ${ENABLED_HARNESSES} AND ({harness:String} = '' OR ${column} = {harness:String})`;
export const HARNESS_FILTER = harnessFilter("harness");

export const escapeClickHouseString = (value: string): string =>
  value.replace(/\\/g, "\\\\").replace(/'/g, "\\'");

export const categoryClassesSql = (category: ActivityCategory): string =>
  ACTIVITY_CATEGORY_CLASSES[category].map((cls) => `'${cls}'`).join(", ");

export const bucketFilter = (column = "project_bucket"): string =>
  `({project_bucket:String} = '' OR ${column} = {project_bucket:String})`;
export const bucketClassFilter = (column = "bucket_class"): string =>
  `(({project_bucket:String} = 'unattributed' AND (${column} = 'unattributed' OR ${column} = '')) OR ({include_unattributed:String} = '1' AND (${column} = 'unattributed' OR ${column} = '')) OR ({bucket_class:String} = 'code_generation' AND ${column} IN (${categoryClassesSql("code_generation")})) OR ({bucket_class:String} = 'prose_generation' AND ${column} IN (${categoryClassesSql("prose_generation")})) OR ({bucket_class:String} = 'sandbox_automation' AND ${column} IN (${categoryClassesSql("sandbox_automation")})) OR ({bucket_class:String} IN ('', 'all', 'all_attributed') AND ${column} != 'unattributed' AND ${column} != '') OR ${column} = {bucket_class:String})`;
export const BUCKET_FILTER = bucketFilter("project_bucket");
export const BUCKET_CLASS_FILTER = bucketClassFilter("bucket_class");

export const bucketScope = (alias = ""): string => {
  const prefix = alias ? `${alias}.` : "";
  return `${bucketFilter(`${prefix}project_bucket`)} AND ${bucketClassFilter(`${prefix}bucket_class`)}`;
};

export const BUCKET_UNSET =
  "({project_bucket:String} = '' AND ({bucket_class:String} = '' OR {bucket_class:String} = 'all') AND {include_unattributed:String} = '1')";
export const CLEAN_DEFAULT_SCOPE =
  "({bucket_class:String} IN ('', 'code_generation', 'prose_generation') AND {include_unattributed:String} != '1' AND {project_bucket:String} != 'unattributed')";
export const cleanInteractiveScope = (alias = ""): string => {
  const prefix = alias ? `${alias}.` : "";
  return `(NOT ${CLEAN_DEFAULT_SCOPE} OR ${prefix}is_clean_interactive = 1)`;
};
export const cleanSessionGuard = (
  harnessExpr: string,
  sessionExpr: string,
): string =>
  `(NOT ${CLEAN_DEFAULT_SCOPE} OR (${harnessExpr}, ${sessionExpr}) IN (
        SELECT td.harness, td.session_id
        FROM ${TASK_DIAGNOSTICS_TABLE} AS td
        WHERE ${harnessFilter("td.harness")} AND td.is_clean_interactive = 1 AND td.session_id != ''
    ))`;

export const inWindow = (ts: string): string =>
  `${ts} >= ${START} AND ${ts} < ${END} AND ${HARNESS_FILTER}`;
export const inBucketWindow = (ts: string): string =>
  `${inWindow(ts)} AND ${bucketScope()}`;
export const cleanRollupSessionGuard = (
  harnessExpr: string,
  sessionExpr: string,
): string =>
  `(NOT ${CLEAN_DEFAULT_SCOPE} OR (${sessionExpr} != '' AND (toString(${harnessExpr}), ${sessionExpr}) IN (
        SELECT toString(r.harness), arrayJoin(r.session_ids)
        FROM ${DAILY_ANCHOR_ROLLUPS_TABLE} AS r FINAL
        WHERE r.date >= toDate(${START}) - INTERVAL 1 DAY
            AND r.date <= toDate(${END}) + INTERVAL 1 DAY
            AND ${harnessFilter("r.harness")}
            AND r.is_clean_interactive = 1
    )))`;

export const inCleanBucketWindow = (
  ts: string,
  harnessCol = "harness",
  sessionCol = "coalesce(nullIf(root_session_id, ''), session_id)",
): string =>
  `${inBucketWindow(ts)} AND ${cleanSessionGuard(harnessCol, sessionCol)}`;
export const inRollupWindow = (alias = "r"): string =>
  `${alias}.date >= toDate(${START}) AND ${alias}.date <= toDate(${END} - INTERVAL 1 SECOND) AND ${harnessFilter(`${alias}.harness`)} AND ${bucketScope(alias)}`;
export const inCleanRollupWindow = (alias = "r"): string =>
  `${inRollupWindow(alias)} AND ${cleanInteractiveScope(alias)}`;
export const inSafetyRollupWindow = (alias = "r"): string =>
  `${alias}.date >= greatest(toDate(${START}), toDate(now64(3) - INTERVAL ${SNAPSHOT_DAYS} DAY)) AND ${alias}.date <= toDate(${END} - INTERVAL 1 SECOND) AND ${harnessFilter(`${alias}.harness`)} AND ${bucketScope(alias)}`;

export const CODEX_SPAWN_EDGES = `SELECT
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

export const inSessionWindow = (table: string): string =>
  `${inWindow("ts")} AND (${BUCKET_UNSET} OR (harness, session_id) IN (
        SELECT sb.harness, sb.session_id
        FROM (
            SELECT td.harness AS harness, td.session_id AS session_id,
                any(td.project_bucket) AS pb,
                any(td.bucket_class) AS bc,
                uniqExact(td.project_bucket) AS distinct_buckets,
                uniqExact(td.bucket_class) AS distinct_classes
            FROM ${TASK_DIAGNOSTICS_TABLE} AS td
            WHERE ${harnessFilter("td.harness")} AND ${cleanInteractiveScope("td")} AND td.session_id != '' AND td.start_ts < ${END} AND NOT ${BUCKET_UNSET}
            GROUP BY td.harness, td.session_id
            HAVING distinct_buckets = 1 AND distinct_classes = 1
        ) AS sb
        WHERE ${bucketFilter("sb.pb")} AND ${bucketClassFilter("sb.bc")}
    ) OR (harness, session_id, ts) IN (
        SELECT x.harness, x.session_id, x.ts
        FROM (SELECT harness, session_id, ts, toDateTime64(ts, 9, 'UTC') AS at FROM ${table}
            WHERE ${inWindow("ts")} AND session_id != '' AND NOT ${BUCKET_UNSET}) AS x
        ASOF INNER JOIN (SELECT harness, session_id, toDateTime64(start_ts, 9, 'UTC') AS start_at,
                toDateTime64(end_ts, 9, 'UTC') AS end_at, project_bucket, bucket_class
            FROM ${TASK_DIAGNOSTICS_TABLE} WHERE ${HARNESS_FILTER} AND ${cleanInteractiveScope()} AND session_id != '' AND start_ts < ${END}) AS w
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
                ON e3.harness = e2.harness AND e3.child_session_id = e2.parent_session_id
            LEFT JOIN codex_edges AS e4
                ON e4.harness = e3.harness AND e4.child_session_id = e3.parent_session_id
        ) AS e
        ASOF INNER JOIN (SELECT harness, session_id, toDateTime64(start_ts, 9, 'UTC') AS start_at,
                toDateTime64(end_ts, 9, 'UTC') AS end_at, project_bucket, bucket_class
            FROM ${TASK_DIAGNOSTICS_TABLE} WHERE ${HARNESS_FILTER} AND session_id != '' AND start_ts < ${END}) AS w
            ON w.harness = e.harness AND w.session_id = e.ancestor_session_id AND e.root_spawn_at >= w.start_at
        WHERE e.root_spawn_at <= w.end_at AND ${bucketScope("w")}))`;

export const EXPLICIT = "outcome IN ('succeeded', 'failed', 'aborted')";
export const NOT_POLLING =
  "tool NOT IN ('wait', 'write_stdin', 'wait_agent', 'wait_threads', 'collaborationwait_agent', 'sleep', 'get_goal', 'get_usage_limits')";
export const VERIFIABLE = "shape_v2 = 1 AND tool_family = 'shell'";
export const VERIFIED = `${VERIFIABLE} AND notEmpty(verification_kinds)`;
export const APPROVALS = "('approved', 'approved_with_amendment', 'accept')";
export const NEXT_PROMPT = "harness != 'codex_exec'";

export const rateOf = (numerator: string, denominator: string): string =>
  `if(${denominator} > 0, 100 * ${numerator} / ${denominator}, NULL)`;
export const shareOfTotal = (expr: string): string =>
  rateOf(expr, `sum(${expr}) OVER ()`);

export const TASK_TYPE_ORDER = [
  "bugfix",
  "feature",
  "refactor",
  "investigate",
  "review",
  "ops",
  "docs",
  "continue",
];

export const sqlArray = (items: readonly string[]): string =>
  `[${items.map((item) => `'${item}'`).join(", ")}]`;
export const orderRank = (order: readonly string[], column: string): string =>
  `if(indexOf(${sqlArray(order)}, ${column}) = 0, ${order.length + 1}, indexOf(${sqlArray(order)}, ${column}))`;
export const harnessRank = (column: string): string =>
  orderRank(HARNESSES, column);
export const EFFORT_RANK = orderRank(EFFORT_ORDER, "effort");

export const caught = (prefix = ""): string =>
  `${prefix}failed > 0 AND arrayExists(t -> t > ${prefix}first_failure, ${prefix}successes)`;

export const TREND_ORDER: readonly TrendState[] = [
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
    toUInt64(sum(r.input_tokens + r.output_tokens)) AS total_tokens
FROM ${DAILY_ANCHOR_ROLLUPS_TABLE} AS r FINAL
WHERE r.project_bucket != '' AND r.harness IN ${ENABLED_HARNESSES}
GROUP BY r.project_bucket, r.bucket_class
HAVING tasks > 0
ORDER BY tasks DESC, project_bucket ASC`,
  bucket_classes: `SELECT r.bucket_class AS bucket_class,
    uniqExact(r.project_bucket) AS buckets,
    toUInt64(sum(r.tasks)) AS tasks,
    toUInt64(sum(r.input_tokens + r.output_tokens)) AS total_tokens
FROM ${DAILY_ANCHOR_ROLLUPS_TABLE} AS r FINAL
WHERE r.bucket_class != '' AND r.harness IN ${ENABLED_HARNESSES}
GROUP BY r.bucket_class
HAVING tasks > 0
ORDER BY tasks DESC, bucket_class ASC`,
};

export const WINDOW_SCOPE_TOTALS = `SELECT
    toUInt64(sum(r.tasks)) AS unfiltered_tasks,
    toUInt64(sum(r.tool_calls)) AS unfiltered_tool_calls,
    toUInt64(sum(r.edited_source_tasks)) AS unfiltered_edited_source_tasks,
    toUInt64(sum(r.corrected_next_den)) AS unfiltered_labelled_tasks
FROM ${DAILY_ANCHOR_ROLLUPS_TABLE} AS r FINAL
WHERE r.date >= toDate(${START})
    AND r.date <= toDate(${END} - INTERVAL 1 SECOND)
    AND r.harness IN ${ENABLED_HARNESSES}`;

export const COMPACTION_ROLLUP_COLS = `toUInt64(sum(r.compaction_count)) AS total_compactions,
    toUInt64(greatest(0, toInt64(sum(r.compaction_count)) - toInt64(sum(r.inferred_compaction_count)))) AS explicit_compactions,
    toUInt64(sum(r.inferred_compaction_count)) AS inferred_compactions`;
