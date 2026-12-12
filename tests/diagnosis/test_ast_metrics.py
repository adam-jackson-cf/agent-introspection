from __future__ import annotations

import json

import pytest

from agent_introspection.diagnosis import theme_runner
from agent_introspection.diagnosis.ast_metrics import (
    SymbolMetrics,
    analyze_source,
    detect_language,
    diff_file_snapshots,
    is_test_file,
)
from agent_introspection.diagnosis.git_extract import _build_test_delta


@pytest.mark.parametrize(
    ("path", "expected"),
    [
        ("src/app.py", "python"),
        ("stubs/mod.pyi", "python"),
        ("web/index.ts", "typescript"),
        ("web/App.tsx", "typescript"),
        ("web/util.mts", "typescript"),
        ("web/legacy.js", "javascript"),
        ("web/view.jsx", "javascript"),
        ("cmd/server.go", "go"),
        ("scripts/build.sh", "shell"),
        ("migrations/001.sql", "sql"),
        ("docs/README.md", "markdown"),
        ("assets/logo.png", "unknown"),
    ],
)
def test_detect_language(path: str, expected: str) -> None:
    assert detect_language(path) == expected


@pytest.mark.parametrize(
    ("path", "expected"),
    [
        ("tests/unit/helper.py", True),
        ("pkg/test_parser.py", True),
        ("pkg/parser_test.py", True),
        ("src/parser.py", False),
        ("web/widget.test.ts", True),
        ("web/widget.test.tsx", True),
        ("web/widget.spec.js", True),
        ("web/__tests__/helper.ts", True),
        ("web/widget.ts", False),
        ("pkg/worker_test.go", True),
        ("pkg/worker.go", False),
        ("docs/test_plan.md", False),
    ],
)
def test_is_test_file(path: str, expected: bool) -> None:
    assert is_test_file(path) is expected


def test_python_prod_golden_metrics() -> None:
    source = """\
import os
from typing import Any, cast

__all__ = ["compute", "Processor"]


def compute(items: list[Any], limit: int, flag: bool = False) -> int:
    # Check nested control flow for cognitive weighting
    total = 0
    if limit > 0 and flag:
        for item in items:
            if item > 10:
                total += cast(int, item)  # type: ignore[arg-type]
            elif item < 0:
                total -= 1
            else:
                total += 1
    try:
        return total if total > 0 else 0
    except ValueError:
        pass
    return 0


class Processor:
    def run(self, value: int) -> int:
        try:
            match value:
                case 0:
                    return 0
                case _:
                    return value  # noqa: RET504
        except RuntimeError:
            ...
        return -1

    def _private(self) -> None:
        return None
"""
    snap = analyze_source("src/compute.py", source)
    assert snap.language == "python"
    assert snap.is_test_file is False
    assert snap.parse_error is False
    assert snap.import_fanout == 2
    assert snap.export_count == 2
    assert snap.type_escapes == 4  # Any + cast + type: ignore + noqa
    assert snap.swallowed_catches == 2  # pass + Ellipsis

    by_name = {sym.qualified_name: sym for sym in snap.symbols}
    assert set(by_name) == {"compute", "Processor", "Processor.run", "Processor._private"}

    compute = by_name["compute"]
    assert compute.kind == "function"
    assert compute.param_count == 3
    assert compute.max_nesting_depth == 3
    assert compute.return_count == 2
    assert compute.type_escapes == 3  # Any + cast + type: ignore
    assert compute.swallowed_catches == 1
    # Cognitive is nesting-weighted: if(1)+and(1)+for(2)+if(3)+elif(1)+else(1)+ternary(2)+except(1)
    assert compute.cyclomatic_complexity == 8
    assert compute.cognitive_complexity == 12
    assert compute.cognitive_complexity > compute.cyclomatic_complexity

    proc = by_name["Processor"]
    assert proc.kind == "class"
    assert proc.method_count == 2
    assert by_name["Processor.run"].param_count == 1  # excludes self
    assert by_name["Processor.run"].swallowed_catches == 1
    assert by_name["Processor._private"].is_exported is False
    assert json.loads(json.dumps(snap.to_dict()))["language"] == "python"


def test_python_parse_error_fallback() -> None:
    snap = analyze_source("src/broken.py", "def bad(:\n    pass  # type: ignore\n")
    assert snap.parse_error is True
    assert snap.sloc == 2
    assert snap.type_escapes == 1
    assert snap.symbols == ()


def test_python_test_quality_golden() -> None:
    source = """\
import asyncio
import time
from unittest.mock import MagicMock, patch
import pytest
from pkg.core import _internal_helper, public_api


@pytest.fixture
def client(tmp_path, monkeypatch):
    monkeypatch.setenv("MODE", "test")
    return tmp_path


@pytest.mark.usefixtures("client")
def test_with_mocks_and_sleep(monkeypatch, tmp_path):
    monkeypatch.setattr("pkg.core.FLAG", True)
    mock_obj = MagicMock()
    time.sleep(0.01)
    if mock_obj:
        for i in range(2):
            assert _internal_helper(i) == i
    with pytest.raises(ValueError):
        public_api(-1)


@pytest.mark.skip(reason="flaky")
def test_zero_assertions():
    asyncio.sleep(0)


@pytest.mark.xfail
def test_with_patch():
    with patch("pkg.core.public_api"):
        assert True
"""
    snap = analyze_source("tests/test_core.py", source)
    assert snap.is_test_file is True
    tq = snap.test_quality
    assert tq is not None
    assert tq.test_count == 3
    assert tq.assertion_count == 3  # 2 assert + 1 pytest.raises
    assert tq.zero_assertion_tests == 1
    assert tq.in_test_control_flow == 2  # if + for
    assert tq.fixture_depth == 3  # 2 params + 1 usefixtures
    assert tq.mock_count == 4  # monkeypatch.setenv + setattr + MagicMock + patch
    assert tq.mock_to_assertion_ratio == round(4 / 3, 4)
    assert tq.private_symbol_imports == 1  # _internal_helper
    assert tq.skip_xfail_count == 2  # skip + xfail
    assert tq.sleep_wait_markers == 2  # time.sleep + asyncio.sleep


def test_typescript_prod_and_test_golden() -> None:
    prod_source = """\
import { readFile } from "node:fs";
import path from "node:path";

export class Router {
  handle(req: any, retries: number): string {
    // String with fake braces: "if (x) { return }}} "
    if (req && retries > 0) {
      for (let i = 0; i < retries; i++) {
        if (i === 1) {
          return path.basename(req as any);
        }
      }
    }
    try {
      return readFile ? "ok" : "no";
    } catch (err) {
    }
    return "fallback";
  }
}

export const transform = (input: string, factor: number): number => {
  // @ts-ignore
  return input.length * factor;
};

export const identity = (x: number): number => x;
"""
    snap = analyze_source("web/router.ts", prod_source)
    assert snap.language == "typescript"
    assert snap.is_test_file is False
    assert snap.import_fanout == 2
    assert snap.export_count == 3
    assert snap.type_escapes == 3  # : any, as any, @ts-ignore
    assert snap.swallowed_catches == 1

    by_name = {sym.qualified_name: sym for sym in snap.symbols}
    assert set(by_name) == {"Router", "Router.handle", "transform", "identity"}
    assert by_name["Router"].method_count == 1
    handle = by_name["Router.handle"]
    assert handle.param_count == 2
    assert handle.max_nesting_depth == 3
    assert handle.cognitive_complexity > handle.cyclomatic_complexity
    assert handle.return_count == 3
    assert handle.swallowed_catches == 1
    assert by_name["transform"].param_count == 2
    assert by_name["transform"].type_escapes == 1
    assert by_name["identity"].param_count == 1

    test_source = """\
import { describe, it, expect, vi, beforeEach } from "vitest";
import { _internalReset, transform } from "./router";

describe("router", () => {
  beforeEach(() => {
    _internalReset();
  });

  it("transforms input", () => {
    const fn = vi.fn();
    vi.spyOn(console, "log");
    if (fn) {
      expect(transform("ab", 2)).toBe(4);
    }
  });

  it.skip("empty smoke test", () => {
    setTimeout(() => {}, 10);
  });
});
"""
    ts_test = analyze_source("web/__tests__/router.test.ts", test_source)
    assert ts_test.is_test_file is True
    tq = ts_test.test_quality
    assert tq is not None
    assert tq.test_count == 2
    assert tq.assertion_count == 1
    assert tq.zero_assertion_tests == 1
    assert tq.in_test_control_flow == 1
    assert tq.fixture_depth == 2  # 1 describe + 1 beforeEach
    assert tq.mock_count == 2  # vi.fn + vi.spyOn
    assert tq.mock_to_assertion_ratio == pytest.approx(2.0)
    assert tq.private_symbol_imports == 1
    assert tq.skip_xfail_count == 1
    assert tq.sleep_wait_markers == 1


def test_go_prod_and_test_golden() -> None:
    prod_source = """\
package worker

import (
    "context"
    "errors"
)

type Engine struct {
    name string
}

//nolint:cyclop
func (e *Engine) Run(ctx context.Context, a, b int) error {
    items := []int{a, b}
    for _, v := range items {
        if v > 0 && a != b {
            if v > 10 {
                return errors.New("too big")
            }
        }
    }
    _ = helper(ctx)
    return nil
}

func helper(ctx context.Context) error {
    val, _ := parse(ctx)
    if val == 0 {
        return nil
    }
    return nil
}
"""
    snap = analyze_source("pkg/worker.go", prod_source)
    assert snap.language == "go"
    assert snap.is_test_file is False
    assert snap.import_fanout == 2
    assert snap.export_count == 2  # Engine + Engine.Run
    assert snap.type_escapes == 1  # nolint
    assert snap.swallowed_catches == 2  # `_ = helper(ctx)` and `val, _ := parse(ctx)`; not range!

    by_name = {sym.qualified_name: sym for sym in snap.symbols}
    assert set(by_name) == {"Engine", "Engine.Run", "helper"}
    assert by_name["Engine"].method_count == 1
    run_sym = by_name["Engine.Run"]
    assert run_sym.kind == "method"
    assert run_sym.param_count == 3
    assert run_sym.max_nesting_depth == 3
    assert run_sym.cognitive_complexity > run_sym.cyclomatic_complexity
    assert run_sym.swallowed_catches == 1
    assert by_name["helper"].is_exported is False

    test_source = """\
package worker

import (
    "testing"
    "time"
)

func TestEngineRun(t *testing.T) {
    t.Helper()
    mockClient := NewMockClient()
    if mockClient != nil {
        t.Errorf("unexpected")
    }
}

func TestEngineSkip(t *testing.T) {
    t.Skip("pending")
    time.Sleep(10 * time.Millisecond)
}
"""
    go_test = analyze_source("pkg/worker_test.go", test_source)
    assert go_test.is_test_file is True
    tq = go_test.test_quality
    assert tq is not None
    assert tq.test_count == 2
    assert tq.assertion_count == 1
    assert tq.zero_assertion_tests == 1
    assert tq.in_test_control_flow == 1
    assert tq.fixture_depth == 1
    assert tq.mock_count == 1
    assert tq.mock_to_assertion_ratio == pytest.approx(1.0)
    assert tq.skip_xfail_count == 1
    assert tq.sleep_wait_markers == 1


def test_lightweight_shell_sql_markdown() -> None:
    sh = analyze_source("scripts/run.sh", "# comment\nsetup() {\n  echo hi\n}\n")
    assert sh.language == "shell"
    assert sh.sloc == 3
    assert [s.qualified_name for s in sh.symbols] == ["setup"]

    sql = analyze_source(
        "sql/views.sql",
        "-- header\nCREATE OR REPLACE VIEW daily_metrics AS\nSELECT 1;\n",
    )
    assert sql.language == "sql"
    assert sql.sloc == 2
    assert [s.qualified_name for s in sql.symbols] == ["daily_metrics"]

    md = analyze_source("docs/guide.md", "# Title\n\nBody text.\n## Details\n")
    assert md.language == "markdown"
    assert md.sloc == 3
    assert [s.qualified_name for s in md.symbols] == ["Title", "Details"]


def test_diff_file_snapshots_created_modified_deleted() -> None:
    v1 = analyze_source(
        "src/mod.py",
        "def keep(x: int) -> int:\n    return x\n\n"
        "def grow(x: int) -> int:\n    return x + 1\n\n"
        "def remove_me() -> int:\n    return 0\n",
    )
    v2 = analyze_source(
        "src/mod.py",
        "def keep(x: int) -> int:\n    return x\n\n"
        "def grow(x: int) -> int:\n"
        "    if x > 0:\n"
        "        for i in range(x):\n"
        "            if i > 2:\n"
        "                return i  # type: ignore\n"
        "    return 0\n\n"
        "def brand_new() -> int:\n    return 42\n",
    )

    created = diff_file_snapshots(None, v1)
    assert len(created) == 3
    assert all(d.change_type == "created" and d.before_sloc is None for d in created)

    modified_deltas = {d.qualified_name: d for d in diff_file_snapshots(v1, v2)}
    assert "keep" not in modified_deltas  # unchanged symbol omitted
    assert set(modified_deltas) == {"grow", "brand_new", "remove_me"}

    grow = modified_deltas["grow"]
    assert grow.change_type == "modified"
    assert grow.before_sloc == 2
    assert grow.after_sloc == 6
    assert grow.delta_sloc == 4
    assert grow.before_cognitive == 0
    assert grow.after_cognitive == 6
    assert grow.delta_cognitive == 6
    assert grow.delta_type_escapes == 1

    assert modified_deltas["brand_new"].change_type == "created"
    assert modified_deltas["remove_me"].change_type == "deleted"
    assert modified_deltas["remove_me"].after_sloc is None
    assert modified_deltas["remove_me"].delta_sloc == -2

    deleted_all = diff_file_snapshots(v1, None)
    assert all(d.change_type == "deleted" for d in deleted_all)
    assert diff_file_snapshots(None, None) == []


def test_body_hash_detects_metric_preserving_edits_and_ignores_line_shifts() -> None:
    py_v1 = analyze_source(
        "src/calc.py",
        "def unchanged() -> int:\n    return 10\n\ndef compute() -> int:\n    return 1\n",
    )
    py_v2 = analyze_source(
        "src/calc.py",
        "\n\ndef unchanged() -> int:\n    return 10\n\ndef compute() -> int:\n    return 2\n",
    )
    by_name = {sym.qualified_name: sym for sym in py_v1.symbols}
    assert len(by_name["compute"].body_hash) == 16
    assert by_name["compute"].to_dict()["body_hash"] == by_name["compute"].body_hash

    deltas = {d.qualified_name: d for d in diff_file_snapshots(py_v1, py_v2)}
    assert set(deltas) == {"compute"}
    assert deltas["compute"].change_type == "modified"
    assert deltas["compute"].delta_sloc == 0
    assert deltas["compute"].delta_cyclomatic == 0
    assert deltas["compute"].delta_cognitive == 0

    ts_v1 = analyze_source(
        "web/msg.ts", 'export function greet(): string {\n  return "hello";\n}\n'
    )
    ts_v2 = analyze_source(
        "web/msg.ts", 'export function greet(): string {\n  return "world";\n}\n'
    )
    ts_deltas = diff_file_snapshots(ts_v1, ts_v2)
    assert [d.qualified_name for d in ts_deltas] == ["greet"]
    assert ts_deltas[0].change_type == "modified"

    go_v1 = analyze_source("pkg/val.go", "package p\n\nfunc Value() int {\n\treturn 1\n}\n")
    go_v2 = analyze_source("pkg/val.go", "package p\n\nfunc Value() int {\n\treturn 2\n}\n")
    go_deltas = diff_file_snapshots(go_v1, go_v2)
    assert [d.qualified_name for d in go_deltas] == ["Value"]
    assert go_deltas[0].change_type == "modified"


@pytest.mark.parametrize(
    ("before", "after", "name"),
    [
        ("def handler():\n    return 1\n", "@route\ndef handler():\n    return 1\n", "handler"),
        ("@route\ndef handler():\n    return 1\n", "def handler():\n    return 1\n", "handler"),
        (
            '@route("/old")\ndef handler():\n    return 1\n',
            '@route("/new")\ndef handler():\n    return 1\n',
            "handler",
        ),
        (
            "class Api:\n    @cache\n    def get(self):\n        return 1\n",
            "class Api:\n    @auth\n    def get(self):\n        return 1\n",
            "Api.get",
        ),
        (
            "class Api:\n    def get(self):\n        return 1\n",
            "@dataclass\nclass Api:\n    def get(self):\n        return 1\n",
            "Api",
        ),
    ],
)
def test_python_decorator_only_changes_produce_deltas(before: str, after: str, name: str) -> None:
    deltas = diff_file_snapshots(
        analyze_source("src/api.py", before), analyze_source("src/api.py", after)
    )
    assert name in {d.qualified_name for d in deltas}


@pytest.mark.parametrize(
    ("path", "template", "name", "end_line"),
    [
        (
            "web/calc.ts",
            "export function calc(options: {{ limit: number }}) {{\n"
            "  const x = 1;\n  return {body};\n}}\n",
            "calc",
            4,
        ),
        (
            "web/calc.ts",
            "function calc({{ a, b }}: Props) {{\n  return {body};\n}}\n",
            "calc",
            3,
        ),
        (
            "web/calc.ts",
            "function calc(a: number): {{ total: number }} {{\n  return {{ total: {body} }};\n}}\n",
            "calc",
            3,
        ),
        (
            "web/calc.ts",
            "export const calc = async (opts: {{ a: number }}): Promise<{{ b: number }}> => {{\n"
            "  return {{ b: {body} }};\n}};\n",
            "calc",
            3,
        ),
        (
            "web/calc.ts",
            "class Calc {{\n  run(opts: {{ limit: number }}): {{ ok: boolean }} {{\n"
            "    return {{ ok: {body} > 0 }};\n  }}\n}}\n",
            "Calc.run",
            4,
        ),
        (
            "pkg/calc.go",
            "package p\n\nfunc Calc(v interface{{}}) map[string]interface{{}} {{\n"
            '\treturn map[string]interface{{}}{{"v": {body}}}\n}}\n',
            "Calc",
            5,
        ),
    ],
)
def test_signature_type_braces_do_not_end_function_body(
    path: str, template: str, name: str, end_line: int
) -> None:
    v1 = analyze_source(path, template.format(body="1"))
    v2 = analyze_source(path, template.format(body="2"))
    sym = next(s for s in v1.symbols if s.qualified_name == name)
    assert sym.end_line == end_line
    assert name in {d.qualified_name for d in diff_file_snapshots(v1, v2)}


@pytest.mark.parametrize(
    ("same_line", "next_line", "name"),
    [
        (
            "export function calc(x: number) {\n  return x + 1;\n}\n",
            "export function calc(x: number)\n{\n  return x + 1;\n}\n",
            "calc",
        ),
        (
            "export function calc(x: number): Promise<number> {\n  return x;\n}\n",
            "export function calc(x: number):\n  Promise<number>\n{\n  return x;\n}\n",
            "calc",
        ),
        (
            "function calc(\n  x: number,\n): number | string {\n  return x;\n}\n",
            "function calc(\n  x: number,\n)\n  : number\n  | string\n{\n  return x;\n}\n",
            "calc",
        ),
        (
            "function load(): Promise<string> {\n  return f();\n}\n",
            "function load(): Promise<\n  string\n> {\n  return f();\n}\n",
            "load",
        ),
        (
            "class Calc {\n  run(x: number): number {\n    return x;\n  }\n}\n",
            "class Calc {\n  run(x: number): number\n  {\n    return x;\n  }\n}\n",
            "Calc.run",
        ),
    ],
)
def test_next_line_body_brace_keeps_typescript_symbol(
    same_line: str, next_line: str, name: str
) -> None:
    before = analyze_source("web/calc.ts", same_line)
    after = analyze_source("web/calc.ts", next_line)
    assert name in {s.qualified_name for s in after.symbols}
    assert not [d for d in diff_file_snapshots(before, after) if d.change_type == "deleted"]


@pytest.mark.parametrize(
    ("path", "template", "name", "span"),
    [
        (
            "web/calc.ts",
            "export function calc(\n  a: number,\n  b: number,\n): number {{\n"
            "  return a + b + {body};\n}}\n",
            "calc",
            (2, 1, 6),
        ),
        (
            "web/calc.ts",
            "export const calc = async (\n  a: number,\n  b: number,\n) => {{\n"
            "  return a + b + {body};\n}};\n",
            "calc",
            (2, 1, 6),
        ),
        (
            "web/calc.js",
            "const calc = (\n  a,\n  b,\n) =>\n  a + b + {body};\nconst after = 1;\n",
            "calc",
            (2, 1, 5),
        ),
        (
            "web/calc.ts",
            "class Calc {{\n  run(\n    a: number,\n    b: number,\n  ): number {{\n"
            "    return a + b + {body};\n  }}\n}}\n",
            "Calc.run",
            (2, 2, 7),
        ),
        (
            "pkg/calc.go",
            "package p\n\nfunc Calc(\n\ta int,\n\tb int,\n) (int, error) {{\n"
            "\treturn a + b + {body}, nil\n}}\n",
            "Calc",
            (2, 3, 8),
        ),
        (
            "pkg/calc.go",
            "package p\n\nfunc (c *Calc) Run(\n\ta int,\n\tb int,\n) int {{\n"
            "\treturn a + b + {body}\n}}\n",
            "Calc.Run",
            (2, 3, 8),
        ),
    ],
)
def test_multiline_signatures_are_extracted_and_diffed(
    path: str, template: str, name: str, span: tuple[int, int, int]
) -> None:
    v1 = analyze_source(path, template.format(body="1"))
    v2 = analyze_source(path, template.format(body="2"))
    sym = next(s for s in v1.symbols if s.qualified_name == name)
    assert (sym.param_count, sym.start_line, sym.end_line) == span
    assert name in {d.qualified_name for d in diff_file_snapshots(v1, v2)}


@pytest.mark.parametrize(
    ("path", "source", "name"),
    [
        (
            "web/calc.ts",
            "export function calc(\n  a: number,\n  b: number,\n): number {\n"
            "  if (a > b) {\n    return a;\n  }\n  return b;\n}\n",
            "calc",
        ),
        (
            "web/calc.ts",
            "class Calc {\n  run(\n    a: number,\n    b: number,\n  ): number {\n"
            "    if (a > b) {\n      return a;\n    }\n    return b;\n  }\n}\n",
            "Calc.run",
        ),
        (
            "web/calc.ts",
            "export const calc = async (\n  a: number,\n  b: number,\n) => {\n"
            "  if (a > b) {\n    return a;\n  }\n  return b;\n};\n",
            "calc",
        ),
        (
            "pkg/calc.go",
            "package p\n\nfunc Calc(\n\ta int,\n\tb int,\n) int {\n"
            "\tif a > b {\n\t\treturn a\n\t}\n\treturn b\n}\n",
            "Calc",
        ),
    ],
)
def test_multiline_signature_bodies_are_scored(path: str, source: str, name: str) -> None:
    sym = next(s for s in analyze_source(path, source).symbols if s.qualified_name == name)
    assert (
        sym.cyclomatic_complexity,
        sym.cognitive_complexity,
        sym.branch_count,
        sym.return_count,
        sym.max_nesting_depth,
    ) == (2, 1, 1, 2, 1)


@pytest.mark.parametrize(
    "header",
    [
        "import unittest\n\n\nclass WidgetTests(unittest.TestCase):\n",
        "import unittest as ut\n\n\nclass WidgetTests(ut.IsolatedAsyncioTestCase):\n",
        "from unittest import TestCase as Case\n\n\nclass WidgetTests(Case):\n",
    ],
)
def test_unittest_testcase_classes_are_collected_regardless_of_name(header: str) -> None:
    asserted = header + "    def test_one(self):\n        self.assertEqual(1, 1)\n"
    weakened = header + "    def test_one(self):\n        pass\n"
    before = analyze_source("tests/test_widget.py", asserted)
    after = analyze_source("tests/test_widget.py", weakened)
    assert before.test_quality is not None
    assert after.test_quality is not None
    assert (before.test_quality.test_count, before.test_quality.assertion_count) == (1, 1)
    assert (
        after.test_quality.test_count,
        after.test_quality.assertion_count,
        after.test_quality.zero_assertion_tests,
    ) == (1, 0, 1)


def test_specialized_unittest_assertions_count_as_assertions() -> None:
    header = "import unittest\n\n\nclass WidgetTests(unittest.TestCase):\n    def test_one(self):\n"
    before = analyze_source("tests/test_widget.py", header + "        self.assertEqual([1], [1])\n")
    after = analyze_source(
        "tests/test_widget.py", header + "        self.assertListEqual([1], [1])\n"
    )
    assert before.test_quality is not None
    assert after.test_quality is not None
    assert (
        (after.test_quality.assertion_count, after.test_quality.zero_assertion_tests)
        == (
            before.test_quality.assertion_count,
            before.test_quality.zero_assertion_tests,
        )
        == (1, 0)
    )


@pytest.mark.parametrize(
    "regex_decl",
    [
        "const OPEN = /\\{/;\n",
        "const CLS = /[/{]+/g;\n",
        "const ESC = /\\/{/u;\n",
        "function wrap(s) {\n  return s.replace(/{/g, '[');\n}\n",
    ],
)
def test_js_regex_literal_braces_do_not_hide_following_symbols(regex_decl: str) -> None:
    body = "function keep(a, b) {\n  return a / b / 2;\n}\n\nfunction other() {\n  return 1;\n}\n"
    for path in ("web/util.js", "web/util.ts"):
        before = analyze_source(path, body)
        after = analyze_source(path, regex_decl + body)
        assert after.parse_error is False
        names = {s.qualified_name for s in after.symbols}
        assert {"keep", "other"} <= names
        assert not [d for d in diff_file_snapshots(before, after) if d.change_type == "deleted"]


def test_callback_free_pending_test_does_not_swallow_next_test() -> None:
    snap = analyze_source(
        "web/app.test.ts",
        'test.todo("pending");\n\ntest("works", () => {\n  expect(1).toBe(1);\n});\n'
        'it("empty", () => {\n});\n',
    )
    quality = snap.test_quality
    assert quality is not None
    assert (quality.test_count, quality.assertion_count, quality.zero_assertion_tests) == (3, 1, 1)


def test_unparsable_revision_is_not_diffed_as_deletion_or_creation() -> None:
    valid = analyze_source("src/calc.py", "def score(x):\n    return x\n")
    broken = analyze_source("src/calc.py", "def score(x:\n    return x\n")
    fixed = analyze_source("src/calc.py", "def score(x):\n    return x + 1\n")
    assert broken.parse_error is True
    assert diff_file_snapshots(valid, broken) == []
    assert diff_file_snapshots(broken, fixed) == []
    assert diff_file_snapshots(None, broken) == []


@pytest.mark.parametrize(
    ("path", "plain_src", "expr_src", "block_src"),
    [
        (
            "web/calc.ts",
            "export const pick = (x: number) => x;\n",
            "export const pick = (x: number) => x ? 1 : 0;\n",
            "export const pick = (x: number) => {\n  return x ? 1 : 0;\n};\n",
        ),
        (
            "web/calc.js",
            "const pick = (a, b) =>\n  a\nconst after = 1;\n",
            "const pick = (a, b) =>\n  a && b\n    ? 1 : 0\nconst after = 1;\n",
            "const pick = (a, b) => {\n  return a && b ? 1 : 0;\n};\nconst after = 1;\n",
        ),
    ],
)
def test_expression_bodied_arrow_scores_like_block_body(
    path: str, plain_src: str, expr_src: str, block_src: str
) -> None:
    def pick(src: str) -> SymbolMetrics:
        return next(s for s in analyze_source(path, src).symbols if s.qualified_name == "pick")

    expr_sym, block_sym = pick(expr_src), pick(block_src)
    assert expr_sym.cyclomatic_complexity == block_sym.cyclomatic_complexity > 1
    assert expr_sym.cognitive_complexity == block_sym.cognitive_complexity > 0
    deltas = diff_file_snapshots(analyze_source(path, plain_src), analyze_source(path, expr_src))
    assert [(d.qualified_name, d.delta_cognitive) for d in deltas] == [
        ("pick", expr_sym.cognitive_complexity)
    ]


def test_generic_arrows_are_tracked_across_creation_modification_and_conversion() -> None:
    path = "web/generic.ts"
    plain = "export const identity = (value: number): number => value;\n"
    generic = "export const identity = <T,>(value: T): T => value;\n"
    generic_branchy = "export const identity = <T,>(value: T): T => (value ? value : value);\n"
    block = (
        "export const count = async <T extends Array<U>, U>(items: T): Promise<number> => {\n"
        "  return items.length;\n};\n"
    )

    def names(src: str) -> set[str]:
        return {s.qualified_name for s in analyze_source(path, src).symbols}

    assert {"identity", "count"} <= names(generic + block)
    created = diff_file_snapshots(None, analyze_source(path, generic + block))
    assert {(d.qualified_name, d.change_type) for d in created} == {
        ("identity", "created"),
        ("count", "created"),
    }
    converted = diff_file_snapshots(analyze_source(path, plain), analyze_source(path, generic))
    assert all(d.change_type == "modified" for d in converted)
    modified = diff_file_snapshots(
        analyze_source(path, generic), analyze_source(path, generic_branchy)
    )
    assert [(d.qualified_name, d.change_type) for d in modified] == [("identity", "modified")]
    assert modified[0].delta_cognitive > 0


def test_source_fingerprint_detects_indentation_change_into_control_block() -> None:
    before = """\
def run(flag: bool) -> None:
    if flag:
        first()
    second()
"""
    after = """\
def run(flag: bool) -> None:
    if flag:
        first()
        second()
"""
    deltas = diff_file_snapshots(
        analyze_source("pkg/mod.py", before),
        analyze_source("pkg/mod.py", after),
    )
    assert [(d.qualified_name, d.change_type) for d in deltas] == [("run", "modified")]

    # Blank lines or trailing whitespace still produce no spurious symbol delta.
    whitespace_only = before.replace("second()", "second()   \n")
    assert (
        diff_file_snapshots(
            analyze_source("pkg/mod.py", before),
            analyze_source("pkg/mod.py", whitespace_only),
        )
        == []
    )


def test_deferred_ts_files_are_classified_as_tests() -> None:
    snap = analyze_source(
        "dashboard/server/pipeline.deferred.ts",
        'test("runs", () => { expect(1).toBe(1); });\n',
    )
    assert snap.is_test_file is True
    assert snap.test_quality is not None
    assert snap.test_quality.test_count == 1
    assert snap.test_quality.assertion_count == 1


@pytest.mark.parametrize(
    ("path", "before", "after"),
    [
        (
            "scripts/run.sh",
            "setup() {\n  echo a\n}\n\nteardown() {\n  echo done\n}\n",
            "setup() {\n  echo b\n}\n\nteardown() {\n  echo done\n}\n",
        ),
        (
            "sql/views.sql",
            "CREATE VIEW daily AS\nSELECT 1;\n\nCREATE VIEW weekly AS\nSELECT 7;\n",
            "CREATE VIEW daily AS\nSELECT 2;\n\nCREATE VIEW weekly AS\nSELECT 7;\n",
        ),
    ],
)
def test_lightweight_body_only_change_is_a_modified_symbol(
    path: str, before: str, after: str
) -> None:
    deltas = diff_file_snapshots(analyze_source(path, before), analyze_source(path, after))
    assert [(d.qualified_name, d.change_type) for d in deltas] == [
        (analyze_source(path, before).symbols[0].qualified_name, "modified")
    ]


@pytest.mark.parametrize(
    "marker_source",
    [
        "@pytest.mark.skip\nclass TestThing:\n",
        "pytestmark = pytest.mark.skip\n\n\nclass TestThing:\n",
        "pytestmark = [pytest.mark.xfail, pytest.mark.skipif(True, reason='x')]\n\n\n"
        "class TestThing:\n",
    ],
)
def test_class_and_module_skip_markers_select_weakened_test_audit(marker_source: str) -> None:
    body = "    def test_ok(self):\n        assert True\n"
    path = "tests/test_thing.py"
    before = analyze_source(path, "import pytest\n\n\nclass TestThing:\n" + body)
    after = analyze_source(path, "import pytest\n\n\n" + marker_source + body)
    delta = _build_test_delta({"commit_sha": "abc"}, path, before, after)
    expected = 2 if "skipif" in marker_source else 1
    assert delta["delta_skip_xfail_count"] == expected
    assert delta["delta_assertion_count"] == 0
    candidates = theme_runner._jev_candidates_from_extract({"git": {"test_deltas": [delta]}})
    assert [c["item_id"] for c in candidates["test_assertion_weakened"]] == [f"abc:{path}"]


def test_multiline_test_each_scans_callback_assertions() -> None:
    path = "web/sum.test.ts"
    with_assert = """\
test.each([
  [1, 2],
  [2, 3],
])("adds %i", (a, b) => {
  expect(a + 1).toBe(b);
});
"""
    without_assert = with_assert.replace("  expect(a + 1).toBe(b);\n", "  sum(a);\n")
    before = analyze_source(path, with_assert)
    after = analyze_source(path, without_assert)
    assert before.test_quality is not None
    assert before.test_quality.assertion_count == 1
    assert before.test_quality.zero_assertion_tests == 0
    delta = _build_test_delta({"commit_sha": "abc"}, path, before, after)
    assert delta["delta_assertion_count"] == -1
    candidates = theme_runner._jev_candidates_from_extract({"git": {"test_deltas": [delta]}})
    assert [c["item_id"] for c in candidates["test_assertion_weakened"]] == [f"abc:{path}"]


def test_ts_class_with_next_line_open_brace_and_multiline_heritage_extracts_methods() -> None:
    source = """\
export class NextLineBrace
{
  alpha(x: number): number {
    return x + 1;
  }
}

export abstract class MultiLineHeritage
  extends BaseService
  implements Runnable
{
  beta(): void {
    return;
  }
}
"""
    snap = analyze_source("web/classes.ts", source)
    by_name = {sym.qualified_name: sym for sym in snap.symbols}
    assert set(by_name) == {
        "NextLineBrace",
        "NextLineBrace.alpha",
        "MultiLineHeritage",
        "MultiLineHeritage.beta",
    }
    assert by_name["NextLineBrace"].kind == "class"
    assert by_name["NextLineBrace"].method_count == 1
    assert by_name["NextLineBrace"].is_exported is True
    assert by_name["MultiLineHeritage"].kind == "class"
    assert by_name["MultiLineHeritage"].method_count == 1
    assert by_name["MultiLineHeritage.beta"].kind == "method"
