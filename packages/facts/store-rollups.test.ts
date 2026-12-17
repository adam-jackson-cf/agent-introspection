import { afterEach, describe, expect, it } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import * as backupMod from "./backup";
import * as inboxMod from "./inbox";
import * as invariantsMod from "./invariants";
import * as sqlAssets from "./sql-assets";
import * as storeMod from "./store";
import {
  PYTHON_ORACLE_SCRIPT,
  createFakeRunner,
  createStoreFakeRunner,
  noSleep,
  normalizeRegistryJson,
  runPythonJson,
  type PythonOraclePayload,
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

describe("Python oracle DDL and SQL parity", () => {
  const oracle = runPythonJson<PythonOraclePayload>(PYTHON_ORACLE_SCRIPT);

  it("matches schema.py DDL, commandShapeSql, snapshots, views, and RBAC byte-for-byte", () => {
    expect(storeMod.commandShapeSql()).toBe(oracle.command_shape_sql);
    expect(storeMod.loaderStatements()).toEqual(oracle.loader_ddls);
    for (const snapshot of storeMod.SNAPSHOTS) {
      expect(storeMod.snapshotStatements(snapshot)).toEqual(
        oracle.snapshot_statements[snapshot.view]!,
      );
    }
    for (const file of storeMod.VIEW_FILES) {
      expect(storeMod.viewFileStatements(file)).toEqual(
        oracle.view_file_statements[file]!,
      );
    }
    const start = new Date("2026-03-01T00:00:00Z");
    const end = new Date("2026-03-01T06:00:00Z");
    for (const target of ["spans", "logs", "hook_events", "canonical_events"]) {
      expect(storeMod.backfillStatement(target, start, end)).toBe(
        oracle.backfill_statements[target]!,
      );
    }
    expect(
      storeMod.readerRoleStatements({
        user: "introspection_reader",
        password: "p'\\w",
      }),
    ).toEqual(oracle.reader_role);
    expect(storeMod.safetyEventsSnapshotMigrationStatements()).toEqual(
      oracle.safety_migrations,
    );
    expect(storeMod.compareStatement(storeMod.SNAPSHOTS[0]!)).toBe(
      oracle.compare_usage,
    );
  });

  it("matches rollups.py, store.py, and backup.py SQL statements byte-for-byte", () => {
    expect(storeMod.rollupStatements()).toEqual(oracle.rollup_statements);
    expect(storeMod.rollupArchiveSetupStatements()).toEqual(
      oracle.rollup_archive_setup,
    );
    expect(storeMod.rollupArchiveTeardownStatements()).toEqual(
      oracle.rollup_archive_teardown,
    );
    expect(
      storeMod.rollupArchiveDayStatements(
        "2026-03-10",
        ["2026-03-09", "2026-03-10", "2026-03-11"],
        ["2025-11-01", "2026-03-09"],
      ),
    ).toEqual(oracle.rollup_archive_day);
    expect(
      storeMod.rollupActiveDatesStatement("2026-03-01", "2026-03-10"),
    ).toBe(oracle.rollup_active_dates);

    expect(
      normalizeRegistryJson(
        storeMod.installStatements(["claude-code", "codex"]),
      ),
    ).toEqual(normalizeRegistryJson(oracle.install_statements));
    expect(
      normalizeRegistryJson(
        storeMod.verifyStatements(
          ["claude-code"],
          "introspection_verify_1700000000_1",
        ),
      ),
    ).toEqual(normalizeRegistryJson(oracle.verify_statements));

    expect(
      storeMod.refreshPlan().map(([name, deps]) => [name, [...deps]]),
    ).toEqual(oracle.refresh_plan);
    expect(storeMod.refreshKnownNames()).toEqual(oracle.refresh_known_names);

    const cutoff = new Date("2026-01-15T12:30:00Z");
    expect(
      backupMod.BACKUP_TABLES.map((t) => backupMod.exportQuery(t, cutoff)),
    ).toEqual(oracle.backup_export);
    expect(backupMod.historyBoundsQuery()).toBe(oracle.backup_history_bounds);
    expect(backupMod.protectedCountsQuery(cutoff)).toBe(
      oracle.backup_protected_counts,
    );
  });
});

describe("inbox", () => {
  it("builds chunked JSONEachRow INSERT statements with prompt_labels schema", () => {
    expect(inboxMod.insertStatements("prompt_labels", [])).toEqual([]);
    const stmts = inboxMod.insertStatements("prompt_labels", [
      { harness: "claude-code", session_id: "s1", prompt_key: "k1" },
    ]);
    expect(stmts).toHaveLength(1);
    expect(stmts[0]).toContain("INSERT INTO introspection.prompt_labels");
    expect(stmts[0]).toContain("classifier_version UInt16");
    expect(stmts[0]).toContain("date_time_input_format = 'best_effort'");

    const generic = inboxMod.insertStatements("probe_runs", [
      { run_id: "r1", score: 1 },
    ]);
    expect(generic[0]).not.toContain("classifier_version UInt16");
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
});
