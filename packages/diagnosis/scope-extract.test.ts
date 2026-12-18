import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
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
  createFixtureWorkspace,
  makeMockChRunner,
  type FixtureWorkspace,
} from "./scope-extract-fixtures";

describe("diagnosis scope/git-extract/extract", () => {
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

  test("extracts repo commits, forgotten siblings, and AE-18 timeline deterministically", () => {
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
    expect(tsGit.project_bucket).toBe("synth-repo");
    expect(tsGit.commits.length).toBeGreaterThan(0);
    expect(tsGit.commits[0]?.forgotten_siblings.length).toBeGreaterThan(0);
    expect(tsAe18[0].length).toBeGreaterThan(0);
    expect(tsAe18[1].length).toBeGreaterThan(0);
    expect(
      extractRepoCommits(fx.repo, "synth-repo", { sessionWindows: windows }),
    ).toEqual(tsGit);
  });

  test("scopeStudy builds deterministic tier manifest with local repo discovery", async () => {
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
    expect(tsManifest.manifest_version).toBe(1);
    const byBucket = Object.fromEntries(
      tsManifest.buckets.map((p) => [p.project_bucket, p]),
    );
    expect(byBucket["synth-repo"]?.tier).toBe("A");
    expect(byBucket["docs-kit"]?.tier).toBe("C");
  });

  test("extract() works offline and with ClickHouse + bridges + Jev candidates", async () => {
    const pinnedNow = 1791453600;
    const tsNoCh = await extract(fx.repo, {
      bucket: "synth-repo",
      since: "2026-10-01",
      until: "2026-10-06",
      deps: { nowFn: () => pinnedNow },
    });
    expect(tsNoCh.project_bucket).toBe("synth-repo");
    expect(tsNoCh.clickhouse_enriched).toBe(false);
    expect(tsNoCh.git.commits.length).toBeGreaterThan(0);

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
