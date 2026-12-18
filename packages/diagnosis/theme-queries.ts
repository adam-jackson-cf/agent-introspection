/**
 * ClickHouse query builders and loaders for Stage 2 theme packets.
 *
 * Parity port of `src/agent_introspection/diagnosis/theme_queries.py`.
 */

import { type SqlRunner, sqlString } from "../core/clickhouse";
import { AUTOMATED_TEST_SESSION } from "../facts/project-buckets";
import { type SqlRow, evalSessionsExclusion, queryRows } from "./sql";
import { type ThemeQueryCaveat } from "./theme-queries-safety";
import {
  type ThemeFilterSpec,
  bucketClassClause,
  filteredTaskMembers,
  hygieneClause,
  isSqlRuntimeError,
  normalizeThemeFilterSpec,
  themeHarnessClause,
  timeClauses,
} from "./theme-queries-spec";
import { sanitizeText } from "./themes";

export * from "./theme-queries-safety";
export * from "./theme-queries-spec";
export * from "./theme-queries-tasks";

export function themeSidecarJudgesSql(
  spec: ThemeFilterSpec,
  bucket: string,
): string {
  const norm = normalizeThemeFilterSpec(spec);
  const bucketExpr =
    "if(sb.project_bucket != '', toString(sb.project_bucket), 'unattributed')";
  const classExpr =
    "if(sb.project_bucket != '', toString(sb.bucket_class), 'unattributed')";
  const clauses = [
    ...timeClauses(norm, "sj.ts"),
    themeHarnessClause(norm, "sj."),
    `NOT match(sj.session_id, '${AUTOMATED_TEST_SESSION}')`,
    evalSessionsExclusion(norm.database, "sj."),
  ];
  if (bucket) clauses.push(`${bucketExpr} = ${sqlString(bucket)}`);
  const bclass = bucketClassClause(norm, classExpr);
  if (bclass) clauses.push(bclass);
  if (hygieneClause(norm)) {
    const members = filteredTaskMembers(norm, bucket, "harness, session_id");
    clauses.push(`(sj.harness, sj.session_id) IN (${members})`);
  }
  const where = clauses.join(" AND ");
  return `
SELECT
    ${bucketExpr} AS project_bucket,
    sj.judge_kind AS judge_name,
    count() AS calls,
    sum(sj.duration_seconds) AS seconds,
    sum(sj.cost_usd) AS cost_usd,
    sum(sj.non_noop_fired) AS fire_count
FROM ${norm.database}.sidecar_judges AS sj
LEFT JOIN ${norm.database}.session_buckets_cache AS sb
    ON sb.session_id = sj.session_id
WHERE ${where}
GROUP BY project_bucket, judge_name
FORMAT JSONEachRow
`;
}

export async function themeSidecarJudges(
  run: SqlRunner,
  spec: ThemeFilterSpec,
  bucket: string,
): Promise<[Record<string, SqlRow[]>, ThemeQueryCaveat[]]> {
  const sql = themeSidecarJudgesSql(spec, bucket);
  let rows: SqlRow[];
  try {
    rows = await queryRows(run, sql);
  } catch (err) {
    if (!isSqlRuntimeError(err)) throw err;
    return [
      {},
      [
        {
          code: "sidecar_judges_unavailable",
          severity: "warning",
          message: sanitizeText(`Sidecar judge query failed: ${err.message}`),
        },
      ],
    ];
  }
  const byBucket: Record<string, SqlRow[]> = {};
  for (const row of rows) {
    const name = row["project_bucket"]
      ? String(row["project_bucket"])
      : "unattributed";
    (byBucket[name] ??= []).push(row);
  }
  return [byBucket, []];
}

export function themeInstructionLoadsSql(
  spec: ThemeFilterSpec,
  bucket: string,
): string {
  const norm = normalizeThemeFilterSpec(spec);
  const clauses = [
    ...timeClauses(norm, "il.ts"),
    themeHarnessClause(norm, "il."),
  ];
  if (bucket) clauses.push(`il.project_bucket = ${sqlString(bucket)}`);
  const bclass = bucketClassClause(norm, "il.bucket_class");
  if (bclass) clauses.push(bclass);
  if (hygieneClause(norm)) {
    const members = filteredTaskMembers(norm, bucket, "harness, session_id");
    clauses.push(`(il.harness, il.session_id) IN (${members})`);
  }
  const where = clauses.join(" AND ");
  return `
SELECT
    if(il.project_bucket != '', toString(il.project_bucket), 'unattributed') AS project_bucket,
    toString(il.load_kind) AS load_kind,
    toString(il.target_name) AS target_name,
    count() AS loads,
    toUInt64(sum(il.context_chars)) AS context_chars
FROM ${norm.database}.instruction_loads AS il
WHERE ${where}
GROUP BY project_bucket, load_kind, target_name
ORDER BY loads DESC, target_name ASC
LIMIT 200
FORMAT JSONEachRow
`;
}

export async function themeInstructionLoads(
  run: SqlRunner,
  spec: ThemeFilterSpec,
  bucket: string,
): Promise<Record<string, SqlRow[]>> {
  let rows: SqlRow[];
  try {
    rows = await queryRows(run, themeInstructionLoadsSql(spec, bucket));
  } catch (err) {
    if (isSqlRuntimeError(err)) return {};
    throw err;
  }
  const byBucket: Record<string, SqlRow[]> = {};
  for (const row of rows) {
    if (!Object.hasOwn(row, "load_kind")) continue;
    const name = row["project_bucket"]
      ? String(row["project_bucket"])
      : "unattributed";
    (byBucket[name] ??= []).push(row);
  }
  return byBucket;
}

export function themeHookExecutionsSql(
  spec: ThemeFilterSpec,
  bucket: string,
): string {
  const norm = normalizeThemeFilterSpec(spec);
  const clauses = [
    ...timeClauses(norm, "he.ts"),
    themeHarnessClause(norm, "he."),
  ];
  if (bucket) clauses.push(`he.project_bucket = ${sqlString(bucket)}`);
  const bclass = bucketClassClause(norm, "he.bucket_class");
  if (bclass) clauses.push(bclass);
  if (hygieneClause(norm)) {
    const members = filteredTaskMembers(norm, bucket, "harness, session_id");
    clauses.push(`(he.harness, he.session_id) IN (${members})`);
  }
  const where = clauses.join(" AND ");
  return `
SELECT
    if(he.project_bucket != '', toString(he.project_bucket), 'unattributed') AS project_bucket,
    toString(he.harness) AS harness,
    toString(he.hook_name) AS hook_name,
    toString(he.hook_event) AS hook_event,
    count() AS invocations,
    toUInt64(sum(he.num_blocking)) AS blocks,
    toUInt64(sum(he.num_non_blocking_error)) AS errors,
    toUInt64(sum(he.num_cancelled)) AS cancelled_count,
    toUInt64(sum(he.additional_context_chars + he.system_message_chars)) AS context_chars,
    quantileExactIf(0.5)(he.duration_ms, he.duration_ms IS NOT NULL) AS p50_latency_ms,
    quantileExactIf(0.95)(he.duration_ms, he.duration_ms IS NOT NULL) AS p95_latency_ms
FROM ${norm.database}.hook_executions AS he
WHERE ${where}
GROUP BY project_bucket, harness, hook_name, hook_event
ORDER BY invocations DESC, hook_name ASC
LIMIT 200
FORMAT JSONEachRow
`;
}

export async function themeHookExecutions(
  run: SqlRunner,
  spec: ThemeFilterSpec,
  bucket: string,
): Promise<Record<string, SqlRow[]>> {
  let rows: SqlRow[];
  try {
    rows = await queryRows(run, themeHookExecutionsSql(spec, bucket));
  } catch (err) {
    if (isSqlRuntimeError(err)) return {};
    throw err;
  }
  const byBucket: Record<string, SqlRow[]> = {};
  for (const row of rows) {
    if (!Object.hasOwn(row, "hook_name")) continue;
    const name = row["project_bucket"]
      ? String(row["project_bucket"])
      : "unattributed";
    (byBucket[name] ??= []).push(row);
  }
  return byBucket;
}
