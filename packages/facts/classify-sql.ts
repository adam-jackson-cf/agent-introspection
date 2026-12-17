/**
 * ClickHouse SQL query builders and insert statements for prompt classification.
 *
 * Parity port of the SQL layer in `src/agent_introspection/facts/classify.py`.
 */

import { insertChunks, sqlString } from "../core/clickhouse";
import { MAX_ATTEMPTS } from "./classify-http";
import { CLASSIFIER_VERSION, QUESTION_VERSION } from "./classify-rubric";

export const DATABASE = "introspection";
export const ATTEMPT_KEY_SEP = "#attempt:";
const RAW_LOG_SERVICE_EXPR = "resource.`service.name`::String";

export const SERVICE_ALIASES: Readonly<Record<string, string>> = {
  "Codex Desktop": "codex-app-server",
};

/** Map raw telemetry service names to their canonical harness identifier. */
export function canonicalServiceName(serviceName: string): string {
  return SERVICE_ALIASES[serviceName] ?? serviceName;
}

/** Build a ClickHouse SQL expression normalizing aliased service names. */
export function canonicalServiceSql(expr: string): string {
  const entries = Object.entries(SERVICE_ALIASES);
  if (entries.length === 0) return expr;
  if (entries.length === 1) {
    const [raw, canonical] = entries[0] ?? ["", ""];
    return `if((${expr}) = ${sqlString(raw)}, ${sqlString(canonical)}, (${expr}))`;
  }
  const arms = entries
    .map(
      ([raw, canonical]) =>
        `(${expr}) = ${sqlString(raw)}, ${sqlString(canonical)}`,
    )
    .join(", ");
  return `multiIf(${arms}, (${expr}))`;
}

/** Expand canonical service names to include any configured raw aliases. */
export function serviceNamesWithAliases(
  canonicalNames: readonly string[],
): string[] {
  const canonicalSet = new Set(canonicalNames);
  const result: string[] = [];
  const seen = new Set<string>();
  for (const name of canonicalNames) {
    if (!seen.has(name)) {
      seen.add(name);
      result.push(name);
    }
  }
  for (const [raw, canonical] of Object.entries(SERVICE_ALIASES)) {
    if (canonicalSet.has(canonical) && !seen.has(raw)) {
      seen.add(raw);
      result.push(raw);
    }
  }
  return result;
}

/** Format a versioned attempt key used when a relabel fails so existing labels survive. */
export function attemptPromptKey(
  promptKey: string,
  classifierVersion = CLASSIFIER_VERSION,
  questionVersion = QUESTION_VERSION,
): string {
  return `${promptKey}${ATTEMPT_KEY_SEP}v${classifierVersion}:${questionVersion}`;
}

function serviceMatchSql(
  expr: string,
  canonicalNames: readonly string[],
): string {
  const names = serviceNamesWithAliases(canonicalNames);
  if (names.length === 1) {
    return `${expr} = ${sqlString(names[0] ?? "")}`;
  }
  return `${expr} IN (${names.map(sqlString).join(", ")})`;
}

function promptSourceSql(): string {
  const canonicalHarness = canonicalServiceSql(RAW_LOG_SERVICE_EXPR);
  const claudeMatch = serviceMatchSql(RAW_LOG_SERVICE_EXPR, ["claude-code"]);
  const codexMatch = serviceMatchSql(RAW_LOG_SERVICE_EXPR, [
    "codex-app-server",
    "codex_cli_rs",
    "codex_exec",
  ]);
  const ompMatch = serviceMatchSql(RAW_LOG_SERVICE_EXPR, ["oh-my-pi"]);
  const agyMatch = serviceMatchSql(RAW_LOG_SERVICE_EXPR, ["antigravity-cli"]);
  return `    SELECT
        raw.harness AS harness, raw.prompt_key AS prompt_key, raw.session_id AS session_id,
        raw.prompt_id AS prompt_id, raw.ts AS ts, raw.prompt AS prompt,
        if(
            raw.session_id != '',
            toUInt32(row_number() OVER (
                PARTITION BY raw.session_id ORDER BY raw.raw_ts ASC, raw.prompt_key ASC
            )),
            toUInt32(2)
        ) AS turn_index
    FROM (
        SELECT
            ${canonicalHarness} AS harness, id AS prompt_key,
            multiIf(
                startsWith(harness, 'codex'), attributes_string['conversation.id'],
                harness = 'antigravity-cli', attributes_string['gen_ai.conversation.id'],
                attributes_string['session.id']
            ) AS session_id,
            attributes_string['prompt.id'] AS prompt_id, timestamp AS raw_ts,
            toString(fromUnixTimestamp64Nano(toInt64(timestamp), 'UTC')) AS ts,
            attributes_string['prompt'] AS prompt
        FROM signoz_logs.distributed_logs_v2
        WHERE timestamp > toUInt64(toUnixTimestamp(now() - INTERVAL {days} DAY)) * 1000000000
            AND (
                (${claudeMatch} AND attributes_string['event.name'] = 'user_prompt')
                OR (${codexMatch} AND attributes_string['event.name'] = 'codex.user_prompt')
                OR (${ompMatch} AND attributes_string['event.name'] = 'omp.user_prompt')
                OR (${agyMatch} AND attributes_string['event.name'] = 'agy.user_prompt')
            )
            AND attributes_string['prompt'] != ''
            AND NOT match(attributes_string['prompt'], '^[\\[<]?REDACTED[\\]>]?$')
    ) AS raw`;
}

function buildQueryTemplate(relabel: boolean, retryFailed = false): string {
  const sourceSql = promptSourceSql();
  const attemptSep = sqlString(ATTEMPT_KEY_SEP);
  const rubricPred = relabel
    ? "classifier_version >= {min_version} AND question_version = {current_qv}"
    : `classifier_version = ${CLASSIFIER_VERSION} AND question_version = ${sqlString(QUESTION_VERSION)}`;
  const doneExpr = relabel
    ? `max(status = 'labelled' AND ${rubricPred})`
    : "max(status = 'labelled')";
  const attemptFilter = retryFailed
    ? "(coalesce(l.attempts, 0) < {max_attempts} OR coalesce(l.last_request_failed, 0) = 1)"
    : "coalesce(l.attempts, 0) < {max_attempts}";
  return `
SELECT p.harness AS harness, p.prompt_key AS prompt_key, p.session_id AS session_id,
    p.prompt_id AS prompt_id, p.ts AS ts, p.prompt AS prompt, p.turn_index AS turn_index,
    toUInt32(coalesce(l.attempts, 0)) AS attempts
FROM (
${sourceSql}
) AS p
LEFT JOIN (
    SELECT
        splitByString(${attemptSep}, prompt_key)[1] AS base_prompt_key,
        maxIf(attempts, ${rubricPred}) AS attempts,
        ${doneExpr} AS done,
        argMaxIf(reason, classified_at, status != 'labelled' AND ${rubricPred})
            = 'request_failed' AS last_request_failed
    FROM {database}.prompt_labels FINAL
    GROUP BY base_prompt_key
) AS l ON l.base_prompt_key = p.prompt_key
WHERE coalesce(l.done, 0) = 0 AND ${attemptFilter}
ORDER BY p.ts DESC
LIMIT {limit}
FORMAT JSONEachRow
`;
}

export const PENDING_QUERY: string = buildQueryTemplate(false);
export const RELABEL_QUERY: string = buildQueryTemplate(true);

export const PROMPT_LABELS_STRUCTURE =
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
  "cost_usd Float64, latency_ms UInt32";

export interface PendingQueryOptions {
  readonly days: number;
  readonly limit: number;
  readonly relabelBelowVersion?: number | null | undefined;
  readonly relabel?: boolean | undefined;
  readonly retryFailed?: boolean | undefined;
}

/** Render the ClickHouse pending-prompt selection SQL for a classify run. */
export function buildPendingQuery(options: PendingQueryOptions): string {
  const isRelabel =
    Boolean(options.relabel) || options.relabelBelowVersion != null;
  const template = buildQueryTemplate(isRelabel, Boolean(options.retryFailed));
  const minVersion =
    options.relabelBelowVersion == null
      ? CLASSIFIER_VERSION
      : Math.trunc(options.relabelBelowVersion);
  return template
    .replaceAll("{days}", String(Math.trunc(options.days)))
    .replaceAll("{limit}", String(Math.trunc(options.limit)))
    .replaceAll("{database}", DATABASE)
    .replaceAll("{max_attempts}", String(MAX_ATTEMPTS))
    .replaceAll("{min_version}", String(minVersion))
    .replaceAll("{current_qv}", sqlString(QUESTION_VERSION));
}

/** Render chunked ClickHouse INSERT statements for classified prompt label rows. */
export function insertPromptLabelsSql(
  rows: readonly Record<string, unknown>[],
): string[] {
  const first = rows[0];
  if (!first) return [];
  const structure = `${sqlString(PROMPT_LABELS_STRUCTURE)}, `;
  const columns = Object.keys(first).join(", ");
  const lines = rows.map((row) => JSON.stringify(row));
  return insertChunks(lines).map(
    (chunk) =>
      `INSERT INTO ${DATABASE}.prompt_labels (${columns}) ` +
      `SELECT ${columns} FROM format(JSONEachRow, ${structure}` +
      `${sqlString(chunk.join("\n"))}) SETTINGS date_time_input_format = 'best_effort'`,
  );
}
