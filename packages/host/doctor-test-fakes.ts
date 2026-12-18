/**
 * Reusable ClickHouse SQL and doctor probe fakes for `doctor-setup.test.ts`.
 */

import * as fs from "node:fs";
import { join, resolve } from "node:path";
import {
  FactsError,
  type ClickHouseAccess,
  type SqlRunner,
} from "../core/clickhouse";
import type { Probes } from "./doctor";
import { LOG_COLUMNS, SPAN_COLUMNS } from "./preflight";

const TMP_BASE = process.env["TMPDIR"] ?? "/tmp";
const READY_JSON = Buffer.from(
  '{"signals":["tokens"],"harnesses":["claude-code"]}',
  "utf8",
);
export const LOCAL_GET = (url: string): readonly [number, Buffer] =>
  url.endsWith("/ping")
    ? [200, Buffer.from("Ok.\n", "utf8")]
    : [200, READY_JSON];

export const ALL_FACTS_OBJECTS = [
  "spans",
  "logs",
  "hook_events",
  "prompt_labels",
  "daily_anchor_rollups",
  "load_spans",
  "load_logs",
  "load_hook_events",
  "refresh_daily_anchor_rollups_today",
  "refresh_daily_anchor_rollups_history",
] as const;

export async function withTempDir<T>(
  fn: (dir: string) => T | Promise<T>,
): Promise<T> {
  const dir = fs.mkdtempSync(join(TMP_BASE, "ai-doc-"));
  try {
    return await fn(dir);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

export const jsonRows = (rows: readonly Record<string, unknown>[]): string =>
  rows.map((r) => JSON.stringify(r)).join("\n");

export function writeText(filePath: string, content: string): string {
  fs.mkdirSync(resolve(filePath, ".."), { recursive: true });
  fs.writeFileSync(filePath, content, "utf8");
  return filePath;
}

export interface FakeSqlOptions {
  readonly version?: string;
  readonly objects?: readonly string[];
  readonly refreshers?: readonly Record<string, unknown>[];
  readonly rollupRow?: Record<string, unknown> | null;
  readonly snapshotRow?: Record<string, unknown>;
  readonly backupBounds?: readonly Record<string, unknown>[];
  readonly readerMode?: boolean;
  readonly log?: string[];
}

function columnsAnswer(sql: string): string | null {
  if (!sql.includes("FROM system.columns")) return null;
  if (sql.includes("distributed_signoz_index_v3")) {
    return jsonRows(SPAN_COLUMNS.map((name) => ({ name, type: "String" })));
  }
  if (sql.includes("distributed_logs_v2")) {
    return jsonRows(
      LOG_COLUMNS.map((name) => ({
        name,
        type: name === "resource" ? "JSON" : "String",
      })),
    );
  }
  return "";
}

function grantsAnswer(sql: string, readerMode: boolean): string | null {
  if (sql.startsWith("CHECK GRANT ")) {
    if (!readerMode) return "1\n";
    return sql.startsWith("CHECK GRANT SELECT ") ? "1\n" : "0\n";
  }
  if (sql === "SHOW GRANTS") {
    return readerMode
      ? "GRANT SELECT ON introspection.* TO reader\n"
      : "GRANT ALL ON *.* TO default\n";
  }
  return null;
}

function tablesAnswer(sql: string, opts: FakeSqlOptions): string | null {
  if (!sql.includes("FROM system.tables WHERE database = 'introspection'")) {
    return null;
  }
  if (sql.includes("SELECT count()")) return "10\n";
  return jsonRows(
    (opts.objects ?? ALL_FACTS_OBJECTS).map((name) => ({ name })),
  );
}

function preflightCoreAnswer(sql: string, opts: FakeSqlOptions): string | null {
  if (sql === "SELECT version()") return `${opts.version ?? "25.5.6.14"}\n`;
  const grants = grantsAnswer(sql, Boolean(opts.readerMode));
  if (grants !== null) return grants;
  if (sql.includes("signoz_logs.distributed_logs_v2 LIMIT 1")) {
    if (opts.readerMode) {
      throw new FactsError("Code: 497. DB::Exception: ACCESS_DENIED");
    }
    return "1\n";
  }
  const cols = columnsAnswer(sql);
  if (cols !== null) return opts.readerMode ? "" : cols;
  return tablesAnswer(sql, opts);
}

function viewRefreshesAnswer(sql: string, opts: FakeSqlOptions): string | null {
  if (!sql.includes("FROM system.view_refreshes")) return null;
  if (sql.includes("WHERE 0")) return "";
  const defaults = [
    {
      view: "refresh_daily_anchor_rollups_today",
      status: "Scheduled",
      last_success_time: "2026-04-02 10:00:00",
      exception: "",
    },
    {
      view: "refresh_daily_anchor_rollups_history",
      status: "Scheduled",
      last_success_time: "2026-04-02 10:00:00",
      exception: "",
    },
  ];
  return jsonRows(opts.refreshers ?? defaults);
}

function rollupAndBackupAnswer(
  sql: string,
  opts: FakeSqlOptions,
): string | null {
  if (sql.includes("FROM introspection.daily_anchor_rollups FINAL")) {
    if (opts.rollupRow === null) {
      throw new FactsError("UNKNOWN_TABLE daily_anchor_rollups");
    }
    return jsonRows([
      opts.rollupRow ?? {
        rows: 5,
        active_days: 2,
        min_date: "2026-04-01",
        max_date: "2026-04-02",
      },
    ]);
  }
  if (sql.includes("FROM introspection.task_diagnostics_snapshot FORMAT")) {
    return jsonRows([opts.snapshotRow ?? { rows: 5, max_date: "2026-04-02" }]);
  }
  if (sql.includes("oldest_ts")) return jsonRows(opts.backupBounds ?? []);
  return null;
}

export function makeFakeSql(opts: FakeSqlOptions = {}): SqlRunner {
  return async (sql: string): Promise<string> => {
    opts.log?.push(sql);
    const hit =
      preflightCoreAnswer(sql, opts) ??
      viewRefreshesAnswer(sql, opts) ??
      rollupAndBackupAnswer(sql, opts);
    if (hit !== null) return hit;
    return sql.startsWith("SELECT count() FROM introspection.") ? "0\n" : "";
  };
}

export function makeClickHouseAccess(
  runSql: SqlRunner,
  urls?: string[],
): ClickHouseAccess {
  return {
    fetch: async (input, init) => {
      const base = input.split("/?", 1)[0] ?? input;
      if (urls && !urls.includes(base)) urls.push(base);
      const sql = typeof init?.body === "string" ? init.body : "";
      try {
        return new Response(await runSql(sql), { status: 200 });
      } catch (error) {
        const msg = error instanceof Error ? error.message : String(error);
        return new Response(`DB::Exception: ${msg}`, { status: 500 });
      }
    },
  };
}

const UNREACHABLE_SQL: SqlRunner = async () => {
  throw new FactsError("ClickHouse HTTP request failed: ECONNREFUSED");
};
const DEFAULT_SCHEDULE = {
  scheduler: "launchd",
  label: "dev.agent-introspection.facts-sync",
  installed: true,
  loaded: true,
};
const DEFAULT_DASHBOARD = {
  scheduler: "launchd",
  installed: true,
  loaded: true,
  ready: true,
};
const EMPTY_DRIFT = {
  services: [],
  unregistered: [],
  unnamed_rows: 0,
  drifted: false,
};

export function makeFakeProbes(
  home: string,
  runSql: SqlRunner | null,
  overrides: Partial<Probes> = {},
): Probes {
  return {
    connect: () => runSql ?? UNREACHABLE_SQL,
    tcpOpen: () => true,
    postJson: () => 200,
    httpGet: LOCAL_GET,
    scheduleStatus: () => DEFAULT_SCHEDULE,
    dashboardStatus: () => DEFAULT_DASHBOARD,
    detect: () => ({ signoz_present: false }),
    driftReport: () => EMPTY_DRIFT,
    harness: {
      which: (bin) => `/usr/local/bin/${bin}`,
      version: () => "2.1.76",
      environ: { HOME: home },
      home,
    },
    ...overrides,
  };
}
