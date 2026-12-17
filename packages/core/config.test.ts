import { describe, expect, test } from "bun:test";
import {
  chmodSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";
import {
  collectorEndpoint,
  ConfigurationError,
  dataDir,
  DEFAULT_CLICKHOUSE_URL,
  DEFAULT_CLICKHOUSE_USER,
  DEFAULT_DASHBOARD_PORT,
  defaultConfigPath,
  isLocalHost,
  loadConfig,
  MachineRole,
  otlpLogsEndpoint,
  parseConfig,
  requireHost,
  retiredPaths,
} from "./config";
import {
  atomicWrite,
  backupFile,
  ConfigFileError,
  NEW_FILE_MODE,
  readTable,
  removeTomlKeys,
  tomlValue,
  updateDotenv,
  updateJson,
  updateTable,
  updateToml,
  writeConfigUpdate,
} from "./config-writers";
import { parseToml, TomlParseError, updateTomlSection } from "./toml";

const REPO_ROOT = resolve(import.meta.dir, "../..");

interface ConfigTomlFixture {
  readonly valid_cases: ReadonlyArray<{
    readonly name: string;
    readonly toml: string;
    readonly expected: {
      allow_remote_clickhouse: boolean;
      clickhouse_password_env: string | null;
      clickhouse_url: string;
      clickhouse_user: string;
      dashboard_port: number;
      enabled_harnesses: string[];
    };
  }>;
  readonly invalid_cases: ReadonlyArray<{
    readonly name: string;
    readonly toml: string;
    readonly error_type: string;
  }>;
  readonly local_hosts: ReadonlyArray<{
    readonly host: string;
    readonly is_local: boolean;
  }>;
}

describe("parseToml", () => {
  test("parses every TOML file in the repository", () => {
    const repoTomls = [
      "src/agent_introspection/facts/sql/signal_support.toml",
      "src/agent_introspection/host/harness_profiles/agy.toml",
      "src/agent_introspection/host/harness_profiles/claude-code.toml",
      "src/agent_introspection/host/harness_profiles/codex.toml",
      "src/agent_introspection/host/harness_profiles/omp.toml",
      "src/agent_introspection/host/harness_profiles/opencode.toml",
      "config.example.toml",
      "pyproject.toml",
    ];
    for (const rel of repoTomls) {
      const parsed = parseToml(readFileSync(join(REPO_ROOT, rel), "utf8"));
      expect(Object.keys(parsed).length).toBeGreaterThan(0);
    }
    const signalSupport = parseToml(
      readFileSync(
        join(
          REPO_ROOT,
          "src/agent_introspection/facts/sql/signal_support.toml",
        ),
        "utf8",
      ),
    );
    const caps = signalSupport["capability"] as Array<Record<string, unknown>>;
    expect(caps.length).toBe(14);
    expect(caps[0]?.["id"]).toBe("export");
    const firstHints = caps[0]?.["hints"] as
      Record<string, unknown> | undefined;
    expect(firstHints?.["attribute_keys"]).toEqual([
      "^service\\.name$",
      "^service\\.version$",
      "^telemetry\\.sdk\\.",
    ]);
    const signals = signalSupport["signal"] as Array<Record<string, unknown>>;
    expect(signals.length).toBe(91);
    expect(signals.filter((s) => s["support"] !== undefined).length).toBe(84);
  });

  test("parses TOML 1.0 strings, escapes, numbers, dotted keys, inline tables, arrays", () => {
    const doc = parseToml(`
      # comment
      bare-key = 1_000
      hex = 0xdead_beef
      oct = 0o755
      bin = 0b1010_0101
      flt = -3.14e+2
      pos_inf = inf
      neg_inf = -inf
      not_num = nan
      basic = "a\\nb\\tc\\"\\\\\\u0041\\U0001F600"
      literal = 'no\\escapes\\here'
      ml_basic = """
line 1\\
   line 2 ""quoted"" """
      ml_lit = '''
raw \\n ''text'' '''
      a.b.c = true
      inline = { x = 1, nested = { y = ["a", "b",] } }
      "quoted.key" = [
        1, # inline comment
        2,
      ]
    `);
    expect(doc["bare-key"]).toBe(1000);
    expect(doc["hex"]).toBe(0xdeadbeef);
    expect(doc["oct"]).toBe(0o755);
    expect(doc["bin"]).toBe(0b10100101);
    expect(doc["flt"]).toBe(-314);
    expect(doc["pos_inf"]).toBe(Infinity);
    expect(doc["neg_inf"]).toBe(-Infinity);
    expect(Number.isNaN(doc["not_num"])).toBe(true);
    expect(doc["basic"]).toBe('a\nb\tc"\\A😀');
    expect(doc["literal"]).toBe("no\\escapes\\here");
    expect(doc["ml_basic"]).toBe('line 1line 2 ""quoted"" ');
    expect(doc["ml_lit"]).toBe("raw \\n ''text'' ");
    expect(doc["a"]).toEqual({ b: { c: true } });
    expect(doc["inline"]).toEqual({ x: 1, nested: { y: ["a", "b"] } });
    expect(doc["quoted.key"]).toEqual([1, 2]);
  });

  test("throws TomlParseError on invalid syntax and re-exports updateTomlSection", () => {
    for (const bad of [
      "[unclosed\n",
      "a = 1\na = 2\n",
      "[a]\nx = 1\n[a]\ny = 2\n",
      'a = "unterminated',
      "a = 01\n",
    ]) {
      expect(() => parseToml(bad)).toThrow(TomlParseError);
    }
    const updated = updateTomlSection(
      '[signoz]\nclickhouse_user = "a"\n',
      "signoz",
      { clickhouse_user: "b" },
    );
    expect(parseToml(updated)).toEqual({ signoz: { clickhouse_user: "b" } });
  });
});

describe("config.ts golden fixture parity and validation", () => {
  test("matches tests/fixtures/migration/config_toml.json 100%", () => {
    const fixture = JSON.parse(
      readFileSync(
        join(REPO_ROOT, "tests/fixtures/migration/config_toml.json"),
        "utf8",
      ),
    ) as ConfigTomlFixture;
    for (const item of fixture.local_hosts) {
      expect(isLocalHost(item.host)).toBe(item.is_local);
    }
    for (const item of fixture.valid_cases) {
      const cfg = parseConfig(parseToml(item.toml));
      expect({
        allow_remote_clickhouse: cfg.signoz.allowRemoteClickhouse,
        clickhouse_password_env: cfg.signoz.clickhousePasswordEnv,
        clickhouse_url: cfg.signoz.clickhouseUrl,
        clickhouse_user: cfg.signoz.clickhouseUser,
        dashboard_port: cfg.dashboard.port,
        enabled_harnesses: [...cfg.harnessesEnabled],
      }).toEqual(item.expected);
    }
    for (const item of fixture.invalid_cases) {
      expect(() => parseConfig(parseToml(item.toml))).toThrow(
        ConfigurationError,
      );
    }
  });

  test("defaults, config.example.toml, paths, and endpoints match Python oracle", () => {
    const defaults = parseConfig({});
    expect(defaults.signoz.clickhouseUrl).toBe(DEFAULT_CLICKHOUSE_URL);
    expect(defaults.signoz.clickhouseUser).toBe(DEFAULT_CLICKHOUSE_USER);
    expect(defaults.dashboard.port).toBe(DEFAULT_DASHBOARD_PORT);
    expect(otlpLogsEndpoint(defaults)).toBe("http://127.0.0.1:4318/v1/logs");
    expect(
      defaultConfigPath().endsWith(".config/agent-introspection/config.toml"),
    ).toBe(true);
    expect(dataDir().endsWith(".local/share/agent-introspection")).toBe(true);
    expect(loadConfig(join(REPO_ROOT, "config.example.toml"))).toEqual(
      defaults,
    );
  });

  test("machine roles, requireHost, retiredPaths, and loadConfig errors", () => {
    const additional = parseConfig({
      machine: {
        role: "additional",
        export_endpoint: "https://signoz-host.example:4318/",
      },
      signoz: { otlp_endpoint: "http://127.0.0.1:4318" },
    });
    expect(additional.machine.role).toBe(MachineRole.ADDITIONAL);
    expect(additional.machine.additional).toBe(true);
    expect(collectorEndpoint(additional)).toBe(
      "https://signoz-host.example:4318",
    );
    expect(otlpLogsEndpoint(additional)).toBe(
      "https://signoz-host.example:4318/v1/logs",
    );
    expect(() => requireHost(additional, "facts")).toThrow(
      /additional machine \(\[machine\] role = "additional"\)/,
    );
    expect(
      retiredPaths({
        scheduler: {},
        dashboard: { clickhouse_url: "http://127.0.0.1:8123" },
        labels: { openrouter_key_command: ["x"] },
        signoz: { docker_host: "unix:///x" },
      }),
    ).toEqual([
      ["scheduler"],
      ["dashboard", "clickhouse_url"],
      ["labels", "openrouter_key_command"],
      ["signoz", "docker_host"],
    ]);
    expect(() =>
      parseConfig({
        machine: { role: "additional", export_endpoint: "http://h:99999" },
      }),
    ).toThrow(/must name a valid port/);
    expect(() =>
      parseConfig({ signoz: { otlp_endpoint: "http://127.0.0.1:4317" } }),
    ).toThrow(/OTLP\/HTTP base URL \(port 4318\)/);
    expect(() =>
      parseConfig({ labels: { openrouter_key_command: ["security"] } }),
    ).toThrow(/labels\.openrouter_key_command was replaced/);
    const dir = mkdtempSync(join(tmpdir(), "ai-core-cfg-"));
    try {
      expect(() => loadConfig(join(dir, "missing.toml"))).toThrow(
        /does not exist/,
      );
      const invalid = join(dir, "invalid.toml");
      writeFileSync(invalid, "[database\n", "utf8");
      expect(() => loadConfig(invalid)).toThrow(/invalid TOML/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("config-writers.ts core JSON, TOML, dotenv, backup, atomicWrite", () => {
  test("updates JSON, TOML, dotenv and writes backups atomically", () => {
    expect(
      updateJson('{\n  "env": {\n    "A": "1"\n  }\n}\n', "env", { B: "2" }),
    ).toBe('{\n  "env": {\n    "A": "1",\n    "B": "2"\n  }\n}\n');
    expect(updateJson('{"theme": "é"}', "a.b", { A: "1" })).toBe(
      '{"theme": "é", "a": {"b": {"A": "1"}}}',
    );
    const updatedToml = updateToml(
      '[otel]\nenvironment = "dev" # kept\n',
      "otel",
      { log_user_prompt: true },
    );
    expect(updatedToml.notes).toEqual([]);
    expect(parseToml(updatedToml.text)["otel"]).toEqual({
      environment: "dev",
      log_user_prompt: true,
    });
    expect(
      parseToml(
        removeTomlKeys(
          '[signoz]\nclickhouse_url = "http://127.0.0.1:8123"\ndocker_host = "x"\n',
          [["signoz", "docker_host"]],
        ),
      ),
    ).toEqual({ signoz: { clickhouse_url: "http://127.0.0.1:8123" } });
    expect(tomlValue(Number.NaN)).toBe("nan");
    expect(() => tomlValue(null)).toThrow(ConfigFileError);

    const envOut = updateDotenv('export A=old # note\nGLUED="x"#tight\n', {
      A: "new",
      GLUED: "y",
      FLAG: true,
    });
    expect(envOut).toBe("export A=new # note\nGLUED=y #tight\nFLAG=true\n");
    expect(readTable(envOut, "dotenv", "")).toEqual({
      A: "new",
      GLUED: "y",
      FLAG: "true",
    });
    expect(updateTable("", "toml", "otel", { ok: true }).text).toBe(
      "[otel]\nok = true\n",
    );

    const dir = mkdtempSync(join(tmpdir(), "ai-core-wr-"));
    try {
      const target = join(dir, "settings.json");
      writeFileSync(target, "before", "utf8");
      chmodSync(target, 0o640);
      const bak = backupFile(target, new Date("2026-10-13T12:00:00.000Z"));
      atomicWrite(target, "after", 0o640);
      expect(basename(bak)).toBe("settings.json.bak-20261013T120000000000Z");
      expect(readFileSync(bak, "utf8")).toBe("before");
      expect(readFileSync(target, "utf8")).toBe("after");
      expect(statSync(target).mode & 0o777).toBe(0o640);
      expect([...readdirSync(dir)].sort()).toEqual([
        "settings.json",
        basename(bak),
      ]);
      const fresh = join(dir, "sub", "new.toml");
      expect(writeConfigUpdate(fresh, "[signoz]\n").backupPath).toBeNull();
      expect(statSync(fresh).mode & 0o777).toBe(NEW_FILE_MODE);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
