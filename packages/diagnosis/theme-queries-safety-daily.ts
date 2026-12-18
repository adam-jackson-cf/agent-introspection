/**
 * ClickHouse TH-13 safety daily aggregation query and loader for Stage 2 theme packets.
 *
 * Parity port of `_theme_safety_daily*` in `src/agent_introspection/diagnosis/theme_queries.py`.
 */

import { type SqlRunner, sqlString } from "../core/clickhouse";
import { SNAPSHOT_DAYS } from "../facts/store";
import { type SqlRow, queryRows } from "./sql";
import {
  type NormalizedThemeFilterSpec,
  type ThemeFilterSpec,
  bucketClassClause,
  filteredTaskMembers,
  hygieneClause,
  isSqlRuntimeError,
  normalizeThemeFilterSpec,
  retainedCleanInteractiveMembers,
  safetySourceExceedsSnapshot,
  shiftIsoTimestampDays,
  themeHarnessClause,
  timeClauses,
  widenSinceForLookback,
} from "./theme-queries-spec";
import { sanitizeText } from "./themes";

export interface ThemeQueryCaveat {
  code: string;
  severity: string;
  message: string;
}

export interface ThemeSafetyDailyOptions {
  readonly lookbackDays?: number | null | undefined;
  readonly unboundedLookback?: boolean | undefined;
  readonly today?: string | Date | undefined;
}

const SAFETY_DAILY_ROW_KEYS = [
  "th13_affected_calls",
  "compromise_affected_calls",
  "compromise_secret_exposures",
  "compromise_sensitive_access",
  "fixture_warnings",
] as const;

function effectiveDailySpec(
  norm: NormalizedThemeFilterSpec,
  lookbackDays: number | null | undefined,
  widenSince: boolean,
  today?: string | Date,
): NormalizedThemeFilterSpec {
  if (lookbackDays === null || lookbackDays === undefined) return norm;
  return {
    ...norm,
    days: Math.max(norm.days, lookbackDays),
    since: widenSince
      ? widenSinceForLookback(norm, lookbackDays, today)
      : norm.since,
    safetyFamilies: [],
    excludePii: false,
    safetyTier: "all",
  };
}

const CLEAN_INTERACTIVE_MODES = new Set(["clean_only", "clean_interactive"]);

function appendDailyHygieneClauses(
  clauses: string[],
  effectiveSpec: NormalizedThemeFilterSpec,
  bucket: string,
  live: boolean,
  unboundedLookback: boolean,
): void {
  const hygiene = hygieneClause(effectiveSpec);
  if (!hygiene) return;
  if (live && CLEAN_INTERACTIVE_MODES.has(effectiveSpec.hygiene)) {
    const members = retainedCleanInteractiveMembers(effectiveSpec, bucket);
    clauses.push(`(toString(s.harness), s.session_id) IN (${members})`);
    return;
  }
  const members = filteredTaskMembers(
    effectiveSpec,
    bucket,
    "harness, session_id",
    {
      useLive: live,
      unboundedLookback,
    },
  );
  clauses.push(`(s.harness, s.session_id) IN (${members})`);
  if (!live) {
    clauses.push(
      `if(t.start_ts > toDateTime64(0, 9, 'UTC') AND toDateTime64(s.ts, 9, 'UTC') <= t.end_ts, t.${hygiene}, 1)`,
    );
  }
}

function buildDailyWhereClause(
  effectiveSpec: NormalizedThemeFilterSpec,
  bucket: string,
  live: boolean,
  unboundedLookback: boolean,
): string {
  const scanUntil = effectiveSpec.until
    ? shiftIsoTimestampDays(effectiveSpec.until, 1)
    : null;
  const scanSpec: NormalizedThemeFilterSpec = {
    ...effectiveSpec,
    days: effectiveSpec.days + 1,
    until: scanUntil,
  };
  const clauses = [
    ...timeClauses(scanSpec, "s.ts", { unboundedLookback }),
    themeHarnessClause(effectiveSpec, "s."),
    "((s.event_family = 'tool_refusal' AND s.kind = 'policy_blocked')" +
      " OR (s.event_family = 'sensitive_access' AND s.kind = 'gate_bypass')" +
      " OR (s.exposure_tier = 'compromise'" +
      " AND s.event_family IN ('secret_exposure', 'sensitive_access'))" +
      " OR s.exposure_tier = 'test_fixture_warning')",
  ];
  if (bucket) clauses.push(`s.project_bucket = ${sqlString(bucket)}`);
  const bclass = bucketClassClause(effectiveSpec, "s.bucket_class");
  if (bclass) clauses.push(bclass);
  appendDailyHygieneClauses(
    clauses,
    effectiveSpec,
    bucket,
    live,
    unboundedLookback,
  );
  return clauses.join(" AND ");
}

export function themeSafetyDailySql(
  spec: ThemeFilterSpec,
  bucket: string,
  options: ThemeSafetyDailyOptions = {},
): string {
  const norm = normalizeThemeFilterSpec(spec);
  const unboundedLookback = options.unboundedLookback ?? false;
  const effectiveSpec = effectiveDailySpec(
    norm,
    options.lookbackDays,
    true,
    options.today,
  );
  const live = safetySourceExceedsSnapshot(effectiveSpec, {
    lookbackDays: options.lookbackDays,
    unboundedLookback,
  });
  const safetyTable = live
    ? `${norm.database}.safety_events`
    : `${norm.database}.safety_events_snapshot`;
  const tasksTable = live
    ? `${norm.database}.task_outcomes`
    : `${norm.database}.task_diagnostics_snapshot`;
  const tasksWhere = live
    ? "session_id != ''"
    : "is_subagent = 0 AND session_id != ''";
  const tasksCols = live
    ? "harness, session_id, start_ts, end_ts"
    : "harness, session_id, start_ts, end_ts, is_clean_interactive, is_structural_clean";
  const where = buildDailyWhereClause(
    effectiveSpec,
    bucket,
    live,
    unboundedLookback,
  );
  const resolvedWhere = timeClauses(effectiveSpec, "effective_ts", {
    unboundedLookback,
  }).join(" AND ");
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
        SELECT ${tasksCols}
        FROM ${tasksTable}
        WHERE ${tasksWhere}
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

function groupSafetyDailyRows(
  rows: readonly SqlRow[],
): Record<string, SqlRow[]> {
  const byBucket: Record<string, SqlRow[]> = {};
  for (const row of rows) {
    const day = (row["date"] ? String(row["date"]) : "").slice(0, 10);
    if (day.length !== 10) continue;
    if (!SAFETY_DAILY_ROW_KEYS.some((k) => Object.hasOwn(row, k))) continue;
    const name = row["project_bucket"]
      ? String(row["project_bucket"])
      : "unattributed";
    (byBucket[name] ??= []).push(row);
  }
  return byBucket;
}

export async function themeSafetyDaily(
  run: SqlRunner,
  spec: ThemeFilterSpec,
  bucket: string,
  options: ThemeSafetyDailyOptions = {},
): Promise<[Record<string, SqlRow[]>, ThemeQueryCaveat[]]> {
  const norm = normalizeThemeFilterSpec(spec);
  const unboundedLookback = options.unboundedLookback ?? false;
  const effectiveSpec = effectiveDailySpec(norm, options.lookbackDays, false);
  const live = safetySourceExceedsSnapshot(effectiveSpec, {
    lookbackDays: options.lookbackDays,
    unboundedLookback,
  });
  if (live && effectiveSpec.hygiene === "structural_clean") {
    return [
      {},
      [
        {
          code: "safety_daily_unavailable",
          severity: "warning",
          message:
            "Safety daily aggregation with --hygiene structural_clean is unavailable " +
            `beyond the ${SNAPSHOT_DAYS}-day snapshot horizon because retained ` +
            "daily_anchor_rollups do not store structural_clean session membership.",
        },
      ],
    ];
  }
  let rows: SqlRow[];
  try {
    rows = await queryRows(run, themeSafetyDailySql(norm, bucket, options));
  } catch (err) {
    if (!isSqlRuntimeError(err)) throw err;
    return [
      {},
      [
        {
          code: "safety_daily_unavailable",
          severity: "warning",
          message: sanitizeText(
            `Safety daily aggregation query failed: ${err.message}`,
          ),
        },
      ],
    ];
  }
  return [groupSafetyDailyRows(rows), []];
}
