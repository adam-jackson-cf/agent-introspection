import { type SafetyHygiene, type WindowMode } from "../../src/contracts";
import { safetyActiveDaysCte } from "./safety-active";
import {
  safetyInteractiveEventClause,
  safetyCleanInteractiveClause,
  safetyTsFloorClause,
} from "./safety-helpers";
import {
  DAILY_ANCHOR_ROLLUPS_TABLE,
  END,
  HARNESS_FILTER,
  bucketScope,
  harnessFilter,
} from "./sql-base";

export const safetySummaryCompareCtes = (
  safetyTable: string,
  windowMode: WindowMode,
  hygiene: SafetyHygiene,
  activeLookbackFloor?: string | null,
): string => {
  const rollupHyg = safetyCleanInteractiveClause(hygiene, "r");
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
