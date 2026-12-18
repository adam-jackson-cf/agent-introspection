/**
 * ClickHouse SQL query builders and telemetry loaders for `diagnose session`.
 *
 * Parity port of the task/tool/usage/signal queries of `src/agent_introspection/diagnosis/session.py`.
 */

import { type SqlRunner, sqlString } from "../core/clickhouse";
import {
  type SessionScope,
  scopeTable,
  sessionBounds,
  tsBoundsPrefix,
} from "./session-horizon";
import { type SqlRow, asInt, compareCodePoint, queryRows } from "./sql";

export interface UserSignalsSummary {
  readonly total_signals: number;
  readonly by_type: Record<string, number>;
}

export interface SessionTelemetry {
  readonly source: "snapshot" | "live";
  readonly calls: SqlRow[];
  readonly usageRows: SqlRow[];
  readonly userSignals: UserSignalsSummary;
}

export function sessionTasksSql(scope: SessionScope): string {
  return `
SELECT
    task_id,
    turn_index,
    start_ts,
    end_ts,
    model,
    effort,
    repo_key,
    project_bucket,
    bucket_class,
    task_type,
    duration_seconds,
    post_first_error_s,
    cost_usd,
    subagent_cost_usd,
    input_tokens,
    cached_input,
    cache_creation_input,
    output_tokens,
    reasoning_tokens,
    read_edit_ratio,
    blind_edited_files,
    edited_code,
    verify_depth,
    verified_after_last_edit,
    cache_cliff,
    behavioral_regime,
    outcome_state,
    is_structural_clean,
    is_clean_interactive,
    corrected_next,
    correction_kind_next,
    friction_target_next,
    proactive_gap_next,
    sentiment_next
FROM ${scope.db}.task_diagnostics_snapshot
WHERE harness = ${scope.hLit} AND session_id = ${scope.sLit}
ORDER BY start_ts ASC, task_id ASC
FORMAT JSONEachRow
`;
}

export async function sessionTasks(
  run: SqlRunner,
  scope: SessionScope,
): Promise<SqlRow[]> {
  return queryRows(run, sessionTasksSql(scope));
}

export function sessionToolCallsSql(
  scope: SessionScope,
  taskRows: readonly SqlRow[],
): string {
  const taskIds = taskRows
    .map((row) => (row["task_id"] ? String(row["task_id"]) : ""))
    .filter((tid) => tid !== "");
  const taskIdClause =
    taskIds.length > 0
      ? ` OR (session_id = '' AND task_id IN (${taskIds.map((tid) => sqlString(tid)).join(", ")}))`
      : "";
  const tcPrefix = scope.tsPrefix.replaceAll("ts ", "tc.ts ");
  return `
SELECT
    toString(tc.ts) AS ts,
    task_id,
    tool,
    tool_family,
    action_kind,
    outcome,
    command_head,
    command_sub,
    error_category,
    failure_class,
    exit_code,
    duration_ms
FROM ${scopeTable(scope, "tool_calls")} AS tc
WHERE ${tcPrefix}harness = ${scope.hLit}
    AND (root_session_id = ${scope.sLit} OR session_id = ${scope.sLit}${taskIdClause})
ORDER BY tc.ts ASC
FORMAT JSONEachRow
`;
}

export function sessionUsageRowsSql(scope: SessionScope): string {
  const usageTable = scopeTable(scope, "usage_events");
  const callsTable = scopeTable(scope, "tool_calls");
  return `
SELECT
    toString(model) AS model,
    toString(effort) AS effort,
    toUInt64(count()) AS operations,
    toUInt64(sum(greatest(0.0, coalesce(input_tokens, 0.0)))) AS input_tokens,
    toUInt64(sum(greatest(0.0, coalesce(cached_input, 0.0)))) AS cached_input,
    toUInt64(sum(greatest(0.0, coalesce(cache_creation_input, 0.0)))) AS cache_creation_input,
    toUInt64(sum(greatest(0.0, coalesce(output_tokens, 0.0)))) AS output_tokens,
    toUInt64(sum(greatest(0.0, coalesce(reasoning_tokens, 0.0)))) AS reasoning_tokens
FROM ${usageTable}
WHERE ${scope.tsPrefix}harness = ${scope.hLit}
    AND (
        session_id = ${scope.sLit}
        OR session_id IN (
            SELECT DISTINCT session_id
            FROM ${callsTable}
            WHERE ${scope.tsPrefix}harness = ${scope.hLit}
                AND root_session_id = ${scope.sLit}
                AND session_id != ''
        )
        OR (
            session_id = ''
            AND trace_id != ''
            AND trace_id IN (
                SELECT DISTINCT trace_id
                FROM ${usageTable}
                WHERE ${scope.tsPrefix}harness = ${scope.hLit}
                    AND session_id = ${scope.sLit}
                    AND trace_id != ''
            )
        )
    )
GROUP BY model, effort
ORDER BY input_tokens DESC, model ASC, effort ASC
FORMAT JSONEachRow
`;
}

export function sessionUserSignalsSql(scope: SessionScope): string {
  return `
SELECT
    toString(signal) AS signal,
    toUInt64(count()) AS n
FROM ${scopeTable(scope, "user_signals")}
WHERE ${scope.tsPrefix}harness = ${scope.hLit}
    AND session_id = ${scope.sLit}
    AND signal != 'prompt'
    AND signal != ''
GROUP BY signal
ORDER BY n DESC, signal ASC
FORMAT JSONEachRow
`;
}

export async function sessionUserSignals(
  run: SqlRunner,
  scope: SessionScope,
): Promise<UserSignalsSummary> {
  const rows = await queryRows(run, sessionUserSignalsSql(scope));
  const counts = new Map<string, number>();
  let total = 0;
  for (const row of rows) {
    const raw = row["signal"];
    const sig = (raw ? String(raw) : "").trim();
    if (!sig) continue;
    const n = asInt(row["n"]);
    counts.set(sig, (counts.get(sig) ?? 0) + n);
    total += n;
  }
  const byType: Record<string, number> = {};
  for (const key of Array.from(counts.keys()).sort(compareCodePoint)) {
    byType[key] = counts.get(key)!;
  }
  return { total_signals: total, by_type: byType };
}

async function fetchLiveTelemetry(
  run: SqlRunner,
  baseScope: SessionScope,
  taskRows: readonly SqlRow[],
  tsPrefix: string,
): Promise<SessionTelemetry> {
  const liveScope: SessionScope = { ...baseScope, useLive: true, tsPrefix };
  return {
    source: "live",
    calls: await queryRows(run, sessionToolCallsSql(liveScope, taskRows)),
    usageRows: await queryRows(run, sessionUsageRowsSql(liveScope)),
    userSignals: await sessionUserSignals(run, liveScope),
  };
}

export async function loadSessionTelemetry(
  run: SqlRunner,
  baseScope: SessionScope,
  taskRows: readonly SqlRow[],
  hasPreHorizon: boolean,
): Promise<SessionTelemetry> {
  if (hasPreHorizon) {
    const bounds = await sessionBounds(
      run,
      baseScope.db,
      baseScope.hLit,
      baseScope.sLit,
    );
    if (bounds !== null && !bounds.found) {
      return {
        source: "live",
        calls: [],
        usageRows: [],
        userSignals: { total_signals: 0, by_type: {} },
      };
    }
    return fetchLiveTelemetry(run, baseScope, taskRows, tsBoundsPrefix(bounds));
  }
  const calls = await queryRows(run, sessionToolCallsSql(baseScope, taskRows));
  const usageRows = await queryRows(run, sessionUsageRowsSql(baseScope));
  const userSignals = await sessionUserSignals(run, baseScope);
  if (
    taskRows.length === 0 &&
    calls.length === 0 &&
    usageRows.length === 0 &&
    userSignals.total_signals === 0
  ) {
    const bounds = await sessionBounds(
      run,
      baseScope.db,
      baseScope.hLit,
      baseScope.sLit,
    );
    if (bounds !== null && bounds.found) {
      return fetchLiveTelemetry(
        run,
        baseScope,
        taskRows,
        tsBoundsPrefix(bounds),
      );
    }
  }
  return { source: "snapshot", calls, usageRows, userSignals };
}
