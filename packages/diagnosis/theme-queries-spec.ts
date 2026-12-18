/**
 * Theme filter specs, WHERE clause builders, and lookback date helpers.
 *
 * Parity port of spec and clause helpers in `src/agent_introspection/diagnosis/theme_queries.py`.
 */

import { FactsError, sqlString } from "../core/clickhouse";
import {
  AUTOMATED_TEST_SESSION,
  EVALUATION_PATH,
  expandBucketClassFilter,
} from "../facts/project-buckets";
import { DATABASE } from "../facts/store";
import { harnessClause as sqlHarnessClause } from "./sql";

export const THEME_TASK_PAGE_ROWS = 50_000;
export const THEME_TASK_CURSOR_KEYS = [
  "start_ts",
  "task_id",
  "harness",
  "session_id",
] as const;

export const HYGIENE_COLUMNS: Readonly<Record<string, string>> = {
  structural_clean: "is_structural_clean = 1",
  clean_only: "is_clean_interactive = 1",
  clean_interactive: "is_clean_interactive = 1",
};

export interface ThemeFilterSpec {
  readonly days: number;
  readonly database?: string | undefined;
  readonly harness?: string | undefined;
  readonly since?: string | null | undefined;
  readonly until?: string | null | undefined;
  readonly hygiene?: string | undefined;
  readonly bucketClass?: string | undefined;
  readonly includeUnattributed?: boolean | undefined;
  readonly safetyFamilies?: readonly string[] | undefined;
  readonly excludePii?: boolean | undefined;
  readonly safetyTier?: string | undefined;
}

export interface NormalizedThemeFilterSpec {
  readonly days: number;
  readonly database: string;
  readonly harness: string;
  readonly since: string | null;
  readonly until: string | null;
  readonly hygiene: string;
  readonly bucketClass: string;
  readonly includeUnattributed: boolean;
  readonly safetyFamilies: readonly string[];
  readonly excludePii: boolean;
  readonly safetyTier: string;
}

export interface TimeClauseOptions {
  readonly unboundedLookback?: boolean | undefined;
}

export interface FilteredTaskMembersOptions {
  readonly useLive?: boolean | undefined;
  readonly unboundedLookback?: boolean | undefined;
}

export interface SafetySourceOptions {
  readonly lookbackDays?: number | null | undefined;
  readonly observationDate?: string | Date | null | undefined;
  readonly unboundedLookback?: boolean | undefined;
}

const DAY_MS = 86_400_000;
const ISO_DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

function normalizeSafetyFields(spec: ThemeFilterSpec): {
  readonly safetyFamilies: readonly string[];
  readonly excludePii: boolean;
  readonly safetyTier: string;
} {
  return {
    safetyFamilies: spec.safetyFamilies ? [...spec.safetyFamilies] : [],
    excludePii: spec.excludePii ?? false,
    safetyTier: spec.safetyTier ?? "all",
  };
}

export function normalizeThemeFilterSpec(
  spec: ThemeFilterSpec,
): NormalizedThemeFilterSpec {
  return {
    days: spec.days,
    database: spec.database ?? DATABASE,
    harness: spec.harness ?? "",
    since: spec.since ?? null,
    until: spec.until ?? null,
    hygiene: spec.hygiene ?? "",
    bucketClass: spec.bucketClass ?? "",
    includeUnattributed: spec.includeUnattributed ?? false,
    ...normalizeSafetyFields(spec),
  };
}

/** True for ClickHouse / IO / runtime failures that query loaders degrade gracefully on. */
export function isSqlRuntimeError(err: unknown): err is Error {
  if (err instanceof FactsError) return true;
  if (!(err instanceof Error)) return false;
  return (
    !(err instanceof RangeError) &&
    !(err instanceof TypeError) &&
    !(err instanceof SyntaxError)
  );
}

export function themeHarnessClause(spec: ThemeFilterSpec, alias = ""): string {
  const norm = normalizeThemeFilterSpec(spec);
  return sqlHarnessClause(norm.harness, norm.database, alias);
}

export function bucketClassClause(
  spec: ThemeFilterSpec,
  column = "bucket_class",
): string {
  const norm = normalizeThemeFilterSpec(spec);
  const classes = expandBucketClassFilter(
    norm.bucketClass,
    norm.includeUnattributed,
  );
  if (classes.length === 0) return "";
  if (classes.length === 1) return `${column} = ${sqlString(classes[0]!)}`;
  const vals = classes.map((cls) => sqlString(cls)).join(", ");
  return `${column} IN (${vals})`;
}

export function timeClauses(
  spec: ThemeFilterSpec,
  tsCol: string,
  options: TimeClauseOptions = {},
): string[] {
  const norm = normalizeThemeFilterSpec(spec);
  const unboundedLookback = options.unboundedLookback ?? false;
  if (norm.since || norm.until) {
    const clauses: string[] = [];
    if (norm.since) {
      const lit = sqlString(norm.since);
      clauses.push(`${tsCol} >= parseDateTime64BestEffort(${lit}, 6, 'UTC')`);
    }
    if (norm.until) {
      const lit = sqlString(norm.until);
      clauses.push(`${tsCol} <= parseDateTime64BestEffort(${lit}, 6, 'UTC')`);
      if (!norm.since && !unboundedLookback) {
        clauses.push(
          `${tsCol} >= toStartOfDay(parseDateTime64BestEffort(${lit}, 6, 'UTC'), 'UTC')` +
            ` - INTERVAL ${Math.max(1, norm.days) - 1} DAY`,
        );
      }
    }
    return clauses;
  }
  if (unboundedLookback) return [`${tsCol} <= now()`];
  return [`${tsCol} >= now() - INTERVAL ${norm.days} DAY`];
}

export function hygieneClause(spec: ThemeFilterSpec): string {
  const norm = normalizeThemeFilterSpec(spec);
  if (!norm.hygiene || norm.hygiene === "all") return "";
  const clause = Object.hasOwn(HYGIENE_COLUMNS, norm.hygiene)
    ? HYGIENE_COLUMNS[norm.hygiene]
    : undefined;
  if (clause === undefined) {
    throw new RangeError(`unknown hygiene mode: '${norm.hygiene}'`);
  }
  return clause;
}

export function taskWhere(
  spec: ThemeFilterSpec,
  options: TimeClauseOptions = {},
): string {
  const clauses = [
    ...timeClauses(spec, "start_ts", options),
    themeHarnessClause(spec),
    `NOT match(session_id, '${AUTOMATED_TEST_SESSION}')`,
  ];
  const bclass = bucketClassClause(spec);
  if (bclass) clauses.push(bclass);
  const hygiene = hygieneClause(spec);
  if (hygiene) clauses.push(hygiene);
  return clauses.join(" AND ");
}

export function filteredTaskMembers(
  spec: ThemeFilterSpec,
  bucket: string,
  columns: string,
  options: FilteredTaskMembersOptions = {},
): string {
  const norm = normalizeThemeFilterSpec(spec);
  let where = taskWhere(norm, {
    unboundedLookback: options.unboundedLookback,
  });
  if (bucket) {
    where += ` AND project_bucket = ${sqlString(bucket)}`;
  }
  const table = options.useLive
    ? `${norm.database}.task_diagnostics`
    : `${norm.database}.task_diagnostics_snapshot`;
  return `SELECT DISTINCT ${columns} FROM ${table} WHERE ${where}`;
}

export function toolWhere(
  spec: ThemeFilterSpec,
  bucket = "",
  alias = "",
): string {
  const clauses = [
    ...timeClauses(spec, `${alias}ts`),
    themeHarnessClause(spec, alias),
    `NOT match(${alias}session_id, '${AUTOMATED_TEST_SESSION}')`,
    `NOT match(${alias}workdir, '${EVALUATION_PATH}')`,
  ];
  const bclass = bucketClassClause(spec, `${alias}bucket_class`);
  if (bclass) clauses.push(bclass);
  if (hygieneClause(spec)) {
    const members = filteredTaskMembers(spec, bucket, "harness, task_id");
    clauses.push(`(${alias}harness, ${alias}task_id) IN (${members})`);
  }
  return clauses.join(" AND ");
}

export function parseBoundDate(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (trimmed.length < 10) return null;
  const prefix = trimmed.slice(0, 10);
  const match = ISO_DATE_RE.exec(prefix);
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const dt = new Date(Date.UTC(year, month - 1, day));
  if (
    dt.getUTCFullYear() !== year ||
    dt.getUTCMonth() !== month - 1 ||
    dt.getUTCDate() !== day
  ) {
    return null;
  }
  return prefix;
}

export function shiftIsoDateDays(isoDate: string, deltaDays: number): string {
  const ms = Date.parse(`${isoDate}T00:00:00Z`) + deltaDays * DAY_MS;
  return new Date(ms).toISOString().slice(0, 10);
}

export function shiftIsoTimestampDays(raw: string, days: number): string {
  const text = raw.trim();
  if (text.length < 10) return raw;
  const parsed = parseBoundDate(text.slice(0, 10));
  if (parsed === null) return raw;
  const shiftedDate = shiftIsoDateDays(parsed, days);
  const suffix = text.slice(10);
  if (!suffix) return `${shiftedDate} 23:59:59`;
  return `${shiftedDate}${suffix}`;
}

export function widenSinceForLookback(
  spec: ThemeFilterSpec,
  lookbackDays: number | null | undefined,
  today?: string | Date,
): string | null {
  const norm = normalizeThemeFilterSpec(spec);
  if (lookbackDays === null || lookbackDays === undefined || !norm.since) {
    return norm.since;
  }
  const sinceDay = parseBoundDate(norm.since);
  if (sinceDay === null) return norm.since;
  const fallbackAnchor =
    today instanceof Date
      ? today.toISOString().slice(0, 10)
      : typeof today === "string"
        ? (parseBoundDate(today) ?? new Date().toISOString().slice(0, 10))
        : new Date().toISOString().slice(0, 10);
  const anchor = parseBoundDate(norm.until) ?? fallbackAnchor;
  const neededStart = shiftIsoDateDays(
    anchor,
    -(Math.max(1, lookbackDays) - 1),
  );
  if (sinceDay <= neededStart) return norm.since;
  return `${neededStart}T00:00:00Z`;
}

/** Keep TH-13 safety queries on bounded safety_events_snapshot (live safety_events OOMs). */
export function safetySourceExceedsSnapshot(
  _spec: ThemeFilterSpec,
  _options: SafetySourceOptions = {},
): boolean {
  return false;
}

export function retainedCleanInteractiveMembers(
  spec: ThemeFilterSpec,
  bucket: string,
): string {
  const norm = normalizeThemeFilterSpec(spec);
  const rollupClauses = [
    themeHarnessClause(norm, "r_hyg."),
    "r_hyg.is_clean_interactive = 1",
    "sid != ''",
  ];
  if (bucket) {
    rollupClauses.push(`r_hyg.project_bucket = ${sqlString(bucket)}`);
  }
  const rbclass = bucketClassClause(norm, "r_hyg.bucket_class");
  if (rbclass) rollupClauses.push(rbclass);
  return (
    "SELECT DISTINCT toString(r_hyg.harness), sid " +
    `FROM ${norm.database}.daily_anchor_rollups AS r_hyg FINAL ` +
    "ARRAY JOIN r_hyg.session_ids AS sid " +
    `WHERE ${rollupClauses.join(" AND ")}`
  );
}
