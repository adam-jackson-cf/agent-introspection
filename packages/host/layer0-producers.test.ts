import { describe, expect, it } from "bun:test";
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import {
  ConfigurationError,
  FactsError,
  loadConfig,
  parseConfig,
  parseToml,
  sanitizeJson,
} from "../core/index";
import * as preflight from "./preflight";
import * as producers from "./producers";
import {
  SAMPLE_DOCTOR,
  SAMPLE_SERVICES,
  makeFakePreflightRunner,
  makeFakeProducerRunner,
} from "./producers-test-fakes";
import * as profiles from "./profiles";
import * as summary from "./report-summary";
import * as signoz from "./signoz";

describe("profiles parity & contracts", () => {
  it("lists all bundled profiles and computes impact cleanly under egress sanitization", () => {
    const en = loadConfig().harnessesEnabled;
    const listed = JSON.parse(sanitizeJson(profiles.listProfiles(en))[0]) as {
      enabled: string[];
      harnesses: Array<{ key: string; installed_version?: unknown }>;
    };
    expect(listed.harnesses.map((h) => h.key)).toEqual([
      "agy",
      "claude-code",
      "codex",
      "omp",
      "opencode",
    ]);
    const noVer = JSON.parse(
      sanitizeJson(profiles.listProfiles(en, { versions: false }))[0],
    ) as { harnesses: Array<{ key: string; installed_version: unknown }> };
    expect(noVer.harnesses.every((h) => h.installed_version === null)).toBe(
      true,
    );
    for (const k of ["claude-code", "codex", "omp", "agy", "opencode"]) {
      const imp = JSON.parse(sanitizeJson(profiles.impact(k, en))[0]) as {
        candidate: string;
        status: string;
        visible_now: unknown[];
        hidden: unknown[];
      };
      expect(imp.candidate).toBe(k);
      expect(imp.status).toBe(k === "opencode" ? "candidate" : "registered");
      expect(imp.visible_now.length).toBeGreaterThan(0);
      expect(Array.isArray(imp.hidden)).toBe(true);
    }
  });

  it("handles asset overrides, paths, globs, and transport", () => {
    const dir = profiles.resolveProfileAssetDir();
    const assets = Object.fromEntries(
      readdirSync(dir)
        .filter((f) => f.endsWith(".toml"))
        .map((f) => [f, readFileSync(join(dir, f), "utf8")]),
    );
    profiles.setProfileAssets(assets);
    try {
      const all = profiles.loadProfiles();
      expect(all.map((p) => p.key)).toEqual([
        "agy",
        "claude-code",
        "codex",
        "omp",
        "opencode",
      ]);
      expect(profiles.resolveProfile("oh-my-pi", all).key).toBe("omp");
      expect(() => profiles.resolveProfile("nope", all)).toThrow(
        profiles.ProfileError,
      );
    } finally {
      profiles.clearProfileAssets();
    }

    const env = { CFG: "/srv", EMPTY: "" };
    expect(profiles.expandConfigPath("$CFG/a", env, "/h")).toBe("/srv/a");
    expect(profiles.expandConfigPath("${CFG}/a", env, "/h")).toBe("/srv/a");
    expect(profiles.expandConfigPath("~/.codex/c", env, "/h")).toBe(
      "/h/.codex/c",
    );
    expect(profiles.expandConfigPath("$EMPTY/a", env, "/h")).toBeNull();

    const codex = profiles.resolveProfile("codex");
    const ctx = profiles.exportContext(codex, "http://studio.example:4318/");
    const exp = codex.settings.find((s) => s.key === "exporter")!;
    const grpc = {
      exporter: { "otlp-grpc": { endpoint: "http://Studio.example:4317" } },
    };
    const bad = {
      exporter: {
        "otlp-http": { endpoint: "http://x:4318/v1/logs", protocol: "binary" },
      },
    };
    expect(profiles.equivalentTransport(codex, exp, grpc, ctx)).toBe("grpc");
    expect(profiles.equivalentTransport(codex, exp, bad, ctx)).toBeNull();
    expect(() => profiles.renderValue("{otlp_endpoint}", {})).toThrow(
      profiles.ProfileError,
    );

    const tmp = mkdtempSync("/tmp/ai-l0-");
    try {
      const orca = join(
        tmp,
        "Library/Application Support/orca/codex-accounts/a/home",
      );
      mkdirSync(orca, { recursive: true });
      const paths = profiles.configPaths(codex.configFiles[0]!, {}, tmp);
      expect(paths).toEqual([
        join(tmp, ".codex/config.toml"),
        join(orca, "config.toml"),
      ]);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });
});

describe("preflight, signoz, and report-summary", () => {
  it("runs preflight checks, grant fallbacks, and error paths", async () => {
    const cfg = parseConfig({});
    const ok = makeFakePreflightRunner();
    expect((await preflight.preflight(ok.run, cfg)).passed).toBe(true);
    expect(ok.sqls.some((s) => /^(CREATE|DROP|INSERT|ALTER)/.test(s))).toBe(
      false,
    );

    const old = makeFakePreflightRunner({
      ver: "24.8.1",
      spanCols: preflight.SPAN_COLUMNS.filter(
        (c) => c !== "status_code_string",
      ),
      show: "GRANT SELECT ON *.* TO u\n",
    });
    const res = await preflight.preflight(old.run, cfg);
    const by = Object.fromEntries(res.checks.map((c) => [c.name, c]));
    expect(res.passed).toBe(false);
    expect(by["clickhouse_version"]?.status).toBe("fail");
    expect(by["facts_database_grants"]?.detail).toContain("SHOW GRANTS FINAL");
    const rev =
      "GRANT ALL ON *.* TO u\nREVOKE DROP ON introspection.spans FROM u";
    expect(preflight.missingPrivileges(rev, true)).toEqual([
      "DROP TABLE",
      "DROP VIEW",
    ]);

    const down = await preflight.preflight(async () => {
      throw new FactsError("refused");
    }, cfg);
    expect(down.checks.map((c) => c.name)).toEqual([
      "transport",
      "clickhouse_version",
      "otlp_endpoint",
    ]);
    const bad = await preflight.report(
      () => {
        throw new ConfigurationError("bad");
      },
      () => ok.run,
    );
    expect(bad.checks[0]?.name).toBe("configuration");
  });

  it("detects SigNoz containers, podman, ports, and refusals", async () => {
    const row = JSON.stringify({
      Names: "signoz-ch",
      Image: "clickhouse/clickhouse-server:25",
      Ports: "8123/tcp, 9000/tcp",
    });
    const access = signoz.createDetectAccess({
      locate: (n) => (n === "podman" ? "/usr/bin/podman" : null),
      runDocker: () => ({ returncode: 0, stdout: `${row}\n` }),
      connect: (_h, p) => p === 4318,
      openLocal: () => "Ok.",
    });
    const res = await signoz.detect(null, null, access);
    expect(res.docker.runtime).toBe("podman");
    expect([res.clickhouse_ping, res.signoz_present]).toEqual([false, true]);
    expect(res.notes.join(" ")).toContain(
      "docker-compose.clickhouse-http.yaml",
    );

    const rem = await signoz.detect(
      "http://10.0.0.5:8123",
      "https://c.local",
      access,
    );
    expect(rem.setup_refusal).toContain("must point at this machine");
    expect([rem.clickhouse_ping, rem.otlp_open]).toEqual([true, false]);
  });

  it("formats doctor and setup summaries matching Python", () => {
    expect(summary.doctorLines(SAMPLE_DOCTOR)).toEqual([
      "doctor: passed (2 pass, 1 warn, 1 off)",
      "  warn telemetry (claude-code): none",
      "       fix: use",
      "  off  prompt (codex): off",
    ]);
    const stop = summary.setupLines({
      passed: false,
      stopped_at: "signoz",
      error: "down",
    });
    expect(stop[0]).toBe("setup: stopped at signoz: down");
    const live = summary.setupLines({
      dry_run: false,
      passed: true,
      steps: {
        config: { path: "/c.toml", action: "add", backup: null },
        harnesses: {
          "claude-code": {
            files: [
              {
                path: "/s.json",
                exists: true,
                backup: "/s.bak",
                changes: [{ action: "add" }],
              },
            ],
            next_steps: ["Restart."],
          },
        },
      },
      doctor: SAMPLE_DOCTOR,
    });
    expect(live.slice(0, 4)).toEqual([
      "setup: every step ran.",
      "files:",
      "  added /c.toml (new file)",
      "  changed /s.json (backup: /s.bak)",
    ]);
    expect(live.some((l) => l.includes("pgrep"))).toBe(true);
  });
});

describe("producers discover, profile, fingerprint, and drift", () => {
  it("discovers, profiles, writes drafts, and detects drift", async () => {
    const reg = profiles.loadRegistry();
    const { queries, run } = makeFakeProducerRunner(SAMPLE_SERVICES);
    const disc = await producers.discover(run, reg, ["codex"], 7);
    const by = Object.fromEntries(disc.services.map((s) => [s.service, s]));
    expect(by["Codex Desktop"]?.canonical_service).toBe("codex-app-server");
    expect(by["agent-introspection-canonical"]?.class).toBe("internal");
    expect(by[producers.EMPTY_SERVICE]?.span_rows).toBe(3);

    const prof = await producers.profile(run, "toolbox", 7, reg, {
      enabled: ["claude-code"],
    });
    expect(prof.span_names.names).toEqual([
      { name: "Tool.execute", rows: 40 },
      { name: "~/build", rows: 5 },
    ]);
    expect(prof.content_keys.keys.map((k) => k.key)).toEqual([
      "tool.arguments",
      "prompt",
    ]);
    expect(prof.draft_check.valid).toBe(false);
    expect(() => producers.tomlValue(1.5)).toThrow(producers.ProducerError);
    expect(
      queries.every((s) =>
        s.includes(`max_execution_time = ${producers.QUERY_SECONDS}`),
      ),
    ).toBe(true);

    const tmp = mkdtempSync("/tmp/ai-l0-");
    try {
      const p = join(tmp, "toolbox.toml");
      producers.writeDraft(prof.draft, p);
      const raw = readFileSync(p, "utf8");
      expect(parseToml(raw)).toEqual(prof.draft);
      const done = raw
        .replace('binary = ""', 'binary = "tb"')
        .replace("verified_versions = []", 'verified_versions = ["1.0"]');
      writeFileSync(p, done);
      expect(profiles.loadProfile(p, reg).key).toBe("toolbox");
      symlinkSync(profiles.resolveProfileAssetDir(), join(tmp, "bundled"));
      expect(() => producers.draftTarget(join(tmp, "bundled/x.toml"))).toThrow(
        producers.ProducerError,
      );

      const fp = (await producers.fingerprint(run, ["toolbox"], 7))["toolbox"]!;
      producers.saveFingerprint(fp, tmp);
      writeFileSync(join(tmp, "bad.json"), '{"schema":"other"}');
      const drifted = makeFakeProducerRunner({
        toolbox: {
          s: 60,
          spans: { "Tool.execute": 50, "New.span": 1 },
          events: { api_request: 12 },
        },
      }).run;
      const rep = await producers.driftReport(
        drifted,
        tmp,
        ["toolbox", "miss", "bad"],
        reg,
      );
      expect(rep.drifted).toBe(true);
      expect(rep.services[0]?.added["span_names"]).toEqual(["New.span"]);
      expect(rep.services[0]?.removed["span_names"]).toEqual(["~/build"]);
      expect(rep.services[1]?.status).toBe("no_baseline");
      expect(rep.services[2]?.status).toBe("invalid_baseline");
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });
});
