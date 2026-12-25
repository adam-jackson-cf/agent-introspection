import { BUCKET_CLASSES, type WindowMode } from "../../src/contracts";
import {
  OVERVIEW_BY_HARNESS,
  OVERVIEW_COST_BY_WORK_TYPE,
  OVERVIEW_COST_DRAG,
  OVERVIEW_PROJECT_PROFILES,
  overviewCostDriversQuery,
} from "./overview-cost";
import { overviewThemeHealthQuery } from "./overview-health";
import {
  OVERVIEW_POCKET_SPECS,
  overviewThemePocketsQuery,
} from "./overview-pockets";
import { overviewTrendsQuery } from "./overview-trends";
import {
  DAILY_ANCHOR_ROLLUPS_TABLE,
  WINDOW_SCOPE_TOTALS,
  inCleanRollupWindow,
  orderRank,
  rateOf,
  type ViewQueries,
} from "./sql-base";
import {
  ASSISTANT_CORRECTION_DEN,
  ASSISTANT_CORRECTION_DEN_INT,
  ASSISTANT_CORRECTION_NUM,
  ASSISTANT_CORRECTION_NUM_INT,
  EXPLICIT_OUTCOME_DEN,
} from "./trend-specs";

export {
  OVERVIEW_POCKET_SPECS,
  overviewThemeHealthQuery,
  overviewThemePocketsQuery,
  overviewTrendsQuery,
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

export const overviewQueries = (
  windowMode: WindowMode,
  activeLookbackFloor?: string | null,
): ViewQueries => ({
  theme_health: overviewThemeHealthQuery(windowMode, activeLookbackFloor),
  theme_pockets: overviewThemePocketsQuery(windowMode),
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
