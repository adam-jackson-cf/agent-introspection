import { type Row } from "../../src/contracts";
import { ENABLED_HARNESSES } from "../views/sql-base";
import { SELECTED } from "./coverage";

const LOADER_STALE =
  "exception != '' OR (next_refresh_time > toDateTime('1970-01-02 00:00:00', 'UTC') AND ((status NOT IN ('Running', 'WaitingForDependencies') AND now() > next_refresh_time + INTERVAL 2 MINUTE) OR (status IN ('Running', 'WaitingForDependencies') AND last_success_time > toDateTime('1970-01-02 00:00:00', 'UTC') AND now() > next_refresh_time + INTERVAL 5 MINUTE)))";

export const LOADERS = `SELECT view, toString(status) AS status, toString(last_success_time) AS last_success,
    dateDiff('second', last_success_time, now()) AS age_seconds,
    toUInt8(${LOADER_STALE}) AS stale,
    written_rows,
    toUInt8(exception != '') AS refresh_error,
    extract(exception, '^Code: ([0-9]{1,5})[.]') AS error_code,
    extract(exception, 'maximum: ([0-9]{1,8}(?:[.][0-9]{1,3})? [KMG]iB)') AS memory_limit,
    extract(exception, 'attempt to allocate chunk of ([0-9]{1,8}(?:[.][0-9]{1,3})? [KMG]iB)') AS memory_request,
    toString(last_refresh_time) AS last_attempt,
    toString(next_refresh_time) AS next_attempt
FROM system.view_refreshes WHERE database = 'introspection' ORDER BY view`;

export const LOADER_SUMMARY = `SELECT count() AS total, countIf(stale = 1) AS failing, total - failing AS ok
FROM (SELECT toUInt8(${LOADER_STALE}) AS stale FROM system.view_refreshes WHERE database = 'introspection')`;

const FRESHNESS_CTES = `WITH
    facts AS (
        SELECT 'spans' AS source, harness, max(ts) AS latest, toUInt8(1) AS present FROM introspection.spans
        WHERE ts > now() - INTERVAL 1 DAY GROUP BY harness
        UNION ALL
        SELECT 'logs', harness, max(ts), toUInt8(1) FROM introspection.logs
        WHERE ts > now() - INTERVAL 1 DAY GROUP BY harness
        UNION ALL
        SELECT 'hooks',
            multiIf(producer = 'omp', 'oh-my-pi', producer = 'agy', 'antigravity-cli', producer != '', producer, 'agent-introspection'),
            max(occurred_at),
            toUInt8(1)
        FROM introspection.hook_events
        WHERE occurred_at > now() - INTERVAL 1 DAY GROUP BY 2
        UNION ALL
        SELECT 'canonical_events', harness, max(ts), toUInt8(1) FROM introspection.canonical_events
        WHERE ts > now() - INTERVAL 1 DAY AND harness != '' GROUP BY harness
    ),
    raw AS (
        SELECT source, harness, latest
        FROM introspection.pipeline_raw_freshness
    ),
    fresh AS (
SELECT r.source AS source, r.harness AS harness, toString(r.latest) AS source_latest,
    -- An unmatched join yields a default, not a timestamp: report no facts, never a lag.
    toUInt8(ifNull(f.present, 0) = 0) AS facts_missing,
    if(facts_missing = 1, NULL, toString(f.latest)) AS fact_latest,
    if(facts_missing = 1, NULL, greatest(dateDiff('second', f.latest, r.latest), 0)) AS lag_seconds,
    dateDiff('second', r.latest, now()) AS source_age_seconds
FROM raw AS r LEFT JOIN facts AS f ON f.source = r.source AND f.harness = r.harness
    )`;

export const FRESHNESS = `${FRESHNESS_CTES}
SELECT * FROM fresh WHERE ${SELECTED} ORDER BY harness, source`;

export const FRESHNESS_SUMMARY = `${FRESHNESS_CTES}
SELECT count() AS sources, countIf(facts_missing = 1) AS missing_facts,
    if(count() > 0, max(ifNull(lag_seconds, 0)), NULL) AS max_lag_seconds
FROM fresh WHERE ${SELECTED}`;

const USAGE_SNAPSHOT_WATERMARK =
  "coalesce((SELECT toDateTime64(last_success_time, 3, 'UTC') - INTERVAL 5 MINUTE FROM system.view_refreshes WHERE database = 'introspection' AND view = 'refresh_usage_events_recent' AND last_success_time > toDateTime('1970-01-02 00:00:00', 'UTC') LIMIT 1), now64(3) - INTERVAL 10 MINUTE)";
const PARITY_WINDOW_END = `least({end:DateTime64(3, 'UTC')}, now64(3) - INTERVAL 10 MINUTE, ${USAGE_SNAPSHOT_WATERMARK})`;
const PARITY_WINDOW_START = `greatest({start:DateTime64(3, 'UTC')}, ${PARITY_WINDOW_END} - INTERVAL 7 DAY)`;
const PARITY_START_NS = `toUInt64(toUnixTimestamp64Nano(toDateTime64(${PARITY_WINDOW_START}, 9, 'UTC')))`;
const PARITY_END_NS = `toUInt64(toUnixTimestamp64Nano(toDateTime64(${PARITY_WINDOW_END}, 9, 'UTC')))`;
const PARITY_CTES = `WITH
    raw AS (
        SELECT
            harness,
            toUInt64(sum(operations)) AS operations,
            toFloat64(sum(input)) AS input,
            toFloat64(sum(cached)) AS cached,
            toFloat64(sum(output)) AS output
        FROM introspection.pipeline_raw_parity
        WHERE ts >= ${PARITY_WINDOW_START} AND ts < ${PARITY_WINDOW_END}
            AND ts_ns >= ${PARITY_START_NS} AND ts_ns < ${PARITY_END_NS}
        GROUP BY harness
    ),
    facts AS (
        SELECT harness, count() AS operations, sum(input_tokens) AS input, sum(cached_input) AS cached,
            sum(output_tokens) AS output
        FROM introspection.usage_events_snapshot
        WHERE ts >= ${PARITY_WINDOW_START} AND ts < ${PARITY_WINDOW_END}
        GROUP BY harness
    ),
    checked AS (
SELECT toString(${PARITY_WINDOW_START}) AS window_start, toString(${PARITY_WINDOW_END}) AS window_end,
    -- A full join also checks harnesses present only in facts; a missing side counts as 0.
    if(r.harness != '', r.harness, f.harness) AS harness,
    ifNull(r.operations, 0) AS raw_operations, ifNull(f.operations, 0) AS fact_operations,
    ifNull(r.input, 0) AS raw_input, ifNull(f.input, 0) AS fact_input,
    ifNull(r.cached, 0) AS raw_cached, ifNull(f.cached, 0) AS fact_cached,
    ifNull(r.output, 0) AS raw_output, ifNull(f.output, 0) AS fact_output,
    toUInt8(raw_operations = fact_operations AND raw_input = fact_input
        AND raw_cached = fact_cached AND raw_output = fact_output) AS ok
FROM raw AS r FULL OUTER JOIN facts AS f ON f.harness = r.harness
WHERE raw_operations > 0 OR fact_operations > 0
    )`;

export const PARITY = `${PARITY_CTES}
SELECT * FROM checked WHERE ${SELECTED} ORDER BY harness`;

export const PARITY_SUMMARY = `${PARITY_CTES}
SELECT count() AS harnesses, countIf(ok = 1) AS matching,
    if(count() > 0, concat(substring(toString(${PARITY_WINDOW_START}), 1, 16), ' → ',
        substring(toString(${PARITY_WINDOW_END}), 1, 16), ' UTC'), '') AS window_label
FROM checked WHERE ${SELECTED}`;

type RecombinationSpec = {
  table: string;
  ts?: string;
  timeFilter?: string;
  measures: string[];
};

const RECOMBINATION: Record<string, RecombinationSpec> = {
  usage: {
    table: "introspection.usage_events_snapshot",
    ts: "ts",
    measures: [
      "count() AS operations",
      "sum(input_tokens) AS input",
      "sum(cached_input) AS cached",
      "sum(output_tokens) AS output",
      "uniqExact(harness, session_id) AS sessions",
    ],
  },
  diagnostics: {
    table: "introspection.task_diagnostics_snapshot",
    ts: "start_ts",
    measures: [
      "count() AS tasks",
      "countIf(is_structural_clean = 1) AS structural_clean_tasks",
      "countIf(edited_source_code = 1) AS edited_source_tasks",
      "countIf(edited_source_code = 1 AND verified_after_last_edit = 1) AS verified_tasks",
      "countIf(coalesce(errored, 0) = 1) AS errored_tasks",
      "countIf(coalesce(interrupted, 0) = 1) AS interrupted_tasks",
    ],
  },
  rollups: {
    table: "introspection.daily_anchor_rollups FINAL",
    timeFilter:
      "date >= toDate({start:DateTime64(3, 'UTC')}) AND date <= toDate({end:DateTime64(3, 'UTC')} - INTERVAL 1 SECOND)",
    measures: [
      "toUInt64(sum(tasks)) AS tasks",
      "toUInt64(sum(tool_calls)) AS tool_calls",
      "toUInt64(sum(failed_tool_calls)) AS failed_tool_calls",
      "toUInt64(sum(edited_source_tasks)) AS edited_source_tasks",
      "toUInt64(sum(verified_tasks)) AS verified_tasks",
    ],
  },
  tools: {
    table: "introspection.tool_calls_snapshot",
    ts: "ts",
    measures: [
      "count() AS calls",
      "countIf(outcome = 'failed') AS failed",
      "countIf(outcome IN ('succeeded', 'failed', 'aborted')) AS explicit",
    ],
  },
  provider: {
    table: "introspection.model_calls_snapshot",
    ts: "ts",
    measures: ["count() AS calls", "countIf(outcome = 'failed') AS failed"],
  },
};

const measureNames = (measures: string[]) =>
  measures.map((measure) => measure.split(" AS ")[1]!);

export function summarizeLoaders(loaders: readonly Row[]): Row[] {
  const total = loaders.length;
  const failing = loaders.filter(
    (row) => Number(row["stale"] ?? 0) === 1,
  ).length;
  return [{ total, failing, ok: total - failing }];
}

export function summarizeFreshness(freshness: readonly Row[]): Row[] {
  const sources = freshness.length;
  const missing_facts = freshness.filter(
    (row) => Number(row["facts_missing"] ?? 0) === 1,
  ).length;
  const max_lag_seconds =
    sources > 0
      ? Math.max(...freshness.map((row) => Number(row["lag_seconds"] ?? 0)))
      : null;
  return [{ sources, missing_facts, max_lag_seconds }];
}

export function summarizeParity(parity: readonly Row[]): Row[] {
  const harnesses = parity.length;
  const matching = parity.filter((row) => Number(row["ok"] ?? 0) === 1).length;
  const first = parity[0];
  const window_label =
    harnesses > 0 && first
      ? `${String(first["window_start"] ?? "").slice(0, 16)} → ${String(first["window_end"] ?? "").slice(0, 16)} UTC`
      : "";
  return [{ harnesses, matching, window_label }];
}

export function recombinationQueries(): Record<string, string> {
  const queries: Record<string, string> = {};
  for (const [check, spec] of Object.entries(RECOMBINATION)) {
    const timeWhere =
      spec.timeFilter ??
      `${spec.ts} >= {start:DateTime64(3, 'UTC')} AND ${spec.ts} < {end:DateTime64(3, 'UTC')}`;
    const where = `${timeWhere} AND harness IN ${ENABLED_HARNESSES}`;
    queries[`recomb:${check}`] =
      `SELECT harness, ${spec.measures.join(", ")} FROM ${spec.table} WHERE ${where} GROUP BY ROLLUP(harness)`;
  }
  return queries;
}

const sumMeasure = (grouped: Row[], name: string): number =>
  grouped.reduce((total, row) => total + Number(row[name] ?? 0), 0);

function splitRecombResult(
  results: Record<string, Row[]>,
  errors: Record<string, string>,
  check: string,
): { all: Row[]; grouped: Row[] } | null {
  const rollupKey = `recomb:${check}`;
  if (rollupKey in errors) return null;
  if (rollupKey in results) {
    const rows = results[rollupKey] ?? [];
    return {
      all: rows.filter((row) => String(row["harness"] ?? "") === ""),
      grouped: rows.filter((row) => String(row["harness"] ?? "") !== ""),
    };
  }
  if (`${check}:all` in errors || `${check}:harness` in errors) return null;
  return {
    all: results[`${check}:all`] ?? [],
    grouped: results[`${check}:harness`] ?? [],
  };
}

export function recombine(
  results: Record<string, Row[]>,
  errors: Record<string, string> = {},
): Row[] {
  const rows: Row[] = [];
  for (const [check, spec] of Object.entries(RECOMBINATION)) {
    const split = splitRecombResult(results, errors, check);
    if (!split) continue;
    const { all, grouped } = split;
    for (const name of measureNames(spec.measures)) {
      const direct = Number(all[0]?.[name] ?? 0);
      const summed = sumMeasure(grouped, name);
      rows.push({
        check,
        measure: name,
        all: direct,
        sum_of_harnesses: summed,
        harnesses: grouped.length,
        ok: Math.abs(direct - summed) < 1e-6,
      });
    }
  }
  return rows.toSorted((a, b) =>
    `${a["check"]}${a["measure"]}`.localeCompare(
      `${b["check"]}${b["measure"]}`,
    ),
  );
}
