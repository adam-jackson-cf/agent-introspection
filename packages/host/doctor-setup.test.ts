/**
 * Unit and integration tests for `doctor` and `setup`.
 */

import { describe, expect, test } from "bun:test";
import * as fs from "node:fs";
import { join } from "node:path";
import { loadConfig } from "../core/config";
import { LEFT_TO_THE_HOST } from "./doctor";
import { makeFakeSql, withTempDir, writeText } from "./doctor-test-fakes";
import {
  configure as configureHarness,
  type OmpProgram,
} from "./harness-config";
import { doctorLines, setupLines } from "./report-summary";
import { setup, writeConfig } from "./setup";
import {
  FAIL_POST,
  findCheck,
  hasCheckNamed,
  hasPrefix,
  hostSetupOptions,
  makeFakeSetupHost,
  runHostDoctor,
  statusesNamed,
  statusOf,
  sumValues,
} from "./setup-test-fakes";

const HEALTHY_PASS = [
  "config",
  "signoz",
  "facts_store",
  "daily_anchor_rollups",
  "dashboard",
  "dashboard_service",
  "facts_backup",
  "schedule",
] as const;

function assertAllExportSettingsPass(
  rep: { readonly checks: readonly Record<string, unknown>[] },
  expectedHarnesses: readonly string[],
): void {
  const seen = new Set<string>();
  for (const item of rep.checks) {
    if (item["name"] !== "export_settings") continue;
    expect(item["status"]).toBe("pass");
    seen.add(String(item["harness"]));
  }
  expect(seen).toEqual(new Set(expectedHarnesses));
}

describe("doctor host role", () => {
  test("healthy host passes all core checks and tallies summary", () =>
    withTempDir(async (dir) => {
      configureHarness("claude-code", null, { home: dir, env: { HOME: dir } });
      const rep = await runHostDoctor(
        dir,
        makeFakeSql(),
        '[harnesses]\nenabled = ["claude-code"]\n',
      );
      expect(rep.passed).toBe(true);
      for (const name of HEALTHY_PASS) expect(statusOf(rep, name)).toBe("pass");
      expect(statusOf(rep, "prompt_labels")).toBe("off");
      expect(sumValues(rep.summary)).toBe(rep.checks.length);
      const summary = doctorLines(rep as unknown as Record<string, unknown>)[0];
      expect(summary).toContain("doctor: passed");
    }));

  test("unreachable ClickHouse fails signoz and skips dependent checks", () =>
    withTempDir(async (dir) => {
      const rep = await runHostDoctor(
        dir,
        null,
        "",
        {},
        { detect: () => ({ signoz_present: true }) },
      );
      expect(rep.passed).toBe(false);
      const signoz = findCheck(rep, "signoz");
      expect(signoz.status).toBe("fail");
      expect(signoz.detail).toContain("ClickHouse is unreachable");
      expect(signoz.fix).toContain("SigNoz is present");
      for (const n of ["facts_store", "daily_anchor_rollups", "facts_backup"]) {
        expect(statusOf(rep, n)).toBe("info");
      }
    }));

  test("isolated read-only reader mode passes signoz and clickhouse_rbac", () =>
    withTempDir(async (dir) => {
      const rep = await runHostDoctor(dir, makeFakeSql({ readerMode: true }));
      const signoz = findCheck(rep, "signoz");
      expect([signoz.status, signoz["mode"]]).toEqual(["pass", "reader"]);
      expect(statusOf(rep, "clickhouse_rbac")).toBe("pass");
    }));

  test("missing facts tables and unhealthy refreshers fail facts_store", () =>
    withTempDir(async (dir) => {
      const missingRep = await runHostDoctor(
        dir,
        makeFakeSql({ objects: ["spans", "logs"] }),
      );
      const storeMissing = findCheck(missingRep, "facts_store");
      expect(storeMissing.status).toBe("fail");
      expect(storeMissing["missing_tables"]).toContain("hook_events");
      expect(storeMissing["missing_refreshers"]).toContain("load_spans");
      const badRep = await runHostDoctor(
        dir,
        makeFakeSql({
          refreshers: [
            {
              view: "load_spans",
              status: "Scheduled",
              last_success_time: "2026-04-02 10:00:00",
              exception: "Code: 60. DB::Exception: UNKNOWN_TABLE",
            },
          ],
        }),
      );
      expect(statusOf(badRep, "facts_store")).toBe("fail");
      expect(findCheck(badRep, "facts_store").detail).toContain(
        "Code: 60 UNKNOWN_TABLE",
      );
    }));

  test("stale and empty rollups report warn and fail respectively", () =>
    withTempDir(async (dir) => {
      const staleRep = await runHostDoctor(
        dir,
        makeFakeSql({
          rollupRow: {
            rows: 4,
            active_days: 2,
            min_date: "2026-03-20",
            max_date: "2026-03-25",
          },
          snapshotRow: { rows: 10, max_date: "2026-04-01" },
        }),
      );
      expect(statusOf(staleRep, "daily_anchor_rollups")).toBe("warn");
      expect(findCheck(staleRep, "daily_anchor_rollups").detail).toContain(
        "lags task_diagnostics_snapshot",
      );
      const emptyRep = await runHostDoctor(
        dir,
        makeFakeSql({
          rollupRow: { rows: 0, active_days: 0, min_date: "", max_date: "" },
          snapshotRow: { rows: 12, max_date: "2026-04-01" },
        }),
      );
      expect(statusOf(emptyRep, "daily_anchor_rollups")).toBe("fail");
    }));

  test("facts_backup warns when history exceeds retention without backup", () =>
    withTempDir(async (dir) => {
      const fixedNow = new Date(Date.UTC(2026, 3, 15, 12, 0, 0));
      const oldEpoch = Math.floor(
        (fixedNow.getTime() - 120 * 86_400_000) / 1000,
      );
      const rep = await runHostDoctor(
        dir,
        makeFakeSql({
          backupBounds: [{ table: "spans", rows: 50, oldest_ts: oldEpoch }],
        }),
        "",
        { backupDir: join(dir, "empty-backups"), now: fixedNow },
      );
      expect(statusOf(rep, "facts_backup")).toBe("warn");
      expect(findCheck(rep, "facts_backup").detail).toContain(
        "no backup exists",
      );
    }));

  test("live probe, drift checks, and rejected spool report accurately", () =>
    withTempDir(async (dir) => {
      const relayState = join(dir, "relay-state");
      writeText(join(relayState, "spool", "rejected", "bad.json"), "{}");
      const driftPayload = {
        services: [
          {
            service: "claude-code",
            status: "drifted",
            added: { span_names: ["s1", "s2"] },
            removed: { event_names: ["e1"] },
          },
          { service: "codex", status: "unchanged" },
        ],
        unregistered: ["mystery-agent"],
        unnamed_rows: 7,
        drifted: true,
      };
      const rep = await runHostDoctor(
        dir,
        makeFakeSql(),
        "",
        { live: true, drift: true, relayState },
        { postJson: () => 202, driftReport: () => driftPayload },
      );
      expect(statusOf(rep, "collector_live")).toBe("pass");
      expect(statusOf(rep, "spool")).toBe("warn");
      expect(findCheck(rep, "spool")["rejected"]).toBe(1);
      expect(statusesNamed(rep, "drift")).toEqual(["warn", "pass", "warn"]);
      expect(statusOf(rep, "drift_unnamed")).toBe("info");
      const failLive = await runHostDoctor(
        dir,
        makeFakeSql(),
        "",
        { live: true },
        { postJson: FAIL_POST },
      );
      expect(statusOf(failLive, "collector_live")).toBe("fail");
    }));

  test("gateway + relay-proxy host passes export_settings for :4319, checks gateway/relay_proxy health, and catches bypass/degraded states", () =>
    withTempDir(async (dir) => {
      const relayToml = [
        "[relay]",
        'endpoint = "http://127.0.0.1:4320"',
        'mode = "gateway"',
        "prompt_export = true",
        "",
        "[relay.otlp_proxy]",
        "enabled = true",
        'listen = "127.0.0.1:4319"',
        'upstream = "http://127.0.0.1:4320"',
        "fail_closed = true",
        "",
      ].join("\n");
      writeText(
        join(dir, ".config", "agent-introspection", "relay.toml"),
        relayToml,
      );
      writeText(
        join(
          dir,
          "Library",
          "LaunchAgents",
          "dev.agent-introspection.gateway.plist",
        ),
        "<plist><dict><key>ProgramArguments</key><array>" +
          "<string>/usr/local/bin/node</string><string>gateway.mjs</string>" +
          "<string>--listen</string><string>127.0.0.1:4320</string>" +
          "</array></dict></plist>\n",
      );
      writeText(
        join(dir, ".config", "agy-otel", "config.toml"),
        '[otlp]\nendpoint = "http://127.0.0.1:4319"\nservice_name = "antigravity-cli"\n',
      );
      const fakeOmp: OmpProgram = {
        locate: () => "/usr/local/bin/omp",
        run: () => ({ returncode: 0, stdout: "ok", stderr: "" }),
      };
      for (const key of ["claude-code", "codex", "omp"]) {
        const res = configureHarness(key, "http://127.0.0.1:4318", {
          home: dir,
          env: { HOME: dir },
          omp: fakeOmp,
        });
        expect(res.otlp_endpoint).toBe("http://127.0.0.1:4319");
      }
      const okRep = await runHostDoctor(
        dir,
        makeFakeSql(),
        '[signoz]\notlp_endpoint = "http://127.0.0.1:4318"\n' +
          '[harnesses]\nenabled = ["claude-code", "codex", "oh-my-pi", "antigravity-cli"]\n',
        { live: true },
        {
          httpGet: (url) => {
            if (url.endsWith("/ping")) return [200, Buffer.from("Ok.\n")];
            if (url === "http://127.0.0.1:4320/healthz") {
              return [
                200,
                Buffer.from(
                  JSON.stringify({
                    status: "ok",
                    upstream_status: "ok",
                    consecutive_upstream_errors: 0,
                    counters: { driftWarnings: 0, eventsQuarantined: 0 },
                  }),
                ),
              ];
            }
            return [200, Buffer.from('{"status":"ok"}')];
          },
        },
      );
      assertAllExportSettingsPass(okRep, [
        "claude-code",
        "codex",
        "omp",
        "agy",
      ]);
      expect(statusOf(okRep, "gateway")).toBe("pass");
      expect(statusOf(okRep, "relay_proxy")).toBe("pass");

      writeText(
        join(dir, ".config", "agy-otel", "config.toml"),
        '[otlp]\nendpoint = "http://127.0.0.1:4318"\nservice_name = "antigravity-cli"\n',
      );
      const bypassRep = await runHostDoctor(
        dir,
        makeFakeSql(),
        '[signoz]\notlp_endpoint = "http://127.0.0.1:4318"\n' +
          '[harnesses]\nenabled = ["antigravity-cli"]\n',
      );
      expect(findCheck(bypassRep, "export_settings").status).toBe("fail");
      expect(findCheck(bypassRep, "export_settings").detail).toContain(
        "expected 'http://127.0.0.1:4319'",
      );

      const relayState = join(dir, "relay-state");
      writeText(join(relayState, "spool", "item-1.json"), "{}");
      writeText(
        join(relayState, "spool-state.json"),
        JSON.stringify({ sent_total: {}, last_error_class: "http_502" }),
      );
      const badRep = await runHostDoctor(
        dir,
        makeFakeSql(),
        "",
        { live: true, relayState },
        {
          httpGet: (url) => {
            if (url.endsWith("/ping")) return [200, Buffer.from("Ok.\n")];
            if (url === "http://127.0.0.1:4320/healthz") {
              return [
                503,
                Buffer.from(
                  JSON.stringify({
                    status: "degraded",
                    upstream_status: "unhealthy",
                    signoz_collector: "http://127.0.0.1:4318",
                    consecutive_upstream_errors: 21786,
                    last_upstream_error: "ECONNRESET: socket hang up",
                  }),
                ),
              ];
            }
            return [200, Buffer.from('{"status":"ok"}')];
          },
          postJson: () => {
            throw Object.assign(new Error("socket hang up"), {
              code: "ECONNRESET",
            });
          },
        },
      );
      expect(badRep.passed).toBe(false);
      const gw = findCheck(badRep, "gateway");
      expect(gw.status).toBe("fail");
      expect(gw.detail).toContain("upstream_status=unhealthy");
      expect(gw.detail).toContain("21786");
      expect(gw.detail).toContain("ECONNRESET");
      expect(findCheck(badRep, "collector_live").detail).toContain(
        "ECONNRESET",
      );
      expect(findCheck(badRep, "collector_live").fix).toContain(
        "signoz-otel-collector",
      );
      expect(findCheck(badRep, "spool").status).toBe("warn");
      expect(findCheck(badRep, "spool").detail).toContain("http_502");
    }));
});

describe("doctor additional-machine role", () => {
  test("skips host-only checks with LEFT_TO_THE_HOST reasons", () =>
    withTempDir(async (dir) => {
      configureHarness("claude-code", "http://signoz.lan:4318", {
        home: dir,
        env: { HOME: dir },
      });
      const rep = await runHostDoctor(
        dir,
        null,
        '[harnesses]\nenabled = ["claude-code"]\n' +
          '[machine]\nrole = "additional"\nexport_endpoint = "http://signoz.lan:4318"\n',
        {},
        { tcpOpen: () => true },
      );
      expect(rep.passed).toBe(true);
      expect(statusOf(rep, "host_collector")).toBe("pass");
      expect(statusOf(rep, "hooks_endpoint")).toBe("pass");
      for (const name of Object.keys(LEFT_TO_THE_HOST)) {
        const item = findCheck(rep, name);
        expect(item.status).toBe("info");
        expect(item.detail).toContain("not checked on an additional machine");
      }
      expect(hasCheckNamed(rep, "facts_store")).toBe(false);
    }));
});

describe("setup flow", () => {
  test("dry-run produces unified config diff and mutates nothing", () =>
    withTempDir(async (dir) => {
      const host = makeFakeSetupHost(dir);
      const opts = hostSetupOptions(host, {
        clickhouseUrl: "http://localhost:18123",
        dryRun: true,
      });
      const res = await setup(opts);
      expect([res.passed, res.dry_run, res.doctor]).toEqual([
        true,
        true,
        undefined,
      ]);
      expect(fs.existsSync(host.configPath)).toBe(false);
      expect([host.urls, host.bunCalls, host.systemctlCalls]).toEqual([
        ["http://localhost:18123"],
        [],
        [],
      ]);
      const cfgStep = res.steps["config"] as Record<string, unknown>;
      expect(String(cfgStep["diff"])).toContain(
        '+clickhouse_url = "http://localhost:18123"',
      );
      expect(
        setupLines(res as unknown as Record<string, unknown>)[0],
      ).toContain("setup --dry-run");
    }));

  test("refuses additional-machine config and failing SigNoz preflight", () =>
    withTempDir(async (dir) => {
      const host = makeFakeSetupHost(dir, { version: "23.8.1.1" });
      writeText(
        host.configPath,
        '[machine]\nrole = "additional"\nexport_endpoint = "http://host.lan:4318"\n',
      );
      const addRes = await setup(hostSetupOptions(host));
      expect([addRes.passed, addRes.stopped_at]).toEqual([false, "config"]);
      expect(addRes.error).toContain('role = "additional"');
      fs.rmSync(host.configPath);
      const preRes = await setup(hostSetupOptions(host));
      expect([preRes.passed, preRes.stopped_at]).toEqual([false, "signoz"]);
      expect(preRes.error).toContain("ClickHouse 23.8.1.1");
      expect(Object.keys(preRes.steps)).toEqual(["config"]);
    }));

  test("writeConfig migrates retired keys, preserves comments, and backs up", () =>
    withTempDir((dir) => {
      const cfgPath = writeText(
        join(dir, "config.toml"),
        '# custom comment\n[signoz]\ndocker_context = "orbstack"\n\n' +
          '[dashboard]\nclickhouse_url = "http://clickhouse.orb.local:8123"\n',
      );
      fs.chmodSync(cfgPath, 0o640);
      const [config, rep] = writeConfig({ configPath: cfgPath, home: dir });
      expect(rep.action).toBe("change");
      expect(rep.backup).not.toBeNull();
      expect(rep.retired_removed).toEqual([
        "dashboard.clickhouse_url",
        "signoz.docker_context",
      ]);
      expect(rep.notes).toEqual([
        "[dashboard] clickhouse_url moved to [signoz] clickhouse_url",
      ]);
      expect(config.signoz.clickhouseUrl).toBe(
        "http://clickhouse.orb.local:8123",
      );
      expect(fs.readFileSync(cfgPath, "utf8")).toContain("# custom comment");
      expect(fs.statSync(cfgPath).mode & 0o777).toBe(0o640);
    }));

  test("happy path runs every step and finishes with passing doctor", () =>
    withTempDir(async (dir) => {
      const host = makeFakeSetupHost(dir);
      const progress: string[] = [];
      const record = (line: string): void => {
        progress.push(line);
      };
      const opts = hostSetupOptions(host, {
        harnesses: ["claude-code", "codex"],
        dashboardPort: 5174,
      });
      const res = await setup(opts, record);
      expect(res.passed).toBe(true);
      expect(Object.keys(res.steps)).toEqual([
        "config",
        "signoz",
        "facts",
        "harnesses",
        "schedule",
        "dashboard",
      ]);
      expect(loadConfig(host.configPath).dashboard.port).toBe(5174);
      const dashStep = res.steps["dashboard"] as Record<string, unknown>;
      expect(dashStep["url"]).toBe("http://127.0.0.1:5174");
      expect((res.doctor as Record<string, unknown>)["passed"]).toBe(true);
      expect(hasPrefix(progress, "setup: doctor: done")).toBe(true);
    }));
});
