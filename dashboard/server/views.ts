import {
  ACTIVITY_CATEGORY_CLASSES,
  BEHAVIORAL_REGIMES,
  BUCKET_CLASSES,
  CORRECTION_KINDS,
  COST_TAIL_DURATION_SECONDS_THRESHOLD,
  COST_TAIL_TOKENS_THRESHOLD,
  ERROR_CATEGORIES,
  FRICTION_TARGETS,
  HANDOFF_INTENTS,
  HARNESSES,
  OUTCOME_STATES,
  toTrendState,
  VERIFY_DEPTHS,
  type ActivityCategory,
  type AnalyticalViewId,
  type OverviewVerdict,
  type Row,
  type SafetyHygiene,
  type ThemeViewId,
  type TrendState,
  type VerdictTone,
  type ViewId,
  type ViewVerdict,
  type WindowMode,
} from "../src/contracts";
import { SNAPSHOT_DAYS } from "./clickhouse";
import { EFFORT_ORDER, VERIFICATION_KINDS } from "../src/format";
import {
  classifyTrendWindows,
  DEFAULT_PRIOR_DAYS,
  DEFAULT_RECENT_DAYS,
  type TrendDailyPoint,
} from "./trend-classifier";
import {
  buildOverviewHighlights,
  buildThemePockets,
  type PocketSpec,
} from "./theme-pockets";

export type ViewQueries = Record<string, string>;

const USAGE_EVENTS_TABLE = "introspection.usage_events_snapshot";
const TOOL_CALLS_TABLE = "introspection.tool_calls_snapshot";
const USER_SIGNALS_TABLE = "introspection.user_signals_snapshot";
const MODEL_CALLS_TABLE = "introspection.model_calls_snapshot";
const MODEL_CALL_ATTEMPTS_TABLE = "introspection.model_call_attempts_snapshot";
const TASK_DIAGNOSTICS_TABLE = "introspection.task_diagnostics_snapshot";
const TASK_OUTCOMES_LIVE_TABLE = "introspection.task_outcomes";
const DAILY_ANCHOR_ROLLUPS_TABLE = "introspection.daily_anchor_rollups";
const HOOK_EXECUTIONS_TABLE = "introspection.hook_executions";
const DELEGATION_EVENTS_TABLE = "introspection.delegation_events";
const PROBE_RUNS_TABLE = "introspection.probe_runs";
const CODEX_SPAWN_SESSIONS_TABLE = "introspection.codex_spawn_sessions";
const SAFETY_EVENTS_TABLE = "introspection.safety_events_snapshot";
const SAFETY_EVENTS_LIVE_TABLE = "introspection.safety_events";

export const probeExecError = (alias = ""): string => {
  const p = alias ? `${alias}.` : "";
  return `(${p}execution_status IN ('timeout', 'missing_binary', 'exec_error') OR (${p}execution_status = '' AND (JSONExtractString(${p}details_json, 'status') IN ('error', 'timeout', 'missing_binary', 'exec_error') OR JSONExtract(${p}details_json, 'exit_code', 'Nullable(Int64)') IN (-1, 127))))`;
};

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

const categoryClassesSql = (category: ActivityCategory): string =>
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

const BUCKET_UNSET =
  "({project_bucket:String} = '' AND ({bucket_class:String} = '' OR {bucket_class:String} = 'all') AND {include_unattributed:String} = '1')";
const CLEAN_DEFAULT_SCOPE =
  "({bucket_class:String} IN ('', 'code_generation', 'prose_generation') AND {include_unattributed:String} != '1' AND {project_bucket:String} != 'unattributed')";
export const cleanInteractiveScope = (alias = ""): string => {
  const prefix = alias ? `${alias}.` : "";
  return `(NOT ${CLEAN_DEFAULT_SCOPE} OR ${prefix}is_clean_interactive = 1)`;
};
const cleanSessionGuard = (harnessExpr: string, sessionExpr: string): string =>
  `(NOT ${CLEAN_DEFAULT_SCOPE} OR (${harnessExpr}, ${sessionExpr}) IN (
        SELECT td.harness, td.session_id
        FROM ${TASK_DIAGNOSTICS_TABLE} AS td
        WHERE ${harnessFilter("td.harness")} AND td.is_clean_interactive = 1 AND td.session_id != ''
    ))`;

export const inWindow = (ts: string): string =>
  `${ts} >= ${START} AND ${ts} < ${END} AND ${HARNESS_FILTER}`;
const inBucketWindow = (ts: string): string =>
  `${inWindow(ts)} AND ${bucketScope()}`;
const cleanRollupSessionGuard = (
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

const inCleanBucketWindow = (
  ts: string,
  harnessCol = "harness",
  sessionCol = "coalesce(nullIf(root_session_id, ''), session_id)",
): string =>
  `${inBucketWindow(ts)} AND ${cleanSessionGuard(harnessCol, sessionCol)}`;
const inRollupWindow = (alias = "r"): string =>
  `${alias}.date >= toDate(${START}) AND ${alias}.date <= toDate(${END} - INTERVAL 1 SECOND) AND ${harnessFilter(`${alias}.harness`)} AND ${bucketScope(alias)}`;
const inCleanRollupWindow = (alias = "r"): string =>
  `${inRollupWindow(alias)} AND ${cleanInteractiveScope(alias)}`;
const inSafetyRollupWindow = (alias = "r"): string =>
  `${alias}.date >= greatest(toDate(${START}), toDate(now64(3) - INTERVAL ${SNAPSHOT_DAYS} DAY)) AND ${alias}.date <= toDate(${END} - INTERVAL 1 SECOND) AND ${harnessFilter(`${alias}.harness`)} AND ${bucketScope(alias)}`;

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

const EXPLICIT = "outcome IN ('succeeded', 'failed', 'aborted')";
const NOT_POLLING =
  "tool NOT IN ('wait', 'write_stdin', 'wait_agent', 'wait_threads', 'collaborationwait_agent', 'sleep', 'get_goal', 'get_usage_limits')";
const VERIFIABLE = "shape_v2 = 1 AND tool_family = 'shell'";
const VERIFIED = `${VERIFIABLE} AND notEmpty(verification_kinds)`;
const APPROVALS = "('approved', 'approved_with_amendment', 'accept')";
const NEXT_PROMPT = "harness != 'codex_exec'";

const rateOf = (numerator: string, denominator: string): string =>
  `if(${denominator} > 0, 100 * ${numerator} / ${denominator}, NULL)`;
const shareOfTotal = (expr: string): string =>
  rateOf(expr, `sum(${expr}) OVER ()`);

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
const EFFORT_RANK = orderRank(EFFORT_ORDER, "effort");

const caught = (prefix = ""): string =>
  `${prefix}failed > 0 AND arrayExists(t -> t > ${prefix}first_failure, ${prefix}successes)`;

const TREND_ORDER: readonly TrendState[] = [
  "worsening_emerging",
  "episodic_spike",
  "persistent_flat",
  "improving_partial",
  "improving_resolved",
  "insufficient_history",
];

type SecondaryMetricSpec = {
  alias: string;
  numExpr: string;
  denExpr: string;
  trendGate?: true;
};

type ThemeTrendSpec = {
  view: ViewId;
  themeId: string;
  themeLabel: string;
  metric: string;
  metricLabel: string;
  numExpr: string;
  denExpr: string;
  secondaries?: readonly SecondaryMetricSpec[];
};

const EXPLICIT_OUTCOME_DEN =
  "sum(if(r.explicit_outcome_calls > 0 OR r.policy_blocked_calls > 0, r.explicit_outcome_calls, r.tool_calls))";
const EXPLICIT_OUTCOME_DEN_F64 = `toFloat64(${EXPLICIT_OUTCOME_DEN})`;
const INTERRUPT_OBSERVED_DEN =
  "sum(if(r.interrupt_observed_tasks > 0, r.interrupt_observed_tasks, if(r.interrupted_tasks > 0, r.tasks, toUInt64(0))))";
const STEER_OBSERVED_DEN =
  "sum(if(r.steer_observed_tasks > 0, r.steer_observed_tasks, if(r.steered_tasks > 0, r.tasks, toUInt64(0))))";
const LEGACY_ASSISTANT_CORRECTION_NUM =
  "sum(if(r.v2_labelled_tasks > 0, r.assistant_correction_next_tasks, r.corrected_next_tasks))";
const ASSISTANT_CORRECTION_NUM_INT = `if(sum(r.v2_followup_labelled_tasks) > 0, sum(r.v2_assistant_correction_next_tasks), ${LEGACY_ASSISTANT_CORRECTION_NUM})`;
const ASSISTANT_CORRECTION_DEN_INT =
  "if(sum(r.v2_followup_labelled_tasks) > 0, sum(r.v2_followup_labelled_tasks), sum(r.corrected_next_den))";
const ASSISTANT_CORRECTION_NUM = `toFloat64(${ASSISTANT_CORRECTION_NUM_INT})`;
const ASSISTANT_CORRECTION_DEN = `toFloat64(${ASSISTANT_CORRECTION_DEN_INT})`;

export const THEME_TREND_SPECS: Record<ThemeViewId, ThemeTrendSpec> = {
  verification: {
    view: "verification",
    themeId: "TH-01",
    themeLabel: "Verification & Guardrails",
    metric: "abandoned_red_verify_rate",
    metricLabel: "Abandoned red verify rate",
    numExpr: "toFloat64(sum(r.abandoned_red_verify_tasks))",
    denExpr: "toFloat64(sum(r.tasks))",
    secondaries: [
      {
        alias: "verify_rate",
        numExpr: "toFloat64(sum(r.verified_tasks))",
        denExpr: "toFloat64(sum(r.edited_source_tasks))",
      },
      {
        alias: "gate_bypass_rate",
        numExpr: "toFloat64(sum(r.gate_bypass_tasks))",
        denExpr: "toFloat64(sum(r.tasks))",
      },
    ],
  },
  instruction: {
    view: "instruction",
    themeId: "TH-02",
    themeLabel: "Agent Instructions",
    metric: "ignored_instruction_rate",
    metricLabel: "Ignored instruction rate",
    numExpr: "toFloat64(sum(r.ignored_instruction_tasks))",
    denExpr: "toFloat64(sum(r.corrected_next_den))",
    secondaries: [
      {
        alias: "missed_context_rate",
        numExpr: "toFloat64(sum(r.missed_context_tasks))",
        denExpr: "toFloat64(sum(r.corrected_next_den))",
      },
    ],
  },
  tools: {
    view: "tools",
    themeId: "TH-03",
    themeLabel: "Tool Use & Environment",
    metric: "tool_failure_rate",
    metricLabel: "Tool failure rate",
    numExpr: "toFloat64(sum(r.failed_tool_calls))",
    denExpr: EXPLICIT_OUTCOME_DEN_F64,
    secondaries: [
      {
        alias: "env_failure_rate",
        numExpr: "toFloat64(sum(r.env_failure_calls))",
        denExpr: EXPLICIT_OUTCOME_DEN_F64,
      },
      {
        alias: "env_failure_task_rate",
        numExpr: "toFloat64(sum(r.env_failure_tasks))",
        denExpr: "toFloat64(sum(r.tasks))",
      },
    ],
  },
  models: {
    view: "models",
    themeId: "TH-04",
    themeLabel: "Model, Harness & Multi-Agent",
    metric: "errored_task_rate",
    metricLabel: "Errored task rate",
    numExpr: "toFloat64(sum(r.errored_tasks))",
    denExpr: "toFloat64(sum(r.tasks))",
    secondaries: [
      {
        alias: "delegated_error_rate",
        numExpr: "toFloat64(sum(r.delegated_errored_tasks))",
        denExpr: "toFloat64(sum(r.delegated_tasks))",
        trendGate: true,
      },
    ],
  },
  context: {
    view: "context",
    themeId: "TH-05",
    themeLabel: "Context, Memory & Caching",
    metric: "cache_cliff_rate",
    metricLabel: "Cache cliff rate",
    numExpr: "toFloat64(sum(r.cache_cliff_tasks))",
    denExpr: "toFloat64(sum(r.tasks))",
    secondaries: [
      {
        alias: "cache_hit_rate",
        numExpr: "toFloat64(sum(r.cached_input))",
        denExpr: "toFloat64(sum(r.input_tokens))",
      },
    ],
  },
  friction: {
    view: "friction",
    themeId: "TH-07",
    themeLabel: "User Friction & Handoff",
    metric: "assistant_correction_rate",
    metricLabel: "Assistant correction rate",
    numExpr: ASSISTANT_CORRECTION_NUM,
    denExpr: ASSISTANT_CORRECTION_DEN,
    secondaries: [
      {
        alias: "proactive_gap_rate",
        numExpr: "toFloat64(sum(r.proactive_gap_next_tasks))",
        denExpr: "toFloat64(sum(r.proactive_gap_next_den))",
      },
    ],
  },
  cost: {
    view: "cost",
    themeId: "TH-09",
    themeLabel: "Cost & Token Economics",
    metric: "errored_token_share",
    metricLabel: "Errored token share",
    numExpr: "toFloat64(sum(r.errored_tokens))",
    denExpr: "toFloat64(sum(r.input_tokens + r.output_tokens))",
    secondaries: [
      {
        alias: "subagent_token_share",
        numExpr: "toFloat64(sum(r.subagent_tokens))",
        denExpr: "toFloat64(sum(r.input_tokens + r.output_tokens))",
      },
    ],
  },
  safety: {
    view: "safety",
    themeId: "TH-13",
    themeLabel: "Session Safety",
    metric: "safety_guard_rate",
    metricLabel: "Compromise exposure, sensitive access & guardrail rate",
    numExpr: "toFloat64(sum(r.policy_blocked_calls + r.gate_bypasses))",
    denExpr: "toFloat64(sum(r.tool_calls))",
    secondaries: [
      {
        alias: "gate_bypass_rate",
        numExpr: "toFloat64(sum(r.gate_bypass_tasks))",
        denExpr: "toFloat64(sum(r.tasks))",
      },
    ],
  },
};

export const THEME_ORDER: readonly ThemeViewId[] = [
  "verification",
  "instruction",
  "tools",
  "models",
  "context",
  "friction",
  "cost",
  "safety",
];

export const OVERVIEW_THEME_HEALTH_SPECS: readonly ThemeTrendSpec[] = [
  {
    ...THEME_TREND_SPECS.verification,
    themeLabel: "Verification",
  },
  THEME_TREND_SPECS.instruction,
  {
    ...THEME_TREND_SPECS.tools,
    themeLabel: "Tool Use",
  },
  {
    ...THEME_TREND_SPECS.models,
    themeLabel: "Models & Harness",
  },
  THEME_TREND_SPECS.context,
  {
    view: "models",
    themeId: "TH-06",
    themeLabel: "Multi-Agent & Orchestration",
    metric: "delegated_error_rate",
    metricLabel: "Delegated error rate",
    numExpr: "toFloat64(sum(r.delegated_errored_tasks))",
    denExpr: "toFloat64(sum(r.delegated_tasks))",
  },
  THEME_TREND_SPECS.friction,
  {
    ...THEME_TREND_SPECS.cost,
    themeLabel: "Cost",
  },
  {
    view: "verification",
    themeId: "TH-10",
    themeLabel: "Guardrails & Hooks",
    metric: "gate_bypass_rate",
    metricLabel: "Gate bypass rate",
    numExpr: "toFloat64(sum(r.gate_bypass_tasks))",
    denExpr: "toFloat64(sum(r.tasks))",
  },
  {
    view: "tools",
    themeId: "TH-11",
    themeLabel: "Workspace & Environment",
    metric: "env_failure_rate",
    metricLabel: "Environment failure task rate",
    numExpr: "toFloat64(sum(r.env_failure_tasks))",
    denExpr: "toFloat64(sum(r.tasks))",
  },
  {
    view: "pipeline",
    themeId: "TH-12",
    themeLabel: "Telemetry Trust & Labelling",
    metric: "unclassified_correction_rate",
    metricLabel: "Unclassified correction rate",
    numExpr: "toFloat64(sum(r.unclassified_correction_tasks))",
    denExpr: "toFloat64(sum(r.corrected_next_tasks))",
  },
  THEME_TREND_SPECS.safety,
];

const OVERVIEW_THEME_IDS: readonly string[] = OVERVIEW_THEME_HEALTH_SPECS.map(
  (spec) => spec.themeId,
);

const trendWindowCte = (
  windowMode: WindowMode,
  partitionBy?: string,
  activeWhere?: string,
): string =>
  windowMode === "active"
    ? `    ranked AS (
        SELECT
            d.*,
            row_number() OVER (${partitionBy ? `PARTITION BY ${partitionBy} ` : ""}ORDER BY d.date DESC) AS active_day_rank
        FROM daily AS d${activeWhere ? `\n        WHERE ${activeWhere}` : ""}
    ),
    windowed AS (
        SELECT
            rk.*,
            multiIf(
                rk.active_day_rank <= 14, 'recent',
                rk.active_day_rank <= 56, 'prior',
                ''
            ) AS window_bucket
        FROM ranked AS rk
        WHERE rk.active_day_rank <= 56
    )`
    : `    as_of AS (
        SELECT toDate(${END} - INTERVAL 1 SECOND) AS ref_date
    ),
    windowed AS (
        SELECT
            d.*,
            multiIf(
                d.date >= a.ref_date - INTERVAL 13 DAY AND d.date <= a.ref_date, 'recent',
                d.date >= a.ref_date - INTERVAL 55 DAY AND d.date < a.ref_date - INTERVAL 13 DAY, 'prior',
                ''
            ) AS window_bucket
        FROM daily AS d
        CROSS JOIN as_of AS a
        WHERE d.date >= a.ref_date - INTERVAL 55 DAY AND d.date <= a.ref_date
    )`;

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

export const overviewTrendsQuery = (windowMode: WindowMode): string => `WITH
    daily AS (
        SELECT
            r.project_bucket AS project_bucket,
            r.bucket_class AS bucket_class,
            r.date AS date,
            toUInt64(sum(r.tasks)) AS day_tasks,
            toUInt64(sum(r.tool_calls)) AS day_tool_calls,
            toUInt64(${EXPLICIT_OUTCOME_DEN}) AS day_explicit_outcome_calls,
            toUInt64(sum(r.failed_tool_calls)) AS day_failed_tool_calls,
            toUInt64(sum(r.edited_source_tasks)) AS day_edited_source_tasks,
            toUInt64(sum(r.verified_tasks)) AS day_verified_tasks,
            toUInt64(sum(r.corrected_next_tasks)) AS day_corrected_next_tasks,
            toUInt64(sum(r.corrected_next_den)) AS day_corrected_next_den,
            toUInt64(sum(r.input_tokens + r.output_tokens)) AS day_total_tokens
        FROM ${DAILY_ANCHOR_ROLLUPS_TABLE} AS r FINAL
        WHERE (r.tasks > 0 OR r.input_tokens > 0 OR r.output_tokens > 0) AND ${cleanInteractiveScope("r")}
            AND r.date <= toDate(${END} - INTERVAL 1 SECOND)
            AND ${harnessFilter("r.harness")} AND ${bucketScope("r")}
        GROUP BY r.project_bucket, r.bucket_class, r.date
        HAVING day_tasks > 0
    ),
${trendWindowCte(windowMode, "d.project_bucket, d.bucket_class", "d.day_explicit_outcome_calls > 0")},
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
            toUInt64(sumIf(w.day_explicit_outcome_calls, w.window_bucket = 'recent')) AS recent_explicit_outcome_calls,
            toUInt64(sumIf(w.day_explicit_outcome_calls, w.window_bucket = 'prior')) AS prior_explicit_outcome_calls,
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
            toUInt64(sum(w.day_total_tokens)) AS total_tokens,
            toUInt64(sumIf(w.day_total_tokens, w.window_bucket = 'recent')) AS recent_total_tokens,
            toUInt64(sumIf(w.day_total_tokens, w.window_bucket = 'prior')) AS prior_total_tokens,
            groupArray(toString(w.date)) AS _trend_dates,
            groupArray(toUInt64(w.day_tasks)) AS _trend_tasks,
            groupArray(toFloat64(w.day_failed_tool_calls)) AS _trend_num,
            groupArray(toFloat64(w.day_explicit_outcome_calls)) AS _trend_den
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
            a.recent_tool_calls AS recent_tool_calls,
            a.recent_explicit_outcome_calls AS recent_explicit_outcome_calls,
            if(
                a.recent_explicit_outcome_calls > 0,
                toNullable(toFloat64(a.recent_failed_tool_calls) / toFloat64(a.recent_explicit_outcome_calls)),
                CAST(NULL, 'Nullable(Float64)')
            ) AS recent_failure_rate,
            if(
                a.prior_explicit_outcome_calls > 0,
                toNullable(toFloat64(a.prior_failed_tool_calls) / toFloat64(a.prior_explicit_outcome_calls)),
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
            a.total_tokens AS total_tokens,
            a.recent_total_tokens AS recent_total_tokens,
            if(
                a.recent_tasks > 0,
                toNullable(toFloat64(a.recent_total_tokens) / toFloat64(a.recent_tasks)),
                CAST(NULL, 'Nullable(Float64)')
            ) AS recent_tokens_per_task,
            if(
                a.prior_tasks > 0,
                toNullable(toFloat64(a.prior_total_tokens) / toFloat64(a.prior_tasks)),
                CAST(NULL, 'Nullable(Float64)')
            ) AS prior_tokens_per_task,
            if(
                a.recent_explicit_outcome_calls > 0 AND a.prior_explicit_outcome_calls > 0 AND a.prior_failed_tool_calls > 0,
                toNullable(
                    (toFloat64(a.recent_failed_tool_calls) / toFloat64(a.recent_explicit_outcome_calls))
                    / (toFloat64(a.prior_failed_tool_calls) / toFloat64(a.prior_explicit_outcome_calls))
                ),
                CAST(NULL, 'Nullable(Float64)')
            ) AS rate_ratio,
            a._trend_dates AS _trend_dates,
            a._trend_tasks AS _trend_tasks,
            a._trend_num AS _trend_num,
            a._trend_den AS _trend_den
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
    s.recent_tool_calls AS recent_tool_calls,
    s.recent_explicit_outcome_calls AS recent_explicit_outcome_calls,
    s.recent_failure_rate * 100.0 AS recent_failure_rate,
    s.prior_failure_rate * 100.0 AS prior_failure_rate,
    s.recent_verify_rate * 100.0 AS recent_verify_rate,
    s.prior_verify_rate * 100.0 AS prior_verify_rate,
    s.recent_correction_rate * 100.0 AS recent_correction_rate,
    s.prior_correction_rate * 100.0 AS prior_correction_rate,
    s.total_tokens AS total_tokens,
    s.recent_total_tokens AS recent_total_tokens,
    s.recent_tokens_per_task AS recent_tokens_per_task,
    s.prior_tokens_per_task AS prior_tokens_per_task,
    s.rate_ratio AS rate_ratio,
    toLowCardinality('insufficient_history') AS trend_state,
    s._trend_dates AS _trend_dates,
    s._trend_tasks AS _trend_tasks,
    s._trend_num AS _trend_num,
    s._trend_den AS _trend_den
FROM scored AS s
ORDER BY s.tasks DESC, s.project_bucket ASC`;

const themeDenUnit = (denExpr: string): string => {
  if (denExpr.includes("explicit_outcome_calls")) return "explicit calls";
  if (denExpr.includes("tool_calls")) return "tool calls";
  if (denExpr.includes("corrected_next_den")) return "labelled prompts";
  if (denExpr.includes("corrected_next_tasks")) return "corrected tasks";
  if (denExpr.includes("delegated_tasks")) return "delegated tasks";
  if (denExpr.includes("input_tokens")) return "tokens";
  return "tasks";
};

const themeHealthBranch = (
  spec: ThemeTrendSpec,
  numCol: string,
  denCol: string,
  windowMode: WindowMode,
  sourceTable?: string,
): string => {
  const dailyTable = sourceTable ?? "daily";
  const windowedTable = sourceTable ?? "windowed";
  const source =
    windowMode === "active"
      ? `(
            SELECT
                rk.*,
                multiIf(
                    rk.active_day_rank <= 14, 'recent',
                    rk.active_day_rank <= 56, 'prior',
                    ''
                ) AS window_bucket
            FROM (
                SELECT
                    d.date AS date,
                    d.day_tasks AS day_tasks,
                    d.${numCol} AS ${numCol},
                    d.${denCol} AS ${denCol},
                    row_number() OVER (ORDER BY d.date DESC) AS active_day_rank
                FROM ${dailyTable} AS d
                WHERE d.${denCol} > 0
            ) AS rk
            WHERE rk.active_day_rank <= 56
        )`
      : windowedTable;
  return `SELECT
            '${spec.view}' AS view,
            '${spec.themeId}' AS theme_id,
            '${escapeClickHouseString(spec.themeLabel)}' AS theme_label,
            '${spec.metric}' AS metric,
            '${escapeClickHouseString(spec.metricLabel)}' AS metric_label,
            '${themeDenUnit(spec.denExpr)}' AS den_unit,
            toUInt64(count()) AS active_days,
            toUInt64(countIf(w.window_bucket = 'recent')) AS recent_active_days,
            toUInt64(countIf(w.window_bucket = 'prior')) AS prior_active_days,
            toUInt64(sum(w.day_tasks)) AS tasks,
            toUInt64(sumIf(w.day_tasks, w.window_bucket = 'recent')) AS recent_tasks,
            toUInt64(sumIf(w.day_tasks, w.window_bucket = 'prior')) AS prior_tasks,
            toFloat64(sumIf(w.${numCol}, w.window_bucket = 'recent')) AS recent_num,
            toFloat64(sumIf(w.${denCol}, w.window_bucket = 'recent')) AS recent_den,
            toFloat64(sumIf(w.${numCol}, w.window_bucket = 'prior')) AS prior_num,
            toFloat64(sumIf(w.${denCol}, w.window_bucket = 'prior')) AS prior_den,
            groupArray(toString(w.date)) AS _trend_dates,
            groupArray(toUInt64(w.day_tasks)) AS _trend_tasks,
            groupArray(toFloat64(w.${numCol})) AS _trend_num,
            groupArray(toFloat64(w.${denCol})) AS _trend_den
        FROM ${source} AS w`;
};

const themeAlias = (themeId: string): string =>
  themeId.toLowerCase().replaceAll("-", "");

const OVERVIEW_POCKET_SPECS: readonly PocketSpec[] =
  OVERVIEW_THEME_HEALTH_SPECS.map((spec) => ({
    themeId: spec.themeId,
    metric: spec.metric,
    alias: themeAlias(spec.themeId),
    denUnit: themeDenUnit(spec.denExpr),
  }));

const SAFETY_TASK_ATTRIBUTED_DATE = `if(
                t.start_ts > toDateTime64(0, 9, 'UTC')
                AND toDateTime64(se.ts, 9, 'UTC') <= t.end_ts,
                toDate(t.start_ts, 'UTC'),
                toDate(se.ts, 'UTC')
            )`;

const safetyEventsTable = (useRetainedSafety: boolean): string =>
  useRetainedSafety ? SAFETY_EVENTS_LIVE_TABLE : SAFETY_EVENTS_TABLE;

const safetyTaskAsofJoin = (useRetainedSafety: boolean): string =>
  useRetainedSafety
    ? `ASOF LEFT JOIN (
            SELECT harness, session_id, start_ts, end_ts
            FROM ${TASK_OUTCOMES_LIVE_TABLE}
            WHERE session_id != ''
        ) AS t
            ON t.harness = se.harness
            AND t.session_id = se.session_id
            AND toDateTime64(se.ts, 9, 'UTC') >= t.start_ts`
    : `ASOF LEFT JOIN (
            SELECT harness, session_id, start_ts, end_ts, is_clean_interactive
            FROM ${TASK_DIAGNOSTICS_TABLE}
            WHERE is_subagent = 0 AND session_id != ''
        ) AS t
            ON t.harness = se.harness
            AND t.session_id = se.session_id
            AND toDateTime64(se.ts, 9, 'UTC') >= t.start_ts`;

const safetyHygieneFilter = (
  _useRetainedSafety: boolean,
  hygiene?: SafetyHygiene,
): string => {
  if (hygiene === "all") return "1";
  const cleanSessions = `SELECT toString(td_hyg.harness), td_hyg.session_id
                FROM ${TASK_DIAGNOSTICS_TABLE} AS td_hyg
                WHERE ${harnessFilter("td_hyg.harness")} AND td_hyg.is_clean_interactive = 1 AND td_hyg.session_id != ''`;
  if (hygiene === "interactive") {
    return `(se.session_id != '' AND (toString(se.harness), se.session_id) IN (${cleanSessions}))`;
  }
  return `(NOT ${CLEAN_DEFAULT_SCOPE} OR (se.session_id != '' AND (toString(se.harness), se.session_id) IN (${cleanSessions})))`;
};

const SAFETY_COMPROMISE_AFFECTED_CALLS = `toFloat64(uniqExactIf(
                tuple(
                    toString(se.harness),
                    se.session_id,
                    if(
                        toString(se.call_id) != '',
                        concat('call:', toString(se.call_id)),
                        concat('ev:', toString(se.ts), ':', toString(se.tool_name), ':', toString(se.command_head))
                    )
                ),
                (se.event_family = 'tool_refusal' AND se.kind = 'policy_blocked')
                OR (se.event_family = 'sensitive_access' AND se.kind = 'gate_bypass')
                OR (se.event_family = 'secret_exposure' AND se.exposure_tier = 'compromise')
                OR (se.event_family = 'sensitive_access' AND se.exposure_tier = 'compromise' AND se.kind != 'gate_bypass')
            ))`;

export const overviewThemePocketsQuery = (
  windowMode: WindowMode,
  useRetainedSafety = windowMode === "active",
): string => {
  const safetyTable = safetyEventsTable(useRetainedSafety);
  const taskJoin = safetyTaskAsofJoin(useRetainedSafety);
  const hygieneFilter = safetyHygieneFilter(useRetainedSafety);
  const metricCols = OVERVIEW_THEME_HEALTH_SPECS.map((spec) => {
    const alias = themeAlias(spec.themeId);
    return `            ${spec.numExpr} AS ${alias}_num,\n            ${spec.denExpr} AS ${alias}_den`;
  }).join(",\n");
  const joinedCalendarCols = OVERVIEW_THEME_HEALTH_SPECS.map((spec) => {
    const alias = themeAlias(spec.themeId);
    const numSelect =
      alias === "th13"
        ? `            coalesce(sp.safety_compromise_events, 0.0) AS th13_num`
        : `            p.${alias}_num AS ${alias}_num`;
    const denSelect =
      alias === "th13"
        ? `            greatest(p.th13_den, coalesce(sp.safety_compromise_events, 0.0)) AS th13_den`
        : `            p.${alias}_den AS ${alias}_den`;
    return `${numSelect},\n${denSelect}`;
  }).join(",\n");
  const summedCalendarCols = OVERVIEW_THEME_HEALTH_SPECS.map((spec) => {
    const alias = themeAlias(spec.themeId);
    return `    toFloat64(sum(dm.${alias}_num)) AS ${alias}_num,\n    toFloat64(sum(dm.${alias}_den)) AS ${alias}_den`;
  }).join(",\n");
  if (windowMode === "active") {
    const nonTh13Specs = OVERVIEW_THEME_HEALTH_SPECS.filter(
      (spec) => themeAlias(spec.themeId) !== "th13",
    );
    const dailyDenCols = nonTh13Specs
      .map(
        (spec) => `        ${spec.denExpr} AS ${themeAlias(spec.themeId)}_den`,
      )
      .join(",\n");
    const themeRecentFlags = nonTh13Specs
      .map((spec) => {
        const alias = themeAlias(spec.themeId);
        return `        (d.${alias}_den > 0 AND row_number() OVER (PARTITION BY (d.${alias}_den > 0) ORDER BY d.date DESC) <= ${DEFAULT_RECENT_DAYS}) AS ${alias}_recent`;
      })
      .join(",\n");
    const projMetricCols = OVERVIEW_THEME_HEALTH_SPECS.map((spec) => {
      const alias = themeAlias(spec.themeId);
      return `        ${spec.numExpr} AS ${alias}_num,\n        ${spec.denExpr} AS ${alias}_den`;
    }).join(",\n");
    const mergedProjMetricCols = OVERVIEW_THEME_HEALTH_SPECS.map((spec) => {
      const alias = themeAlias(spec.themeId);
      const numSelect =
        alias === "th13"
          ? `        coalesce(sp.safety_compromise_events, 0.0) AS th13_num`
          : `        pb.${alias}_num AS ${alias}_num`;
      const denSelect =
        alias === "th13"
          ? `        greatest(pb.th13_den, coalesce(sp.safety_compromise_events, 0.0)) AS th13_den`
          : `        pb.${alias}_den AS ${alias}_den`;
      return `${numSelect},\n${denSelect}`;
    }).join(",\n");
    const aggMetricCols = OVERVIEW_THEME_HEALTH_SPECS.map((spec) => {
      const alias = themeAlias(spec.themeId);
      const flag = alias === "th13" ? "p.th13_recent" : `dr.${alias}_recent`;
      return `    toFloat64(sumIf(p.${alias}_num, ${flag})) AS ${alias}_num,\n    toFloat64(sumIf(p.${alias}_den, ${flag})) AS ${alias}_den`;
    }).join(",\n");
    const anyDenPositive = OVERVIEW_THEME_HEALTH_SPECS.map(
      (spec) => `${themeAlias(spec.themeId)}_den > 0`,
    ).join(" OR ");
    return `WITH
    safety_daily_proj AS (
        SELECT
            ${SAFETY_TASK_ATTRIBUTED_DATE} AS date,
            se.project_bucket AS project_bucket,
            se.bucket_class AS bucket_class,
            ${SAFETY_COMPROMISE_AFFECTED_CALLS} AS safety_compromise_events
        FROM ${safetyTable} AS se
        ${taskJoin}
        WHERE toDate(se.ts) <= toDate(${END} - INTERVAL 1 SECOND) + INTERVAL 1 DAY
            AND ${harnessFilter("se.harness")} AND ${bucketScope("se")}
            AND ${hygieneFilter}
            AND se.project_bucket != ''
        GROUP BY date, se.project_bucket, se.bucket_class
        HAVING date <= toDate(${END} - INTERVAL 1 SECOND) AND safety_compromise_events > 0
    ),
    daily_totals AS (
        SELECT
            r.date AS date,
${dailyDenCols}
        FROM ${DAILY_ANCHOR_ROLLUPS_TABLE} AS r FINAL
        WHERE (r.tasks > 0 OR r.input_tokens > 0 OR r.output_tokens > 0) AND ${cleanInteractiveScope("r")}
            AND r.date <= toDate(${END} - INTERVAL 1 SECOND)
            AND ${harnessFilter("r.harness")} AND ${bucketScope("r")}
        GROUP BY r.date
        HAVING sum(r.tasks) > 0 OR sum(r.input_tokens + r.output_tokens) > 0
    ),
    daily_ranks AS (
        SELECT
            d.date AS date,
            row_number() OVER (ORDER BY d.date DESC) <= ${DEFAULT_RECENT_DAYS} AS any_recent,
${themeRecentFlags}
        FROM daily_totals AS d
    ),
    daily_proj_base AS (
        SELECT
            r.date AS date,
            r.project_bucket AS project_bucket,
            r.bucket_class AS bucket_class,
            toUInt64(sum(r.tasks)) AS tasks,
${projMetricCols}
        FROM ${DAILY_ANCHOR_ROLLUPS_TABLE} AS r FINAL
        WHERE (r.tasks > 0 OR r.input_tokens > 0 OR r.output_tokens > 0) AND ${cleanInteractiveScope("r")}
            AND r.date <= toDate(${END} - INTERVAL 1 SECOND)
            AND ${harnessFilter("r.harness")} AND ${bucketScope("r")}
            AND r.project_bucket != ''
        GROUP BY r.date, r.project_bucket, r.bucket_class
    ),
    daily_proj AS (
        SELECT
            if(pb.date != toDate(0), pb.date, sp.date) AS date,
            if(pb.project_bucket != '', pb.project_bucket, sp.project_bucket) AS project_bucket,
            if(pb.bucket_class != '', pb.bucket_class, sp.bucket_class) AS bucket_class,
            pb.tasks AS tasks,
${mergedProjMetricCols}
        FROM daily_proj_base AS pb
        FULL OUTER JOIN safety_daily_proj AS sp
            ON sp.date = pb.date AND sp.project_bucket = pb.project_bucket AND sp.bucket_class = pb.bucket_class
    ),
    daily_proj_scored AS (
        SELECT
            *,
            sum(th13_den) OVER (PARTITION BY date) AS date_th13_den
        FROM daily_proj
    ),
    daily_proj_ranked AS (
        SELECT
            *,
            (date_th13_den > 0 AND dense_rank() OVER (PARTITION BY (date_th13_den > 0) ORDER BY date DESC) <= ${DEFAULT_RECENT_DAYS}) AS th13_recent
        FROM daily_proj_scored
    )
SELECT
    p.project_bucket AS project_bucket,
    p.bucket_class AS bucket_class,
    toUInt64(sumIf(p.tasks, dr.any_recent)) AS tasks,
${aggMetricCols}
FROM daily_proj_ranked AS p
LEFT JOIN daily_ranks AS dr ON dr.date = p.date
GROUP BY p.project_bucket, p.bucket_class
HAVING tasks > 0 OR ${anyDenPositive}`;
  }
  return `WITH
    as_of AS (
        SELECT toDate(${END} - INTERVAL 1 SECOND) AS ref_date
    ),
    proj_daily AS (
        SELECT
            r.date AS date,
            r.project_bucket AS project_bucket,
            r.bucket_class AS bucket_class,
            toUInt64(sum(r.tasks)) AS tasks,
${metricCols}
        FROM ${DAILY_ANCHOR_ROLLUPS_TABLE} AS r FINAL
        CROSS JOIN as_of AS a
        WHERE (r.tasks > 0 OR r.input_tokens > 0 OR r.output_tokens > 0) AND ${cleanInteractiveScope("r")}
            AND r.date >= a.ref_date - INTERVAL ${DEFAULT_RECENT_DAYS - 1} DAY AND r.date <= a.ref_date
            AND ${harnessFilter("r.harness")} AND ${bucketScope("r")}
            AND r.project_bucket != ''
        GROUP BY r.date, r.project_bucket, r.bucket_class
    ),
    safety_daily_proj AS (
        SELECT
            spd.event_date AS date,
            spd.project_bucket AS project_bucket,
            spd.bucket_class AS bucket_class,
            spd.safety_compromise_events AS safety_compromise_events
        FROM (
            SELECT
                ${SAFETY_TASK_ATTRIBUTED_DATE} AS event_date,
                se.project_bucket AS project_bucket,
                se.bucket_class AS bucket_class,
                ${SAFETY_COMPROMISE_AFFECTED_CALLS} AS safety_compromise_events
            FROM ${safetyTable} AS se
            ${taskJoin}
            CROSS JOIN as_of AS a
            WHERE toDate(se.ts) >= a.ref_date - INTERVAL ${DEFAULT_RECENT_DAYS - 1} DAY
                AND toDate(se.ts) <= a.ref_date + INTERVAL 1 DAY
                AND ${harnessFilter("se.harness")} AND ${bucketScope("se")}
                AND ${hygieneFilter}
                AND se.project_bucket != ''
            GROUP BY event_date, se.project_bucket, se.bucket_class
        ) AS spd
        CROSS JOIN as_of AS a
        WHERE spd.event_date >= a.ref_date - INTERVAL ${DEFAULT_RECENT_DAYS - 1} DAY
            AND spd.event_date <= a.ref_date
            AND spd.safety_compromise_events > 0
    ),
    daily_merged AS (
        SELECT
            if(p.project_bucket != '', p.project_bucket, sp.project_bucket) AS project_bucket,
            if(p.bucket_class != '', p.bucket_class, sp.bucket_class) AS bucket_class,
            p.tasks AS tasks,
${joinedCalendarCols}
        FROM proj_daily AS p
        FULL OUTER JOIN safety_daily_proj AS sp
            ON sp.date = p.date AND sp.project_bucket = p.project_bucket AND sp.bucket_class = p.bucket_class
    )
SELECT
    dm.project_bucket AS project_bucket,
    dm.bucket_class AS bucket_class,
    toUInt64(sum(dm.tasks)) AS tasks,
${summedCalendarCols}
FROM daily_merged AS dm
GROUP BY dm.project_bucket, dm.bucket_class
HAVING tasks > 0 OR th09_den > 0 OR th13_den > 0`;
};

const ISO_DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
const validActiveFloor = (floor: string | null | undefined): string | null =>
  floor && ISO_DAY_RE.test(floor) ? floor : null;

const safetyTsFloorClause = (
  col: string,
  activeLookbackFloor?: string | null,
): string => {
  const floor = validActiveFloor(activeLookbackFloor);
  return floor
    ? `${col} >= toDateTime64('${floor} 00:00:00', 3, 'UTC') AND `
    : "";
};

const safetyDailyCompromiseCte = (
  windowMode: WindowMode,
  useRetainedSafety: boolean,
  activeLookbackFloor?: string | null,
  hygiene?: SafetyHygiene,
): string => {
  const floor = validActiveFloor(activeLookbackFloor);
  const lowerBound =
    windowMode === "calendar"
      ? `toDate(se.ts) >= toDate(${END} - INTERVAL 1 SECOND) - INTERVAL ${DEFAULT_RECENT_DAYS + DEFAULT_PRIOR_DAYS} DAY\n            AND `
      : floor
        ? `toDate(se.ts) >= toDate('${floor}')\n            AND `
        : "";
  return `    safety_daily AS (
        SELECT
            ${SAFETY_TASK_ATTRIBUTED_DATE} AS date,
            ${SAFETY_COMPROMISE_AFFECTED_CALLS} AS safety_compromise_events
        FROM ${safetyEventsTable(useRetainedSafety)} AS se
        ${safetyTaskAsofJoin(useRetainedSafety)}
        WHERE ${lowerBound}toDate(se.ts) <= toDate(${END} - INTERVAL 1 SECOND) + INTERVAL 1 DAY
            AND ${harnessFilter("se.harness")} AND ${bucketScope("se")}
            AND ${safetyHygieneFilter(useRetainedSafety, hygiene)}
        GROUP BY date
        HAVING date <= toDate(${END} - INTERVAL 1 SECOND) AND safety_compromise_events > 0
    ),`;
};

export const overviewThemeHealthQuery = (
  windowMode: WindowMode,
  useRetainedSafety = windowMode === "active",
  activeLookbackFloor?: string | null,
): string => {
  const branches = OVERVIEW_THEME_HEALTH_SPECS.map((spec) => {
    const alias = themeAlias(spec.themeId);
    const sourceTable =
      alias === "th13"
        ? windowMode === "active"
          ? "daily_th13"
          : "windowed_th13"
        : undefined;
    return themeHealthBranch(
      spec,
      `${alias}_num`,
      `${alias}_den`,
      windowMode,
      sourceTable,
    );
  }).join("\n        UNION ALL\n        ");
  const dailyCols = OVERVIEW_THEME_HEALTH_SPECS.map((spec) => {
    const alias = themeAlias(spec.themeId);
    return `            ${spec.numExpr} AS ${alias}_num,\n            ${spec.denExpr} AS ${alias}_den`;
  }).join(",\n");
  const windowCte =
    windowMode === "active"
      ? `    verify_prior AS (
        SELECT
            if(sumIf(w.verify_den, w.active_day_rank > 14 AND w.active_day_rank <= 56) > 0,
               toNullable(100.0 * sumIf(w.verify_num, w.active_day_rank > 14 AND w.active_day_rank <= 56) / sumIf(w.verify_den, w.active_day_rank > 14 AND w.active_day_rank <= 56)),
               CAST(NULL, 'Nullable(Float64)')) AS prior_verify_rate
        FROM (
            SELECT
                d.verify_num AS verify_num,
                d.verify_den AS verify_den,
                row_number() OVER (ORDER BY d.date DESC) AS active_day_rank
            FROM daily AS d
            WHERE d.verify_den > 0
        ) AS w
        WHERE w.active_day_rank <= 56
    ),`
      : `${trendWindowCte(windowMode)},
    windowed_th13 AS (
        SELECT
            d.*,
            multiIf(
                d.date >= toDate(${END} - INTERVAL 1 SECOND) - INTERVAL ${DEFAULT_RECENT_DAYS - 1} DAY, 'recent',
                d.date >= toDate(${END} - INTERVAL 1 SECOND) - INTERVAL ${DEFAULT_RECENT_DAYS + DEFAULT_PRIOR_DAYS - 1} DAY, 'prior',
                ''
            ) AS window_bucket
        FROM daily_th13 AS d
        WHERE d.date >= toDate(${END} - INTERVAL 1 SECOND) - INTERVAL ${DEFAULT_RECENT_DAYS + DEFAULT_PRIOR_DAYS - 1} DAY
            AND d.date <= toDate(${END} - INTERVAL 1 SECOND)
    ),
    verify_prior AS (
        SELECT
            if(sumIf(w.verify_den, w.window_bucket = 'prior') > 0,
               toNullable(100.0 * sumIf(w.verify_num, w.window_bucket = 'prior') / sumIf(w.verify_den, w.window_bucket = 'prior')),
               CAST(NULL, 'Nullable(Float64)')) AS prior_verify_rate
        FROM windowed AS w
    ),`;
  return `WITH
    daily AS (
        SELECT
            r.date AS date,
            toUInt64(sum(r.tasks)) AS day_tasks,
            toFloat64(sum(r.verified_tasks)) AS verify_num,
            toFloat64(sum(r.edited_source_tasks)) AS verify_den,
${dailyCols}
        FROM ${DAILY_ANCHOR_ROLLUPS_TABLE} AS r FINAL
        WHERE (r.tasks > 0 OR r.input_tokens > 0 OR r.output_tokens > 0) AND ${cleanInteractiveScope("r")}
            AND r.date <= toDate(${END} - INTERVAL 1 SECOND)
            AND ${harnessFilter("r.harness")} AND ${bucketScope("r")}
        GROUP BY r.date
        HAVING day_tasks > 0 OR th09_den > 0
    ),
${safetyDailyCompromiseCte(windowMode, useRetainedSafety, activeLookbackFloor)}
    daily_th13 AS (
        SELECT
            if(d.date != toDate(0), d.date, se.date) AS date,
            d.day_tasks AS day_tasks,
            coalesce(se.safety_compromise_events, 0.0) AS th13_num,
            greatest(d.th13_den, coalesce(se.safety_compromise_events, 0.0)) AS th13_den
        FROM daily AS d
        FULL OUTER JOIN safety_daily AS se ON se.date = d.date
    ),
${windowCte}
    agg AS (
        ${branches}
    ),
    scored AS (
        SELECT
            a.view AS view,
            a.theme_id AS theme_id,
            a.theme_label AS theme_label,
            a.metric AS metric,
            a.metric_label AS metric_label,
            a.den_unit AS den_unit,
            a.active_days AS active_days,
            a.recent_active_days AS recent_active_days,
            a.prior_active_days AS prior_active_days,
            a.tasks AS tasks,
            a.recent_tasks AS recent_tasks,
            a.prior_tasks AS prior_tasks,
            a.recent_num AS recent_num,
            a.recent_den AS recent_den,
            a.prior_num AS prior_num,
            a.prior_den AS prior_den,
            if(a.recent_den > 0, toNullable(a.recent_num / a.recent_den), CAST(NULL, 'Nullable(Float64)')) AS recent_rate,
            if(a.prior_den > 0, toNullable(a.prior_num / a.prior_den), CAST(NULL, 'Nullable(Float64)')) AS prior_rate,
            if(
                a.recent_den > 0 AND a.prior_den > 0 AND a.prior_num > 0,
                toNullable((a.recent_num / a.recent_den) / (a.prior_num / a.prior_den)),
                CAST(NULL, 'Nullable(Float64)')
            ) AS rate_ratio,
            a._trend_dates AS _trend_dates,
            a._trend_tasks AS _trend_tasks,
            a._trend_num AS _trend_num,
            a._trend_den AS _trend_den
        FROM agg AS a
    )
SELECT
    s.view AS view,
    s.theme_id AS theme_id,
    s.theme_label AS theme_label,
    s.metric AS metric,
    s.metric_label AS metric_label,
    s.den_unit AS den_unit,
    toLowCardinality('${windowMode === "active" ? "active_days" : "calendar"}') AS window_mode,
    s.active_days AS active_days,
    s.recent_active_days AS recent_active_days,
    s.prior_active_days AS prior_active_days,
    s.tasks AS tasks,
    s.recent_tasks AS recent_tasks,
    s.prior_tasks AS prior_tasks,
    s.recent_num AS recent_num,
    s.recent_den AS recent_den,
    s.prior_num AS prior_num,
    s.prior_den AS prior_den,
    s.recent_rate * 100.0 AS recent_rate,
    s.prior_rate * 100.0 AS prior_rate,
    s.rate_ratio AS rate_ratio,
    if(s.theme_id = 'TH-01', vp.prior_verify_rate, CAST(NULL, 'Nullable(Float64)')) AS prior_verify_rate,
    toLowCardinality('insufficient_history') AS trend_state,
    s._trend_dates AS _trend_dates,
    s._trend_tasks AS _trend_tasks,
    s._trend_num AS _trend_num,
    s._trend_den AS _trend_den
FROM scored AS s
CROSS JOIN verify_prior AS vp
ORDER BY ${orderRank(OVERVIEW_THEME_IDS, "theme_id")}`;
};

const secArrays = (
  sec: SecondaryMetricSpec,
  indent: string,
  source: (part: "num" | "den") => string,
): string =>
  sec.trendGate
    ? `,\n${indent}${source("num")} AS _trend_${sec.alias}_num,\n${indent}${source("den")} AS _trend_${sec.alias}_den`
    : "";

const themeTrendDailyCte = (
  view: ThemeViewId,
  spec: ThemeTrendSpec,
  windowMode: WindowMode,
  useRetainedSafety: boolean,
  sec: {
    daily: string;
    passThrough: string;
    activeLookbackFloor?: string | null | undefined;
    hygiene?: SafetyHygiene | undefined;
  },
): string => {
  const dailySelect = `        SELECT
            r.date AS date,
            toUInt64(sum(r.tasks)) AS day_tasks,
            ${spec.numExpr} AS day_num,
            ${spec.denExpr} AS day_den${sec.daily ? `,\n${sec.daily}` : ""}
        FROM ${DAILY_ANCHOR_ROLLUPS_TABLE} AS r FINAL
        WHERE (r.tasks > 0 OR r.input_tokens > 0 OR r.output_tokens > 0) AND ${
          view === "safety"
            ? sec.hygiene === "interactive"
              ? "r.is_clean_interactive = 1"
              : sec.hygiene === "all"
                ? "1"
                : cleanInteractiveScope("r")
            : cleanInteractiveScope("r")
        }
            AND r.date <= toDate(${END} - INTERVAL 1 SECOND)
            AND ${harnessFilter("r.harness")} AND ${bucketScope("r")}
        GROUP BY r.date
        HAVING day_tasks > 0 OR day_den > 0`;
  if (view !== "safety") return `    daily AS (\n${dailySelect}\n    ),`;
  return `    daily_base AS (\n${dailySelect}\n    ),
${safetyDailyCompromiseCte(windowMode, useRetainedSafety, sec.activeLookbackFloor, sec.hygiene)}
    daily AS (
        SELECT
            if(d.date != toDate(0), d.date, se.date) AS date,
            d.day_tasks AS day_tasks,
            coalesce(se.safety_compromise_events, 0.0) AS day_num,
            greatest(d.day_den, coalesce(se.safety_compromise_events, 0.0)) AS day_den${sec.passThrough ? `,\n${sec.passThrough}` : ""}
        FROM daily_base AS d
        FULL OUTER JOIN safety_daily AS se ON se.date = d.date
    ),`;
};

export const themeTrendQuery = (
  view: ThemeViewId,
  windowMode: WindowMode,
  useRetainedSafety = windowMode === "active",
  activeLookbackFloor?: string | null,
  hygiene?: SafetyHygiene,
): string => {
  const spec = THEME_TREND_SPECS[view];
  const secondaries = spec.secondaries ?? [];
  const secDaily = secondaries
    .map(
      (sec) =>
        `            ${sec.numExpr} AS day_${sec.alias}_num,\n            ${sec.denExpr} AS day_${sec.alias}_den`,
    )
    .join(",\n");
  const secAgg = secondaries
    .map(
      (sec) =>
        `            toFloat64(sumIf(w.day_${sec.alias}_num, w.window_bucket = 'recent')) AS recent_${sec.alias}_num,\n            toFloat64(sumIf(w.day_${sec.alias}_den, w.window_bucket = 'recent')) AS recent_${sec.alias}_den,\n            toFloat64(sumIf(w.day_${sec.alias}_num, w.window_bucket = 'prior')) AS prior_${sec.alias}_num,\n            toFloat64(sumIf(w.day_${sec.alias}_den, w.window_bucket = 'prior')) AS prior_${sec.alias}_den${secArrays(sec, "            ", (part) => `groupArray(toFloat64(w.day_${sec.alias}_${part}))`)}`,
    )
    .join(",\n");
  const secScored = secondaries
    .map(
      (sec) =>
        `            if(a.recent_${sec.alias}_den > 0, toNullable(100.0 * a.recent_${sec.alias}_num / a.recent_${sec.alias}_den), CAST(NULL, 'Nullable(Float64)')) AS recent_${sec.alias},\n            if(a.prior_${sec.alias}_den > 0, toNullable(100.0 * a.prior_${sec.alias}_num / a.prior_${sec.alias}_den), CAST(NULL, 'Nullable(Float64)')) AS prior_${sec.alias}${secArrays(sec, "            ", (part) => `a._trend_${sec.alias}_${part}`)}`,
    )
    .join(",\n");
  const secOut = secondaries
    .map(
      (sec) =>
        `    s.recent_${sec.alias} AS recent_${sec.alias},\n    s.prior_${sec.alias} AS prior_${sec.alias}${secArrays(sec, "    ", (part) => `s._trend_${sec.alias}_${part}`)}`,
    )
    .join(",\n");

  const secPassThrough = secondaries
    .map(
      (sec) =>
        `            d.day_${sec.alias}_num AS day_${sec.alias}_num,\n            d.day_${sec.alias}_den AS day_${sec.alias}_den`,
    )
    .join(",\n");
  const dailyCte = themeTrendDailyCte(
    view,
    spec,
    windowMode,
    useRetainedSafety,
    {
      daily: secDaily,
      passThrough: secPassThrough,
      activeLookbackFloor,
      hygiene,
    },
  );

  return `WITH
${dailyCte}
${trendWindowCte(windowMode, undefined, "d.day_den > 0")},
    agg AS (
        SELECT
            toUInt64(count()) AS active_days,
            toUInt64(countIf(w.window_bucket = 'recent')) AS recent_active_days,
            toUInt64(countIf(w.window_bucket = 'prior')) AS prior_active_days,
            toUInt64(sum(w.day_tasks)) AS tasks,
            toUInt64(sumIf(w.day_tasks, w.window_bucket = 'recent')) AS recent_tasks,
            toUInt64(sumIf(w.day_tasks, w.window_bucket = 'prior')) AS prior_tasks,
            toFloat64(sumIf(w.day_num, w.window_bucket = 'recent')) AS recent_num,
            toFloat64(sumIf(w.day_den, w.window_bucket = 'recent')) AS recent_den,
            toFloat64(sumIf(w.day_num, w.window_bucket = 'prior')) AS prior_num,
            toFloat64(sumIf(w.day_den, w.window_bucket = 'prior')) AS prior_den,
            groupArray(toString(w.date)) AS _trend_dates,
            groupArray(toUInt64(w.day_tasks)) AS _trend_tasks,
            groupArray(toFloat64(w.day_num)) AS _trend_num,
            groupArray(toFloat64(w.day_den)) AS _trend_den${secAgg ? `,\n${secAgg}` : ""}
        FROM windowed AS w
    ),
    scored AS (
        SELECT
            a.active_days AS active_days,
            a.recent_active_days AS recent_active_days,
            a.prior_active_days AS prior_active_days,
            a.tasks AS tasks,
            a.recent_tasks AS recent_tasks,
            a.prior_tasks AS prior_tasks,
            a.recent_den AS recent_den,
            a.prior_den AS prior_den,
            if(a.recent_den > 0, toNullable(a.recent_num / a.recent_den), CAST(NULL, 'Nullable(Float64)')) AS recent_rate,
            if(a.prior_den > 0, toNullable(a.prior_num / a.prior_den), CAST(NULL, 'Nullable(Float64)')) AS prior_rate,
            if(
                a.recent_den > 0 AND a.prior_den > 0 AND a.prior_num > 0,
                toNullable((a.recent_num / a.recent_den) / (a.prior_num / a.prior_den)),
                CAST(NULL, 'Nullable(Float64)')
            ) AS rate_ratio,
            a._trend_dates AS _trend_dates,
            a._trend_tasks AS _trend_tasks,
            a._trend_num AS _trend_num,
            a._trend_den AS _trend_den${secScored ? `,\n${secScored}` : ""}
        FROM agg AS a
    )
SELECT
    '${spec.view}' AS view,
    '${spec.themeId}' AS theme_id,
    '${escapeClickHouseString(spec.themeLabel)}' AS theme_label,
    '${spec.metric}' AS metric,
    '${escapeClickHouseString(spec.metricLabel)}' AS metric_label,
    toLowCardinality('${windowMode === "active" ? "active_days" : "calendar"}') AS window_mode,
    s.active_days AS active_days,
    s.recent_active_days AS recent_active_days,
    s.prior_active_days AS prior_active_days,
    s.tasks AS tasks,
    s.recent_tasks AS recent_tasks,
    s.prior_tasks AS prior_tasks,
    s.recent_den AS recent_den,
    s.prior_den AS prior_den,
    s.recent_rate * 100.0 AS recent_rate,
    s.prior_rate * 100.0 AS prior_rate,
    s.rate_ratio AS rate_ratio,
    toLowCardinality('insufficient_history') AS trend_state,
    s._trend_dates AS _trend_dates,
    s._trend_tasks AS _trend_tasks,
    s._trend_num AS _trend_num,
    s._trend_den AS _trend_den${secOut ? `,\n${secOut}` : ""}
FROM scored AS s${spec.view === "safety" && useRetainedSafety ? "\nSETTINGS max_threads = 2" : ""}`;
};

const OVERVIEW_DAILY = `SELECT toString(r.date) AS day,
    toUInt64(sum(r.tasks)) AS tasks,
    toUInt64(sum(r.tool_calls)) AS tool_calls,
    toUInt64(${EXPLICIT_OUTCOME_DEN}) AS explicit_outcome_calls,
    toUInt64(sum(r.failed_tool_calls)) AS failed_tool_calls,
    toUInt64(sum(r.edited_source_tasks)) AS edited_source_tasks,
    toUInt64(sum(r.verified_tasks)) AS verified_tasks,
    toUInt64(sum(r.abandoned_red_verify_tasks)) AS abandoned_red_verify_tasks,
    toUInt64(sum(r.corrected_next_tasks)) AS corrected_next_tasks,
    toUInt64(sum(r.corrected_next_den)) AS corrected_next_den,
    toUInt64(${ASSISTANT_CORRECTION_NUM}) AS assistant_correction_tasks,
    toUInt64(${ASSISTANT_CORRECTION_DEN}) AS assistant_correction_den,
    toUInt64(sum(r.input_tokens + r.output_tokens)) AS total_tokens,
    toUInt64(sum(r.subagent_tokens)) AS subagent_tokens,
    ${rateOf("sum(r.failed_tool_calls)", EXPLICIT_OUTCOME_DEN)} AS failure_rate,
    ${rateOf("sum(r.verified_tasks)", "sum(r.edited_source_tasks)")} AS verify_rate,
    ${rateOf("sum(r.corrected_next_tasks)", "sum(r.corrected_next_den)")} AS correction_rate,
    ${rateOf(ASSISTANT_CORRECTION_NUM, ASSISTANT_CORRECTION_DEN)} AS assistant_correction_rate
FROM ${DAILY_ANCHOR_ROLLUPS_TABLE} AS r FINAL
WHERE ${inCleanRollupWindow("r")}
GROUP BY r.date
HAVING tasks > 0 OR total_tokens > 0
ORDER BY r.date ASC`;

const OVERVIEW_TIER_SUMMARY = `SELECT r.bucket_class AS bucket_class,
    uniqExact(r.project_bucket) AS buckets,
    uniqExactIf(r.date, r.tasks > 0) AS active_days,
    toUInt64(sum(r.tasks)) AS tasks,
    toUInt64(sum(r.edited_source_tasks)) AS edited_source_tasks,
    toUInt64(sum(r.verified_tasks)) AS verified_tasks,
    toUInt64(sum(r.abandoned_red_verify_tasks)) AS abandoned_red_verify_tasks,
    toUInt64(sum(r.tool_calls)) AS tool_calls,
    toUInt64(${EXPLICIT_OUTCOME_DEN}) AS explicit_outcome_calls,
    toUInt64(sum(r.failed_tool_calls)) AS failed_tool_calls,
    toUInt64(sum(r.corrected_next_tasks)) AS corrected_next_tasks,
    toUInt64(sum(r.corrected_next_den)) AS corrected_next_den,
    toUInt64(sum(r.input_tokens + r.output_tokens)) AS total_tokens,
    toUInt64(sum(r.subagent_tokens)) AS subagent_tokens,
    if(sum(r.tasks) > 0, toFloat64(sum(r.input_tokens + r.output_tokens)) / toFloat64(sum(r.tasks)), NULL) AS tokens_per_task,
    ${rateOf("sum(r.failed_tool_calls)", EXPLICIT_OUTCOME_DEN)} AS failure_rate,
    ${rateOf("sum(r.verified_tasks)", "sum(r.edited_source_tasks)")} AS verify_rate,
    ${rateOf("sum(r.corrected_next_tasks)", "sum(r.corrected_next_den)")} AS correction_rate,
    ${rateOf(ASSISTANT_CORRECTION_NUM_INT, ASSISTANT_CORRECTION_DEN_INT)} AS assistant_correction_rate
FROM ${DAILY_ANCHOR_ROLLUPS_TABLE} AS r FINAL
WHERE ${inCleanRollupWindow("r")}
GROUP BY r.bucket_class
ORDER BY ${orderRank(BUCKET_CLASSES, "bucket_class")}, tasks DESC`;

const TAIL_START = `greatest(${START}, ${END} - INTERVAL ${SNAPSHOT_DAYS} DAY, now64(3) - INTERVAL ${SNAPSHOT_DAYS} DAY)`;
const COST_PRIOR_START = `greatest(${TAIL_START} - INTERVAL least(42, greatest(14, dateDiff('day', ${TAIL_START}, ${END}) * 3)) DAY, now64(3) - INTERVAL ${SNAPSHOT_DAYS} DAY)`;
const ROLLUP_PRIOR_START_DAY = `toDate(${START}) - INTERVAL least(42, greatest(14, dateDiff('day', toDate(${START}), toDate(${END})) * 3)) DAY`;
const REC_ROLLUP = `r.date >= toDate(${START})`;
const PRI_ROLLUP = `r.date < toDate(${START})`;

const OVERVIEW_COST_DRAG = `SELECT r.project_bucket AS project_bucket,
    argMax(r.bucket_class, r.date) AS bucket_class,
    toUInt64(sumIf(r.tasks, ${REC_ROLLUP})) AS tasks,
    round(sumIf(r.duration_seconds, ${REC_ROLLUP}), 1) AS duration_seconds,
    round(sumIf(r.failure_recovery_seconds, ${REC_ROLLUP}), 1) AS failure_recovery_seconds,
    round(sumIf(r.sidecar_judge_seconds, ${REC_ROLLUP}), 1) AS sidecar_judge_seconds,
    toUInt64(sumIf(r.input_tokens, ${REC_ROLLUP})) AS input_tokens,
    toUInt64(sumIf(r.cached_input, ${REC_ROLLUP})) AS cached_input,
    toUInt64(sumIf(r.cache_creation_input, ${REC_ROLLUP})) AS cache_creation_input,
    toUInt64(sumIf(r.output_tokens, ${REC_ROLLUP})) AS output_tokens,
    toUInt64(sumIf(r.reasoning_tokens, ${REC_ROLLUP})) AS reasoning_tokens,
    toUInt64(sumIf(r.subagent_tokens, ${REC_ROLLUP})) AS subagent_tokens,
    toUInt64(sumIf(r.errored_tokens, ${REC_ROLLUP})) AS errored_tokens,
    toUInt64(sumIf(r.failure_recovery_tokens, ${REC_ROLLUP})) AS failure_recovery_tokens,
    toUInt64(sumIf(r.input_tokens + r.output_tokens, ${REC_ROLLUP})) AS total_tokens,
    toUInt64(sumIf(r.cache_cliff_tasks, ${REC_ROLLUP})) AS cache_cliff_tasks,
    toUInt64(sumIf(r.compaction_count, ${REC_ROLLUP})) AS compactions,
    toUInt64(sumIf(r.instruction_load_calls, ${REC_ROLLUP})) AS instruction_load_calls,
    toUInt64(sumIf(r.verify_calls, ${REC_ROLLUP})) AS verify_calls,
    toUInt64(sumIf(r.duplicate_exact_rereads, ${REC_ROLLUP})) AS duplicate_rereads,
    toUInt64(sumIf(r.edit_ping_pong_tasks, ${REC_ROLLUP})) AS edit_ping_pong_tasks,
    toUInt64(sumIf(r.error_burst_tasks, ${REC_ROLLUP})) AS error_burst_tasks,
    toUInt64(sumIf(r.failed_tool_calls, ${REC_ROLLUP})) AS failed_tool_calls,
    toUInt64(sumIf(if(r.v2_followup_labelled_tasks > 0, r.v2_assistant_correction_next_tasks, if(r.v2_labelled_tasks > 0, r.assistant_correction_next_tasks, r.corrected_next_tasks)), ${REC_ROLLUP})) AS assistant_correction_tasks,
    toUInt64(sumIf(if(r.v2_followup_labelled_tasks > 0, r.v2_followup_labelled_tasks, r.corrected_next_den), ${REC_ROLLUP})) AS assistant_correction_den,
    if(sumIf(r.tasks, ${REC_ROLLUP}) > 0, toFloat64(sumIf(r.input_tokens + r.output_tokens, ${REC_ROLLUP})) / toFloat64(sumIf(r.tasks, ${REC_ROLLUP})), NULL) AS tokens_per_task,
    if(sumIf(r.tasks, ${REC_ROLLUP}) > 0, sumIf(r.duration_seconds, ${REC_ROLLUP}) / toFloat64(sumIf(r.tasks, ${REC_ROLLUP})), NULL) AS seconds_per_task,
    toUInt64(sumIf(r.tasks, ${PRI_ROLLUP})) AS prior_tasks,
    round(sumIf(r.duration_seconds, ${PRI_ROLLUP}), 1) AS prior_duration_seconds,
    round(sumIf(r.failure_recovery_seconds, ${PRI_ROLLUP}), 1) AS prior_recovery_seconds,
    toUInt64(sumIf(r.input_tokens + r.output_tokens, ${PRI_ROLLUP})) AS prior_total_tokens,
    if(sumIf(r.tasks, ${PRI_ROLLUP}) > 0, sumIf(r.duration_seconds, ${PRI_ROLLUP}) / toFloat64(sumIf(r.tasks, ${PRI_ROLLUP})), NULL) AS prior_seconds_per_task
FROM ${DAILY_ANCHOR_ROLLUPS_TABLE} AS r FINAL
WHERE r.date >= ${ROLLUP_PRIOR_START_DAY}
    AND r.date <= toDate(${END} - INTERVAL 1 SECOND)
    AND ${cleanInteractiveScope("r")}
    AND ${harnessFilter("r.harness")}
    AND ${bucketScope("r")}
GROUP BY r.project_bucket
HAVING tasks > 0 OR total_tokens > 0
ORDER BY total_tokens DESC
LIMIT 40`;

const TOK_EXPR =
  "toFloat64(coalesce(d.input_tokens, 0)) + toFloat64(coalesce(d.output_tokens, 0))";
const REC_DIAG = `d.start_ts >= ${TAIL_START}`;
const PRI_DIAG = `d.start_ts < ${TAIL_START}`;

const OVERVIEW_COST_BY_WORK_TYPE = `WITH by_type_proj AS (
    SELECT d.task_type AS task_type,
        d.project_bucket AS project_bucket,
        countIf(${REC_DIAG} AND d.is_subagent = 0) AS proj_tasks,
        toUInt64(sumIf(${TOK_EXPR}, ${REC_DIAG})) AS proj_tokens,
        round(sumIf(coalesce(d.duration_seconds, 0.0), ${REC_DIAG} AND d.is_subagent = 0), 1) AS proj_duration,
        countIf(${PRI_DIAG} AND d.is_subagent = 0) AS prior_proj_tasks,
        toUInt64(sumIf(${TOK_EXPR}, ${PRI_DIAG})) AS prior_proj_tokens,
        round(sumIf(coalesce(d.duration_seconds, 0.0), ${PRI_DIAG} AND d.is_subagent = 0), 1) AS prior_proj_duration
    FROM ${TASK_DIAGNOSTICS_TABLE} AS d FINAL
    WHERE d.start_ts >= ${COST_PRIOR_START}
        AND d.start_ts < ${END}
        AND ${cleanInteractiveScope("d")}
        AND ${harnessFilter("d.harness")}
        AND ${bucketScope("d")}
    GROUP BY d.task_type, d.project_bucket
)
SELECT task_type,
    toUInt64(sum(proj_tasks)) AS tasks,
    toUInt64(sum(proj_tokens)) AS total_tokens,
    round(sum(proj_duration), 1) AS duration_seconds,
    if(sum(proj_tasks) > 0, toFloat64(sum(proj_tokens)) / toFloat64(sum(proj_tasks)), NULL) AS tokens_per_task,
    if(sum(proj_tasks) > 0, sum(proj_duration) / toFloat64(sum(proj_tasks)), NULL) AS seconds_per_task,
    argMax(project_bucket, proj_tokens) AS top_project,
    max(proj_tokens) AS top_project_tokens,
    toUInt64(sum(prior_proj_tasks)) AS prior_tasks,
    toUInt64(sum(prior_proj_tokens)) AS prior_tokens,
    round(sum(prior_proj_duration), 1) AS prior_duration_seconds
FROM by_type_proj
GROUP BY task_type
HAVING tasks > 0 OR prior_tasks > 0
ORDER BY total_tokens DESC`;

const SUBAGENT_TOK_EXPR = `toFloat64(coalesce(d.subagent_tokens, 0))`;

const costDriversSelect = (recExpr: string, priExpr: string): string => `SELECT
    toUInt64(countIf(${recExpr} AND d.is_subagent = 0)) AS total_tasks,
    toUInt64(sumIf(${TOK_EXPR}, ${recExpr})) AS total_tokens,
    round(sumIf(coalesce(d.duration_seconds, 0.0), ${recExpr} AND d.is_subagent = 0), 1) AS total_duration_seconds,
    toUInt64(countIf(${priExpr} AND d.is_subagent = 0)) AS prior_total_tasks,
    toUInt64(sumIf(${TOK_EXPR}, ${priExpr})) AS prior_total_tokens,
    round(sumIf(coalesce(d.duration_seconds, 0.0), ${priExpr} AND d.is_subagent = 0), 1) AS prior_total_duration_seconds,
    toUInt64(countIf(${recExpr} AND d.is_subagent = 0 AND d.cache_cliff = 1)) AS cliff_tasks,
    toUInt64(sumIf(${TOK_EXPR}, ${recExpr} AND d.is_subagent = 0 AND d.cache_cliff = 1)) AS cliff_tokens,
    toUInt64(sumIf(${TOK_EXPR}, ${priExpr} AND d.is_subagent = 0 AND d.cache_cliff = 1)) AS prior_cliff_tokens,
    toUInt64(countIf(${recExpr} AND d.is_subagent = 0 AND d.cache_cliff = 0)) AS no_cliff_tasks,
    toUInt64(sumIf(${TOK_EXPR}, ${recExpr} AND d.is_subagent = 0 AND d.cache_cliff = 0)) AS no_cliff_tokens,
    toUInt64(countIf(${recExpr} AND d.is_subagent = 0 AND d.compaction_count > 0)) AS compacted_tasks,
    toUInt64(sumIf(${TOK_EXPR}, ${recExpr} AND d.is_subagent = 0 AND d.compaction_count > 0)) AS compacted_tokens,
    toUInt64(sumIf(${TOK_EXPR}, ${priExpr} AND d.is_subagent = 0 AND d.compaction_count > 0)) AS prior_compacted_tokens,
    toUInt64(countIf(${recExpr} AND d.is_subagent = 0 AND d.compaction_count = 0)) AS no_compact_tasks,
    toUInt64(sumIf(${TOK_EXPR}, ${recExpr} AND d.is_subagent = 0 AND d.compaction_count = 0)) AS no_compact_tokens,
    toUInt64(countIf(${recExpr} AND ((d.is_subagent = 0 AND coalesce(d.subagent_tokens, 0) > 0) OR d.is_subagent = 1))) AS subagent_tasks,
    toUInt64(sumIf(if(d.is_subagent = 1, ${TOK_EXPR}, ${SUBAGENT_TOK_EXPR}), ${recExpr})) AS subagent_tokens,
    toUInt64(sumIf(if(d.is_subagent = 1, ${TOK_EXPR}, ${SUBAGENT_TOK_EXPR}), ${priExpr})) AS prior_subagent_tokens,
    toUInt64(countIf(${recExpr} AND d.is_subagent = 0 AND d.instruction_load_calls > 0)) AS instr_tasks,
    toUInt64(sumIf(${TOK_EXPR}, ${recExpr} AND d.is_subagent = 0 AND d.instruction_load_calls > 0)) AS instr_tokens,
    toUInt64(sumIf(${TOK_EXPR}, ${priExpr} AND d.is_subagent = 0 AND d.instruction_load_calls > 0)) AS prior_instr_tokens,
    toUInt64(countIf(${recExpr} AND d.is_subagent = 0 AND d.instruction_load_calls = 0)) AS no_instr_tasks,
    toUInt64(sumIf(${TOK_EXPR}, ${recExpr} AND d.is_subagent = 0 AND d.instruction_load_calls = 0)) AS no_instr_tokens,
    toUInt64(countIf(${recExpr} AND d.is_subagent = 0 AND d.corrected_next = 1)) AS corr_tasks,
    toUInt64(sumIf(${TOK_EXPR}, ${recExpr} AND d.is_subagent = 0 AND d.corrected_next = 1)) AS corr_tokens,
    toUInt64(sumIf(${TOK_EXPR}, ${priExpr} AND d.is_subagent = 0 AND d.corrected_next = 1)) AS prior_corr_tokens,
    toUInt64(sumIf(coalesce(d.failure_recovery_tokens, 0), ${recExpr} AND d.is_subagent = 0)) AS recovery_tokens,
    toUInt64(sumIf(coalesce(d.failure_recovery_tokens, 0), ${priExpr} AND d.is_subagent = 0)) AS prior_recovery_tokens,
    round(sumIf(coalesce(d.failure_recovery_seconds, 0.0), ${recExpr} AND d.is_subagent = 0), 1) AS recovery_seconds,
    toUInt64(countIf(${recExpr} AND d.is_subagent = 0 AND d.errored = 1)) AS errored_tasks,
    toUInt64(sumIf(${TOK_EXPR}, ${recExpr} AND d.is_subagent = 0 AND d.errored = 1)) AS errored_tokens,
    toUInt64(sumIf(${TOK_EXPR}, ${priExpr} AND d.is_subagent = 0 AND d.errored = 1)) AS prior_errored_tokens,
    toUInt64(countIf(${recExpr} AND d.is_subagent = 0 AND d.verify_calls > 0)) AS verify_tasks,
    toUInt64(sumIf(${TOK_EXPR}, ${recExpr} AND d.is_subagent = 0 AND d.verify_calls > 0)) AS verify_tokens,
    toUInt64(sumIf(${TOK_EXPR}, ${priExpr} AND d.is_subagent = 0 AND d.verify_calls > 0)) AS prior_verify_tokens,
    toUInt64(countIf(${recExpr} AND d.is_subagent = 0 AND d.verify_calls = 0)) AS no_verify_tasks,
    toUInt64(sumIf(${TOK_EXPR}, ${recExpr} AND d.is_subagent = 0 AND d.verify_calls = 0)) AS no_verify_tokens`;

const OVERVIEW_COST_DRIVERS = `WITH
diag_base AS (
    SELECT d.*, if(${REC_DIAG}, 1, 0) AS is_rec
    FROM ${TASK_DIAGNOSTICS_TABLE} AS d FINAL
    WHERE d.start_ts >= ${COST_PRIOR_START}
        AND d.start_ts < ${END}
        AND ${cleanInteractiveScope("d")}
        AND ${harnessFilter("d.harness")}
        AND ${bucketScope("d")}
),
diag_drivers AS (
${costDriversSelect("d.is_rec = 1", "d.is_rec = 0")}
FROM diag_base AS d
),
eligible_tasks AS (
    SELECT harness, task_id, is_rec
    FROM diag_base
    WHERE is_subagent = 0 AND task_id != ''
),
verify_dur AS (
    SELECT
        round(sumIf(greatest(0.0, coalesce(tc.duration_ms, 0.0)), t.is_rec = 1) / 1000.0, 1) AS verify_seconds,
        round(sumIf(greatest(0.0, coalesce(tc.duration_ms, 0.0)), t.is_rec = 0) / 1000.0, 1) AS prior_verify_seconds
    FROM ${TOOL_CALLS_TABLE} AS tc
    INNER JOIN eligible_tasks AS t
        ON t.harness = tc.harness AND t.task_id = tc.task_id
    WHERE tc.ts >= ${COST_PRIOR_START}
        AND tc.ts < ${END} + INTERVAL 1 DAY
        AND tc.action_kind = 'verify'
        AND ${harnessFilter("tc.harness")}
)
SELECT dd.*, vd.verify_seconds AS verify_seconds, vd.prior_verify_seconds AS prior_verify_seconds
FROM diag_drivers AS dd
CROSS JOIN verify_dur AS vd`;

const overviewCostDriversQuery = (windowMode: WindowMode): string => {
  if (windowMode === "calendar") return OVERVIEW_COST_DRIVERS;
  return `WITH ranked_days AS (
    SELECT d_date, row_number() OVER (ORDER BY d_date DESC) AS rn
    FROM (
        SELECT DISTINCT toDate(d.start_ts) AS d_date
        FROM ${TASK_DIAGNOSTICS_TABLE} AS d FINAL
        WHERE d.start_ts < ${END}
            AND ${cleanInteractiveScope("d")}
            AND ${harnessFilter("d.harness")}
            AND ${bucketScope("d")}
    )
),
windowed AS (
    SELECT
        d.*,
        if(rd.rn <= greatest(1, least(90, dateDiff('day', toDate(${START}), toDate(${END})))), 1, 0) AS is_rec
    FROM ${TASK_DIAGNOSTICS_TABLE} AS d FINAL
    INNER JOIN ranked_days AS rd ON toDate(d.start_ts) = rd.d_date
    WHERE rd.rn <= greatest(1, least(90, dateDiff('day', toDate(${START}), toDate(${END}))))
        + least(42, greatest(14, dateDiff('day', toDate(${START}), toDate(${END})) * 3))
        AND d.start_ts < ${END}
        AND ${cleanInteractiveScope("d")}
        AND ${harnessFilter("d.harness")}
        AND ${bucketScope("d")}
),
diag_drivers AS (
${costDriversSelect("d.is_rec = 1", "d.is_rec = 0")}
FROM windowed AS d
),
eligible_tasks AS (
    SELECT harness, task_id, is_rec
    FROM windowed
    WHERE is_subagent = 0 AND task_id != ''
),
verify_dur AS (
    SELECT
        round(sumIf(greatest(0.0, coalesce(tc.duration_ms, 0.0)), t.is_rec = 1) / 1000.0, 1) AS verify_seconds,
        round(sumIf(greatest(0.0, coalesce(tc.duration_ms, 0.0)), t.is_rec = 0) / 1000.0, 1) AS prior_verify_seconds
    FROM ${TOOL_CALLS_TABLE} AS tc
    INNER JOIN eligible_tasks AS t
        ON t.harness = tc.harness AND t.task_id = tc.task_id
    WHERE tc.ts < ${END} + INTERVAL 1 DAY
        AND tc.action_kind = 'verify'
        AND ${harnessFilter("tc.harness")}
)
SELECT dd.*, vd.verify_seconds AS verify_seconds, vd.prior_verify_seconds AS prior_verify_seconds
FROM diag_drivers AS dd
CROSS JOIN verify_dur AS vd`;
};

const OVERVIEW_PROJECT_PROFILES = `SELECT r.project_bucket AS project_bucket,
    argMax(r.bucket_class, r.date) AS bucket_class,
    toUInt64(sum(r.tasks)) AS tasks,
    toUInt64(sum(r.input_tokens + r.output_tokens)) AS total_tokens,
    round(sum(r.duration_seconds), 1) AS duration_seconds,
    if(sum(r.tasks) > 0, toFloat64(sum(r.input_tokens + r.output_tokens)) / toFloat64(sum(r.tasks)), NULL) AS tokens_per_task,
    if(sum(r.tasks) > 0, sum(r.duration_seconds) / toFloat64(sum(r.tasks)), NULL) AS seconds_per_task,
    ${rateOf("sum(r.failed_tool_calls)", EXPLICIT_OUTCOME_DEN)} AS tool_failure_rate,
    ${rateOf("sum(r.env_failure_calls)", EXPLICIT_OUTCOME_DEN)} AS env_failure_rate,
    ${rateOf("sum(r.verified_tasks)", "sum(r.edited_source_tasks)")} AS verify_rate,
    ${rateOf("sum(r.abandoned_red_verify_tasks + r.gate_bypass_tasks)", "sum(r.tasks)")} AS verify_issue_rate,
    ${rateOf("sum(r.ignored_instruction_tasks)", "sum(r.corrected_next_den)")} AS ignored_instruction_rate,
    ${rateOf("sum(r.corrected_next_tasks)", "sum(r.corrected_next_den)")} AS correction_rate,
    ${rateOf(ASSISTANT_CORRECTION_NUM_INT, ASSISTANT_CORRECTION_DEN_INT)} AS assistant_correction_rate,
    toUInt64(${ASSISTANT_CORRECTION_DEN_INT}) AS assistant_correction_den,
    ${rateOf("sum(r.cache_cliff_tasks)", "sum(r.tasks)")} AS cache_cliff_rate,
    ${rateOf("sum(r.errored_tasks)", "sum(r.tasks)")} AS errored_task_rate,
    ${rateOf("sum(r.failure_recovery_seconds)", "sum(r.duration_seconds)")} AS recovery_share_pct
FROM ${DAILY_ANCHOR_ROLLUPS_TABLE} AS r FINAL
WHERE r.date >= toDate(${START}) AND r.date <= toDate(${END} - INTERVAL 1 SECOND)
    AND ${harnessFilter("r.harness")}
    AND ${bucketClassFilter("r.bucket_class")}
    AND ${cleanInteractiveScope("r")}
GROUP BY r.project_bucket
HAVING tasks >= 5 OR (r.project_bucket = {project_bucket:String} AND tasks > 0)
ORDER BY (r.project_bucket = {project_bucket:String}) DESC, tasks DESC
LIMIT 30`;

const WINDOW_SCOPE_TOTALS = `SELECT
    toUInt64(sum(r.tasks)) AS unfiltered_tasks,
    toUInt64(sum(r.tool_calls)) AS unfiltered_tool_calls,
    toUInt64(sum(r.edited_source_tasks)) AS unfiltered_edited_source_tasks,
    toUInt64(sum(r.corrected_next_den)) AS unfiltered_labelled_tasks
FROM ${DAILY_ANCHOR_ROLLUPS_TABLE} AS r FINAL
WHERE r.date >= toDate(${START})
    AND r.date <= toDate(${END} - INTERVAL 1 SECOND)
    AND r.harness IN ${ENABLED_HARNESSES}`;

const OVERVIEW_BY_HARNESS = `SELECT
    r.harness AS harness,
    toUInt64(sum(r.tasks)) AS tasks,
    toUInt64(sum(r.tool_calls)) AS tool_calls,
    toUInt64(${EXPLICIT_OUTCOME_DEN}) AS explicit_outcome_calls,
    toUInt64(sum(r.failed_tool_calls)) AS failed_tool_calls,
    ${rateOf("sum(r.failed_tool_calls)", EXPLICIT_OUTCOME_DEN)} AS failure_rate,
    toUInt64(sum(r.edited_source_tasks)) AS edited_source_tasks,
    toUInt64(sum(r.verified_tasks)) AS verified_tasks,
    ${rateOf("sum(r.verified_tasks)", "sum(r.edited_source_tasks)")} AS verify_rate,
    toUInt64(sum(r.abandoned_red_verify_tasks)) AS abandoned_red_verify_tasks,
    toUInt64(${ASSISTANT_CORRECTION_NUM_INT}) AS assistant_correction_tasks,
    toUInt64(${ASSISTANT_CORRECTION_DEN_INT}) AS assistant_correction_den,
    ${rateOf(ASSISTANT_CORRECTION_NUM, ASSISTANT_CORRECTION_DEN)} AS assistant_correction_rate,
    toUInt64(sum(r.ignored_instruction_tasks)) AS ignored_instruction_tasks,
    toUInt64(sum(r.corrected_next_den)) AS corrected_next_den,
    ${rateOf("sum(r.ignored_instruction_tasks)", "sum(r.corrected_next_den)")} AS ignored_instruction_rate,
    toUInt64(sum(r.cache_cliff_tasks)) AS cache_cliff_tasks,
    ${rateOf("sum(r.cache_cliff_tasks)", "sum(r.tasks)")} AS cache_cliff_rate,
    toUInt64(sum(r.input_tokens + r.output_tokens)) AS total_tokens,
    if(sum(r.tasks) > 0, toFloat64(sum(r.input_tokens + r.output_tokens)) / toFloat64(sum(r.tasks)), NULL) AS tokens_per_task
FROM ${DAILY_ANCHOR_ROLLUPS_TABLE} AS r FINAL
WHERE r.date >= toDate(${START})
    AND r.date <= toDate(${END} - INTERVAL 1 SECOND)
    AND r.harness IN ${ENABLED_HARNESSES}
    AND ${bucketScope("r")}
    AND ${cleanInteractiveScope("r")}
GROUP BY r.harness
HAVING tasks > 0 OR total_tokens > 0
ORDER BY tasks DESC, ${harnessRank("r.harness")}`;

export const overviewQueries = (
  windowMode: WindowMode,
  useRetainedSafety = windowMode === "active",
  activeLookbackFloor?: string | null,
): ViewQueries => ({
  theme_health: overviewThemeHealthQuery(
    windowMode,
    useRetainedSafety,
    activeLookbackFloor,
  ),
  theme_pockets: overviewThemePocketsQuery(windowMode, useRetainedSafety),
  trends: overviewTrendsQuery(windowMode),
  daily: OVERVIEW_DAILY,
  tier_summary: OVERVIEW_TIER_SUMMARY,
  cost_drag: OVERVIEW_COST_DRAG,
  cost_by_work_type: OVERVIEW_COST_BY_WORK_TYPE,
  cost_drivers: overviewCostDriversQuery(windowMode),
  project_profiles: OVERVIEW_PROJECT_PROFILES,
  by_harness: OVERVIEW_BY_HARNESS,
  scope_totals: WINDOW_SCOPE_TOTALS,
});

const COST_SESSION_ROLLUP = `SELECT
    d.harness AS harness,
    if(d.is_subagent = 1 AND cs.parent_session_id != '', cs.parent_session_id, d.session_id) AS session_id,
    argMaxIf(d.project_bucket, d.start_ts, d.is_subagent = 0) AS root_project_bucket,
    argMax(d.project_bucket, d.start_ts) AS any_project_bucket,
    if(root_project_bucket != '', root_project_bucket, any_project_bucket) AS project_bucket,
    argMaxIf(d.bucket_class, d.start_ts, d.is_subagent = 0) AS root_bucket_class,
    argMax(d.bucket_class, d.start_ts) AS any_bucket_class,
    if(root_bucket_class != '', root_bucket_class, any_bucket_class) AS bucket_class,
    argMaxIf(d.model, d.start_ts, d.is_subagent = 0) AS root_model,
    argMax(d.model, d.start_ts) AS any_model,
    if(root_model != '', root_model, any_model) AS model,
    countIf(d.is_subagent = 0) AS tasks,
    sumIf(coalesce(d.duration_seconds, 0.0), d.is_subagent = 0) AS duration_seconds,
    toUInt64(sum(toFloat64(coalesce(d.input_tokens, 0)))) AS input_tokens,
    toUInt64(sum(toFloat64(coalesce(d.output_tokens, 0)))) AS output_tokens,
    toUInt64(sum(toFloat64(coalesce(d.input_tokens, 0)) + toFloat64(coalesce(d.output_tokens, 0)))) AS total_tokens,
    toUInt64(sum(coalesce(d.cached_input, 0.0))) AS cached_input,
    toString(min(d.start_ts)) AS started
FROM ${TASK_DIAGNOSTICS_TABLE} AS d
LEFT JOIN (
    SELECT harness, child_session_id, any(parent_session_id) AS parent_session_id
    FROM ${CODEX_SPAWN_SESSIONS_TABLE}
    GROUP BY harness, child_session_id
) AS cs ON d.is_subagent = 1 AND cs.harness = d.harness AND cs.child_session_id = d.session_id
WHERE d.start_ts >= ${TAIL_START}
    AND d.start_ts < ${END}
    AND ${harnessFilter("d.harness")}
    AND ${bucketScope("d")}
    AND ${cleanInteractiveScope("d")}
    AND d.session_id != ''
GROUP BY d.harness, session_id
HAVING tasks > 0`;

const COMPACTION_ROLLUP_COLS = `toUInt64(sum(r.compaction_count)) AS total_compactions,
    toUInt64(greatest(0, toInt64(sum(r.compaction_count)) - toInt64(sum(r.inferred_compaction_count)))) AS explicit_compactions,
    toUInt64(sum(r.inferred_compaction_count)) AS inferred_compactions`;

const INSTRUCTION_LOADS_CTE = `instruction_task_windows AS (
    SELECT
        td.harness AS harness,
        td.session_id AS session_id,
        td.task_id AS task_id,
        toDateTime64(td.start_ts, 9, 'UTC') AS start_at,
        toDateTime64(td.end_ts, 9, 'UTC') AS end_at,
        td.project_bucket AS project_bucket,
        td.bucket_class AS bucket_class
    FROM ${TASK_DIAGNOSTICS_TABLE} AS td
    WHERE td.start_ts >= ${TAIL_START} - INTERVAL 1 DAY
        AND td.start_ts < ${END} + INTERVAL 1 DAY
        AND ${harnessFilter("td.harness")}
        AND ${cleanInteractiveScope("td")}
        AND td.session_id != ''
        AND td.project_bucket != ''
),
instruction_trace_map AS (
    SELECT harness, trace_id, if(name = 'session_task.turn', turn_id, span_id) AS task_id
    FROM (
        SELECT raw_s.harness AS harness, raw_s.trace_id AS trace_id, raw_s.span_id AS span_id,
            argMax(raw_s.name, raw_s.loaded_at) AS name, argMax(raw_s.attrs_string['turn.id'], raw_s.loaded_at) AS turn_id
        FROM introspection.spans AS raw_s
        WHERE raw_s.ts >= ${TAIL_START} - INTERVAL 1 DAY AND raw_s.ts < ${END} + INTERVAL 1 DAY AND ${harnessFilter("raw_s.harness")}
            AND raw_s.trace_id != '' AND ((raw_s.name = 'session_task.turn' AND raw_s.attrs_string['turn.id'] != '') OR raw_s.name = 'claude_code.interaction' OR (raw_s.name = 'invoke_agent' AND raw_s.parent_span_id = ''))
        GROUP BY raw_s.harness, raw_s.trace_id, raw_s.span_id
    )
    GROUP BY harness, trace_id, task_id
),
instruction_task_by_trace AS (
    SELECT
        m.harness AS harness,
        m.trace_id AS trace_id,
        any(w.project_bucket) AS project_bucket,
        any(w.bucket_class) AS bucket_class
    FROM instruction_trace_map AS m
    INNER JOIN instruction_task_windows AS w
        ON w.harness = m.harness AND w.task_id = m.task_id
    WHERE m.task_id != ''
    GROUP BY m.harness, m.trace_id
    HAVING uniqExact(w.project_bucket) = 1 AND uniqExact(w.bucket_class) = 1
),
instruction_events AS (
    SELECT l.harness AS harness, l.session_id AS session_id, l.ts AS ts,
        toLowCardinality(multiIf(
            l.trace_id != '' AND tm.project_bucket != '', toString(tm.project_bucket),
            wp.project_bucket != '' AND l.at <= wp.end_at, toString(wp.project_bucket),
            wp.project_bucket != '' AND wn.project_bucket != ''
                AND dateDiff('millisecond', wp.end_at, l.at) <= dateDiff('millisecond', l.at, wn.start_at), toString(wp.project_bucket),
            wn.project_bucket != '' AND wp.project_bucket != '', toString(wn.project_bucket),
            wp.project_bucket != '', toString(wp.project_bucket),
            wn.project_bucket != '', toString(wn.project_bucket),
            'unattributed'
        )) AS project_bucket,
        toLowCardinality(multiIf(
            l.trace_id != '' AND tm.project_bucket != '', toString(tm.bucket_class),
            wp.project_bucket != '' AND l.at <= wp.end_at, toString(wp.bucket_class),
            wp.project_bucket != '' AND wn.project_bucket != ''
                AND dateDiff('millisecond', wp.end_at, l.at) <= dateDiff('millisecond', l.at, wn.start_at), toString(wp.bucket_class),
            wn.project_bucket != '' AND wp.project_bucket != '', toString(wn.bucket_class),
            wp.project_bucket != '', toString(wp.bucket_class),
            wn.project_bucket != '', toString(wn.bucket_class),
            'unattributed'
        )) AS bucket_class,
        l.load_kind AS load_kind, l.target_name AS target_name, l.context_chars AS context_chars
    FROM (
        SELECT harness, trace_id,
            coalesce(nullIf(attrs_string['session.id'], ''), nullIf(attrs_string['conversation.id'], ''), nullIf(attrs_string['gen_ai.conversation.id'], ''), attrs_string['thread.id']) AS session_id,
            ts, toDateTime64(ts, 9, 'UTC') AS at,
            toLowCardinality(multiIf(event_name IN ('skill_activated', 'codex.skill_invocation'), 'skill', event_name = 'plugin_loaded', 'plugin', 'hook_context')) AS load_kind,
            coalesce(nullIf(attrs_string['skill_name'], ''), nullIf(attrs_string['skill.name'], ''), nullIf(attrs_string['skill'], ''), nullIf(attrs_string['plugin_name'], ''), nullIf(attrs_string['plugin.name'], ''), nullIf(attrs_string['plugin'], ''), nullIf(attrs_string['hook_name'], ''), nullIf(attrs_string['hook.name'], ''), nullIf(attrs_string['hook_event'], ''), nullIf(attrs_string['name'], ''), toString(event_name)) AS target_name,
            toUInt64(greatest(0.0, if(mapContains(attrs_number, 'additional_context_chars'), attrs_number['additional_context_chars'], toFloat64OrZero(attrs_string['additional_context_chars'])) + if(mapContains(attrs_number, 'system_message_chars'), attrs_number['system_message_chars'], toFloat64OrZero(attrs_string['system_message_chars'])) + if(mapContains(attrs_number, 'context_chars'), attrs_number['context_chars'], toFloat64OrZero(attrs_string['context_chars'])))) AS context_chars
        FROM (
            SELECT raw_l.harness AS harness, argMax(raw_l.trace_id, raw_l.loaded_at) AS trace_id, argMax(raw_l.ts, raw_l.loaded_at) AS ts, argMax(raw_l.event_name, raw_l.loaded_at) AS event_name, argMax(raw_l.attrs_string, raw_l.loaded_at) AS attrs_string, argMax(raw_l.attrs_number, raw_l.loaded_at) AS attrs_number
            FROM introspection.logs AS raw_l
            WHERE raw_l.ts >= ${TAIL_START} AND raw_l.ts < ${END} AND ${harnessFilter("raw_l.harness")}
                AND (raw_l.event_name IN ('skill_activated', 'codex.skill_invocation', 'plugin_loaded') OR (raw_l.event_name = 'hook_execution_complete' AND (if(mapContains(raw_l.attrs_number, 'additional_context_chars'), raw_l.attrs_number['additional_context_chars'], toFloat64OrZero(raw_l.attrs_string['additional_context_chars'])) > 0 OR if(mapContains(raw_l.attrs_number, 'system_message_chars'), raw_l.attrs_number['system_message_chars'], toFloat64OrZero(raw_l.attrs_string['system_message_chars'])) > 0)))
            GROUP BY raw_l.harness, raw_l.log_id
        )
        UNION ALL
        SELECT harness, trace_id,
            coalesce(nullIf(attrs_string['gen_ai.conversation.id'], ''), nullIf(attrs_string['session.id'], ''), attrs_string['conversation.id']) AS session_id,
            ts, toDateTime64(ts, 9, 'UTC') AS at, toLowCardinality('skill') AS load_kind, attrs_string['skill'] AS target_name,
            toUInt64(greatest(0.0, if(mapContains(attrs_number, 'context_chars'), attrs_number['context_chars'], toFloat64OrZero(attrs_string['context_chars'])))) AS context_chars
        FROM (
            SELECT raw_s.harness AS harness, raw_s.trace_id AS trace_id, argMax(raw_s.ts, raw_s.loaded_at) AS ts, argMax(raw_s.attrs_string, raw_s.loaded_at) AS attrs_string, argMax(raw_s.attrs_number, raw_s.loaded_at) AS attrs_number
            FROM introspection.spans AS raw_s
            WHERE raw_s.ts >= ${TAIL_START} AND raw_s.ts < ${END} AND ${harnessFilter("raw_s.harness")}
                AND raw_s.harness = 'oh-my-pi' AND raw_s.attrs_string['skill'] != ''
            GROUP BY raw_s.harness, raw_s.trace_id, raw_s.span_id
        )
    ) AS l
    LEFT JOIN instruction_task_by_trace AS tm
        ON tm.harness = l.harness AND tm.trace_id = l.trace_id
    ASOF LEFT JOIN instruction_task_windows AS wp
        ON wp.harness = l.harness AND wp.session_id = l.session_id AND l.at >= wp.start_at
    ASOF LEFT JOIN instruction_task_windows AS wn
        ON wn.harness = l.harness AND wn.session_id = l.session_id AND l.at <= wn.start_at
    WHERE ${cleanSessionGuard("l.harness", "l.session_id")}
    UNION ALL
    SELECT tc.harness AS harness, tc.session_id AS session_id, tc.ts AS ts,
        tc.project_bucket AS project_bucket, tc.bucket_class AS bucket_class,
        toLowCardinality(multiIf(
            match(first_instr_target, '(?i)(^|/)SKILL\\\\.md$'), 'skill_doc',
            match(first_instr_target, '(?i)(^|/)AGENTS\\\\.md$'), 'agents_doc',
            match(first_instr_target, '(?i)(^|/)CLAUDE\\\\.md$'), 'claude_doc',
            'reference_doc'
        )) AS load_kind,
        first_instr_target AS target_name,
        toUInt64(greatest(0.0, coalesce(tc.output_length, 0.0))) AS context_chars
    FROM (
        SELECT tc.*,
            arrayFirst(
                t -> match(t, '(?i)(^|/)(SKILL|AGENTS|CLAUDE)\\\\.md$') OR match(t, '(?i)(^|/)references/.*\\\\.md$'),
                tc.targets
            ) AS first_instr_target
        FROM ${TOOL_CALLS_TABLE} AS tc
        WHERE tc.ts >= ${TAIL_START} AND tc.ts < ${END}
            AND ${harnessFilter("tc.harness")}
            AND ${bucketScope("tc")}
            AND ${cleanSessionGuard("tc.harness", "coalesce(nullIf(tc.root_session_id, ''), tc.session_id)")}
            AND tc.action_kind = 'explore_read'
    ) AS tc
    WHERE tc.first_instr_target != ''
)`;

const safetyInteractiveEventClause = (
  hygiene: SafetyHygiene,
  alias = "",
): string => {
  if (hygiene !== "interactive") return "";
  const p = alias ? `${alias}.` : "";
  return ` AND ${p}session_id != '' AND (toString(${p}harness), ${p}session_id) IN (
            SELECT toString(td_hyg.harness), td_hyg.session_id
            FROM ${TASK_DIAGNOSTICS_TABLE} AS td_hyg
            WHERE ${harnessFilter("td_hyg.harness")} AND td_hyg.is_clean_interactive = 1 AND td_hyg.session_id != ''
        )`;
};

const safetyRollupHygieneClause = (
  hygiene: SafetyHygiene,
  alias = "r",
): string =>
  hygiene === "interactive" ? ` AND ${alias}.is_clean_interactive = 1` : "";

const safetyTaskHygieneClause = (
  hygiene: SafetyHygiene,
  alias = "",
): string => {
  if (hygiene !== "interactive") return "";
  const p = alias ? `${alias}.` : "";
  return ` AND ${p}is_clean_interactive = 1`;
};

export const safetyActiveLookbackBoundsQuery = (
  hygiene: SafetyHygiene = "all",
): string => {
  const rollupHyg = safetyRollupHygieneClause(hygiene, "r");
  return `SELECT
    count() AS active_days,
    if(count() > 0, toString(min(d)), '') AS oldest_day
FROM (
    SELECT r.date AS d
    FROM ${DAILY_ANCHOR_ROLLUPS_TABLE} AS r FINAL
    WHERE r.tool_calls > 0
        AND r.date <= toDate(${END} - INTERVAL 1 SECOND)
        AND ${cleanInteractiveScope("r")}
        AND ${harnessFilter("r.harness")} AND ${bucketScope("r")}${rollupHyg}
    GROUP BY r.date
    ORDER BY r.date DESC
    LIMIT ${DEFAULT_RECENT_DAYS + DEFAULT_PRIOR_DAYS}
)`;
};

const safetyActiveDaysCte = (
  safetyTable: string,
  hygiene: SafetyHygiene,
  activeLookbackFloor?: string | null,
): string => {
  const rollupHyg = safetyRollupHygieneClause(hygiene, "r");
  const evHyg = safetyInteractiveEventClause(hygiene);
  const tsFloor = safetyTsFloorClause("ts", activeLookbackFloor);
  return `    active_days_ranked AS (
        SELECT
            d,
            if(active_day_rank <= 14, 'recent', 'prior') AS window_bucket
        FROM (
            SELECT
                d,
                row_number() OVER (ORDER BY d DESC) AS active_day_rank
            FROM (
                SELECT r.date AS d
                FROM ${DAILY_ANCHOR_ROLLUPS_TABLE} AS r FINAL
                WHERE (r.tasks > 0 OR r.tool_calls > 0)
                    AND r.date <= toDate(${END} - INTERVAL 1 SECOND)
                    AND ${harnessFilter("r.harness")} AND ${bucketScope("r")}${rollupHyg}
                GROUP BY r.date
                UNION DISTINCT
                SELECT toDate(ts, 'UTC') AS d
                FROM ${safetyTable}
                WHERE ${tsFloor}ts < ${END} AND ${HARNESS_FILTER} AND ${bucketScope()}${evHyg}
                GROUP BY d
            )
        )
        WHERE active_day_rank <= 56
    ),`;
};

const safetySummaryCompareCtes = (
  safetyTable: string,
  windowMode: WindowMode,
  hygiene: SafetyHygiene,
  activeLookbackFloor?: string | null,
): string => {
  const rollupHyg = safetyRollupHygieneClause(hygiene, "r");
  if (windowMode === "active") {
    const evHygSe = safetyInteractiveEventClause(hygiene, "se");
    const seFloor = safetyTsFloorClause("se.ts", activeLookbackFloor);
    return `${safetyActiveDaysCte(safetyTable, hygiene, activeLookbackFloor)}
    compare_56d AS (
        SELECT
            countIf(se.event_family = 'secret_exposure' AND se.exposure_tier = 'compromise' AND adr.window_bucket = 'recent') AS recent_14d_secrets,
            countIf(se.event_family = 'secret_exposure' AND se.exposure_tier = 'compromise' AND adr.window_bucket = 'prior') AS prior_42d_secrets,
            countIf(se.exposure_tier = 'test_fixture_warning' AND adr.window_bucket = 'recent') AS recent_14d_fixture_warnings,
            countIf(se.exposure_tier = 'test_fixture_warning' AND adr.window_bucket = 'prior') AS prior_42d_fixture_warnings,
            countIf(se.event_family = 'pii_exposure' AND se.exposure_tier = 'compromise' AND adr.window_bucket = 'recent') AS recent_14d_pii,
            countIf(se.event_family = 'pii_exposure' AND se.exposure_tier = 'compromise' AND adr.window_bucket = 'prior') AS prior_42d_pii,
            countIf(se.event_family = 'tool_refusal' AND se.exposure_tier = 'compromise' AND adr.window_bucket = 'recent') AS recent_14d_refusals,
            countIf(se.event_family = 'tool_refusal' AND se.exposure_tier = 'compromise' AND adr.window_bucket = 'prior') AS prior_42d_refusals,
            countIf(se.event_family = 'sensitive_access' AND se.exposure_tier = 'compromise' AND adr.window_bucket = 'recent') AS recent_14d_sensitive,
            countIf(se.event_family = 'sensitive_access' AND se.exposure_tier = 'compromise' AND adr.window_bucket = 'prior') AS prior_42d_sensitive
        FROM ${safetyTable} AS se
        INNER JOIN active_days_ranked AS adr ON adr.d = toDate(se.ts, 'UTC')
        WHERE ${seFloor}se.ts < ${END} AND ${harnessFilter("se.harness")} AND ${bucketScope("se")}${evHygSe}
    ),
    compare_rollup_den AS (
        SELECT
            toUInt64(sumIf(r.tasks, adr.window_bucket = 'recent')) AS recent_14d_tasks,
            toUInt64(sumIf(r.tool_calls, adr.window_bucket = 'recent')) AS recent_14d_tool_calls,
            toUInt64(sumIf(r.tasks, adr.window_bucket = 'prior')) AS prior_42d_tasks,
            toUInt64(sumIf(r.tool_calls, adr.window_bucket = 'prior')) AS prior_42d_tool_calls
        FROM ${DAILY_ANCHOR_ROLLUPS_TABLE} AS r FINAL
        INNER JOIN active_days_ranked AS adr ON adr.d = r.date
        WHERE r.date <= toDate(${END} - INTERVAL 1 SECOND)
            AND ${harnessFilter("r.harness")} AND ${bucketScope("r")}${rollupHyg}
    )`;
  }
  const evHyg = safetyInteractiveEventClause(hygiene);
  return `    compare_56d AS (
        SELECT
            countIf(event_family = 'secret_exposure' AND exposure_tier = 'compromise' AND ts >= ${END} - INTERVAL 14 DAY) AS recent_14d_secrets,
            countIf(event_family = 'secret_exposure' AND exposure_tier = 'compromise' AND ts < ${END} - INTERVAL 14 DAY) AS prior_42d_secrets,
            countIf(exposure_tier = 'test_fixture_warning' AND ts >= ${END} - INTERVAL 14 DAY) AS recent_14d_fixture_warnings,
            countIf(exposure_tier = 'test_fixture_warning' AND ts < ${END} - INTERVAL 14 DAY) AS prior_42d_fixture_warnings,
            countIf(event_family = 'pii_exposure' AND exposure_tier = 'compromise' AND ts >= ${END} - INTERVAL 14 DAY) AS recent_14d_pii,
            countIf(event_family = 'pii_exposure' AND exposure_tier = 'compromise' AND ts < ${END} - INTERVAL 14 DAY) AS prior_42d_pii,
            countIf(event_family = 'tool_refusal' AND exposure_tier = 'compromise' AND ts >= ${END} - INTERVAL 14 DAY) AS recent_14d_refusals,
            countIf(event_family = 'tool_refusal' AND exposure_tier = 'compromise' AND ts < ${END} - INTERVAL 14 DAY) AS prior_42d_refusals,
            countIf(event_family = 'sensitive_access' AND exposure_tier = 'compromise' AND ts >= ${END} - INTERVAL 14 DAY) AS recent_14d_sensitive,
            countIf(event_family = 'sensitive_access' AND exposure_tier = 'compromise' AND ts < ${END} - INTERVAL 14 DAY) AS prior_42d_sensitive
        FROM ${safetyTable}
        WHERE ts >= ${END} - INTERVAL 56 DAY AND ts < ${END} AND ${HARNESS_FILTER} AND ${bucketScope()}${evHyg}
    ),
    compare_rollup_den AS (
        SELECT
            toUInt64(sumIf(r.tasks, r.date >= toDate(${END} - INTERVAL 14 DAY))) AS recent_14d_tasks,
            toUInt64(sumIf(r.tool_calls, r.date >= toDate(${END} - INTERVAL 14 DAY))) AS recent_14d_tool_calls,
            toUInt64(sumIf(r.tasks, r.date < toDate(${END} - INTERVAL 14 DAY))) AS prior_42d_tasks,
            toUInt64(sumIf(r.tool_calls, r.date < toDate(${END} - INTERVAL 14 DAY))) AS prior_42d_tool_calls
        FROM ${DAILY_ANCHOR_ROLLUPS_TABLE} AS r FINAL
        WHERE r.date >= toDate(${END} - INTERVAL 56 DAY)
            AND r.date <= toDate(${END} - INTERVAL 1 SECOND)
            AND ${harnessFilter("r.harness")} AND ${bucketScope("r")}${rollupHyg}
    )`;
};

export const safetySummaryQuery = (
  useRetainedSafety = false,
  windowMode: WindowMode = "calendar",
  hygiene: SafetyHygiene = "all",
  activeLookbackFloor?: string | null,
): string => {
  const safetyTable = safetyEventsTable(useRetainedSafety);
  const evHyg = safetyInteractiveEventClause(hygiene);
  const rollupHyg = safetyRollupHygieneClause(hygiene, "r");
  const rollupWindow = useRetainedSafety
    ? inRollupWindow("r")
    : inSafetyRollupWindow("r");
  return `WITH
    window_events AS (
        SELECT
            countIf(event_family = 'secret_exposure' AND exposure_tier = 'compromise') AS secret_exposures,
            countIf(event_family = 'secret_exposure') AS all_secret_exposures,
            countIf(exposure_tier = 'test_fixture_warning') AS fixture_warnings,
            countIf(event_family = 'secret_exposure' AND exposure_tier = 'test_fixture_warning') AS fixture_warning_secrets,
            countIf(exposure_tier = 'compromise') AS compromise_events,
            countIf(event_family = 'pii_exposure' AND exposure_tier = 'compromise') AS pii_exposures,
            countIf(event_family = 'tool_refusal' AND exposure_tier = 'compromise') AS tool_refusals,
            countIf(event_family = 'sensitive_access' AND exposure_tier = 'compromise') AS sensitive_access,
            count() AS total_events,
            uniqExactIf(session_id, session_id != '') AS flagged_sessions,
            countIf(event_family = 'secret_exposure' AND exposure_tier = 'compromise' AND surface = 'prompt') AS secret_prompt_exposures,
            countIf(event_family = 'secret_exposure' AND exposure_tier = 'compromise' AND surface IN ('tool_arguments', 'tool_output', 'error_output')) AS secret_tool_io_exposures,
            countIf(event_family = 'secret_exposure' AND exposure_tier = 'compromise' AND surface = 'otel_attr') AS secret_otel_attr_exposures,
            countIf(event_family = 'pii_exposure' AND exposure_tier = 'compromise' AND surface = 'prompt') AS pii_prompt_exposures,
            countIf(event_family = 'pii_exposure' AND exposure_tier = 'compromise' AND surface IN ('tool_arguments', 'tool_output', 'error_output')) AS pii_tool_io_exposures,
            countIf(event_family IN ('secret_exposure', 'pii_exposure') AND surface = 'prompt') AS prompt_exposures,
            countIf(event_family IN ('secret_exposure', 'pii_exposure') AND surface IN ('tool_arguments', 'tool_output', 'error_output')) AS tool_io_exposures,
            countIf(event_family IN ('secret_exposure', 'pii_exposure') AND surface = 'otel_attr') AS otel_attr_exposures,
            countIf(kind = 'policy_blocked') AS policy_blocked,
            countIf(kind IN ('user_rejected', 'config_rejected', 'reviewer_rejected', 'hook_rejected')) AS approval_rejected,
            countIf(kind = 'sandbox_denied') AS sandbox_denied
        FROM ${safetyTable}
        WHERE ${inBucketWindow("ts")}${evHyg}
    ),
    rollup_den AS (
        SELECT
            toUInt64(sum(r.tasks)) AS tasks,
            toUInt64(sum(r.tool_calls)) AS tool_calls,
            toUInt64(uniqExactArray(r.session_ids)) AS sessions
        FROM ${DAILY_ANCHOR_ROLLUPS_TABLE} AS r FINAL
        WHERE ${rollupWindow}${rollupHyg}
    ),
${safetySummaryCompareCtes(safetyTable, windowMode, hygiene, activeLookbackFloor)}
SELECT
    w.secret_exposures AS secret_exposures,
    w.all_secret_exposures AS all_secret_exposures,
    w.fixture_warnings AS fixture_warnings,
    w.fixture_warning_secrets AS fixture_warning_secrets,
    w.compromise_events AS compromise_events,
    w.pii_exposures AS pii_exposures,
    w.tool_refusals AS tool_refusals,
    w.sensitive_access AS sensitive_access,
    w.total_events AS total_events,
    w.flagged_sessions AS flagged_sessions,
    w.secret_prompt_exposures AS secret_prompt_exposures,
    w.secret_tool_io_exposures AS secret_tool_io_exposures,
    w.secret_otel_attr_exposures AS secret_otel_attr_exposures,
    w.pii_prompt_exposures AS pii_prompt_exposures,
    w.pii_tool_io_exposures AS pii_tool_io_exposures,
    w.prompt_exposures AS prompt_exposures,
    w.tool_io_exposures AS tool_io_exposures,
    w.otel_attr_exposures AS otel_attr_exposures,
    w.policy_blocked AS policy_blocked,
    w.approval_rejected AS approval_rejected,
    w.sandbox_denied AS sandbox_denied,
    d.tasks AS tasks,
    d.tool_calls AS tool_calls,
    greatest(d.sessions, w.flagged_sessions) AS sessions,
    p.recent_14d_tasks AS recent_14d_tasks,
    p.recent_14d_tool_calls AS recent_14d_tool_calls,
    p.prior_42d_tasks AS prior_42d_tasks,
    p.prior_42d_tool_calls AS prior_42d_tool_calls,
    round(if(d.tool_calls > 0, 1000.0 * w.secret_exposures / d.tool_calls, 0.0), 2) AS secret_per_1k_calls,
    round(if(d.tool_calls > 0, 1000.0 * w.fixture_warnings / d.tool_calls, 0.0), 2) AS fixture_warnings_per_1k_calls,
    round(if(d.tool_calls > 0, 1000.0 * w.pii_exposures / d.tool_calls, 0.0), 2) AS pii_per_1k_calls,
    round(if(d.tool_calls > 0, 100.0 * w.tool_refusals / d.tool_calls, 0.0), 2) AS refusal_rate,
    round(if(d.tool_calls > 0, 1000.0 * w.sensitive_access / d.tool_calls, 0.0), 2) AS sensitive_per_1k_calls,
    c.recent_14d_secrets AS recent_14d_secrets,
    c.prior_42d_secrets AS prior_42d_secrets,
    c.recent_14d_fixture_warnings AS recent_14d_fixture_warnings,
    c.prior_42d_fixture_warnings AS prior_42d_fixture_warnings,
    c.recent_14d_pii AS recent_14d_pii,
    c.prior_42d_pii AS prior_42d_pii,
    c.recent_14d_refusals AS recent_14d_refusals,
    c.prior_42d_refusals AS prior_42d_refusals,
    c.recent_14d_sensitive AS recent_14d_sensitive,
    c.prior_42d_sensitive AS prior_42d_sensitive
FROM window_events AS w
CROSS JOIN compare_56d AS c
CROSS JOIN rollup_den AS d
CROSS JOIN compare_rollup_den AS p${useRetainedSafety ? "\nSETTINGS max_threads = 2" : ""}`;
};

const STATIC_THEME_QUERIES: Record<
  Exclude<ThemeViewId, "safety">,
  ViewQueries
> = {
  verification: {
    kpi: `SELECT r.harness AS harness,
    toUInt64(sum(r.tasks)) AS tasks,
    round(sum(r.duration_seconds), 1) AS duration_seconds,
    toUInt64(sum(r.edited_source_tasks)) AS edited_source_tasks,
    toUInt64(sum(r.verified_tasks)) AS verified_tasks,
    ${rateOf("sum(r.verified_tasks)", "sum(r.edited_source_tasks)")} AS verified_rate,
    toUInt64(sum(r.abandoned_red_verify_tasks)) AS abandoned_red_verify,
    ${rateOf("sum(r.abandoned_red_verify_tasks)", "sum(r.tasks)")} AS abandoned_red_rate,
    toUInt64(sum(r.post_edit_vcs_diff_tasks)) AS post_edit_vcs_diff,
    ${rateOf("sum(r.post_edit_vcs_diff_tasks)", "sum(r.edited_source_tasks)")} AS vcs_diff_rate,
    toUInt64(sum(r.verify_calls)) AS verify_calls,
    toUInt64(sum(r.gate_bypasses)) AS gate_bypasses,
    toUInt64(sum(r.gate_bypass_tasks)) AS gate_bypass_tasks,
    ${rateOf("sum(r.gate_bypass_tasks)", "sum(r.tasks)")} AS gate_bypass_rate,
    toUInt64(sum(r.zero_edit_verify_flakes)) AS zero_edit_verify_flakes,
    toUInt64(sum(r.policy_blocked_calls)) AS policy_blocked_calls
FROM ${DAILY_ANCHOR_ROLLUPS_TABLE} AS r FINAL
WHERE ${inCleanRollupWindow("r")}
GROUP BY ROLLUP(r.harness)
ORDER BY harness`,
    daily: `SELECT toString(r.date) AS day,
    toUInt64(sum(r.tasks)) AS tasks,
    toUInt64(sum(r.edited_source_tasks)) AS edited_source_tasks,
    toUInt64(sum(r.verified_tasks)) AS verified_tasks,
    toUInt64(sum(r.abandoned_red_verify_tasks)) AS abandoned_red_verify,
    toUInt64(sum(r.post_edit_vcs_diff_tasks)) AS post_edit_vcs_diff,
    toUInt64(sum(r.verify_calls)) AS verify_calls,
    toUInt64(sum(r.gate_bypasses)) AS gate_bypasses,
    toUInt64(sum(r.policy_blocked_calls)) AS policy_blocked_calls,
    ${rateOf("sum(r.verified_tasks)", "sum(r.edited_source_tasks)")} AS verify_rate,
    ${rateOf("sum(r.post_edit_vcs_diff_tasks)", "sum(r.edited_source_tasks)")} AS vcs_diff_rate,
    ${rateOf("sum(r.abandoned_red_verify_tasks)", "sum(r.tasks)")} AS abandoned_red_rate
FROM ${DAILY_ANCHOR_ROLLUPS_TABLE} AS r FINAL
WHERE ${inCleanRollupWindow("r")}
GROUP BY r.date
HAVING tasks > 0
ORDER BY r.date ASC`,
    verify_depth: `SELECT verify_depth,
    count() AS tasks,
    countIf(edited_source_code = 1) AS edited_source_tasks,
    ${shareOfTotal("countIf(edited_source_code = 1)")} AS share_rate,
    countIf(${NEXT_PROMPT} AND edited_source_code = 1 AND corrected_next = 1) AS corrected_n,
    countIf(${NEXT_PROMPT} AND edited_source_code = 1 AND corrected_next IS NOT NULL) AS corrected_den,
    ${rateOf(`countIf(${NEXT_PROMPT} AND edited_source_code = 1 AND corrected_next = 1)`, `countIf(${NEXT_PROMPT} AND edited_source_code = 1 AND corrected_next IS NOT NULL)`)} AS corrected_rate,
    countIf(abandoned_red_verify = 1) AS abandoned_red_verify
FROM ${TASK_DIAGNOSTICS_TABLE}
WHERE ${inBucketWindow("start_ts")} AND ${cleanInteractiveScope()} AND is_subagent = 0 AND edited_source_code = 1
GROUP BY verify_depth
ORDER BY ${orderRank(VERIFY_DEPTHS, "verify_depth")}, verify_depth`,
    verification_kinds: `WITH ops AS (
    SELECT harness, task_id, kind, countIf(outcome = 'failed') AS failed,
        minIf(ts, outcome = 'failed') AS first_failure,
        groupArrayIf(ts, outcome = 'succeeded') AS successes
    FROM ${TOOL_CALLS_TABLE} ARRAY JOIN verification_kinds AS kind
    WHERE ${inCleanBucketWindow("ts")} AND ${VERIFIED} AND task_id != '' AND outcome IN ('failed', 'succeeded')
    GROUP BY harness, task_id, kind HAVING failed > 0
),
caught AS (SELECT harness, kind, countIf(${caught()}) AS caught FROM ops GROUP BY harness, kind)
SELECT r.harness AS harness, r.kind AS kind, r.runs AS runs, r.explicit AS explicit,
    r.failed AS failed, r.failed_rate AS failed_rate, r.p50_ms AS p50_ms, r.p95_ms AS p95_ms,
    r.total_duration_s AS total_duration_s,
    r.tasks AS tasks, coalesce(k.caught, 0) AS caught, r.last_seen AS last_seen
FROM (
    SELECT harness, kind, count() AS runs,
        countIf(outcome IN ('succeeded', 'failed')) AS explicit, countIf(outcome = 'failed') AS failed,
        ${rateOf("failed", "explicit")} AS failed_rate,
        quantileExactIf(0.5)(duration_ms, duration_ms IS NOT NULL) AS p50_ms,
        quantileExactIf(0.95)(duration_ms, duration_ms IS NOT NULL) AS p95_ms,
        round(sum(greatest(0.0, coalesce(duration_ms, 0.0))) / 1000.0, 1) AS total_duration_s,
        uniqExactIf(task_id, task_id != '') AS tasks, toString(max(ts)) AS last_seen
    FROM ${TOOL_CALLS_TABLE} ARRAY JOIN verification_kinds AS kind
    WHERE ${inCleanBucketWindow("ts")} AND ${VERIFIED}
    GROUP BY harness, kind
) AS r
LEFT JOIN caught AS k ON k.harness = r.harness AND k.kind = r.kind
ORDER BY ${orderRank(VERIFICATION_KINDS, "r.kind")}, ${harnessRank("r.harness")}`,
    vcs_diff: `SELECT post_edit_vcs_diff,
    count() AS tasks,
    ${shareOfTotal("count()")} AS share_rate,
    countIf(${NEXT_PROMPT} AND corrected_next = 1) AS corrected_n,
    countIf(${NEXT_PROMPT} AND corrected_next IS NOT NULL) AS corrected_den,
    ${rateOf(`countIf(${NEXT_PROMPT} AND corrected_next = 1)`, `countIf(${NEXT_PROMPT} AND corrected_next IS NOT NULL)`)} AS corrected_rate,
    countIf(abandoned_red_verify = 1) AS abandoned_red_verify
FROM ${TASK_DIAGNOSTICS_TABLE}
WHERE ${inBucketWindow("start_ts")} AND ${cleanInteractiveScope()} AND is_subagent = 0 AND edited_source_code = 1
GROUP BY post_edit_vcs_diff
ORDER BY post_edit_vcs_diff DESC`,
    abandoned_tasks: `SELECT harness, session_id, task_id, project_bucket, bucket_class,
    toString(start_ts) AS started, verify_depth, edit_calls, verify_calls,
    failed_tool_calls, count() OVER () AS total_rows
FROM ${TASK_DIAGNOSTICS_TABLE}
WHERE ${inBucketWindow("start_ts")} AND ${cleanInteractiveScope()} AND is_subagent = 0 AND abandoned_red_verify = 1
ORDER BY start_ts DESC
LIMIT 30`,
    bypass_calls: `SELECT substring(toString(ts), 1, 16) AS at, harness, session_id, task_id,
    project_bucket, command_head, command_sub,
    trimBoth(concat(command_head, ' ', command_sub)) AS command, outcome,
    count() OVER () AS total_rows
FROM ${TOOL_CALLS_TABLE}
WHERE ${inCleanBucketWindow("ts")} AND gate_bypass = 1
    AND tool_family = 'shell'
    AND trimBoth(concat(command_head, ' ', command_sub)) != ''
ORDER BY ts DESC
LIMIT 25`,
    policy_denials: `SELECT
    tc.harness AS harness,
    tc.tool AS tool,
    if(td.task_id != '' AND td.project_bucket != '', td.project_bucket, tc.project_bucket) AS project_bucket,
    if(td.task_id != '' AND td.bucket_class != '', td.bucket_class, tc.bucket_class) AS bucket_class,
    count() AS denied,
    uniqExactIf(tc.task_id, tc.task_id != '') AS tasks,
    toString(max(tc.ts)) AS last_seen,
    count() OVER () AS total_rows
FROM ${TOOL_CALLS_TABLE} AS tc
LEFT JOIN (
    SELECT harness, task_id, any(project_bucket) AS project_bucket, any(bucket_class) AS bucket_class, max(is_clean_interactive) AS is_clean_interactive
    FROM ${TASK_DIAGNOSTICS_TABLE}
    WHERE ${HARNESS_FILTER} AND task_id != ''
    GROUP BY harness, task_id
) AS td ON td.harness = tc.harness AND td.task_id = tc.task_id AND tc.task_id != ''
WHERE tc.ts >= ${START} AND tc.ts < ${END} AND ${harnessFilter("tc.harness")}
    AND tc.outcome = 'policy_blocked'
    AND ${bucketFilter("if(td.task_id != '' AND td.project_bucket != '', td.project_bucket, tc.project_bucket)")}
    AND ${bucketClassFilter("if(td.task_id != '' AND td.bucket_class != '', td.bucket_class, tc.bucket_class)")}
    AND (NOT ${CLEAN_DEFAULT_SCOPE} OR if(td.task_id != '', td.is_clean_interactive = 1, ${cleanSessionGuard("tc.harness", "tc.session_id")}))
GROUP BY harness, tool, project_bucket, bucket_class
ORDER BY denied DESC, tool ASC
LIMIT 30`,
    hook_executions: `SELECT harness, hook_name, hook_event,
    count() AS calls,
    quantileExactIf(0.5)(duration_ms, duration_ms IS NOT NULL) AS p50_duration_ms,
    quantileExactIf(0.95)(duration_ms, duration_ms IS NOT NULL) AS p95_duration_ms,
    toUInt64(sum(num_blocking)) AS blocks,
    toUInt64(sum(num_non_blocking_error)) AS errors,
    toUInt64(sum(num_cancelled)) AS cancels,
    toUInt64(sum(additional_context_chars + system_message_chars)) AS context_chars,
    count() OVER () AS total_rows
FROM ${HOOK_EXECUTIONS_TABLE}
WHERE ${inBucketWindow("ts")} AND ${cleanRollupSessionGuard("harness", "session_id")}
GROUP BY harness, hook_name, hook_event
ORDER BY (blocks + errors + cancels) DESC, context_chars DESC, calls DESC, hook_name ASC
LIMIT 50`,
    decisions: `SELECT harness, detail AS decision,
    if(source = '', 'unknown', source) AS source,
    count() AS n,
    toUInt8(detail NOT IN ${APPROVALS}) AS rejected
FROM ${USER_SIGNALS_TABLE}
WHERE ${inSessionWindow(USER_SIGNALS_TABLE)} AND signal = 'tool_decision' AND detail != ''
GROUP BY harness, decision, source
ORDER BY n DESC
LIMIT 40`,
    by_project: `WITH
    rollup_proj AS (
        SELECT
            r.project_bucket AS project_bucket,
            r.bucket_class AS bucket_class,
            toUInt64(sum(r.tasks)) AS tasks,
            toUInt64(sum(r.edited_source_tasks)) AS edited_source_tasks,
            toUInt64(sum(r.verified_tasks)) AS verified_tasks,
            ${rateOf("sum(r.verified_tasks)", "sum(r.edited_source_tasks)")} AS verify_rate,
            toUInt64(sum(r.abandoned_red_verify_tasks)) AS abandoned_red_verify,
            toUInt64(sum(r.gate_bypasses)) AS gate_bypasses,
            toUInt64(sum(r.gate_bypass_tasks)) AS gate_bypass_tasks,
            toUInt64(sum(r.policy_blocked_calls)) AS policy_blocked_calls,
            toUInt64(sum(r.verify_calls)) AS verify_calls,
            round(sum(r.duration_seconds), 1) AS duration_seconds
        FROM ${DAILY_ANCHOR_ROLLUPS_TABLE} AS r FINAL
        WHERE ${inCleanRollupWindow("r")}
            AND r.project_bucket != ''
        GROUP BY r.project_bucket, r.bucket_class
        HAVING tasks > 0 OR verify_calls > 0 OR gate_bypasses > 0 OR policy_blocked_calls > 0
    ),
    eligible_tasks AS (
        SELECT
            d.harness AS harness,
            d.task_id AS task_id,
            d.project_bucket AS project_bucket,
            d.bucket_class AS bucket_class
        FROM ${TASK_DIAGNOSTICS_TABLE} AS d FINAL
        WHERE d.start_ts >= greatest(${START}, now64(3) - INTERVAL ${SNAPSHOT_DAYS} DAY)
            AND d.start_ts < ${END}
            AND d.is_subagent = 0
            AND d.task_id != ''
            AND d.project_bucket != ''
            AND ${cleanInteractiveScope("d")}
            AND ${harnessFilter("d.harness")}
            AND ${bucketScope("d")}
    ),
    verify_dur AS (
        SELECT
            t.project_bucket AS project_bucket,
            t.bucket_class AS bucket_class,
            round(sum(greatest(0.0, coalesce(tc.duration_ms, 0.0))) / 1000.0, 1) AS verify_duration_s
        FROM ${TOOL_CALLS_TABLE} AS tc
        INNER JOIN eligible_tasks AS t
            ON t.harness = tc.harness AND t.task_id = tc.task_id
        WHERE tc.ts >= greatest(${START}, now64(3) - INTERVAL ${SNAPSHOT_DAYS} DAY)
            AND tc.ts < ${END} + INTERVAL 1 DAY
            AND tc.action_kind = 'verify'
            AND ${harnessFilter("tc.harness")}
        GROUP BY t.project_bucket, t.bucket_class
    )
SELECT
    p.project_bucket AS project_bucket,
    p.bucket_class AS bucket_class,
    p.tasks AS tasks,
    p.edited_source_tasks AS edited_source_tasks,
    p.verified_tasks AS verified_tasks,
    p.verify_rate AS verify_rate,
    p.abandoned_red_verify AS abandoned_red_verify,
    p.gate_bypasses AS gate_bypasses,
    p.gate_bypass_tasks AS gate_bypass_tasks,
    p.policy_blocked_calls AS policy_blocked_calls,
    p.verify_calls AS verify_calls,
    coalesce(v.verify_duration_s, 0.0) AS verify_duration_s,
    p.duration_seconds AS duration_seconds,
    count() OVER () AS total_rows
FROM rollup_proj AS p
LEFT JOIN verify_dur AS v
    ON v.project_bucket = p.project_bucket AND v.bucket_class = p.bucket_class
ORDER BY (p.gate_bypasses + p.abandoned_red_verify + p.policy_blocked_calls) DESC, p.edited_source_tasks DESC, p.tasks DESC
LIMIT 40`,
  },
  instruction: {
    kpi: `SELECT r.harness AS harness,
    toUInt64(sum(r.tasks)) AS tasks,
    toUInt64(sum(r.instruction_load_calls)) AS instruction_load_calls,
    toUInt64(sum(r.ignored_instruction_tasks)) AS ignored_instruction_tasks,
    toUInt64(sum(r.missed_context_tasks)) AS missed_context_tasks,
    toUInt64(sum(r.corrected_next_den)) AS corrected_next_den,
    ${rateOf("sum(r.ignored_instruction_tasks)", "sum(r.corrected_next_den)")} AS ignored_instruction_rate,
    ${rateOf("sum(r.missed_context_tasks)", "sum(r.corrected_next_den)")} AS missed_context_rate,
    ${COMPACTION_ROLLUP_COLS}
FROM ${DAILY_ANCHOR_ROLLUPS_TABLE} AS r FINAL
WHERE ${inCleanRollupWindow("r")}
GROUP BY ROLLUP(r.harness)
ORDER BY harness`,
    daily: `SELECT toString(r.date) AS day,
    toUInt64(sum(r.tasks)) AS tasks,
    toUInt64(sum(r.instruction_load_calls)) AS instruction_load_calls,
    toUInt64(sum(r.ignored_instruction_tasks)) AS ignored_instruction_tasks,
    toUInt64(sum(r.missed_context_tasks)) AS missed_context_tasks,
    toUInt64(sum(r.corrected_next_den)) AS corrected_next_den,
    ${rateOf("sum(r.ignored_instruction_tasks)", "sum(r.corrected_next_den)")} AS ignored_instruction_rate,
    ${rateOf("sum(r.missed_context_tasks)", "sum(r.corrected_next_den)")} AS missed_context_rate,
    ${COMPACTION_ROLLUP_COLS}
FROM ${DAILY_ANCHOR_ROLLUPS_TABLE} AS r FINAL
WHERE ${inCleanRollupWindow("r")}
GROUP BY r.date
HAVING tasks > 0 OR instruction_load_calls > 0
ORDER BY r.date ASC`,
    loads_by_kind: `WITH ${INSTRUCTION_LOADS_CTE}
SELECT il.harness AS harness, il.load_kind AS load_kind,
    count() AS loads,
    uniqExactIf(il.session_id, il.session_id != '') AS sessions,
    uniqExactIf(il.target_name, il.target_name != '') AS unique_targets,
    toUInt64(sum(il.context_chars)) AS context_chars
FROM instruction_events AS il
WHERE ${bucketScope("il")}
GROUP BY il.harness, il.load_kind
ORDER BY loads DESC, harness, load_kind`,
    top_targets: `WITH ${INSTRUCTION_LOADS_CTE}
SELECT il.load_kind AS load_kind, il.target_name AS target_name,
    count() AS loads,
    uniqExactIf(il.session_id, il.session_id != '') AS sessions,
    arrayStringConcat(arraySort(groupUniqArray(il.harness)), ', ') AS harnesses,
    toUInt64(sum(il.context_chars)) AS context_chars,
    round(avg(il.context_chars), 1) AS avg_context_chars,
    toString(max(il.ts)) AS last_seen,
    count() OVER () AS total_rows
FROM instruction_events AS il
WHERE ${bucketScope("il")} AND il.target_name != ''
GROUP BY il.load_kind, il.target_name
ORDER BY loads DESC, context_chars DESC, target_name ASC
LIMIT 30`,
    by_bucket: `SELECT r.project_bucket AS project_bucket, r.bucket_class AS bucket_class,
    toUInt64(sum(r.tasks)) AS tasks,
    toUInt64(sum(r.instruction_load_calls)) AS instruction_load_calls,
    if(sum(r.tasks) > 0, sum(r.instruction_load_calls) / sum(r.tasks), NULL) AS loads_per_task,
    toUInt64(sum(r.ignored_instruction_tasks)) AS ignored_instruction_tasks,
    toUInt64(sum(r.missed_context_tasks)) AS missed_context_tasks,
    toUInt64(sum(r.corrected_next_den)) AS corrected_next_den,
    ${rateOf("sum(r.ignored_instruction_tasks)", "sum(r.corrected_next_den)")} AS ignored_instruction_rate,
    ${rateOf("sum(r.missed_context_tasks)", "sum(r.corrected_next_den)")} AS missed_context_rate,
    toUInt64(sum(r.compaction_count)) AS compaction_count,
    count() OVER () AS total_rows
FROM ${DAILY_ANCHOR_ROLLUPS_TABLE} AS r FINAL
WHERE ${inCleanRollupWindow("r")}
GROUP BY r.project_bucket, r.bucket_class
HAVING tasks > 0 OR instruction_load_calls > 0
ORDER BY ignored_instruction_tasks DESC, instruction_load_calls DESC, tasks DESC
LIMIT 30`,
  },
  tools: {
    kpi: `SELECT r.harness AS harness,
    toUInt64(sum(r.tasks)) AS tasks,
    toUInt64(sum(r.tool_calls)) AS tool_calls,
    toUInt64(${EXPLICIT_OUTCOME_DEN}) AS explicit_outcome_calls,
    toUInt64(sum(r.failed_tool_calls)) AS failed_tool_calls,
    ${rateOf("sum(r.failed_tool_calls)", EXPLICIT_OUTCOME_DEN)} AS failure_rate,
    toUInt64(sum(r.error_burst_tasks)) AS error_burst_tasks,
    ${rateOf("sum(r.error_burst_tasks)", "sum(r.tasks)")} AS error_burst_rate,
    toUInt64(sum(r.edit_ping_pong_tasks)) AS edit_ping_pong_tasks,
    ${rateOf("sum(r.edit_ping_pong_tasks)", "sum(r.tasks)")} AS edit_ping_pong_rate,
    round(sum(r.failure_recovery_seconds), 1) AS failure_recovery_seconds,
    round(sum(r.failure_recovery_tokens), 1) AS failure_recovery_tokens,
    toUInt64(sum(r.env_failure_calls)) AS env_failure_calls,
    toUInt64(sum(r.env_failure_tasks)) AS env_failure_tasks,
    ${rateOf("sum(r.env_failure_calls)", EXPLICIT_OUTCOME_DEN)} AS env_failure_rate,
    ${rateOf("sum(r.env_failure_tasks)", "sum(r.tasks)")} AS env_failure_task_rate,
    toUInt64(sum(r.env_friction_next_tasks)) AS env_friction_next_tasks,
    toUInt64(sum(r.build_compile_errors)) AS build_compile_errors
FROM ${DAILY_ANCHOR_ROLLUPS_TABLE} AS r FINAL
WHERE ${inCleanRollupWindow("r")}
GROUP BY ROLLUP(r.harness)
ORDER BY harness`,
    daily: `SELECT toString(r.date) AS day,
    toUInt64(sum(r.tasks)) AS tasks,
    toUInt64(sum(r.tool_calls)) AS tool_calls,
    toUInt64(${EXPLICIT_OUTCOME_DEN}) AS explicit_outcome_calls,
    toUInt64(sum(r.failed_tool_calls)) AS failed_tool_calls,
    toUInt64(sum(r.env_failure_calls)) AS env_failure_calls,
    toUInt64(sum(r.build_compile_errors)) AS build_compile_errors,
    ${rateOf("sum(r.failed_tool_calls)", EXPLICIT_OUTCOME_DEN)} AS failure_rate,
    ${rateOf("sum(r.env_failure_calls)", EXPLICIT_OUTCOME_DEN)} AS env_failure_rate
FROM ${DAILY_ANCHOR_ROLLUPS_TABLE} AS r FINAL
WHERE ${inCleanRollupWindow("r")}
GROUP BY r.date
HAVING tool_calls > 0 OR tasks > 0
ORDER BY r.date ASC`,
    error_categories: `SELECT error_category,
    count() AS failures,
    uniqExactIf(task_id, task_id != '') AS tasks,
    ${shareOfTotal("count()")} AS share_rate,
    arrayStringConcat(arraySort(groupUniqArray(harness)), ', ') AS harnesses,
    toString(max(ts)) AS last_seen
FROM ${TOOL_CALLS_TABLE}
WHERE ${inCleanBucketWindow("ts")} AND outcome = 'failed' AND error_category != ''
GROUP BY error_category
ORDER BY failures DESC, ${orderRank(ERROR_CATEGORIES, "error_category")}`,
    error_clusters: `WITH
    raw_sigs AS (
        SELECT
            error_category,
            if(
                failure_signature_hash != '',
                toString(failure_signature_hash),
                lower(substringUTF8(trimBoth(failure_signature), 1, 64))
            ) AS cluster_key,
            any(substringUTF8(trimBoth(failure_signature), 1, 140)) AS representative,
            topK(1)(if(command_head != '', toString(command_head), toString(tool)))[1] AS top_command,
            arrayStringConcat(arraySort(groupUniqArray(harness)), ', ') AS harnesses,
            count() AS calls,
            uniqExactIf(task_id, task_id != '') AS tasks,
            toString(max(ts)) AS last_seen
        FROM ${TOOL_CALLS_TABLE}
        WHERE ${inCleanBucketWindow("ts")} AND outcome = 'failed' AND failure_signature != ''
        GROUP BY error_category, cluster_key
    )
SELECT
    cluster_key,
    error_category,
    representative,
    top_command,
    harnesses,
    calls,
    tasks,
    ${shareOfTotal("calls")} AS share_rate,
    last_seen
FROM raw_sigs
WHERE calls >= 2
ORDER BY calls DESC, cluster_key ASC
LIMIT 15`,
    by_tool: `SELECT harness, tool, mcp_server_name,
    count() AS calls, countIf(${EXPLICIT}) AS explicit,
    countIf(outcome = 'failed') AS failed,
    ${rateOf("failed", "explicit")} AS failure_rate,
    uniqExactIf(task_id, task_id != '' AND outcome = 'failed') AS failed_tasks,
    quantileExactIf(0.95)(duration_ms, duration_ms IS NOT NULL) AS p95_duration_ms,
    count() OVER () AS total_rows
FROM ${TOOL_CALLS_TABLE}
WHERE ${inCleanBucketWindow("ts")} AND NOT (mcp_server_name != '' OR startsWith(tool, 'mcp__') OR startsWith(tool, 'mcp:'))
GROUP BY harness, tool, mcp_server_name
ORDER BY failed DESC, calls DESC
LIMIT 30`,
    by_mcp_tool: `WITH
    mcp_raw AS (
        SELECT
            tc.harness AS harness,
            multiIf(
                tc.mcp_server_name != '', toString(tc.mcp_server_name),
                startsWith(tc.tool, 'mcp__'), arrayElement(splitByString('__', tc.tool), 2),
                startsWith(tc.tool, 'mcp:'), arrayElement(splitByChar(':', tc.tool), 2),
                tc.tool
            ) AS mcp_server_name,
            tc.tool AS tool,
            tc.outcome AS outcome,
            tc.task_id AS task_id,
            tc.duration_ms AS duration_ms
        FROM ${TOOL_CALLS_TABLE} AS tc
        WHERE tc.ts >= ${START} AND tc.ts < ${END} AND ${harnessFilter("tc.harness")} AND ${bucketScope("tc")}
            AND ${cleanSessionGuard("tc.harness", "coalesce(nullIf(tc.root_session_id, ''), tc.session_id)")}
            AND (tc.mcp_server_name != '' OR startsWith(tc.tool, 'mcp__') OR startsWith(tc.tool, 'mcp:'))
    ),
    per_tool AS (
        SELECT
            harness,
            mcp_server_name,
            tool,
            count() AS tool_calls,
            countIf(outcome = 'failed') AS tool_failed
        FROM mcp_raw
        GROUP BY harness, mcp_server_name, tool
    ),
    top_tools AS (
        SELECT
            harness,
            mcp_server_name,
            argMax(tool, (tool_failed, tool_calls, tool)) AS top_tool,
            uniqExact(tool) AS distinct_tools,
            arrayStringConcat(
                arraySlice(
                    arrayMap(
                        x -> concat(x.3, ' (', toString(x.1), '/', toString(x.2), ')'),
                        arrayReverseSort(groupArray((tool_failed, tool_calls, tool)))
                    ),
                    1,
                    5
                ),
                ', '
            ) AS tool_breakdown
        FROM per_tool
        GROUP BY harness, mcp_server_name
    )
SELECT
    r.harness AS harness,
    r.mcp_server_name AS mcp_server_name,
    coalesce(t.top_tool, '') AS tool,
    coalesce(t.distinct_tools, toUInt64(0)) AS distinct_tools,
    coalesce(t.tool_breakdown, '') AS tool_breakdown,
    count() AS calls,
    countIf(r.outcome IN ('succeeded', 'failed', 'aborted')) AS explicit,
    countIf(r.outcome = 'failed') AS failed,
    ${rateOf("failed", "explicit")} AS failure_rate,
    uniqExactIf(r.task_id, r.task_id != '' AND r.outcome = 'failed') AS failed_tasks,
    quantileExactIf(0.95)(r.duration_ms, r.duration_ms IS NOT NULL) AS p95_duration_ms,
    count() OVER () AS total_rows
FROM mcp_raw AS r
LEFT JOIN top_tools AS t ON t.harness = r.harness AND t.mcp_server_name = r.mcp_server_name
GROUP BY r.harness, r.mcp_server_name, t.top_tool, t.distinct_tools, t.tool_breakdown
ORDER BY failed DESC, calls DESC, r.mcp_server_name ASC
LIMIT 30`,
    signatures: `SELECT harness, tool, argMax(mcp_server_name, (ts, session_id)) AS mcp_server_name,
    topK(1)(error_category)[1] AS error_category,
    argMax(failure_signature, (ts, session_id)) AS signature,
    count() AS occurrences,
    uniqExactIf(task_id, task_id != '') AS tasks, uniqExact(session_id) AS sessions,
    toString(max(ts)) AS last_seen, argMax(session_id, (ts, session_id)) AS example_session,
    if(failure_signature_hash != '', failure_signature_hash, failure_signature) AS signature_key,
    count() OVER () AS total_rows
FROM ${TOOL_CALLS_TABLE}
WHERE ${inCleanBucketWindow("ts")} AND outcome = 'failed' AND failure_signature != ''
GROUP BY harness, tool, signature_key
ORDER BY occurrences DESC
LIMIT 30`,
    repeated_calls: `WITH
    ordered AS (
        SELECT harness, session_id, task_id, ts, tool, command_head, command_sub, arguments_hash, outcome,
            if(arguments_hash != '', concat(tool, char(0), arguments_hash), '') AS call_key,
            lagInFrame(call_key, 1, '') OVER (
                PARTITION BY harness, task_id ORDER BY ts ROWS BETWEEN 1 PRECEDING AND CURRENT ROW
            ) AS previous
        FROM ${TOOL_CALLS_TABLE} WHERE ${inCleanBucketWindow("ts")} AND task_id != '' AND ${NOT_POLLING}
    ),
    runs AS (
        SELECT *, sum(toUInt32(call_key = '' OR call_key != previous)) OVER (
            PARTITION BY harness, task_id ORDER BY ts ROWS BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW
        ) AS run
        FROM ordered
    ),
    sized AS (
        SELECT *, count() OVER (PARTITION BY harness, task_id, run) AS run_length
        FROM runs
        WHERE arguments_hash != ''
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
    FROM sized GROUP BY harness, task_id, tool, arguments_hash HAVING longest_run >= 2
    ORDER BY failed DESC, longest_run DESC, attempts DESC LIMIT 25
) AS g
ORDER BY failed DESC, longest_run DESC, attempts DESC`,
    env_by_host: `WITH
    tool_env AS (
        SELECT
            if(host_name = '', 'unknown', toString(host_name)) AS host_name,
            project_bucket,
            bucket_class,
            count() AS tool_calls, countIf(outcome IN ('succeeded', 'failed', 'aborted')) AS explicit_outcome_calls,
            countIf(outcome = 'failed' AND error_category IN ('env_missing', 'permission_sandbox', 'path_not_found', 'timeout_oom')) AS env_failures,
            countIf(outcome = 'failed' AND error_category = 'permission_sandbox') AS permission_sandbox,
            countIf(outcome = 'failed' AND error_category = 'env_missing') AS env_missing,
            countIf(outcome = 'failed' AND error_category = 'path_not_found') AS path_not_found,
            countIf(outcome = 'failed' AND error_category = 'timeout_oom') AS timeout_oom,
            countIf(outcome = 'failed' AND error_category = 'build_compile') AS build_compile
        FROM ${TOOL_CALLS_TABLE}
        WHERE ${inCleanBucketWindow("ts")}
        GROUP BY host_name, project_bucket, bucket_class
    ),
    sandbox_by_host AS (
        SELECT
            if(u.host_name = '', 'unknown', toString(u.host_name)) AS host_name,
            toLowCardinality(if(sb.pb != '', toString(sb.pb), 'unattributed')) AS project_bucket,
            toLowCardinality(if(sb.pb != '', toString(sb.bc), 'unattributed')) AS bucket_class,
            count() AS sandbox_outcomes,
            countIf(u.detail = 'denied') AS sandbox_denied
        FROM ${USER_SIGNALS_TABLE} AS u
        LEFT JOIN (
            SELECT td.harness AS harness, td.session_id AS session_id,
                argMax(td.project_bucket, td.start_ts) AS pb,
                argMax(td.bucket_class, td.start_ts) AS bc
            FROM ${TASK_DIAGNOSTICS_TABLE} AS td
            WHERE ${harnessFilter("td.harness")} AND ${cleanInteractiveScope("td")} AND td.session_id != '' AND td.start_ts < ${END}
            GROUP BY td.harness, td.session_id
        ) AS sb ON sb.harness = u.harness AND sb.session_id = u.session_id
        WHERE u.ts >= ${START} AND u.ts < ${END} AND ${harnessFilter("u.harness")} AND ${cleanSessionGuard("u.harness", "u.session_id")}
            AND u.signal = 'sandbox_outcome'
        GROUP BY host_name, project_bucket, bucket_class
        HAVING ${bucketScope()}
    )
SELECT
    t.host_name AS host_name,
    t.project_bucket AS project_bucket,
    t.bucket_class AS bucket_class,
    t.tool_calls AS tool_calls,
    t.env_failures AS env_failures,
    ${rateOf("t.env_failures", "t.explicit_outcome_calls")} AS env_failure_rate,
    t.permission_sandbox AS permission_sandbox,
    t.env_missing AS env_missing,
    t.path_not_found AS path_not_found,
    t.timeout_oom AS timeout_oom,
    t.build_compile AS build_compile,
    coalesce(s.sandbox_outcomes, 0) AS host_sandbox_outcomes,
    coalesce(s.sandbox_denied, 0) AS host_sandbox_denied,
    count() OVER () AS total_rows
FROM tool_env AS t
LEFT JOIN sandbox_by_host AS s
    ON s.host_name = t.host_name
    AND s.project_bucket = t.project_bucket
    AND s.bucket_class = t.bucket_class
WHERE t.env_failures > 0 OR t.build_compile > 0 OR coalesce(s.sandbox_denied, 0) > 0
ORDER BY t.env_failures DESC, t.build_compile DESC, t.tool_calls DESC
LIMIT 30`,
    mcp_connections: `WITH
    raw AS (
        SELECT harness,
            coalesce(nullIf(attrs_string['session.id'], ''), nullIf(attrs_string['conversation.id'], ''), nullIf(attrs_string['gen_ai.conversation.id'], ''), attrs_string['thread.id']) AS session_id,
            coalesce(nullIf(attrs_string['mcp_server.name'], ''), nullIf(attrs_string['server_name'], ''), nullIf(attrs_string['name'], ''), concat(coalesce(nullIf(attrs_string['transport_type'], ''), 'unknown'), ' / ', coalesce(nullIf(attrs_string['server_scope'], ''), 'default'))) AS server_name,
            coalesce(nullIf(attrs_string['transport_type'], ''), 'unknown') AS transport_type,
            coalesce(nullIf(attrs_string['server_scope'], ''), 'unknown') AS server_scope,
            coalesce(nullIf(attrs_string['status'], ''), 'unknown') AS status,
            attrs_string['error_code'] AS error_code,
            if(mapContains(attrs_number, 'duration_ms'), toNullable(greatest(0.0, attrs_number['duration_ms'])), toFloat64OrNull(attrs_string['duration_ms'])) AS duration_ms,
            ts
        FROM (
            SELECT raw_l.harness AS harness, argMax(raw_l.ts, raw_l.loaded_at) AS ts, argMax(raw_l.attrs_string, raw_l.loaded_at) AS attrs_string, argMax(raw_l.attrs_number, raw_l.loaded_at) AS attrs_number
            FROM introspection.logs AS raw_l
            WHERE raw_l.ts >= ${START} AND raw_l.ts < ${END} AND ${harnessFilter("raw_l.harness")} AND raw_l.event_name = 'mcp_server_connection'
            GROUP BY raw_l.harness, raw_l.log_id
        )
    )
SELECT r.harness AS harness, r.server_name AS server_name, r.transport_type AS transport_type, r.server_scope AS server_scope,
    count() AS events,
    countIf(lower(r.status) IN ('failed', 'error', 'disconnected', 'timeout') OR r.error_code != '') AS failed,
    ${rateOf("failed", "events")} AS failure_rate,
    quantileExactIf(0.5)(r.duration_ms, r.duration_ms IS NOT NULL) AS p50_duration_ms,
    quantileExactIf(0.95)(r.duration_ms, r.duration_ms IS NOT NULL) AS p95_duration_ms,
    argMaxIf(r.error_code, r.ts, r.error_code != '') AS last_error_code,
    toString(max(r.ts)) AS last_seen,
    count() OVER () AS total_rows
FROM raw AS r
WHERE ${cleanSessionGuard("r.harness", "r.session_id")} AND (${BUCKET_UNSET} OR (r.harness, r.session_id) IN (SELECT harness, session_id FROM introspection.session_buckets_cache WHERE NOT ${BUCKET_UNSET} AND ${bucketScope()}))
GROUP BY r.harness, r.server_name, r.transport_type, r.server_scope
ORDER BY failed DESC, events DESC, r.server_name ASC
LIMIT 30`,
  },
  models: {
    kpi: `WITH ${cleanInteractiveScope("r")} AS in_clean_scope
SELECT r.harness AS harness,
    toUInt64(sumIf(r.tasks, in_clean_scope)) AS tasks,
    toUInt64(sumIf(r.errored_tasks, in_clean_scope)) AS errored_tasks,
    ${rateOf("sumIf(r.errored_tasks, in_clean_scope)", "sumIf(r.tasks, in_clean_scope)")} AS errored_rate,
    toUInt64(sum(r.structural_clean_tasks)) AS structural_clean_tasks,
    toUInt64(sum(r.tasks)) AS structural_tasks,
    ${rateOf("sum(r.structural_clean_tasks)", "sum(r.tasks)")} AS structural_clean_rate,
    toUInt64(sumIf(r.delegated_tasks, in_clean_scope)) AS delegated_tasks,
    ${rateOf("sumIf(r.delegated_tasks, in_clean_scope)", "sumIf(r.tasks, in_clean_scope)")} AS delegated_task_share_rate,
    toUInt64(sumIf(r.delegated_errored_tasks, in_clean_scope)) AS delegated_errored_tasks,
    ${rateOf("sumIf(r.delegated_errored_tasks, in_clean_scope)", "sumIf(r.delegated_tasks, in_clean_scope)")} AS delegated_error_rate,
    toUInt64(sumIf(r.delegations, in_clean_scope)) AS delegations,
    toUInt64(sumIf(r.input_tokens + r.output_tokens, in_clean_scope)) AS total_tokens,
    toUInt64(sumIf(r.subagent_tokens, in_clean_scope)) AS subagent_tokens,
    ${rateOf("sumIf(r.subagent_tokens, in_clean_scope)", "sumIf(r.input_tokens + r.output_tokens, in_clean_scope)")} AS subagent_token_share,
    toUInt64(sumIf(r.reasoning_tokens, in_clean_scope)) AS reasoning_tokens,
    toUInt64(sumIf(r.model_steps, in_clean_scope)) AS model_steps,
    if(sumIf(r.tasks, in_clean_scope) > 0, sumIf(r.duration_seconds, in_clean_scope) / sumIf(r.tasks, in_clean_scope), NULL) AS avg_duration_seconds
FROM ${DAILY_ANCHOR_ROLLUPS_TABLE} AS r FINAL
WHERE ${inRollupWindow("r")}
GROUP BY ROLLUP(r.harness)
ORDER BY harness`,
    daily: `WITH ${cleanInteractiveScope("r")} AS in_clean_scope
SELECT toString(r.date) AS day,
    toUInt64(sumIf(r.tasks, in_clean_scope)) AS tasks,
    toUInt64(sumIf(r.errored_tasks, in_clean_scope)) AS errored_tasks,
    toUInt64(sum(r.structural_clean_tasks)) AS structural_clean_tasks,
    toUInt64(sum(r.tasks)) AS structural_tasks,
    ${rateOf("sumIf(r.errored_tasks, in_clean_scope)", "sumIf(r.tasks, in_clean_scope)")} AS errored_rate,
    ${rateOf("sum(r.structural_clean_tasks)", "sum(r.tasks)")} AS structural_clean_rate,
    toUInt64(sumIf(r.delegated_tasks, in_clean_scope)) AS delegated_tasks,
    toUInt64(sumIf(r.delegated_errored_tasks, in_clean_scope)) AS delegated_errored_tasks,
    ${rateOf("sumIf(r.delegated_errored_tasks, in_clean_scope)", "sumIf(r.delegated_tasks, in_clean_scope)")} AS delegated_error_rate,
    toUInt64(sumIf(r.reasoning_tokens, in_clean_scope)) AS reasoning_tokens
FROM ${DAILY_ANCHOR_ROLLUPS_TABLE} AS r FINAL
WHERE ${inRollupWindow("r")}
GROUP BY r.date
HAVING structural_tasks > 0
ORDER BY r.date ASC`,
    by_model_effort: `WITH ${cleanInteractiveScope("r")} AS in_clean_scope
SELECT r.harness AS harness, if(r.model = '', 'unknown', r.model) AS model, r.effort AS effort,
    if(r.service_tier IN ('', 'normal'), 'standard', toString(r.service_tier)) AS service_tier,
    toUInt64(sumIf(r.tasks, in_clean_scope)) AS tasks,
    toUInt64(sum(r.structural_clean_tasks)) AS structural_clean_tasks,
    toUInt64(sum(r.tasks)) AS structural_tasks,
    ${rateOf("sum(r.structural_clean_tasks)", "sum(r.tasks)")} AS structural_clean_rate,
    toUInt64(sumIf(r.errored_tasks, in_clean_scope)) AS errored_tasks,
    ${rateOf("sumIf(r.errored_tasks, in_clean_scope)", "sumIf(r.tasks, in_clean_scope)")} AS errored_rate,
    if(sumIf(r.tasks, in_clean_scope) > 0, sumIf(r.duration_seconds, in_clean_scope) / sumIf(r.tasks, in_clean_scope), NULL) AS duration_per_task,
    toUInt64(sumIf(r.input_tokens + r.output_tokens, in_clean_scope)) AS total_tokens,
    if(sumIf(r.tasks, in_clean_scope) > 0, toFloat64(sumIf(r.input_tokens + r.output_tokens, in_clean_scope)) / toFloat64(sumIf(r.tasks, in_clean_scope)), NULL) AS tokens_per_task,
    toUInt64(sumIf(r.reasoning_tokens, in_clean_scope)) AS reasoning_tokens,
    toUInt64(sumIf(r.model_steps, in_clean_scope)) AS model_steps,
    count() OVER () AS total_rows
FROM ${DAILY_ANCHOR_ROLLUPS_TABLE} AS r FINAL
WHERE ${inRollupWindow("r")}
GROUP BY r.harness, model, r.effort, service_tier
HAVING structural_tasks > 0 OR total_tokens > 0
ORDER BY tasks DESC, structural_tasks DESC, total_tokens DESC, harness, model, ${EFFORT_RANK}, effort
LIMIT 200`,
    provider_latency: `WITH
    (duration_seconds IS NOT NULL AND duration_seconds >= 0.1 AND output_tokens IS NOT NULL) AS timed,
    (duration_seconds IS NOT NULL AND duration_seconds >= 0.1 AND output_tokens IS NOT NULL AND output_tokens >= 50) AS qualified,
    (duration_seconds IS NOT NULL AND duration_seconds >= 0.1 AND ttft_seconds IS NOT NULL AND (duration_seconds - ttft_seconds) >= 0.1 AND output_tokens IS NOT NULL AND output_tokens >= 50) AS gen_qualified
SELECT model, count() AS calls,
    countIf(outcome != 'cancelled') AS rated_calls,
    countIf(outcome = 'failed') AS failed,
    ${rateOf("failed", "rated_calls")} AS error_rate,
    countIf(stream_disconnect = 1) AS disconnects,
    countIf(response_model != '' AND response_model != model) AS mismatched_response_model,
    quantileExactIf(0.5)(ttft_seconds, ttft_seconds IS NOT NULL AND ttft_seconds > 0) AS ttft_p50,
    quantileExactIf(0.95)(ttft_seconds, ttft_seconds IS NOT NULL AND ttft_seconds > 0) AS ttft_p95,
    quantileExactIf(0.5)(duration_seconds, duration_seconds IS NOT NULL AND duration_seconds >= 0.1) AS p50,
    quantileExactIf(0.95)(duration_seconds, duration_seconds IS NOT NULL AND duration_seconds >= 0.1) AS p95,
    countIf(timed) AS timed_calls,
    countIf(qualified) AS rate_calls,
    countIf(gen_qualified) AS gen_calls,
    toUInt8(timed_calls >= 5) AS enough_calls,
    toUInt8(rate_calls >= 5) AS enough_rate_calls,
    toUInt8(gen_calls >= 5) AS enough_gen_calls,
    if(rate_calls >= 5, sumIf(output_tokens, qualified) / nullIf(sumIf(duration_seconds, qualified), 0), NULL) AS output_rate,
    if(rate_calls >= 5, quantileExactIf(0.5)(output_tokens / duration_seconds, qualified), NULL) AS output_rate_p50,
    if(rate_calls >= 5, quantileExactIf(0.1)(output_tokens / duration_seconds, qualified), NULL) AS output_rate_p10,
    if(gen_calls >= 5, quantileExactIf(0.5)(output_tokens / (duration_seconds - ttft_seconds), gen_qualified), NULL) AS tps_p50,
    count() OVER () AS total_rows
FROM ${MODEL_CALLS_TABLE}
WHERE ${inSessionWindow(MODEL_CALLS_TABLE)} AND model != ''
GROUP BY model
ORDER BY calls DESC
LIMIT 30`,
    provider_errors: `SELECT harness, model, error_class, count() AS n,
    toString(max(ts)) AS last_seen, count() OVER () AS total_rows
FROM ${MODEL_CALLS_TABLE}
WHERE ${inSessionWindow(MODEL_CALLS_TABLE)} AND outcome = 'failed'
GROUP BY harness, model, error_class
ORDER BY n DESC
LIMIT 25`,
    provider_retries: `SELECT harness, model, kind,
    count() AS events,
    quantileExactIf(0.5)(duration_seconds, duration_seconds IS NOT NULL) AS p50_seconds,
    quantileExactIf(0.95)(duration_seconds, duration_seconds IS NOT NULL) AS p95_seconds,
    toString(max(ts)) AS last_seen,
    count() OVER () AS total_rows
FROM ${MODEL_CALL_ATTEMPTS_TABLE}
WHERE ${inSessionWindow(MODEL_CALL_ATTEMPTS_TABLE)}
GROUP BY harness, model, kind
ORDER BY events DESC, harness, model, kind
LIMIT 30`,
    model_drift: `WITH
    windowed AS (
        SELECT
            r.harness AS harness,
            r.model AS model,
            toUInt64(sumIf(r.tasks, r.date >= toDate(${END} - INTERVAL 1 SECOND) - INTERVAL 13 DAY)) AS recent_tasks,
            toUInt64(sumIf(r.tasks, r.date < toDate(${END} - INTERVAL 1 SECOND) - INTERVAL 13 DAY)) AS prior_tasks,
            toUInt64(sumIf(r.errored_tasks, r.date >= toDate(${END} - INTERVAL 1 SECOND) - INTERVAL 13 DAY)) AS recent_errored,
            toUInt64(sumIf(r.errored_tasks, r.date < toDate(${END} - INTERVAL 1 SECOND) - INTERVAL 13 DAY)) AS prior_errored,
            toUInt64(sumIf(r.failed_tool_calls, r.date >= toDate(${END} - INTERVAL 1 SECOND) - INTERVAL 13 DAY)) AS recent_failed_tools,
            toUInt64(sumIf(r.failed_tool_calls, r.date < toDate(${END} - INTERVAL 1 SECOND) - INTERVAL 13 DAY)) AS prior_failed_tools,
            toUInt64(sumIf(if(r.explicit_outcome_calls > 0 OR r.policy_blocked_calls > 0, r.explicit_outcome_calls, r.tool_calls), r.date >= toDate(${END} - INTERVAL 1 SECOND) - INTERVAL 13 DAY)) AS recent_explicit_calls,
            toUInt64(sumIf(if(r.explicit_outcome_calls > 0 OR r.policy_blocked_calls > 0, r.explicit_outcome_calls, r.tool_calls), r.date < toDate(${END} - INTERVAL 1 SECOND) - INTERVAL 13 DAY)) AS prior_explicit_calls
        FROM ${DAILY_ANCHOR_ROLLUPS_TABLE} AS r FINAL
        WHERE r.date >= toDate(${END} - INTERVAL 1 SECOND) - INTERVAL 55 DAY
            AND r.date <= toDate(${END} - INTERVAL 1 SECOND)
            AND ${harnessFilter("r.harness")}
            AND ${bucketScope("r")}
            AND ${cleanInteractiveScope("r")}
            AND r.model != ''
        GROUP BY r.harness, r.model
    )
SELECT
    harness,
    model,
    recent_tasks,
    prior_tasks,
    ${rateOf("recent_errored", "recent_tasks")} AS recent_error_rate,
    ${rateOf("prior_errored", "prior_tasks")} AS prior_error_rate,
    ${rateOf("recent_failed_tools", "recent_explicit_calls")} AS recent_tool_fail_rate,
    ${rateOf("prior_failed_tools", "prior_explicit_calls")} AS prior_tool_fail_rate,
    toUInt8(
        recent_tasks >= 20 AND prior_tasks >= 20 AND (
            (recent_error_rate IS NOT NULL AND prior_error_rate IS NOT NULL AND recent_error_rate >= prior_error_rate + 3.0 AND recent_error_rate >= prior_error_rate * 1.5)
            OR (recent_tool_fail_rate IS NOT NULL AND prior_tool_fail_rate IS NOT NULL AND recent_tool_fail_rate >= prior_tool_fail_rate + 3.0 AND recent_tool_fail_rate >= prior_tool_fail_rate * 1.5)
        )
    ) AS drift_alert
FROM windowed
WHERE recent_tasks >= 10 AND prior_tasks >= 10
ORDER BY drift_alert DESC, (coalesce(recent_error_rate, 0) - coalesce(prior_error_rate, 0)) DESC, recent_tasks DESC
LIMIT 20`,
    delegation_summary: `SELECT harness, project_bucket, bucket_class,
    uniqExact(root_session_id) AS sessions,
    toUInt64(count()) AS delegation_calls,
    toUInt8(max(depth)) AS max_depth,
    uniqExactIf(child_id, child_id != '') AS child_sessions,
    count() OVER () AS total_rows
FROM ${DELEGATION_EVENTS_TABLE}
WHERE ts >= ${START} AND ts < ${END} AND ${HARNESS_FILTER} AND ${bucketScope()}
    AND ${cleanSessionGuard("harness", "root_session_id")}
    AND (harness != 'claude-code' OR root_session_id IN (
        SELECT DISTINCT session_id FROM ${TASK_DIAGNOSTICS_TABLE}
        WHERE harness = 'claude-code' AND is_subagent = 0 AND session_id != ''
    ))
GROUP BY harness, project_bucket, bucket_class
ORDER BY delegation_calls DESC, child_sessions DESC
LIMIT 30`,
    probe_summary: `SELECT p.harness AS harness,
    if(p.model != '', p.model, p.response_model) AS model,
    count() AS runs,
    toUInt64(countIf(NOT ${probeExecError("p")})) AS completed_runs,
    toUInt64(countIf(${probeExecError("p")})) AS exec_errors,
    toUInt64(countIf(NOT ${probeExecError("p")} AND p.passed = 1)) AS passed,
    toUInt64(countIf(NOT ${probeExecError("p")} AND p.passed = 0)) AS failed,
    ${rateOf(`countIf(NOT ${probeExecError("p")} AND p.passed = 1)`, `countIf(NOT ${probeExecError("p")})`)} AS pass_rate,
    if(countIf(NOT ${probeExecError("p")}) > 0, round(avgIf(p.score, NOT ${probeExecError("p")}), 4), NULL) AS avg_score,
    ${rateOf(`countIf(NOT ${probeExecError("p")} AND p.proactive_passed = 1)`, `countIf(NOT ${probeExecError("p")})`)} AS proactive_pass_rate,
    toString(max(p.ts)) AS last_run_at
FROM ${PROBE_RUNS_TABLE} AS p FINAL
WHERE p.ts >= ${START} AND p.ts < ${END} AND ${harnessFilter("p.harness")}
GROUP BY p.harness, model
ORDER BY last_run_at DESC, harness, model
LIMIT 30`,
  },
  context: {
    kpi: `SELECT r.harness AS harness,
    toUInt64(sum(r.tasks)) AS tasks,
    toUInt64(sum(r.input_tokens)) AS input_tokens,
    toUInt64(sum(r.cached_input)) AS cached_input,
    toUInt64(greatest(0, toInt64(sum(r.input_tokens)) - toInt64(sum(r.cached_input)))) AS uncached_input,
    toUInt64(sum(r.cache_creation_input)) AS cache_creation_input,
    toUInt64(sum(r.cache_write_observed_tasks)) AS cache_write_observed_tasks,
    ${rateOf("sum(r.cached_input)", "sum(r.input_tokens)")} AS cache_hit_rate,
    toUInt64(sum(r.cache_cliff_tasks)) AS cache_cliff_tasks,
    ${rateOf("sum(r.cache_cliff_tasks)", "sum(r.tasks)")} AS cache_cliff_rate,
    round(sum(r.cache_creation_5m_tokens), 1) AS cache_creation_5m_tokens,
    round(sum(r.cache_creation_1h_tokens), 1) AS cache_creation_1h_tokens,
    ${COMPACTION_ROLLUP_COLS},
    toUInt64(sum(r.duplicate_exact_rereads)) AS duplicate_exact_rereads
FROM ${DAILY_ANCHOR_ROLLUPS_TABLE} AS r FINAL
WHERE ${inCleanRollupWindow("r")}
GROUP BY ROLLUP(r.harness)
ORDER BY harness`,
    daily: `SELECT toString(r.date) AS day,
    toUInt64(sum(r.tasks)) AS tasks,
    toUInt64(sum(r.input_tokens)) AS input_tokens,
    toUInt64(sum(r.cached_input)) AS cached_input,
    toUInt64(greatest(0, toInt64(sum(r.input_tokens)) - toInt64(sum(r.cached_input)))) AS uncached_input,
    toUInt64(sum(r.cache_creation_input)) AS cache_creation_input,
    toUInt64(sum(r.cache_write_observed_tasks)) AS cache_write_observed_tasks,
    round(sum(r.cache_creation_5m_tokens), 1) AS cache_creation_5m_tokens,
    round(sum(r.cache_creation_1h_tokens), 1) AS cache_creation_1h_tokens,
    ${rateOf("sum(r.cached_input)", "sum(r.input_tokens)")} AS cache_hit_rate,
    toUInt64(sum(r.cache_cliff_tasks)) AS cache_cliff_tasks,
    ${rateOf("sum(r.cache_cliff_tasks)", "sum(r.tasks)")} AS cache_cliff_rate,
    ${COMPACTION_ROLLUP_COLS},
    toUInt64(sum(r.duplicate_exact_rereads)) AS duplicate_exact_rereads
FROM ${DAILY_ANCHOR_ROLLUPS_TABLE} AS r FINAL
WHERE ${inCleanRollupWindow("r")}
GROUP BY r.date
HAVING input_tokens > 0 OR tasks > 0
ORDER BY r.date ASC`,
    by_model: `SELECT r.harness AS harness,
    if(r.model = '', '(unattributed)', toString(r.model)) AS model,
    toUInt64(sum(r.tasks)) AS tasks,
    toUInt64(sum(r.input_tokens)) AS input_tokens,
    toUInt64(sum(r.cached_input)) AS cached_input,
    toUInt64(greatest(0, toInt64(sum(r.input_tokens)) - toInt64(sum(r.cached_input)))) AS uncached_input,
    ${rateOf("sum(r.cached_input)", "sum(r.input_tokens)")} AS cache_hit_rate,
    toUInt64(sum(r.cache_creation_input)) AS cache_creation_input,
    toUInt64(sum(r.cache_write_observed_tasks)) AS cache_write_observed_tasks,
    round(sum(r.cache_creation_5m_tokens), 1) AS cache_creation_5m_tokens,
    round(sum(r.cache_creation_1h_tokens), 1) AS cache_creation_1h_tokens,
    toUInt64(sum(r.cache_cliff_tasks)) AS cache_cliff_tasks,
    ${rateOf("sum(r.cache_cliff_tasks)", "sum(r.tasks)")} AS cache_cliff_rate,
    ${COMPACTION_ROLLUP_COLS},
    toUInt64(sum(r.duplicate_exact_rereads)) AS duplicate_exact_rereads,
    count() OVER () AS total_rows
FROM ${DAILY_ANCHOR_ROLLUPS_TABLE} AS r FINAL
WHERE ${inCleanRollupWindow("r")}
GROUP BY r.harness, model
HAVING input_tokens > 0 OR tasks > 0
ORDER BY input_tokens DESC, tasks DESC
LIMIT 40`,
    uncached_sessions: `WITH top_sessions AS (
    SELECT harness, session_id,
        arrayStringConcat(arraySort(groupUniqArray(model)), ', ') AS models,
        count() AS operations, sum(input_tokens) AS input, sum(cached_input) AS cached,
        sum(coalesce(cache_creation_input, 0)) AS creation, sum(output_tokens) AS output,
        input - cached AS uncached,
        ${rateOf("cached", "input")} AS cache_rate,
        toString(min(ts)) AS first_seen, toString(max(ts)) AS last_seen
    FROM ${USAGE_EVENTS_TABLE}
    WHERE ${inSessionWindow(USAGE_EVENTS_TABLE)}
    GROUP BY harness, session_id
    ORDER BY uncached DESC
    LIMIT 20
),
session_meta AS (
    SELECT harness, session_id,
        argMax(project_bucket, start_ts) AS project_bucket,
        toUInt64(countIf(cache_cliff = 1)) AS cache_cliffs
    FROM ${TASK_DIAGNOSTICS_TABLE} FINAL
    WHERE ${inWindow("start_ts")} AND ${bucketScope()} AND ${cleanInteractiveScope()} AND is_subagent = 0 AND session_id != ''
    GROUP BY harness, session_id
)
SELECT s.harness AS harness, s.session_id AS session_id,
    coalesce(m.project_bucket, '') AS project_bucket,
    toUInt64(coalesce(m.cache_cliffs, 0)) AS cache_cliffs,
    s.models AS models, s.operations AS operations,
    s.input AS input, s.cached AS cached, s.creation AS creation,
    s.output AS output, s.uncached AS uncached, s.cache_rate AS cache_rate,
    s.first_seen AS first_seen, s.last_seen AS last_seen
FROM top_sessions AS s
LEFT JOIN session_meta AS m ON m.harness = s.harness AND m.session_id = s.session_id
ORDER BY s.uncached DESC`,
  },
  friction: {
    kpi: `SELECT r.harness AS harness,
    toUInt64(sum(r.tasks)) AS tasks,
    toUInt64(sum(r.structural_clean_tasks)) AS structural_clean_tasks,
    ${rateOf("sum(r.structural_clean_tasks)", "sum(r.tasks)")} AS structural_clean_rate,
    toUInt64(sum(r.interrupted_tasks)) AS interrupted_tasks,
    toUInt64(${INTERRUPT_OBSERVED_DEN}) AS interrupt_observed_tasks,
    ${rateOf("sum(r.interrupted_tasks)", INTERRUPT_OBSERVED_DEN)} AS interrupted_rate,
    toUInt64(sum(r.steered_tasks)) AS steered_tasks,
    toUInt64(${STEER_OBSERVED_DEN}) AS steer_observed_tasks,
    ${rateOf("sum(r.steered_tasks)", STEER_OBSERVED_DEN)} AS steered_rate,
    toUInt64(sum(r.ended_on_failed_tool_tasks)) AS ended_on_failed_tool_tasks,
    ${rateOf("sum(r.ended_on_failed_tool_tasks)", "sum(r.tasks)")} AS ended_on_failed_tool_rate,
    toUInt64(sum(r.labelled_tasks)) AS labelled_tasks,
    toUInt64(sum(r.v2_labelled_tasks)) AS v2_labelled_tasks,
    toUInt64(sum(r.v2_followup_labelled_tasks)) AS v2_followup_labelled_tasks,
    toUInt64(sum(r.v2_followup_corrected_tasks)) AS v2_followup_corrected_tasks,
    toUInt64(sum(r.corrected_next_tasks)) AS corrected_next_tasks,
    toUInt64(sum(r.corrected_next_den)) AS corrected_next_den,
    ${rateOf("sum(r.corrected_next_tasks)", "sum(r.corrected_next_den)")} AS correction_rate,
    toUInt64(sum(r.assistant_friction_next_tasks)) AS assistant_friction_next_tasks,
    toUInt64(${ASSISTANT_CORRECTION_NUM_INT}) AS assistant_correction_next_tasks,
    toUInt64(${ASSISTANT_CORRECTION_DEN_INT}) AS assistant_correction_den,
    ${rateOf(ASSISTANT_CORRECTION_NUM, ASSISTANT_CORRECTION_DEN)} AS assistant_correction_rate,
    toUInt64(sum(r.env_friction_next_tasks)) AS env_friction_next_tasks,
    ${rateOf("sum(r.env_friction_next_tasks)", "sum(r.corrected_next_den)")} AS env_friction_rate,
    toUInt64(sum(r.proactive_gap_next_tasks)) AS proactive_gap_next_tasks,
    toUInt64(sum(r.proactive_gap_next_den)) AS proactive_gap_next_den,
    ${rateOf("sum(r.proactive_gap_next_tasks)", "sum(r.proactive_gap_next_den)")} AS proactive_gap_rate,
    toUInt64(sum(r.frustrated_next_tasks)) AS frustrated_next_tasks,
    ${rateOf("sum(r.frustrated_next_tasks)", "sum(r.corrected_next_den)")} AS frustrated_rate
FROM ${DAILY_ANCHOR_ROLLUPS_TABLE} AS r FINAL
WHERE ${inCleanRollupWindow("r")}
GROUP BY ROLLUP(r.harness)
ORDER BY harness`,
    daily: `SELECT toString(r.date) AS day,
    toUInt64(sum(r.tasks)) AS tasks,
    toUInt64(sum(r.corrected_next_tasks)) AS corrected_next_tasks,
    toUInt64(sum(r.corrected_next_den)) AS corrected_next_den,
    toUInt64(sum(r.v2_followup_labelled_tasks)) AS v2_followup_labelled_tasks,
    toUInt64(sum(r.v2_followup_corrected_tasks)) AS v2_followup_corrected_tasks,
    toUInt64(sum(r.assistant_friction_next_tasks)) AS assistant_friction_next_tasks,
    toUInt64(${ASSISTANT_CORRECTION_NUM_INT}) AS assistant_correction_next_tasks,
    toUInt64(${ASSISTANT_CORRECTION_DEN_INT}) AS assistant_correction_den,
    ${rateOf(ASSISTANT_CORRECTION_NUM, ASSISTANT_CORRECTION_DEN)} AS assistant_correction_rate,
    ${rateOf("sum(r.corrected_next_tasks)", "sum(r.corrected_next_den)")} AS correction_rate,
    toUInt64(sum(r.interrupted_tasks)) AS interrupted_tasks,
    toUInt64(${INTERRUPT_OBSERVED_DEN}) AS interrupt_observed_tasks,
    toUInt64(sum(r.steered_tasks)) AS steered_tasks,
    toUInt64(${STEER_OBSERVED_DEN}) AS steer_observed_tasks,
    toUInt64(sum(r.ended_on_failed_tool_tasks)) AS ended_on_failed_tool_tasks,
    toUInt64(sum(r.frustrated_next_tasks)) AS frustrated_next_tasks
FROM ${DAILY_ANCHOR_ROLLUPS_TABLE} AS r FINAL
WHERE ${inCleanRollupWindow("r")}
GROUP BY r.date
HAVING tasks > 0
ORDER BY r.date ASC`,
    regimes: `SELECT behavioral_regime, outcome_state,
    count() AS tasks,
    ${shareOfTotal("count()")} AS share_rate,
    countIf(${NEXT_PROMPT} AND corrected_next = 1) AS corrected_n,
    countIf(${NEXT_PROMPT} AND corrected_next IS NOT NULL) AS corrected_den,
    ${rateOf(`countIf(${NEXT_PROMPT} AND corrected_next = 1)`, `countIf(${NEXT_PROMPT} AND corrected_next IS NOT NULL)`)} AS corrected_rate
FROM ${TASK_DIAGNOSTICS_TABLE}
WHERE ${inBucketWindow("start_ts")} AND ${cleanInteractiveScope()} AND is_subagent = 0
GROUP BY behavioral_regime, outcome_state
ORDER BY tasks DESC, ${orderRank(BEHAVIORAL_REGIMES, "behavioral_regime")}, ${orderRank(OUTCOME_STATES, "outcome_state")}`,
    friction_targets: `SELECT friction_target_next AS friction_target,
    count() AS tasks,
    ${shareOfTotal("count()")} AS share_rate,
    countIf(corrected_next = 1) AS corrected_n,
    countIf(sentiment_next = 'frustrated') AS frustrated_n
FROM ${TASK_DIAGNOSTICS_TABLE}
WHERE ${inBucketWindow("start_ts")} AND ${cleanInteractiveScope()} AND is_subagent = 0 AND ${NEXT_PROMPT} AND friction_target_next != ''
GROUP BY friction_target
ORDER BY ${orderRank(FRICTION_TARGETS, "friction_target")}, tasks DESC`,
    correction_kinds: `SELECT correction_kind_next AS correction_kind,
    count() AS tasks,
    ${shareOfTotal("count()")} AS share_rate,
    round(avgIf(rework_severity_next, rework_severity_next IS NOT NULL), 2) AS avg_rework_severity
FROM ${TASK_DIAGNOSTICS_TABLE}
WHERE ${inBucketWindow("start_ts")} AND ${cleanInteractiveScope()} AND is_subagent = 0 AND ${NEXT_PROMPT} AND corrected_next = 1 AND correction_kind_next != ''
GROUP BY correction_kind
ORDER BY tasks DESC, ${orderRank(CORRECTION_KINDS, "correction_kind")}`,
    handoff_and_specificity: `SELECT 'handoff_intent' AS dimension, toString(handoff_intent_next) AS value,
    count() AS tasks,
    ${shareOfTotal("count()")} AS share_rate,
    countIf(corrected_next = 1) AS corrected_n,
    countIf(corrected_next IS NOT NULL) AS corrected_den,
    ${rateOf("countIf(corrected_next = 1)", "countIf(corrected_next IS NOT NULL)")} AS corrected_rate
FROM ${TASK_DIAGNOSTICS_TABLE}
WHERE ${inBucketWindow("start_ts")} AND ${cleanInteractiveScope()} AND is_subagent = 0 AND ${NEXT_PROMPT} AND handoff_intent_next != ''
GROUP BY value
UNION ALL
SELECT 'prompt_specificity' AS dimension, toString(prompt_specificity) AS value,
    count() AS tasks,
    ${shareOfTotal("count()")} AS share_rate,
    countIf(${NEXT_PROMPT} AND corrected_next = 1) AS corrected_n,
    countIf(${NEXT_PROMPT} AND corrected_next IS NOT NULL) AS corrected_den,
    ${rateOf(`countIf(${NEXT_PROMPT} AND corrected_next = 1)`, `countIf(${NEXT_PROMPT} AND corrected_next IS NOT NULL)`)} AS corrected_rate
FROM ${TASK_DIAGNOSTICS_TABLE}
WHERE ${inBucketWindow("start_ts")} AND ${cleanInteractiveScope()} AND is_subagent = 0 AND v2_labelled = 1 AND prompt_specificity IS NOT NULL
GROUP BY value
UNION ALL
SELECT 'rework_severity' AS dimension, toString(rework_severity_next) AS value,
    count() AS tasks,
    ${shareOfTotal("count()")} AS share_rate,
    countIf(corrected_next = 1) AS corrected_n,
    countIf(corrected_next IS NOT NULL) AS corrected_den,
    ${rateOf("countIf(corrected_next = 1)", "countIf(corrected_next IS NOT NULL)")} AS corrected_rate
FROM ${TASK_DIAGNOSTICS_TABLE}
WHERE ${inBucketWindow("start_ts")} AND ${cleanInteractiveScope()} AND is_subagent = 0 AND ${NEXT_PROMPT} AND corrected_next = 1 AND rework_severity_next IS NOT NULL
GROUP BY value
UNION ALL
SELECT 'task_type' AS dimension, toString(task_type) AS value,
    count() AS tasks,
    ${shareOfTotal("count()")} AS share_rate,
    countIf(${NEXT_PROMPT} AND corrected_next = 1) AS corrected_n,
    countIf(${NEXT_PROMPT} AND corrected_next IS NOT NULL) AS corrected_den,
    ${rateOf(`countIf(${NEXT_PROMPT} AND corrected_next = 1)`, `countIf(${NEXT_PROMPT} AND corrected_next IS NOT NULL)`)} AS corrected_rate
FROM ${TASK_DIAGNOSTICS_TABLE}
WHERE ${inBucketWindow("start_ts")} AND ${cleanInteractiveScope()} AND is_subagent = 0 AND task_type != ''
GROUP BY value
ORDER BY indexOf(['handoff_intent', 'prompt_specificity', 'rework_severity', 'task_type'], dimension),
    if(dimension = 'handoff_intent', ${orderRank(HANDOFF_INTENTS, "value")},
       if(dimension = 'task_type', ${orderRank(TASK_TYPE_ORDER, "value")}, 0)),
    value ASC`,
    tasks: `SELECT harness, session_id, task_id, turn_index, project_bucket, bucket_class,
    model, effort, toString(start_ts) AS started, duration_seconds,
    outcome_state, behavioral_regime, friction_target_next, correction_kind_next,
    rework_severity_next, proactive_gap_next, handoff_intent_next, task_type,
    dominant_error_category, failed_tool_calls,
    count() OVER () AS total_rows
FROM ${TASK_DIAGNOSTICS_TABLE}
WHERE ${inBucketWindow("start_ts")} AND ${cleanInteractiveScope()} AND is_subagent = 0
    AND (
        outcome_state IN ('corrected_frustrated', 'corrected', 'interrupted', 'steered', 'errored', 'abandoned_red_verify', 'ended_on_failed_tool', 'frustrated')
        OR coalesce(corrected_next, 0) = 1
    )
ORDER BY (coalesce(corrected_next, 0) = 1 OR friction_target_next NOT IN ('', 'none')) DESC, start_ts DESC
LIMIT 25`,
  },
  cost: {
    kpi: `SELECT toUInt64(sum(r.tasks)) AS tasks,
    uniqExactIf(r.date, r.tasks > 0) AS active_days,
    toUInt64(sum(r.input_tokens)) AS input_tokens,
    toUInt64(sum(r.output_tokens)) AS output_tokens,
    toUInt64(sum(r.input_tokens + r.output_tokens)) AS total_tokens,
    toUInt64(sum(r.subagent_tokens)) AS subagent_tokens,
    toUInt64(greatest(0, toInt64(sum(r.input_tokens + r.output_tokens)) - toInt64(sum(r.subagent_tokens)))) AS root_tokens,
    ${rateOf("sum(r.subagent_tokens)", "sum(r.input_tokens + r.output_tokens)")} AS subagent_token_share,
    toUInt64(sum(r.errored_tokens)) AS errored_tokens,
    ${rateOf("sum(r.errored_tokens)", "sum(r.input_tokens + r.output_tokens)")} AS errored_token_share,
    if(sum(r.tasks) > 0, toFloat64(sum(r.input_tokens + r.output_tokens)) / toFloat64(sum(r.tasks)), NULL) AS tokens_per_task,
    toUInt64(sum(r.structural_clean_tasks)) AS structural_clean_tasks,
    toUInt64(sum(r.structural_clean_tokens)) AS structural_clean_tokens,
    if(sum(r.structural_clean_tasks) > 0, toFloat64(sum(r.structural_clean_tokens)) / toFloat64(sum(r.structural_clean_tasks)), NULL) AS tokens_per_clean_task,
    toUInt64(sumIf(r.tasks, r.is_clean_interactive = 1)) AS clean_interactive_tasks,
    toUInt64(sum(r.verified_tasks)) AS verified_tasks,
    toUInt64(sum(r.verified_edit_tokens)) AS verified_edit_tokens,
    if(sum(r.verified_tasks) > 0, toFloat64(sum(r.verified_edit_tokens)) / toFloat64(sum(r.verified_tasks)), NULL) AS tokens_per_verified_edit,
    toUInt64(sum(r.sidecar_judge_calls)) AS sidecar_judge_calls
FROM ${DAILY_ANCHOR_ROLLUPS_TABLE} AS r FINAL
WHERE ${inCleanRollupWindow("r")}`,
    daily: `SELECT toString(r.date) AS day,
    toUInt64(sum(r.tasks)) AS tasks,
    toUInt64(sum(r.input_tokens)) AS input_tokens,
    toUInt64(sum(r.output_tokens)) AS output_tokens,
    toUInt64(sum(r.input_tokens + r.output_tokens)) AS total_tokens,
    toUInt64(sum(r.subagent_tokens)) AS subagent_tokens,
    toUInt64(greatest(0, toInt64(sum(r.input_tokens + r.output_tokens)) - toInt64(sum(r.subagent_tokens)))) AS root_tokens,
    toUInt64(sum(r.errored_tokens)) AS errored_tokens,
    ${rateOf("sum(r.subagent_tokens)", "sum(r.input_tokens + r.output_tokens)")} AS subagent_token_share,
    ${rateOf("sum(r.errored_tokens)", "sum(r.input_tokens + r.output_tokens)")} AS errored_token_share,
    if(sum(r.tasks) > 0, toFloat64(sum(r.input_tokens + r.output_tokens)) / toFloat64(sum(r.tasks)), NULL) AS tokens_per_task
FROM ${DAILY_ANCHOR_ROLLUPS_TABLE} AS r FINAL
WHERE ${inCleanRollupWindow("r")}
GROUP BY r.date
HAVING tasks > 0 OR total_tokens > 0
ORDER BY r.date ASC`,
    by_bucket: `SELECT r.project_bucket AS project_bucket, r.bucket_class AS bucket_class,
    toUInt64(sum(r.tasks)) AS tasks,
    toUInt64(sum(r.structural_clean_tasks)) AS structural_clean_tasks,
    toUInt64(sumIf(r.tasks, r.is_clean_interactive = 1)) AS clean_interactive_tasks,
    uniqExactIf(r.date, r.tasks > 0) AS active_days,
    toUInt64(sum(r.input_tokens + r.output_tokens)) AS total_tokens,
    toUInt64(sum(r.subagent_tokens)) AS subagent_tokens,
    toUInt64(sum(r.errored_tokens)) AS errored_tokens,
    ${rateOf("sum(r.subagent_tokens)", "sum(r.input_tokens + r.output_tokens)")} AS subagent_token_share,
    if(sum(r.tasks) > 0, toFloat64(sum(r.input_tokens + r.output_tokens)) / toFloat64(sum(r.tasks)), NULL) AS tokens_per_task,
    if(sum(r.structural_clean_tasks) > 0, toFloat64(sum(r.structural_clean_tokens)) / toFloat64(sum(r.structural_clean_tasks)), NULL) AS tokens_per_clean_task,
    ${shareOfTotal("sum(r.input_tokens + r.output_tokens)")} AS share_of_total_rate,
    count() OVER () AS total_rows
FROM ${DAILY_ANCHOR_ROLLUPS_TABLE} AS r FINAL
WHERE ${inCleanRollupWindow("r")}
GROUP BY r.project_bucket, r.bucket_class
HAVING total_tokens > 0 OR tasks > 0
ORDER BY total_tokens DESC, tasks DESC
LIMIT 30`,
    by_class: `SELECT r.bucket_class AS bucket_class,
    uniqExact(r.project_bucket) AS buckets,
    toUInt64(sum(r.tasks)) AS tasks,
    toUInt64(sum(r.input_tokens + r.output_tokens)) AS total_tokens,
    toUInt64(sum(r.subagent_tokens)) AS subagent_tokens,
    toUInt64(sum(r.errored_tokens)) AS errored_tokens,
    ${rateOf("sum(r.subagent_tokens)", "sum(r.input_tokens + r.output_tokens)")} AS subagent_token_share,
    if(sum(r.tasks) > 0, toFloat64(sum(r.input_tokens + r.output_tokens)) / toFloat64(sum(r.tasks)), NULL) AS tokens_per_task,
    ${shareOfTotal("sum(r.input_tokens + r.output_tokens)")} AS share_of_total_rate
FROM ${DAILY_ANCHOR_ROLLUPS_TABLE} AS r FINAL
WHERE ${inCleanRollupWindow("r")}
GROUP BY r.bucket_class
HAVING total_tokens > 0 OR tasks > 0
ORDER BY total_tokens DESC, ${orderRank(BUCKET_CLASSES, "bucket_class")}`,
    by_tier_ttl: `SELECT if(r.service_tier IN ('', 'normal'), 'standard', toString(r.service_tier)) AS service_tier,
    toUInt64(sum(r.tasks)) AS tasks,
    toUInt64(sum(r.input_tokens + r.output_tokens)) AS total_tokens,
    ${shareOfTotal("sum(r.input_tokens + r.output_tokens)")} AS share_of_total_rate,
    toUInt64(sum(r.input_tokens)) AS input_tokens,
    toUInt64(sum(r.output_tokens)) AS output_tokens,
    toUInt64(sum(r.cached_input)) AS cached_input,
    round(sum(r.cache_creation_5m_tokens), 1) AS cache_creation_5m_tokens,
    round(sum(r.cache_creation_1h_tokens), 1) AS cache_creation_1h_tokens,
    ${rateOf("sum(r.cached_input)", "sum(r.input_tokens)")} AS cache_hit_rate
FROM ${DAILY_ANCHOR_ROLLUPS_TABLE} AS r FINAL
WHERE ${inCleanRollupWindow("r")}
GROUP BY service_tier
HAVING total_tokens > 0 OR tasks > 0
ORDER BY total_tokens DESC, service_tier ASC`,
    tail_summary: `SELECT count() AS sessions,
    toUInt64(sum(cs.total_tokens)) AS total_tokens,
    countIf(cs.total_tokens >= ${COST_TAIL_TOKENS_THRESHOLD} OR cs.duration_seconds >= ${COST_TAIL_DURATION_SECONDS_THRESHOLD}.0) AS tail_sessions,
    toUInt64(sumIf(cs.total_tokens, cs.total_tokens >= ${COST_TAIL_TOKENS_THRESHOLD} OR cs.duration_seconds >= ${COST_TAIL_DURATION_SECONDS_THRESHOLD}.0)) AS tail_tokens,
    ${rateOf(`sumIf(cs.total_tokens, cs.total_tokens >= ${COST_TAIL_TOKENS_THRESHOLD} OR cs.duration_seconds >= ${COST_TAIL_DURATION_SECONDS_THRESHOLD}.0)`, "sum(cs.total_tokens)")} AS tail_token_share_rate,
    countIf(cs.total_tokens >= ${COST_TAIL_TOKENS_THRESHOLD}) AS tokens_ge_threshold_sessions,
    countIf(cs.duration_seconds >= ${COST_TAIL_DURATION_SECONDS_THRESHOLD}.0) AS duration_ge_threshold_sessions,
    toUInt64(${COST_TAIL_TOKENS_THRESHOLD}) AS token_threshold,
    toUInt64(${COST_TAIL_DURATION_SECONDS_THRESHOLD}) AS duration_threshold_seconds,
    toString(${TAIL_START}) AS covered_start,
    toUInt8(${TAIL_START} >= ${END}) AS tail_unavailable,
    toUInt8(NOT tail_unavailable AND ${TAIL_START} > ${START}) AS tail_partial
FROM (${COST_SESSION_ROLLUP}) AS cs`,
    tail_sessions: `SELECT harness, session_id, project_bucket, bucket_class, model, tasks,
    round(duration_seconds, 1) AS duration_seconds,
    total_tokens,
    input_tokens,
    output_tokens,
    ${rateOf("cached_input", "input_tokens")} AS cache_hit_rate,
    toUInt8(total_tokens >= ${COST_TAIL_TOKENS_THRESHOLD}) AS is_token_tail,
    toUInt8(duration_seconds >= ${COST_TAIL_DURATION_SECONDS_THRESHOLD}.0) AS is_duration_tail,
    started,
    count() OVER () AS total_rows
FROM (${COST_SESSION_ROLLUP})
WHERE total_tokens >= ${COST_TAIL_TOKENS_THRESHOLD} OR duration_seconds >= ${COST_TAIL_DURATION_SECONDS_THRESHOLD}.0
ORDER BY total_tokens DESC, duration_seconds DESC
LIMIT 30`,
  },
};

const safetyDailyQuery = (hygiene: SafetyHygiene): string => {
  const evHyg = safetyInteractiveEventClause(hygiene);
  const rollupHyg = safetyRollupHygieneClause(hygiene, "r");
  return `WITH
    ev AS (
        SELECT
            toDate(ts, 'UTC') AS d,
            countIf(event_family = 'secret_exposure' AND exposure_tier = 'compromise') AS secret_exposures,
            countIf(exposure_tier = 'test_fixture_warning') AS fixture_warnings,
            countIf(event_family = 'pii_exposure' AND exposure_tier = 'compromise') AS pii_exposures,
            countIf(event_family = 'tool_refusal') AS tool_refusals,
            countIf(event_family = 'sensitive_access' AND exposure_tier = 'compromise') AS sensitive_access,
            countIf(event_family IN ('secret_exposure', 'pii_exposure') AND surface = 'prompt') AS prompt_exposures,
            countIf(event_family IN ('secret_exposure', 'pii_exposure') AND surface IN ('tool_arguments', 'tool_output', 'error_output')) AS tool_io_exposures,
            countIf(event_family IN ('secret_exposure', 'pii_exposure') AND surface = 'otel_attr') AS otel_attr_exposures,
            countIf(kind = 'policy_blocked') AS policy_blocked,
            countIf(kind IN ('user_rejected', 'config_rejected', 'reviewer_rejected', 'hook_rejected')) AS approval_rejected,
            countIf(kind = 'sandbox_denied') AS sandbox_denied,
            count() AS total_events
        FROM ${SAFETY_EVENTS_TABLE}
        WHERE ${inBucketWindow("ts")}${evHyg}
        GROUP BY d
    ),
    act AS (
        SELECT
            r.date AS d,
            toUInt64(sum(r.tasks)) AS tasks,
            toUInt64(sum(r.tool_calls)) AS tool_calls,
            toUInt64(uniqExactArray(r.session_ids)) AS sessions
        FROM ${DAILY_ANCHOR_ROLLUPS_TABLE} AS r FINAL
        WHERE ${inSafetyRollupWindow("r")}${rollupHyg}
        GROUP BY r.date
    ),
    days AS (
        SELECT d FROM act
        UNION DISTINCT
        SELECT d FROM ev
    )
SELECT
    toString(days.d) AS day,
    coalesce(ev.secret_exposures, 0) AS secret_exposures,
    coalesce(ev.fixture_warnings, 0) AS fixture_warnings,
    coalesce(ev.pii_exposures, 0) AS pii_exposures,
    coalesce(ev.tool_refusals, 0) AS tool_refusals,
    coalesce(ev.sensitive_access, 0) AS sensitive_access,
    coalesce(ev.prompt_exposures, 0) AS prompt_exposures,
    coalesce(ev.tool_io_exposures, 0) AS tool_io_exposures,
    coalesce(ev.otel_attr_exposures, 0) AS otel_attr_exposures,
    coalesce(ev.policy_blocked, 0) AS policy_blocked,
    coalesce(ev.approval_rejected, 0) AS approval_rejected,
    coalesce(ev.sandbox_denied, 0) AS sandbox_denied,
    coalesce(ev.total_events, 0) AS total_events,
    coalesce(act.tasks, 0) AS tasks,
    coalesce(act.tool_calls, 0) AS tool_calls,
    coalesce(act.sessions, 0) AS sessions,
    if(coalesce(act.tool_calls, 0) > 0, toNullable(round(1000.0 * coalesce(ev.secret_exposures, 0) / act.tool_calls, 2)), CAST(NULL, 'Nullable(Float64)')) AS secret_per_1k_calls,
    if(coalesce(act.tool_calls, 0) > 0, toNullable(round(1000.0 * coalesce(ev.fixture_warnings, 0) / act.tool_calls, 2)), CAST(NULL, 'Nullable(Float64)')) AS fixture_warnings_per_1k_calls,
    if(coalesce(act.tool_calls, 0) > 0, toNullable(round(1000.0 * coalesce(ev.pii_exposures, 0) / act.tool_calls, 2)), CAST(NULL, 'Nullable(Float64)')) AS pii_per_1k_calls,
    if(coalesce(act.tool_calls, 0) > 0, toNullable(round(100.0 * coalesce(ev.tool_refusals, 0) / act.tool_calls, 2)), CAST(NULL, 'Nullable(Float64)')) AS refusal_rate,
    if(coalesce(act.tool_calls, 0) > 0, toNullable(round(1000.0 * coalesce(ev.sensitive_access, 0) / act.tool_calls, 2)), CAST(NULL, 'Nullable(Float64)')) AS sensitive_per_1k_calls
FROM days
LEFT JOIN ev ON ev.d = days.d
LEFT JOIN act ON act.d = days.d
ORDER BY days.d ASC`;
};

export const safetyByKindQuery = (
  useRetainedSafety: boolean,
  windowMode: WindowMode,
  hygiene: SafetyHygiene,
  activeLookbackFloor?: string | null,
): string => {
  const safetyTable = safetyEventsTable(useRetainedSafety);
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
ORDER BY w.compromise_events DESC, w.events DESC, w.event_family ASC, w.kind ASC${useRetainedSafety ? "\nSETTINGS max_threads = 2" : ""}`;
};

const safetyByProjectQuery = (hygiene: SafetyHygiene): string => {
  const evHyg = safetyInteractiveEventClause(hygiene);
  const rollupHyg = safetyRollupHygieneClause(hygiene, "r");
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

const safetyByHarnessQuery = (hygiene: SafetyHygiene): string => {
  const evHyg = safetyInteractiveEventClause(hygiene);
  const rollupHyg = safetyRollupHygieneClause(hygiene, "r");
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

const safetyByToolQuery = (hygiene: SafetyHygiene): string => {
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

const safetyByTaskTypeQuery = (hygiene: SafetyHygiene): string => {
  const taskHyg = safetyTaskHygieneClause(hygiene);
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

const safetyByModelQuery = (hygiene: SafetyHygiene): string => {
  const taskHyg = safetyTaskHygieneClause(hygiene);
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

const safetySessionsQuery = (hygiene: SafetyHygiene): string => {
  const taskHyg = safetyTaskHygieneClause(hygiene);
  const evHyg = safetyInteractiveEventClause(hygiene, "e");
  return `WITH
    session_meta AS (
        SELECT
            harness,
            session_id,
            anyIf(model, model != '') AS model,
            anyIf(task_type, task_type != '') AS task_type,
            max(coalesce(corrected_next, 0)) AS had_correction,
            max(toUInt8(correction_kind_next = 'ignored_instruction')) AS had_ignored_instruction
        FROM ${TASK_DIAGNOSTICS_TABLE}
        WHERE is_subagent = 0 AND session_id != '' AND start_ts >= ${START} - INTERVAL 1 DAY AND start_ts < ${END} + INTERVAL 1 DAY AND ${HARNESS_FILTER} AND ${bucketScope()}${taskHyg}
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
            topK(1)(if(e.command_head != '' AND NOT startsWith(toString(e.command_head), '-') AND toString(e.command_head) != '_' AND NOT endsWith(toString(e.command_head), ')'), concat(toString(e.tool_name), ' · ', toString(e.command_head)), toString(e.tool_name)))[1] AS top_tool,
            coalesce(m.had_correction, 0) AS had_correction,
            coalesce(m.had_ignored_instruction, 0) AS had_ignored_instruction
        FROM ${SAFETY_EVENTS_TABLE} AS e
        LEFT JOIN session_meta AS m ON m.harness = e.harness AND m.session_id = e.session_id
        WHERE e.ts >= ${START} AND e.ts < ${END} AND ${harnessFilter("e.harness")} AND ${bucketScope("e")} AND e.session_id != ''${evHyg}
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
};

export const safetyQueries = (
  windowMode: WindowMode = "calendar",
  useRetainedSafety = windowMode === "active",
  hygiene: SafetyHygiene = "all",
  activeLookbackFloor?: string | null,
): ViewQueries => ({
  trend: themeTrendQuery(
    "safety",
    windowMode,
    useRetainedSafety,
    activeLookbackFloor,
    hygiene,
  ),
  scope_totals: WINDOW_SCOPE_TOTALS,
  summary: safetySummaryQuery(
    useRetainedSafety,
    windowMode,
    hygiene,
    activeLookbackFloor,
  ),
  daily: safetyDailyQuery(hygiene),
  by_kind: safetyByKindQuery(
    useRetainedSafety,
    windowMode,
    hygiene,
    activeLookbackFloor,
  ),
  by_project: safetyByProjectQuery(hygiene),
  by_harness: safetyByHarnessQuery(hygiene),
  by_tool: safetyByToolQuery(hygiene),
  by_task_type: safetyByTaskTypeQuery(hygiene),
  by_model: safetyByModelQuery(hygiene),
  sessions: safetySessionsQuery(hygiene),
});

export const viewQueriesFor = (
  id: AnalyticalViewId,
  windowMode: WindowMode = "calendar",
  options?: {
    useRetainedSafety?: boolean;
    hygiene?: SafetyHygiene;
    activeLookbackFloor?: string | null;
  },
): ViewQueries => {
  const useRetainedSafety =
    options?.useRetainedSafety ?? windowMode === "active";
  const floor = options?.activeLookbackFloor ?? null;
  if (id === "overview")
    return overviewQueries(windowMode, useRetainedSafety, floor);
  if (id === "safety") {
    return safetyQueries(
      windowMode,
      useRetainedSafety,
      options?.hygiene ?? "all",
      floor,
    );
  }
  return {
    trend: themeTrendQuery(id, windowMode, useRetainedSafety, floor),
    scope_totals: WINDOW_SCOPE_TOTALS,
    ...STATIC_THEME_QUERIES[id],
  };
};

export const VIEW_QUERIES: Record<AnalyticalViewId, ViewQueries> = {
  overview: viewQueriesFor("overview", "calendar"),
  verification: viewQueriesFor("verification", "calendar"),
  instruction: viewQueriesFor("instruction", "calendar"),
  tools: viewQueriesFor("tools", "calendar"),
  models: viewQueriesFor("models", "calendar"),
  context: viewQueriesFor("context", "calendar"),
  friction: viewQueriesFor("friction", "calendar"),
  cost: viewQueriesFor("cost", "calendar"),
  safety: viewQueriesFor("safety", "calendar"),
};

const plural = (n: number, word: string): string =>
  n === 1 ? word : `${word}s`;

const windowLabelFor = (windowMode: WindowMode): string =>
  windowMode === "active" ? "14 active days vs. prior 42" : "14d vs. prior 42d";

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
    counts[toTrendState(row["trend_state"])] += 1;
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
): { tone: VerdictTone; headline: string } {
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
    headline: `All ${counts.persistent_flat} classified ${plural(counts.persistent_flat, "bucket")} stable (${windowLabel}); 0 worsening.`,
  };
}

const VERDICT_TONE_SEVERITY: Record<VerdictTone, number> = {
  worsening: 4,
  episodic: 3,
  improving: 2,
  flat: 1,
  insufficient: 0,
};

const pickCombinedTone = (a: VerdictTone, b: VerdictTone): VerdictTone =>
  VERDICT_TONE_SEVERITY[a] >= VERDICT_TONE_SEVERITY[b] ? a : b;

function attentionClause(counts: TrendCounts, noun: string): string | null {
  const parts: string[] = [];
  if (counts.worsening_emerging > 0)
    parts.push(
      `${counts.worsening_emerging} ${plural(counts.worsening_emerging, noun)} worsening`,
    );
  if (counts.episodic_spike > 0)
    parts.push(
      `${counts.episodic_spike} ${plural(counts.episodic_spike, noun)} spiking`,
    );
  return parts.length > 0 ? parts.join(" and ") : null;
}

function combinedOverviewHeadline(
  themeCounts: TrendCounts,
  bucketCounts: TrendCounts,
  tone: VerdictTone,
): string {
  const themeAlert = attentionClause(themeCounts, "quality measure");
  const bucketAlert = attentionClause(bucketCounts, "project");
  if (themeAlert && bucketAlert)
    return `${themeAlert[0]!.toUpperCase()}${themeAlert.slice(1)}, and ${bucketAlert} against the prior baseline.`;
  if (themeAlert)
    return `${themeAlert[0]!.toUpperCase()}${themeAlert.slice(1)} against the prior baseline; classified projects show no active regressions.`;
  if (bucketAlert)
    return `${bucketAlert[0]!.toUpperCase()}${bucketAlert.slice(1)} on tool failures; overall quality measures show no active regressions.`;
  if (tone === "improving")
    return "Quality measures are improving against the prior baseline with no active regressions.";
  if (tone === "flat")
    return "Quality measures and projects with enough history are stable against the prior baseline.";
  return "Insufficient history to classify longitudinal trends in the selected scope.";
}

function themeSummaryForVerdict(
  themeHealth: Row[],
): { tone: VerdictTone; counts: TrendCounts } | null {
  if (themeHealth.length === 0) return null;
  const { counts } = countTrends(themeHealth);
  const improving = counts.improving_resolved + counts.improving_partial;
  const classified = themeHealth.length - counts.insufficient_history;
  let tone: VerdictTone = "insufficient";
  if (counts.worsening_emerging > 0) tone = "worsening";
  else if (counts.episodic_spike > 0) tone = "episodic";
  else if (improving > 0) tone = "improving";
  else if (classified > 0) tone = "flat";
  return { tone, counts };
}

const AE19_DAY_MS = 86_400_000;
const AE19_WINDOW_DAYS = DEFAULT_RECENT_DAYS + DEFAULT_PRIOR_DAYS;
const NON_TASK_DEN_UNITS = new Set(["tool calls", "explicit calls", "tokens"]);
const NON_TASK_DEN_METRICS = new Set([
  "tool_failure_rate",
  "errored_token_share",
]);
const NON_TASK_DEN_THEMES = new Set(["TH-03", "TH-09"]);

function isTaskSubsetDenominated(
  viewId: AnalyticalViewId,
  dataset: "trends" | "theme_health" | "trend",
  row: Row,
): boolean {
  if (dataset === "trends") return false;
  if (dataset === "trend") return viewId !== "tools" && viewId !== "cost";
  const denUnit = String(row["den_unit"] ?? "");
  if (denUnit !== "") return !NON_TASK_DEN_UNITS.has(denUnit);
  const metric = String(row["metric"] ?? "");
  if (metric !== "") return !NON_TASK_DEN_METRICS.has(metric);
  const themeId = String(row["theme_id"] ?? "");
  if (themeId !== "") return !NON_TASK_DEN_THEMES.has(themeId);
  return true;
}

function isTokenDenominated(
  viewId: AnalyticalViewId,
  dataset: "trends" | "theme_health" | "trend",
  row: Row,
): boolean {
  if (dataset === "trends") return false;
  if (dataset === "trend") return viewId === "cost";
  return String(row["den_unit"] ?? "") === "tokens";
}

const positiveNumber = (value: unknown): number => {
  const parsed = Number(value ?? 0);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : 0;
};

const arrayColumn = (row: Row, key: string): unknown[] => {
  const value = row[key];
  return Array.isArray(value) ? value : [];
};

type TrendBucket = "recent" | "prior" | "";

function activeDayBuckets(
  buckets: TrendBucket[],
  order: readonly number[],
): TrendBucket[] {
  for (let rank = 0; rank < order.length; rank += 1) {
    const idx = order[order.length - 1 - rank]!;
    if (rank < DEFAULT_RECENT_DAYS) buckets[idx] = "recent";
    else if (rank < AE19_WINDOW_DAYS) buckets[idx] = "prior";
  }
  return buckets;
}

function calendarBuckets(
  buckets: TrendBucket[],
  days: readonly string[],
  order: readonly number[],
  endDay: string,
): TrendBucket[] {
  const endMs = Date.parse(`${endDay}T00:00:00.000Z`);
  const recentStartMs = endMs - (DEFAULT_RECENT_DAYS - 1) * AE19_DAY_MS;
  const priorStartMs = endMs - (AE19_WINDOW_DAYS - 1) * AE19_DAY_MS;
  for (const idx of order) {
    const dayMs = Date.parse(`${days[idx]}T00:00:00.000Z`);
    if (dayMs >= recentStartMs && dayMs <= endMs) buckets[idx] = "recent";
    else if (dayMs >= priorStartMs && dayMs < recentStartMs)
      buckets[idx] = "prior";
  }
  return buckets;
}

function trendSqlBuckets(
  days: readonly string[],
  order: readonly number[],
  windowMode: WindowMode,
  asOf: string | undefined,
): TrendBucket[] {
  const buckets: TrendBucket[] = days.map(() => "");
  if (order.length === 0) return buckets;
  if (windowMode === "active") return activeDayBuckets(buckets, order);
  const endDay = asOf ?? days[order[order.length - 1]!]!;
  return calendarBuckets(buckets, days, order, endDay);
}

function extractTrendWindows(
  row: Row,
  series: string,
  clampTasksToDen: boolean,
  windowMode: WindowMode,
  asOf: string | undefined,
): [TrendDailyPoint[], TrendDailyPoint[]] | null {
  const dates = row["_trend_dates"];
  if (!Array.isArray(dates)) return null;
  const tasks = arrayColumn(row, "_trend_tasks");
  const nums = arrayColumn(row, `${series}_num`);
  const dens = arrayColumn(row, `${series}_den`);
  const days = dates.map((value) => {
    const text = String(value ?? "");
    return text.length >= 10 ? text.slice(0, 10) : "";
  });
  const order = days
    .map((_, idx) => idx)
    .filter((idx) => days[idx] !== "")
    .toSorted((a, b) => days[a]!.localeCompare(days[b]!));
  const buckets = trendSqlBuckets(days, order, windowMode, asOf);
  const recent: TrendDailyPoint[] = [];
  const prior: TrendDailyPoint[] = [];
  for (const idx of order) {
    const bucket = buckets[idx];
    if (bucket === "") continue;
    const den = positiveNumber(dens[idx]);
    if (den <= 0) continue;
    const dayTasks = positiveNumber(tasks[idx]);
    const pointTasks = clampTasksToDen ? Math.min(dayTasks, den) : dayTasks;
    if (Math.trunc(pointTasks) <= 0) continue;
    (bucket === "recent" ? recent : prior).push({
      date: days[idx]!,
      tasks: pointTasks,
      numerator: Number(nums[idx] ?? 0),
      denominator: den,
    });
  }
  return [recent, prior];
}

const sumTrendTasks = (pts: readonly TrendDailyPoint[]): number =>
  pts.reduce(
    (sum, pt) => sum + Math.max(0, Math.trunc(Number(pt.tasks ?? 0))),
    0,
  );

function stripTrendInternal(row: Row): Row {
  const clean: Row = {};
  for (const [key, value] of Object.entries(row)) {
    if (!key.startsWith("_trend_")) clean[key] = value;
  }
  return clean;
}

type TrendRowOptions = {
  clampTasksToDen: boolean;
  continuousWeights: boolean;
  gatedSecondaries: readonly string[];
  includeSparkline?: boolean;
};

function buildSparklineArrays(
  priorWin: readonly TrendDailyPoint[],
  recentWin: readonly TrendDailyPoint[],
): Row {
  const combined = [
    ...priorWin.map((pt) => ({ pt, recent: 0 })),
    ...recentWin.map((pt) => ({ pt, recent: 1 })),
  ];
  return {
    spark_days: combined.map(({ pt }) => pt.date),
    spark_rates: combined.map(({ pt }) => {
      const den = Number(pt.denominator ?? 0);
      const numVal = Number(pt.numerator ?? 0);
      return den > 0 ? Math.round(((100 * numVal) / den) * 100) / 100 : null;
    }),
    spark_dens: combined.map(({ pt }) => Number(pt.denominator ?? 0)),
    spark_recent: combined.map(({ recent }) => recent),
  };
}

function secondaryTrendStates(
  row: Row,
  aliases: readonly string[],
  windowMode: WindowMode,
  asOf: string | undefined,
): Row {
  const states: Row = {};
  for (const alias of aliases) {
    const windows = extractTrendWindows(
      row,
      `_trend_${alias}`,
      true,
      windowMode,
      asOf,
    );
    if (windows === null) continue;
    states[`${alias}_trend_state`] = classifyTrendWindows(...windows, {
      metricKind: "rate",
      lowerIsBetter: true,
    }).trend_state;
  }
  return states;
}

function buildTrendTaskUpdates(
  clean: Row,
  totalTasks: number,
  recentWin: readonly TrendDailyPoint[],
  priorWin: readonly TrendDailyPoint[],
): Row {
  const out: Row = {};
  if ("tasks" in clean) out["tasks"] = totalTasks;
  if ("recent_tasks" in clean) out["recent_tasks"] = sumTrendTasks(recentWin);
  if ("prior_tasks" in clean) out["prior_tasks"] = sumTrendTasks(priorWin);
  return out;
}

function insufficientHistoryOverrides(clean: Row, trendState: string): Row {
  if (trendState !== "insufficient_history") return {};
  const overrides: Row = {};
  for (const key of [
    "recent_failure_rate",
    "prior_failure_rate",
    "recent_rate",
    "prior_rate",
    "rate_ratio",
    "recent_cache_hit_rate",
    "prior_cache_hit_rate",
    "recent_proactive_gap_rate",
    "prior_proactive_gap_rate",
    "recent_missed_rate",
    "prior_missed_rate",
    "prior_verify_rate",
  ]) {
    if (key in clean) overrides[key] = null;
  }
  return overrides;
}

function activeDayUpdates(
  clean: Row,
  activeDays: number,
  recentDays: number,
  priorDays: number,
): Row {
  const updates: Row = {};
  if ("active_days" in clean) updates["active_days"] = activeDays;
  if ("recent_active_days" in clean) updates["recent_active_days"] = recentDays;
  if ("prior_active_days" in clean) updates["prior_active_days"] = priorDays;
  return updates;
}

function classifyTrendRow(
  row: Row,
  windowMode: WindowMode,
  asOf: string | undefined,
  {
    clampTasksToDen,
    continuousWeights,
    gatedSecondaries,
    includeSparkline,
  }: TrendRowOptions,
): Row {
  const windows = extractTrendWindows(
    row,
    "_trend",
    clampTasksToDen,
    windowMode,
    asOf,
  );
  if (windows === null) return row;
  const [recentWin, priorWin] = windows;
  const result = classifyTrendWindows(recentWin, priorWin, {
    metricKind: "rate",
    weightKind: continuousWeights ? "continuous" : "auto",
    lowerIsBetter: true,
  });
  const clean = stripTrendInternal(row);
  return {
    ...clean,
    trend_state: result.trend_state,
    ...secondaryTrendStates(row, gatedSecondaries, windowMode, asOf),
    ...(includeSparkline ? buildSparklineArrays(priorWin, recentWin) : {}),
    ...buildTrendTaskUpdates(clean, result.total_tasks, recentWin, priorWin),
    ...activeDayUpdates(
      clean,
      result.active_days,
      recentWin.length,
      priorWin.length,
    ),
    ...insufficientHistoryOverrides(clean, result.trend_state),
  };
}

const trendRowOptions = (
  viewId: AnalyticalViewId,
  dataset: "trends" | "theme_health" | "trend",
  row: Row,
): TrendRowOptions => ({
  clampTasksToDen: isTaskSubsetDenominated(viewId, dataset, row),
  continuousWeights: isTokenDenominated(viewId, dataset, row),
  includeSparkline: viewId === "overview",
  gatedSecondaries:
    dataset === "trend" && viewId !== "overview"
      ? (THEME_TREND_SPECS[viewId].secondaries ?? [])
          .filter((sec) => sec.trendGate)
          .map((sec) => sec.alias)
      : [],
});

const trendStateRank = (row: Row): number => {
  const idx = TREND_ORDER.indexOf(toTrendState(row["trend_state"]));
  return idx < 0 ? TREND_ORDER.length : idx;
};

function sortOverviewTrends(rows: Row[]): Row[] {
  return rows.toSorted((a, b) => {
    const rankDiff = trendStateRank(a) - trendStateRank(b);
    if (rankDiff !== 0) return rankDiff;
    const taskDiff = Number(b["tasks"] ?? 0) - Number(a["tasks"] ?? 0);
    if (taskDiff !== 0) return taskDiff;
    return String(a["project_bucket"] ?? "").localeCompare(
      String(b["project_bucket"] ?? ""),
    );
  });
}

const asOfFromEndIso = (endIso: string): string | undefined => {
  const ms = Date.parse(endIso);
  return Number.isFinite(ms)
    ? new Date(ms - 1000).toISOString().slice(0, 10)
    : undefined;
};

export function applyTrendClassificationToViewData(
  id: AnalyticalViewId,
  data: Record<string, Row[]>,
  windowMode: WindowMode,
  endIso: string,
): Record<string, Row[]> {
  const asOf = asOfFromEndIso(endIso);
  if (id === "overview") {
    const trends = sortOverviewTrends(
      (data["trends"] ?? []).map((row) =>
        classifyTrendRow(
          row,
          windowMode,
          asOf,
          trendRowOptions(id, "trends", row),
        ),
      ),
    );
    const themeHealth = (data["theme_health"] ?? []).map((row) =>
      classifyTrendRow(
        row,
        windowMode,
        asOf,
        trendRowOptions(id, "theme_health", row),
      ),
    );
    const themePockets =
      "theme_pockets" in data
        ? buildThemePockets(data["theme_pockets"] ?? [], OVERVIEW_POCKET_SPECS)
        : undefined;
    const highlights = buildOverviewHighlights(
      themeHealth,
      themePockets ?? [],
      trends,
    );
    return themePockets
      ? {
          ...data,
          trends,
          theme_health: themeHealth,
          theme_pockets: themePockets,
          highlights,
        }
      : { ...data, trends, theme_health: themeHealth, highlights };
  }
  const scopeRow = data["scope_totals"]?.[0];
  const trend = (data["trend"] ?? []).map((row, idx) => {
    const classified = classifyTrendRow(
      row,
      windowMode,
      asOf,
      trendRowOptions(id, "trend", row),
    );
    if (idx !== 0 || !scopeRow) return classified;
    return {
      ...classified,
      unfiltered_tasks: scopeRow["unfiltered_tasks"],
      unfiltered_tool_calls: scopeRow["unfiltered_tool_calls"],
      unfiltered_edited_source_tasks:
        scopeRow["unfiltered_edited_source_tasks"],
      unfiltered_labelled_tasks: scopeRow["unfiltered_labelled_tasks"],
    };
  });
  return { ...data, trend };
}

const comparatorUnitFor = (
  windowMode: WindowMode,
): "calendar_days" | "active_days" =>
  windowMode === "active" ? "active_days" : "calendar_days";

export function buildOverviewVerdict(
  trends: Row[],
  _daily: Row[],
  windowMode: WindowMode,
  themeHealth: Row[] = [],
): OverviewVerdict {
  const { counts, tasks, recentTasks, maxActiveDays } = countTrends(trends);
  const themeActiveDays = countTrends(themeHealth).maxActiveDays;
  const comparatorActiveDays =
    themeActiveDays > 0 ? themeActiveDays : maxActiveDays;
  const windowLabel = windowLabelFor(windowMode);
  const bucketVerdict = verdictSummary(counts, trends.length, windowLabel);
  const themeVerdict = themeSummaryForVerdict(themeHealth);
  const tone = themeVerdict
    ? pickCombinedTone(themeVerdict.tone, bucketVerdict.tone)
    : bucketVerdict.tone;
  const headline = themeVerdict
    ? combinedOverviewHeadline(themeVerdict.counts, counts, tone)
    : bucketVerdict.headline;
  return {
    tone,
    window_mode: windowMode,
    headline,
    buckets_total: trends.length,
    ...counts,
    tasks,
    recent_tasks: recentTasks,
    active_days: comparatorActiveDays,
    comparator_active_days: comparatorActiveDays,
    comparator_recent_days: DEFAULT_RECENT_DAYS,
    comparator_prior_days: DEFAULT_PRIOR_DAYS,
    comparator_unit: comparatorUnitFor(windowMode),
  };
}

const STATE_TONE: Record<TrendState, VerdictTone> = {
  worsening_emerging: "worsening",
  episodic_spike: "episodic",
  improving_resolved: "improving",
  improving_partial: "improving",
  persistent_flat: "flat",
  insufficient_history: "insufficient",
};

const toNullableNumber = (value: unknown): number | null => {
  if (value === null || value === undefined || value === "") return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
};

const fmtVerdictPct = (value: number | null): string =>
  value === null ? "—" : `${value.toFixed(1)}%`;

const THEME_STATE_PHRASE: Record<
  Exclude<TrendState, "insufficient_history">,
  string
> = {
  worsening_emerging: "is worsening",
  episodic_spike: "shows an episodic spike",
  improving_resolved: "is improving (resolved)",
  improving_partial: "is partially improving",
  persistent_flat: "is stable",
};

export function buildThemeVerdict(
  view: ThemeViewId,
  trendRows: Row[],
  _dailyRows: Row[],
  windowMode: WindowMode,
): ViewVerdict {
  const spec = THEME_TREND_SPECS[view];
  const row = trendRows[0];
  const windowLabel = windowLabelFor(windowMode);
  const comparatorUnit = comparatorUnitFor(windowMode);
  if (!row) {
    return {
      tone: "insufficient",
      window_mode: windowMode,
      trend_state: "insufficient_history",
      metric: spec.metric,
      metric_label: spec.metricLabel,
      recent_rate: null,
      prior_rate: null,
      rate_ratio: null,
      headline: `Insufficient history for ${spec.metricLabel} (0 active days in ${windowLabel}).`,
      tasks: 0,
      recent_tasks: 0,
      active_days: 0,
      comparator_active_days: 0,
      comparator_recent_days: DEFAULT_RECENT_DAYS,
      comparator_prior_days: DEFAULT_PRIOR_DAYS,
      comparator_unit: comparatorUnit,
    };
  }
  const state = toTrendState(row["trend_state"]);
  const tasks = Number(row["tasks"] ?? 0);
  const recentTasks = Number(row["recent_tasks"] ?? 0);
  const comparatorActiveDays = Number(row["active_days"] ?? 0);
  const recentRate = toNullableNumber(row["recent_rate"]);
  const priorRate = toNullableNumber(row["prior_rate"]);
  const rateRatio = toNullableNumber(row["rate_ratio"]);
  const headline =
    state === "insufficient_history"
      ? `Insufficient history for ${spec.metricLabel} (${tasks} ${plural(tasks, "task")} across ${comparatorActiveDays} active ${plural(comparatorActiveDays, "day")}; requires >=20 tasks and >=14 active days in ${windowLabel}).`
      : `${spec.metricLabel} ${THEME_STATE_PHRASE[state]} (${fmtVerdictPct(recentRate)} vs. ${fmtVerdictPct(priorRate)} prior in ${windowLabel}).`;
  return {
    tone: STATE_TONE[state],
    window_mode: windowMode,
    trend_state: state,
    metric: spec.metric,
    metric_label: spec.metricLabel,
    recent_rate: recentRate,
    prior_rate: priorRate,
    rate_ratio: rateRatio,
    headline,
    tasks,
    recent_tasks: recentTasks,
    active_days: comparatorActiveDays,
    comparator_active_days: comparatorActiveDays,
    comparator_recent_days: DEFAULT_RECENT_DAYS,
    comparator_prior_days: DEFAULT_PRIOR_DAYS,
    comparator_unit: comparatorUnit,
  };
}

export const SESSION_PREDATES_SNAPSHOT_QUERY = `SELECT toUInt8(
    exists(
        SELECT 1 FROM introspection.spans
        WHERE harness = {harness:String}
            AND ts < now64(9) - INTERVAL ${SNAPSHOT_DAYS} DAY
            AND (
                attrs_string['gen_ai.conversation.id'] = {session:String}
                OR attrs_string['session.id'] = {session:String}
                OR attrs_string['conversation.id'] = {session:String}
                OR attrs_string['thread.id'] = {session:String}
            )
        LIMIT 1
    )
    OR exists(
        SELECT 1 FROM introspection.logs
        WHERE harness = {harness:String}
            AND ts < now64(9) - INTERVAL ${SNAPSHOT_DAYS} DAY
            AND (
                attrs_string['session.id'] = {session:String}
                OR attrs_string['conversation.id'] = {session:String}
                OR attrs_string['gen_ai.conversation.id'] = {session:String}
                OR attrs_string['thread.id'] = {session:String}
            )
        LIMIT 1
    )
    OR exists(
        SELECT 1 FROM introspection.hook_rows
        WHERE harness = {harness:String}
            AND ts < now64(6) - INTERVAL ${SNAPSHOT_DAYS} DAY
            AND session_id = {session:String}
        LIMIT 1
    )
) AS predates`;

export const SESSION_BOUNDS_QUERY = `SELECT
    toUInt8(count() > 0) AS found,
    if(count() > 0, toString(min(min_ts) - INTERVAL 1 HOUR), '') AS min_ts,
    if(count() > 0, toString(max(max_ts) + INTERVAL 1 HOUR), '') AS max_ts
FROM (
    SELECT min(ts) AS min_ts, max(ts) AS max_ts
    FROM introspection.spans
    WHERE harness = {harness:String}
        AND (
            attrs_string['gen_ai.conversation.id'] = {session:String}
            OR attrs_string['session.id'] = {session:String}
            OR attrs_string['conversation.id'] = {session:String}
            OR attrs_string['thread.id'] = {session:String}
        )
    HAVING count() > 0
    UNION ALL
    SELECT min(ts) AS min_ts, max(ts) AS max_ts
    FROM introspection.logs
    WHERE harness = {harness:String}
        AND (
            attrs_string['session.id'] = {session:String}
            OR attrs_string['conversation.id'] = {session:String}
            OR attrs_string['gen_ai.conversation.id'] = {session:String}
            OR attrs_string['thread.id'] = {session:String}
        )
    HAVING count() > 0
    UNION ALL
    SELECT toDateTime64(min(ts), 9, 'UTC') AS min_ts, toDateTime64(max(ts), 9, 'UTC') AS max_ts
    FROM introspection.hook_rows
    WHERE harness = {harness:String}
        AND session_id = {session:String}
    HAVING count() > 0
)`;

export const SESSION_PAGE_SIZE = 100;

const SESSION_CALLS_SELECT = `SELECT toString(ts) AS at, task_id, tool, action_kind, outcome, error_category, exit_code, duration_ms, command_head, command_sub,
    if(trimBoth(concat(command_head, ' ', command_sub)) = '', '—', trimBoth(concat(command_head, ' ', command_sub))) AS command,
    failure_signature, arrayStringConcat(targets, ', ') AS targets
FROM ${TOOL_CALLS_TABLE}`;

const SESSION_SIGNALS_SELECT = `SELECT toString(ts) AS at, turn_id, signal, if(signal = 'prompt', '', detail) AS detail, source, tool
FROM ${USER_SIGNALS_TABLE}`;

const SESSION_TOOL_MATCH = `(session_id = {session:String} OR root_session_id = {session:String})`;

const SESSION_USAGE_MATCH = `(
    session_id = {session:String}
    OR session_id IN (
        SELECT DISTINCT session_id
        FROM ${TOOL_CALLS_TABLE}
        WHERE harness = {harness:String} AND root_session_id = {session:String} AND session_id != ''
    )
    OR (
        session_id = ''
        AND trace_id != ''
        AND trace_id IN (
            SELECT DISTINCT trace_id
            FROM ${USAGE_EVENTS_TABLE}
            WHERE harness = {harness:String} AND session_id = {session:String} AND trace_id != ''
        )
    )
)`;

const SESSION_CALLS_FILTER = `harness = {harness:String} AND ${SESSION_TOOL_MATCH}
    AND (
        {task_id:String} = ''
        OR task_id = {task_id:String}
        OR (
            task_id = ''
            AND {after_ts:String} != ''
            AND substring(toString(ts), 1, 19) >= {after_ts:String}
            AND ({before_ts:String} = '' OR substring(toString(ts), 1, 19) < {before_ts:String})
        )
    )
    AND ({outcome:String} = '' OR outcome = {outcome:String})`;

const SESSION_SIGNALS_FILTER = `harness = {harness:String} AND session_id = {session:String} AND signal != 'prompt'
    AND (
        {turn_id:String} = ''
        OR turn_id = {turn_id:String}
        OR (
            turn_id = ''
            AND {after_ts:String} != ''
            AND substring(toString(ts), 1, 19) >= {after_ts:String}
            AND ({before_ts:String} = '' OR substring(toString(ts), 1, 19) < {before_ts:String})
        )
    )
    AND ({signal_type:String} = '' OR signal = {signal_type:String})`;

const SESSION_SAFETY_SELECT = `SELECT toString(ts) AS at, event_family, kind, surface,
    toString(tool_name) AS tool_name,
    if(command_head != '' AND NOT startsWith(toString(command_head), '-') AND toString(command_head) != '_' AND NOT endsWith(toString(command_head), ')'), toString(command_head), '') AS command_head,
    detail,
    toString(snippet) AS snippet,
    targets,
    if(toString(exposure_tier) != '', toString(exposure_tier), 'compromise') AS exposure_tier,
    toString(rule_id) AS rule_id
FROM ${SAFETY_EVENTS_TABLE}`;

const SESSION_SAFETY_FILTER = `harness = {harness:String} AND session_id = {session:String}
    AND ({after_ts:String} = '' OR substring(toString(ts), 1, 19) >= {after_ts:String})
    AND ({before_ts:String} = '' OR substring(toString(ts), 1, 19) < {before_ts:String})
    AND ({event_family:String} = '' OR event_family = {event_family:String})
    AND ({exposure_tier:String} IN ('', 'all') OR if(toString(exposure_tier) != '', toString(exposure_tier), 'compromise') = {exposure_tier:String})`;

export const SESSION_CALLS_PAGE_QUERIES = {
  rows: `${SESSION_CALLS_SELECT} WHERE ${SESSION_CALLS_FILTER} ORDER BY ts LIMIT {limit:UInt32} OFFSET {offset:UInt32}`,
  total: `SELECT count() AS total FROM ${TOOL_CALLS_TABLE} WHERE ${SESSION_CALLS_FILTER}`,
} satisfies ViewQueries;

export const SESSION_SIGNALS_PAGE_QUERIES = {
  rows: `${SESSION_SIGNALS_SELECT} WHERE ${SESSION_SIGNALS_FILTER} ORDER BY ts LIMIT {limit:UInt32} OFFSET {offset:UInt32}`,
  total: `SELECT count() AS total FROM ${USER_SIGNALS_TABLE} WHERE ${SESSION_SIGNALS_FILTER}`,
} satisfies ViewQueries;

export const SESSION_SAFETY_PAGE_QUERIES = {
  rows: `${SESSION_SAFETY_SELECT} WHERE ${SESSION_SAFETY_FILTER} ORDER BY ts ASC LIMIT {limit:UInt32} OFFSET {offset:UInt32}`,
  total: `SELECT count() AS total FROM ${SAFETY_EVENTS_TABLE} WHERE ${SESSION_SAFETY_FILTER}`,
} satisfies ViewQueries;

export const SESSION_QUERIES: ViewQueries = {
  tasks: `SELECT task_id, toString(start_ts) AS started, duration_seconds,
    project_bucket, bucket_class, model, effort, service_tier,
    model_steps,
    toUInt64(toFloat64(coalesce(input_tokens, 0))) AS input_tokens,
    toUInt64(toFloat64(coalesce(output_tokens, 0))) AS output_tokens,
    toUInt64(toFloat64(coalesce(input_tokens, 0)) + toFloat64(coalesce(output_tokens, 0))) AS total_tokens,
    reasoning_tokens,
    tool_calls, failed_tool_calls, edit_calls, edited_source_code, verify_calls,
    verify_depth, verified_after_last_edit, abandoned_red_verify,
    behavioral_regime, outcome_state, is_structural_clean, is_clean_interactive,
    interrupted, steered, errored, ended_on_failed_tool,
    task_type, corrected_next, correction_kind_next AS correction_kind,
    friction_target_next, proactive_gap_next, handoff_intent_next, rework_severity_next,
    sentiment_next, cost_usd, subagent_cost_usd, blind_edited_files, read_edit_ratio
FROM ${TASK_DIAGNOSTICS_TABLE}
WHERE harness = {harness:String} AND session_id = {session:String}
ORDER BY start_ts`,
  usage: `SELECT model, effort, count() AS operations, sum(input_tokens) AS input, sum(cached_input) AS cached,
    sum(output_tokens) AS output, sum(reasoning_tokens) AS reasoning
FROM ${USAGE_EVENTS_TABLE} WHERE harness = {harness:String} AND ${SESSION_USAGE_MATCH}
GROUP BY model, effort ORDER BY input DESC`,
  calls: `${SESSION_CALLS_SELECT} WHERE harness = {harness:String} AND ${SESSION_TOOL_MATCH} ORDER BY ts LIMIT ${SESSION_PAGE_SIZE}`,
  model_calls: `SELECT outcome, error_class, count() AS n,
    if(countIf(ttft_seconds IS NOT NULL AND ttft_seconds > 0) > 0, quantileExactIf(0.5)(ttft_seconds, ttft_seconds IS NOT NULL AND ttft_seconds > 0), NULL) AS ttft_p50,
    if(countIf(duration_seconds IS NOT NULL AND duration_seconds >= 0.1) > 0, quantileExactIf(0.5)(duration_seconds, duration_seconds IS NOT NULL AND duration_seconds >= 0.1), NULL) AS p50
FROM ${MODEL_CALLS_TABLE} WHERE harness = {harness:String} AND session_id = {session:String}
GROUP BY outcome, error_class ORDER BY n DESC`,
  call_outcomes: `SELECT outcome, count() AS n
FROM ${TOOL_CALLS_TABLE} WHERE harness = {harness:String} AND ${SESSION_TOOL_MATCH} AND outcome != ''
GROUP BY outcome ORDER BY outcome`,
  signal_types: `SELECT signal, count() AS n
FROM ${USER_SIGNALS_TABLE} WHERE harness = {harness:String} AND session_id = {session:String} AND signal != 'prompt' AND signal != ''
GROUP BY signal ORDER BY n DESC, signal`,
  signals: `${SESSION_SIGNALS_SELECT} WHERE harness = {harness:String} AND session_id = {session:String} AND signal != 'prompt'
ORDER BY ts LIMIT ${SESSION_PAGE_SIZE}`,
  safety: `${SESSION_SAFETY_SELECT}
WHERE harness = {harness:String} AND session_id = {session:String}
ORDER BY ts ASC
LIMIT ${SESSION_PAGE_SIZE}`,
  safety_summary: `SELECT
    event_family,
    if(toString(exposure_tier) != '', toString(exposure_tier), 'compromise') AS exposure_tier,
    count() AS n
FROM ${SAFETY_EVENTS_TABLE}
WHERE harness = {harness:String} AND session_id = {session:String}
GROUP BY event_family, exposure_tier`,
  head_counts: `SELECT
    (SELECT count() FROM ${TASK_DIAGNOSTICS_TABLE} WHERE harness = {harness:String} AND session_id = {session:String}) AS tasks,
    tc.calls AS calls, tc.failed AS failed, us.signals AS signals,
    (SELECT count() FROM ${SAFETY_EVENTS_TABLE} WHERE harness = {harness:String} AND session_id = {session:String}) AS safety_events,
    coalesce(
        nullIf(tc.host_name, ''),
        nullIf((SELECT anyIf(toString(host_name), host_name != '') FROM ${USAGE_EVENTS_TABLE} WHERE harness = {harness:String} AND ${SESSION_USAGE_MATCH}), ''),
        nullIf((SELECT anyIf(toString(host_name), host_name != '') FROM ${MODEL_CALLS_TABLE} WHERE harness = {harness:String} AND session_id = {session:String}), ''),
        nullIf(us.host_name, ''), ''
    ) AS host_name
FROM (SELECT count() AS calls, countIf(outcome = 'failed') AS failed, anyIf(toString(host_name), host_name != '') AS host_name FROM ${TOOL_CALLS_TABLE} WHERE harness = {harness:String} AND ${SESSION_TOOL_MATCH}) AS tc
CROSS JOIN (SELECT countIf(signal != 'prompt') AS signals, anyIf(toString(host_name), host_name != '') AS host_name FROM ${USER_SIGNALS_TABLE} WHERE harness = {harness:String} AND session_id = {session:String}) AS us`,
};
