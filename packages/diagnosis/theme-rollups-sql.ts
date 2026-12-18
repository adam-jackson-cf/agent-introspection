/**
 * Longitudinal daily rollup SQL queries and row loader for Stage 2 theme packets.
 *
 * Parity port of SQL query builders in `src/agent_introspection/diagnosis/theme_rollups.py`.
 */

import { type SqlRunner, sqlString } from "../core/clickhouse";
import { rollupNonEmptyPredicate } from "../facts/rollups";
import { SNAPSHOT_DAYS } from "../facts/store";
import { type SqlRow, queryRows } from "./sql";
import {
  type ThemeFilterSpec,
  type ThemeQueryCaveat,
  bucketClassClause,
  isSqlRuntimeError,
  normalizeThemeFilterSpec,
  themeHarnessClause,
} from "./theme-queries";
import {
  ROLLUP_SUM_COLUMNS,
  ROLLUP_SUPPORTED_HYGIENE_MODES,
} from "./theme-rollups-window";
import { sanitizeText } from "./themes";

export * from "./theme-rollups-window";

export interface RollupDateClausesOptions {
  readonly lookbackDays?: number | null | undefined;
  readonly unboundedLookback?: boolean | undefined;
  readonly column?: string | undefined;
}

export interface ThemeRollupRowsOptions {
  readonly lookbackDays?: number | null | undefined;
  readonly unboundedLookback?: boolean | undefined;
}

function boundedRollupDateClauses(
  since: string | null,
  until: string | null,
  span: number,
  options: {
    readonly lookbackDays: number | null;
    readonly unboundedLookback: boolean;
    readonly column: string;
  },
): string[] {
  const { lookbackDays, unboundedLookback, column } = options;
  const clauses: string[] = [];
  if (since && !unboundedLookback) {
    const sinceLit = sqlString(since);
    if (lookbackDays !== null) {
      const anchorExpr = until
        ? `toDate(parseDateTime64BestEffort(${sqlString(until)}, 6, 'UTC'))`
        : "toDate(now(), 'UTC')";
      clauses.push(
        `${column} >= least(` +
          `toDate(parseDateTime64BestEffort(${sinceLit}, 6, 'UTC')), ` +
          `${anchorExpr} - INTERVAL ${Math.max(1, span) - 1} DAY)`,
      );
    } else {
      clauses.push(
        `${column} >= toDate(parseDateTime64BestEffort(${sinceLit}, 6, 'UTC'))`,
      );
    }
  }
  if (until) {
    const lit = sqlString(until);
    clauses.push(
      `${column} <= toDate(parseDateTime64BestEffort(${lit}, 6, 'UTC'))`,
    );
    if (!since && !unboundedLookback) {
      clauses.push(
        `${column} >= toDate(parseDateTime64BestEffort(${lit}, 6, 'UTC'))` +
          ` - INTERVAL ${Math.max(1, span) - 1} DAY`,
      );
    }
  }
  return clauses;
}

export function rollupDateClauses(
  spec: ThemeFilterSpec,
  options: RollupDateClausesOptions = {},
): string[] {
  const norm = normalizeThemeFilterSpec(spec);
  const lookbackDays = options.lookbackDays ?? null;
  const unboundedLookback = options.unboundedLookback ?? false;
  const column = options.column ?? "date";
  const span =
    lookbackDays !== null ? Math.max(norm.days, lookbackDays) : norm.days;
  if (norm.since || norm.until) {
    return boundedRollupDateClauses(norm.since, norm.until, span, {
      lookbackDays,
      unboundedLookback,
      column,
    });
  }
  if (unboundedLookback) return [`${column} <= toDate(now(), 'UTC')`];
  return [
    `${column} >= toDate(now(), 'UTC') - INTERVAL ${Math.max(1, span) - 1} DAY`,
  ];
}

export function themeRollupRowsSql(
  spec: ThemeFilterSpec,
  bucket: string,
  options: ThemeRollupRowsOptions = {},
): string {
  const norm = normalizeThemeFilterSpec(spec);
  const clauses = [
    ...rollupDateClauses(norm, {
      lookbackDays: options.lookbackDays,
      unboundedLookback: options.unboundedLookback,
      column: "r.date",
    }),
    themeHarnessClause(norm, "r."),
    rollupNonEmptyPredicate("r."),
  ];
  if (bucket) clauses.push(`r.project_bucket = ${sqlString(bucket)}`);
  const bclass = bucketClassClause(norm, "r.bucket_class");
  if (bclass) clauses.push(bclass);
  if (ROLLUP_SUPPORTED_HYGIENE_MODES.has(norm.hygiene)) {
    clauses.push("r.is_clean_interactive = 1");
  }
  const where = clauses.join(" AND ");
  const sums = ROLLUP_SUM_COLUMNS.map(
    (col) => `    sum(r.${col}) AS ${col}`,
  ).join(",\n");
  return `
SELECT
    toString(r.date) AS date,
    if(r.project_bucket != '', toString(r.project_bucket), 'unattributed') AS project_bucket,
    anyIf(toString(r.bucket_class), r.bucket_class != '') AS bucket_class,
    toString(r.harness) AS harness,
    toString(r.model) AS model,
    toString(r.effort) AS effort,
    toString(r.service_tier) AS service_tier,
${sums}
FROM ${norm.database}.daily_anchor_rollups AS r FINAL
WHERE ${where}
GROUP BY date, project_bucket, harness, model, effort, service_tier
ORDER BY project_bucket ASC, date ASC
FORMAT JSONEachRow
`;
}

function groupRollupRows(rows: readonly SqlRow[]): Record<string, SqlRow[]> {
  const byBucket: Record<string, SqlRow[]> = {};
  for (const row of rows) {
    if (!Object.hasOwn(row, "date") || !Object.hasOwn(row, "tasks")) continue;
    const name = row["project_bucket"]
      ? String(row["project_bucket"])
      : "unattributed";
    (byBucket[name] ??= []).push(row);
  }
  return byBucket;
}

export async function themeRollupRows(
  run: SqlRunner,
  spec: ThemeFilterSpec,
  bucket: string,
  options: ThemeRollupRowsOptions = {},
): Promise<[Record<string, SqlRow[]>, ThemeQueryCaveat[]]> {
  const norm = normalizeThemeFilterSpec(spec);
  if (norm.hygiene && !ROLLUP_SUPPORTED_HYGIENE_MODES.has(norm.hygiene)) {
    return [
      {},
      [
        {
          code: "daily_anchor_rollups_hygiene_unsupported",
          severity: "warning",
          message: sanitizeText(
            `Daily rollups cannot apply hygiene=${norm.hygiene}; longitudinal trends use ` +
              `only the ${SNAPSHOT_DAYS}-day snapshot tasks.`,
          ),
        },
      ],
    ];
  }
  let rows: SqlRow[];
  try {
    rows = await queryRows(run, themeRollupRowsSql(norm, bucket, options));
  } catch (err) {
    if (!isSqlRuntimeError(err)) throw err;
    return [
      {},
      [
        {
          code: "daily_anchor_rollups_unavailable",
          severity: "warning",
          message: sanitizeText(
            `Longitudinal daily rollup query failed: ${err.message}`,
          ),
        },
      ],
    ];
  }
  return [groupRollupRows(rows), []];
}
