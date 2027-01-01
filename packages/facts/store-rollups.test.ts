import { afterEach, describe, expect, it } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { FactsError } from "../core/clickhouse";
import * as backupMod from "./backup";
import * as invariantsMod from "./invariants";
import * as sqlAssets from "./sql-assets";
import * as storeMod from "./store";
import {
  createFakeRunner,
  createStoreFakeRunner,
  noSleep,
} from "./store-rollups-test-fakes";

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  sqlAssets.clearSqlAssetOverrides();
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe("sql-assets", () => {
  it("resolves disk assets and honors in-memory overrides", () => {
    expect(sqlAssets.listSqlAssets()).toContain("001_tables.sql");
    expect(sqlAssets.loadSqlAsset("001_tables.sql")).toContain(
      "CREATE DATABASE IF NOT EXISTS introspection",
    );
    sqlAssets.registerSqlAssets({ "001_tables.sql": "-- overridden" });
    expect(sqlAssets.loadSqlAsset("001_tables.sql")).toBe("-- overridden");
    sqlAssets.clearSqlAssetOverrides();
    expect(sqlAssets.loadSqlAsset("001_tables.sql")).toContain("introspection");
  });
});

describe("facts DDL, snapshots, rollups, and backup SQL builders", () => {
  it("renders valid commandShapeSql, loaders, snapshots, views, backfill, and RBAC DDL", () => {
    const cmdSql = storeMod.commandShapeSql();
    expect(cmdSql.length).toBeGreaterThan(200);
    expect(cmdSql).not.toMatch(/\{[a-z_]+\}/);

    const loaders = storeMod.loaderStatements();
    expect(loaders).toHaveLength(storeMod.LOADERS.length);
    for (const ddl of loaders) {
      expect(ddl).toContain("CREATE MATERIALIZED VIEW");
      expect(ddl).toContain("introspection.");
      expect(ddl).not.toMatch(/\{[a-z_]+\}/);
    }

    for (const snapshot of storeMod.SNAPSHOTS) {
      const joined = storeMod.snapshotStatements(snapshot).join("\n");
      expect(joined).toContain(`${snapshot.view}_snapshot`);
      expect(joined).toContain(`refresh_${snapshot.view}_history`);
      expect(joined).toContain(`refresh_${snapshot.view}_recent`);
    }
    for (const file of storeMod.VIEW_FILES) {
      const stmts = storeMod.viewFileStatements(file);
      expect(stmts.length).toBeGreaterThan(0);
      for (const stmt of stmts) expect(stmt).not.toMatch(/\{[a-z_]+\}/);
    }
    const start = new Date("2026-03-01T00:00:00Z");
    const end = new Date("2026-03-01T06:00:00Z");
    for (const target of ["spans", "logs", "hook_events", "canonical_events"]) {
      const sql = storeMod.backfillStatement(target, start, end);
      expect(sql).toContain(`INSERT INTO introspection.${target}`);
      expect(sql).toContain("2026-03-01 00:00:00");
      expect(sql).toContain("2026-03-01 06:00:00");
    }
    const rbac = storeMod
      .readerRoleStatements({ user: "introspection_reader", password: "p'\\w" })
      .join("\n");
    expect(rbac).toContain("introspection_reader");
    expect(rbac).toContain("p\\'\\\\w");
    expect(storeMod.compareStatement(storeMod.SNAPSHOTS[0]!)).toContain(
      "usage_events_snapshot",
    );
  });

  it("renders deterministic rollups, install/verify DDL, refresh plan, and backup queries", () => {
    expect(storeMod.rollupStatements().length).toBeGreaterThan(0);
    expect(storeMod.rollupArchiveSetupStatements().length).toBeGreaterThan(0);
    expect(storeMod.rollupArchiveTeardownStatements().length).toBeGreaterThan(
      0,
    );
    const dayStmts = storeMod.rollupArchiveDayStatements(
      "2026-03-10",
      ["2026-03-09", "2026-03-10", "2026-03-11"],
      ["2025-11-01", "2026-03-09"],
    );
    expect(dayStmts.length).toBeGreaterThan(0);
    expect(dayStmts.join("\n")).toContain("2026-03-10");
    expect(
      storeMod.rollupActiveDatesStatement("2026-03-01", "2026-03-10"),
    ).toContain("2026-03-01");

    const installStmts = storeMod.installStatements(["claude-code", "codex"]);
    expect(installStmts.length).toBeGreaterThan(20);
    expect(installStmts).toEqual(
      storeMod.installStatements(["claude-code", "codex"]),
    );

    const verifyDb = "introspection_verify_1700000000_1";
    const verifyStmts = storeMod.verifyStatements(["claude-code"], verifyDb);
    expect(verifyStmts.length).toBeGreaterThan(10);
    expect(verifyStmts.some((s) => s.includes(verifyDb))).toBe(true);

    const zeroOffsetRe =
      /\bREFRESH\b[^\n;]*\bOFFSET\s+0\s+(?:SECOND|MINUTE|HOUR|DAY)\b/i;
    for (const stmt of [
      ...storeMod.sessionBucketsCacheStatements(),
      ...storeMod.derivedCacheStatements(),
      ...storeMod.loaderStatements(),
      ...storeMod.SNAPSHOTS.flatMap((s) => storeMod.snapshotStatements(s)),
      ...storeMod.rollupStatements(),
      ...installStmts,
      ...verifyStmts,
    ]) {
      expect(stmt).not.toMatch(zeroOffsetRe);
    }
    expect(storeMod.derivedCacheStatements().join("\n")).toContain(
      "codex_session_harnesses_cache",
    );
    expect(storeMod.derivedCacheStatements().join("\n")).toContain(
      "codex_spawn_sessions_cache",
    );
    expect(installStmts.join("\n")).toContain("daily_route_counts");
    expect(installStmts.join("\n")).toContain("daily_pipeline_sanitization");
    expect(storeMod.sweepSchedule(0)).toBe("EVERY 1 HOUR");
    expect(storeMod.sweepSchedule(9)).toBe("EVERY 1 HOUR OFFSET 9 MINUTE");
    expect(() => storeMod.sweepSchedule(-1)).toThrow(RangeError);

    const plan = storeMod.refreshPlan();
    const known = storeMod.refreshKnownNames();
    expect(plan.length).toBeGreaterThan(10);
    expect(known).toContain("load_spans");
    expect(known).toContain("refresh_usage_events_recent");
    expect(known).toContain("refresh_codex_session_harnesses");
    expect(known).toContain("refresh_codex_spawn_sessions");
    expect(known).toContain("refresh_instruction_events_recent");
    expect(known).toContain("refresh_daily_route_counts_recent");
    const planIndex = new Map(plan.map(([name], idx) => [name, idx]));
    for (const [name, deps] of plan) {
      for (const dep of deps) {
        expect(planIndex.has(dep)).toBe(true);
        expect(planIndex.get(dep)!).toBeLessThan(planIndex.get(name)!);
      }
    }

    const cutoff = new Date("2026-01-15T12:30:00Z");
    const exports = backupMod.BACKUP_TABLES.map((t) =>
      backupMod.exportQuery(t, cutoff),
    );
    expect(exports).toHaveLength(4);
    for (const q of exports) expect(q).toContain("2026-01-15 12:30:00");
    expect(backupMod.historyBoundsQuery()).toContain("oldest_ts");
    expect(backupMod.protectedCountsQuery(cutoff)).toContain(
      "2026-01-15 12:30:00",
    );
  });

  it("upstreams 3 GiB/5 GiB refresher memory limits, 1.5 GiB spill, and session_buckets_cache joins", () => {
    const sbCacheDdl = storeMod.sessionBucketsCacheStatements().join("\n");
    expect(sbCacheDdl).toContain("max_memory_usage = 3221225472");
    expect(sbCacheDdl).toContain(
      "max_bytes_before_external_group_by = 1610612736",
    );
    expect(sbCacheDdl).toContain("max_bytes_before_external_sort = 1610612736");

    for (const viewName of [
      "task_outcomes",
      "tool_calls",
      "task_diagnostics",
    ] as const) {
      const snap = storeMod.SNAPSHOTS.find((s) => s.view === viewName)!;
      const snapDdl = storeMod.snapshotStatements(snap).join("\n");
      expect(snapDdl).toContain("max_memory_usage = 5368709120");
      expect(snapDdl).toContain(
        "max_bytes_before_external_group_by = 1610612736",
      );
      expect(snapDdl).toContain("introspection.refresh_session_buckets");
    }
    expect(storeMod.rollupStatements().join("\n")).toContain(
      "max_memory_usage = 5368709120",
    );
    expect(storeMod.renderViewSql("003_views.sql")).toContain(
      "LEFT JOIN introspection.session_buckets_cache AS sb",
    );
    expect(storeMod.renderViewSql("003_views.sql")).toContain(
      "FROM introspection.session_buckets_cache",
    );
    expect(storeMod.renderViewSql("005_diagnostics.sql")).toContain(
      "LEFT JOIN introspection.session_buckets_cache AS psb",
    );
    expect(storeMod.rollupArchiveSourceViewSql("task_outcomes")).toContain(
      "introspection.session_buckets_archive",
    );
    expect(storeMod.rollupArchiveSourceViewSql("tool_calls")).toContain(
      "introspection.session_buckets_archive",
    );
    expect(storeMod.rollupArchiveDiagnosticsViewSql()).toContain(
      "introspection.session_buckets_archive",
    );
    const installSql = storeMod.installStatements(["claude-code"]).join("\n");
    expect(
      installSql.indexOf("CREATE TABLE introspection.session_buckets_cache"),
    ).toBeLessThan(
      installSql.indexOf("CREATE OR REPLACE VIEW introspection.task_outcomes"),
    );
    expect(
      installSql.indexOf(
        "CREATE MATERIALIZED VIEW introspection.refresh_session_buckets",
      ),
    ).toBeLessThan(
      installSql.indexOf(
        "CREATE MATERIALIZED VIEW introspection.refresh_task_outcomes_history",
      ),
    );
  });
});

describe("invariants", () => {
  it("passes on clean metrics and reports warn/fail anomalies", async () => {
    const clean = createFakeRunner((sql) => {
      if (sql.includes("usage_tokens")) {
        return `${JSON.stringify({ harness: "claude-code", usage_tokens: 1000, rollup_tokens: 995 })}\n`;
      }
      if (sql.includes("sub100ms_calls")) {
        return `${JSON.stringify({ harness: "claude-code", calls: 50, sub100ms_calls: 2 })}\n`;
      }
      if (sql.includes("with_host")) {
        return `${JSON.stringify({ harness: "claude-code", total_ops: 50, with_host: 50 })}\n`;
      }
      if (sql.includes("synthetic_rows")) {
        return `${JSON.stringify({ harness: "claude-code", rows: 20, empty_session: 0, empty_workdir: 2, synthetic_rows: 0 })}\n`;
      }
      return `${JSON.stringify({ bad_compactions: 0, bad_explicit_calls: 0, bad_verified_tasks: 0 })}\n`;
    });
    const ok = await invariantsMod.verifyInvariants(clean.run, { days: 7 });
    expect(ok.status).toBe("pass");
    expect(ok.days).toBe(7);
    expect(ok.checks).toHaveLength(5);

    const broken = createFakeRunner((sql) => {
      if (sql.includes("usage_tokens")) {
        return `${JSON.stringify({ harness: "codex", usage_tokens: 1000, rollup_tokens: 800 })}\n`;
      }
      if (sql.includes("bad_compactions")) {
        return `${JSON.stringify({ bad_compactions: 0, bad_explicit_calls: 0, bad_verified_tasks: 2 })}\n`;
      }
      return "";
    });
    const report = await invariantsMod.verifyInvariants(broken.run);
    expect(report.status).toBe("fail");
    expect(report.checks[0]?.status).toBe("warn");
    expect(report.checks[4]?.status).toBe("fail");
  });
});

describe("rollups and store lifecycle", () => {
  it("refreshes and backfills daily rollups including migration history", async () => {
    const fake = createStoreFakeRunner({
      existingRollupCols: ["date", "harness"],
      oldestRollupDay: "2025-10-01",
    });
    const refreshed = await storeMod.refreshDailyRollups(fake.run, {
      includeHistory: true,
    });
    expect(refreshed.refreshed).toEqual([
      storeMod.ROLLUP_HISTORY_REFRESHER,
      storeMod.ROLLUP_TODAY_REFRESHER,
    ]);
    const progress: string[] = [];
    const migrated = await storeMod.backfillMigratedRollupHistory(
      fake.run,
      ["date", "harness"],
      { today: "2026-03-01", progress: (m) => progress.push(m) },
    );
    expect(migrated?.days_processed).toBe(1);
    expect(migrated?.dates).toEqual(["2025-10-01"]);
    expect(progress[0]).toContain("2025-10-01");
  });

  it("runs verify, install, status, refresh, sync, compare, and backfill", async () => {
    const fake = createStoreFakeRunner({
      staleVerifyDb: "introspection_verify_1000_99",
      missingFreshnessTable: true,
    });
    const verified = await storeMod.verify(fake.run, {
      enabled: ["claude-code"],
      clock: () => 10_000,
    });
    expect(verified.passed).toBe(true);
    expect(fake.calls).toContain(
      "DROP DATABASE IF EXISTS introspection_verify_1000_99 SYNC",
    );

    const reloadFake = createFakeRunner((sql) => {
      if (sql.includes("FROM system.tables WHERE database = '")) {
        return [
          JSON.stringify({ name: "refresh_session_buckets" }),
          JSON.stringify({ name: "spans" }),
        ].join("\n");
      }
      return "";
    });
    const reloaded = await storeMod.verify(reloadFake.run, {
      enabled: ["claude-code"],
      clock: () => 20_000,
    });
    expect(reloaded.passed).toBe(true);
    expect(reloaded.reattached).toBe(2);
    expect(reloadFake.calls).toContain(
      `DETACH TABLE ${reloaded.database}.refresh_session_buckets SYNC`,
    );
    expect(reloadFake.calls).toContain(
      `ATTACH TABLE ${reloaded.database}.refresh_session_buckets`,
    );

    const failingAttach = createFakeRunner((sql) => {
      if (sql.includes("FROM system.tables WHERE database = '")) {
        return `${JSON.stringify({ name: "refresh_session_buckets" })}\n`;
      }
      if (sql.startsWith("ATTACH TABLE ")) {
        throw new storeMod.FactsError("Code: 62. SYNTAX_ERROR");
      }
      return "";
    });
    await expect(
      storeMod.verify(failingAttach.run, {
        enabled: ["claude-code"],
        clock: () => 30_000,
      }),
    ).rejects.toThrow("SYNTAX_ERROR");
    expect(
      failingAttach.calls.some((sql) =>
        sql.startsWith("DROP DATABASE IF EXISTS introspection_verify_30000_"),
      ),
    ).toBe(true);

    const installed = await storeMod.install(fake.run, {
      enabled: ["claude-code"],
      sleep: noSleep,
    });
    expect(installed.database).toBe("introspection");
    expect(installed.harnesses.enabled).toEqual(["claude-code"]);

    const st = await storeMod.status(fake.run);
    expect(st.loaders).toHaveLength(1);
    expect(st.freshness.length).toBeGreaterThan(0);

    const synced = await storeMod.sync(fake.run, { sleep: noSleep });
    expect(synced.synced).toEqual(["load_hook_events"]);

    const refOne = await storeMod.refresh(fake.run, "load_spans", noSleep);
    expect(refOne.refreshed).toBe("load_spans");

    const cmp = await storeMod.compare(fake.run, noSleep);
    expect(cmp.passed).toBe(true);

    const bf = await storeMod.backfill(fake.run, {
      days: 1,
      now: new Date("2026-04-02T12:00:00Z"),
      sleep: noSleep,
    });
    expect(bf.rows["spans"]).toBe(7);

    const failing = createFakeRunner((sql) => {
      if (sql.includes("load_spans")) throw new storeMod.FactsError("boom");
      return "";
    });
    await expect(
      storeMod.refreshAll(
        failing.run,
        [
          ["load_spans", []],
          ["refresh_session_buckets", ["load_spans"]],
        ],
        noSleep,
      ),
    ).rejects.toThrow(
      "refresh of refresh_session_buckets skipped: load_spans failed",
    );
  });
});

describe("backup and restore round-trip", () => {
  it("exports, validates manifest, restores rows, and audits backupStatus", async () => {
    const dir = makeTempDir("facts-backup-");
    const now = new Date("2026-04-10T12:00:00Z");
    const exportFake = createFakeRunner((sql) => {
      if (sql.includes("FROM introspection.spans")) {
        return '{"ts":"2025-12-01 00:00:00","span_id":"s1"}\n{"ts":"2025-12-02 00:00:00","span_id":"s2"}\n';
      }
      if (sql.includes("FROM introspection.logs")) {
        return '{"ts":"2025-12-01 00:00:00","body":"hi"}\n';
      }
      return "";
    });
    const out = await backupMod.backupFacts(exportFake.run, dir, {
      olderThanDays: 90,
      now,
    });
    expect(out.total_rows).toBe(3);
    expect(out.rows).toEqual({
      spans: 2,
      logs: 1,
      hook_events: 0,
      prompt_labels: 0,
    });
    const manifest = JSON.parse(readFileSync(out.manifest, "utf8")) as {
      schema_version: string;
    };
    expect(manifest.schema_version).toBe(backupMod.SCHEMA_VERSION);
    const restoreFake = createFakeRunner(() => "");
    const restored = await backupMod.restoreFacts(restoreFake.run, dir);
    expect(restored.total_rows).toBe(3);
    expect(restoreFake.calls).toHaveLength(2);
    expect(restoreFake.calls[0]).toContain(
      "INSERT INTO introspection.spans FORMAT JSONEachRow",
    );
    const oldEpoch = Math.floor(Date.parse("2025-12-01T00:00:00Z") / 1000);
    const statusFake = createFakeRunner((sql) =>
      sql.includes("oldest_ts")
        ? `${JSON.stringify({ table: "spans", rows: 2, oldest_ts: oldEpoch })}\n`
        : `${JSON.stringify({ table: "spans", rows: 2 })}\n`,
    );
    const bStatus = await backupMod.backupStatus(statusFake.run, dir, { now });
    expect(bStatus.needs_backup).toBe(true);
    expect(bStatus.has_recent_backup).toBe(true);
    expect(bStatus.incomplete_tables).toEqual({});
    writeFileSync(join(dir, "spans.jsonl"), '{"span_id":"only-one"}\n', "utf8");
    await expect(backupMod.restoreFacts(restoreFake.run, dir)).rejects.toThrow(
      backupMod.BackupError,
    );
    expect(backupMod.defaultBackupDir()).toContain("backups");
  });

  it("chunks exports by active UTC day and auto-bisects oversized day responses", async () => {
    const dir = makeTempDir("facts-backup-chunked-");
    const now = new Date("2026-04-10T12:00:00Z");
    const day1 = Math.floor(Date.parse("2025-12-01T00:00:00Z") / 1000);
    const day2 = Math.floor(Date.parse("2026-01-10T00:00:00Z") / 1000);
    const spansTable = backupMod.BACKUP_TABLES[0]!;
    expect(backupMod.exportDaysQuery(spansTable, now)).toContain(
      "toStartOfDay(ts, 'UTC')",
    );
    expect(
      backupMod.exportWindowQuery(
        spansTable,
        new Date("2025-12-01T00:00:00Z"),
        new Date("2025-12-02T00:00:00Z"),
      ),
    ).toContain("ts >= toDateTime64('2025-12-01 00:00:00', 9, 'UTC')");

    const windowRows: ReadonlyArray<readonly [string, string, string]> = [
      [
        "2025-12-01 00:00:00",
        "2025-12-01 12:00:00",
        '{"ts":"2025-12-01 06:00:00","span_id":"s1-am"}\n',
      ],
      [
        "2025-12-01 12:00:00",
        "2025-12-02 00:00:00",
        '{"ts":"2025-12-01 18:00:00","span_id":"s1-pm"}\n',
      ],
      [
        "2026-01-10 00:00:00",
        "2026-01-10 12:00:00",
        '{"ts":"2026-01-10 09:00:00","span_id":"s2-cutoff"}\n',
      ],
    ];
    const chunkedFake = createFakeRunner((sql) => {
      if (!sql.includes("FROM introspection.spans")) return "";
      if (sql.includes("AS day_s")) {
        return `{"day_s":${day1}}\n{"day_s":${day2}}\n`;
      }
      if (
        sql.includes("2025-12-01 00:00:00") &&
        sql.includes("2025-12-02 00:00:00")
      ) {
        throw new FactsError(
          "ClickHouse HTTP request failed: Cannot create a string longer than 0x1fffffe8 characters",
        );
      }
      for (const [start, end, payload] of windowRows) {
        if (sql.includes(start) && sql.includes(end)) return payload;
      }
      return "";
    });

    const out = await backupMod.backupFacts(chunkedFake.run, dir, {
      olderThanDays: 90,
      now,
    });
    expect(out.rows).toEqual({
      spans: 3,
      logs: 0,
      hook_events: 0,
      prompt_labels: 0,
    });
    const lines = readFileSync(join(dir, "spans.jsonl"), "utf8")
      .trim()
      .split("\n");
    expect(lines).toHaveLength(3);
    expect(lines[0]).toContain("s1-am");
    expect(lines[1]).toContain("s1-pm");
    expect(lines[2]).toContain("s2-cutoff");
    const restoreFake = createFakeRunner(() => "");
    const restored = await backupMod.restoreFacts(restoreFake.run, dir);
    expect(restored.total_rows).toBe(3);
  });

  it("pairs every minute loader with an hourly 3-day sweep loader", () => {
    const byName = new Map(storeMod.LOADERS.map((l) => [l.name, l]));
    for (const target of ["spans", "logs", "hook_events", "canonical_events"]) {
      const minuteLoader = byName.get(`load_${target}`);
      const sweepLoader = byName.get(`sweep_${target}`);
      expect(minuteLoader?.target).toBe(target);
      expect(sweepLoader?.target).toBe(target);
      expect(minuteLoader?.schedule).toBe("EVERY 1 MINUTE");
      expect(sweepLoader?.schedule).toMatch(/^EVERY 1 HOUR/);
      expect(sweepLoader?.window).toContain("INTERVAL 3 DAY");
    }
    for (const name of [
      "load_logs",
      "load_hook_events",
      "load_canonical_events",
    ]) {
      expect(byName.get(name)?.window).toContain("observed_timestamp");
    }
    expect(byName.get("load_spans")?.window).toContain("INTERVAL 30 MINUTE");
  });

  it("supports immediate manual catch-up via refreshNamed for sweep_* and recent snapshots", async () => {
    const fake = createFakeRunner(() => "");
    for (const view of [
      "sweep_spans",
      "sweep_logs",
      "sweep_hook_events",
      "sweep_canonical_events",
      "refresh_usage_events_recent",
    ]) {
      const res = await storeMod.refreshNamed(fake.run, view, noSleep);
      expect(res.refreshed).toBe(view);
      expect(fake.calls).toContain(`SYSTEM REFRESH VIEW introspection.${view}`);
    }
  });
});
