#!/usr/bin/env python3
from __future__ import annotations

import ast
import re
import sys
from dataclasses import dataclass
from pathlib import Path

from gates.git import GitError, tracked_files
from gates.proof.settings import SettingsError, SuiteLayout, load_proofs, suite_layout

RULE = "TEST.no-self-mocking"
MONKEYPATCH = "monkeypatch"
PATCH_METHODS = frozenset({"setattr", "delattr", "setitem", "delitem"})
BUILTIN_PATCHERS = frozenset({"setattr", "delattr"})
MOCK_FACTORIES = frozenset({"Mock", "MagicMock", "NonCallableMock", "AsyncMock", "create_autospec"})
MOCK_PATCHERS = frozenset({"patch", "object", "dict", "multiple"})
INPUT_FIX = (
    "a production input of the code under test (a parameter with a production default, "
    "or a field on its options or probes object)"
)
TS_PATTERNS = (
    re.compile(r"\bmock\.module\s*\("),
    re.compile(r"\bspyOn\s*\("),
    re.compile(r"\b(?:vi|jest)\.(?:mock|spyOn|doMock)\s*\("),
)
TS_MODULE = re.compile(
    r"\b(?:mock\.module|(?:vi|jest)\.(?:mock|doMock))\s*\(\s*(['\"`])(?P<module>[^'\"`]+)\1"
)
TS_SPY = re.compile(r"\bspyOn\s*\(\s*(?P<owner>[\w$.]+)\s*,\s*(['\"`])(?P<member>[^'\"`]+)\2")


@dataclass(frozen=True, slots=True)
class Layout:
    root: Path
    suite: SuiteLayout


def load_layout(root: Path) -> Layout:
    return Layout(root=root, suite=suite_layout(load_proofs(root)))


def _module_source(root: Path, module: str) -> Path | None:
    parts = module.split(".")
    for base in (root / "src", root):
        candidate = base.joinpath(*parts)
        for path in (candidate.with_suffix(".py"), candidate / "__init__.py"):
            if path.is_file():
                return path
    return None


def _bindings(tree: ast.Module) -> dict[str, str]:
    bound: dict[str, str] = {}
    for node in ast.walk(tree):
        if isinstance(node, ast.Import):
            for alias in node.names:
                if alias.asname:
                    bound[alias.asname] = alias.name
                else:
                    root = alias.name.split(".")[0]
                    bound[root] = root
        elif isinstance(node, ast.ImportFrom) and node.module and node.level == 0:
            for alias in node.names:
                bound[alias.asname or alias.name] = f"{node.module}.{alias.name}"
    return bound


def _dotted(node: ast.expr, bound: dict[str, str]) -> str | None:
    if isinstance(node, ast.Name):
        return bound.get(node.id)
    if isinstance(node, ast.Attribute):
        base = _dotted(node.value, bound)
        return None if base is None else f"{base}.{node.attr}"
    if isinstance(node, ast.Constant) and isinstance(node.value, str):
        return node.value
    return None


def _literal(node: ast.expr | None) -> str | None:
    if isinstance(node, ast.Constant) and isinstance(node.value, str):
        return node.value
    return None


def _is_monkeypatch(receiver: ast.expr) -> bool:
    if isinstance(receiver, ast.Name):
        return receiver.id == MONKEYPATCH
    return isinstance(receiver, ast.Attribute) and receiver.attr == MONKEYPATCH


def _mock_leaf(node: ast.Call, bound: dict[str, str]) -> str | None:
    name = _dotted(node.func, bound) or ""
    if not name.startswith("unittest.mock."):
        return None
    return name.rsplit(".", 1)[-1]


def _passes_inputs(node: ast.Call, bound: dict[str, str]) -> bool:
    func = node.func
    if (
        isinstance(func, ast.Attribute)
        and func.attr in PATCH_METHODS
        and _is_monkeypatch(func.value)
    ):
        return False
    if isinstance(func, ast.Name) and func.id in BUILTIN_PATCHERS:
        return False
    return _mock_leaf(node, bound) not in MOCK_PATCHERS | MOCK_FACTORIES


def _call_inputs(node: ast.Call) -> list[ast.expr]:
    values = [*node.args, *(keyword.value for keyword in node.keywords)]
    return [value.value if isinstance(value, ast.Starred) else value for value in values]


def _assigned_names(node: ast.AST) -> list[str]:
    if isinstance(node, ast.Assign):
        targets = node.targets
    elif isinstance(node, ast.AnnAssign):
        targets = [node.target]
    else:
        return []
    return [target.id for target in targets if isinstance(target, ast.Name)]


def _scope_passed_in(scope: ast.stmt, bound: dict[str, str]) -> set[int]:
    nodes = list(ast.walk(scope))
    passed: set[int] = set()
    names: set[str] = set()
    for node in nodes:
        if isinstance(node, ast.Call) and _passes_inputs(node, bound):
            for value in _call_inputs(node):
                if isinstance(value, ast.Call):
                    passed.add(id(value))
                elif isinstance(value, ast.Name):
                    names.add(value.id)
    for node in nodes:
        assigned = getattr(node, "value", None)
        if isinstance(assigned, ast.Call) and names.intersection(_assigned_names(node)):
            passed.add(id(assigned))
    return passed


def _passed_in(tree: ast.Module, bound: dict[str, str]) -> frozenset[int]:
    return frozenset(
        passed for statement in tree.body for passed in _scope_passed_in(statement, bound)
    )


class MockingVisitor(ast.NodeVisitor):
    def __init__(
        self, layout: Layout, path: str, bound: dict[str, str], passed: frozenset[int]
    ) -> None:
        self.layout = layout
        self.path = path
        self.bound = bound
        self.passed = passed
        self.scope: list[str] = []
        self.problems: list[str] = []

    def scoped(self, node: ast.FunctionDef | ast.AsyncFunctionDef | ast.ClassDef) -> None:
        self.scope.append(node.name)
        self.generic_visit(node)
        self.scope.pop()

    def visit_FunctionDef(self, node: ast.FunctionDef) -> None:
        self.scoped(node)

    def visit_AsyncFunctionDef(self, node: ast.AsyncFunctionDef) -> None:
        self.scoped(node)

    def visit_ClassDef(self, node: ast.ClassDef) -> None:
        self.scoped(node)

    def test_id(self) -> str:
        return "::".join([self.path, *self.scope])

    def owned(self, target: str) -> bool:
        return _module_source(self.layout.root, target.split(".")[0]) is not None

    def report(self, node: ast.AST, how: str, target: str | None) -> None:
        line = getattr(node, "lineno", 0)
        if target is None:
            shown, fix = (
                "an object that is not an imported module (an unresolved target)",
                f"pass the substitute in through {INPUT_FIX} instead of patching it",
            )
        elif self.owned(target):
            shown, fix = (
                f"{target} (owned code)",
                f"pass a substitute for {target} in through {INPUT_FIX} "
                "instead of patching it; never patch owned code, adapters included",
            )
        else:
            shown, fix = (
                f"{target} (a third party)",
                f"wrap {target} in an owned adapter and pass a substitute for that adapter "
                f"in through {INPUT_FIX}",
            )
        self.problems.append(f"{self.path}:{line}: {RULE}: {self.test_id()} {how} {shown}; {fix}")

    def visit_Call(self, node: ast.Call) -> None:
        func = node.func
        if (
            isinstance(func, ast.Attribute)
            and func.attr in PATCH_METHODS
            and _is_monkeypatch(func.value)
            and node.args
        ):
            self.patch_call(node, func.attr)
        self.mock_call(node)
        self.generic_visit(node)

    def patch_call(self, node: ast.Call, method: str) -> None:
        first = node.args[0]
        if method in {"setattr", "delattr"}:
            name = _literal(node.args[1]) if len(node.args) > 1 else None
            if isinstance(first, ast.Constant) and isinstance(first.value, str):
                self.report(node, f"monkeypatch.{method}", first.value)
                return
            base = _dotted(first, self.bound)
            target = f"{base}.{name}" if base is not None and name is not None else None
            self.report(node, f"monkeypatch.{method}", target)
            return
        base = _dotted(first, self.bound)
        if base is not None and (base == "sys.modules" or self.owned(base)):
            self.report(node, f"monkeypatch.{method}", base)

    def mock_call(self, node: ast.Call) -> None:
        leaf = _mock_leaf(node, self.bound)
        if leaf in MOCK_PATCHERS:
            target = _literal(node.args[0]) if node.args else None
            if leaf != "patch" and node.args:
                base = _dotted(node.args[0], self.bound)
                attr = _literal(node.args[1]) if len(node.args) > 1 else None
                target = f"{base}.{attr}" if base and attr else base
            self.report(node, "patches", target)
        elif leaf in MOCK_FACTORIES and id(node) not in self.passed:
            spec = node.args[0] if leaf == "create_autospec" and node.args else None
            for keyword in node.keywords:
                if keyword.arg in {"spec", "spec_set"}:
                    spec = keyword.value
            if spec is not None:
                self.report(
                    node,
                    f"builds a {leaf} it does not pass in, specced on",
                    _dotted(spec, self.bound),
                )

    def visit_Assign(self, node: ast.Assign) -> None:
        for target in node.targets:
            self.rebinding(node, target)
        self.generic_visit(node)

    def visit_Delete(self, node: ast.Delete) -> None:
        for target in node.targets:
            self.rebinding(node, target)
        self.generic_visit(node)

    def rebinding(self, node: ast.AST, target: ast.expr) -> None:
        if isinstance(target, ast.Attribute):
            base = _dotted(target.value, self.bound)
            if base is not None:
                self.report(node, "rebinds", f"{base}.{target.attr}")


def check_python(layout: Layout, path: Path, shown: str) -> list[str]:
    try:
        tree = ast.parse(path.read_text(encoding="utf-8"), filename=str(path))
    except (SyntaxError, UnicodeDecodeError) as error:
        return [f"{shown}: {RULE}: cannot parse the test source: {error}; fix the syntax"]
    bound = _bindings(tree)
    visitor = MockingVisitor(layout, shown, bound, _passed_in(tree, bound))
    visitor.visit(tree)
    return visitor.problems


def _typescript_finding(line: str) -> tuple[str, str]:
    spy = TS_SPY.search(line)
    if spy:
        return "spies on", f"{spy['owner']}.{spy['member']}"
    module = TS_MODULE.search(line)
    if module:
        return "replaces the module", module["module"]
    return "replaces or spies on", "an unresolved target"


def check_typescript(path: Path, shown: str) -> list[str]:
    problems: list[str] = []
    for number, line in enumerate(path.read_text(encoding="utf-8").splitlines(), start=1):
        if any(pattern.search(line) for pattern in TS_PATTERNS):
            how, target = _typescript_finding(line)
            problems.append(
                f"{shown}:{number}: {RULE}: the test {how} {target}; pass a substitute for the "
                f"owned adapter in through {INPUT_FIX} instead of replacing it; never patch "
                "owned code, adapters included"
            )
    return problems


def default_paths(layout: Layout) -> list[str]:
    suite = layout.suite
    patterns = [*suite.test_file_patterns, f"{suite.support_dir}/**/*.py", "**/conftest.py"]
    return [path for path in tracked_files(layout.root, patterns) if not suite.is_fixture(path)]


def check_path(layout: Layout, raw: str) -> list[str]:
    path = Path(raw)
    if not path.is_file():
        return [f"{raw}: {RULE}: no such test file; pass an existing path"]
    if path.suffix == ".py":
        return check_python(layout, path, raw)
    if path.suffix in {".ts", ".tsx"}:
        return check_typescript(path, raw)
    return [f"{raw}: {RULE}: not a Python or TypeScript test file; pass a test source"]


def main(argv: list[str]) -> int:
    root = Path.cwd()
    try:
        layout = load_layout(root)
        paths = argv or default_paths(layout)
    except (SettingsError, GitError, OSError) as error:
        print(f"{RULE}: {error}", file=sys.stderr)
        return 1
    problems = [problem for raw in paths for problem in check_path(layout, raw)]
    for problem in problems:
        print(problem, file=sys.stderr)
    print(
        f"gates.test_evidence.mocking: {len(paths)} files, {len(problems)} violations",
        file=sys.stderr,
    )
    return 1 if problems else 0


if __name__ == "__main__":
    raise SystemExit(main(sys.argv[1:]))
