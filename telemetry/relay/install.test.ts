import { describe, expect, it } from "bun:test";
import { spawnSync } from "node:child_process";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { loadRelayConfig, resolveAuthToken } from "../protocol/config";
import { updateTomlSection } from "../protocol/toml-edit";
import { OMP_ACTIVITY_TS, OMP_PACKAGE_JSON } from "./extension-assets";
import { installRelaySelf, uninstallRelaySelf } from "./install";
import {
  formatSafeRelayError,
  logRelayError,
  parseRelayInstallArgs,
} from "./install-args";

const REPO_ROOT = resolve(import.meta.dir, "..", "..");
const RELAY_DIST = join(REPO_ROOT, "telemetry", "dist", "relay.mjs");

function makeTempHome(): string {
  return mkdtempSync(join(tmpdir(), "relay-install-test-"));
}

function seedExistingConfigs(home: string): void {
  mkdirSync(join(home, ".claude"), { recursive: true });
  writeFileSync(
    join(home, ".claude", "settings.json"),
    `${JSON.stringify(
      {
        theme: "dark",
        hooks: {
          PreToolUse: [
            {
              matcher: "Bash",
              hooks: [{ type: "command", command: "echo user-hook" }],
            },
            {
              matcher: "*",
              hooks: [
                {
                  type: "command",
                  command: "node /old/edge.mjs hook claude-code PreToolUse",
                },
              ],
            },
          ],
        },
      },
      null,
      2,
    )}\n`,
  );
  mkdirSync(join(home, ".codex"), { recursive: true });
  writeFileSync(
    join(home, ".codex", "config.toml"),
    'model = "gpt-5"\n\n[otel]\nenvironment = "dev"\n',
  );
}

function assertHarnessesWired(home: string): void {
  const claudeDoc = JSON.parse(
    readFileSync(join(home, ".claude", "settings.json"), "utf8"),
  ) as Record<string, unknown>;
  expect(claudeDoc["theme"]).toBe("dark");
  const claudeEnv = claudeDoc["env"] as Record<string, string>;
  expect(claudeEnv["CLAUDE_CODE_ENABLE_TELEMETRY"]).toBe("1");
  expect(claudeEnv["OTEL_EXPORTER_OTLP_ENDPOINT"]).toBe(
    "http://127.0.0.1:4319",
  );
  expect(claudeEnv["OTEL_LOG_USER_PROMPTS"]).toBe("1");
  expect(claudeEnv["OTEL_LOG_ASSISTANT_RESPONSES"]).toBe("0");
  const preToolHooks = (claudeDoc["hooks"] as Record<string, unknown[]>)[
    "PreToolUse"
  ]!;
  expect(JSON.stringify(preToolHooks)).toContain("echo user-hook");
  expect(JSON.stringify(preToolHooks)).toContain("relay.mjs");
  expect(JSON.stringify(preToolHooks)).not.toContain("edge.mjs");

  const codexText = readFileSync(join(home, ".codex", "config.toml"), "utf8");
  expect(codexText).toContain('model = "gpt-5"');
  expect(codexText).toContain('environment = "dev"');
  expect(codexText).toContain("http://127.0.0.1:4319/v1/logs");
  expect(codexText).toContain("log_user_prompt = true");

  const ompLink = join(
    home,
    ".omp",
    "plugins",
    "node_modules",
    "agent-introspection-activity",
  );
  expect(lstatSync(ompLink).isSymbolicLink()).toBe(true);
  const ompEnv = readFileSync(join(home, ".omp", ".env"), "utf8");
  expect(ompEnv).toContain("OTEL_EXPORTER_OTLP_ENDPOINT=http://127.0.0.1:4319");
  expect(ompEnv).toContain("OTEL_SERVICE_NAME=oh-my-pi");
  expect(ompEnv).toContain("AGENT_INTROSPECTION_OMP_PROMPT_EXPORT=1");

  expect(
    existsSync(
      join(home, ".gemini", "config", "plugins", "agy-otel", "hooks.json"),
    ),
  ).toBe(true);
  const agyCfg = readFileSync(
    join(home, ".config", "agy-otel", "config.toml"),
    "utf8",
  );
  expect(agyCfg).toContain('endpoint = "http://127.0.0.1:4319"');
  expect(agyCfg).toContain("export_prompts = true");
}

describe("relay.mjs self-installer", () => {
  it("embedded OMP assets match packaged host runtime files byte-for-byte", () => {
    const ompDir = join(REPO_ROOT, "packages", "host", "runtime", "omp");
    expect(OMP_ACTIVITY_TS).toBe(
      readFileSync(join(ompDir, "activity.ts"), "utf8"),
    );
    expect(OMP_PACKAGE_JSON).toBe(
      readFileSync(join(ompDir, "package.json"), "utf8"),
    );
  });

  it("installs relay.mjs, relay.toml, auth, TLS, and all 4 harnesses without Python", () => {
    const home = makeTempHome();
    try {
      seedExistingConfigs(home);
      const report = installRelaySelf({
        home,
        env: {
          HOME: home,
          PATH: "",
          AGENT_INTROSPECTION_RELAY_AUTH_TOKEN: "test-bearer-secret-123",
        },
        platform: "linux",
        sourceScriptPath: RELAY_DIST,
        runtime: "/usr/bin/node",
        endpoint: "https://gateway.example.test:8447",
        mode: "gateway",
        harnesses: ["claude-code", "codex", "oh-my-pi", "antigravity-cli"],
        proxy: true,
        proxyListen: "127.0.0.1:4319",
        promptExport: true,
        hostId: "test-laptop",
        saveAuthToken: true,
        caFile: "/etc/ssl/corp-ca.pem",
        activate: false,
      });

      expect(report["dry_run"]).toBe(false);
      expect(report["mode"]).toBe("gateway");
      expect(report["otlp_target"]).toBe("http://127.0.0.1:4319");
      const installedBundle = join(
        home,
        ".local",
        "lib",
        "agent-introspection",
        "relay.mjs",
      );
      expect(statSync(installedBundle).mode & 0o777).toBe(0o755);
      const tokenPath = join(
        home,
        ".config",
        "agent-introspection",
        "relay-auth-token",
      );
      expect(statSync(tokenPath).mode & 0o777).toBe(0o600);
      const configPath = join(
        home,
        ".config",
        "agent-introspection",
        "relay.toml",
      );
      const loaded = loadRelayConfig({ configPath, home, env: { HOME: home } });
      expect(loaded.endpoint).toBe("https://gateway.example.test:8447");
      expect(loaded.hostId).toBe("test-laptop");
      expect(loaded.tls.caFile).toBe("/etc/ssl/corp-ca.pem");
      expect(resolveAuthToken(loaded, {})).toBe("test-bearer-secret-123");

      assertHarnessesWired(home);
      const unitPath = join(
        home,
        ".config",
        "systemd",
        "user",
        "agent-introspection-relay-proxy.service",
      );
      expect(existsSync(unitPath)).toBe(true);

      const second = installRelaySelf({
        home,
        env: { HOME: home, PATH: "" },
        platform: "linux",
        sourceScriptPath: RELAY_DIST,
        runtime: "/usr/bin/node",
        endpoint: "https://gateway.example.test:8447",
        mode: "gateway",
        harnesses: ["claude-code", "codex", "oh-my-pi", "antigravity-cli"],
        proxy: true,
        proxyListen: "127.0.0.1:4319",
        promptExport: true,
        hostId: "test-laptop",
        activate: false,
      });
      expect((second["config"] as { action: string }).action).toBe("unchanged");
      expect(
        resolveAuthToken(
          loadRelayConfig({ configPath, home, env: { HOME: home } }),
          {},
        ),
      ).toBe("test-bearer-secret-123");

      const un = uninstallRelaySelf({
        home,
        env: { HOME: home },
        platform: "linux",
        activate: false,
      });
      expect((un["proxy_service"] as { action: string }).action).toBe("remove");
      expect(existsSync(unitPath)).toBe(false);
      const claudeAfter = JSON.parse(
        readFileSync(join(home, ".claude", "settings.json"), "utf8"),
      ) as Record<string, unknown>;
      expect(JSON.stringify(claudeAfter["hooks"])).toContain("echo user-hook");
      expect(JSON.stringify(claudeAfter["hooks"])).not.toContain("relay.mjs");
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });

  it("supports --dry-run without creating any files", () => {
    const home = makeTempHome();
    try {
      const report = installRelaySelf({
        home,
        env: { HOME: home, PATH: "" },
        platform: "darwin",
        sourceScriptPath: RELAY_DIST,
        endpoint: "http://127.0.0.1:4318",
        harnesses: ["claude-code", "codex"],
        dryRun: true,
      });
      expect(report["dry_run"]).toBe(true);
      expect(report["mode"]).toBe("direct_otlp");
      expect(existsSync(join(home, ".config"))).toBe(false);
      expect(existsSync(join(home, ".claude"))).toBe(false);
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });

  it("executes built relay.mjs install --dry-run directly under node", () => {
    const home = makeTempHome();
    try {
      const opts = parseRelayInstallArgs([
        "--endpoint",
        "https://gw.example.test",
        "--harness",
        "claude-code",
        "--harness=codex",
        "--proxy",
        "--no-activate",
        "--dry-run",
      ]);
      expect(opts.harnesses).toEqual(["claude-code", "codex"]);
      expect(opts.proxy).toBe(true);

      const proc = spawnSync(
        "node",
        [
          RELAY_DIST,
          "install",
          "--endpoint",
          "https://gw.example.test",
          "--harness",
          "claude-code",
          "--proxy",
          "--no-activate",
          "--dry-run",
        ],
        {
          env: { HOME: home, PATH: process.env["PATH"] ?? "/usr/bin:/bin" },
          encoding: "utf8",
          timeout: 10_000,
        },
      );
      expect(proc.status).toBe(0);
      const parsed = JSON.parse(proc.stdout) as Record<string, unknown>;
      expect(parsed["dry_run"]).toBe(true);
      expect(parsed["mode"]).toBe("gateway");
      expect(parsed["harnesses_configured"]).toEqual(["claude-code"]);
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });

  it("stops [otel] updates before following [[array]] TOML tables", () => {
    const before = [
      "[otel]",
      'environment = "dev"',
      "",
      "[[skills.config]]",
      'name = "demo"',
      "",
      "[[skills.config]]",
      'name = "second"',
      "",
    ].join("\n");
    const after = updateTomlSection(before, "otel", {
      exporter: { "otlp-http": { endpoint: "http://127.0.0.1:4319/v1/logs" } },
    });
    const exporterPos = after.indexOf("exporter =");
    const skillsPos = after.indexOf("[[skills.config]]");
    expect(exporterPos).toBeGreaterThan(after.indexOf("[otel]"));
    expect(exporterPos).toBeLessThan(skillsPos);
  });

  it("logRelayError records sanitized error code and message instead of opaque Error", () => {
    const home = makeTempHome();
    try {
      const cfg = loadRelayConfig({
        home,
        env: { AGENT_INTROSPECTION_RELAY_STATE_DIR: join(home, "state") },
        configPath: join(home, "missing.toml"),
      });
      const err = Object.assign(
        new Error(
          "session_id is required\n/Users/alice/work ghp_d9Mp2qR7vN4bL8zW1cFhJ3tLyN0aD8xQ5mR2",
        ),
        { code: "EINVAL" },
      );
      logRelayError(cfg, "hook:claude-code:PreToolUse", err);
      const line = readFileSync(join(cfg.stateDir, "relay.log"), "utf8").trim();
      expect(line).toContain("hook:claude-code:PreToolUse");
      expect(line).toContain("Error[EINVAL]: session_id is required");
      expect(line).not.toContain("\n");
      expect(line).not.toContain("/Users/alice");
      expect(line).not.toContain("ghp_");
      expect(formatSafeRelayError(new Error("session_id is required"))).toBe(
        "Error: session_id is required",
      );
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });
});
