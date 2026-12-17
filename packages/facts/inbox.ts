/**
 * Batched JSONEachRow ClickHouse insert statement builder for inbox tables.
 *
 * Exact TypeScript port of `src/agent_introspection/facts/inbox.py`.
 */

import { insertChunks, sqlString } from "../core/clickhouse";
import { DATABASE } from "./registry";

export type InboxRow = Readonly<Record<string, unknown>>;

const STRUCTURES: Readonly<Record<string, string>> = {
  prompt_labels:
    "harness String, session_id String, prompt_key String, prompt_id String, " +
    "ts DateTime64(9, 'UTC'), prompt_length UInt32, attempts UInt8, " +
    "classified_at DateTime64(3, 'UTC'), status String, reason String, " +
    "task_type String, task_type_confidence Float32, correction Float32, " +
    "correction_kind String, sentiment String, sentiment_confidence Float32, " +
    "proactive_gap Float32, handoff_intent String, handoff_any_fits Float32, " +
    "prompt_specificity UInt8, prompt_specificity_score Float32, " +
    "complexity UInt8, complexity_score Float32, " +
    "rework_severity UInt8, rework_severity_score Float32, " +
    "friction_target String, friction_target_confidence Float32, " +
    "classifier_model String, classifier_version UInt16, question_version String, " +
    "cost_usd Float64, latency_ms UInt32",
};

/** Build chunked ClickHouse INSERT statements for `table` using `format(JSONEachRow, ...)`. */
export function insertStatements(
  table: string,
  rows: readonly InboxRow[],
): string[] {
  const firstRow = rows[0];
  if (firstRow === undefined) {
    return [];
  }
  const schema = Object.hasOwn(STRUCTURES, table)
    ? STRUCTURES[table]
    : undefined;
  const structure = schema !== undefined ? `${sqlString(schema)}, ` : "";
  const columns = Object.keys(firstRow).join(", ");
  const lines = rows.map((row) => JSON.stringify(row));
  return insertChunks(lines).map(
    (chunk) =>
      `INSERT INTO ${DATABASE}.${table} (${columns}) ` +
      `SELECT ${columns} FROM format(JSONEachRow, ${structure}` +
      sqlString(chunk.join("\n")) +
      ") SETTINGS date_time_input_format = 'best_effort'",
  );
}
