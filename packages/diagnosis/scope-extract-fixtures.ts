/**
 * Deterministic synthetic git repository and ClickHouse mock fixtures for
 * `scope-extract.test.ts` Python-vs-TypeScript parity tests.
 */

import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

export interface FixtureWorkspace {
  readonly root: string;
  readonly repo: string;
  readonly overridesPath: string;
  readonly railsLog: string;
  readonly jevDir: string;
  readonly sessionJsonl: string;
}

export interface MockChSqlMap {
  readonly winRow: string;
  readonly failRows: string;
  readonly taskRow: string;
  readonly captureRow: string;
}

function cleanGitEnv(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (!key.startsWith("GIT_") && value !== undefined) {
      env[key] = value;
    }
  }
  return env;
}

function gitCommit(
  repo: string,
  files: Readonly<Record<string, string>>,
  subject: string,
  isoDate: string,
): void {
  for (const [rel, content] of Object.entries(files)) {
    const abs = join(repo, rel);
    mkdirSync(resolve(abs, ".."), { recursive: true });
    writeFileSync(abs, content, "utf8");
  }
  const env: NodeJS.ProcessEnv = {
    ...cleanGitEnv(),
    GIT_AUTHOR_NAME: "Synthetic Tester",
    GIT_AUTHOR_EMAIL: "tester@example.invalid",
    GIT_COMMITTER_NAME: "Synthetic Tester",
    GIT_COMMITTER_EMAIL: "tester@example.invalid",
    GIT_AUTHOR_DATE: isoDate,
    GIT_COMMITTER_DATE: isoDate,
    GIT_CONFIG_GLOBAL: "/dev/null",
    GIT_CONFIG_NOSYSTEM: "1",
  };
  for (const args of [
    ["add", "-A"],
    ["commit", "-q", "-m", subject],
  ]) {
    const res = spawnSync("git", args, { cwd: repo, env, encoding: "utf8" });
    if (res.status !== 0) {
      throw new Error(`git ${args.join(" ")}: ${res.stderr}`);
    }
  }
}

function createSyntheticRepo(repo: string): void {
  mkdirSync(repo, { recursive: true });
  spawnSync("git", ["init", "-q", "-b", "main"], {
    cwd: repo,
    env: cleanGitEnv(),
  });
  gitCommit(
    repo,
    {
      "AGENTS.md":
        "# Rules\n- Always verify invariants before merging changes.\n```sh\n- ignore fenced bullet rule line\n```\n",
      "pyproject.toml": "[project]\nname = 'synth'\n",
      "src/a.py":
        "# Invariant: keep totals non-negative\ndef add(x, y):\n    return x + y\n",
      "src/b.py": "def mul(x, y):\n    return x * y\n",
      "tests/test_a.py":
        "def test_add():\n    assert add(1, 2) == 3\n    assert add(0, 0) == 0\n",
    },
    "feat: initial python baseline",
    "2026-10-01T10:00:00Z",
  );
  gitCommit(
    repo,
    {
      ".github/workflows/ci.yml": "name: ci\non: [push]\n",
      ".pre-commit-config.yaml": "repos: []\n",
      "src/a.py":
        "# Invariant: keep totals non-negative\n# TODO: handle overflow\ndef add(x, y):\n    if x < 0:\n        return y\n    return x + y  # type: ignore[operator]\n",
      "src/b.py": "def mul(x, y):\n    # Step 1: validate\n    return x * y\n",
    },
    "fix(core): guard negative input at /Users/alice/secret",
    "2026-10-02T10:00:00Z",
  );
  gitCommit(
    repo,
    {
      "src/a.py":
        "# Invariant: keep totals non-negative\ndef add(x, y):\n    if x < 0:\n        return y\n    if y < 0:\n        return x\n    return x + y\n",
      "src/b.py": "def mul(x, y):\n    return x * y + 0\n",
      "src/util.ts":
        "// Preserves UTC ordering across DST\nexport function clamp(n: number): number {\n  // @ts-expect-error legacy\n  return n > 0 ? n : 0;\n}\n",
      "tests/test_a.py":
        "import pytest\n@pytest.mark.skip\ndef test_add():\n    assert add(1, 2) == 3\n",
    },
    "fixup! feat: tweak add and skip test",
    "2026-10-03T10:00:00Z",
  );
  gitCommit(
    repo,
    {
      "src/a.py":
        "# Invariant: keep totals non-negative\ndef add(x, y):\n    return x + y\n",
    },
    'Revert "fix(core): guard negative input"',
    "2026-10-05T10:00:00Z",
  );
}

function writeBridgeFixtures(root: string): {
  readonly railsLog: string;
  readonly jevDir: string;
  readonly sessionJsonl: string;
} {
  const railsLog = join(root, "rails.jsonl");
  const railsRows = [
    {
      ts: "2026-10-02T10:05:00Z",
      project_bucket: "synth-repo",
      session_id: "sess-1",
      rule_id: "R1",
      decision: "allow",
      hook_event: "PreToolUse",
    },
    {
      ts: "2026-10-02T10:06:00Z",
      project_bucket: "other-repo",
      session_id: "sess-2",
      rule_id: "R2",
      decision: "deny",
      hook_event: "PreToolUse",
    },
  ];
  writeFileSync(
    railsLog,
    `${railsRows.map((row) => JSON.stringify(row)).join("\n")}\n`,
    "utf8",
  );
  const jevDir = join(root, "jev");
  mkdirSync(join(jevDir, "guard-a"), { recursive: true });
  writeFileSync(
    join(jevDir, "guard-a", "2026-10-02.jsonl"),
    `${JSON.stringify({ ts: "2026-10-02T10:10:00Z", decision: "allow", score: 0.9, shadow_mode: false })}\n`,
    "utf8",
  );
  const sessionJsonl = join(root, "sess-1.jsonl");
  writeFileSync(
    sessionJsonl,
    `${JSON.stringify({ sessionId: "sess-1", timestamp: "2026-10-02T10:00:00Z", type: "assistant", message: { content: [{ type: "tool_use", name: "Edit", input: { file_path: "src/a.py" } }] } })}\n`,
    "utf8",
  );
  return { railsLog, jevDir, sessionJsonl };
}

export function createFixtureWorkspace(): FixtureWorkspace {
  const root = mkdtempSync(join(tmpdir(), "ai-phase4d-"));
  const repo = join(root, "work", "synth-repo");
  createSyntheticRepo(repo);
  const overridesPath = join(root, "projects.toml");
  writeFileSync(
    overridesPath,
    '[projects."docs-kit"]\nbucket_class = "docs_planning"\ntier = "C"\n[projects."drop-me"]\ntier = "excluded"\nexcluded_reason = "legacy"\n',
    "utf8",
  );
  const bridges = writeBridgeFixtures(root);
  return { root, repo, overridesPath, ...bridges };
}

export function buildMockChSqlMap(repo: string): MockChSqlMap {
  const winRow = JSON.stringify({
    session_id: "sess-1",
    start_ts: "2026-10-02T09:50:00Z",
    end_ts: "2026-10-02T10:15:00Z",
    edited_files: [`${repo}/src/a.py`, `${repo}/src/b.py`],
  });
  const failRows = [
    {
      session_id: "sess-1",
      cursor_ts: "2026-10-02 10:10:00",
      call_id: "c1",
      ts: "2026-10-02T10:10:00Z",
      file_path: `${repo}/src/a.py`,
      action_kind: "verify",
      error_category: "test_failure",
      outcome: "failed",
    },
    {
      session_id: "sess-1",
      cursor_ts: "2026-10-02 10:11:00",
      call_id: "c2",
      ts: "2026-10-02T10:11:00Z",
      file_path: "",
      action_kind: "exec",
      error_category: "build_compile",
      outcome: "failed",
    },
    {
      session_id: "sess-no-edits",
      cursor_ts: "2026-10-02 10:12:00",
      call_id: "c3",
      ts: "2026-10-02T10:12:00Z",
      file_path: "",
      action_kind: "exec",
      error_category: "",
      outcome: "failed",
    },
    {
      session_id: "sess-1",
      cursor_ts: "2026-10-02 10:13:00",
      call_id: "c4",
      ts: "2026-10-02T10:13:00Z",
      file_path: `${repo}/src/a.py`,
      action_kind: "exec",
      error_category: "",
      outcome: "unknown",
    },
  ]
    .map((r) => JSON.stringify(r))
    .join("\n");
  const taskRow = JSON.stringify({
    session_id: "sess-1",
    task_id: "t1",
    cursor_ts: "2026-10-02 09:50:00",
    start_ts: "2026-10-02T09:50:00Z",
    end_ts: "2026-10-02T10:15:00Z",
    harness: "claude-code",
    model: "claude-opus",
    effort: "high",
    compactions: 1,
    corrected_next: 1,
  });
  const captureRow = JSON.stringify({
    row_count: 10,
    first_ts: "2026-10-02T00:00:00Z",
    last_ts: "2026-10-04T00:00:00Z",
  });
  return { winRow, failRows, taskRow, captureRow };
}

export function makeMockChRunner(
  repo: string,
): (sql: string) => Promise<string> {
  const m = buildMockChSqlMap(repo);
  return async (sql: string) => {
    if (sql.includes("AS edited_files")) return `${m.winRow}\n`;
    if (sql.includes("t.outcome != 'succeeded'")) return `${m.failRows}\n`;
    if (sql.includes("task_diagnostics_snapshot")) return `${m.taskRow}\n`;
    if (sql.includes("AS first_ts")) return `${m.captureRow}\n`;
    return "";
  };
}
