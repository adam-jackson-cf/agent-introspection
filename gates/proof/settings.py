from __future__ import annotations

import re
import tomllib
from collections.abc import Iterable, Mapping
from dataclasses import dataclass
from functools import cache
from pathlib import Path
from typing import Any

PROOFS_FILE = "proofs.toml"
SUITE_LAYOUT_KEYS = ("test_file_patterns", "support_dir", "fixtures_dir")


class SettingsError(ValueError):
    pass


def parse_proofs(text: str, shown: str = PROOFS_FILE) -> dict[str, Any]:
    try:
        return tomllib.loads(text)
    except tomllib.TOMLDecodeError as error:
        raise SettingsError(f"{shown} does not parse: {error}") from error


def read_proofs(path: Path, shown: str = PROOFS_FILE) -> dict[str, Any]:
    try:
        text = path.read_text(encoding="utf-8")
    except (OSError, UnicodeDecodeError) as error:
        raise SettingsError(f"{shown} is unreadable: {error}") from error
    return parse_proofs(text, shown)


def load_proofs(repo: Path) -> dict[str, Any]:
    return read_proofs(repo / PROOFS_FILE)


def table(document: Mapping[str, Any], name: str) -> dict[str, Any]:
    node: Any = document
    for part in name.split("."):
        node = node.get(part) if isinstance(node, dict) else None
    if not isinstance(node, dict):
        raise SettingsError(f"{PROOFS_FILE} has no [{name}] table")
    return node


def string(settings: Mapping[str, Any], key: str, owner: str) -> str:
    value = settings.get(key)
    if not isinstance(value, str) or not value:
        raise SettingsError(f"{PROOFS_FILE} [{owner}] {key} must be a nonempty string")
    return value


def strings(settings: Mapping[str, Any], key: str, owner: str) -> list[str]:
    value = settings.get(key)
    if not isinstance(value, list) or not all(isinstance(item, str) and item for item in value):
        raise SettingsError(f"{PROOFS_FILE} [{owner}] {key} must be a list of nonempty strings")
    return list(value)


def exceptions(document: Mapping[str, Any], rule: str) -> list[dict[str, Any]]:
    entries = document.get("exception", [])
    if not isinstance(entries, list):
        raise SettingsError(f"{PROOFS_FILE} exception must be an array of tables")
    return [entry for entry in entries if isinstance(entry, dict) and entry.get("rule") == rule]


def approved_paths(document: Mapping[str, Any], rule: str) -> set[str]:
    approved: set[str] = set()
    for entry in exceptions(document, rule):
        if all(
            isinstance(entry.get(key), str) and entry[key]
            for key in ("path", "reason", "approved_by")
        ):
            approved.add(entry["path"])
    return approved


def base_ref(root: Path) -> str:
    return string(table(load_proofs(root), "scope"), "base_ref", "scope")


@cache
def glob_regex(pattern: str) -> re.Pattern[str]:
    parts = re.split(r"(\*\*/|\*\*|\*|\?)", pattern)
    replacements = {"**/": "(?:.*/)?", "**": ".*", "*": "[^/]*", "?": "[^/]"}
    return re.compile("".join(replacements.get(part, re.escape(part)) for part in parts))


def matches(path: str, patterns: Iterable[str]) -> bool:
    return any(glob_regex(pattern).fullmatch(path) for pattern in patterns)


def under(path: str, directory: str) -> bool:
    return path == directory or path.startswith(directory.rstrip("/") + "/")


@dataclass(frozen=True)
class SuiteLayout:
    test_file_patterns: tuple[str, ...]
    support_dir: str
    fixtures_dir: str
    support_files: tuple[str, ...]
    test_like_patterns: tuple[str, ...]
    instruction_files: tuple[str, ...]
    test_marker_tokens: tuple[str, ...]
    adapter_seams: tuple[str, ...]

    def is_test_file(self, path: str) -> bool:
        return matches(path, self.test_file_patterns)

    def is_fixture(self, path: str) -> bool:
        return under(path, self.fixtures_dir)

    def is_test_path(self, path: str) -> bool:
        return self.is_test_file(path) or under(path, self.support_dir) or self.is_fixture(path)

    def test_globs(self) -> list[str]:
        return [*self.test_file_patterns, f"{self.support_dir}/**", f"{self.fixtures_dir}/**"]


def _layout_strings(layout: Mapping[str, Any], key: str, required: bool) -> tuple[str, ...]:
    if required or key in layout:
        return tuple(strings(layout, key, "layout"))
    return ()


def _layout_dir(layout: Mapping[str, Any], key: str, required: bool) -> str:
    if required or key in layout:
        return string(layout, key, "layout").strip("/")
    return ""


def suite_layout(
    document: Mapping[str, Any], require: Iterable[str] = SUITE_LAYOUT_KEYS
) -> SuiteLayout:
    layout = table(document, "layout")
    needed = frozenset(require)

    def listed(key: str) -> tuple[str, ...]:
        return _layout_strings(layout, key, key in needed)

    def folder(key: str) -> str:
        return _layout_dir(layout, key, key in needed)

    return SuiteLayout(
        test_file_patterns=listed("test_file_patterns"),
        support_dir=folder("support_dir"),
        fixtures_dir=folder("fixtures_dir"),
        support_files=listed("support_files"),
        test_like_patterns=listed("test_like_patterns"),
        instruction_files=listed("instruction_files"),
        test_marker_tokens=listed("test_marker_tokens"),
        adapter_seams=listed("adapter_seams"),
    )
