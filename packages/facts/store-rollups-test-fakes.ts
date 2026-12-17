/**
 * Fake async ClickHouse SqlRunner and Python oracle bridge for store/rollups tests.
 */

import { execFileSync } from "node:child_process";
import { resolve } from "node:path";

import { FactsError, type SqlRunner } from "../core/clickhouse";

export const REPO_ROOT = resolve(import.meta.dir, "../..");

export interface PythonOraclePayload {
  command_shape_sql: string;
  loader_ddls: string[];
  snapshot_statements: Record<string, string[]>;
  view_file_statements: Record<string, string[]>;
  backfill_statements: Record<string, string>;
  reader_role: string[];
  safety_migrations: string[];
  compare_usage: string;
  rollup_statements: string[];
  rollup_archive_setup: string[];
  rollup_archive_teardown: string[];
  rollup_archive_day: string[];
  rollup_active_dates: string;
  install_statements: string[];
  verify_statements: string[];
  refresh_plan: [string, string[]][];
  refresh_known_names: string[];
  backup_export: string[];
  backup_history_bounds: string;
  backup_protected_counts: string;
}

export function runPythonJson<T>(script: string): T {
  const out = execFileSync("uv", ["run", "python", "-c", script], {
    cwd: REPO_ROOT,
    encoding: "utf8",
    maxBuffer: 32 * 1024 * 1024,
  });
  return JSON.parse(out) as T;
}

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

export const PYTHON_ORACLE_SCRIPT = `
import json
from datetime import UTC, date, datetime
from agent_introspection.facts import backup, rollups, schema, store

start = datetime(2026, 3, 1, 0, 0, 0, tzinfo=UTC)
end = datetime(2026, 3, 1, 6, 0, 0, tzinfo=UTC)
cutoff = datetime(2026, 1, 15, 12, 30, 0, tzinfo=UTC)

out = {
    "command_shape_sql": schema.command_shape_sql(),
    "loader_ddls": [schema.loader_ddl(loader) for loader in schema.LOADERS],
    "snapshot_statements": {s.view: schema.snapshot_statements(s) for s in schema.SNAPSHOTS},
    "view_file_statements": {f: schema.view_file_statements(f) for f in schema.VIEW_FILES},
    "backfill_statements": {
        t: schema.backfill_statement(t, start, end)
        for t in ("spans", "logs", "hook_events", "canonical_events")
    },
    "reader_role": schema.reader_role_statements(user="introspection_reader", password="p'\\\\w"),
    "safety_migrations": schema.safety_events_snapshot_migration_statements(),
    "compare_usage": schema.compare_statement(schema.SNAPSHOTS[0]),
    "rollup_statements": rollups.rollup_statements(),
    "rollup_archive_setup": rollups.rollup_archive_setup_statements(),
    "rollup_archive_teardown": rollups.rollup_archive_teardown_statements(),
    "rollup_archive_day": rollups.rollup_archive_day_statements(
        date(2026, 3, 10),
        [date(2026, 3, 9), date(2026, 3, 10), date(2026, 3, 11)],
        [date(2025, 11, 1), date(2026, 3, 9)],
    ),
    "rollup_active_dates": rollups.rollup_active_dates_statement(
        date(2026, 3, 1), date(2026, 3, 10)
    ),
    "install_statements": store.install_statements(["claude-code", "codex"]),
    "verify_statements": store.verify_statements(["claude-code"], "introspection_verify_1700000000_1"),
    "refresh_plan": [[name, list(deps)] for name, deps in store.refresh_plan()],
    "refresh_known_names": store.refresh_known_names(),
    "backup_export": [backup.export_query(t, cutoff) for t in backup.BACKUP_TABLES],
    "backup_history_bounds": backup.history_bounds_query(),
    "backup_protected_counts": backup.protected_counts_query(cutoff),
}
print(json.dumps(out))
`;
