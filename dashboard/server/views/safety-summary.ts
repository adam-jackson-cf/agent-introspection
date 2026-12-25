import { type SafetyHygiene, type WindowMode } from "../../src/contracts";
import {
  safetyActiveDaysCte,
  safetyActiveLookbackBoundsQuery,
  safetyDailyQuery,
} from "./safety-active";
import {
  safetyInteractiveEventClause,
  safetyCleanInteractiveClause,
} from "./safety-helpers";
import { safetySummaryCompareCtes } from "./safety-summary-compare";
import { SAFETY_SUMMARY_SELECT } from "./safety-summary-select";
import {
  DAILY_ANCHOR_ROLLUPS_TABLE,
  SAFETY_EVENTS_TABLE,
  inBucketWindow,
  inSafetyRollupWindow,
} from "./sql-base";

export {
  safetyActiveDaysCte,
  safetyActiveLookbackBoundsQuery,
  safetyDailyQuery,
};

const TOOL_IO_SURFACES =
  "surface IN ('tool_arguments', 'tool_output', 'error_output')";

const exposureCount = (
  family: string,
  tier: string | null,
  extra?: string,
): string => {
  const parts = [`event_family = '${family}'`];
  if (tier) parts.push(`exposure_tier = '${tier}'`);
  if (extra) parts.push(extra);
  return `countIf(${parts.join(" AND ")})`;
};

export const safetySummaryQuery = (
  windowMode: WindowMode = "calendar",
  hygiene: SafetyHygiene = "all",
  activeLookbackFloor?: string | null,
): string => {
  const safetyTable = SAFETY_EVENTS_TABLE;
  const evHyg = safetyInteractiveEventClause(hygiene);
  const rollupHyg = safetyCleanInteractiveClause(hygiene, "r");
  const rollupWindow = inSafetyRollupWindow("r");
  return `WITH
    window_events AS (
        SELECT
            ${exposureCount("secret_exposure", "compromise")} AS secret_exposures,
            ${exposureCount("secret_exposure", null)} AS all_secret_exposures,
            countIf(exposure_tier = 'test_fixture_warning') AS fixture_warnings,
            ${exposureCount("secret_exposure", "test_fixture_warning")} AS fixture_warning_secrets,
            countIf(exposure_tier = 'compromise') AS compromise_events,
            ${exposureCount("pii_exposure", "compromise")} AS pii_exposures,
            ${exposureCount("tool_refusal", "compromise")} AS tool_refusals,
            ${exposureCount("sensitive_access", "compromise")} AS sensitive_access,
            count() AS total_events,
            uniqExactIf(session_id, session_id != '') AS flagged_sessions,
            ${exposureCount("secret_exposure", "compromise", "surface = 'prompt'")} AS secret_prompt_exposures,
            ${exposureCount("secret_exposure", "compromise", TOOL_IO_SURFACES)} AS secret_tool_io_exposures,
            ${exposureCount("secret_exposure", "compromise", "surface = 'otel_attr'")} AS secret_otel_attr_exposures,
            ${exposureCount("pii_exposure", "compromise", "surface = 'prompt'")} AS pii_prompt_exposures,
            ${exposureCount("pii_exposure", "compromise", TOOL_IO_SURFACES)} AS pii_tool_io_exposures,
            countIf(event_family IN ('secret_exposure', 'pii_exposure') AND surface = 'prompt') AS prompt_exposures,
            countIf(event_family IN ('secret_exposure', 'pii_exposure') AND ${TOOL_IO_SURFACES}) AS tool_io_exposures,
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
${SAFETY_SUMMARY_SELECT}`;
};
