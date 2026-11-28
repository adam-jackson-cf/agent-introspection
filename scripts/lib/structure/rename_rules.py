from __future__ import annotations

import re
from collections.abc import Iterator
from pathlib import Path

from lib import filesystem
from lib.structure.finding import Finding
from lib.structure.path_rules import name_stem
from lib.structure.repo_git import Change
from lib.structure.scope import Scope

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
    return rf"{_EDGE_BEFORE}{word}/|(?<=/){word}{_EDGE_AFTER}"


_PYTHON_IMPORT = re.compile(r"^\s*(?:from\s+[\w.]+\s+import|import)\s")


def _python_module(name: str, old_path: str) -> re.Pattern[str] | None:
    old_name = old_path.rsplit("/", 1)[-1]
    is_folder = name_stem(old_name) != name
    if not _WORD.fullmatch(name) or not (is_folder or old_name.endswith(".py")):
        return None
    return re.compile(rf"{_EDGE_BEFORE}{re.escape(name)}{_EDGE_AFTER}")


def _pattern(name: str, old_path: str) -> re.Pattern[str]:
    if _WORD.fullmatch(name):
        return re.compile(_word_reference(name, old_path))
    variants = sorted({name, name.replace("_", "-"), name.replace("-", "_")})
    alternatives = "|".join(re.escape(variant) for variant in variants)
    return re.compile(rf"{_EDGE_BEFORE}(?:{alternatives}){_EDGE_AFTER}")


def _text(root: Path, path: str) -> str | None:
    target = root / path
    if filesystem.is_symlink(target) or not filesystem.is_file(target):
        return None
    data = filesystem.read_bytes(target)
    if b"\0" in data:
        return None
    try:
        return data.decode("utf-8")
    except UnicodeDecodeError:
        return None


Retired = tuple[str, str, Change, re.Pattern[str], re.Pattern[str] | None]


def _imports(path: str, line: str, module: re.Pattern[str] | None) -> bool:
    return (
        module is not None
        and path.endswith(".py")
        and _PYTHON_IMPORT.match(line) is not None
        and module.search(line) is not None
    )


def _line_findings(path: str, text: str, retired: list[Retired]) -> Iterator[Finding]:
    for number, line in enumerate(text.splitlines(), start=1):
        for name, replacement, change, pattern, module in retired:
            if pattern.search(line) or _imports(path, line, module):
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
            _pattern(name, change.old_path or ""),
            _python_module(name, change.old_path or ""),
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
