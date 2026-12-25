import { type SafetyHygiene, type WindowMode } from "../../src/contracts";
import { buildSafetySessionsQuery } from "../safety-sessions-query";
import {
  safetyByHarnessQuery,
  safetyByKindQuery,
  safetyByModelQuery,
  safetyByProjectQuery,
  safetyByTaskTypeQuery,
  safetyByToolQuery,
} from "./safety-breakdowns";
import {
  safetyInteractiveEventClause,
  safetyCleanInteractiveClause,
} from "./safety-helpers";
import {
  safetyActiveLookbackBoundsQuery,
  safetyDailyQuery,
  safetySummaryQuery,
} from "./safety-summary";
import {
  END,
  HARNESS_FILTER,
  SAFETY_EVENTS_TABLE,
  START,
  TASK_DIAGNOSTICS_TABLE,
  WINDOW_SCOPE_TOTALS,
  bucketScope,
  harnessFilter,
  type ViewQueries,
} from "./sql-base";
import { themeTrendQuery } from "./trend-query";

export {
  safetyActiveLookbackBoundsQuery,
  safetyByHarnessQuery,
  safetyByKindQuery,
  safetyByModelQuery,
  safetyByProjectQuery,
  safetyByTaskTypeQuery,
  safetyByToolQuery,
  safetySummaryQuery,
};

const safetySessionsQuery = (hygiene: SafetyHygiene): string =>
  buildSafetySessionsQuery({
    taskDiagnosticsTable: TASK_DIAGNOSTICS_TABLE,
    safetyEventsTable: SAFETY_EVENTS_TABLE,
    start: START,
    end: END,
    harnessFilter: HARNESS_FILTER,
    eventHarnessFilter: harnessFilter("e.harness"),
    bucketScope: bucketScope(),
    eventBucketScope: bucketScope("e"),
    taskHygiene: safetyCleanInteractiveClause(hygiene),
    eventHygiene: safetyInteractiveEventClause(hygiene, "e"),
  });

export const safetyQueries = (
  windowMode: WindowMode = "calendar",
  hygiene: SafetyHygiene = "all",
  activeLookbackFloor?: string | null,
): ViewQueries => ({
  trend: themeTrendQuery("safety", windowMode, activeLookbackFloor, hygiene),
  scope_totals: WINDOW_SCOPE_TOTALS,
  summary: safetySummaryQuery(windowMode, hygiene, activeLookbackFloor),
  daily: safetyDailyQuery(hygiene),
  by_kind: safetyByKindQuery(windowMode, hygiene, activeLookbackFloor),
  by_project: safetyByProjectQuery(hygiene),
  by_harness: safetyByHarnessQuery(hygiene),
  by_tool: safetyByToolQuery(hygiene),
  by_task_type: safetyByTaskTypeQuery(hygiene),
  by_model: safetyByModelQuery(hygiene),
  sessions: safetySessionsQuery(hygiene),
});
