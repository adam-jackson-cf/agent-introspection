import { type SafetyHygiene, type WindowMode } from "../../src/contracts";
import { DEFAULT_PRIOR_DAYS, DEFAULT_RECENT_DAYS } from "../trend-classifier";
import {
  CLEAN_DEFAULT_SCOPE,
  END,
  SAFETY_EVENTS_TABLE,
  TASK_DIAGNOSTICS_TABLE,
  bucketScope,
  harnessFilter,
} from "./sql-base";

export const SAFETY_TASK_ATTRIBUTED_DATE = `if(
                t.start_ts > toDateTime64(0, 9, 'UTC')
                AND toDateTime64(se.ts, 9, 'UTC') <= t.end_ts,
                toDate(t.start_ts, 'UTC'),
                toDate(se.ts, 'UTC')
            )`;

export const SAFETY_TASK_ASOF_JOIN = `ASOF LEFT JOIN (
            SELECT harness, session_id, start_ts, end_ts, is_clean_interactive
            FROM ${TASK_DIAGNOSTICS_TABLE}
            WHERE is_subagent = 0 AND session_id != ''
        ) AS t
            ON t.harness = se.harness
            AND t.session_id = se.session_id
            AND toDateTime64(se.ts, 9, 'UTC') >= t.start_ts`;

export const safetyHygieneFilter = (hygiene?: SafetyHygiene): string => {
  if (hygiene === "all") return "1";
  const cleanSessions = `SELECT toString(td_hyg.harness), td_hyg.session_id
                FROM ${TASK_DIAGNOSTICS_TABLE} AS td_hyg
                WHERE ${harnessFilter("td_hyg.harness")} AND td_hyg.is_clean_interactive = 1 AND td_hyg.session_id != ''`;
  if (hygiene === "interactive") {
    return `(se.session_id != '' AND (toString(se.harness), se.session_id) IN (${cleanSessions}))`;
  }
  return `(NOT ${CLEAN_DEFAULT_SCOPE} OR (se.session_id != '' AND (toString(se.harness), se.session_id) IN (${cleanSessions})))`;
};

export const SAFETY_COMPROMISE_AFFECTED_CALLS = `toFloat64(uniqExactIf(
                tuple(
                    toString(se.harness),
                    se.session_id,
                    if(
                        toString(se.call_id) != '',
                        concat('call:', toString(se.call_id)),
                        concat('ev:', toString(se.ts), ':', toString(se.tool_name), ':', toString(se.command_head))
                    )
                ),
                (se.event_family = 'sensitive_access' AND se.kind = 'gate_bypass')
                OR (se.event_family = 'secret_exposure' AND se.exposure_tier = 'compromise')
                OR (se.event_family = 'sensitive_access' AND se.exposure_tier = 'compromise' AND se.kind != 'gate_bypass')
            ))`;

const ISO_DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
export const validActiveFloor = (
  floor: string | null | undefined,
): string | null => (floor && ISO_DAY_RE.test(floor) ? floor : null);

export const safetyTsFloorClause = (
  col: string,
  activeLookbackFloor?: string | null,
): string => {
  const floor = validActiveFloor(activeLookbackFloor);
  return floor
    ? `${col} >= toDateTime64('${floor} 00:00:00', 3, 'UTC') AND `
    : "";
};

export const safetyDailyCompromiseCte = (
  windowMode: WindowMode,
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
        FROM ${SAFETY_EVENTS_TABLE} AS se
        ${SAFETY_TASK_ASOF_JOIN}
        WHERE ${lowerBound}toDate(se.ts) <= toDate(${END} - INTERVAL 1 SECOND) + INTERVAL 1 DAY
            AND ${harnessFilter("se.harness")} AND ${bucketScope("se")}
            AND ${safetyHygieneFilter(hygiene)}
        GROUP BY date
        HAVING date <= toDate(${END} - INTERVAL 1 SECOND) AND safety_compromise_events > 0
    ),`;
};

export const safetyInteractiveEventClause = (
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

export const safetyCleanInteractiveClause = (
  hygiene: SafetyHygiene,
  alias = "",
): string => {
  if (hygiene !== "interactive") return "";
  const p = alias ? `${alias}.` : "";
  return ` AND ${p}is_clean_interactive = 1`;
};
