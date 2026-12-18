/**
 * Golden fixture parity, unit, and CPython differential tests for
 * `packages/diagnosis/ast-metrics.ts` and `packages/diagnosis/git-cochange.ts`.
 */

import { describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { compareJson, formatDiffs } from "../../migration/compare";
import {
  analyzeSource,
  detectLanguage,
  diffFileSnapshots,
  isTestFile,
} from "./ast-metrics";
import {
  COCHANGE_WINDOW_SECONDS,
  CochangeWindow,
  MAX_COCHANGE_FILES_PER_COMMIT,
  detectForgottenSiblings,
  fetchCochangeHistory,
  parseCochangeHeader,
  parseCochangeLog,
  type CochangeCommit,
  type CochangeEdge,
} from "./git-cochange";

const REPO_ROOT = resolve(import.meta.dir, "..", "..");
const FIXTURE_PATH = join(
  REPO_ROOT,
  "tests/fixtures/migration/ast_and_git.json",
);
const VENV_PYTHON = join(REPO_ROOT, ".venv/bin/python");

interface AstAndGitFixture {
  detect_language: Array<{
    path: string;
    language: string;
    is_test_file: boolean;
  }>;
  snapshots: Array<{
    path: string;
    source: string;
    snapshot: Record<string, unknown>;
  }>;
  diff_deltas: Array<Record<string, unknown>>;
  forgotten_siblings: {
    touched: string[];
    graph: Record<string, Array<[string, number, number]>>;
    expected: Array<Record<string, unknown>>;
  };
}

const fixture = JSON.parse(
  readFileSync(FIXTURE_PATH, "utf8"),
) as AstAndGitFixture;

function assertZeroDiff(exp: unknown, act: unknown, label: string): void {
  const res = compareJson(exp, act, { suite: label });
  if (!res.matched)
    throw new Error(`${label} mismatch:\n${formatDiffs(res.diffs)}`);
}

function runPythonAnalyzeBatch(
  cases: readonly { readonly path: string; readonly source: string }[],
): Array<Record<string, unknown>> {
  const py = existsSync(VENV_PYTHON) ? VENV_PYTHON : "python3";
  const script =
    "import json, sys\nfrom dataclasses import asdict\nfrom agent_introspection.diagnosis.ast_metrics import analyze_source\n" +
    "json.dump([asdict(analyze_source(it['path'], it['source'])) for it in json.load(sys.stdin)], sys.stdout)\n";
  const proc = spawnSync(py, ["-c", script], {
    cwd: REPO_ROOT,
    input: JSON.stringify(cases),
    encoding: "utf8",
    maxBuffer: 32 * 1024 * 1024,
  });
  if (proc.status !== 0)
    throw new Error(`Python helper failed: ${proc.stderr}`);
  return JSON.parse(proc.stdout) as Array<Record<string, unknown>>;
}

describe("ast_and_git.json golden fixture parity", () => {
  test("detect_language and is_test_file match all 18 paths plus test cases", () => {
    const actual = fixture.detect_language.map((e) => ({
      path: e.path,
      language: detectLanguage(e.path),
      is_test_file: isTestFile(e.path),
    }));
    assertZeroDiff(fixture.detect_language, actual, "detect_language");
    const checks: ReadonlyArray<readonly [string, boolean]> = [
      ["tests/unit/helper.py", true],
      ["pkg/parser_test.py", true],
      ["web/pipeline.deferred.ts", true],
      ["web/__tests__/helper.ts", true],
      ["pkg/worker_test.go", true],
      ["docs/test_plan.md", false],
    ];
    for (const [p, exp] of checks) expect(isTestFile(p)).toBe(exp);
  });

  test("analyzeSource matches all 8 language snapshots with 0 diffs", () => {
    for (const it of fixture.snapshots) {
      assertZeroDiff(it.snapshot, analyzeSource(it.path, it.source), it.path);
    }
  });

  test("diffFileSnapshots matches fixture diff_deltas with 0 diffs", () => {
    const before = analyzeSource(
      "src/app.py",
      "def compute(x: int) -> int:\n    return x\n",
    );
    const first = fixture.snapshots[0];
    if (!first) throw new Error("Missing first snapshot");
    const after = analyzeSource(first.path, first.source);
    assertZeroDiff(
      fixture.diff_deltas,
      diffFileSnapshots(before, after),
      "diff_deltas",
    );
  });

  test("detectForgottenSiblings matches fixture with 0 diffs", () => {
    const fg = fixture.forgotten_siblings;
    const graph: Record<string, readonly CochangeEdge[]> = fg.graph;
    assertZeroDiff(
      fg.expected,
      detectForgottenSiblings(fg.touched, graph),
      "siblings",
    );
  });
});

describe("git_cochange window and history", () => {
  test("parses log, skips oversized commits, evicts after 90d, fetches history", () => {
    expect(parseCochangeHeader("__COMMIT__abc\x1f123")).toEqual(["abc", 123]);
    expect(parseCochangeHeader("__COMMIT__bad")).toBeNull();
    expect(parseCochangeHeader("__COMMIT__abc\x1fnotint")).toBeNull();

    const raw =
      "__COMMIT__sha3\x1f300\n\na.py\nb.py\n__COMMIT__sha2\x1f200\n\n./a.py\nb.py\n__COMMIT__sha1\x1f100\n\na.py\nb.py\n";
    const parsed = parseCochangeLog(raw).toReversed();
    expect(parsed.map((c) => [c.sha, c.commit_ts, c.files])).toEqual([
      ["sha1", 100, ["a.py", "b.py"]],
      ["sha2", 200, ["a.py", "b.py"]],
      ["sha3", 300, ["a.py", "b.py"]],
    ]);

    const hdrs = [{ commit_epoch: 300 }];
    expect(
      fetchCochangeHistory("/r", hdrs, () => ({ returncode: 0, stdout: raw })),
    ).toEqual(parsed);
    expect(
      fetchCochangeHistory("/r", hdrs, () => ({ returncode: 1, stdout: "" })),
    ).toEqual([]);

    const bigFiles = Array.from(
      { length: MAX_COCHANGE_FILES_PER_COMMIT + 1 },
      (_, i) => `f${i}.py`,
    );
    const expTs = 300 + COCHANGE_WINDOW_SECONDS + 1;
    const extra: CochangeCommit[] = [
      { sha: "sha_big", commit_ts: 350, files: bigFiles },
      { sha: "sha4", commit_ts: 400, files: ["a.py"] },
      { sha: "sha5", commit_ts: expTs, files: ["a.py"] },
    ];
    const win = new CochangeWindow([...parsed, ...extra]);
    win.advanceBefore("sha1", 100);
    expect(win.buildGraph()).toEqual({});
    win.advanceBefore("sha4", 400);
    expect(win.buildGraph()["a.py"]).toEqual([["b.py", 1, 3]]);
    expect(win.buildGraph()["f0.py"]).toBeUndefined();
    win.advanceBefore("sha5", expTs);
    expect(win.buildGraph()).toEqual({});
    win.advanceThrough("sha5", expTs);
    expect(win.buildGraph()).toEqual({});
  });

  test("deduplicates forgotten siblings keeping highest confidence", () => {
    const graph: Record<string, readonly CochangeEdge[]> = {
      "src/app.py": [
        ["tests/test_app.py", 0.85, 6],
        ["docs/app.md", 0.6, 4],
      ],
      "src/util.py": [["tests/test_app.py", 0.7, 4]],
    };
    const res = detectForgottenSiblings(["src/app.py", "src/util.py"], graph);
    expect(
      res.map((r) => [r.file_path, r.omitted_sibling, r.confidence, r.support]),
    ).toEqual([
      ["src/app.py", "tests/test_app.py", 0.85, 6],
      ["src/app.py", "docs/app.md", 0.6, 4],
    ]);
    const allTouched = ["src/app.py", "tests/test_app.py", "docs/app.md"];
    expect(detectForgottenSiblings(allTouched, graph)).toEqual([]);
  });
});

const SYNTHETIC_CASES: ReadonlyArray<readonly [string, string]> = [
  [
    "src/complex.py",
    'import os\nfrom typing import Any, cast\n__all__ = ["compute", "Proc"]\n' +
      'def compute(items: list[Any], limit: int, flag: bool = False) -> int:\n    """Doc."""\n' +
      "    total = 0\n    if limit > 0 and flag and len(items) > 0:\n        for item in items:\n" +
      "            if item > 10:\n                total += cast(int, item)  # type: ignore[arg-type]\n" +
      "            elif item < 0:\n                total -= 1\n            else:\n                total += 1\n" +
      "        else:\n            total += 0\n    try:\n        return total if total > 0 else 0\n" +
      "    except ValueError:\n        pass\n    return 0\n@dataclass\nclass Proc:\n    @cache\n" +
      "    async def run(self, v: int, /, extra: int = 0, *, kw: bool = True, **opts: Any) -> int:\n" +
      "        def inner(z: int) -> int:\n            return z if z > 0 else -z\n" +
      "        fn = lambda a: a if a > 0 else 0\n        vals = [x for x in range(v) if x > 0 if x < 10]\n" +
      "        async with ctx() as c:\n            try:\n                match v:\n" +
      "                    case 0 | 1:\n                        return fn(inner(0))\n" +
      "                    case _ if extra > 0:\n                        return extra\n" +
      "                    case _:\n                        return len(vals)  # noqa: RET504\n" +
      "            except* RuntimeError:\n                ...\n            finally:\n                pass\n" +
      "        return -1\n    def _priv(self) -> None:\n        match = 1\n        return None\n",
  ],
  [
    "tests/test_suite.py",
    "import asyncio, time\nfrom unittest import TestCase as Case\nfrom unittest.mock import MagicMock, patch\n" +
      "import pytest\nfrom pkg.core import _internal, public_api\n" +
      "pytestmark = [pytest.mark.xfail, pytest.mark.skipif(True, reason='x')]\n" +
      '@pytest.fixture\ndef client(tmp_path, monkeypatch):\n    monkeypatch.setenv("M", "1")\n    return tmp_path\n' +
      '@pytest.mark.usefixtures("client")\ndef test_mix(monkeypatch, tmp_path):\n' +
      '    monkeypatch.setattr("pkg.FLAG", True)\n    m = MagicMock()\n    time.sleep(0.01)\n' +
      "    if m:\n        for i in range(2):\n            assert _internal(i) == i\n" +
      "    with pytest.raises(ValueError):\n        public_api(-1)\n" +
      '@pytest.mark.skip(reason="flaky")\ndef test_zero():\n    asyncio.sleep(0)\n' +
      "@pytest.mark.xfail\nclass WidgetTests(Case):\n    def testAlpha(self):\n        self.assertListEqual([1], [1])\n",
  ],
  [
    "src/edges.py",
    "from . import helper\nfrom ..pkg.mod import (a as b, c,)\n" +
      "def ops(x, y, z):\n    a = (x and y) and z or (x and z)\n" +
      "    b = {k: v for k, v in items if k > 0}\n    c = (n for n in range(10) if n % 2 == 0)\n" +
      "    with (open('a') as f1, open('b') as f2):\n        while x > 0:\n            x -= 1\n" +
      "        else:\n            pass\n    s = rf'\\{{\\{x or y}\\}}'\n    return a, b, c, s\n",
  ],
  ["src/broken1.py", "def bad(:\n    pass  # type: ignore\n"],
  ["src/broken2.py", "def score(x:\n    return x\n"],
  ["src/broken3.py", "@orphan\nx = 1\n"],
  [
    "web/router.ts",
    'import { readFile } from "node:fs";\nimport path from "node:path";\nconst OPEN = /\\{/;\n' +
      "export abstract class Router\n  extends Base\n{\n" +
      "  handle(req: any, opts: { limit: number }): { ok: boolean } {\n" +
      "    if (req && opts.limit > 0) {\n      for (let i = 0; i < opts.limit; i++) {\n" +
      "        if (i === 1) return { ok: Boolean(path.basename(req as any)) };\n      }\n    }\n" +
      "    try { return readFile ? { ok: true } : { ok: false }; } catch (err) {}\n    return { ok: false };\n  }\n}\n" +
      "export const identity = <T,>(v: T): T => (v ? v : v);\n" +
      "export const calc = async (\n  a: number,\n  b: number,\n): Promise<number> => {\n  // @ts-ignore\n  return a + b;\n};\n",
  ],
  [
    "web/__tests__/router.test.ts",
    'import { describe, it, expect, vi, beforeEach } from "vitest";\nimport { _internalReset, calc } from "./router";\n' +
      'describe("r", () => {\n  beforeEach(() => { _internalReset(); });\n  test.todo("pending");\n' +
      "  test.each([[1, 2]])('adds', (a, b) => { expect(a + 1).toBe(b); });\n" +
      '  it("c", () => { const f = vi.fn(); vi.spyOn(console, "log"); if (f) { expect(calc(1, 2)).toBe(3); } });\n' +
      '  it.skip("empty", () => { setTimeout(() => {}, 10); });\n});\n',
  ],
  [
    "pkg/worker.go",
    'package worker\nimport (\n\t"context"\n\t"errors"\n)\ntype Engine struct { name string }\n' +
      "//nolint:cyclop\nfunc (e *Engine) Run(\n\tctx context.Context,\n\ta, b int,\n) error {\n" +
      '\tfor _, v := range []int{a, b} {\n\t\tif v > 0 && a != b { if v > 10 { return errors.New("big") } }\n\t}\n' +
      "\t_ = helper(ctx)\n\treturn nil\n}\n" +
      'func helper(v interface{}) map[string]interface{} {\n\tval, _ := parse(v)\n\tif val == 0 { return nil }\n\treturn map[string]interface{}{"v": val}\n}\n',
  ],
  [
    "pkg/worker_test.go",
    'package worker\nimport (\n\t"testing"\n\t"time"\n)\n' +
      'func TestRun(t *testing.T) { t.Helper(); m := NewMockClient(); if m != nil { t.Errorf("bad") } }\n' +
      'func TestSkip(t *testing.T) { t.Skip("p"); time.Sleep(10) }\n',
  ],
  ["scripts/run.sh", "# comment\nsetup() {\n  echo hi\n}\n"],
  ["sql/views.sql", "-- hdr\nCREATE OR REPLACE VIEW v AS\nSELECT 1;\n"],
  ["docs/guide.md", "# Title\n\nBody.\n## Details\n"],
];

describe("differential parity vs CPython ast_metrics.py", () => {
  test("matches CPython on synthetic edge cases and real repository Python files", () => {
    const repoPaths = [
      "src/agent_introspection/diagnosis/git_cochange.py",
      "src/agent_introspection/diagnosis/ast_metrics.py",
      "tests/diagnosis/test_ast_metrics.py",
      "tests/checks/test_formal_specs.py",
    ];
    const allCases = [
      ...SYNTHETIC_CASES.map(([path, source]) => ({ path, source })),
      ...repoPaths.map((p) => ({
        path: p,
        source: readFileSync(join(REPO_ROOT, p), "utf8"),
      })),
    ];
    const pyResults = runPythonAnalyzeBatch(allCases);
    expect(pyResults.length).toBe(allCases.length);
    for (let i = 0; i < allCases.length; i += 1) {
      const it = allCases[i];
      if (it)
        assertZeroDiff(
          pyResults[i],
          analyzeSource(it.path, it.source),
          it.path,
        );
    }
  });

  test("diffFileSnapshots handles created, modified, deleted, parse_error, and decorators", () => {
    const v1 = analyzeSource("src/api.py", "def handler():\n    return 1\n");
    const v2 = analyzeSource(
      "src/api.py",
      "@route\ndef handler():\n    return 1\n",
    );
    const bad = analyzeSource("src/api.py", "def handler(:\n    return 1\n");
    const kinds = (a: typeof v1 | null, b: typeof v1 | null): string[] =>
      diffFileSnapshots(a, b).map((d) => d.change_type);
    expect(kinds(v1, v2)).toEqual(["modified"]);
    expect(kinds(null, v1)).toEqual(["created"]);
    expect(kinds(v1, null)).toEqual(["deleted"]);
    expect(kinds(v1, bad)).toEqual([]);
    expect(kinds(bad, v2)).toEqual([]);
    expect(kinds(null, null)).toEqual([]);
  });
});
