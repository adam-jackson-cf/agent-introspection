from __future__ import annotations

from dataclasses import dataclass
from functools import cache
from pathlib import Path
from typing import cast

from gates.proof.settings import PROOFS_FILE, SettingsError, load_proofs, suite_layout, table

TABLE = "python_quality"
OWNING_REPO = Path(__file__).resolve().parents[2]

type Table = dict[str, object]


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


def composed_table(repo_root: Path = OWNING_REPO) -> Table:
    document = load_proofs(repo_root)
    composed = dict(table(document, TABLE))
    fixtures_dir = suite_layout(document).fixtures_dir
    excluded = composed.get("excluded_paths", {})
    composed["excluded_paths"] = {
        **(excluded if isinstance(excluded, dict) else {}),
        fixtures_dir: f"{PROOFS_FILE} [layout] fixtures_dir",
    }
    return composed


@cache
def python_quality(repo_root: Path = OWNING_REPO) -> PythonQuality:
    return parse_python_quality(composed_table(repo_root))
