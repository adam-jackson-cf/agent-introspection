import { describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import {
  CliUsageError,
  CliValidationError,
  createParser,
  type ParsedArgs,
} from "./args";
import {
  Node18BundleError,
  clearEmbeddedAssets,
  collectEmbeddedAssets,
  hydrateEmbeddedAssets,
  verifyNode18Bundle,
} from "./bundle-assets";
import { addProducersParser, producersCommand } from "./producers";
import { addSignozParser, signozCommand } from "./signoz";
import {
  addGatewayParser,
  addRelayParser,
  gatewayCommand,
  relayCommand,
} from "./telemetry";

const REPO_ROOT = resolve(import.meta.dir, "..", "..");
const PY_CLI = join(REPO_ROOT, ".venv", "bin", "agent-introspection");
const locateNode = (bin: string) => (bin === "node" ? "/usr/bin/node" : null);
const CFG_TOML = '[signoz]\nclickhouse_url = "http://127.0.0.1:8123"\n';

function parseCli(argv: readonly string[]): ParsedArgs {
  const root = createParser("agent-introspection");
  root.addOption("--config", { defaultValue: null });
  const cmds = root.addSubparsers("command", { required: true });
  addRelayParser(cmds);
  addGatewayParser(cmds);
  addSignozParser(cmds);
  addProducersParser(cmds);
  return root.parse(argv);
}

const cli = (cmd: string): ParsedArgs => parseCli(cmd.split(" "));

function runPyRelayStatus(homeDir: string): Record<string, unknown> {
  const res = spawnSync(PY_CLI, ["relay", "status"], {
    cwd: REPO_ROOT,
    encoding: "utf8",
    env: {
      ...process.env,
      HOME: homeDir,
      XDG_STATE_HOME: "",
      AGENT_INTROSPECTION_RELAY_STATE_DIR: "",
    },
  });
  expect(res.status).toBe(0);
  return JSON.parse(res.stdout) as Record<string, unknown>;
}

async function mockProducerSql(sql: string): Promise<string> {
  const ns = "1750000000000000000";
  if (sql.includes("AS span_rows")) {
    return `{"service":"my-agent","span_rows":10,"log_rows":2,"first_ns":"${ns}","last_ns":"${ns}"}\n`;
  }
  if (sql.includes("FROM signoz_traces.signoz_index_v3 GROUP BY")) {
    return '{"name":"gen_ai.chat","rows":10,"distinct_names":1}\n';
  }
  if (sql.includes("event.name")) {
    return '{"name":"tool_result","rows":2,"distinct_names":1}\n';
  }
  return '{"family":"string","key":"gen_ai.request.model","rows":10,"distinct_names":1}\n';
}

describe("telemetry CLI (relay & gateway)", () => {
  test("relay status matches Python oracle JSON in empty and populated temp HOME", () => {
    const tempHome = mkdtempSync(join(tmpdir(), "ai-relay-status-"));
    try {
      expect(relayCommand(cli("relay status"), { home: tempHome })).toEqual(
        runPyRelayStatus(tempHome),
      );
      const stateDir = join(tempHome, ".local/state/agent-introspection/relay");
      mkdirSync(join(stateDir, "spool/rejected"), { recursive: true });
      writeFileSync(join(stateDir, "spool/a.json"), "{}");
      writeFileSync(join(stateDir, "spool/b.json"), "{}");
      writeFileSync(join(stateDir, "spool/rejected/bad.json"), "{}");
      writeFileSync(
        join(stateDir, "spool-state.json"),
        '{"last_error_class":"network_timeout"}',
      );
      const tsOut = relayCommand(cli("relay status"), { home: tempHome });
      expect(tsOut).toEqual(runPyRelayStatus(tempHome));
      expect(tsOut).toMatchObject({
        pending: 2,
        rejected: 1,
        last_error_class: "network_timeout",
      });
    } finally {
      rmSync(tempHome, { recursive: true, force: true });
    }
  });

  test("relay install, doctor, flush and gateway install, serve parse and dispatch", () => {
    const tempHome = mkdtempSync(join(tmpdir(), "ai-telemetry-cli-"));
    try {
      const cfg = join(tempHome, "config.toml");
      writeFileSync(cfg, CFG_TOML);
      const seen: string[][] = [];
      const runner = (cmd: readonly string[]) => {
        seen.push([...cmd]);
        const stdout = JSON.stringify({ passed: true, mode: cmd[2] });
        return { returncode: 0, stdout, stderr: "" };
      };
      const ctx = { home: tempHome, locate: locateNode, runner };
      const cfgCli = (s: string) =>
        parseCli(["--config", cfg, ...s.split(" ")]);

      expect(() => relayCommand(cli("relay doctor --offline"), ctx)).toThrow(
        CliValidationError,
      );
      expect(
        relayCommand(
          cfgCli(
            "relay install --endpoint http://127.0.0.1:4318 --harness claude-code --prompt-export",
          ),
          { home: tempHome, locate: locateNode, env: {} },
        ),
      ).toMatchObject({ dry_run: false, runtime: "/usr/bin/node" });

      expect(relayCommand(cli("relay doctor --offline"), ctx)).toEqual({
        passed: true,
        mode: "doctor",
      });
      expect(seen.at(-1)?.slice(2)).toEqual(["doctor", "--offline"]);
      expect(relayCommand(cli("relay flush --heartbeat"), ctx)).toEqual({
        passed: true,
        mode: "flush",
      });
      expect(seen.at(-1)?.slice(2)).toEqual(["flush", "--heartbeat"]);

      expect(
        gatewayCommand(
          cli("gateway install --dry-run --service --disable-auth"),
          {
            home: tempHome,
            locate: locateNode,
            platformName: "linux",
            env: {},
          },
        ),
      ).toMatchObject({
        action: "add",
        service: { platform: "linux", state: "dry_run" },
      });

      const gwServe = gatewayCommand(
        cfgCli(
          "gateway serve --listen 127.0.0.1:4400 --no-prompt-export --no-canonical-v1",
        ),
        ctx,
      );
      expect(gwServe).toEqual({ returncode: 0, config_path: cfg });
      expect(seen.at(-1)).toEqual(
        expect.arrayContaining(["--no-prompt-export", "--no-canonical-v1"]),
      );
    } finally {
      rmSync(tempHome, { recursive: true, force: true });
    }
  });
});

describe("signoz CLI", () => {
  test("signoz detect parses flags and dispatches with mocked probes", async () => {
    const container =
      '{"Names":"signoz-clickhouse","Image":"clickhouse/clickhouse-server:24","State":"running","Status":"Up 2h","Ports":"8123/tcp"}\n';
    const report = await signozCommand(
      cli(
        "signoz detect --clickhouse-url http://127.0.0.1:8123 --otlp-endpoint http://127.0.0.1:4318",
      ),
      {
        signoz: {
          locate: (name) => (name === "docker" ? "/usr/bin/docker" : null),
          runDocker: (cmd) => ({
            returncode: 0,
            stdout: cmd[1] === "context" ? "default\n" : container,
          }),
          connect: (_host, port) => port === 4318 || port === 8123,
          openLocal: () => "Ok.\n",
        },
      },
    );
    expect(report).toMatchObject({
      clickhouse_url: "http://127.0.0.1:8123",
      clickhouse_ping: true,
      otlp_endpoint: "http://127.0.0.1:4318",
      otlp_open: true,
      signoz_present: true,
    });
    expect((report["containers"] as unknown[]).length).toBe(1);
  });
});

describe("producers CLI", () => {
  test("discover, profile --write, fingerprint --save, and error validation", async () => {
    const temp = mkdtempSync(join(tmpdir(), "ai-producers-cli-"));
    try {
      const cfg = join(temp, "config.toml");
      writeFileSync(cfg, CFG_TOML);
      const cfgCli = (s: string) =>
        parseCli(["--config", cfg, ...s.split(" ")]);
      expect(() => cli("producers discover --days 0")).toThrow(CliUsageError);

      const disc = await producersCommand(
        cfgCli("producers discover --days 14"),
        { sqlRunner: mockProducerSql },
      );
      expect(disc["days"]).toBe(14);
      expect(disc["services"]).toMatchObject([
        { service: "my-agent", class: "unregistered" },
      ]);

      const draftPath = join(temp, "my-agent.toml");
      const profCmd = cfgCli(`producers profile my-agent --write ${draftPath}`);
      const prof = await producersCommand(profCmd, {
        sqlRunner: mockProducerSql,
      });
      expect(prof["written"]).toBe(draftPath);
      expect(readFileSync(draftPath, "utf8")).toContain('key = "my-agent"');
      await expect(
        producersCommand(profCmd, { sqlRunner: mockProducerSql }),
      ).rejects.toThrow(CliValidationError);

      const fpDir = join(temp, "fingerprints");
      const fp = await producersCommand(
        cfgCli("producers fingerprint my-agent --save"),
        { sqlRunner: mockProducerSql, fingerprintDir: fpDir },
      );
      expect(fp["saved"]).toEqual([join(fpDir, "my-agent.json")]);
      expect(readFileSync(join(fpDir, "my-agent.json"), "utf8")).toContain(
        '"service": "my-agent"',
      );
    } finally {
      rmSync(temp, { recursive: true, force: true });
    }
  });
});

describe("bundle-assets helper", () => {
  test("collectEmbeddedAssets, hydrateEmbeddedAssets round-trip, and fallback", async () => {
    const bundle = collectEmbeddedAssets(REPO_ROOT);
    expect(bundle.sql["001_tables.sql"]).toContain("introspection");
    expect(bundle.sql["signal_support.toml"]).toContain("[harnesses");
    expect(bundle.sql["prompt_label_thresholds.json"]).toContain("questions");
    expect(Object.keys(bundle.profiles)).toEqual(
      "agy.toml|claude-code.toml|codex.toml|omp.toml|opencode.toml".split("|"),
    );
    expect(Object.keys(bundle.runtime)).toEqual(
      "gateway.mjs|omp/activity.ts|omp/package.json|relay.mjs".split("|"),
    );

    const fakeHome = mkdtempSync(join(tmpdir(), "ai-bundle-hydrate-"));
    try {
      const gwCode = "// hydrated-gateway\n";
      hydrateEmbeddedAssets({
        sql: { ...bundle.sql, "001_tables.sql": "-- hydrated-sql" },
        profiles: bundle.profiles,
        runtime: { ...bundle.runtime, "gateway.mjs": gwCode },
      });
      const [sqlMod, profMod, rtMod] = await Promise.all([
        import("../facts/sql-assets"),
        import("../host/profiles"),
        import("../host/runtime-assets"),
      ]);
      expect(sqlMod.loadSqlAsset("001_tables.sql")).toBe("-- hydrated-sql");
      expect(profMod.loadProfiles().length).toBe(5);
      expect(rtMod.loadRuntimeAsset("gateway.mjs")).toBe(gwCode);
      const gwOut = gatewayCommand(cli("gateway install"), { home: fakeHome });
      expect(readFileSync(String(gwOut["path"]), "utf8")).toBe(gwCode);

      const alt = join(fakeHome, "alt-repo");
      const altFiles: [string, string][] = [
        ["src/agent_introspection/facts/sql/001.sql", ""],
        ["src/agent_introspection/host/harness_profiles/a.toml", 'key = "a"\n'],
        ["telemetry/dist/relay.mjs", "// fallback"],
        ["telemetry/dist/omp/activity.ts", "// omp"],
      ];
      for (const [rel, body] of altFiles) {
        const dest = join(alt, rel);
        mkdirSync(resolve(dest, ".."), { recursive: true });
        writeFileSync(dest, body);
      }
      expect(collectEmbeddedAssets(alt).runtime).toEqual({
        "omp/activity.ts": "// omp",
        "relay.mjs": "// fallback",
      });
    } finally {
      clearEmbeddedAssets();
      rmSync(fakeHome, { recursive: true, force: true });
    }
  });

  test("verifyNode18Bundle accepts Node 18 ESM + guarded bun:sqlite and rejects violations", () => {
    const valid = [
      'import { readFileSync } from "node:fs";',
      'import * as path from "node:path";',
      'const hasBun = typeof globalThis.Bun !== "undefined";',
      'async function open() { try { return await import("bun:sqlite"); } catch { return null; } }',
      "export const out = [...[3, 1, 2]].sort();",
    ].join("\n");
    expect(verifyNode18Bundle(valid)).toEqual({
      ok: true,
      checkedImports: ["node:fs", "node:path"],
    });
    const bads =
      'import chalk from "chalk";|import "./local.mjs";|import { Database } from "bun:sqlite";|arr.toSorted();|arr.toReversed();|Bun.file("x");'.split(
        "|",
      );
    for (const bad of bads) {
      expect(() => verifyNode18Bundle(bad)).toThrow(Node18BundleError);
    }
  });
});
