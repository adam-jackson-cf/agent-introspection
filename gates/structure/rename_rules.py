from __future__ import annotations

import ast
import re
from collections.abc import Iterator
from pathlib import Path

from gates.git import Change
from gates.structure.finding import Finding
from gates.structure.path_rules import name_stem
from gates.structure.scope import Scope

RESIDUE = "RENAME.residue"


def _names(path: str) -> list[str]:
    parts = path.split("/")
    return [*parts[:-1], name_stem(parts[-1])]


def retired_names(change: Change) -> list[tuple[str, str]]:
    if change.old_path is None:
        return []
    old, new = _names(change.old_path), _names(change.path)
    current = set(new)
    return [
        (name, new[index] if len(new) == len(old) else new[-1])
        for index, name in enumerate(old)
        if name not in current
    ]


def _alive(head_paths: tuple[str, ...]) -> set[str]:
    return {name for path in head_paths for name in _names(path)}


_WORD = re.compile(r"[A-Za-z0-9]+")
_EDGE_BEFORE = r"(?<![A-Za-z0-9_-])"
_EDGE_AFTER = r"(?![A-Za-z0-9_-])"


def _word_reference(name: str, old_path: str) -> str:
    word = re.escape(name)
    old_name = old_path.rsplit("/", 1)[-1]
    if name_stem(old_name) == name:
        filename = re.escape(old_name)
        return rf"{_EDGE_BEFORE}{filename}{_EDGE_AFTER}|(?<=/){word}(?![A-Za-z0-9_./-])"
    segments = old_path.split("/")
    index = segments.index(name)
    if index == 0:
        return rf"{_EDGE_BEFORE}{word}/|(?<=/){word}{_EDGE_AFTER}"
    folder = re.escape("/".join(segments[: index + 1]))
    return rf"{_EDGE_BEFORE}{folder}{_EDGE_AFTER}"


def _is_module(name: str, old_path: str) -> bool:
    old_name = old_path.rsplit("/", 1)[-1]
    is_folder = name_stem(old_name) != name
    return _WORD.fullmatch(name) is not None and (is_folder or old_name.endswith(".py"))


def _imports_from_parent(node: ast.ImportFrom, parent: str) -> bool:
    if node.module is None:
        return node.level > 0
    return node.module.split(".")[-1] == parent


def _import_lines(text: str, name: str, old_path: str) -> set[int]:
    try:
        tree = ast.parse(text)
    except SyntaxError:
        return set()
    parts = _names(old_path)
    index = parts.index(name)
    parent = parts[index - 1] if index > 0 else ""
    lines: set[int] = set()
    for node in ast.walk(tree):
        if isinstance(node, ast.Import):
            lines.update(alias.lineno for alias in node.names if name in alias.name.split("."))
        elif isinstance(node, ast.ImportFrom):
            if name in (node.module or "").split("."):
                lines.add(node.lineno)
            elif _imports_from_parent(node, parent):
                lines.update(alias.lineno for alias in node.names if alias.name == name)
    return lines


def _pattern(name: str, old_path: str, alive: set[str]) -> re.Pattern[str]:
    if _WORD.fullmatch(name):
        return re.compile(_word_reference(name, old_path))
    variants = sorted({name, name.replace("_", "-"), name.replace("-", "_")} - alive)
    alternatives = "|".join(re.escape(variant) for variant in variants)
    return re.compile(rf"{_EDGE_BEFORE}(?:{alternatives}){_EDGE_AFTER}")


def _text(root: Path, path: str) -> str | None:
    target = root / path
    if target.is_symlink() or not target.is_file():
        return None
    data = target.read_bytes()
    if b"\0" in data:
        return None
    try:
        return data.decode("utf-8")
    except UnicodeDecodeError:
        return None


Retired = tuple[str, str, Change, re.Pattern[str]]


def _module_lines(path: str, text: str, retired: list[Retired]) -> dict[str, set[int]]:
    if not path.endswith(".py"):
        return {}
    return {
        name: _import_lines(text, name, change.old_path or "")
        for name, _, change, _ in retired
        if _is_module(name, change.old_path or "")
    }


def _line_findings(path: str, text: str, retired: list[Retired]) -> Iterator[Finding]:
    modules = _module_lines(path, text, retired)
    for number, line in enumerate(text.splitlines(), start=1):
        for name, replacement, change, pattern in retired:
            if pattern.search(line) or number in modules.get(name, set()):
                yield Finding(
                    path,
                    number,
                    RESIDUE,
                    "retired-name",
                    f"retired name '{name}' remains after {change.old_path} became {change.path}",
                    f"replace it with '{replacement}' in the same change, with no old-name alias",
                )


def residue_findings(root: Path, scope: Scope) -> set[Finding]:
    alive = _alive(scope.head_paths)
    retired = [
        (
            name,
            replacement,
            change,
            _pattern(name, change.old_path or "", alive),
        )
        for change in scope.renames
        for name, replacement in retired_names(change)
        if name not in alive
    ]
    if not retired:
        return set()
    findings: set[Finding] = set()
    for path in scope.head_paths:
        text = _text(root, path)
        if text is not None:
            findings.update(_line_findings(path, text, retired))
    return findings
