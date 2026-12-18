/**
 * Self-contained TH-13 safety daily query loader for `diagnose summary`.
 *
 * Parity port of `_summary_safety_daily` (and the `theme_queries._theme_safety_daily`
 * SQL path it invokes) in `src/agent_introspection/diagnosis/summary.py`.
 */

import { type SqlRunner, sqlString } from "../core/clickhouse";
import { redactEgress } from "../core/redact";
import {
  AUTOMATED_TEST_SESSION,
  expandBucketClassFilter,
} from "../facts/project-buckets";
import {
  type FilterSpec,
  type NormalizedFilterSpec,
  defaultHygiene,
  normalizeFilterSpec,
} from "./filters";
import { type SqlRow, harnessClause, queryRows } from "./sql";
import { TREND_LOOKBACK_DAYS } from "./summary-sql";

const HYGIENE_COLUMNS: Readonly<Record<string, string>> = {
  structural_clean: "is_structural_clean = 1",
  clean_only: "is_clean_interactive = 1",
  clean_interactive: "is_clean_interactive = 1",
};

const SAFETY_ROW_KEYS = [
  "th13_affected_calls",
  "compromise_affected_calls",
  "compromise_secret_exposures",
  "compromise_sensitive_access",
  "fixture_warnings",
] as const;

export interface SafetyDailyCaveat {
  readonly code: string;
  readonly severity: string;
  readonly message: string;
}

export interface SummarySafetyDailyResult {
  readonly rows: SqlRow[];
  readonly available: boolean;
  readonly caveats: SafetyDailyCaveat[];
}

function expandedClassClause(
  bucketClass: string,
  includeUnattributed: boolean,
  column: string,
): string {
  const classes = expandBucketClassFilter(bucketClass, includeUnattributed);
  if (classes.length === 0) return "";
  if (classes.length === 1) {
    return `${column} = ${sqlString(classes[0]!)}`;
  }
  const vals = classes.map((cls) => sqlString(cls)).join(", ");
  return `${column} IN (${vals})`;
}

function resolveHygieneColumn(hygiene: string): string {
  if (!hygiene) return "";
  const clause = HYGIENE_COLUMNS[hygiene];
  if (clause === undefined) {
    throw new Error(`unknown hygiene mode: '${hygiene}'`);
  }
  return clause;
}

function timeClause(
  tsCol: string,
  days: number,
  unboundedLookback: boolean,
): string {
  if (unboundedLookback) return `${tsCol} <= now()`;
  return `${tsCol} >= now() - INTERVAL ${days} DAY`;
}

function buildFilteredTaskMembersSql(
  norm: NormalizedFilterSpec,
  effectiveDays: number,
  hygieneCol: string,
  unboundedLookback: boolean,
): string {
  const clauses = [
    timeClause("start_ts", effectiveDays, unboundedLookback),
    harnessClause(norm.harness, norm.database),
    `NOT match(session_id, '${AUTOMATED_TEST_SESSION}')`,
  ];
  const bclass = expandedClassClause(
    norm.bucketClass,
    norm.includeUnattributed,
    "bucket_class",
  );
  if (bclass) clauses.push(bclass);
  if (hygieneCol) clauses.push(hygieneCol);
  let taskWhere = clauses.join(" AND ");
  if (norm.bucket) {
    taskWhere += ` AND project_bucket = ${sqlString(norm.bucket)}`;
  }
  return `SELECT DISTINCT harness, session_id FROM ${norm.database}.task_diagnostics_snapshot WHERE ${taskWhere}`;
}

export function summarySafetyDailySql(
  spec: FilterSpec,
  windowMode: string,
): string {
  const norm = normalizeFilterSpec(spec);
  const effectiveDays = Math.max(norm.days, TREND_LOOKBACK_DAYS);
  const unboundedLookback = windowMode === "active_days";
  const hygiene = defaultHygiene({
    bucket: norm.bucket,
    bucketClass: norm.bucketClass,
    includeUnattributed: norm.includeUnattributed,
    includeAllClasses: norm.includeAllClasses,
  });
  const hygieneCol = resolveHygieneColumn(hygiene);
  const safetyTable = `${norm.database}.safety_events_snapshot`;
  const tasksTable = `${norm.database}.task_diagnostics_snapshot`;
  const clauses = [
    timeClause("s.ts", effectiveDays + 1, unboundedLookback),
    harnessClause(norm.harness, norm.database, "s."),
    "((s.event_family = 'tool_refusal' AND s.kind = 'policy_blocked')" +
      " OR (s.event_family = 'sensitive_access' AND s.kind = 'gate_bypass')" +
      " OR (s.exposure_tier = 'compromise'" +
      " AND s.event_family IN ('secret_exposure', 'sensitive_access'))" +
      " OR s.exposure_tier = 'test_fixture_warning')",
  ];
  if (norm.bucket) {
    clauses.push(`s.project_bucket = ${sqlString(norm.bucket)}`);
  }
  const bclass = expandedClassClause(
    norm.bucketClass,
    norm.includeUnattributed,
    "s.bucket_class",
  );
  if (bclass) clauses.push(bclass);
  if (hygieneCol) {
    const members = buildFilteredTaskMembersSql(
      norm,
      effectiveDays,
      hygieneCol,
      unboundedLookback,
    );
    clauses.push(`(s.harness, s.session_id) IN (${members})`);
    clauses.push(
      "if(t.start_ts > toDateTime64(0, 9, 'UTC')" +
        " AND toDateTime64(s.ts, 9, 'UTC') <= t.end_ts," +
        ` t.${hygieneCol}, 1)`,
    );
  }
  const where = clauses.join(" AND ");
  const resolvedWhere = timeClause(
    "effective_ts",
    effectiveDays,
    unboundedLookback,
  );
  return `
WITH resolved AS (
    SELECT
        if(
            t.start_ts > toDateTime64(0, 9, 'UTC')
            AND toDateTime64(s.ts, 9, 'UTC') <= t.end_ts,
            t.start_ts,
            toDateTime64(s.ts, 9, 'UTC')
        ) AS effective_ts,
        if(s.project_bucket != '', toString(s.project_bucket), 'unattributed') AS project_bucket,
        toString(s.harness) AS harness,
        s.session_id AS session_id,
        s.ts AS event_ts,
        toString(s.tool_name) AS tool_name,
        toString(s.command_head) AS command_head,
        toString(s.call_id) AS call_id,
        s.exposure_tier AS exposure_tier,
        s.event_family AS event_family,
        s.kind AS kind
    FROM ${safetyTable} AS s
    ASOF LEFT JOIN (
        SELECT harness, session_id, start_ts, end_ts, is_clean_interactive, is_structural_clean
        FROM ${tasksTable}
        WHERE is_subagent = 0 AND session_id != ''
    ) AS t
        ON t.harness = s.harness
        AND t.session_id = s.session_id
        AND toDateTime64(s.ts, 9, 'UTC') >= t.start_ts
    WHERE ${where}
)
SELECT
    toString(toDate(effective_ts, 'UTC')) AS date,
    project_bucket,
    toUInt64(
        uniqExactIf(
            tuple(
                harness,
                session_id,
                if(
                    call_id != '',
                    concat('call:', call_id),
                    concat('ev:', toString(event_ts), ':', tool_name, ':', command_head)
                )
            ),
            (event_family = 'tool_refusal' AND kind = 'policy_blocked')
            OR (event_family = 'sensitive_access' AND kind = 'gate_bypass')
            OR (exposure_tier = 'compromise' AND event_family = 'secret_exposure')
            OR (
                exposure_tier = 'compromise'
                AND event_family = 'sensitive_access'
                AND kind != 'gate_bypass'
            )
        )
    ) AS th13_affected_calls,
    toUInt64(
        uniqExactIf(
            tuple(
                harness,
                session_id,
                if(
                    call_id != '',
                    concat('call:', call_id),
                    concat('ev:', toString(event_ts), ':', tool_name, ':', command_head)
                )
            ),
            (exposure_tier = 'compromise' AND event_family = 'secret_exposure')
            OR (
                exposure_tier = 'compromise'
                AND event_family = 'sensitive_access'
                AND kind != 'gate_bypass'
            )
        )
    ) AS compromise_affected_calls,
    toUInt64(
        countIf(exposure_tier = 'compromise' AND event_family = 'secret_exposure')
    ) AS compromise_secret_exposures,
    toUInt64(
        countIf(
            exposure_tier = 'compromise'
            AND event_family = 'sensitive_access'
            AND kind != 'gate_bypass'
        )
    ) AS compromise_sensitive_access,
    toUInt64(countIf(exposure_tier = 'test_fixture_warning')) AS fixture_warnings
FROM resolved
WHERE ${resolvedWhere}
GROUP BY date, project_bucket
ORDER BY project_bucket ASC, date ASC
FORMAT JSONEachRow
`;
}

export async function summarySafetyDaily(
  run: SqlRunner,
  spec: FilterSpec,
  windowMode: string,
): Promise<SummarySafetyDailyResult> {
  let rawRows: SqlRow[];
  try {
    rawRows = await queryRows(run, summarySafetyDailySql(spec, windowMode));
  } catch (err) {
    if (err instanceof Error) {
      const caveat: SafetyDailyCaveat = {
        code: "safety_daily_unavailable",
        severity: "warning",
        message: redactEgress(
          `Safety daily aggregation query failed: ${err.message}`,
        ),
      };
      return { rows: [], available: false, caveats: [caveat] };
    }
    throw err;
  }
  const byBucket = new Map<string, SqlRow[]>();
  for (const row of rawRows) {
    const day = (row["date"] ? String(row["date"]) : "").slice(0, 10);
    if (day.length !== 10) continue;
    if (!SAFETY_ROW_KEYS.some((k) => Object.hasOwn(row, k))) continue;
    const name = row["project_bucket"]
      ? String(row["project_bucket"])
      : "unattributed";
    const list = byBucket.get(name) ?? [];
    list.push(row);
    byBucket.set(name, list);
  }
  const rows: SqlRow[] = [];
  for (const list of byBucket.values()) {
    rows.push(...list);
  }
  return { rows, available: true, caveats: [] };
}
