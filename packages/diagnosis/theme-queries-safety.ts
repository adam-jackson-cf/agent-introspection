/**
 * ClickHouse TH-13 safety event queries and paged loader for Stage 2 theme packets.
 *
 * Parity port of `_theme_safety_events*` in `src/agent_introspection/diagnosis/theme_queries.py`.
 */

import { type SqlRunner, sqlString } from "../core/clickhouse";
import { SNAPSHOT_DAYS } from "../facts/store";
import { type SqlRow, queryRows } from "./sql";
import { type ThemeQueryCaveat } from "./theme-queries-safety-daily";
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
  themeHarnessClause,
  timeClauses,
} from "./theme-queries-spec";
import { sanitizeText } from "./themes";

export * from "./theme-queries-safety-daily";

export const SAFETY_EVENTS_PAGE_SIZE = 50_000;
export const SAFETY_EVENTS_MAX_PAGES = 20;

export interface ThemeSafetyEventsSqlOptions {
  readonly limit?: number | undefined;
  readonly offset?: number | undefined;
  readonly useLive?: boolean | null | undefined;
}

export interface ThemeSafetyEventsOptions {
  readonly useLive?: boolean | null | undefined;
  readonly pageSize?: number | undefined;
  readonly maxPages?: number | undefined;
}

const SAFETY_TIER_FILTER_VALUES = new Set([
  "compromise",
  "test_fixture_warning",
]);
const CLEAN_INTERACTIVE_MODES = new Set(["clean_only", "clean_interactive"]);

function appendSafetyHygieneFilter(
  clauses: string[],
  norm: NormalizedThemeFilterSpec,
  bucket: string,
  live: boolean,
): void {
  if (!hygieneClause(norm)) return;
  if (live && CLEAN_INTERACTIVE_MODES.has(norm.hygiene)) {
    const members = retainedCleanInteractiveMembers(norm, bucket);
    clauses.push(`(toString(s.harness), s.session_id) IN (${members})`);
    return;
  }
  const members = filteredTaskMembers(norm, bucket, "harness, session_id", {
    useLive: live,
  });
  clauses.push(`(s.harness, s.session_id) IN (${members})`);
}

function appendSafetyEventFilters(
  clauses: string[],
  norm: NormalizedThemeFilterSpec,
  bucket: string,
  live: boolean,
): void {
  if (bucket) clauses.push(`s.project_bucket = ${sqlString(bucket)}`);
  const bclass = bucketClassClause(norm, "s.bucket_class");
  if (bclass) clauses.push(bclass);
  if (norm.safetyFamilies.length > 0) {
    const fams = norm.safetyFamilies.map((f) => sqlString(f)).join(", ");
    clauses.push(`s.event_family IN (${fams})`);
  }
  if (norm.excludePii) clauses.push("s.event_family != 'pii_exposure'");
  if (SAFETY_TIER_FILTER_VALUES.has(norm.safetyTier)) {
    clauses.push(`s.exposure_tier = ${sqlString(norm.safetyTier)}`);
  }
  appendSafetyHygieneFilter(clauses, norm, bucket, live);
}

export function themeSafetyEventsSql(
  spec: ThemeFilterSpec,
  bucket: string,
  options: ThemeSafetyEventsSqlOptions = {},
): string {
  const norm = normalizeThemeFilterSpec(spec);
  const live =
    options.useLive === null || options.useLive === undefined
      ? safetySourceExceedsSnapshot(norm)
      : options.useLive;
  const safetyTable = live
    ? `${norm.database}.safety_events`
    : `${norm.database}.safety_events_snapshot`;
  const clauses = [
    ...timeClauses(norm, "s.ts"),
    themeHarnessClause(norm, "s."),
  ];
  appendSafetyEventFilters(clauses, norm, bucket, live);
  const where = clauses.join(" AND ");
  const limit = Math.trunc(options.limit ?? SAFETY_EVENTS_PAGE_SIZE);
  const offset = Math.trunc(options.offset ?? 0);
  return `
SELECT
    toString(s.ts) AS ts,
    toString(s.harness) AS harness,
    s.session_id AS session_id,
    toString(s.event_family) AS event_family,
    toString(s.kind) AS kind,
    toString(s.surface) AS surface,
    toString(s.tool_name) AS tool_name,
    toString(s.command_head) AS command_head,
    toString(s.detail) AS detail,
    toString(s.snippet) AS snippet,
    s.targets AS targets,
    if(s.project_bucket != '', toString(s.project_bucket), 'unattributed') AS project_bucket,
    if(s.bucket_class != '', toString(s.bucket_class), 'unattributed') AS bucket_class,
    if(toString(s.exposure_tier) != '', toString(s.exposure_tier), 'compromise') AS exposure_tier,
    toString(s.call_id) AS call_id
FROM ${safetyTable} AS s
WHERE ${where}
ORDER BY s.ts DESC, s.harness ASC, s.session_id ASC, s.event_family ASC, s.kind ASC
LIMIT ${limit}
OFFSET ${offset}
FORMAT JSONEachRow
`;
}

function safetyRowMatchesSpec(
  row: SqlRow,
  norm: NormalizedThemeFilterSpec,
  allowedFamilies: ReadonlySet<string>,
): boolean {
  const fam = row["event_family"] ? String(row["event_family"]) : "";
  if (allowedFamilies.size > 0 && !allowedFamilies.has(fam)) return false;
  if (norm.excludePii && fam === "pii_exposure") return false;
  const tier = row["exposure_tier"]
    ? String(row["exposure_tier"])
    : "compromise";
  if (
    SAFETY_TIER_FILTER_VALUES.has(norm.safetyTier) &&
    tier !== norm.safetyTier
  ) {
    return false;
  }
  return true;
}

function groupSafetyEventRows(
  rows: readonly SqlRow[],
  norm: NormalizedThemeFilterSpec,
): Record<string, SqlRow[]> {
  const allowedFamilies = new Set(norm.safetyFamilies);
  const grouped: Record<string, SqlRow[]> = {};
  for (const row of rows) {
    if (!safetyRowMatchesSpec(row, norm, allowedFamilies)) continue;
    const name = row["project_bucket"]
      ? String(row["project_bucket"])
      : "unattributed";
    (grouped[name] ??= []).push(row);
  }
  return grouped;
}

async function fetchPagedSafetyRows(
  run: SqlRunner,
  norm: NormalizedThemeFilterSpec,
  bucket: string,
  options: ThemeSafetyEventsOptions,
): Promise<[SqlRow[], boolean]> {
  const pageSize = Math.max(
    1,
    Math.trunc(options.pageSize ?? SAFETY_EVENTS_PAGE_SIZE),
  );
  const maxPages = Math.max(
    1,
    Math.trunc(options.maxPages ?? SAFETY_EVENTS_MAX_PAGES),
  );
  const rows: SqlRow[] = [];
  for (let pageIdx = 0; pageIdx < maxPages; pageIdx += 1) {
    const batch = await queryRows(
      run,
      themeSafetyEventsSql(norm, bucket, {
        limit: pageSize,
        offset: pageIdx * pageSize,
        useLive: options.useLive,
      }),
    );
    rows.push(...batch);
    if (batch.length < pageSize) return [rows, false];
  }
  return [rows, true];
}

export async function themeSafetyEvents(
  run: SqlRunner,
  spec: ThemeFilterSpec,
  bucket: string,
  options: ThemeSafetyEventsOptions = {},
): Promise<[Record<string, SqlRow[]>, ThemeQueryCaveat[]]> {
  const norm = normalizeThemeFilterSpec(spec);
  const live =
    options.useLive === null || options.useLive === undefined
      ? safetySourceExceedsSnapshot(norm)
      : options.useLive;
  if (live && norm.hygiene === "structural_clean") {
    return [
      {},
      [
        {
          code: "safety_events_unavailable",
          severity: "warning",
          message:
            "Safety events with --hygiene structural_clean are unavailable beyond " +
            `the ${SNAPSHOT_DAYS}-day snapshot horizon because retained ` +
            "daily_anchor_rollups do not store structural_clean session membership.",
        },
      ],
    ];
  }
  let rows: SqlRow[];
  let truncated: boolean;
  try {
    [rows, truncated] = await fetchPagedSafetyRows(run, norm, bucket, options);
  } catch (err) {
    if (!isSqlRuntimeError(err)) throw err;
    return [
      {},
      [
        {
          code: "safety_events_unavailable",
          severity: "warning",
          message: sanitizeText(`Safety events query failed: ${err.message}`),
        },
      ],
    ];
  }
  const caveats: ThemeQueryCaveat[] = truncated
    ? [
        {
          code: "safety_events_truncated",
          severity: "warning",
          message:
            `Safety events reached the pagination ceiling (${rows.length} rows); ` +
            "narrow the time window or filter by --family / --exclude-pii.",
        },
      ]
    : [];
  return [groupSafetyEventRows(rows, norm), caveats];
}
