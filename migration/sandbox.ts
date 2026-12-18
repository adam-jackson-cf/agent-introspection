/**
 * Deterministic isolated sandbox world for differential CLI testing.
 *
 * Pure Node >=18 stdlib (`node:*` only): creates fresh fake `$HOME`, synthetic
 * git repository, sanitized environment (stripping `GIT_*`), and filesystem
 * snapshot diffing so oracle and candidate CLIs run in identical worlds.
 */

import { execFileSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, join, relative } from "node:path";

export interface SandboxWorld {
  readonly rootDir: string;
  readonly homeDir: string;
  readonly reposRoot: string;
  readonly repoDir: string;
  readonly traceFile: string;
  readonly configPath: string;
  readonly env: Record<string, string>;
  cleanup(): void;
}

const FIXED_GIT_DATE = "2026-06-15T12:00:00Z";

const ALLOWED_HOST_ENV_KEYS: ReadonlySet<string> = new Set([
  "PATH",
  "LANG",
  "LC_ALL",
  "TERM",
  "TMPDIR",
  "USER",
  "LOGNAME",
  "SHELL",
  "VIRTUAL_ENV",
]);

export function sanitizedEnv(
  homeDir: string,
  configPath: string,
  extra?: Readonly<Record<string, string>>,
): Record<string, string> {
  const env: Record<string, string> = {};
  for (const key of ALLOWED_HOST_ENV_KEYS) {
    const value = process.env[key];
    if (value !== undefined) env[key] = value;
  }
  env["HOME"] = homeDir;
  env["XDG_CONFIG_HOME"] = join(homeDir, ".config");
  env["XDG_DATA_HOME"] = join(homeDir, ".local", "share");
  env["XDG_STATE_HOME"] = join(homeDir, ".local", "state");
  env["AGENT_INTROSPECTION_CONFIG"] = configPath;
  if (extra) {
    for (const [key, value] of Object.entries(extra)) {
      env[key] = value;
    }
  }
  return env;
}

function runGit(
  cwd: string,
  args: readonly string[],
  env: Record<string, string>,
): void {
  execFileSync("git", [...args], {
    cwd,
    env: {
      ...env,
      GIT_AUTHOR_NAME: "Fixture Author",
      GIT_AUTHOR_EMAIL: "fixture@example.com",
      GIT_COMMITTER_NAME: "Fixture Author",
      GIT_COMMITTER_EMAIL: "fixture@example.com",
      GIT_AUTHOR_DATE: FIXED_GIT_DATE,
      GIT_COMMITTER_DATE: FIXED_GIT_DATE,
    },
    stdio: "pipe",
  });
}

function seedSyntheticRepo(repoDir: string, env: Record<string, string>): void {
  mkdirSync(join(repoDir, "src"), { recursive: true });
  mkdirSync(join(repoDir, "tests"), { recursive: true });
  runGit(repoDir, ["init", "-b", "main"], env);
  writeFileSync(
    join(repoDir, "AGENTS.md"),
    "# Demo Repo Rules\n- Always run unit tests before committing changes.\n",
    "utf8",
  );
  writeFileSync(
    join(repoDir, "src", "app.py"),
    "def add(a: int, b: int) -> int:\n    return a + b\n",
    "utf8",
  );
  writeFileSync(
    join(repoDir, "tests", "test_app.py"),
    "from src.app import add\n\ndef test_add() -> None:\n    assert add(1, 2) == 3\n",
    "utf8",
  );
  runGit(repoDir, ["add", "."], env);
  runGit(repoDir, ["commit", "-m", "feat: initial fixture repo"], env);
}

function seedTraceFile(tracePath: string, repoDir: string): void {
  const lines = [
    {
      type: "user",
      sessionId: "sess-diff-001",
      cwd: repoDir,
      version: "2.1.100",
      timestamp: "2026-06-15T12:05:00.000Z",
      promptId: "prompt-1",
      message: { role: "user", content: "Run tests in demo repo" },
    },
    {
      type: "assistant",
      sessionId: "sess-diff-001",
      timestamp: "2026-06-15T12:05:04.000Z",
      message: {
        id: "msg-1",
        model: "claude-opus-4-6",
        stop_reason: "end_turn",
        usage: { input_tokens: 100, output_tokens: 40 },
        content: [{ type: "text", text: "Tests look good." }],
      },
    },
  ];
  writeFileSync(
    tracePath,
    `${lines.map((line) => JSON.stringify(line)).join("\n")}\n`,
    "utf8",
  );
  const fixedTime = new Date(FIXED_GIT_DATE);
  utimesSync(tracePath, fixedTime, fixedTime);
}

export function createSandboxWorld(clickhouseUrl?: string): SandboxWorld {
  const rootDir = mkdtempSync(join(tmpdir(), "ai-oracle-diff-"));
  const homeDir = join(rootDir, "home");
  const reposRoot = join(rootDir, "repos");
  const repoDir = join(reposRoot, "demo-repo");
  const configDir = join(homeDir, ".config", "agent-introspection");
  const configPath = join(configDir, "config.toml");
  const traceFile = join(rootDir, "claude-trace.jsonl");

  mkdirSync(configDir, { recursive: true });
  mkdirSync(repoDir, { recursive: true });

  const chUrl = clickhouseUrl ?? "http://127.0.0.1:8123";
  writeFileSync(
    configPath,
    [
      "[signoz]",
      `clickhouse_url = "${chUrl}"`,
      'clickhouse_user = "default"',
      "",
      "[harnesses]",
      'enabled = ["claude-code", "codex"]',
      "",
    ].join("\n"),
    "utf8",
  );

  const env = sanitizedEnv(homeDir, configPath);
  seedSyntheticRepo(repoDir, env);
  seedTraceFile(traceFile, repoDir);

  return {
    rootDir,
    homeDir,
    reposRoot,
    repoDir,
    traceFile,
    configPath,
    env,
    cleanup(): void {
      rmSync(rootDir, { recursive: true, force: true });
    },
  };
}

export function snapshotTree(
  rootDir: string,
  normalize?: (text: string) => string,
): Record<string, string> {
  const out: Record<string, string> = {};
  const walkDir = (dir: string): void => {
    for (const entry of readdirSync(dir).toSorted()) {
      const full = join(dir, entry);
      const st = statSync(full);
      if (st.isDirectory()) {
        walkDir(full);
      } else if (st.isFile()) {
        const rel = relative(rootDir, full).replaceAll("\\", "/");
        const raw = readFileSync(full, "utf8");
        out[rel] = normalize ? normalize(raw) : raw;
      }
    }
  };
  walkDir(rootDir);
  return out;
}

export function normalizeSandboxText(
  text: string,
  world: SandboxWorld,
): string {
  return text
    .replaceAll(world.homeDir, "<SANDBOX_HOME>")
    .replaceAll(world.rootDir, "<SANDBOX_ROOT>")
    .replaceAll(basename(world.rootDir), "<SANDBOX_DIR>");
}

export function tryParseJsonStdout(
  label: string,
  stdout: string,
  world: SandboxWorld,
):
  | { readonly ok: true; readonly value: unknown }
  | { readonly ok: false; readonly note: string } {
  try {
    return { ok: true, value: JSON.parse(normalizeSandboxText(stdout, world)) };
  } catch (err) {
    return {
      ok: false,
      note: `${label} stdout is not valid JSON: ${String(err)}`,
    };
  }
}

export function parseJsonTreeEntries(
  files: Readonly<Record<string, string>>,
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [rel, raw] of Object.entries(files)) {
    if (rel.endsWith(".json")) {
      try {
        out[rel] = JSON.parse(raw);
        continue;
      } catch {
        // Fall through to raw text comparison for malformed JSON files.
      }
    }
    out[rel] = raw;
  }
  return out;
}
