from __future__ import annotations

import tomllib
from dataclasses import dataclass
from functools import cache
from pathlib import Path
from typing import cast

PROOFS_FILE = "proofs.toml"
TABLE = "python_quality"
OWNING_REPO = Path(__file__).resolve().parents[2]

type Table = dict[str, object]


class SettingsError(Exception):
    pass


@dataclass(frozen=True)
class PythonQuality:
    maintained_roots: tuple[str, ...]
    skill_roots: tuple[str, ...]
    excluded_paths: dict[str, str]
    class_max_lines: int
    class_max_instance_attributes: int
    subprocess_wrappers: dict[str, frozenset[str]]
    dynamic_import_adapters: frozenset[str]
    contract_roots: tuple[str, ...]
    max_loop_depth: int
    fanout_root_packages: frozenset[str]
    fanout_max: int
    large_module_nloc: int
    large_module_fanout_max: int


def _fail(key: str, problem: str) -> SettingsError:
    return SettingsError(
        f"{PROOFS_FILE}: [{TABLE}] {key} {problem}; set it in the [{TABLE}] table of {PROOFS_FILE}"
    )


def _strings(table: Table, key: str) -> tuple[str, ...]:
    value = table[key]
    if not isinstance(value, list) or not all(isinstance(item, str) for item in value):
        raise _fail(key, "must be a list of strings")
    return tuple(cast("list[str]", value))


def _limit(table: Table, key: str) -> int:
    value = table[key]
    if isinstance(value, bool) or not isinstance(value, int) or value < 1:
        raise _fail(key, "must be a positive integer")
    return value


def _string_map(table: Table, key: str) -> dict[str, str]:
    value = table[key]
    if not isinstance(value, dict) or not all(
        isinstance(item, str) and item for item in value.values()
    ):
        raise _fail(key, "must be a table of nonempty strings")
    return dict(cast("dict[str, str]", value))


def _name_sets(table: Table, key: str) -> dict[str, frozenset[str]]:
    value = table[key]
    if not isinstance(value, dict):
        raise _fail(key, "must be a table of string lists")
    names: dict[str, frozenset[str]] = {}
    for path, functions in cast("dict[str, object]", value).items():
        if not isinstance(functions, list) or not functions:
            raise _fail(f"{key}.{path}", "must be a nonempty list of function names")
        if not all(isinstance(function, str) and function for function in functions):
            raise _fail(f"{key}.{path}", "must be a nonempty list of function names")
        names[path] = frozenset(cast("list[str]", functions))
    return names


def parse_python_quality(table: Table) -> PythonQuality:
    expected = set(PythonQuality.__dataclass_fields__)
    missing = sorted(expected - set(table))
    if missing:
        raise _fail(", ".join(missing), "is missing")
    unknown = sorted(set(table) - expected)
    if unknown:
        raise SettingsError(
            f"{PROOFS_FILE}: [{TABLE}] has unknown keys {', '.join(unknown)}; remove them"
        )
    return PythonQuality(
        maintained_roots=_strings(table, "maintained_roots"),
        skill_roots=_strings(table, "skill_roots"),
        excluded_paths=_string_map(table, "excluded_paths"),
        class_max_lines=_limit(table, "class_max_lines"),
        class_max_instance_attributes=_limit(table, "class_max_instance_attributes"),
        subprocess_wrappers=_name_sets(table, "subprocess_wrappers"),
        dynamic_import_adapters=frozenset(_strings(table, "dynamic_import_adapters")),
        contract_roots=_strings(table, "contract_roots"),
        max_loop_depth=_limit(table, "max_loop_depth"),
        fanout_root_packages=frozenset(_strings(table, "fanout_root_packages")),
        fanout_max=_limit(table, "fanout_max"),
        large_module_nloc=_limit(table, "large_module_nloc"),
        large_module_fanout_max=_limit(table, "large_module_fanout_max"),
    )


def _load(path: Path, hint: str) -> Table:
    try:
        with path.open("rb") as handle:
            return tomllib.load(handle)
    except FileNotFoundError as error:
        raise SettingsError(f"{path}: missing; {hint}") from error
    except tomllib.TOMLDecodeError as error:
        raise SettingsError(f"{path}: cannot parse: {error}; fix the TOML syntax") from error


def _section(document: Table, dotted: str, path: Path) -> Table:
    node: object = document
    for part in dotted.split("."):
        node = node.get(part) if isinstance(node, dict) else None
    if not isinstance(node, dict):
        raise SettingsError(f"{path}: [{dotted}] table is missing; add it")
    return cast("Table", node)


def _shared_string(table: Table, key: str, owner: str, path: Path) -> str:
    value = table.get(key)
    if not isinstance(value, str) or not value:
        raise SettingsError(f"{path}: [{owner}] {key} must be a nonempty string; set it")
    return value


def composed_table(repo_root: Path = OWNING_REPO) -> Table:
    proofs = repo_root / PROOFS_FILE
    document = _load(proofs, f"add {PROOFS_FILE} with a [{TABLE}] table")
    table = dict(_section(document, TABLE, proofs))
    layout = _section(document, "layout", proofs)
    fixtures_dir = _shared_string(layout, "fixtures_dir", "layout", proofs)
    excluded = table.get("excluded_paths", {})
    table["excluded_paths"] = {
        **(excluded if isinstance(excluded, dict) else {}),
        fixtures_dir: f"{PROOFS_FILE} [layout] fixtures_dir",
    }
    return table


@cache
def python_quality(repo_root: Path = OWNING_REPO) -> PythonQuality:
    return parse_python_quality(composed_table(repo_root))
