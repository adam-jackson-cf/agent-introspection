import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, test } from "bun:test";
import { type Registry, type Row } from "../src/contracts";
import { queryRows } from "../../packages/diagnosis/sql";
import {
  loadRegistry,
  splitStatements,
  verifyStatements,
  type SqlRunner,
} from "../../packages/facts/store";
import {
  assembleSanitizationBundle,
  countsFromRollupRows,
  countsFromRows,
  DAILY_ROWS_ROLLUP,
  ROUTE_COUNTS_ROLLUP_QUERY,
  routeCountQueries,
  SANITIZATION_BY_HARNESS,
  SANITIZATION_ROLLUP_QUERY,
  UNROUTED_ROLLUP_QUERY,
  unroutedFromRollupRows,
  unroutedQuery,
  unroutedTotalsQuery,
} from "./pipeline";
import { DAILY_ROWS } from "./pipeline/jev-and-parity";
import { SANITIZATION_WINDOWED } from "./pipeline/sanitization";
import { execClickhouse } from "./reconciliation-seed";

const PARITY_DB = "introspection_pipeline_rollup_parity";
const DAY_MS = 86_400_000;
const SIGNOZ_STUB = resolve(
  import.meta.dir,
  "../../tests/sandbox/signoz-stub.sql",
);

function isRefreshComplete(row: Row | null): boolean {
  const status = String(row?.["status"] ?? "");
  const okAt = String(row?.["ok_at"] ?? "");
  return status === "Scheduled" && okAt !== "" && !okAt.startsWith("1970");
}

async function refreshAndWait(view: string): Promise<void> {
  await execClickhouse(`SYSTEM REFRESH VIEW ${PARITY_DB}.${view}`);
  for (let i = 0; i < 60; i += 1) {
    const raw = await execClickhouse(
      `SELECT toString(status) AS status, exception, toString(last_success_time) AS ok_at FROM system.view_refreshes WHERE database = '${PARITY_DB}' AND view = '${view}' FORMAT JSONEachRow`,
    );
    const row = raw.trim() ? (JSON.parse(raw.trim()) as Row) : null;
    const err = String(row?.["exception"] ?? "");
    if (err) throw new Error(`${view} failed: ${err}`);
    if (isRefreshComplete(row)) return;
    await Bun.sleep(200);
  }
  throw new Error(`timed out waiting for ${view}`);
}

const normUnrouted = (rows: Row[]) =>
  rows
    .map((r) => ({
      source: r["source"],
      harness: r["harness"],
      name: r["name"],
      n: Number(r["n"]),
      active_7d: Number(r["active_7d"]),
    }))
    .toSorted((a, b) =>
      `${a.source}:${a.harness}:${a.name}`.localeCompare(
        `${b.source}:${b.harness}:${b.name}`,
      ),
    );

const normTotals = (rows: Row[]) =>
  rows
    .map((r) => ({
      harness: r["harness"],
      names: Number(r["names"]),
      rows: Number(r["rows"]),
      active_names: Number(r["active_names"]),
      active_rows: Number(r["active_rows"]),
    }))
    .toSorted((a, b) => String(a.harness).localeCompare(String(b.harness)));

const normSanSource = (rows: Row[]) =>
  rows.map((r) => ({
    source: String(r["source"] ?? ""),
    rows: Number(r["rows"] ?? 0),
    forbidden_keys: Number(r["forbidden_keys"] ?? 0),
    long_status: Number(r["long_status"] ?? 0),
    home_paths: Number(r["home_paths"] ?? 0),
    violations: Number(r["violations"] ?? 0),
  }));

const normSanHarness = (rows: Row[]) =>
  rows.map((r) => ({
    harness: String(r["harness"] ?? ""),
    rows: Number(r["rows"] ?? 0),
    clean_rows: Number(r["clean_rows"] ?? 0),
    forbidden_keys: Number(r["forbidden_keys"] ?? 0),
    status_over_limit: Number(r["status_over_limit"] ?? 0),
    home_paths: Number(r["home_paths"] ?? 0),
    violations: Number(r["violations"] ?? 0),
    clean_rate: r["clean_rate"] === null ? null : Number(r["clean_rate"]),
  }));

async function assertRouteParity(
  reg: Registry,
  bound: Record<string, string>,
): Promise<void> {
  const runBound: SqlRunner = (sql) =>
    execClickhouse(
      `${sql.replaceAll("introspection.", `${PARITY_DB}.`)} FORMAT JSONEachRow`,
      bound,
    );
  const liveRouteSqls = routeCountQueries(reg);
  const liveRouteRows: Record<string, Row[]> = {};
  for (const [src, sql] of Object.entries(liveRouteSqls)) {
    liveRouteRows[src] = (await queryRows(runBound, sql)) as Row[];
  }
  const liveRoutes = countsFromRows(reg, liveRouteRows);
  const rollupRoutes = countsFromRollupRows(
    reg,
    (await queryRows(runBound, ROUTE_COUNTS_ROLLUP_QUERY)) as Row[],
  );
  for (const [route, liveByH] of liveRoutes.total.entries()) {
    for (const [h, liveTotal] of liveByH.entries()) {
      if (liveTotal === 0) continue;
      expect(rollupRoutes.total.get(route)?.get(h)).toBe(liveTotal);
      expect(rollupRoutes.unexplained.get(route)?.get(h)).toBe(
        liveRoutes.unexplained.get(route)?.get(h),
      );
      expect(rollupRoutes.first.get(route)?.get(h)).toBe(
        liveRoutes.first.get(route)?.get(h),
      );
    }
  }
}

async function seedAndRefreshRollups(): Promise<Record<string, string>> {
  const todayStart = new Date();
  todayStart.setUTCHours(0, 0, 0, 0);
  const ydayStart = new Date(todayStart.getTime() - DAY_MS);
  const tmrwStart = new Date(todayStart.getTime() + DAY_MS);
  const ydayTs = `${ydayStart.toISOString().slice(0, 10)} 10:00:00.000`;
  const todayTs = `${todayStart.toISOString().slice(0, 10)} 11:00:00.000`;
  const loadedAt = `${todayStart.toISOString().slice(0, 10)} 11:05:00.000`;

  const seedSql = `
      INSERT INTO ${PARITY_DB}.spans (ts, trace_id, span_id, parent_span_id, harness, name, duration_ns, has_error, status_code, status_message, attrs_string, attrs_number, attrs_bool, loaded_at) VALUES
        (toDateTime64('${ydayTs}', 9, 'UTC'), 'tr1', 'sp1', '', 'oh-my-pi', 'execute_tool read', 12000000, false, 'OK', 'ok', map('gen_ai.conversation.id', 's1'), map(), map(), toDateTime64('${loadedAt}', 3, 'UTC')),
        (toDateTime64('${todayTs}', 9, 'UTC'), 'tr2', 'sp2', '', 'claude-code', 'unregistered_custom_span', 5000000, false, 'OK', 'ok', map('prompt', 'bad'), map(), map(), toDateTime64('${loadedAt}', 3, 'UTC'));
      INSERT INTO ${PARITY_DB}.logs (ts, log_id, trace_id, span_id, harness, event_name, severity, attrs_string, attrs_number, attrs_bool, loaded_at) VALUES
        (toDateTime64('${ydayTs}', 9, 'UTC'), 'lg1', 'tr1', 'sp1', 'codex_cli_rs', 'codex.api_request', 'INFO', map('conversation.id', 'codex-s1', 'model', 'gpt-5'), map('input_token_count', 100.0), map(), toDateTime64('${loadedAt}', 3, 'UTC')),
        (toDateTime64('${todayTs}', 9, 'UTC'), 'lg2', 'tr2', 'sp2', 'claude-code', 'unregistered_custom_log', 'INFO', map(), map(), map(), toDateTime64('${loadedAt}', 3, 'UTC'));
      INSERT INTO ${PARITY_DB}.hook_events (event_id, occurred_at, producer, session_id, event_type, attrs_string, attrs_number, loaded_at) VALUES
        ('hk1', toDateTime64('${ydayTs}', 6, 'UTC'), 'codex', 'codex-s1', 'session_start', map(), map(), toDateTime64('${loadedAt}', 3, 'UTC')),
        ('hk2', toDateTime64('${todayTs}', 6, 'UTC'), 'omp', 's1', 'unregistered_custom_hook', map(), map(), toDateTime64('${loadedAt}', 3, 'UTC'));
      INSERT INTO ${PARITY_DB}.canonical_events (event_id, schema, event_type, ts, harness, harness_version, host_id, session_id, root_session_id, turn_id, workdir, source_mode, payload_json, loaded_at) VALUES
        ('ce1', 'agent-introspection/1', 'turn', toDateTime64('${todayTs}', 6, 'UTC'), 'claude-code', '1.0', 'host1', 's-ce', 's-ce', 't1', 'repo', 'live', '{"ok":true}', toDateTime64('${loadedAt}', 3, 'UTC'));
    `;
  for (const stmt of splitStatements(seedSql)) {
    await execClickhouse(stmt);
  }

  for (const view of [
    "load_spans",
    "load_logs",
    "load_hook_events",
    "load_canonical_events",
    "refresh_codex_session_harnesses",
    "refresh_daily_route_counts_recent",
    "refresh_daily_ingest_counts_recent",
    "refresh_daily_unrouted_counts_recent",
    "refresh_daily_pipeline_sanitization_recent",
  ]) {
    await refreshAndWait(view);
  }

  return {
    start: `${ydayStart.toISOString().slice(0, 10)} 00:00:00.000`,
    end: `${tmrwStart.toISOString().slice(0, 10)} 00:00:00.000`,
    harness: "",
  };
}

describe("daily pipeline rollups parity against ClickHouse 25.5", () => {
  test("daily_route_counts, daily_ingest_counts, daily_unrouted_counts, and daily_pipeline_sanitization match live queries", async () => {
    const enabled = ["claude-code", "oh-my-pi", "codex_cli_rs"];
    const reg = loadRegistry() as unknown as Registry;
    for (const stmt of splitStatements(readFileSync(SIGNOZ_STUB, "utf8"))) {
      await execClickhouse(stmt);
    }
    try {
      for (const stmt of verifyStatements(enabled, PARITY_DB)) {
        for (const single of splitStatements(stmt)) {
          await execClickhouse(single);
        }
      }
      const bound = await seedAndRefreshRollups();
      const runBound: SqlRunner = (sql) =>
        execClickhouse(
          `${sql.replaceAll("introspection.", `${PARITY_DB}.`)} FORMAT JSONEachRow`,
          bound,
        );
      await assertRouteParity(reg, bound);

      expect((await queryRows(runBound, DAILY_ROWS_ROLLUP)) as Row[]).toEqual(
        (await queryRows(runBound, DAILY_ROWS)) as Row[],
      );

      const [liveUnroutedList, liveUnroutedTotals, rollupUnroutedRaw] =
        await Promise.all([
          queryRows(runBound, unroutedQuery(reg)) as Promise<Row[]>,
          queryRows(runBound, unroutedTotalsQuery(reg)) as Promise<Row[]>,
          queryRows(runBound, UNROUTED_ROLLUP_QUERY) as Promise<Row[]>,
        ]);
      const rollupUnrouted = unroutedFromRollupRows(rollupUnroutedRaw);
      expect(normUnrouted(rollupUnrouted.list)).toEqual(
        normUnrouted(liveUnroutedList),
      );
      expect(normTotals(rollupUnrouted.totals)).toEqual(
        normTotals(liveUnroutedTotals),
      );

      const [liveSanSrc, liveSanHar, rollupSanRaw] = await Promise.all([
        queryRows(runBound, SANITIZATION_WINDOWED) as Promise<Row[]>,
        queryRows(runBound, SANITIZATION_BY_HARNESS) as Promise<Row[]>,
        queryRows(runBound, SANITIZATION_ROLLUP_QUERY) as Promise<Row[]>,
      ]);
      const rollupSan = assembleSanitizationBundle(rollupSanRaw);
      expect(normSanSource(rollupSan.bySource)).toEqual(
        normSanSource(liveSanSrc),
      );
      expect(normSanHarness(rollupSan.byHarness)).toEqual(
        normSanHarness(liveSanHar),
      );
    } finally {
      await execClickhouse(`DROP DATABASE IF EXISTS ${PARITY_DB} SYNC`).catch(
        () => undefined,
      );
    }
  }, 180_000);
});
