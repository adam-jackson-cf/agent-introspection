/**
 * ClickHouse SQL query builders and telemetry normalization helpers for Stage 1 extraction.
 *
 * Parity port of SQL helpers in `src/agent_introspection/diagnosis/extract.py`.
 */

import { sqlString } from "../facts/store";
import type { RawRecord } from "./extract-bridges-paths";
import { cursorClause } from "./sql";

export const EXTRACT_PAGE_ROWS = 20_000;
export const STALE_CAPTURE_SECONDS = 86_400;

export const TASK_CURSOR_KEYS = [
  "cursor_ts",
  "task_id",
  "harness",
  "session_id",
] as const;
export const WINDOW_CURSOR_KEYS = ["session_id"] as const;
export const FAILURE_CURSOR_KEYS = [
  "cursor_ts",
  "session_id",
  "call_id",
  "file_path",
] as const;

export function dateBoundsClause(
  tsCol: string,
  since: string | null,
  until: string | null,
): string {
  const clauses: string[] = [];
  if (since) {
    clauses.push(
      `${tsCol} >= parseDateTime64BestEffort(${sqlString(since)}, 6, 'UTC')`,
    );
  }
  if (until) {
    clauses.push(
      `${tsCol} <= parseDateTime64BestEffort(${sqlString(until)}, 6, 'UTC')`,
    );
  }
  return clauses.length > 0 ? ` AND ${clauses.join(" AND ")}` : "";
}

export function mapToolFailureKind(
  actionKind: string,
  errorCategory: string,
): string {
  if (actionKind === "verify") return "verify_failure";
  if (
    errorCategory === "build_compile" ||
    errorCategory === "runtime_or_syntax"
  ) {
    return "build_error";
  }
  return "tool_failure";
}

export function buildWindowSql(
  db: string,
  bucketLit: string,
  bounds: string,
  after: readonly string[],
): string {
  const cursor = cursorClause("session_id", after);
  return (
    "\nSELECT\n" +
    "    session_id,\n" +
    "    formatDateTime(min(ts), '%Y-%m-%dT%H:%i:%SZ', 'UTC') AS start_ts,\n" +
    "    formatDateTime(max(ts), '%Y-%m-%dT%H:%i:%SZ', 'UTC') AS end_ts,\n" +
    "    groupUniqArrayIf(target, action_kind = 'mutate_edit' AND target != '') AS edited_files\n" +
    `FROM ${db}.tool_calls_snapshot\n` +
    "LEFT ARRAY JOIN targets AS target\n" +
    `WHERE project_bucket = ${bucketLit} AND session_id != ''${bounds}${cursor}\n` +
    "GROUP BY session_id\n" +
    "ORDER BY session_id ASC\n" +
    `LIMIT ${EXTRACT_PAGE_ROWS}\n` +
    "FORMAT JSONEachRow\n"
  );
}

export function buildFailureSql(
  db: string,
  bucketLit: string,
  failureBounds: string,
  after: readonly string[],
): string {
  const cursor = cursorClause(
    "toString(t.ts), t.session_id, toString(t.call_id), target",
    after,
  );
  return (
    "\nSELECT\n" +
    "    t.session_id AS session_id,\n" +
    "    toString(t.ts) AS cursor_ts,\n" +
    "    toString(t.call_id) AS call_id,\n" +
    "    formatDateTime(t.ts, '%Y-%m-%dT%H:%i:%SZ', 'UTC') AS ts,\n" +
    "    target AS file_path,\n" +
    "    t.action_kind AS action_kind,\n" +
    "    t.error_category AS error_category,\n" +
    "    t.outcome AS outcome\n" +
    `FROM ${db}.tool_calls_snapshot AS t\n` +
    "LEFT ARRAY JOIN targets AS target\n" +
    `WHERE t.project_bucket = ${bucketLit}\n` +
    `    AND t.outcome != 'succeeded'${failureBounds}${cursor}\n` +
    "ORDER BY cursor_ts ASC, session_id ASC, call_id ASC, file_path ASC\n" +
    `LIMIT ${EXTRACT_PAGE_ROWS}\n` +
    "FORMAT JSONEachRow\n"
  );
}

export function buildTaskProvenanceSql(
  db: string,
  bucketLit: string,
  since: string | null,
  until: string | null,
  after: readonly string[],
): string {
  const clauses: string[] = [];
  if (since) {
    clauses.push(
      `t.end_ts >= parseDateTime64BestEffort(${sqlString(since)}, 6, 'UTC')`,
    );
  }
  if (until) {
    clauses.push(
      `t.start_ts <= parseDateTime64BestEffort(${sqlString(until)}, 6, 'UTC')`,
    );
  }
  const bounds =
    clauses.map((c) => ` AND ${c}`).join("") +
    cursorClause(
      "toString(t.start_ts), t.task_id, t.harness, t.session_id",
      after,
    );
  return (
    "\nSELECT\n" +
    "    t.session_id AS session_id,\n" +
    "    t.task_id AS task_id,\n" +
    "    toString(t.start_ts) AS cursor_ts,\n" +
    "    formatDateTime(t.start_ts, '%Y-%m-%dT%H:%i:%SZ', 'UTC') AS start_ts,\n" +
    "    formatDateTime(t.end_ts, '%Y-%m-%dT%H:%i:%SZ', 'UTC') AS end_ts,\n" +
    "    t.harness AS harness,\n" +
    "    t.model AS model,\n" +
    "    t.effort AS effort,\n" +
    "    t.compaction_count AS compactions,\n" +
    "    t.corrected_next AS corrected_next\n" +
    `FROM ${db}.task_diagnostics_snapshot AS t\n` +
    `WHERE t.project_bucket = ${bucketLit} AND t.session_id != ''${bounds}\n` +
    "ORDER BY cursor_ts ASC, task_id ASC, harness ASC, session_id ASC\n" +
    `LIMIT ${EXTRACT_PAGE_ROWS}\n` +
    "FORMAT JSONEachRow\n"
  );
}

export function buildCaptureWindowSql(db: string): string {
  return (
    "\nSELECT\n" +
    "    count() AS row_count,\n" +
    "    if(count() > 0, formatDateTime(min(ts), '%Y-%m-%dT%H:%i:%SZ', 'UTC'), '') AS first_ts,\n" +
    "    if(count() > 0, formatDateTime(max(ts), '%Y-%m-%dT%H:%i:%SZ', 'UTC'), '') AS last_ts\n" +
    `FROM ${db}.tool_calls_snapshot\n` +
    "FORMAT JSONEachRow\n"
  );
}

export function sessionEditedFiles(
  winRows: readonly RawRecord[],
): Map<string, readonly string[]> {
  const bySession = new Map<string, readonly string[]>();
  for (const row of winRows) {
    const sessionId = row["session_id"] ? String(row["session_id"]) : "";
    const rawFiles = row["edited_files"];
    if (!sessionId || !Array.isArray(rawFiles)) continue;
    const files = Array.from(new Set(rawFiles.filter(Boolean).map(String)));
    if (files.length > 0) bySession.set(sessionId, files);
  }
  return bySession;
}

export function isCorrected(value: unknown): boolean {
  if (typeof value === "boolean") return value;
  if (typeof value === "number") return Boolean(value);
  if (typeof value === "string") {
    const lower = value.trim().toLowerCase();
    return lower === "1" || lower === "true" || lower === "yes";
  }
  return false;
}
