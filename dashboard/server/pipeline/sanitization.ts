import {
  CANONICAL_FORBIDDEN_PRED,
  CANONICAL_HOME_PATH_PRED,
  CANONICAL_LONG_STATUS_PRED,
  HOOK_FORBIDDEN_PRED,
  HOOK_HARNESS_EXPR,
  HOOK_HOME_PATH_PRED,
  HOOK_LONG_STATUS_PRED,
  LOG_FORBIDDEN_PRED,
  LOG_HOME_PATH_PRED,
  LOG_LONG_STATUS_PRED,
  SPAN_FORBIDDEN_PRED,
  SPAN_HOME_PATH_PRED,
  SPAN_LONG_STATUS_PRED,
} from "../../../packages/facts/rollups-pipeline/sanitization-sql";
import { type Row } from "../../src/contracts";
import { type Query } from "../clickhouse";
import { isWholeUtcDayWindow, START, type Params } from "./coverage";

export {
  FRESHNESS,
  FRESHNESS_SUMMARY,
  LOADER_SUMMARY,
  LOADERS,
  PARITY,
  PARITY_SUMMARY,
  recombinationQueries,
  recombine,
  summarizeFreshness,
  summarizeLoaders,
  summarizeParity,
} from "./loaders-and-parity";

const END_PARAM = "{end:DateTime64(3, 'UTC')}";
const START_NS = `toUInt64(toUnixTimestamp64Nano(toDateTime64(${START}, 9, 'UTC')))`;
const END_NS = `toUInt64(toUnixTimestamp64Nano(toDateTime64(${END_PARAM}, 9, 'UTC')))`;

const SOURCE_ORDER = [
  "spans",
  "logs",
  "hook_events",
  "canonical_events",
  "signoz_hook_logs",
] as const;

const sanitizationTables = (windowed: boolean): string => {
  const harnessPred = `({harness:String} = '' OR harness = {harness:String})`;
  const hookHarnessPred = `({harness:String} = '' OR multiIf(producer = 'omp', 'oh-my-pi', producer = 'agy', 'antigravity-cli', producer) = {harness:String})`;
  const spansWhere = windowed
    ? `WHERE ts >= ${START} AND ts < ${END_PARAM} AND ${harnessPred}`
    : `WHERE ${harnessPred}`;
  const logsWhere = spansWhere;
  const hooksWhere = windowed
    ? `WHERE occurred_at >= ${START} AND occurred_at < ${END_PARAM} AND ${hookHarnessPred}`
    : `WHERE ${hookHarnessPred}`;
  const canonicalWhere = spansWhere;
  const rawSanitizationWhere = windowed
    ? `WHERE ts >= ${START} AND ts < ${END_PARAM} AND ts_ns >= ${START_NS} AND ts_ns < ${END_NS} AND {harness:String} = ''`
    : `WHERE {harness:String} = ''`;
  return `SELECT 'spans' AS source, count() AS rows,
    countIf(${SPAN_FORBIDDEN_PRED}) AS forbidden_keys,
    countIf(${SPAN_LONG_STATUS_PRED}) AS long_status,
    countIf(${SPAN_HOME_PATH_PRED}) AS home_paths
FROM introspection.spans FINAL
${spansWhere}
UNION ALL
SELECT 'logs', count(), countIf(${LOG_FORBIDDEN_PRED}),
    countIf(${LOG_LONG_STATUS_PRED}),
    countIf(${LOG_HOME_PATH_PRED})
FROM introspection.logs FINAL
${logsWhere}
UNION ALL
SELECT 'hook_events', count(), countIf(${HOOK_FORBIDDEN_PRED}),
    countIf(${HOOK_LONG_STATUS_PRED}),
    countIf(${HOOK_HOME_PATH_PRED})
FROM introspection.hook_events FINAL
${hooksWhere}
UNION ALL
SELECT 'canonical_events', count(), countIf(${CANONICAL_FORBIDDEN_PRED}),
    countIf(${CANONICAL_LONG_STATUS_PRED}),
    countIf(${CANONICAL_HOME_PATH_PRED})
FROM introspection.canonical_events FINAL
${canonicalWhere}
UNION ALL
-- Aggregate-only SQL SECURITY DEFINER view over raw SigNoz hook/spool logs (zero raw bodies exposed).
SELECT 'signoz_hook_logs',
    toUInt64(sum(rows)),
    toUInt64(sum(forbidden_keys)),
    toUInt64(sum(long_status)),
    toUInt64(sum(home_paths))
FROM introspection.pipeline_raw_sanitization
${rawSanitizationWhere}`;
};

const sanitizationQuery = (
  windowed: boolean,
): string => `SELECT source, sum(rows) AS rows, sum(forbidden_keys) AS forbidden_keys,
    sum(long_status) AS long_status, sum(home_paths) AS home_paths, sum(violations) AS violations
FROM (
    SELECT source, rows, forbidden_keys, long_status, home_paths,
        forbidden_keys + long_status + home_paths AS violations
    FROM (${sanitizationTables(windowed)})
) GROUP BY ROLLUP(source)
ORDER BY indexOf(['spans', 'logs', 'hook_events', 'canonical_events', 'signoz_hook_logs'], source)
SETTINGS max_threads = 2`;

export const SANITIZATION = sanitizationQuery(false);
export const SANITIZATION_WINDOWED = sanitizationQuery(true);

export const SANITIZATION_BY_HARNESS = `WITH
    per_source AS (
        SELECT
            harness,
            count() AS src_rows,
            countIf(NOT ((${SPAN_FORBIDDEN_PRED}) OR (${SPAN_LONG_STATUS_PRED}) OR (${SPAN_HOME_PATH_PRED}))) AS src_clean_rows,
            countIf(${SPAN_FORBIDDEN_PRED}) AS src_forbidden_keys,
            countIf(${SPAN_LONG_STATUS_PRED}) AS src_status_over_limit,
            countIf(${SPAN_HOME_PATH_PRED}) AS src_home_paths
        FROM introspection.spans FINAL
        WHERE ts >= ${START} AND ts < ${END_PARAM}
        GROUP BY harness
        UNION ALL
        SELECT
            harness,
            count() AS src_rows,
            countIf(NOT ((${LOG_FORBIDDEN_PRED}) OR (${LOG_LONG_STATUS_PRED}) OR (${LOG_HOME_PATH_PRED}))) AS src_clean_rows,
            countIf(${LOG_FORBIDDEN_PRED}) AS src_forbidden_keys,
            countIf(${LOG_LONG_STATUS_PRED}) AS src_status_over_limit,
            countIf(${LOG_HOME_PATH_PRED}) AS src_home_paths
        FROM introspection.logs FINAL
        WHERE ts >= ${START} AND ts < ${END_PARAM}
        GROUP BY harness
        UNION ALL
        SELECT
            ${HOOK_HARNESS_EXPR} AS harness,
            count() AS src_rows,
            countIf(NOT ((${HOOK_FORBIDDEN_PRED}) OR (${HOOK_LONG_STATUS_PRED}) OR (${HOOK_HOME_PATH_PRED}))) AS src_clean_rows,
            countIf(${HOOK_FORBIDDEN_PRED}) AS src_forbidden_keys,
            countIf(${HOOK_LONG_STATUS_PRED}) AS src_status_over_limit,
            countIf(${HOOK_HOME_PATH_PRED}) AS src_home_paths
        FROM introspection.hook_events AS h FINAL
        LEFT JOIN introspection.codex_session_harnesses_cache AS c
            ON h.producer = 'codex' AND c.session_id = h.session_id
        WHERE h.occurred_at >= ${START} AND h.occurred_at < ${END_PARAM}
        GROUP BY harness
        UNION ALL
        SELECT
            if(harness != '', harness, 'unresolved') AS harness,
            count() AS src_rows,
            countIf(NOT ((${CANONICAL_FORBIDDEN_PRED}) OR (${CANONICAL_LONG_STATUS_PRED}) OR (${CANONICAL_HOME_PATH_PRED}))) AS src_clean_rows,
            countIf(${CANONICAL_FORBIDDEN_PRED}) AS src_forbidden_keys,
            countIf(${CANONICAL_LONG_STATUS_PRED}) AS src_status_over_limit,
            countIf(${CANONICAL_HOME_PATH_PRED}) AS src_home_paths
        FROM introspection.canonical_events FINAL
        WHERE ts >= ${START} AND ts < ${END_PARAM}
        GROUP BY harness
    ),
    agg AS (
        SELECT
            s.harness AS harness,
            toUInt64(sum(s.src_rows)) AS total_rows,
            toUInt64(sum(s.src_clean_rows)) AS total_clean_rows,
            toUInt64(sum(s.src_forbidden_keys)) AS total_forbidden_keys,
            toUInt64(sum(s.src_status_over_limit)) AS total_status_over_limit,
            toUInt64(sum(s.src_home_paths)) AS total_home_paths
        FROM per_source AS s
        WHERE ({harness:String} = '' OR s.harness = {harness:String})
        GROUP BY s.harness
    )
SELECT
    a.harness AS harness,
    a.total_rows AS rows,
    a.total_clean_rows AS clean_rows,
    a.total_forbidden_keys AS forbidden_keys,
    a.total_status_over_limit AS status_over_limit,
    a.total_home_paths AS home_paths,
    toUInt64(a.total_forbidden_keys + a.total_status_over_limit + a.total_home_paths) AS violations,
    if(a.total_rows > 0, round(100.0 * toFloat64(a.total_clean_rows) / toFloat64(a.total_rows), 2), NULL) AS clean_rate
FROM agg AS a
ORDER BY violations DESC, rows DESC, harness
SETTINGS max_threads = 2`;

export const SANITIZATION_ROLLUP_QUERY = `SELECT
    source,
    harness,
    toUInt64(sum(rows)) AS rows,
    toUInt64(sum(clean_rows)) AS clean_rows,
    toUInt64(sum(forbidden_keys)) AS forbidden_keys,
    toUInt64(sum(long_status)) AS long_status,
    toUInt64(sum(home_paths)) AS home_paths
FROM introspection.daily_pipeline_sanitization FINAL
WHERE date >= toDate(${START})
    AND date <= toDate(${END_PARAM} - INTERVAL 1 SECOND)
    AND ({harness:String} = '' OR harness = {harness:String})
GROUP BY source, harness`;

export type SanitizationBundle = {
  bySource: Row[];
  byHarness: Row[];
};

type SanAcc = {
  rows: number;
  clean: number;
  forbidden: number;
  longStatus: number;
  homePaths: number;
};

const emptySanAcc = (): SanAcc => ({
  rows: 0,
  clean: 0,
  forbidden: 0,
  longStatus: 0,
  homePaths: 0,
});

function addSanAcc(target: SanAcc, row: Row): void {
  target.rows += Number(row["rows"] ?? 0);
  target.clean += Number(row["clean_rows"] ?? 0);
  target.forbidden += Number(row["forbidden_keys"] ?? 0);
  target.longStatus += Number(row["long_status"] ?? 0);
  target.homePaths += Number(row["home_paths"] ?? 0);
}

const toSourceRow = (source: string, acc: SanAcc): Row => ({
  source,
  rows: acc.rows,
  forbidden_keys: acc.forbidden,
  long_status: acc.longStatus,
  home_paths: acc.homePaths,
  violations: acc.forbidden + acc.longStatus + acc.homePaths,
});

const toHarnessRow = (harness: string, acc: SanAcc): Row => ({
  harness,
  rows: acc.rows,
  clean_rows: acc.clean,
  forbidden_keys: acc.forbidden,
  status_over_limit: acc.longStatus,
  home_paths: acc.homePaths,
  violations: acc.forbidden + acc.longStatus + acc.homePaths,
  clean_rate:
    acc.rows > 0 ? Math.round((10000 * acc.clean) / acc.rows) / 100 : null,
});

export function assembleSanitizationBundle(rows: Row[]): SanitizationBundle {
  const total = emptySanAcc();
  const bySrc = new Map<string, SanAcc>();
  const byHar = new Map<string, SanAcc>();
  for (const row of rows) {
    const source = String(row["source"] ?? "");
    addSanAcc(total, row);
    const srcAcc = bySrc.get(source) ?? emptySanAcc();
    addSanAcc(srcAcc, row);
    bySrc.set(source, srcAcc);
    if (source !== "signoz_hook_logs") {
      const key = String(row["harness"] ?? "") || "unresolved";
      const harAcc = byHar.get(key) ?? emptySanAcc();
      addSanAcc(harAcc, row);
      byHar.set(key, harAcc);
    }
  }
  const bySource: Row[] = [toSourceRow("", total)];
  for (const src of SOURCE_ORDER) {
    bySource.push(toSourceRow(src, bySrc.get(src) ?? emptySanAcc()));
  }
  const byHarness: Row[] = [...byHar.entries()]
    .map(([harness, entry]) => toHarnessRow(harness, entry))
    .toSorted(
      (a, b) =>
        Number(b["violations"]) - Number(a["violations"]) ||
        Number(b["rows"]) - Number(a["rows"]) ||
        String(a["harness"]).localeCompare(String(b["harness"])),
    );
  return { bySource, byHarness };
}

export const sanitizationRows = (
  query: Query,
  params?: Params,
): Promise<Row[]> =>
  params?.["start"] && params?.["end"]
    ? query(SANITIZATION_WINDOWED, {
        start: params["start"],
        end: params["end"],
        harness: params["harness"] ?? "",
      })
    : query(SANITIZATION, { harness: params?.["harness"] ?? "" });

export async function sanitizationBundle(
  query: Query,
  params: Params,
  options?: { useRollup?: boolean },
): Promise<SanitizationBundle> {
  const scoped = {
    start: params["start"] ?? "",
    end: params["end"] ?? "",
    harness: params["harness"] ?? "",
  };
  if (options?.useRollup && isWholeUtcDayWindow(scoped)) {
    return assembleSanitizationBundle(
      await query(SANITIZATION_ROLLUP_QUERY, scoped),
    );
  }
  const [bySource, byHarness] = await Promise.all([
    sanitizationRows(query, scoped),
    query(SANITIZATION_BY_HARNESS, scoped),
  ]);
  return { bySource, byHarness };
}
