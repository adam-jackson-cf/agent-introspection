/**
 * Daily anchor rollups completeness, freshness, and refresher health checks
 * for `doctor`.
 * Ported from `src/agent_introspection/host/doctor.py`.
 */

import { sqlString, type SqlRunner } from "../core/clickhouse";
import { DATABASE } from "../facts/registry";
import {
  ROLLUP_HISTORY_REFRESHER,
  ROLLUP_TABLE,
  ROLLUP_TODAY_REFRESHER,
} from "../facts/rollups";
import { isQueryParseError, refresherRowIssue } from "./doctor-checks-facts";
import { check, type Check } from "./doctor-harness";
import {
  doctorCmd,
  errorName,
  noRunReason,
  parseJsonRows,
  ROLLUP_REFRESHERS,
  ROLLUP_STALE_LAG_DAYS,
  type DoctorState,
} from "./doctor-types";

const ISO_DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const MS_PER_DAY = 86_400_000;

function parseIsoDayNumber(raw: unknown): number | null {
  if (typeof raw !== "string" || raw.length < 10) return null;
  const match = ISO_DATE_RE.exec(raw.slice(0, 10));
  if (match === null) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const dt = new Date(Date.UTC(year, month - 1, day));
  const valid =
    dt.getUTCFullYear() === year &&
    dt.getUTCMonth() === month - 1 &&
    dt.getUTCDate() === day;
  return valid ? Math.trunc(dt.getTime() / MS_PER_DAY) : null;
}

function todayUtcDayNumber(): number {
  const now = new Date();
  return Math.trunc(
    Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()) /
      MS_PER_DAY,
  );
}

async function queryRollupSummary(
  run: SqlRunner,
): Promise<Record<string, unknown>> {
  const raw = await run(
    "SELECT count() AS rows, uniqExact(date) AS active_days, " +
      "if(count() > 0, toString(min(date)), '') AS min_date, " +
      "if(count() > 0, toString(max(date)), '') AS max_date " +
      `FROM ${DATABASE}.${ROLLUP_TABLE} FINAL WHERE tasks > 0 FORMAT JSONEachRow`,
  );
  return (
    parseJsonRows(raw)[0] ?? {
      rows: 0,
      active_days: 0,
      min_date: "",
      max_date: "",
    }
  );
}

async function querySnapshotSummary(
  run: SqlRunner,
): Promise<Record<string, unknown>> {
  const raw = await run(
    "SELECT count() AS rows, " +
      "if(count() > 0, toString(toDate(max(start_ts), 'UTC')), '') AS max_date " +
      `FROM ${DATABASE}.task_diagnostics_snapshot FORMAT JSONEachRow`,
  );
  return parseJsonRows(raw)[0] ?? { rows: 0, max_date: "" };
}

async function queryRollupRefreshers(
  run: SqlRunner,
): Promise<Record<string, unknown>[]> {
  const names = ROLLUP_REFRESHERS.map(sqlString).join(", ");
  const raw = await run(
    "SELECT view, status, last_success_time, last_refresh_time, exception " +
      `FROM system.view_refreshes WHERE database = '${DATABASE}' AND view IN (${names}) ` +
      "ORDER BY view FORMAT JSONEachRow",
  );
  return parseJsonRows(raw);
}

export function rollupRefresherIssues(
  refreshers: readonly Readonly<Record<string, unknown>>[],
  requirePresent: boolean,
): string[] {
  const byView = new Map<string, Readonly<Record<string, unknown>>>();
  for (const row of refreshers) {
    const view = row["view"];
    if (view) byView.set(String(view), row);
  }
  const issues: string[] = [];
  for (const name of ROLLUP_REFRESHERS) {
    const row = byView.get(name);
    if (row === undefined) {
      if (requirePresent) {
        issues.push(`${name} missing from system.view_refreshes`);
      }
      continue;
    }
    const found = refresherRowIssue(name, row);
    if (found !== null) issues.push(found[1]);
  }
  return issues;
}

export function rollupStalenessIssue(
  rollupMax: string,
  snapshotMax: string,
  snapshotRows: number,
  todayDayNumber: number = todayUtcDayNumber(),
): string | null {
  if (snapshotRows <= 0) return null;
  const rDay = parseIsoDayNumber(rollupMax);
  const sDay = parseIsoDayNumber(snapshotMax);
  if (rDay === null || sDay === null) return null;
  const lag = sDay - rDay;
  if (lag > ROLLUP_STALE_LAG_DAYS || (lag >= 1 && sDay < todayDayNumber)) {
    return (
      `latest rollup date ${rollupMax} lags task_diagnostics_snapshot ` +
      `(${snapshotMax}) by ${lag} day(s)`
    );
  }
  return null;
}

function rollupRefreshFix(state: DoctorState): string {
  const historyCmd = doctorCmd(
    state.options,
    `facts refresh ${ROLLUP_HISTORY_REFRESHER}`,
  );
  const todayCmd = doctorCmd(
    state.options,
    `facts refresh ${ROLLUP_TODAY_REFRESHER}`,
  );
  const installCmd = doctorCmd(state.options, "facts install");
  return `run \`${historyCmd}\` and \`${todayCmd}\` (or \`${installCmd}\`)`;
}

async function missingRollupsCheck(
  state: DoctorState,
  run: SqlRunner,
  error: unknown,
): Promise<Check> {
  const installCmd = doctorCmd(state.options, "facts install");
  let snapshot: Record<string, unknown>;
  try {
    snapshot = await querySnapshotSummary(run);
  } catch (snapError) {
    if (isQueryParseError(snapError)) {
      return check(
        "daily_anchor_rollups",
        "info",
        `not checked: ${errorName(error)}`,
        `run \`${installCmd}\` if the facts store is not set up yet`,
      );
    }
    throw snapError;
  }
  const snapRows = Number(snapshot["rows"] ?? 0);
  if (snapRows > 0) {
    return check(
      "daily_anchor_rollups",
      "fail",
      `introspection.${ROLLUP_TABLE} is missing or unreadable ` +
        `(${errorName(error)}) while task_diagnostics_snapshot has ${snapRows} rows`,
      `run \`${installCmd}\` to create and populate daily_anchor_rollups`,
      { snapshot_rows: snapRows },
    );
  }
  return check(
    "daily_anchor_rollups",
    "warn",
    `introspection.${ROLLUP_TABLE} is missing or unreadable (${errorName(error)})`,
    `run \`${installCmd}\` to create daily_anchor_rollups`,
    { snapshot_rows: 0 },
  );
}

function emptyRollupsCheck(
  state: DoctorState,
  snapRows: number,
  snapMax: string,
  refreshers: readonly Record<string, unknown>[],
): Check {
  const zero = { rows: 0, active_days: 0, min_date: "", max_date: "" };
  if (snapRows > 0) {
    const suffix = snapMax ? ` (latest ${snapMax})` : "";
    return check(
      "daily_anchor_rollups",
      "fail",
      `daily_anchor_rollups is empty while task_diagnostics_snapshot has ${snapRows} rows${suffix}`,
      rollupRefreshFix(state),
      { ...zero, snapshot_rows: snapRows, snapshot_max_date: snapMax },
    );
  }
  const issues = rollupRefresherIssues(refreshers, false);
  if (issues.length > 0) {
    return check(
      "daily_anchor_rollups",
      "warn",
      `daily_anchor_rollups has 0 rows (no tasks yet); ${issues.join("; ")}`,
      rollupRefreshFix(state),
      { ...zero, snapshot_rows: 0 },
    );
  }
  return check(
    "daily_anchor_rollups",
    "pass",
    "no tasks in task_diagnostics_snapshot yet; daily_anchor_rollups has 0 rows",
    "",
    { ...zero, snapshot_rows: 0 },
  );
}

async function safeQuery<T>(fn: () => Promise<T>, fallback: T): Promise<T> {
  try {
    return await fn();
  } catch (error) {
    if (isQueryParseError(error)) return fallback;
    throw error;
  }
}

function readMetrics(
  rollup: Readonly<Record<string, unknown>>,
  snapshot: Readonly<Record<string, unknown>>,
) {
  return {
    rows: Number(rollup["rows"] ?? 0),
    activeDays: Number(rollup["active_days"] ?? 0),
    minDate: String(rollup["min_date"] ?? ""),
    maxDate: String(rollup["max_date"] ?? ""),
    snapRows: Number(snapshot["rows"] ?? 0),
    snapMax: String(snapshot["max_date"] ?? ""),
  };
}

function evaluatePopulatedRollups(
  state: DoctorState,
  m: ReturnType<typeof readMetrics>,
  refreshers: readonly Record<string, unknown>[],
): Check {
  const issues = rollupRefresherIssues(refreshers, true);
  const stale = rollupStalenessIssue(m.maxDate, m.snapMax, m.snapRows);
  if (stale !== null) issues.push(stale);
  const span = m.minDate && m.maxDate ? ` (${m.minDate} to ${m.maxDate})` : "";
  const summary = `${m.rows} rows across ${m.activeDays} active days${span}`;
  const extra = {
    rows: m.rows,
    active_days: m.activeDays,
    min_date: m.minDate,
    max_date: m.maxDate,
    snapshot_rows: m.snapRows,
    snapshot_max_date: m.snapMax,
  };
  return issues.length > 0
    ? check(
        "daily_anchor_rollups",
        "warn",
        `${summary}; ${issues.join("; ")}`,
        rollupRefreshFix(state),
        extra,
      )
    : check(
        "daily_anchor_rollups",
        "pass",
        `${summary}; refreshers scheduled`,
        "",
        extra,
      );
}

export async function dailyAnchorRollupsCheck(
  state: DoctorState,
): Promise<Check> {
  if (state.run === null) {
    return check(
      "daily_anchor_rollups",
      "info",
      `not checked: ${noRunReason(state.config)}`,
    );
  }
  const run = state.run;
  let rollup: Record<string, unknown>;
  try {
    rollup = await queryRollupSummary(run);
  } catch (error) {
    if (isQueryParseError(error)) return missingRollupsCheck(state, run, error);
    throw error;
  }
  const snapshot = await safeQuery(() => querySnapshotSummary(run), {
    rows: 0,
    max_date: "",
  });
  const refreshers = await safeQuery(() => queryRollupRefreshers(run), []);
  const m = readMetrics(rollup, snapshot);
  return m.rows === 0
    ? emptyRollupsCheck(state, m.snapRows, m.snapMax, refreshers)
    : evaluatePopulatedRollups(state, m, refreshers);
}
