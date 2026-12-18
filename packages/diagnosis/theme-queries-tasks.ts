/**
 * ClickHouse task, tool outcome, and error-cluster loaders for Stage 2 theme packets.
 *
 * Parity port of task/tool queries in `src/agent_introspection/diagnosis/theme_queries.py`.
 */

import { type SqlRunner, sqlString } from "../core/clickhouse";
import {
  DEFAULT_MIN_CLUSTER_COUNT,
  type ErrorRecord,
  summarizeErrorClusters,
} from "../facts/error-clustering";
import { type SqlRow, asInt, cursorClause, pagedRows, queryRows } from "./sql";
import {
  THEME_TASK_CURSOR_KEYS,
  THEME_TASK_PAGE_ROWS,
  type ThemeFilterSpec,
  isSqlRuntimeError,
  normalizeThemeFilterSpec,
  taskWhere,
  toolWhere,
} from "./theme-queries-spec";
import { ENV_FAILURE_CATEGORIES } from "./themes";

export interface ThemeErrorClusterEntry {
  cluster_id: string;
  count: number;
  representative: string;
}

export function themeTasksSql(
  spec: ThemeFilterSpec,
  bucket: string,
  pageRows: number,
  after: readonly string[] = [],
): string {
  const norm = normalizeThemeFilterSpec(spec);
  let where = taskWhere(norm);
  if (bucket) {
    where += ` AND project_bucket = ${sqlString(bucket)}`;
  }
  where += cursorClause(
    "toString(start_ts), task_id, harness, session_id",
    after,
  );
  return `
SELECT
    harness,
    session_id,
    task_id,
    start_ts,
    model,
    effort,
    service_tier,
    project_bucket,
    bucket_class,
    task_type,
    duration_seconds,
    cost_usd,
    subagent_cost_usd,
    input_tokens,
    output_tokens,
    cached_input,
    cache_creation_input,
    subagent_tokens,
    peak_input_tokens,
    min_cache_rate,
    cache_cliff,
    cache_creation_5m_tokens,
    cache_creation_1h_tokens,
    instruction_load_calls,
    policy_blocked_calls,
    delegations,
    tool_calls,
    failed_tool_calls,
    explicit_outcome_calls,
    edit_mismatch_errors,
    env_errors,
    mcp_errors,
    verify_calls,
    verify_depth,
    edited_code,
    edited_source_code,
    verified_after_last_edit,
    abandoned_red_verify,
    gate_bypasses,
    has_repeat,
    has_loop,
    has_error_burst,
    error_burst_count,
    duplicate_exact_rereads,
    edit_ping_pong_count,
    has_edit_ping_pong,
    zero_edit_verify_flakes,
    post_edit_vcs_diff,
    ended_on_failed_tool,
    failure_recovery_seconds,
    failure_recovery_tokens,
    dominant_error_category,
    interrupted,
    steered,
    errored,
    labelled,
    corrected_next,
    correction_kind_next,
    unclassified_correction_next,
    proactive_gap_next,
    handoff_intent_next,
    prompt_specificity,
    rework_severity_next,
    friction_target,
    friction_target_next,
    compaction_count,
    inferred_compaction_count,
    sidecar_judge_calls,
    sidecar_judge_seconds,
    sidecar_judge_cost_usd,
    is_subagent,
    is_structural_clean,
    is_clean_interactive,
    behavioral_regime,
    outcome_state
FROM ${norm.database}.task_diagnostics_snapshot
WHERE ${where}
ORDER BY start_ts ASC, task_id ASC, harness ASC, session_id ASC
LIMIT ${pageRows}
FORMAT JSONEachRow
`;
}

export async function themeTaskRows(
  run: SqlRunner,
  spec: ThemeFilterSpec,
  bucket: string,
  pageRows = THEME_TASK_PAGE_ROWS,
): Promise<SqlRow[]> {
  return pagedRows(
    run,
    (after) => themeTasksSql(spec, bucket, pageRows, after),
    THEME_TASK_CURSOR_KEYS,
    { pageRows },
  );
}

export function themeToolsSql(spec: ThemeFilterSpec, bucket: string): string {
  const norm = normalizeThemeFilterSpec(spec);
  let where = toolWhere(norm, bucket);
  if (bucket) {
    where += ` AND project_bucket = ${sqlString(bucket)}`;
  }
  return `
SELECT
    project_bucket,
    outcome,
    error_category,
    count() AS calls
FROM ${norm.database}.tool_calls_snapshot
WHERE ${where}
GROUP BY project_bucket, outcome, error_category
FORMAT JSONEachRow
`;
}

export function themeTaskToolOutcomesSql(
  spec: ThemeFilterSpec,
  bucket = "",
): string {
  const norm = normalizeThemeFilterSpec(spec);
  const categories = ENV_FAILURE_CATEGORIES.map((c) => sqlString(c)).join(", ");
  let where = toolWhere(norm, bucket);
  if (bucket) {
    where += ` AND project_bucket = ${sqlString(bucket)}`;
  }
  return `
SELECT
    harness,
    task_id,
    countIf(outcome = 'failed' AND error_category IN (${categories})) AS env_failure_calls,
    countIf(outcome = 'unknown') AS unknown_outcome_calls
FROM ${norm.database}.tool_calls_snapshot
WHERE ${where}
    AND task_id != ''
    AND outcome IN ('failed', 'unknown')
GROUP BY harness, task_id
FORMAT JSONEachRow
`;
}

export async function attachTaskToolOutcomes(
  run: SqlRunner,
  spec: ThemeFilterSpec,
  rows: SqlRow[],
  bucket = "",
): Promise<SqlRow[]> {
  const outcomes = new Map<string, readonly [number, number]>();
  const outcomeRows = await queryRows(
    run,
    themeTaskToolOutcomesSql(spec, bucket),
  );
  for (const row of outcomeRows) {
    const key = JSON.stringify([
      row["harness"] ? String(row["harness"]) : "",
      row["task_id"] ? String(row["task_id"]) : "",
    ]);
    outcomes.set(key, [
      asInt(row["env_failure_calls"]),
      asInt(row["unknown_outcome_calls"]),
    ]);
  }
  for (const row of rows) {
    const key = JSON.stringify([
      row["harness"] ? String(row["harness"]) : "",
      row["task_id"] ? String(row["task_id"]) : "",
    ]);
    const [envFail, unknownOut] = outcomes.get(key) ?? [0, 0];
    row["env_failure_calls"] = envFail;
    row["unknown_outcome_calls"] = unknownOut;
  }
  return rows;
}

export function themeErrorClustersSql(
  spec: ThemeFilterSpec,
  bucket: string,
): string {
  const norm = normalizeThemeFilterSpec(spec);
  let where = toolWhere(norm, bucket, "tc.");
  if (bucket) {
    where += ` AND tc.project_bucket = ${sqlString(bucket)}`;
  }
  return `
SELECT
    if(tc.project_bucket != '', toString(tc.project_bucket), 'unattributed') AS project_bucket,
    tc.failure_signature AS failure_signature,
    tc.command_head AS command_head,
    tc.error_category AS error_category,
    tc.harness AS harness,
    toUInt64(count()) AS calls
FROM ${norm.database}.tool_calls_snapshot AS tc
WHERE ${where}
    AND tc.outcome IN ('failed', 'policy_blocked')
    AND tc.failure_signature != ''
GROUP BY project_bucket, failure_signature, command_head, error_category, harness
FORMAT JSONEachRow
`;
}

function rowStr(row: SqlRow, key: string, fallback = ""): string {
  const val = row[key];
  return val ? String(val) : fallback;
}

function groupErrorRecordsByBucket(
  rows: readonly SqlRow[],
): Map<string, ErrorRecord[]> {
  const byBucket = new Map<string, ErrorRecord[]>();
  for (const row of rows) {
    const sig = rowStr(row, "failure_signature").trim();
    if (!sig) continue;
    const name = rowStr(row, "project_bucket", "unattributed");
    const list = byBucket.get(name) ?? [];
    list.push({
      signature: sig,
      count: Math.max(1, asInt(row["calls"], 1)),
      command_head: rowStr(row, "command_head"),
      error_category: rowStr(row, "error_category", "other_error"),
      harness: rowStr(row, "harness"),
      project_bucket: name,
    });
    byBucket.set(name, list);
  }
  return byBucket;
}

export async function themeErrorClusters(
  run: SqlRunner,
  spec: ThemeFilterSpec,
  bucket: string,
): Promise<Record<string, ThemeErrorClusterEntry[]>> {
  let rows: SqlRow[];
  try {
    rows = await queryRows(run, themeErrorClustersSql(spec, bucket));
  } catch (err) {
    if (isSqlRuntimeError(err)) return {};
    throw err;
  }
  const byBucket = groupErrorRecordsByBucket(rows);
  const clustered: Record<string, ThemeErrorClusterEntry[]> = {};
  for (const [name, records] of byBucket.entries()) {
    const summary = summarizeErrorClusters(records, {
      minClusterCount: DEFAULT_MIN_CLUSTER_COUNT,
      maxClusters: 10,
    });
    const entries: ThemeErrorClusterEntry[] = summary.clusters.map((c) => ({
      cluster_id: String(c.cluster_id || ""),
      count: asInt(c.total_count),
      representative: String(c.exemplar || c.normalized_pattern || ""),
    }));
    if (entries.length > 0) clustered[name] = entries;
  }
  return clustered;
}
