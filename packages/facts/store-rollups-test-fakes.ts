/**
 * Fake async ClickHouse SqlRunner helpers for store/rollups tests.
 */

import { FactsError, type SqlRunner } from "../core/clickhouse";

export interface FakeRunnerHandle {
  readonly calls: string[];
  readonly run: SqlRunner;
}

export function createFakeRunner(
  responder: (
    sql: string,
    calls: readonly string[],
  ) => string | Promise<string>,
): FakeRunnerHandle {
  const calls: string[] = [];
  const run: SqlRunner = async (sql: string): Promise<string> => {
    calls.push(sql);
    return responder(sql, calls);
  };
  return { calls, run };
}

export interface StoreFakeOptions {
  readonly staleVerifyDb?: string;
  readonly existingRollupCols?: readonly string[];
  readonly oldestRollupDay?: string;
  readonly missingFreshnessTable?: boolean;
}

function respondSystemQuery(
  sql: string,
  options: StoreFakeOptions,
): string | null {
  if (sql.includes("FROM system.databases WHERE name LIKE")) {
    return options.staleVerifyDb
      ? `${JSON.stringify({ name: options.staleVerifyDb })}\n`
      : "";
  }
  if (sql.includes("FROM system.columns WHERE database = 'introspection'")) {
    const cols = options.existingRollupCols ?? [];
    return cols.map((name) => JSON.stringify({ name })).join("\n");
  }
  if (sql.includes("FROM system.view_refreshes")) {
    return `${JSON.stringify({ view: "load_spans", status: "Scheduled", written_rows: 42 })}\n`;
  }
  return null;
}

function respondFreshnessQuery(
  sql: string,
  options: StoreFakeOptions,
): string | null {
  if (sql.startsWith("SELECT source, harness, rows, latest FROM (")) {
    if (options.missingFreshnessTable) {
      throw new FactsError("Code: 60. DB::Exception: UNKNOWN_TABLE");
    }
    return `${JSON.stringify({ source: "spans", harness: "claude-code", rows: 10, latest: "2026-04-01 00:00:00" })}\n`;
  }
  if (sql.includes("AS source, toString(")) {
    if (options.missingFreshnessTable && sql.includes("prompt_labels")) {
      throw new FactsError("Code: 60. DB::Exception: UNKNOWN_TABLE");
    }
    return `${JSON.stringify({ source: "spans", harness: "claude-code", rows: 10, latest: "2026-04-01 00:00:00" })}\n`;
  }
  return null;
}

function respondRollupOrCompareQuery(
  sql: string,
  options: StoreFakeOptions,
): string {
  if (
    sql.includes("SELECT toString(min(date)) AS day") ||
    sql.includes("SELECT DISTINCT toString(d) AS day")
  ) {
    return options.oldestRollupDay
      ? `${JSON.stringify({ day: options.oldestRollupDay })}\n`
      : "";
  }
  if (sql.includes("uniqExact(date) AS active_days")) {
    const row = sql.includes("GROUP BY harness")
      ? {
          harness: "claude-code",
          rows: 2,
          active_days: 2,
          min_date: "2026-04-01",
          max_date: "2026-04-02",
        }
      : {
          rows: 2,
          active_days: 2,
          min_date: "2026-04-01",
          max_date: "2026-04-02",
        };
    return `${JSON.stringify(row)}\n`;
  }
  if (sql.includes("SELECT 'snapshot' AS side")) {
    return [
      JSON.stringify({ side: "snapshot", rows: 5, hash: "12345" }),
      JSON.stringify({ side: "view", rows: 5, hash: "12345" }),
    ].join("\n");
  }
  if (sql.startsWith("SELECT count() FROM introspection.")) {
    return "7\n";
  }
  return "";
}

export function createStoreFakeRunner(
  options: StoreFakeOptions,
): FakeRunnerHandle {
  return createFakeRunner((sql) => {
    const sys = respondSystemQuery(sql, options);
    if (sys !== null) return sys;
    const fresh = respondFreshnessQuery(sql, options);
    if (fresh !== null) return fresh;
    return respondRollupOrCompareQuery(sql, options);
  });
}

export function normalizeRegistryJson(stmts: readonly string[]): string[] {
  return stmts.map((s) =>
    /^INSERT INTO introspection(?:_verify_\d+_\d+)?\./.test(s)
      ? s.replaceAll(": ", ":").replaceAll(", ", ",")
      : s,
  );
}

export async function noSleep(): Promise<void> {
  // Instant sleep stub for unit tests.
}
