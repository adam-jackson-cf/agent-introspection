/**
 * Read-only live data-invariant audit for `agent-introspection facts verify --invariants`.
 *
 * Exact async TypeScript port of `src/agent_introspection/facts/invariants.py`.
 */

import type { SqlRunner } from "../core/clickhouse";
import { DATABASE } from "./registry";

export const DEFAULT_INVARIANT_DAYS = 14;

const MAX_USAGE_DROP_PCT = 5.0;
const MAX_FANOUT_PCT = 1.0;
const MAX_ZERO_DURATION_PCT = 50.0;
const MIN_HOST_COVERAGE_PCT = 90.0;
const MAX_EMPTY_SESSION_PCT = 5.0;
const MAX_EMPTY_WORKDIR_PCT = 80.0;

export type InvariantStatus = "pass" | "warn" | "fail";

export interface InvariantCheckResult {
  readonly name: string;
  readonly status: InvariantStatus;
  readonly detail: string;
  readonly flagged?: readonly Readonly<Record<string, string | number>>[];
  readonly issues?: Readonly<Record<string, number>>;
}

export interface InvariantsReport {
  readonly status: InvariantStatus;
  readonly days: number;
  readonly checks: readonly InvariantCheckResult[];
}

export interface VerifyInvariantsOptions {
  readonly days?: number | undefined;
}

type JsonRow = Record<string, unknown>;

function roundTo(value: number, decimals: number): number {
  const factor = 10 ** decimals;
  return Math.round(value * factor) / factor;
}

function asNumber(value: unknown): number {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim() !== "") {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : 0;
  }
  return 0;
}

function asInt(value: unknown): number {
  return Math.trunc(asNumber(value));
}

function asString(value: unknown): string {
  return value === null || value === undefined ? "" : String(value);
}

async function queryRows(run: SqlRunner, sql: string): Promise<JsonRow[]> {
  const raw = await run(`${sql}\nFORMAT JSONEachRow`);
  const rows: JsonRow[] = [];
  for (const line of raw.split(/\r?\n/)) {
    if (line.trim()) {
      rows.push(JSON.parse(line) as JsonRow);
    }
  }
  return rows;
}

async function checkUsageToTaskAttribution(
  run: SqlRunner,
  days: number,
): Promise<InvariantCheckResult> {
  const sql = `
    WITH u AS (
        SELECT harness, sum(toFloat64(input_tokens + output_tokens)) AS usage_tokens
        FROM ${DATABASE}.usage_events_snapshot
        WHERE ts >= now64(9) - INTERVAL ${days} DAY
        GROUP BY harness
    ),
    r AS (
        SELECT harness, sum(toFloat64(input_tokens + output_tokens)) AS rollup_tokens
        FROM ${DATABASE}.daily_anchor_rollups FINAL
        WHERE date >= toDate(now(), 'UTC') - INTERVAL ${days - 1} DAY
        GROUP BY harness
    )
    SELECT
        coalesce(nullIf(u.harness, ''), r.harness) AS harness,
        coalesce(u.usage_tokens, 0.0) AS usage_tokens,
        coalesce(r.rollup_tokens, 0.0) AS rollup_tokens
    FROM u FULL OUTER JOIN r ON u.harness = r.harness
    ORDER BY harness
    `;
  const rows = await queryRows(run, sql);
  const flagged: Record<string, string | number>[] = [];
  for (const row of rows) {
    const usageTok = asNumber(row["usage_tokens"]);
    const rollupTok = asNumber(row["rollup_tokens"]);
    if (usageTok <= 0) continue;
    const diffPct = ((rollupTok - usageTok) / usageTok) * 100.0;
    if (diffPct > MAX_FANOUT_PCT || diffPct < -MAX_USAGE_DROP_PCT) {
      flagged.push({
        harness: asString(row["harness"]),
        usage_tokens: Math.trunc(usageTok),
        rollup_tokens: Math.trunc(rollupTok),
        diff_pct: roundTo(diffPct, 2),
      });
    }
  }
  const status: InvariantStatus = flagged.length > 0 ? "warn" : "pass";
  const detail =
    flagged.length > 0
      ? `${flagged.length} harness(es) diverge between usage_events and rollups`
      : `usage-to-rollup token parity within bounds (${rows.length} harnesses)`;
  return { name: "usage_to_task_attribution", status, detail, flagged };
}

async function checkModelCallDurations(
  run: SqlRunner,
  days: number,
): Promise<InvariantCheckResult> {
  const sql = `
    SELECT
        harness,
        count() AS calls,
        countIf(duration_seconds < 0.1) AS sub100ms_calls
    FROM ${DATABASE}.model_calls_snapshot
    WHERE ts >= now64(9) - INTERVAL ${days} DAY
    GROUP BY harness
    ORDER BY harness
    `;
  const rows = await queryRows(run, sql);
  const flagged: Record<string, string | number>[] = [];
  for (const row of rows) {
    const calls = asInt(row["calls"]);
    const sub = asInt(row["sub100ms_calls"]);
    if (calls < 20) continue;
    const pct = (100.0 * sub) / calls;
    if (pct > MAX_ZERO_DURATION_PCT) {
      flagged.push({
        harness: asString(row["harness"]),
        calls,
        sub100ms_pct: roundTo(pct, 1),
      });
    }
  }
  const status: InvariantStatus = flagged.length > 0 ? "warn" : "pass";
  const detail =
    flagged.length > 0
      ? `${flagged.length} harness(es) have >${MAX_ZERO_DURATION_PCT.toFixed(0)}% sub-100ms model calls`
      : "model call durations healthy across harnesses";
  return { name: "model_call_duration_health", status, detail, flagged };
}

async function checkHostAttribution(
  run: SqlRunner,
  days: number,
): Promise<InvariantCheckResult> {
  const sql = `
    SELECT
        harness,
        count() AS total_ops,
        countIf(host_name != '') AS with_host
    FROM ${DATABASE}.usage_events_snapshot
    WHERE ts >= now64(9) - INTERVAL ${days} DAY
    GROUP BY harness
    ORDER BY harness
    `;
  const rows = await queryRows(run, sql);
  const flagged: Record<string, string | number>[] = [];
  for (const row of rows) {
    const total = asInt(row["total_ops"]);
    const withHost = asInt(row["with_host"]);
    if (total < 20) continue;
    const pct = (100.0 * withHost) / total;
    if (pct < MIN_HOST_COVERAGE_PCT) {
      flagged.push({
        harness: asString(row["harness"]),
        total_ops: total,
        host_pct: roundTo(pct, 1),
      });
    }
  }
  const status: InvariantStatus = flagged.length > 0 ? "warn" : "pass";
  const detail =
    flagged.length > 0
      ? `${flagged.length} harness(es) below ${MIN_HOST_COVERAGE_PCT.toFixed(0)}% usage host.name coverage`
      : "usage host.name attribution healthy";
  return { name: "host_attribution_coverage", status, detail, flagged };
}

async function checkCanonicalEventsQuality(
  run: SqlRunner,
  days: number,
): Promise<InvariantCheckResult> {
  const sql = `
    SELECT
        harness,
        count() AS rows,
        countIf(session_id = '') AS empty_session,
        countIf(workdir = '') AS empty_workdir,
        countIf(startsWith(session_id, 'e2e-rollout-')) AS synthetic_rows
    FROM ${DATABASE}.canonical_events FINAL
    WHERE ts >= now64(6) - INTERVAL ${days} DAY AND harness != ''
    GROUP BY harness
    ORDER BY harness
    `;
  const rows = await queryRows(run, sql);
  const flagged: Record<string, string | number>[] = [];
  for (const row of rows) {
    const total = asInt(row["rows"]);
    if (total === 0) continue;
    const emptySPct = (100.0 * asInt(row["empty_session"])) / total;
    const emptyWPct = (100.0 * asInt(row["empty_workdir"])) / total;
    const synthetic = asInt(row["synthetic_rows"]);
    if (
      emptySPct > MAX_EMPTY_SESSION_PCT ||
      emptyWPct > MAX_EMPTY_WORKDIR_PCT ||
      synthetic > 0
    ) {
      flagged.push({
        harness: asString(row["harness"]),
        rows: total,
        empty_session_pct: roundTo(emptySPct, 1),
        empty_workdir_pct: roundTo(emptyWPct, 1),
        synthetic_rows: synthetic,
      });
    }
  }
  const status: InvariantStatus = flagged.length > 0 ? "warn" : "pass";
  const detail =
    flagged.length > 0
      ? `${flagged.length} harness(es) have canonical_events attribution or canary anomalies`
      : "canonical_events session_id, workdir, and canary checks clean";
  return { name: "canonical_events_quality", status, detail, flagged };
}

async function checkRollupAlgebra(
  run: SqlRunner,
  days: number,
): Promise<InvariantCheckResult> {
  const sql = `
    SELECT
        countIf(compaction_count < inferred_compaction_count) AS bad_compactions,
        countIf(explicit_outcome_calls > tool_calls) AS bad_explicit_calls,
        countIf(verified_tasks > edited_source_tasks) AS bad_verified_tasks
    FROM ${DATABASE}.daily_anchor_rollups FINAL
    WHERE date >= toDate(now(), 'UTC') - INTERVAL ${days - 1} DAY
    `;
  const rows = await queryRows(run, sql);
  const row: JsonRow = rows[0] ?? {};
  const keys = [
    "bad_compactions",
    "bad_explicit_calls",
    "bad_verified_tasks",
  ] as const;
  const issues: Record<string, number> = {};
  for (const key of keys) {
    const count = asInt(row[key]);
    if (count > 0) issues[key] = count;
  }
  const hasIssues = Object.keys(issues).length > 0;
  const status: InvariantStatus = hasIssues ? "fail" : "pass";
  const detail = hasIssues
    ? `rollup algebraic violations: ${JSON.stringify(issues)}`
    : "daily_anchor_rollups algebraic invariants clean";
  return { name: "rollup_algebra", status, detail, issues };
}

/** Run read-only live data-invariant checks over the facts store. */
export async function verifyInvariants(
  run: SqlRunner,
  options: VerifyInvariantsOptions | number = {},
): Promise<InvariantsReport> {
  const rawDays =
    typeof options === "number"
      ? options
      : (options.days ?? DEFAULT_INVARIANT_DAYS);
  const window = Math.max(1, Math.trunc(rawDays));
  const checks = [
    await checkUsageToTaskAttribution(run, window),
    await checkModelCallDurations(run, window),
    await checkHostAttribution(run, window),
    await checkCanonicalEventsQuality(run, window),
    await checkRollupAlgebra(run, window),
  ];
  const statuses = new Set(checks.map((check) => check.status));
  const overall: InvariantStatus = statuses.has("fail")
    ? "fail"
    : statuses.has("warn")
      ? "warn"
      : "pass";
  return { status: overall, days: window, checks };
}
