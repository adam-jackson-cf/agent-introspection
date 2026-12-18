/**
 * Parity and unit tests for `harness-config`, `doctor-harness`, and
 * `doctor-pipeline`.
 */

import { describe, expect, test } from "bun:test";
import * as fs from "node:fs";
import { join, resolve } from "node:path";
import { FactsError, type SqlRunner } from "../core/clickhouse";
import { parseConfig } from "../core/config";
import * as dh from "./doctor-harness";
import * as dp from "./doctor-pipeline";
import * as hc from "./harness-config";
import { resolveProfile } from "./profiles";

const REPO = resolve(import.meta.dir, "..", "..");
const OMP_SRC = join(REPO, "packages/host/runtime/omp");
const TMP_BASE = process.env["TMPDIR"] ?? "/tmp";

const makeTempDir = (): string => fs.mkdtempSync(join(TMP_BASE, "ai-host-"));
const rmTemp = (...dirs: string[]): void => {
  for (const d of dirs) fs.rmSync(d, { recursive: true, force: true });
};
const envFor = (home: string): Record<string, string | undefined> => ({
  HOME: home,
  PATH: process.env["PATH"],
});
const jsonRows = (rows: readonly Record<string, unknown>[]): string =>
  rows.map((r) => JSON.stringify(r)).join("\n");

function probes(
  home: string,
  ov: Partial<dh.HarnessProbes> = {},
): dh.HarnessProbes {
  return {
    which: ov.which ?? ((n) => `/usr/local/bin/${n}`),
    version: ov.version ?? (() => "2.1.76"),
    environ: ov.environ ?? {},
    home,
  };
}

const telemetrySql: SqlRunner = async (sql) => {
  if (sql.includes("rows_24h")) {
    return jsonRows([
      { source: "spans", service: "claude-code", rows_24h: 12, last_seen: 900 },
    ]);
  }
  if (sql.includes("cc_hook_only_sessions")) {
    return jsonRows([
      { metric: "cc_spans", n: 5 },
      { metric: "cc_hooks", n: 0 },
      { metric: "omp_spans", n: 4 },
      { metric: "omp_hooks", n: 2 },
      { metric: "omp_prompts", n: 0 },
    ]);
  }
  return jsonRows([{ service: "claude-code", total_spans: 8, with_host: 0 }]);
};

const spoolSql: SqlRunner = async () =>
  '{"host":"laptop-1","state":"unknown","pending":3,"rejected":2,' +
  '"last_error_class":"TimeoutError","cli_version":"0.1.0",' +
  '"hooks_sent":100,"hooks_received":50,"hooks_loaded":50}';

const outageSql: SqlRunner = async (sql) =>
  sql.includes("hook_events")
    ? '{"source":"spans","key":"claude-code","count_24h":10,' +
      '"count_7d":50,"latest_epoch":200000,"latest":"2026-01-02 00:00:00"}'
    : '{"harness":"oh-my-pi","tasks_24h":"20","unattributed_24h":"20",' +
      '"tasks_7d":"180","unattributed_7d":"180"}';

const failSql: SqlRunner = async () => {
  throw new FactsError("UNKNOWN_TABLE");
};

describe("harness-config configuration, idempotency, and hooks", () => {
  test("dry-run claude-code plans settings + relay without writing files", () => {
    const tsHome = makeTempDir();
    try {
      const ts = hc.configure("claude-code", null, {
        dryRun: true,
        home: tsHome,
        env: envFor(tsHome),
      });
      expect(ts.harness).toBe("claude-code");
      expect(ts.dry_run).toBe(true);
      expect(ts.files.length).toBeGreaterThanOrEqual(1);
      expect(ts.files[0]?.written).toBe(false);
      expect(ts.files[0]?.changes.length).toBeGreaterThan(0);
      expect(fs.readdirSync(tsHome)).toEqual([]);
    } finally {
      rmTemp(tsHome);
    }
  });

  test("mutating claude-code writes settings, relay bundle/config, modes, and is idempotent", () => {
    const tsHome = makeTempDir();
    try {
      const opts = { home: tsHome, env: envFor(tsHome) };
      const ts = hc.configure("claude-code", null, opts);
      expect(ts.harness).toBe("claude-code");
      expect(ts.dry_run).toBe(false);
      expect(ts.files[0]?.written).toBe(true);
      const settingsPath = join(tsHome, ".claude/settings.json");
      const relayTomlPath = join(
        tsHome,
        ".config/agent-introspection/relay.toml",
      );
      const relayBundlePath = join(
        tsHome,
        ".local/lib/agent-introspection/relay.mjs",
      );
      const settings = JSON.parse(fs.readFileSync(settingsPath, "utf8")) as {
        env: Record<string, string>;
        hooks: Record<string, unknown[]>;
      };
      expect(settings.env["CLAUDE_CODE_ENABLE_TELEMETRY"]).toBe("1");
      expect(Object.keys(settings.hooks).length).toBeGreaterThan(0);
      expect(fs.readFileSync(relayTomlPath, "utf8")).toContain("[relay]");
      expect(fs.statSync(relayBundlePath).mode & 0o111).not.toBe(0);
      const again = hc.configure("claude-code", null, opts);
      expect(again.files[0]?.written).toBe(false);
      expect(again.next_steps).toEqual([]);
      const rm = hc.removeHooks("claude-code", opts);
      expect(rm.harness).toBe("claude-code");
      expect(rm.next_steps.length).toBe(1);
    } finally {
      rmTemp(tsHome);
    }
  });

  test("redacts secrets, preserves backups, and supports list/impact", () => {
    const url = "https://user:sec@collector.example:4318/?k=sec";
    expect(hc.shownConfigValue({ endpoint: url, token: "sec" })).toEqual({
      endpoint: "https://collector.example:4318/",
      token: "(not shown)",
    });
    expect(hc.profileKeys(["claude-code", "codex"])).toEqual([
      "claude-code",
      "codex",
    ]);
    const list = hc.harnessList(["claude-code"], { versions: false });
    expect(list.enabled).toEqual(["claude-code"]);
    const imp = hc.harnessImpact("claude-code", ["claude-code"]);
    expect(imp.status).toBe("registered");
    expect(() => hc.configure("opencode", null, { dryRun: true })).toThrow(
      /candidate producer/,
    );
    const home = makeTempDir();
    try {
      expect(hc.ompPluginInstalled(home)).toBe(false);
      fs.mkdirSync(join(home, ".claude"), { recursive: true });
      fs.writeFileSync(join(home, ".claude", "settings.json"), '{"t":1}\n');
      const res = hc.configure("claude-code", null, {
        home,
        env: envFor(home),
        promptExport: true,
      });
      expect(res.files[0]?.backup).not.toBeNull();
      expect(fs.existsSync(res.files[0]!.backup!)).toBe(true);
    } finally {
      rmTemp(home);
    }
  });

  test("preserves active relay proxy endpoint and gateway relay.toml during harness configure", () => {
    const home = makeTempDir();
    try {
      const relayDir = join(home, ".config/agent-introspection");
      const ompDir = join(home, ".omp");
      fs.mkdirSync(relayDir, { recursive: true });
      fs.mkdirSync(ompDir, { recursive: true });
      const relayBefore = [
        "[relay]",
        'endpoint = "https://gateway.example:8447"',
        'mode = "gateway"',
        'auth_token_file = "/tmp/relay-token"',
        "prompt_export = true",
        "",
        "[relay.otlp_proxy]",
        "enabled = true",
        'listen = "127.0.0.1:4319"',
        'upstream = "https://gateway.example:8447"',
        "fail_closed = true",
        "",
      ].join("\n");
      const relayPath = join(relayDir, "relay.toml");
      fs.writeFileSync(relayPath, relayBefore);
      fs.writeFileSync(
        join(ompDir, ".env"),
        "OTEL_EXPORTER_OTLP_ENDPOINT=http://127.0.0.1:4319\n" +
          "OTEL_EXPORTER_OTLP_PROTOCOL=http/protobuf\n" +
          "OTEL_SERVICE_NAME=oh-my-pi\n",
      );
      const fakeOmp: hc.OmpProgram = {
        locate: () => "/usr/local/bin/omp",
        run: () => ({ returncode: 0, stdout: "ok", stderr: "" }),
      };
      const res = hc.configure("oh-my-pi", null, {
        home,
        env: envFor(home),
        omp: fakeOmp,
      });
      expect(res.otlp_endpoint).toBe("http://127.0.0.1:4319");
      expect(res.files[0]?.written).toBe(false);
      const epChange = res.files[0]?.changes.find(
        (c) => c.key === "OTEL_EXPORTER_OTLP_ENDPOINT",
      );
      expect(epChange?.action).toBe("unchanged");
      expect(fs.readFileSync(relayPath, "utf8")).toBe(relayBefore);
      const runtime = res.hooks["runtime"] as Array<{ action: string }>;
      expect(runtime[1]?.action).toBe("unchanged");
    } finally {
      rmTemp(home);
    }
  });
});

describe("doctor-harness checks", () => {
  test("format, guard, binary, files, hooks, relay, and harnessChecks", () => {
    expect(dh.worst(["pass", "info", "warn"])).toBe("warn");
    expect(dh.shownText("http://localhost:4318")).toBe("http://localhost:4318");
    expect(dh.shownText("https://u:pw@host:4318/?t=1")).toBe(
      "https://host:4318/",
    );
    const tbl = { "otlp-http": { endpoint: "http://1.2.3.4:4318" } };
    expect(dh.shownValue(tbl)).toBe("otlp-http http://1.2.3.4:4318");
    expect([dh.age(90), dh.age(7200), dh.age(72 * 3600)]).toEqual([
      "1 min",
      "2 h",
      "3 d",
    ]);
    const boom = dh.guarded("demo", () => {
      throw new RangeError("bad");
    });
    expect(boom[0]?.detail).toBe("the check raised RangeError");

    const claude = resolveProfile("claude-code");
    const agy = resolveProfile("agy");
    const home = makeTempDir();
    try {
      expect(
        dh.binaryCheck(claude, probes(home, { which: () => null })).status,
      ).toBe("warn");
      expect(
        dh.binaryCheck(claude, probes(home, { version: () => "99.0.0" }))
          .status,
      ).toBe("info");
      expect(dh.exporterChecks(agy, probes(home))[0]?.status).toBe("fail");

      hc.configure("claude-code", null, { home, env: envFor(home) });
      const p = probes(home, { version: () => claude.verifiedVersions[0]! });
      const ctx: dh.HarnessContext = {
        config: parseConfig({}),
        enabled: ["claude-code"],
        telemetry: dh.createTelemetry({
          counts: { "claude-code": { spans: 10, logs: 4, last_seen: 950 } },
          divergence: { cc_spans: 10, cc_hooks: 5, cc_hook_only_sessions: 0 },
          hostResources: { "claude-code": { total_spans: 10, with_host: 10 } },
        }),
        probes: p,
        now: 1000,
      };
      const files = dh.loadFiles(claude, ctx);
      expect(dh.filesCheck(claude, files, p).status).toBe("pass");
      expect(dh.promptCheck(claude, files, ctx)[0]?.status).toBe("off");
      expect(dh.claudeHooksCheck(files, home).status).toBe("pass");
      expect(dh.relayCheck(home, "claude-code").status).toBe("pass");

      const byName = new Map(
        dh.harnessChecks(claude, ctx).map((c) => [c.name, c]),
      );
      for (const k of [
        "binary",
        "export_settings",
        "activity_hooks",
        "relay_runtime",
        "telemetry",
        "hook_otel_parity",
        "otel_host_resource",
      ]) {
        expect(byName.get(k)?.status).toBe("pass");
      }

      const ompDir = join(home, dh.MANAGED_RUNTIME, "omp");
      fs.mkdirSync(ompDir, { recursive: true });
      for (const f of ["package.json", "activity.ts"]) {
        fs.writeFileSync(join(ompDir, f), fs.readFileSync(join(OMP_SRC, f)));
      }
      const link = join(home, dh.OMP_PLUGIN_LINK);
      fs.mkdirSync(resolve(link, ".."), { recursive: true });
      fs.symlinkSync(ompDir, link);
      expect(dh.ompPluginCheck(home).status).toBe("pass");
      fs.chmodSync(join(home, dh.MANAGED_RUNTIME, dh.RELAY_BUNDLE), 0o644);
      expect(dh.relayCheck(home, "claude-code").status).toBe("fail");
    } finally {
      rmTemp(home);
    }
  });

  test("telemetry SQL, divergence warnings, and host resource check", async () => {
    const counts = await dh.telemetryCounts(telemetrySql, ["claude-code"]);
    expect(counts["claude-code"]?.spans).toBe(12);
    const divergence = await dh.hookDivergenceCounts(telemetrySql);
    const hostResources = await dh.hostResourceCounts(telemetrySql, [
      "claude-code",
    ]);
    const claude = resolveProfile("claude-code");
    const omp = resolveProfile("omp");
    const ctx: dh.HarnessContext = {
      config: parseConfig({}),
      enabled: ["claude-code", "oh-my-pi"],
      telemetry: dh.createTelemetry({ counts, divergence, hostResources }),
      probes: probes("/tmp"),
      now: 1000,
    };
    expect(dh.hookDivergenceCheck(claude, ctx)[0]?.status).toBe("warn");
    expect(
      dh.hookDivergenceCheck(omp, ctx, { promptExportEnabled: false })[0]
        ?.status,
    ).toBe("pass");
    expect(dh.otelHostResourceCheck(claude, ctx).status).toBe("warn");
  });
});

describe("doctor-pipeline checks", () => {
  test("fleet spool, hook freshness, and harness attribution", async () => {
    expect([
      dp.isLegacyCliVersion("0.1.0"),
      dp.isLegacyCliVersion("relay-0.2.0"),
    ]).toEqual([true, false]);
    const summary = await dp.fleetSpoolSummary(spoolSql);
    expect(summary?.exceptions.length).toBe(1);
    const [suffix, fixes, extra] = dp.fleetSpoolFindings(
      summary!,
      (s) => `ai ${s}`,
    );
    expect(suffix).toContain("delivery_gap (signoz)");
    expect(suffix).toContain("legacy cli_version 0.1.0");
    expect(fixes.length).toBe(2);
    expect(Array.isArray(extra["fleet_exceptions"])).toBe(true);
    expect(await dp.fleetSpoolSummary(failSql)).toBeNull();

    const off = await dp.pipelineHealthChecks(null, { noRun: "offline" });
    expect(off.map((c) => c.name)).toEqual([
      "hook_freshness",
      "harness_attribution",
    ]);
    expect(off[0]?.detail).toBe("not checked: offline");

    const checks = await dp.pipelineHealthChecks(outageSql);
    expect(checks[0]?.status).toBe("warn");
    expect(checks[0]?.detail).toContain("claude-code");
    expect(checks[1]?.status).toBe("warn");
    expect(checks[1]?.detail).toContain("180/180 (100.0%)");

    expect((await dp.hookFreshnessCheck(failSql)).detail).toBe(
      "not checked: FactsError",
    );
    expect((await dp.harnessAttributionCheck(failSql)).detail).toBe(
      "not checked: FactsError",
    );
    expect(dh.check("x", "pass", "ok").status).toBe("pass");
  });
});
