#!/usr/bin/env python3
from __future__ import annotations

import argparse
import ast
import sys
from collections.abc import Sequence
from dataclasses import dataclass
from pathlib import Path

from gates.proof.settings import SettingsError
from gates.python_quality.scope import (
    SourceFile,
    is_maintained_python_path,
    report_settings_error,
    select_sources,
)
from gates.python_quality.settings import PythonQuality, python_quality

LABEL = "Python scalability quality check"


@dataclass(frozen=True)
class Diagnostic:
    code: str
    relpath: str
    line: int
    message: str
    fix: str

    def render(self) -> str:
        return f"{self.relpath}:{self.line}: {self.code}: {self.message}; {self.fix}"


class ScalabilityVisitor(ast.NodeVisitor):
    def __init__(self, relpath: str, settings: PythonQuality) -> None:
        self.relpath = relpath
        self.settings = settings
        self.diagnostics: list[Diagnostic] = []
        self._function_stack: list[str] = []
        self._loop_depth = 0

    def visit_FunctionDef(self, node: ast.FunctionDef) -> None:
        self._visit_function(node)

    def visit_AsyncFunctionDef(self, node: ast.AsyncFunctionDef) -> None:
        self._visit_function(node)

    def visit_For(self, node: ast.For) -> None:
        self._visit_loop(node)

    def visit_AsyncFor(self, node: ast.AsyncFor) -> None:
        self._visit_loop(node)

    def visit_While(self, node: ast.While) -> None:
        self._visit_loop(node)

    def visit_ListComp(self, node: ast.ListComp) -> None:
        self._visit_comprehension(node.generators, (node.elt,))

    def visit_SetComp(self, node: ast.SetComp) -> None:
        self._visit_comprehension(node.generators, (node.elt,))

    def visit_DictComp(self, node: ast.DictComp) -> None:
        self._visit_comprehension(node.generators, (node.key, node.value))

    def visit_GeneratorExp(self, node: ast.GeneratorExp) -> None:
        self._visit_comprehension(node.generators, (node.elt,))

    def visit_Lambda(self, node: ast.Lambda) -> None:
        for default in (*node.args.defaults, *node.args.kw_defaults):
            if default is not None:
                self.visit(default)
        previous_loop_depth = self._loop_depth
        self._loop_depth = 0
        self.visit(node.body)
        self._loop_depth = previous_loop_depth

    def _visit_function(self, node: ast.FunctionDef | ast.AsyncFunctionDef) -> None:
        for decorator in node.decorator_list:
            self.visit(decorator)
        for default in (*node.args.defaults, *node.args.kw_defaults):
            if default is not None:
                self.visit(default)
        self._function_stack.append(node.name)
        previous_loop_depth = self._loop_depth
        self._loop_depth = 0
        for statement in node.body:
            self.visit(statement)
        self._loop_depth = previous_loop_depth
        self._function_stack.pop()

    def _visit_loop(self, node: ast.For | ast.AsyncFor | ast.While) -> None:
        if isinstance(node, ast.For | ast.AsyncFor):
            self.visit(node.iter)
        self._enter_loop(node.lineno)
        if isinstance(node, ast.While):
            self.visit(node.test)
        else:
            self.visit(node.target)
        for statement in node.body:
            self.visit(statement)
        self._loop_depth -= 1
        for statement in node.orelse:
            self.visit(statement)

    def _visit_comprehension(
        self,
        generators: list[ast.comprehension],
        result_nodes: tuple[ast.expr, ...],
        index: int = 0,
    ) -> None:
        if index == len(generators):
            for result_node in result_nodes:
                self.visit(result_node)
            return
        generator = generators[index]
        self.visit(generator.iter)
        self._enter_loop(generator.target.lineno)
        self.visit(generator.target)
        for condition in generator.ifs:
            self.visit(condition)
        self._visit_comprehension(generators, result_nodes, index + 1)
        self._loop_depth -= 1

    def _enter_loop(self, lineno: int) -> None:
        self._loop_depth += 1
        if self._loop_depth > self.settings.max_loop_depth:
            self.diagnostics.append(
                Diagnostic(
                    "PYS250",
                    self.relpath,
                    lineno,
                    f"nested loop depth {self._loop_depth} exceeds "
                    f"{self.settings.max_loop_depth} in {self._current_function()}",
                    "extract the inner loop into a function or index the data before looping",
                )
            )

    def _current_function(self) -> str:
        return self._function_stack[-1] if self._function_stack else "<module>"


def diagnostics_for_file(source_file: SourceFile, settings: PythonQuality) -> list[Diagnostic]:
    relpath = source_file.relpath
    try:
        tree = ast.parse(source_file.path.read_text(encoding="utf-8"), filename=relpath)
    except SyntaxError as exc:
        return [
            Diagnostic(
                "PYS000",
                relpath,
                exc.lineno or 1,
                f"could not parse Python file: {exc.msg}",
                "fix the syntax error",
            )
        ]
    except UnicodeDecodeError as exc:
        return [
            Diagnostic(
                "PYS000",
                relpath,
                1,
                f"could not decode Python file: {exc}",
                "save the file as UTF-8",
            )
        ]
    visitor = ScalabilityVisitor(relpath, settings)
    visitor.visit(tree)
    return visitor.diagnostics


def collect_diagnostics(sources: Sequence[SourceFile]) -> list[Diagnostic]:
    settings = python_quality()
    diagnostics = [
        diagnostic
        for source_file in sources
        for diagnostic in diagnostics_for_file(source_file, settings)
    ]
    return sorted(diagnostics, key=lambda item: (item.relpath, item.line, item.code))


def parse_args(argv: Sequence[str]) -> argparse.Namespace:
    parser = argparse.ArgumentParser(description="Fail on Python scalability patterns.")
    parser.add_argument(
        "--repo-root",
        type=Path,
        default=Path.cwd(),
        help="Repository root to inspect.",
    )
    parser.add_argument(
        "paths",
        nargs="*",
        help=(
            "Restrict checks to these paths. A path outside the repository or inside an "
            "excluded tree is a canary fixture, judged from its last 'repo' directory."
        ),
    )
    return parser.parse_args(argv)


def main(argv: Sequence[str] | None = None) -> int:
    args = parse_args(sys.argv[1:] if argv is None else argv)
    repo_root = args.repo_root.resolve()
    try:
        selected, unmatched = select_sources(repo_root, args.paths)
        if unmatched:
            print(
                f"{LABEL} failed: paths match no maintained Python files: {', '.join(unmatched)}",
                file=sys.stderr,
            )
            return 2
        sources = [source for source in selected if is_maintained_python_path(source.relpath)]
        diagnostics = collect_diagnostics(sources)
    except SettingsError as error:
        report_settings_error(error, f"{LABEL} failed:")
        return 2
    if diagnostics:
        print(f"{LABEL} failed:")
        for diagnostic in diagnostics:
            print(diagnostic.render())
        return 1
    print(f"{LABEL} passed: {len(sources)} files checked.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
