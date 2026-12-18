/**
 * Snapshot-horizon detection and retained-view time-bounds helpers for `diagnose session`.
 *
 * Parity port of the horizon helpers of `src/agent_introspection/diagnosis/session.py`.
 */

import { type SqlRunner, sqlString } from "../core/clickhouse";
import { SNAPSHOT_DAYS } from "../facts/schema-constants";
import { type SqlRow, asInt, queryRows } from "./sql";

export interface SessionScope {
  readonly db: string;
  readonly hLit: string;
  readonly sLit: string;
  readonly useLive: boolean;
  readonly tsPrefix: string;
}

export interface SessionBounds {
  readonly found: boolean;
  readonly minTs: string;
  readonly maxTs: string;
}

export function scopeTable(scope: SessionScope, base: string): string {
  const suffix = scope.useLive ? "" : "_snapshot";
  return `${scope.db}.${base}${suffix}`;
}

export function sessionPreHorizonSql(
  db: string,
  hLit: string,
  sLit: string,
): string {
  const cutoff = SNAPSHOT_DAYS;
  return `
SELECT toUInt8(
    exists(
        SELECT 1 FROM ${db}.spans
        WHERE harness = ${hLit}
            AND ts < now64(9) - INTERVAL ${cutoff} DAY
            AND (
                attrs_string['gen_ai.conversation.id'] = ${sLit}
                OR attrs_string['session.id'] = ${sLit}
                OR attrs_string['conversation.id'] = ${sLit}
                OR attrs_string['thread.id'] = ${sLit}
            )
        LIMIT 1
    )
    OR exists(
        SELECT 1 FROM ${db}.logs
        WHERE harness = ${hLit}
            AND ts < now64(9) - INTERVAL ${cutoff} DAY
            AND (
                attrs_string['session.id'] = ${sLit}
                OR attrs_string['conversation.id'] = ${sLit}
                OR attrs_string['gen_ai.conversation.id'] = ${sLit}
                OR attrs_string['thread.id'] = ${sLit}
            )
        LIMIT 1
    )
    OR exists(
        SELECT 1 FROM ${db}.hook_rows
        WHERE harness = ${hLit}
            AND ts < now64(6) - INTERVAL ${cutoff} DAY
            AND session_id = ${sLit}
        LIMIT 1
    )
) AS has_pre_horizon_data
FORMAT JSONEachRow
`;
}

export async function sessionHasPreHorizonData(
  run: SqlRunner,
  db: string,
  hLit: string,
  sLit: string,
): Promise<boolean> {
  try {
    const rows = await queryRows(run, sessionPreHorizonSql(db, hLit, sLit));
    return rows.length > 0 && asInt(rows[0]!["has_pre_horizon_data"]) > 0;
  } catch (err) {
    if (err instanceof Error) return false;
    throw err;
  }
}

export function sessionBoundsSql(
  db: string,
  hLit: string,
  sLit: string,
): string {
  return `
SELECT
    toUInt8(count() > 0) AS found,
    if(count() > 0, toString(min(min_ts) - INTERVAL 1 HOUR), '') AS min_ts,
    if(count() > 0, toString(max(max_ts) + INTERVAL 1 HOUR), '') AS max_ts
FROM (
    SELECT min(ts) AS min_ts, max(ts) AS max_ts
    FROM ${db}.spans
    WHERE harness = ${hLit}
        AND (
            attrs_string['gen_ai.conversation.id'] = ${sLit}
            OR attrs_string['session.id'] = ${sLit}
            OR attrs_string['conversation.id'] = ${sLit}
            OR attrs_string['thread.id'] = ${sLit}
        )
    HAVING count() > 0
    UNION ALL
    SELECT min(ts) AS min_ts, max(ts) AS max_ts
    FROM ${db}.logs
    WHERE harness = ${hLit}
        AND (
            attrs_string['session.id'] = ${sLit}
            OR attrs_string['conversation.id'] = ${sLit}
            OR attrs_string['gen_ai.conversation.id'] = ${sLit}
            OR attrs_string['thread.id'] = ${sLit}
        )
    HAVING count() > 0
    UNION ALL
    SELECT
        toDateTime64(min(ts), 9, 'UTC') AS min_ts,
        toDateTime64(max(ts), 9, 'UTC') AS max_ts
    FROM ${db}.hook_rows
    WHERE harness = ${hLit}
        AND session_id = ${sLit}
    HAVING count() > 0
)
FORMAT JSONEachRow
`;
}

export async function sessionBounds(
  run: SqlRunner,
  db: string,
  hLit: string,
  sLit: string,
): Promise<SessionBounds | null> {
  let rows: SqlRow[];
  try {
    rows = await queryRows(run, sessionBoundsSql(db, hLit, sLit));
  } catch (err) {
    if (err instanceof Error) return null;
    throw err;
  }
  const row = rows[0];
  if (row === undefined || !Object.hasOwn(row, "found")) return null;
  if (asInt(row["found"]) === 0) {
    return { found: false, minTs: "", maxTs: "" };
  }
  const minTs = String(row["min_ts"] ?? "").trim();
  const maxTs = String(row["max_ts"] ?? "").trim();
  if (!minTs || !maxTs) return null;
  return { found: true, minTs, maxTs };
}

export function tsBoundsPrefix(bounds: SessionBounds | null): string {
  if (bounds === null || !bounds.found || !bounds.minTs || !bounds.maxTs) {
    return "";
  }
  return (
    `ts >= toDateTime64(${sqlString(bounds.minTs)}, 9, 'UTC') ` +
    `AND ts <= toDateTime64(${sqlString(bounds.maxTs)}, 9, 'UTC') AND `
  );
}

export function sessionHorizonMetadata(
  hasPreHorizon: boolean,
  taskCount: number,
): readonly [boolean, boolean, string | null] {
  if (!hasPreHorizon) return [false, false, null];
  const days = SNAPSHOT_DAYS;
  if (taskCount === 0) {
    return [
      true,
      false,
      `Session telemetry predates the ${days}-day snapshot horizon; ` +
        "tool_calls, usage_events, and user_signals were loaded from retained live views, " +
        "while task_diagnostics_snapshot and safety_events_snapshot remain bounded to the " +
        `last ${days} days (pre-horizon tasks and safety events are excluded).`,
    ];
  }
  return [
    false,
    true,
    `Session straddles the ${days}-day snapshot horizon; ` +
      "tool_calls, usage_events, and user_signals were loaded from retained live views, " +
      "while task_diagnostics_snapshot and safety_events_snapshot remain bounded to the " +
      `last ${days} days (earlier turns and safety events beyond ${days} days are excluded).`,
  ];
}
