#!/usr/bin/env python3
from __future__ import annotations

import argparse
import ast
import sys
from collections.abc import Iterable, Sequence
from dataclasses import dataclass
from pathlib import Path

from gates.proof.settings import PROOFS_FILE, SettingsError
from gates.python_quality.scope import (
    SourceFile,
    is_maintained_python_path,
    path_matches_prefix,
    report_settings_error,
    select_sources,
)
from gates.python_quality.settings import TABLE, PythonQuality, python_quality

LABEL = "[python-quality]"
SUBPROCESS_CALLS = frozenset({
    "run",
    "Popen",
    "call",
    "check_call",
    "check_output",
    "getoutput",
    "getstatusoutput",
})
SETTINGS = f"{PROOFS_FILE} [{TABLE}]"


@dataclass(frozen=True)
class Diagnostic:
    code: str
    relpath: str
    line: int
    message: str
    fix: str

    def render(self) -> str:
        return f"{self.relpath}:{self.line}: {self.code}: {self.message}; {self.fix}"


def _matching_root(relpath: str, roots: Iterable[str]) -> str | None:
    return next((root for root in roots if path_matches_prefix(relpath, root)), None)


def _self_attributes(class_node: ast.ClassDef) -> set[str]:
    attributes: set[str] = set()
    pending: list[ast.AST] = list(class_node.body)
    while pending:
        node = pending.pop()
        if isinstance(node, ast.ClassDef):
            continue
        if (
            isinstance(node, ast.Attribute)
            and isinstance(node.ctx, ast.Store)
            and isinstance(node.value, ast.Name)
            and node.value.id == "self"
        ):
            attributes.add(node.attr)
        pending.extend(ast.iter_child_nodes(node))
    return attributes


def _function_scope_for_line(tree: ast.AST, line: int) -> str | None:
    owner: str | None = None
    for node in ast.walk(tree):
        if not isinstance(node, ast.FunctionDef | ast.AsyncFunctionDef):
            continue
        end_line = getattr(node, "end_lineno", node.lineno)
        if node.lineno <= line <= end_line:
            owner = node.name
    return owner


def _subprocess_import_names(tree: ast.AST) -> tuple[set[str], set[str]]:
    module_names = {"subprocess"}
    function_names: set[str] = set()
    for node in ast.walk(tree):
        if isinstance(node, ast.Import):
            module_names.update(
                alias.asname or alias.name for alias in node.names if alias.name == "subprocess"
            )
        elif isinstance(node, ast.ImportFrom) and node.module == "subprocess":
            function_names.update(
                alias.asname or alias.name for alias in node.names if alias.name in SUBPROCESS_CALLS
            )
    return module_names, function_names


def _is_subprocess_call(node: ast.Call, module_names: set[str], function_names: set[str]) -> bool:
    func = node.func
    if isinstance(func, ast.Attribute):
        return (
            func.attr in SUBPROCESS_CALLS
            and isinstance(func.value, ast.Name)
            and func.value.id in module_names
        )
    return isinstance(func, ast.Name) and func.id in function_names


def _is_importlib_import_module_call(node: ast.AST) -> bool:
    return (
        isinstance(node, ast.Call)
        and isinstance(node.func, ast.Attribute)
        and node.func.attr == "import_module"
        and isinstance(node.func.value, ast.Name)
        and node.func.value.id == "importlib"
    )


def _annotation_name(annotation: ast.AST | None) -> str:
    if annotation is None:
        return ""
    if isinstance(annotation, ast.Name):
        return annotation.id
    if isinstance(annotation, ast.Attribute):
        return annotation.attr
    if isinstance(annotation, ast.Subscript):
        return _annotation_name(annotation.value)
    if isinstance(annotation, ast.Constant):
        return str(annotation.value)
    return ""


def _annotation_subscript_children(node: ast.Subscript) -> tuple[ast.AST, ...]:
    annotation_name = _annotation_name(node.value)
    if annotation_name == "Literal":
        return (node.value,)
    if annotation_name == "Annotated" and isinstance(node.slice, ast.Tuple):
        return (node.value, node.slice.elts[0])
    return (node.value, node.slice)


def _annotation_names(annotation: ast.AST | None) -> set[str]:
    names: set[str] = set()
    pending = [annotation] if annotation is not None else []
    while pending:
        node = pending.pop()
        if isinstance(node, ast.Name):
            names.add(node.id)
        elif isinstance(node, ast.Attribute):
            names.add(node.attr)
        elif isinstance(node, ast.Subscript):
            pending.extend(_annotation_subscript_children(node))
        elif isinstance(node, ast.BinOp):
            pending.extend([node.left, node.right])
        elif isinstance(node, ast.Tuple | ast.List):
            pending.extend(node.elts)
        elif isinstance(node, ast.Constant) and isinstance(node.value, str):
            try:
                pending.append(ast.parse(node.value, mode="eval").body)
            except SyntaxError:
                names.add(node.value)
    return names


def _class_shape_diagnostics(
    class_node: ast.ClassDef, relpath: str, settings: PythonQuality
) -> list[Diagnostic]:
    diagnostics: list[Diagnostic] = []
    end_line = getattr(class_node, "end_lineno", class_node.lineno) or class_node.lineno
    line_count = end_line - class_node.lineno + 1
    if line_count > settings.class_max_lines:
        diagnostics.append(
            Diagnostic(
                "PYQ200",
                relpath,
                class_node.lineno,
                f"class '{class_node.name}' has {line_count} lines > {settings.class_max_lines}",
                "split the class into collaborators with one responsibility each",
            )
        )
    attributes = _self_attributes(class_node)
    if len(attributes) > settings.class_max_instance_attributes:
        diagnostics.append(
            Diagnostic(
                "PYQ203",
                relpath,
                class_node.lineno,
                f"class '{class_node.name}' assigns {len(attributes)} instance attributes "
                f"> {settings.class_max_instance_attributes}",
                "group related attributes into a value object or split the class",
            )
        )
    return diagnostics


def _call_attribute(node: ast.Call) -> str:
    func = node.func
    if isinstance(func, ast.Attribute):
        return func.attr
    return func.id if isinstance(func, ast.Name) else ""


def _subprocess_boundary_diagnostics(
    tree: ast.AST, relpath: str, settings: PythonQuality
) -> list[Diagnostic]:
    allowed_wrappers = settings.subprocess_wrappers.get(relpath, frozenset())
    diagnostics: list[Diagnostic] = []
    module_names, function_names = _subprocess_import_names(tree)
    for node in ast.walk(tree):
        if not (
            isinstance(node, ast.Call) and _is_subprocess_call(node, module_names, function_names)
        ):
            continue
        owner = _function_scope_for_line(tree, node.lineno)
        if owner not in allowed_wrappers:
            diagnostics.append(
                Diagnostic(
                    "PYQ220",
                    relpath,
                    node.lineno,
                    f"subprocess.{_call_attribute(node)} in {owner or '<module>'} is outside "
                    "an approved seam wrapper",
                    "call it from a function that only runs the subprocess and list that "
                    f"function for this file in {SETTINGS} subprocess_wrappers",
                )
            )
    return diagnostics


def _dynamic_import_boundary_diagnostics(
    tree: ast.AST, relpath: str, settings: PythonQuality
) -> list[Diagnostic]:
    if relpath in settings.dynamic_import_adapters:
        return []
    return [
        Diagnostic(
            "PYQ221",
            relpath,
            node.lineno,
            "dynamic importlib.import_module call is outside an adapter module",
            "import the module statically, or move the call into an adapter module listed "
            f"in {SETTINGS} dynamic_import_adapters",
        )
        for node in ast.walk(tree)
        if isinstance(node, ast.Call) and _is_importlib_import_module_call(node)
    ]


def _is_dataclass_decorator(decorator: ast.expr) -> bool:
    target = decorator.func if isinstance(decorator, ast.Call) else decorator
    return _annotation_name(target) == "dataclass"


def _contract_field_diagnostics(class_node: ast.ClassDef, relpath: str) -> list[Diagnostic]:
    if not any(_is_dataclass_decorator(decorator) for decorator in class_node.decorator_list):
        return []
    diagnostics: list[Diagnostic] = []
    for node in class_node.body:
        if not isinstance(node, ast.AnnAssign):
            continue
        annotation_names = _annotation_names(node.annotation)
        if "Callable" in annotation_names:
            diagnostics.append(
                Diagnostic(
                    "PYQ230",
                    relpath,
                    node.lineno,
                    "contract dataclass field uses a bare Callable",
                    "declare a named type alias for the callable and annotate the field with it",
                )
            )
        if "Any" in annotation_names:
            diagnostics.append(
                Diagnostic(
                    "PYQ231",
                    relpath,
                    node.lineno,
                    "contract dataclass field uses Any as a collaborator boundary",
                    "annotate the field with the collaborator's concrete type or a Protocol",
                )
            )
    return diagnostics


def class_interface_diagnostics_for_source(
    source: str, relpath: str, settings: PythonQuality
) -> list[Diagnostic]:
    diagnostics: list[Diagnostic] = []
    try:
        tree = ast.parse(source, filename=relpath)
    except SyntaxError as exc:
        return [
            Diagnostic(
                "PYQ299",
                relpath,
                exc.lineno or 1,
                f"could not parse Python source: {exc.msg}",
                "fix the syntax error",
            )
        ]
    in_contract_scope = _matching_root(relpath, settings.contract_roots) is not None

    for node in ast.walk(tree):
        if not isinstance(node, ast.ClassDef):
            continue
        diagnostics.extend(_class_shape_diagnostics(node, relpath, settings))
        if in_contract_scope:
            diagnostics.extend(_contract_field_diagnostics(node, relpath))

    diagnostics.extend(_subprocess_boundary_diagnostics(tree, relpath, settings))
    diagnostics.extend(_dynamic_import_boundary_diagnostics(tree, relpath, settings))
    return diagnostics


def class_interface_diagnostics(
    sources: Iterable[SourceFile], settings: PythonQuality
) -> list[Diagnostic]:
    diagnostics: list[Diagnostic] = []
    for source_file in sources:
        try:
            source = source_file.path.read_text(encoding="utf-8")
        except UnicodeDecodeError as exc:
            diagnostics.append(
                Diagnostic(
                    "PYQ299",
                    source_file.relpath,
                    1,
                    f"could not decode Python source: {exc}",
                    "save the file as UTF-8",
                )
            )
            continue
        diagnostics.extend(
            class_interface_diagnostics_for_source(source, source_file.relpath, settings)
        )
    return diagnostics


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(description="Validate maintained Python interface quality.")
    parser.add_argument("--repo-root", type=Path, default=Path.cwd())
    parser.add_argument(
        "paths",
        nargs="*",
        help=(
            "Restrict checks to these paths. A path outside the repository or inside an "
            "excluded tree is a canary fixture, judged from its last 'repo' directory."
        ),
    )
    return parser


def collect_diagnostics(sources: Sequence[SourceFile]) -> list[Diagnostic]:
    return class_interface_diagnostics(
        (source for source in sources if is_maintained_python_path(source.relpath)),
        python_quality(),
    )


def main(argv: Sequence[str] | None = None) -> int:
    args = build_parser().parse_args(argv)
    repo_root = args.repo_root.resolve()
    try:
        sources, unmatched = select_sources(repo_root, args.paths)
        if unmatched:
            print(f"{LABEL} paths match no Python files: {', '.join(unmatched)}", file=sys.stderr)
            return 2
        diagnostics = collect_diagnostics(sources)
    except SettingsError as error:
        report_settings_error(error, LABEL)
        return 2

    if diagnostics:
        print(f"{LABEL} violations:", file=sys.stderr)
        for diagnostic in sorted(diagnostics, key=lambda item: item.render()):
            print(diagnostic.render(), file=sys.stderr)
        return 1
    print(f"{LABEL} OK: {len(sources)} maintained Python files checked")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
