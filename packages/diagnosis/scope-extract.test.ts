import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { extract } from "./extract";
import {
  canonicalizeIsoBound,
  normalizeExtractTelemetry,
  repoPathPrefixes,
  resolveTimeBounds,
} from "./extract-bridges";
import { scopeStudy } from "./extract-sources";
import {
  classifyComments,
  classifyCommitKind,
  extractRepoCommits,
  matchCommitToSession,
} from "./git-extract";
import {
  classifyTier,
  discoverLocalRepo,
  extractAe18Timeline,
  loadProjectOverrides,
} from "./scope";
import {
  buildMockChSqlMap,
  createFixtureWorkspace,
  makeMockChRunner,
  type FixtureWorkspace,
} from "./scope-extract-fixtures";

const WORKSPACE_ROOT = resolve(import.meta.dir, "../..");
const PY_BIN = join(WORKSPACE_ROOT, ".venv/bin/python");

function runPythonJson(code: string, payload: unknown): unknown {
  const res = spawnSync(PY_BIN, ["-c", code], {
    cwd: WORKSPACE_ROOT,
    input: JSON.stringify(payload),
    encoding: "utf8",
    maxBuffer: 32 * 1024 * 1024,
  });
  if (res.status !== 0) {
    throw new Error(`Python failed (${res.status}): ${res.stderr}`);
  }
  return JSON.parse(res.stdout);
}

describe("diagnosis scope/git-extract/extract parity", () => {
  let fx: FixtureWorkspace;
  beforeAll(() => {
    fx = createFixtureWorkspace();
  });
  afterAll(() => {
    rmSync(fx.root, { recursive: true, force: true });
  });

  test("classifyComments covers all 4 subtypes across languages", () => {
    expect(
      classifyComments(
        [
          "x = 'not # comment'",
          "# Invariant: lock held",
          "# TODO: optimize",
          "y = 1  # type: ignore[arg-type]",
          "# Step 1: validate",
        ],
        "python",
      ),
    ).toEqual({
      doc_or_explanatory: 1,
      todo_fixme_hack: 1,
      suppression_bypass: 1,
      narration_boilerplate: 1,
    });
    expect(
      classifyComments(
        [
          "const u = 'https://a.com//b';",
          "// @ts-expect-error legacy",
          "// FIXME: narrow union",
          "// Helper function for formatting",
          "/* Preserves UTC ordering */",
        ],
        "typescript",
      ),
    ).toEqual({
      doc_or_explanatory: 1,
      todo_fixme_hack: 1,
      suppression_bypass: 1,
      narration_boilerplate: 1,
    });
    expect(
      classifyComments(["//nolint:errcheck", "// HACK: bridge"], "go"),
    ).toEqual({
      doc_or_explanatory: 0,
      todo_fixme_hack: 1,
      suppression_bypass: 1,
      narration_boilerplate: 0,
    });
    expect(
      classifyComments(["-- Retention window", "-- TODO: partition"], "sql"),
    ).toEqual({
      doc_or_explanatory: 1,
      todo_fixme_hack: 1,
      suppression_bypass: 0,
      narration_boilerplate: 0,
    });
    expect(
      classifyComments(["<!-- TODO: expand -->", "# Heading"], "markdown"),
    ).toEqual({
      doc_or_explanatory: 0,
      todo_fixme_hack: 1,
      suppression_bypass: 0,
      narration_boilerplate: 0,
    });
  });

  test("classifyCommitKind and matchCommitToSession", () => {
    expect(classifyCommitKind('Revert "feat: x"')).toBe("revert");
    expect(classifyCommitKind("fixup! feat: x")).toBe("fixup");
    expect(classifyCommitKind("squash! feat: x")).toBe("fixup");
    expect(classifyCommitKind("amend! feat: x")).toBe("fixup");
    expect(classifyCommitKind("fix(ast)!: guard")).toBe("fix");
    expect(classifyCommitKind("feat: add")).toBe("regular");
    const [sid, mode] = matchCommitToSession(
      "2026-10-02T10:00:00Z",
      ["src/a.py"],
      [
        {
          session_id: "s1",
          start_ts: "2026-10-02T09:50:00Z",
          end_ts: "2026-10-02T10:05:00Z",
          edited_files: ["/repo/src/a.py"],
        },
      ],
    );
    expect([sid, mode]).toEqual(["s1", "agent_matched"]);
  });

  test("time bounds, path normalization, TOML overrides, and tiers", () => {
    expect(resolveTimeBounds("2026-10-01", "2026-10-05")).toEqual([
      "2026-10-01T00:00:00Z",
      "2026-10-05T23:59:59Z",
    ]);
    expect(() => canonicalizeIsoBound("2026-02-30")).toThrow();
    expect(() => resolveTimeBounds("2026-10-06", "2026-10-05")).toThrow();
    const prefixes = repoPathPrefixes(fx.repo, fx.repo);
    const [wins, evs] = normalizeExtractTelemetry(
      [{ session_id: "s1", edited_files: [`${fx.repo}/src/a.py`, "../out"] }],
      [{ file_path: `${fx.repo}/src/a.py`, event_kind: "tool_failure" }],
      prefixes,
    );
    expect(wins[0]?.["edited_files"]).toEqual(["src/a.py"]);
    expect(evs[0]?.["file_path"]).toBe("src/a.py");
    const overrides = loadProjectOverrides(fx.overridesPath);
    expect(overrides["docs-kit"]?.tier).toBe("C");
    const arrayToml = join(fx.root, "array.toml");
    writeFileSync(
      arrayToml,
      '[[project]]\nbucket = "docs-kit"\nbucket_class = "docs_planning"\ntier = "C"\n',
      "utf8",
    );
    expect(loadProjectOverrides(arrayToml)["docs-kit"]?.tier).toBe("C");
    const [found, hasVcs] = discoverLocalRepo(
      "synth-repo",
      [fx.root],
      overrides,
    );
    expect(hasVcs).toBe(true);
    expect(found).not.toBeNull();
    expect(classifyTier("synth-repo", "code_repo", true, null)).toEqual([
      "A",
      null,
    ]);
    expect(
      classifyTier("drop-me", "code_repo", true, overrides["drop-me"]!),
    ).toEqual(["excluded", "legacy"]);
  });

  test("0-diff parity: git_extract & AE-18 timeline vs Python", () => {
    const windows = [
      {
        session_id: "sess-1",
        start_ts: "2026-10-02T09:50:00Z",
        end_ts: "2026-10-02T10:15:00Z",
        edited_files: ["src/a.py", "src/b.py"],
      },
    ];
    const tsGit = extractRepoCommits(fx.repo, "synth-repo", {
      sessionWindows: windows,
    });
    const tsAe18 = extractAe18Timeline(fx.repo, {
      projectBucket: "synth-repo",
    });
    const pyOut = runPythonJson(
      `import json, sys
from pathlib import Path
from agent_introspection.diagnosis import git_extract, scope_baseline
p = json.loads(sys.stdin.read())
g = git_extract.extract_repo_commits(Path(p["repo"]), "synth-repo", session_windows=p["windows"])
snaps, cps = scope_baseline.extract_ae18_timeline(Path(p["repo"]), project_bucket="synth-repo")
print(json.dumps({"git": g, "ae18": [[s.to_dict() for s in snaps], [c.to_dict() for c in cps]]}))`,
      { repo: fx.repo, windows },
    ) as { readonly git: unknown; readonly ae18: unknown };
    expect(tsGit).toEqual(pyOut.git as typeof tsGit);
    expect(tsGit.commits[0]?.forgotten_siblings.length).toBeGreaterThan(0);
    expect([tsAe18[0], tsAe18[1]] as unknown).toEqual(pyOut.ae18);
  });

  test("0-diff parity: scopeStudy vs Python", async () => {
    const invRows = [
      {
        project_bucket: "synth-repo",
        bucket_class: "code_repo",
        tasks: 12,
        source_edit_tasks: 8,
        verify_calls: 4,
        cost_usd: 1.23456,
        harnesses: ["codex", "claude-code"],
        min_date: "2026-10-01",
        max_date: "2026-10-05",
      },
      {
        project_bucket: "docs-kit",
        bucket_class: "code_repo",
        tasks: 3,
        source_edit_tasks: 0,
        verify_calls: 0,
        cost_usd: 0.12,
        harnesses: ["claude-code"],
        min_date: "2026-10-02",
        max_date: "2026-10-03",
      },
    ]
      .map((r) => JSON.stringify(r))
      .join("\n");
    const tsManifest = await scopeStudy(async () => `${invRows}\n`, {
      searchRoots: [fx.root],
      overridesPath: fx.overridesPath,
    });
    const pyManifest = runPythonJson(
      `import json, sys
from pathlib import Path
from agent_introspection.diagnosis import extract_sources
p = json.loads(sys.stdin.read())
out = extract_sources.scope_study(lambda _sql: p["inv"] + "\\n", search_roots=[Path(p["root"])], overrides_path=Path(p["ov"]))
print(json.dumps(out))`,
      { inv: invRows, root: fx.root, ov: fx.overridesPath },
    ) as Record<string, unknown>;
    expect({ ...tsManifest, generated_at: "PINNED" }).toEqual({
      ...pyManifest,
      generated_at: "PINNED",
    } as typeof tsManifest);
  });

  test("0-diff parity: extract() without ClickHouse and with ClickHouse + bridges", async () => {
    const pinnedNow = 1791453600;
    const tsNoCh = await extract(fx.repo, {
      bucket: "synth-repo",
      since: "2026-10-01",
      until: "2026-10-06",
      deps: { nowFn: () => pinnedNow },
    });
    const pyNoCh = runPythonJson(
      `import json, sys
from pathlib import Path
from agent_introspection.diagnosis import extract, extract_sources
p = json.loads(sys.stdin.read())
out = extract.extract(Path(p["repo"]), bucket="synth-repo", since="2026-10-01", until="2026-10-06", deps=extract_sources.ExtractDeps(now_fn=lambda: p["now"]))
print(json.dumps(out))`,
      { repo: fx.repo, now: pinnedNow },
    );
    expect(tsNoCh).toEqual(pyNoCh as typeof tsNoCh);

    const tsFull = await extract(fx.repo, {
      bucket: "synth-repo",
      since: "2026-10-01",
      until: "2026-10-06",
      run: makeMockChRunner(fx.repo),
      agentRailsLogs: [fx.railsLog],
      jevAuditDir: fx.jevDir,
      sessionJsonls: [fx.sessionJsonl],
      includeGh: true,
      deps: { nowFn: () => pinnedNow },
    });
    const pyFull = runPythonJson(
      `import json, sys
from pathlib import Path
from agent_introspection.diagnosis import extract, extract_sources
p = json.loads(sys.stdin.read())
m = p["m"]
def mock_run(sql):
    if "AS edited_files" in sql: return m["winRow"] + "\\n"
    if "t.outcome != 'succeeded'" in sql: return m["failRows"] + "\\n"
    if "task_diagnostics_snapshot" in sql: return m["taskRow"] + "\\n"
    if "AS first_ts" in sql: return m["captureRow"] + "\\n"
    return ""
out = extract.extract(Path(p["repo"]), bucket="synth-repo", since="2026-10-01", until="2026-10-06", run=mock_run, agent_rails_logs=[Path(p["rails"])], jev_audit_dir=Path(p["jev"]), session_jsonls=[Path(p["sess"])], include_gh=True, deps=extract_sources.ExtractDeps(now_fn=lambda: p["now"]))
print(json.dumps(out))`,
      {
        repo: fx.repo,
        rails: fx.railsLog,
        jev: fx.jevDir,
        sess: fx.sessionJsonl,
        now: pinnedNow,
        m: buildMockChSqlMap(fx.repo),
      },
    );
    expect(tsFull).toEqual(pyFull as typeof tsFull);
    expect(tsFull.clickhouse_enriched).toBe(true);
    expect(tsFull.bridges.agent_rails?.event_count).toBe(1);
    expect(tsFull.bridges.gh_pr?.status).toBe("missing_gh_repo");
    expect(
      tsFull.jev_candidates.test_assertion_weakened?.length,
    ).toBeGreaterThan(0);
    expect(tsFull.jev_candidates.rule_mechanizable?.length).toBeGreaterThan(0);
    expect(tsFull.jev_candidates.comment_value?.length).toBeGreaterThan(0);
  });
});
