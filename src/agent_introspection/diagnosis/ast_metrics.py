from __future__ import annotations

import ast
import hashlib
import re
import textwrap
from collections.abc import Callable, Sequence
from dataclasses import dataclass, replace
from pathlib import Path
from typing import Any, Final

_EXTENSION_TO_LANGUAGE: Final[dict[str, str]] = {
    ".py": "python",
    ".pyi": "python",
    ".ts": "typescript",
    ".tsx": "typescript",
    ".mts": "typescript",
    ".cts": "typescript",
    ".js": "javascript",
    ".jsx": "javascript",
    ".mjs": "javascript",
    ".cjs": "javascript",
    ".go": "go",
    ".sh": "shell",
    ".bash": "shell",
    ".zsh": "shell",
    ".sql": "sql",
    ".md": "markdown",
    ".markdown": "markdown",
}

_PY_TYPE_ESCAPE_COMMENT = re.compile(r"#\s*(?:type:\s*ignore\b|noqa\b)", re.IGNORECASE)
_TS_TYPE_ESCAPE_COMMENT = re.compile(
    r"(?:@ts-ignore\b|@ts-expect-error\b|@ts-nocheck\b|eslint-disable\b|oxlint-disable\b)",
    re.IGNORECASE,
)
_TS_ANY_CODE = re.compile(r"(?::\s*any\b|\bas\s+any\b|<\s*any\s*>|,\s*any\s*>)")
_GO_NOLINT_COMMENT = re.compile(r"\bnolint\b", re.IGNORECASE)

_TS_EMPTY_CATCH = re.compile(r"\bcatch\s*(?:\([^)]*\))?\s*\{\s*\}")
_GO_IGNORED_ERR = re.compile(
    r"(?:^|[;{]\s*)(?:_|[A-Za-z_]\w*(?:\s*,\s*[A-Za-z_]\w*)*\s*,\s*_)\s*:?="
)

_TS_IMPORT_FROM = re.compile(r"""\b(?:import|export)\b[^;\n]*?\bfrom\s*["']([^"']+)["']""")
_TS_IMPORT_BARE = re.compile(r"""^\s*import\s+["']([^"']+)["']""", re.MULTILINE)
_TS_REQUIRE = re.compile(r"""\brequire\s*\(\s*["']([^"']+)["']\s*\)""")
_TS_PRIVATE_IMPORT = re.compile(r"""\bimport\s*\{([^}]+)\}\s*from\b""")
_TS_EXPORT_DECL = re.compile(
    r"^\s*export\s+(?:default\s+)?(?:async\s+)?"
    r"(?:function|class|const|let|var|interface|type|enum|\{)",
    re.MULTILINE,
)

_TS_CLASS_RE = re.compile(
    r"^\s*(export\s+)?(?:default\s+)?(?:abstract\s+)?class\s+([A-Za-z_$][\w$]*)\b[^{]*\{"
)
_TS_FUNC_RE = re.compile(
    r"^\s*(export\s+)?(?:default\s+)?(?:async\s+)?function\s*\*?\s*"
    r"([A-Za-z_$][\w$]*)\s*(?:<[^>]*>)?\s*\(([^)]*)\)[^{;]*\{"
)
_TS_ARROW_GENERICS = r"(?:<(?:[^<>]|<[^<>]*>)*>\s*)?"
_TS_ARROW_BLOCK_RE = re.compile(
    r"^\s*(export\s+)?(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*(?::[^=]+)?=\s*"
    rf"(?:async\s+)?(?:{_TS_ARROW_GENERICS}\(([^)]*)\)|([A-Za-z_$][\w$]*))"
    r"\s*(?::[^=]+)?=>\s*\{"
)
_TS_ARROW_EXPR_RE = re.compile(
    r"^\s*(export\s+)?(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*(?::[^=]+)?=\s*"
    rf"(?:async\s+)?(?:{_TS_ARROW_GENERICS}\(([^)]*)\)|([A-Za-z_$][\w$]*))"
    r"\s*(?::[^=]+)?=>\s*(?!\{)\S"
)
_TS_METHOD_RE = re.compile(
    r"^\s*(?:(?:public|private|protected|static|async|readonly|override|get|set)\s+)*"
    r"([A-Za-z_$][\w$]*)\s*(?:<[^>]*>)?\s*\(([^)]*)\)[^{;]*\{"
)
_TS_CONTROL_KEYWORDS: Final[frozenset[str]] = frozenset({
    "if",
    "for",
    "while",
    "switch",
    "catch",
    "return",
    "new",
    "else",
    "do",
    "try",
})

_GO_SINGLE_IMPORT = re.compile(r'^\s*import\s+(?:[A-Za-z_.]\w*\s+)?"([^"]+)"', re.MULTILINE)
_GO_IMPORT_BLOCK = re.compile(r"^\s*import\s*\((.*?)\)", re.MULTILINE | re.DOTALL)
_GO_QUOTED_STR = re.compile(r'"([^"]+)"')
_GO_METHOD_RE = re.compile(
    r"^\s*func\s*\(\s*(?:[A-Za-z_]\w*\s+)?\*?([A-Za-z_]\w*)(?:\[[^\]]*\])?\s*\)\s*"
    r"([A-Za-z_]\w*)\s*(?:\[[^\]]*\])?\s*\(([^)]*)\)[^{]*\{"
)
_GO_FUNC_RE = re.compile(r"^\s*func\s+([A-Za-z_]\w*)\s*(?:\[[^\]]*\])?\s*\(([^)]*)\)[^{]*\{")
_GO_STRUCT_RE = re.compile(r"^\s*type\s+([A-Za-z_]\w*)\s*(?:\[[^\]]*\])?\s*struct\s*\{")

_SHELL_FUNC_RE = re.compile(
    r"^\s*(?:function\s+([A-Za-z_][\w-]*)\s*(?:\(\s*\))?|([A-Za-z_][\w-]*)\s*\(\s*\))\s*\{"
)
_SQL_SECTION_RE = re.compile(
    r"^\s*CREATE\s+(?:OR\s+REPLACE\s+)?(?:TEMP(?:ORARY)?\s+)?(?:MATERIALIZED\s+)?"
    r"(?:TABLE|VIEW|FUNCTION|PROCEDURE)\s+(?:IF\s+NOT\s+EXISTS\s+)?([A-Za-z_][\w.]*)",
    re.IGNORECASE,
)
_MD_HEADING_RE = re.compile(r"^(#{1,6})\s+(.+?)\s*#*$")

_TS_TEST_START_RE = re.compile(
    r"\b(?:it|test)(?:\.(?:only|skip|todo|failing|each(?:\([^)]*\))?))?\s*\(|\b(?:xit|xtest)\s*\("
)
_TS_ASSERT_RE = re.compile(r"\bexpect\s*\(|\bassert(?:\.\w+)?\s*\(")
_TS_TEST_CF_RE = re.compile(r"\b(?:if|for|while|try|switch)\b")
_TS_MOCK_RE = re.compile(
    r"\b(?:jest|vi)\.(?:fn|spyOn|mock|doMock)\b|\bspyOn\s*\(|\b(?:mock|stub)\s*\("
    r"|\bsinon\.(?:stub|spy|mock)\b"
)
_TS_SKIP_RE = re.compile(
    r"\b(?:it|test|describe)\.(?:skip|todo|failing)\b|\b(?:xit|xtest|xdescribe)\b"
)
_TS_SLEEP_RE = re.compile(r"\b(?:setTimeout|setInterval|sleep)\s*\(")
_TS_DESCRIBE_RE = re.compile(r"\bdescribe(?:\.(?:only|skip|each))?\s*\(")
_TS_HOOK_RE = re.compile(r"\b(?:beforeEach|beforeAll|afterEach|afterAll)\s*\(")

_GO_ASSERT_RE = re.compile(
    r"\bt\.(?:Error|Errorf|Fatal|Fatalf|Fail|FailNow)\s*\(|\b(?:assert|require)\.\w+\s*\("
)
_GO_TEST_CF_RE = re.compile(r"\b(?:if|for|switch|select)\b")
_GO_MOCK_RE = re.compile(
    r"\bgomock\.\w+|\bNewMock[A-Z]\w*|\bmock\.\w+|\b[A-Za-z_]\w*(?:Mock|Stub|Spy)\s*\{"
)
_GO_SKIP_RE = re.compile(r"\bt\.(?:Skip|Skipf|SkipNow)\s*\(")
_GO_SLEEP_RE = re.compile(r"\btime\.(?:Sleep|After)\s*\(")
_GO_HELPER_RE = re.compile(r"\bt\.(?:Helper|Cleanup|Run)\s*\(")

_PY_MOCK_NAMES: Final[frozenset[str]] = frozenset({
    "Mock",
    "MagicMock",
    "AsyncMock",
    "PropertyMock",
    "NonCallableMock",
    "patch",
    "create_autospec",
    "stub",
    "spy",
})
_PY_MONKEYPATCH_ATTRS: Final[frozenset[str]] = frozenset({
    "setattr",
    "delattr",
    "setitem",
    "delitem",
    "setenv",
    "delenv",
    "chdir",
    "syspath_prepend",
})
_PY_SKIP_NAMES: Final[frozenset[str]] = frozenset({
    "skip",
    "skipif",
    "skipIf",
    "skipUnless",
    "xfail",
    "expectedFailure",
})
_PY_ASSERT_CALLS: Final[frozenset[str]] = frozenset({
    "raises",
    "warns",
    "fail",
    "assertEqual",
    "assertNotEqual",
    "assertTrue",
    "assertFalse",
    "assertIs",
    "assertIsNot",
    "assertIsNone",
    "assertIsNotNone",
    "assertIn",
    "assertNotIn",
    "assertRaises",
    "assertRaisesRegex",
    "assertWarns",
    "assertWarnsRegex",
    "assertLogs",
    "assertNoLogs",
    "assertAlmostEqual",
    "assertNotAlmostEqual",
    "assertGreater",
    "assertGreaterEqual",
    "assertLess",
    "assertLessEqual",
    "assertRegex",
    "assertNotRegex",
    "assertIsInstance",
    "assertNotIsInstance",
    "assertCountEqual",
    "assertMultiLineEqual",
    "assertSequenceEqual",
    "assertListEqual",
    "assertTupleEqual",
    "assertSetEqual",
    "assertDictEqual",
})

_BRACE_BOOL_OP = re.compile(r"&&|\|\|")
_BRACE_ELSE_IF = re.compile(r"\belse\s+if\b")
_BRACE_CONTROL = re.compile(r"\b(?:if|for|while|switch|select|catch)\b")
_BRACE_ELSE = re.compile(r"\belse\b")
_BRACE_CASE = re.compile(r"^\s*case\b")
_BRACE_RETURN = re.compile(r"\breturn\b")
_BRACE_TERNARY = re.compile(r"\?[^?:.\n]+:")


@dataclass(frozen=True, slots=True)
class SymbolMetrics:
    qualified_name: str
    kind: str
    start_line: int
    end_line: int
    sloc: int
    cyclomatic_complexity: int
    cognitive_complexity: int
    max_nesting_depth: int
    param_count: int
    branch_count: int
    return_count: int
    type_escapes: int
    swallowed_catches: int
    is_exported: bool = True
    method_count: int = 0
    body_hash: str = ""

    def to_dict(self) -> dict[str, Any]:
        return {
            "qualified_name": self.qualified_name,
            "kind": self.kind,
            "start_line": self.start_line,
            "end_line": self.end_line,
            "sloc": self.sloc,
            "cyclomatic_complexity": self.cyclomatic_complexity,
            "cognitive_complexity": self.cognitive_complexity,
            "max_nesting_depth": self.max_nesting_depth,
            "param_count": self.param_count,
            "branch_count": self.branch_count,
            "return_count": self.return_count,
            "type_escapes": self.type_escapes,
            "swallowed_catches": self.swallowed_catches,
            "is_exported": self.is_exported,
            "method_count": self.method_count,
            "body_hash": self.body_hash,
        }


@dataclass(frozen=True, slots=True)
class TestQualityMetrics:
    test_count: int
    assertion_count: int
    zero_assertion_tests: int
    in_test_control_flow: int
    fixture_depth: int
    mock_count: int
    mock_to_assertion_ratio: float
    private_symbol_imports: int
    skip_xfail_count: int
    sleep_wait_markers: int

    def to_dict(self) -> dict[str, Any]:
        return {
            "test_count": self.test_count,
            "assertion_count": self.assertion_count,
            "zero_assertion_tests": self.zero_assertion_tests,
            "in_test_control_flow": self.in_test_control_flow,
            "fixture_depth": self.fixture_depth,
            "mock_count": self.mock_count,
            "mock_to_assertion_ratio": self.mock_to_assertion_ratio,
            "private_symbol_imports": self.private_symbol_imports,
            "skip_xfail_count": self.skip_xfail_count,
            "sleep_wait_markers": self.sleep_wait_markers,
        }


@dataclass(frozen=True, slots=True)
class FileSnapshot:
    file_path: str
    language: str
    is_test_file: bool
    sloc: int
    total_lines: int
    import_fanout: int
    export_count: int
    type_escapes: int
    swallowed_catches: int
    symbols: tuple[SymbolMetrics, ...]
    test_quality: TestQualityMetrics | None = None
    parse_error: bool = False

    def to_dict(self) -> dict[str, Any]:
        return {
            "file_path": self.file_path,
            "language": self.language,
            "is_test_file": self.is_test_file,
            "sloc": self.sloc,
            "total_lines": self.total_lines,
            "import_fanout": self.import_fanout,
            "export_count": self.export_count,
            "type_escapes": self.type_escapes,
            "swallowed_catches": self.swallowed_catches,
            "symbols": [sym.to_dict() for sym in self.symbols],
            "test_quality": self.test_quality.to_dict() if self.test_quality is not None else None,
            "parse_error": self.parse_error,
        }


@dataclass(frozen=True, slots=True)
class SymbolDelta:
    file_path: str
    language: str
    is_test_file: bool
    qualified_name: str
    kind: str
    change_type: str
    before_sloc: int | None
    after_sloc: int | None
    delta_sloc: int
    before_cyclomatic: int | None
    after_cyclomatic: int | None
    delta_cyclomatic: int
    before_cognitive: int | None
    after_cognitive: int | None
    delta_cognitive: int
    before_max_nesting: int | None
    after_max_nesting: int | None
    delta_max_nesting: int
    before_param_count: int | None
    after_param_count: int | None
    before_type_escapes: int | None
    after_type_escapes: int | None
    delta_type_escapes: int
    before_swallowed_catches: int | None
    after_swallowed_catches: int | None
    delta_swallowed_catches: int

    def to_dict(self) -> dict[str, Any]:
        return {
            "file_path": self.file_path,
            "language": self.language,
            "is_test_file": self.is_test_file,
            "qualified_name": self.qualified_name,
            "kind": self.kind,
            "change_type": self.change_type,
            "before_sloc": self.before_sloc,
            "after_sloc": self.after_sloc,
            "delta_sloc": self.delta_sloc,
            "before_cyclomatic": self.before_cyclomatic,
            "after_cyclomatic": self.after_cyclomatic,
            "delta_cyclomatic": self.delta_cyclomatic,
            "before_cognitive": self.before_cognitive,
            "after_cognitive": self.after_cognitive,
            "delta_cognitive": self.delta_cognitive,
            "before_max_nesting": self.before_max_nesting,
            "after_max_nesting": self.after_max_nesting,
            "delta_max_nesting": self.delta_max_nesting,
            "before_param_count": self.before_param_count,
            "after_param_count": self.after_param_count,
            "before_type_escapes": self.before_type_escapes,
            "after_type_escapes": self.after_type_escapes,
            "delta_type_escapes": self.delta_type_escapes,
            "before_swallowed_catches": self.before_swallowed_catches,
            "after_swallowed_catches": self.after_swallowed_catches,
            "delta_swallowed_catches": self.delta_swallowed_catches,
        }


def detect_language(path: str | Path) -> str:
    return _EXTENSION_TO_LANGUAGE.get(Path(path).suffix.lower(), "unknown")


def is_test_file(path: str | Path) -> bool:
    p = Path(path)
    name = p.name
    lower_name = name.lower()
    parent_parts = {part.lower() for part in p.parts[:-1]}
    lang = detect_language(p)
    if lang == "python":
        return (
            lower_name.startswith("test_")
            or lower_name.endswith("_test.py")
            or "tests" in parent_parts
        )
    if lang in {"typescript", "javascript"}:
        return (
            ".test." in lower_name
            or ".spec." in lower_name
            or ".deferred." in lower_name
            or "__tests__" in parent_parts
        )
    if lang == "go":
        return lower_name.endswith("_test.go")
    return False


def _mock_ratio(mock_count: int, assertion_count: int) -> float:
    if assertion_count > 0:
        return round(mock_count / assertion_count, 4)
    return float(mock_count) if mock_count > 0 else 0.0


def _count_sloc_prefix(lines: Sequence[str], comment_prefix: str | None) -> int:
    count = 0
    for line in lines:
        stripped = line.strip()
        if not stripped:
            continue
        if comment_prefix is not None and stripped.startswith(comment_prefix):
            continue
        count += 1
    return count


def _source_fingerprint(lines: Sequence[str]) -> str:
    non_blank = [line.rstrip() for line in lines if line.strip()]
    normalized = textwrap.dedent("\n".join(non_blank))
    return hashlib.sha256(normalized.encode("utf-8")).hexdigest()[:16]


def _count_params(param_text: str) -> int:
    cleaned = param_text.strip().removesuffix(",").strip()
    if not cleaned:
        return 0
    depth = 0
    parts = 1
    for ch in cleaned:
        if ch in "([{<":
            depth += 1
        elif ch in ")]}>":
            depth = max(0, depth - 1)
        elif ch == "," and depth == 0:
            parts += 1
    return parts


# ---------------------------------------------------------------------------
# Python AST analyzer
# ---------------------------------------------------------------------------


def _is_swallowed_py_handler(handler: ast.ExceptHandler) -> bool:
    if not handler.body:
        return True
    for stmt in handler.body:
        if isinstance(stmt, ast.Pass):
            continue
        if (
            isinstance(stmt, ast.Expr)
            and isinstance(stmt.value, ast.Constant)
            and stmt.value.value is Ellipsis
        ):
            continue
        return False
    return True


def _is_py_cast_call(node: ast.Call) -> bool:
    func = node.func
    return (isinstance(func, ast.Name) and func.id == "cast") or (
        isinstance(func, ast.Attribute) and func.attr == "cast"
    )


def _is_py_any_node(node: ast.AST) -> bool:
    return (isinstance(node, ast.Name) and node.id == "Any") or (
        isinstance(node, ast.Attribute) and node.attr == "Any"
    )


class _PyMetricsWalker:
    """Computes cyclomatic, cognitive (nesting-weighted), nesting, branches, and returns."""

    def __init__(self, *, root_node: ast.AST) -> None:
        self._root = root_node
        self.cyclomatic = 1
        self.cognitive = 0
        self.max_nesting = 0
        self.branches = 0
        self.returns = 0
        self.type_escapes = 0
        self.swallowed_catches = 0

    def walk(self, node: ast.AST, nesting: int = 0) -> None:
        if node is not self._root and isinstance(
            node, (ast.FunctionDef, ast.AsyncFunctionDef, ast.ClassDef)
        ):
            if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef)):
                self.cognitive += 1
            return
        self._visit_node(node, nesting)

    def _visit_node(self, node: ast.AST, nesting: int) -> None:
        if isinstance(node, ast.If):
            self._visit_if(node, nesting, is_elif=False)
        elif isinstance(node, (ast.For, ast.AsyncFor, ast.While)):
            self._visit_loop(node, nesting)
        elif isinstance(node, (ast.Try, ast.TryStar)):
            self._visit_try(node, nesting)
        elif isinstance(node, ast.Match):
            self._visit_match(node, nesting)
        elif isinstance(node, (ast.With, ast.AsyncWith)):
            self._bump_nesting(nesting + 1)
            for item in node.items:
                self.walk(item, nesting)
            self._walk_stmts(node.body, nesting + 1)
        else:
            self._visit_expr_or_simple(node, nesting)

    def _visit_expr_or_simple(self, node: ast.AST, nesting: int) -> None:
        if isinstance(node, ast.IfExp):
            self.cyclomatic += 1
            self.branches += 1
            self.cognitive += 1 + nesting
            self._bump_nesting(nesting + 1)
            self.walk(node.test, nesting)
            self.walk(node.body, nesting + 1)
            self.walk(node.orelse, nesting + 1)
            return
        if isinstance(node, ast.BoolOp):
            self.cyclomatic += len(node.values) - 1
            self.cognitive += 1
        elif isinstance(node, (ast.ListComp, ast.SetComp, ast.DictComp, ast.GeneratorExp)):
            for gen in node.generators:
                if gen.ifs:
                    self.cyclomatic += len(gen.ifs)
                    self.branches += len(gen.ifs)
                    self.cognitive += len(gen.ifs) * (1 + nesting)
        elif isinstance(node, ast.Return):
            self.returns += 1
        elif (isinstance(node, ast.Call) and _is_py_cast_call(node)) or _is_py_any_node(node):
            self.type_escapes += 1
        child_nesting = nesting + 1 if isinstance(node, ast.Lambda) else nesting
        for child in ast.iter_child_nodes(node):
            self.walk(child, child_nesting)

    def _visit_if(self, node: ast.If, nesting: int, *, is_elif: bool) -> None:
        self.cyclomatic += 1
        self.branches += 1
        self.cognitive += 1 if is_elif else (1 + nesting)
        self._bump_nesting(nesting + 1)
        self.walk(node.test, nesting)
        self._walk_stmts(node.body, nesting + 1)
        if len(node.orelse) == 1 and isinstance(node.orelse[0], ast.If):
            self._visit_if(node.orelse[0], nesting, is_elif=True)
        elif node.orelse:
            self.cognitive += 1
            self._walk_stmts(node.orelse, nesting + 1)

    def _visit_loop(self, node: ast.For | ast.AsyncFor | ast.While, nesting: int) -> None:
        self.cyclomatic += 1
        self.branches += 1
        self.cognitive += 1 + nesting
        self._bump_nesting(nesting + 1)
        if isinstance(node, ast.While):
            self.walk(node.test, nesting)
        else:
            self.walk(node.iter, nesting)
        self._walk_stmts(node.body, nesting + 1)
        if node.orelse:
            self.cognitive += 1
            self._walk_stmts(node.orelse, nesting + 1)

    def _visit_try(self, node: ast.Try | ast.TryStar, nesting: int) -> None:
        self._bump_nesting(nesting + 1)
        self._walk_stmts(node.body, nesting + 1)
        for handler in node.handlers:
            self.cyclomatic += 1
            self.branches += 1
            self.cognitive += 1 + nesting
            if _is_swallowed_py_handler(handler):
                self.swallowed_catches += 1
            self._walk_stmts(handler.body, nesting + 1)
        self._walk_stmts(node.orelse, nesting + 1)
        self._walk_stmts(node.finalbody, nesting + 1)

    def _visit_match(self, node: ast.Match, nesting: int) -> None:
        self.cognitive += 1 + nesting
        self._bump_nesting(nesting + 1)
        self.walk(node.subject, nesting)
        for case in node.cases:
            is_wildcard = (
                isinstance(case.pattern, ast.MatchAs)
                and case.pattern.pattern is None
                and case.pattern.name is None
            )
            if not is_wildcard:
                self.cyclomatic += 1
                self.branches += 1
            if case.guard is not None:
                self.walk(case.guard, nesting + 1)
            self._walk_stmts(case.body, nesting + 1)

    def _walk_stmts(self, stmts: Sequence[ast.stmt], nesting: int) -> None:
        for stmt in stmts:
            self.walk(stmt, nesting)

    def _bump_nesting(self, depth: int) -> None:
        if depth > self.max_nesting:
            self.max_nesting = depth


def _py_param_count(args: ast.arguments, *, is_method: bool) -> int:
    total = len(args.posonlyargs) + len(args.args) + len(args.kwonlyargs)
    if args.vararg is not None:
        total += 1
    if args.kwarg is not None:
        total += 1
    first_args = args.posonlyargs or args.args
    if is_method and first_args and first_args[0].arg in {"self", "cls"}:
        total = max(0, total - 1)
    return total


def _py_comment_type_escapes(lines: Sequence[str], start: int, end: int) -> int:
    sliced = lines[max(0, start - 1) : end]
    return sum(1 for line in sliced if _PY_TYPE_ESCAPE_COMMENT.search(line))


def _py_decorated_fingerprint(
    node: ast.FunctionDef | ast.AsyncFunctionDef | ast.ClassDef,
    lines: Sequence[str],
    end: int,
) -> str:
    first = min((dec.lineno for dec in node.decorator_list), default=node.lineno)
    return _source_fingerprint(lines[first - 1 : end])


def _py_function_metrics(
    node: ast.FunctionDef | ast.AsyncFunctionDef,
    lines: Sequence[str],
    qualified_name: str,
    *,
    is_method: bool,
) -> SymbolMetrics:
    start = node.lineno
    end = node.end_lineno or start
    walker = _PyMetricsWalker(root_node=node)
    walker.walk(node, 0)
    comment_escapes = _py_comment_type_escapes(lines, start, end)
    raw_slice = lines[start - 1 : end]
    return SymbolMetrics(
        qualified_name=qualified_name,
        kind="method" if is_method else "function",
        start_line=start,
        end_line=end,
        sloc=_count_sloc_prefix(raw_slice, "#"),
        cyclomatic_complexity=walker.cyclomatic,
        cognitive_complexity=walker.cognitive,
        max_nesting_depth=walker.max_nesting,
        param_count=_py_param_count(node.args, is_method=is_method),
        branch_count=walker.branches,
        return_count=walker.returns,
        type_escapes=walker.type_escapes + comment_escapes,
        swallowed_catches=walker.swallowed_catches,
        is_exported=not node.name.startswith("_"),
        body_hash=_py_decorated_fingerprint(node, lines, end),
    )


def _py_class_metrics(
    node: ast.ClassDef,
    lines: Sequence[str],
    qualified_name: str,
) -> tuple[SymbolMetrics, list[SymbolMetrics]]:
    start = node.lineno
    end = node.end_lineno or start
    methods: list[SymbolMetrics] = []
    for child in node.body:
        if isinstance(child, (ast.FunctionDef, ast.AsyncFunctionDef)):
            method_name = f"{qualified_name}.{child.name}"
            methods.append(_py_function_metrics(child, lines, method_name, is_method=True))
    comment_escapes = _py_comment_type_escapes(lines, start, end)
    class_cyclomatic = max(1, sum(m.cyclomatic_complexity - 1 for m in methods) + 1)
    class_cognitive = sum(m.cognitive_complexity for m in methods)
    class_nesting = max((m.max_nesting_depth for m in methods), default=0)
    class_branches = sum(m.branch_count for m in methods)
    class_returns = sum(m.return_count for m in methods)
    class_ast_escapes = sum(
        1
        for sub in ast.walk(node)
        if _is_py_any_node(sub) or (isinstance(sub, ast.Call) and _is_py_cast_call(sub))
    )
    class_swallowed = sum(
        1
        for sub in ast.walk(node)
        if isinstance(sub, ast.ExceptHandler) and _is_swallowed_py_handler(sub)
    )
    raw_slice = lines[start - 1 : end]
    cls_sym = SymbolMetrics(
        qualified_name=qualified_name,
        kind="class",
        start_line=start,
        end_line=end,
        sloc=_count_sloc_prefix(raw_slice, "#"),
        cyclomatic_complexity=class_cyclomatic,
        cognitive_complexity=class_cognitive,
        max_nesting_depth=class_nesting,
        param_count=0,
        branch_count=class_branches,
        return_count=class_returns,
        type_escapes=class_ast_escapes + comment_escapes,
        swallowed_catches=class_swallowed,
        is_exported=not node.name.startswith("_"),
        method_count=len(methods),
        body_hash=_py_decorated_fingerprint(node, lines, end),
    )
    return cls_sym, methods


def _py_explicit_all_count(tree: ast.Module) -> int | None:
    for stmt in tree.body:
        if not isinstance(stmt, ast.Assign):
            continue
        if any(isinstance(t, ast.Name) and t.id == "__all__" for t in stmt.targets) and isinstance(
            stmt.value, (ast.List, ast.Tuple, ast.Set)
        ):
            return len(stmt.value.elts)
    return None


def _py_import_and_export_counts(tree: ast.Module) -> tuple[int, int]:
    imports: set[str] = set()
    for node in ast.walk(tree):
        if isinstance(node, ast.Import):
            imports.update(alias.name for alias in node.names)
        elif isinstance(node, ast.ImportFrom):
            imports.add(f"{'.' * node.level}{node.module or ''}")
    explicit_all = _py_explicit_all_count(tree)
    if explicit_all is not None:
        return len(imports), explicit_all
    public_defs = sum(
        1
        for stmt in tree.body
        if isinstance(stmt, (ast.FunctionDef, ast.AsyncFunctionDef, ast.ClassDef))
        and not stmt.name.startswith("_")
    )
    return len(imports), public_defs


def _py_call_name(node: ast.AST) -> tuple[str | None, str]:
    if isinstance(node, ast.Name):
        return None, node.id
    if isinstance(node, ast.Attribute):
        owner = node.value.id if isinstance(node.value, ast.Name) else None
        return owner, node.attr
    return None, ""


def _py_is_mock_node(node: ast.AST) -> bool:
    if isinstance(node, ast.Call):
        owner, name = _py_call_name(node.func)
        if name in _PY_MOCK_NAMES:
            return True
        if owner == "monkeypatch" and name in _PY_MONKEYPATCH_ATTRS:
            return True
        if owner == "mocker" and name in {"patch", "spy", "stub", "Mock", "MagicMock"}:
            return True
    return False


def _py_is_skip_node(node: ast.AST) -> bool:
    target = node.func if isinstance(node, ast.Call) else node
    _, name = _py_call_name(target)
    return name in _PY_SKIP_NAMES


def _py_is_sleep_call(node: ast.Call) -> bool:
    owner, name = _py_call_name(node.func)
    return name == "sleep" and owner in {None, "time", "asyncio", "trio", "anyio"}


def _py_test_func_stats(fn: ast.FunctionDef | ast.AsyncFunctionDef) -> tuple[int, int, int]:
    assertions = 0
    control_flow = 0
    for node in ast.walk(fn):
        if isinstance(node, ast.Assert):
            assertions += 1
        elif isinstance(node, ast.Call):
            _, name = _py_call_name(node.func)
            if name in _PY_ASSERT_CALLS:
                assertions += 1
        elif isinstance(node, (ast.If, ast.For, ast.AsyncFor, ast.While, ast.Try, ast.TryStar)):
            control_flow += 1
    is_method = bool(fn.args.args and fn.args.args[0].arg in {"self", "cls"})
    fixture_params = _py_param_count(fn.args, is_method=is_method)
    for dec in fn.decorator_list:
        if isinstance(dec, ast.Call):
            _, name = _py_call_name(dec.func)
            if name == "usefixtures":
                fixture_params += len(dec.args)
    return assertions, control_flow, fixture_params


def _py_testcase_aliases(tree: ast.Module) -> frozenset[str]:
    return frozenset(
        alias.asname or alias.name
        for node in ast.walk(tree)
        if isinstance(node, ast.ImportFrom)
        for alias in node.names
        if alias.name.endswith("TestCase")
    )


def _py_is_testcase_class(cls: ast.ClassDef, aliases: frozenset[str]) -> bool:
    for base in cls.bases:
        _, name = _py_call_name(base)
        if name.endswith("TestCase") or name in aliases:
            return True
    return False


def _py_collect_test_funcs(tree: ast.Module) -> list[ast.FunctionDef | ast.AsyncFunctionDef]:
    tests: list[ast.FunctionDef | ast.AsyncFunctionDef] = []
    aliases = _py_testcase_aliases(tree)
    for stmt in tree.body:
        if isinstance(stmt, (ast.FunctionDef, ast.AsyncFunctionDef)) and stmt.name.startswith(
            "test_"
        ):
            tests.append(stmt)
        elif isinstance(stmt, ast.ClassDef):
            if _py_is_testcase_class(stmt, aliases):
                prefix = "test"
            elif stmt.name.startswith("Test"):
                prefix = "test_"
            else:
                continue
            tests.extend(
                child
                for child in stmt.body
                if isinstance(child, (ast.FunctionDef, ast.AsyncFunctionDef))
                and child.name.startswith(prefix)
            )
    return tests


def _py_bare_skip_markers(markers: Sequence[ast.expr]) -> int:
    return sum(1 for m in markers if not isinstance(m, ast.Call) and _py_is_skip_node(m))


def _py_pytestmark_markers(node: ast.Assign | ast.AnnAssign) -> list[ast.expr]:
    targets = node.targets if isinstance(node, ast.Assign) else [node.target]
    if node.value is None or not any(
        isinstance(t, ast.Name) and t.id == "pytestmark" for t in targets
    ):
        return []
    if isinstance(node.value, (ast.List, ast.Tuple)):
        return list(node.value.elts)
    return [node.value]


def _py_func_decorator_markers(node: ast.FunctionDef | ast.AsyncFunctionDef) -> tuple[int, int]:
    skip_hits = _py_bare_skip_markers(node.decorator_list)
    fixture_depth = 0
    for dec in node.decorator_list:
        _, dec_name = _py_call_name(dec.func if isinstance(dec, ast.Call) else dec)
        if dec_name == "fixture":
            fixture_depth = max(fixture_depth, _py_param_count(node.args, is_method=False))
    return skip_hits, fixture_depth


def _py_file_test_markers(tree: ast.Module) -> tuple[int, int, int, int, int]:
    mock_count = 0
    private_imports = 0
    skip_xfail = 0
    sleep_markers = 0
    fixture_max = 0
    for node in ast.walk(tree):
        if isinstance(node, ast.ImportFrom):
            private_imports += sum(
                1
                for alias in node.names
                if alias.name.startswith("_") and not alias.name.startswith("__")
            )
        elif isinstance(node, ast.Call):
            mock_count += int(_py_is_mock_node(node))
            sleep_markers += int(_py_is_sleep_call(node))
            skip_xfail += int(_py_is_skip_node(node))
        elif isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef)):
            dec_skips, dec_fix = _py_func_decorator_markers(node)
            skip_xfail += dec_skips
            fixture_max = max(fixture_max, dec_fix)
        elif isinstance(node, ast.ClassDef):
            skip_xfail += _py_bare_skip_markers(node.decorator_list)
        elif isinstance(node, (ast.Assign, ast.AnnAssign)):
            skip_xfail += _py_bare_skip_markers(_py_pytestmark_markers(node))
    return mock_count, private_imports, skip_xfail, sleep_markers, fixture_max


def _analyze_python_tests(tree: ast.Module) -> TestQualityMetrics:
    test_funcs = _py_collect_test_funcs(tree)
    assertion_count = 0
    zero_assertion = 0
    control_flow = 0
    fixture_depth = 0
    for fn in test_funcs:
        asserts, cf, fix_depth = _py_test_func_stats(fn)
        assertion_count += asserts
        if asserts == 0:
            zero_assertion += 1
        control_flow += cf
        fixture_depth = max(fixture_depth, fix_depth)
    mock_count, private_imports, skip_xfail, sleep_markers, fix_max = _py_file_test_markers(tree)
    fixture_depth = max(fixture_depth, fix_max)
    return TestQualityMetrics(
        test_count=len(test_funcs),
        assertion_count=assertion_count,
        zero_assertion_tests=zero_assertion,
        in_test_control_flow=control_flow,
        fixture_depth=fixture_depth,
        mock_count=mock_count,
        mock_to_assertion_ratio=_mock_ratio(mock_count, assertion_count),
        private_symbol_imports=private_imports,
        skip_xfail_count=skip_xfail,
        sleep_wait_markers=sleep_markers,
    )


def _analyze_python(file_path: str, source: str, *, is_test: bool) -> FileSnapshot:
    lines = source.splitlines()
    try:
        tree = ast.parse(source)
    except SyntaxError:
        return FileSnapshot(
            file_path=file_path,
            language="python",
            is_test_file=is_test,
            sloc=_count_sloc_prefix(lines, "#"),
            total_lines=len(lines),
            import_fanout=0,
            export_count=0,
            type_escapes=_py_comment_type_escapes(lines, 1, len(lines)),
            swallowed_catches=0,
            symbols=(),
            test_quality=None,
            parse_error=True,
        )
    symbols: list[SymbolMetrics] = []
    for stmt in tree.body:
        if isinstance(stmt, (ast.FunctionDef, ast.AsyncFunctionDef)):
            symbols.append(_py_function_metrics(stmt, lines, stmt.name, is_method=False))
        elif isinstance(stmt, ast.ClassDef):
            cls_sym, methods = _py_class_metrics(stmt, lines, stmt.name)
            symbols.append(cls_sym)
            symbols.extend(methods)
    import_fanout, export_count = _py_import_and_export_counts(tree)
    ast_escapes = sum(
        1
        for node in ast.walk(tree)
        if _is_py_any_node(node) or (isinstance(node, ast.Call) and _is_py_cast_call(node))
    )
    comment_escapes = _py_comment_type_escapes(lines, 1, len(lines))
    swallowed = sum(
        1
        for node in ast.walk(tree)
        if isinstance(node, ast.ExceptHandler) and _is_swallowed_py_handler(node)
    )
    return FileSnapshot(
        file_path=file_path,
        language="python",
        is_test_file=is_test,
        sloc=_count_sloc_prefix(lines, "#"),
        total_lines=len(lines),
        import_fanout=import_fanout,
        export_count=export_count,
        type_escapes=ast_escapes + comment_escapes,
        swallowed_catches=swallowed,
        symbols=tuple(symbols),
        test_quality=_analyze_python_tests(tree) if is_test else None,
    )


# ---------------------------------------------------------------------------
# Shared brace-language scanner (TS/JS and Go)
# ---------------------------------------------------------------------------


@dataclass(slots=True)
class _StripState:
    in_block_comment: bool = False
    quote: str | None = None
    escape: bool = False
    last_code: str = ""


_REGEX_PREV_CHARS: Final = frozenset("(,=:[!&|?{};+-*%~^")
_REGEX_PREV_KEYWORD = re.compile(
    r"(?:^|[^\w$])(?:return|typeof|instanceof|in|of|new|delete|void|throw|case|do|else|yield|await)$"
)


def _regex_allowed(code_buf: Sequence[str], last_code: str) -> bool:
    prefix = "".join(code_buf).rstrip()
    if not prefix:
        return not last_code or last_code in _REGEX_PREV_CHARS
    return prefix[-1] in _REGEX_PREV_CHARS or bool(_REGEX_PREV_KEYWORD.search(prefix))


def _regex_literal_end(line: str, start: int) -> int | None:
    in_class = False
    idx = start + 1
    length = len(line)
    while idx < length:
        ch = line[idx]
        if ch == "\\":
            idx += 2
            continue
        if in_class:
            in_class = ch != "]"
        elif ch == "[":
            in_class = True
        elif ch == "/":
            idx += 1
            while idx < length and (line[idx].isalnum() or line[idx] == "_"):
                idx += 1
            return idx
        idx += 1
    return None


def _strip_quoted_char(
    ch: str,
    state: _StripState,
    *,
    backtick_escapes: bool,
) -> tuple[str, str, int]:
    if state.escape:
        state.escape = False
        return " ", "", 1
    if ch == "\\" and (state.quote != "`" or backtick_escapes):
        state.escape = True
        return " ", "", 1
    if ch == state.quote:
        state.quote = None
        return ch, "", 1
    return " ", "", 1


def _strip_line_char(
    ch: str,
    nxt: str,
    state: _StripState,
    *,
    backtick_escapes: bool,
) -> tuple[str, str, int]:
    """Process one char; returns (code_char, comment_char, advance)."""
    if state.in_block_comment:
        if ch == "*" and nxt == "/":
            state.in_block_comment = False
            return "  ", "*/", 2
        return " ", ch, 1
    if state.quote is not None:
        return _strip_quoted_char(ch, state, backtick_escapes=backtick_escapes)
    if ch == "/" and nxt == "*":
        state.in_block_comment = True
        return "  ", "/*", 2
    if ch in {"'", '"', "`"}:
        state.quote = ch
        return ch, "", 1
    return ch, "", 1


def _regex_literal_at(
    raw_line: str, idx: int, code_buf: Sequence[str], state: _StripState
) -> int | None:
    nxt = raw_line[idx + 1] if idx + 1 < len(raw_line) else ""
    if raw_line[idx] != "/" or nxt in {"/", "*"} or not _regex_allowed(code_buf, state.last_code):
        return None
    return _regex_literal_end(raw_line, idx)


def _strip_brace_line(
    raw_line: str,
    state: _StripState,
    *,
    backtick_escapes: bool,
    regex_literals: bool,
) -> tuple[str, str]:
    code_buf: list[str] = []
    comment_buf: list[str] = []
    idx = 0
    length = len(raw_line)
    while idx < length:
        ch = raw_line[idx]
        nxt = raw_line[idx + 1] if idx + 1 < length else ""
        in_code = not state.in_block_comment and state.quote is None
        if in_code and ch == "/" and nxt == "/":
            comment_buf.append(raw_line[idx:])
            break
        end = (
            _regex_literal_at(raw_line, idx, code_buf, state)
            if regex_literals and in_code
            else None
        )
        if end is not None:
            code_buf.append("/" + " " * (end - idx - 1))
            idx = end
            continue
        c_out, m_out, step = _strip_line_char(ch, nxt, state, backtick_escapes=backtick_escapes)
        code_buf.append(c_out)
        if m_out:
            comment_buf.append(m_out)
        idx += step
    if state.quote in {"'", '"'}:
        state.quote = None
        state.escape = False
    code_line = "".join(code_buf)
    stripped = code_line.rstrip()
    if stripped:
        state.last_code = stripped[-1]
    return code_line, "".join(comment_buf)


def _strip_brace_source(
    source: str,
    *,
    backtick_escapes: bool,
    regex_literals: bool = False,
) -> tuple[list[str], list[str]]:
    code_lines: list[str] = []
    comment_lines: list[str] = []
    state = _StripState()
    for raw_line in source.splitlines():
        code_line, comment_line = _strip_brace_line(
            raw_line, state, backtick_escapes=backtick_escapes, regex_literals=regex_literals
        )
        code_lines.append(code_line)
        comment_lines.append(comment_line)
    return code_lines, comment_lines


def _find_block_end(code_lines: Sequence[str], start_idx: int, start_col: int = 0) -> int:
    """Return 0-based inclusive end line index for block opening on or after start_idx."""
    balance = 0
    seen_open = False
    for idx in range(start_idx, len(code_lines)):
        line = code_lines[idx]
        for ch in line[start_col:] if idx == start_idx else line:
            if ch == "{":
                balance += 1
                seen_open = True
            elif ch == "}":
                balance -= 1
                if seen_open and balance <= 0:
                    return idx
    return len(code_lines) - 1 if code_lines else start_idx


def _find_call_end(code_lines: Sequence[str], start_idx: int, open_col: int) -> tuple[int, int]:
    depth = 0
    for idx in range(start_idx, len(code_lines)):
        line = code_lines[idx]
        first_col = open_col if idx == start_idx else 0
        for col in range(first_col, len(line)):
            if line[col] == "(":
                depth += 1
            elif line[col] == ")":
                depth -= 1
                if depth <= 0:
                    return idx, col
    last_idx = len(code_lines) - 1
    return last_idx, len(code_lines[last_idx]) if code_lines else 0


def _next_code_char(code_lines: Sequence[str], idx: int, col: int) -> tuple[int, int] | None:
    while idx < len(code_lines):
        line = code_lines[idx]
        while col < len(line):
            if not line[col].isspace():
                return idx, col
            col += 1
        idx, col = idx + 1, 0
    return None


def _find_chained_call_end(code_lines: Sequence[str], start_idx: int, open_col: int) -> int:
    end_idx, end_col = _find_call_end(code_lines, start_idx, open_col)
    following = _next_code_char(code_lines, end_idx, end_col + 1)
    while following is not None and code_lines[following[0]][following[1]] == "(":
        end_idx, end_col = _find_call_end(code_lines, *following)
        following = _next_code_char(code_lines, end_idx, end_col + 1)
    return end_idx


_TYPE_BRACE_PREV: Final = frozenset(":|&,")
_TYPE_BRACE_KEYWORDS: Final = ("interface", "struct")


def _signature_depth(line: str, col: int, depth: int, *, angle_generics: bool) -> int:
    ch = line[col]
    if ch in "([{" or (angle_generics and ch == "<"):
        return depth + 1
    closes_angle = angle_generics and ch == ">" and line[col - 1 : col] != "="
    if ch in ")]}" or closes_angle:
        return max(0, depth - 1)
    return depth


def _find_body_open(
    code_lines: Sequence[str],
    start_idx: int,
    *,
    angle_generics: bool,
) -> tuple[int, int] | None:
    depth = 0
    prev = ""
    for idx in range(start_idx, len(code_lines)):
        line = code_lines[idx]
        for col, ch in enumerate(line):
            if ch.isspace():
                continue
            if depth == 0 and ch == "{" and not _is_type_brace(line, col, prev):
                return idx, col
            depth = _signature_depth(line, col, depth, angle_generics=angle_generics)
            prev = ch
    return None


def _is_type_brace(line: str, col: int, prev: str) -> bool:
    return prev in _TYPE_BRACE_PREV or line[:col].rstrip().endswith(_TYPE_BRACE_KEYWORDS)


def _find_signature_block_end(
    code_lines: Sequence[str],
    start_idx: int,
    *,
    angle_generics: bool,
) -> int:
    opener = _find_body_open(code_lines, start_idx, angle_generics=angle_generics)
    if opener is None:
        return _find_block_end(code_lines, start_idx)
    return _find_block_end(code_lines, opener[0], opener[1])


_MAX_SIGNATURE_LINES: Final = 32
_SIGNATURE_TERMINATORS: Final = ("{", ";", "=>")
_SIGNATURE_CONTINUE_START: Final = ("{", ":", "=>", "|", "&", "extends ", "implements ")
_SIGNATURE_CONTINUE_END: Final = (":", "|", "&")


def _signature_continues(line: str, next_line: str) -> bool:
    tail = line[line.rfind(")") + 1 :]
    if any(token in tail for token in _SIGNATURE_TERMINATORS):
        return False
    return next_line.lstrip().startswith(_SIGNATURE_CONTINUE_START) or tail.rstrip().endswith(
        _SIGNATURE_CONTINUE_END
    )


def _signature_open_delims(
    line: str, parens: int, angles: int, *, angle_generics: bool
) -> tuple[int, int]:
    for col, ch in enumerate(line):
        if ch == "(":
            parens += 1
        elif ch == ")":
            parens -= 1
        elif not angle_generics:
            continue
        elif ch == "<" and line[col + 1 : col + 2] not in {" ", "\t", "=", "<"}:
            angles += 1
        elif ch == ">" and angles > 0 and line[col - 1 : col] != "=":
            angles -= 1
    return parens, angles


def _joined_signature(
    code_lines: Sequence[str], start_idx: int, *, angle_generics: bool
) -> tuple[str, int]:
    parens = angles = 0
    parts: list[str] = []
    last = min(len(code_lines), start_idx + _MAX_SIGNATURE_LINES) - 1
    for idx in range(start_idx, last + 1):
        line = code_lines[idx]
        parts.append(line)
        parens, angles = _signature_open_delims(line, parens, angles, angle_generics=angle_generics)
        if (
            parens <= 0
            and angles <= 0
            and (idx == last or not _signature_continues(line, code_lines[idx + 1]))
        ):
            return " ".join(parts), idx
    return code_lines[start_idx], start_idx


@dataclass(slots=True)
class _BraceMetrics:
    cyclomatic: int = 1
    cognitive: int = 0
    max_nesting: int = 0
    branches: int = 0
    returns: int = 0


def _score_brace_line(
    line: str,
    control_depth: int,
    metrics: _BraceMetrics,
    *,
    count_ternary: bool,
) -> bool:
    """Score control-flow tokens on one stripped line; returns True if it opens control nesting."""
    stripped = line.strip()
    if not stripped:
        return False
    metrics.returns += len(_BRACE_RETURN.findall(stripped))
    bool_ops = len(_BRACE_BOOL_OP.findall(stripped))
    if bool_ops:
        metrics.cyclomatic += bool_ops
        metrics.cognitive += 1
    if count_ternary:
        ternaries = len(_BRACE_TERNARY.findall(stripped))
        if ternaries:
            metrics.cyclomatic += ternaries
            metrics.branches += ternaries
            metrics.cognitive += ternaries * (1 + control_depth)
    if _BRACE_CASE.match(stripped):
        metrics.cyclomatic += 1
        metrics.branches += 1
    has_else_if = bool(_BRACE_ELSE_IF.search(stripped))
    if has_else_if:
        metrics.cyclomatic += 1
        metrics.branches += 1
        metrics.cognitive += 1
        return True
    cleaned_line = _BRACE_ELSE_IF.sub("", stripped)
    ctrl_matches = _BRACE_CONTROL.findall(cleaned_line)
    if ctrl_matches:
        for _ in ctrl_matches:
            metrics.cyclomatic += 1
            metrics.branches += 1
            metrics.cognitive += 1 + control_depth
        return True
    if _BRACE_ELSE.search(cleaned_line):
        metrics.cognitive += 1
        return True
    return False


def _brace_body_start(
    code_lines: Sequence[str], start_idx: int, *, angle_generics: bool
) -> tuple[int, int] | None:
    opener = _find_body_open(code_lines, start_idx, angle_generics=angle_generics)
    return None if opener is None else (opener[0], opener[1] + 1)


def _analyze_brace_body(
    code_lines: Sequence[str],
    body_start: tuple[int, int] | None,
    end_idx: int,
    *,
    count_ternary: bool,
) -> _BraceMetrics:
    metrics = _BraceMetrics()
    if body_start is None or body_start[0] > end_idx:
        return metrics
    start_idx, body_col = body_start
    stack: list[bool] = []
    control_depth = 0
    for idx in range(start_idx, end_idx + 1):
        line = code_lines[idx][body_col:] if idx == start_idx else code_lines[idx]
        is_control = _score_brace_line(line, control_depth, metrics, count_ternary=count_ternary)
        pending_control = is_control
        for ch in line:
            if ch == "{":
                stack.append(pending_control)
                if pending_control:
                    control_depth += 1
                    metrics.max_nesting = max(metrics.max_nesting, control_depth)
                    pending_control = False
            elif ch == "}":
                if stack and stack.pop():
                    control_depth = max(0, control_depth - 1)
    return metrics


# ---------------------------------------------------------------------------
# TypeScript / JavaScript analyzer
# ---------------------------------------------------------------------------


def _ts_type_escapes(code_slice: Sequence[str], comment_slice: Sequence[str]) -> int:
    code_hits = sum(len(_TS_ANY_CODE.findall(line)) for line in code_slice)
    comment_hits = sum(len(_TS_TYPE_ESCAPE_COMMENT.findall(line)) for line in comment_slice)
    return code_hits + comment_hits


def _ts_swallowed_catches(code_slice: Sequence[str]) -> int:
    return len(_TS_EMPTY_CATCH.findall("\n".join(code_slice)))


def _ts_import_and_export_counts(source: str, code_lines: Sequence[str]) -> tuple[int, int]:
    imports: set[str] = set()
    imports.update(_TS_IMPORT_FROM.findall(source))
    imports.update(_TS_IMPORT_BARE.findall(source))
    imports.update(_TS_REQUIRE.findall(source))
    code_text = "\n".join(code_lines)
    exports = len(_TS_EXPORT_DECL.findall(code_text))
    return len(imports), exports


def _ts_build_symbol(
    code_lines: Sequence[str],
    comment_lines: Sequence[str],
    raw_lines: Sequence[str],
    header: tuple[str, str, int, int, int, bool],
    expr_body: tuple[int, int] | None = None,
) -> SymbolMetrics:
    qname, kind, start_idx, end_idx, param_count, is_exported = header
    if expr_body is None:
        expr_body = _brace_body_start(code_lines, start_idx, angle_generics=True)
    body = _analyze_brace_body(code_lines, expr_body, end_idx, count_ternary=True)
    code_slice = code_lines[start_idx : end_idx + 1]
    comment_slice = comment_lines[start_idx : end_idx + 1]
    return SymbolMetrics(
        qualified_name=qname,
        kind=kind,
        start_line=start_idx + 1,
        end_line=end_idx + 1,
        sloc=_count_sloc_prefix(code_slice, None),
        cyclomatic_complexity=body.cyclomatic,
        cognitive_complexity=body.cognitive,
        max_nesting_depth=body.max_nesting,
        param_count=param_count,
        branch_count=body.branches,
        return_count=body.returns,
        type_escapes=_ts_type_escapes(code_slice, comment_slice),
        swallowed_catches=_ts_swallowed_catches(code_slice),
        is_exported=is_exported,
        body_hash=_source_fingerprint(raw_lines[start_idx : end_idx + 1]),
    )


def _ts_extract_class(
    code_lines: Sequence[str],
    comment_lines: Sequence[str],
    raw_lines: Sequence[str],
    start_idx: int,
    match: re.Match[str],
) -> tuple[SymbolMetrics, list[SymbolMetrics], int]:
    class_name = match.group(2)
    opener = _find_body_open(code_lines, start_idx, angle_generics=True)
    end_idx = (
        _find_block_end(code_lines, opener[0], opener[1])
        if opener is not None
        else _find_block_end(code_lines, start_idx)
    )
    methods: list[SymbolMetrics] = []
    depth = 1
    idx = (opener[0] if opener is not None else start_idx) + 1
    while idx < end_idx:
        line = code_lines[idx]
        if depth == 1:
            method_match = _TS_METHOD_RE.match(
                _joined_signature(code_lines, idx, angle_generics=True)[0]
            )
            if method_match and method_match.group(1) not in _TS_CONTROL_KEYWORDS:
                m_end = _find_signature_block_end(code_lines, idx, angle_generics=True)
                methods.append(
                    _ts_build_symbol(
                        code_lines,
                        comment_lines,
                        raw_lines,
                        (
                            f"{class_name}.{method_match.group(1)}",
                            "method",
                            idx,
                            m_end,
                            _count_params(method_match.group(2)),
                            not method_match.group(1).startswith("_"),
                        ),
                    )
                )
                idx = m_end + 1
                continue
        depth += line.count("{") - line.count("}")
        idx += 1
    code_slice = code_lines[start_idx : end_idx + 1]
    comment_slice = comment_lines[start_idx : end_idx + 1]
    cls_sym = SymbolMetrics(
        qualified_name=class_name,
        kind="class",
        start_line=start_idx + 1,
        end_line=end_idx + 1,
        sloc=_count_sloc_prefix(code_slice, None),
        cyclomatic_complexity=max(1, sum(m.cyclomatic_complexity - 1 for m in methods) + 1),
        cognitive_complexity=sum(m.cognitive_complexity for m in methods),
        max_nesting_depth=max((m.max_nesting_depth for m in methods), default=0),
        param_count=0,
        branch_count=sum(m.branch_count for m in methods),
        return_count=sum(m.return_count for m in methods),
        type_escapes=_ts_type_escapes(code_slice, comment_slice),
        swallowed_catches=_ts_swallowed_catches(code_slice),
        is_exported=bool(match.group(1)),
        method_count=len(methods),
        body_hash=_source_fingerprint(raw_lines[start_idx : end_idx + 1]),
    )
    return cls_sym, methods, end_idx


_TS_EXPR_CONTINUE_END: Final = ("=>", "?", ":", "&&", "||", "??", "+", "-", "*", "/", ",", "=", "(")
_TS_EXPR_CONTINUE_START: Final = ("?", ":", ".", "&&", "||", "??", "+", "-", "*", "/")


def _find_arrow_body_start(code_lines: Sequence[str], start_idx: int) -> tuple[int, int]:
    depth = 0
    for idx in range(start_idx, len(code_lines)):
        line = code_lines[idx]
        for col, ch in enumerate(line):
            if ch == "(":
                depth += 1
            elif ch == ")":
                depth -= 1
            elif depth == 0 and line.startswith("=>", col):
                return idx, col + 2
    return start_idx, len(code_lines[start_idx])


def _find_expression_end(code_lines: Sequence[str], start_idx: int, start_col: int) -> int:
    depth = 0
    last = len(code_lines) - 1
    for idx in range(start_idx, last + 1):
        line = code_lines[idx]
        for ch in line[start_col:] if idx == start_idx else line:
            if ch in "([{":
                depth += 1
            elif ch in ")]}":
                depth -= 1
            elif ch == ";" and depth <= 0:
                return idx
        if depth > 0:
            continue
        tail = (line[start_col:] if idx == start_idx else line).strip()
        if not tail or tail.endswith(_TS_EXPR_CONTINUE_END):
            continue
        nxt = next((s for j in range(idx + 1, last + 1) if (s := code_lines[j].strip())), "")
        if not nxt.startswith(_TS_EXPR_CONTINUE_START):
            return idx
    return last


def _ts_match_top_func(
    code_lines: Sequence[str], idx: int
) -> tuple[str, int, bool, tuple[int, int] | None] | None:
    sig, sig_end = _joined_signature(code_lines, idx, angle_generics=True)
    if sig.rstrip().endswith("=>") and sig_end + 1 < len(code_lines):
        sig_end += 1
        sig = f"{sig} {code_lines[sig_end]}"
    fn_match = _TS_FUNC_RE.match(sig)
    if fn_match:
        return fn_match.group(2), _count_params(fn_match.group(3)), bool(fn_match.group(1)), None
    arr_match = _TS_ARROW_BLOCK_RE.match(sig)
    if arr_match:
        params = (
            arr_match.group(3) if arr_match.group(3) is not None else (arr_match.group(4) or "")
        )
        return arr_match.group(2), _count_params(params), bool(arr_match.group(1)), None
    expr_match = _TS_ARROW_EXPR_RE.match(sig)
    if expr_match:
        params = (
            expr_match.group(3) if expr_match.group(3) is not None else (expr_match.group(4) or "")
        )
        body_start = _find_arrow_body_start(code_lines, idx)
        return expr_match.group(2), _count_params(params), bool(expr_match.group(1)), body_start
    return None


def _ts_extract_symbols(
    code_lines: Sequence[str],
    comment_lines: Sequence[str],
    raw_lines: Sequence[str],
) -> list[SymbolMetrics]:
    symbols: list[SymbolMetrics] = []
    depth = 0
    idx = 0
    while idx < len(code_lines):
        line = code_lines[idx]
        if depth == 0:
            cls_match = _TS_CLASS_RE.match(
                _joined_signature(code_lines, idx, angle_generics=True)[0]
            )
            if cls_match:
                cls_sym, methods, end_idx = _ts_extract_class(
                    code_lines, comment_lines, raw_lines, idx, cls_match
                )
                symbols.append(cls_sym)
                symbols.extend(methods)
                idx = end_idx + 1
                continue
            fn_info = _ts_match_top_func(code_lines, idx)
            if fn_info is not None:
                name, params, is_exported, expr_body = fn_info
                end_idx = (
                    _find_signature_block_end(code_lines, idx, angle_generics=True)
                    if expr_body is None
                    else _find_expression_end(code_lines, *expr_body)
                )
                symbols.append(
                    _ts_build_symbol(
                        code_lines,
                        comment_lines,
                        raw_lines,
                        (name, "function", idx, end_idx, params, is_exported),
                        expr_body,
                    )
                )
                idx = end_idx + 1
                continue
        depth = max(0, depth + line.count("{") - line.count("}"))
        idx += 1
    return symbols


def _ts_private_import_count(source: str) -> int:
    count = 0
    for block in _TS_PRIVATE_IMPORT.findall(source):
        for item in block.split(","):
            ident = item.strip().split(" as ")[0].strip()
            if ident.startswith("_") and len(ident) > 1:
                count += 1
    return count


def _ts_scan_test_blocks(code_lines: Sequence[str]) -> tuple[int, int, int, int, int]:
    test_count = 0
    assertion_count = 0
    zero_assertion = 0
    control_flow = 0
    describe_depth = 0
    idx = 0
    while idx < len(code_lines):
        line = code_lines[idx]
        if _TS_DESCRIBE_RE.search(line):
            describe_depth += 1
        test_match = _TS_TEST_START_RE.search(line)
        if test_match:
            end_idx = _find_chained_call_end(code_lines, idx, test_match.end() - 1)
            block = "\n".join(code_lines[idx : end_idx + 1])
            test_count += 1
            asserts = len(_TS_ASSERT_RE.findall(block))
            assertion_count += asserts
            has_callback = "=>" in block or "function" in block
            zero_assertion += int(asserts == 0 and has_callback)
            control_flow += len(_TS_TEST_CF_RE.findall(block))
            idx = end_idx + 1
            continue
        idx += 1
    return test_count, assertion_count, zero_assertion, control_flow, describe_depth


def _analyze_ts_tests(code_lines: Sequence[str], source: str) -> TestQualityMetrics:
    test_count, assertion_count, zero_assertion, control_flow, desc_depth = _ts_scan_test_blocks(
        code_lines
    )
    code_text = "\n".join(code_lines)
    mock_count = len(_TS_MOCK_RE.findall(code_text))
    return TestQualityMetrics(
        test_count=test_count,
        assertion_count=assertion_count,
        zero_assertion_tests=zero_assertion,
        in_test_control_flow=control_flow,
        fixture_depth=desc_depth + len(_TS_HOOK_RE.findall(code_text)),
        mock_count=mock_count,
        mock_to_assertion_ratio=_mock_ratio(mock_count, assertion_count),
        private_symbol_imports=_ts_private_import_count(source),
        skip_xfail_count=len(_TS_SKIP_RE.findall(code_text)),
        sleep_wait_markers=len(_TS_SLEEP_RE.findall(code_text)),
    )


def _analyze_ts_js(file_path: str, source: str, language: str, *, is_test: bool) -> FileSnapshot:
    raw_lines = source.splitlines()
    code_lines, comment_lines = _strip_brace_source(
        source, backtick_escapes=True, regex_literals=True
    )
    symbols = _ts_extract_symbols(code_lines, comment_lines, raw_lines)
    import_fanout, export_count = _ts_import_and_export_counts(source, code_lines)
    return FileSnapshot(
        file_path=file_path,
        language=language,
        is_test_file=is_test,
        sloc=_count_sloc_prefix(code_lines, None),
        total_lines=len(code_lines),
        import_fanout=import_fanout,
        export_count=export_count,
        type_escapes=_ts_type_escapes(code_lines, comment_lines),
        swallowed_catches=_ts_swallowed_catches(code_lines),
        symbols=tuple(symbols),
        test_quality=_analyze_ts_tests(code_lines, source) if is_test else None,
    )


# ---------------------------------------------------------------------------
# Go analyzer
# ---------------------------------------------------------------------------


def _go_import_fanout(source: str) -> int:
    imports: set[str] = set(_GO_SINGLE_IMPORT.findall(source))
    for block in _GO_IMPORT_BLOCK.findall(source):
        imports.update(_GO_QUOTED_STR.findall(block))
    return len(imports)


def _go_type_escapes(comment_slice: Sequence[str]) -> int:
    return sum(len(_GO_NOLINT_COMMENT.findall(line)) for line in comment_slice)


def _go_swallowed_catches(code_slice: Sequence[str]) -> int:
    count = 0
    for line in code_slice:
        stripped = line.strip()
        if not stripped or stripped.startswith("for "):
            continue
        if _GO_IGNORED_ERR.search(stripped):
            count += 1
    return count


def _go_extract_symbols(
    code_lines: Sequence[str],
    comment_lines: Sequence[str],
    raw_lines: Sequence[str],
) -> list[SymbolMetrics]:
    symbols: list[SymbolMetrics] = []
    method_counts: dict[str, int] = {}
    depth = 0
    idx = 0
    while idx < len(code_lines):
        line = code_lines[idx]
        if depth == 0:
            sym, end_idx, receiver = _go_match_top_symbol(code_lines, comment_lines, raw_lines, idx)
            if sym is not None:
                symbols.append(sym)
                if receiver:
                    method_counts[receiver] = method_counts.get(receiver, 0) + 1
                idx = end_idx + 1
                continue
        depth = max(0, depth + line.count("{") - line.count("}"))
        idx += 1
    return [
        replace(sym, method_count=method_counts.get(sym.qualified_name, 0))
        if sym.kind == "struct"
        else sym
        for sym in symbols
    ]


def _go_match_top_symbol(
    code_lines: Sequence[str],
    comment_lines: Sequence[str],
    raw_lines: Sequence[str],
    idx: int,
) -> tuple[SymbolMetrics | None, int, str]:
    line, _ = _joined_signature(code_lines, idx, angle_generics=False)
    m_match = _GO_METHOD_RE.match(line)
    if m_match:
        receiver, name, params = m_match.group(1), m_match.group(2), m_match.group(3)
        end_idx = _find_signature_block_end(code_lines, idx, angle_generics=False)
        header = (
            f"{receiver}.{name}",
            "method",
            idx,
            end_idx,
            _count_params(params),
            name[:1].isupper(),
        )
        sym = _go_build_symbol(code_lines, comment_lines, raw_lines, header)
        return sym, end_idx, receiver
    f_match = _GO_FUNC_RE.match(line)
    if f_match:
        name, params = f_match.group(1), f_match.group(2)
        end_idx = _find_signature_block_end(code_lines, idx, angle_generics=False)
        sym = _go_build_symbol(
            code_lines,
            comment_lines,
            raw_lines,
            (name, "function", idx, end_idx, _count_params(params), name[:1].isupper()),
        )
        return sym, end_idx, ""
    s_match = _GO_STRUCT_RE.match(line)
    if s_match:
        name = s_match.group(1)
        end_idx = _find_block_end(code_lines, idx)
        code_slice = code_lines[idx : end_idx + 1]
        comment_slice = comment_lines[idx : end_idx + 1]
        sym = SymbolMetrics(
            qualified_name=name,
            kind="struct",
            start_line=idx + 1,
            end_line=end_idx + 1,
            sloc=_count_sloc_prefix(code_slice, None),
            cyclomatic_complexity=1,
            cognitive_complexity=0,
            max_nesting_depth=0,
            param_count=0,
            branch_count=0,
            return_count=0,
            type_escapes=_go_type_escapes(comment_slice),
            swallowed_catches=0,
            is_exported=name[:1].isupper(),
            body_hash=_source_fingerprint(raw_lines[idx : end_idx + 1]),
        )
        return sym, end_idx, ""
    return None, idx, ""


def _go_build_symbol(
    code_lines: Sequence[str],
    comment_lines: Sequence[str],
    raw_lines: Sequence[str],
    header: tuple[str, str, int, int, int, bool],
) -> SymbolMetrics:
    qname, kind, start_idx, end_idx, param_count, is_exported = header
    body = _analyze_brace_body(
        code_lines,
        _brace_body_start(code_lines, start_idx, angle_generics=False),
        end_idx,
        count_ternary=False,
    )
    code_slice = code_lines[start_idx : end_idx + 1]
    comment_slice = comment_lines[start_idx : end_idx + 1]
    return SymbolMetrics(
        qualified_name=qname,
        kind=kind,
        start_line=start_idx + 1,
        end_line=end_idx + 1,
        sloc=_count_sloc_prefix(code_slice, None),
        cyclomatic_complexity=body.cyclomatic,
        cognitive_complexity=body.cognitive,
        max_nesting_depth=body.max_nesting,
        param_count=param_count,
        branch_count=body.branches,
        return_count=body.returns,
        type_escapes=_go_type_escapes(comment_slice),
        swallowed_catches=_go_swallowed_catches(code_slice),
        is_exported=is_exported,
        body_hash=_source_fingerprint(raw_lines[start_idx : end_idx + 1]),
    )


def _analyze_go_tests(
    code_lines: Sequence[str],
    symbols: Sequence[SymbolMetrics],
) -> TestQualityMetrics:
    test_syms = [
        sym for sym in symbols if sym.kind == "function" and sym.qualified_name.startswith("Test")
    ]
    assertion_count = 0
    zero_assertion = 0
    control_flow = 0
    for sym in test_syms:
        block = "\n".join(code_lines[sym.start_line - 1 : sym.end_line])
        asserts = len(_GO_ASSERT_RE.findall(block))
        assertion_count += asserts
        if asserts == 0:
            zero_assertion += 1
        control_flow += len(_GO_TEST_CF_RE.findall(block))
    code_text = "\n".join(code_lines)
    mock_count = len(_GO_MOCK_RE.findall(code_text))
    skip_count = len(_GO_SKIP_RE.findall(code_text))
    sleep_count = len(_GO_SLEEP_RE.findall(code_text))
    fixture_depth = len(_GO_HELPER_RE.findall(code_text))
    return TestQualityMetrics(
        test_count=len(test_syms),
        assertion_count=assertion_count,
        zero_assertion_tests=zero_assertion,
        in_test_control_flow=control_flow,
        fixture_depth=fixture_depth,
        mock_count=mock_count,
        mock_to_assertion_ratio=_mock_ratio(mock_count, assertion_count),
        private_symbol_imports=0,
        skip_xfail_count=skip_count,
        sleep_wait_markers=sleep_count,
    )


def _analyze_go(file_path: str, source: str, *, is_test: bool) -> FileSnapshot:
    raw_lines = source.splitlines()
    code_lines, comment_lines = _strip_brace_source(source, backtick_escapes=False)
    symbols = _go_extract_symbols(code_lines, comment_lines, raw_lines)
    export_count = sum(1 for sym in symbols if sym.is_exported)
    return FileSnapshot(
        file_path=file_path,
        language="go",
        is_test_file=is_test,
        sloc=_count_sloc_prefix(code_lines, None),
        total_lines=len(code_lines),
        import_fanout=_go_import_fanout(source),
        export_count=export_count,
        type_escapes=_go_type_escapes(comment_lines),
        swallowed_catches=_go_swallowed_catches(code_lines),
        symbols=tuple(symbols),
        test_quality=_analyze_go_tests(code_lines, symbols) if is_test else None,
    )


# ---------------------------------------------------------------------------
# Lightweight analyzers (Shell / SQL / Markdown / unknown)
# ---------------------------------------------------------------------------


def _lightweight_symbol(
    name: str, kind: str, body: Sequence[str], start: int, comment_prefix: str | None
) -> SymbolMetrics:
    return SymbolMetrics(
        qualified_name=name,
        kind=kind,
        start_line=start + 1,
        end_line=start + len(body),
        sloc=_count_sloc_prefix(body, comment_prefix),
        cyclomatic_complexity=1,
        cognitive_complexity=0,
        max_nesting_depth=0,
        param_count=0,
        branch_count=0,
        return_count=0,
        type_escapes=0,
        swallowed_catches=0,
        body_hash=_source_fingerprint(body),
    )


def _shell_function_end(lines: Sequence[str], start: int, limit: int) -> int:
    depth = 0
    for idx in range(start, limit):
        if lines[idx].lstrip().startswith("#"):
            continue
        depth += lines[idx].count("{") - lines[idx].count("}")
        if depth <= 0:
            return idx
    return limit - 1


def _sql_section_end(lines: Sequence[str], start: int, limit: int) -> int:
    for idx in range(start, limit):
        if lines[idx].split("--", 1)[0].rstrip().endswith(";"):
            return idx
    return limit - 1


def _markdown_section_end(_lines: Sequence[str], _start: int, limit: int) -> int:
    return limit - 1


@dataclass(frozen=True)
class _LightweightRule:
    pattern: re.Pattern[str]
    name_group: tuple[int, ...]
    kind: str
    comment_prefix: str | None
    find_end: Callable[[Sequence[str], int, int], int]


_LIGHTWEIGHT_RULES: Final[dict[str, _LightweightRule]] = {
    "shell": _LightweightRule(_SHELL_FUNC_RE, (1, 2), "function", "#", _shell_function_end),
    "sql": _LightweightRule(_SQL_SECTION_RE, (1,), "section", "--", _sql_section_end),
    "markdown": _LightweightRule(_MD_HEADING_RE, (2,), "section", None, _markdown_section_end),
}


def _lightweight_symbols(lines: Sequence[str], rule: _LightweightRule) -> list[SymbolMetrics]:
    starts: list[tuple[str, int]] = []
    for idx, line in enumerate(lines):
        match = rule.pattern.match(line)
        if match:
            name = next(g for g in (match.group(i) for i in rule.name_group) if g)
            starts.append((name.strip(), idx))
    symbols: list[SymbolMetrics] = []
    for pos, (name, start) in enumerate(starts):
        limit = starts[pos + 1][1] if pos + 1 < len(starts) else len(lines)
        end = rule.find_end(lines, start, limit)
        body = lines[start : end + 1]
        symbols.append(_lightweight_symbol(name, rule.kind, body, start, rule.comment_prefix))
    return symbols


def _analyze_lightweight(file_path: str, source: str, language: str) -> FileSnapshot:
    lines = source.splitlines()
    rule = _LIGHTWEIGHT_RULES.get(language)
    sloc = _count_sloc_prefix(lines, rule.comment_prefix if rule else None)
    symbols = _lightweight_symbols(lines, rule) if rule else []
    return FileSnapshot(
        file_path=file_path,
        language=language,
        is_test_file=False,
        sloc=sloc,
        total_lines=len(lines),
        import_fanout=0,
        export_count=len(symbols),
        type_escapes=0,
        swallowed_catches=0,
        symbols=tuple(symbols),
        test_quality=None,
    )


# ---------------------------------------------------------------------------
# Public entrypoints
# ---------------------------------------------------------------------------


def analyze_source(path: str | Path, source: str) -> FileSnapshot:
    file_path = Path(path).as_posix()
    language = detect_language(file_path)
    test_flag = is_test_file(file_path)
    if language == "python":
        return _analyze_python(file_path, source, is_test=test_flag)
    if language in {"typescript", "javascript"}:
        return _analyze_ts_js(file_path, source, language, is_test=test_flag)
    if language == "go":
        return _analyze_go(file_path, source, is_test=test_flag)
    return _analyze_lightweight(file_path, source, language)


def _symbol_changed(before: SymbolMetrics, after: SymbolMetrics) -> bool:
    return (
        before.kind != after.kind
        or before.sloc != after.sloc
        or before.cyclomatic_complexity != after.cyclomatic_complexity
        or before.cognitive_complexity != after.cognitive_complexity
        or before.max_nesting_depth != after.max_nesting_depth
        or before.param_count != after.param_count
        or before.branch_count != after.branch_count
        or before.return_count != after.return_count
        or before.type_escapes != after.type_escapes
        or before.swallowed_catches != after.swallowed_catches
        or before.method_count != after.method_count
        or before.is_exported != after.is_exported
        or before.body_hash != after.body_hash
    )


def _build_delta(
    meta: tuple[str, str, bool],
    before: SymbolMetrics | None,
    after: SymbolMetrics | None,
) -> SymbolDelta:
    file_path, language, is_test = meta
    if before is None and after is not None:
        return SymbolDelta(
            file_path=file_path,
            language=language,
            is_test_file=is_test,
            qualified_name=after.qualified_name,
            kind=after.kind,
            change_type="created",
            before_sloc=None,
            after_sloc=after.sloc,
            delta_sloc=after.sloc,
            before_cyclomatic=None,
            after_cyclomatic=after.cyclomatic_complexity,
            delta_cyclomatic=after.cyclomatic_complexity,
            before_cognitive=None,
            after_cognitive=after.cognitive_complexity,
            delta_cognitive=after.cognitive_complexity,
            before_max_nesting=None,
            after_max_nesting=after.max_nesting_depth,
            delta_max_nesting=after.max_nesting_depth,
            before_param_count=None,
            after_param_count=after.param_count,
            before_type_escapes=None,
            after_type_escapes=after.type_escapes,
            delta_type_escapes=after.type_escapes,
            before_swallowed_catches=None,
            after_swallowed_catches=after.swallowed_catches,
            delta_swallowed_catches=after.swallowed_catches,
        )
    if before is not None and after is None:
        return SymbolDelta(
            file_path=file_path,
            language=language,
            is_test_file=is_test,
            qualified_name=before.qualified_name,
            kind=before.kind,
            change_type="deleted",
            before_sloc=before.sloc,
            after_sloc=None,
            delta_sloc=-before.sloc,
            before_cyclomatic=before.cyclomatic_complexity,
            after_cyclomatic=None,
            delta_cyclomatic=-before.cyclomatic_complexity,
            before_cognitive=before.cognitive_complexity,
            after_cognitive=None,
            delta_cognitive=-before.cognitive_complexity,
            before_max_nesting=before.max_nesting_depth,
            after_max_nesting=None,
            delta_max_nesting=-before.max_nesting_depth,
            before_param_count=before.param_count,
            after_param_count=None,
            before_type_escapes=before.type_escapes,
            after_type_escapes=None,
            delta_type_escapes=-before.type_escapes,
            before_swallowed_catches=before.swallowed_catches,
            after_swallowed_catches=None,
            delta_swallowed_catches=-before.swallowed_catches,
        )
    assert before is not None
    assert after is not None
    return SymbolDelta(
        file_path=file_path,
        language=language,
        is_test_file=is_test,
        qualified_name=after.qualified_name,
        kind=after.kind,
        change_type="modified",
        before_sloc=before.sloc,
        after_sloc=after.sloc,
        delta_sloc=after.sloc - before.sloc,
        before_cyclomatic=before.cyclomatic_complexity,
        after_cyclomatic=after.cyclomatic_complexity,
        delta_cyclomatic=after.cyclomatic_complexity - before.cyclomatic_complexity,
        before_cognitive=before.cognitive_complexity,
        after_cognitive=after.cognitive_complexity,
        delta_cognitive=after.cognitive_complexity - before.cognitive_complexity,
        before_max_nesting=before.max_nesting_depth,
        after_max_nesting=after.max_nesting_depth,
        delta_max_nesting=after.max_nesting_depth - before.max_nesting_depth,
        before_param_count=before.param_count,
        after_param_count=after.param_count,
        before_type_escapes=before.type_escapes,
        after_type_escapes=after.type_escapes,
        delta_type_escapes=after.type_escapes - before.type_escapes,
        before_swallowed_catches=before.swallowed_catches,
        after_swallowed_catches=after.swallowed_catches,
        delta_swallowed_catches=after.swallowed_catches - before.swallowed_catches,
    )


def diff_file_snapshots(
    before: FileSnapshot | None,
    after: FileSnapshot | None,
) -> list[SymbolDelta]:
    if before is None and after is None:
        return []
    if (before is not None and before.parse_error) or (after is not None and after.parse_error):
        return []
    anchor = after if after is not None else before
    assert anchor is not None
    meta = (anchor.file_path, anchor.language, anchor.is_test_file)
    before_map = {sym.qualified_name: sym for sym in before.symbols} if before is not None else {}
    after_map = {sym.qualified_name: sym for sym in after.symbols} if after is not None else {}
    deltas: list[SymbolDelta] = []
    for name, after_sym in after_map.items():
        before_sym = before_map.get(name)
        if before_sym is None or _symbol_changed(before_sym, after_sym):
            deltas.append(_build_delta(meta, before_sym, after_sym))
    for name, before_sym in before_map.items():
        if name not in after_map:
            deltas.append(_build_delta(meta, before_sym, None))
    return deltas
