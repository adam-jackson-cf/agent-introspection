from __future__ import annotations

import json
import tomllib
from collections.abc import Iterable, Sequence
from dataclasses import dataclass, field
from functools import cache, lru_cache
from importlib.resources import files
from typing import Any, Final, cast

from agent_introspection.facts.http import sql_string
from agent_introspection.foundation.config import ConfigurationError

DATABASE = "introspection"
REGISTRY_FILE = "signal_support.toml"
_ALIGNMENTS = ("aligned", "differs", "not applicable", "not emitted")
REACHES = frozenset({"aligned", "differs", "not applicable"})
_ROUTELESS = frozenset({"not applicable", "not emitted"})
_HARNESS_GROUPS = {"codex": ("codex-app-server", "codex_cli_rs", "codex_exec")}
SERVICE_ALIASES: Final[dict[str, str]] = {"Codex Desktop": "codex-app-server"}
ENABLED_HARNESSES = f"(SELECT harness FROM {DATABASE}.harnesses WHERE enabled = 1)"
SOURCE_TABLES = {"spans": "spans", "logs": "logs", "hooks": "hook_rows"}
_SOURCES = tuple(SOURCE_TABLES)


def canonical_service_name(service_name: str) -> str:
    return SERVICE_ALIASES.get(service_name, service_name)


def canonical_service_sql(expr: str) -> str:
    if not SERVICE_ALIASES:
        return expr
    if len(SERVICE_ALIASES) == 1:
        raw, canonical = next(iter(SERVICE_ALIASES.items()))
        return f"if(({expr}) = {sql_string(raw)}, {sql_string(canonical)}, ({expr}))"
    arms = ", ".join(
        f"({expr}) = {sql_string(raw)}, {sql_string(canonical)}"
        for raw, canonical in SERVICE_ALIASES.items()
    )
    return f"multiIf({arms}, ({expr}))"


def service_names_with_aliases(canonical_names: Iterable[str]) -> tuple[str, ...]:
    names = list(canonical_names)
    canonical_set = set(names)
    result: list[str] = []
    seen: set[str] = set()
    for name in names:
        if name not in seen:
            seen.add(name)
            result.append(name)
    for raw, canonical in SERVICE_ALIASES.items():
        if canonical in canonical_set and raw not in seen:
            seen.add(raw)
            result.append(raw)
    return tuple(result)


type Row = dict[str, str | int]


class RegistryError(ValueError):
    pass


@dataclass(frozen=True)
class Registry:
    signals: list[Row]
    routes: list[Row]
    support: list[Row]
    strays: list[Row]
    excluded: list[Row]
    harnesses: dict[str, str] = field(default_factory=dict)
    views: dict[str, str] = field(default_factory=dict)
    requires: dict[str, tuple[str, ...]] = field(default_factory=dict)
    producers: dict[str, str] = field(default_factory=dict)


def enabled_filter(column: str = "harness") -> str:
    return f"{column} IN {ENABLED_HARNESSES}"


def _sql(name: str) -> str:
    return files("agent_introspection.facts.sql").joinpath(name).read_text()


@cache
def registry_harnesses() -> tuple[str, ...]:
    harnesses = cast(dict[str, str], tomllib.loads(_sql(REGISTRY_FILE)).get("harnesses", {}))
    if not harnesses:
        raise RegistryError("registry needs [harnesses]")
    return tuple(harnesses)


def _require(condition: bool, message: str) -> None:
    if not condition:
        raise RegistryError(message)


def _text(entry: dict[str, Any], key: str, where: str) -> str:
    value = entry.get(key)
    _require(isinstance(value, str) and value.strip() != "", f"{where}: {key} must be text")
    return cast(str, value)


def _parse_routes(
    entries: list[dict[str, Any]], harnesses: dict[str, str]
) -> tuple[list[Row], dict[str, list[str]]]:
    rows: list[Row] = []
    covered_by: dict[str, list[str]] = {}
    for entry in entries:
        route = _text(entry, "id", "route")
        _require(route not in covered_by, f"duplicate route {route}")
        source = _text(entry, "source", route)
        _require(source in _SOURCES, f"{route}: source must be one of {', '.join(_SOURCES)}")
        expect = entry.get("expect", "rows")
        _require(expect in ("rows", "events"), f"{route}: expect must be rows or events")
        covered = cast(list[str], entry.get("harnesses", []))
        _require(bool(covered) and set(covered) <= set(harnesses), f"{route}: unknown harness")
        covered_by[route] = covered
        rows.extend(
            {
                "route": route,
                "harness": harness,
                "harness_label": harnesses[harness],
                "source": source,
                "match": _text(entry, "match", route),
                "expect": expect,
                "description": _text(entry, "description", route),
            }
            for harness in covered
        )
    return rows, covered_by


def _parse_strays(
    entries: list[dict[str, Any]], harnesses: dict[str, str], producers: dict[str, str]
) -> list[Row]:
    rows: list[Row] = []
    for entry in entries:
        stray = _text(entry, "id", "stray")
        harness = _text(entry, "harness", stray)
        _require(harness in harnesses or harness in producers, f"{stray}: unknown harness")
        source = _text(entry, "source", stray)
        _require(source in _SOURCES, f"{stray}: source must be one of {', '.join(_SOURCES)}")
        rows.append({
            "stray": stray,
            "harness": harness,
            "source": source,
            "match": _text(entry, "match", stray),
            "reason": _text(entry, "reason", stray),
        })
    return rows


def _expand_support(declared: dict[str, dict[str, str]]) -> dict[str, dict[str, str]]:
    expanded: dict[str, dict[str, str]] = {}
    for key, value in declared.items():
        for harness in _HARNESS_GROUPS.get(key, (key,)):
            if key in _HARNESS_GROUPS and harness in declared:
                continue
            expanded[harness] = value
    return expanded


def _parse_support(
    signal: str,
    unit: str,
    declared: dict[str, dict[str, str]],
    harnesses: dict[str, str],
    covered_by: dict[str, list[str]],
) -> list[Row]:
    expanded = _expand_support(declared)
    _require(set(expanded) == set(harnesses), f"{signal}: support must cover every harness")
    rows: list[Row] = []
    for harness, label in harnesses.items():
        value = expanded[harness]
        alignment = value.get("alignment", "")
        _require(alignment in _ALIGNMENTS, f"{signal}/{harness}: unknown alignment")
        route = value.get("route", "")
        note = value.get("note", "")
        if alignment in _ROUTELESS:
            _require(route == "", f"{signal}/{harness}: {alignment} has no route")
        else:
            _require(harness in covered_by.get(route, []), f"{signal}/{harness}: bad route")
        _require(
            alignment == "aligned" or note != "", f"{signal}/{harness}: {alignment} needs a note"
        )
        rows.append({
            "signal": signal,
            "harness": harness,
            "harness_label": label,
            "route": route,
            "unit": unit,
            "alignment": alignment,
            "note": note,
        })
    _require(
        any(row["route"] != "" for row in rows),
        f"{signal}: no harness emits it; list it under [[excluded]]",
    )
    return rows


def _parse_excluded(
    entries: list[dict[str, Any]], harnesses: dict[str, str], views: dict[str, str]
) -> list[Row]:
    rows: list[Row] = []
    for entry in entries:
        signal = _text(entry, "id", "excluded")
        view = _text(entry, "view", signal)
        _require(view in views, f"{signal}: unknown view {view}")
        missing = cast(list[str], entry.get("missing", []))
        _require(set(missing) <= set(harnesses), f"{signal}: unknown harness")
        _require(
            set(missing) == set(harnesses),
            f"{signal}: [[excluded]] is for signals no harness produces; list it as a "
            "[[signal]] with `not emitted` for the harnesses that lack it",
        )
        rows.append({
            "signal": signal,
            "view": view,
            "title": _text(entry, "title", signal),
            "missing": ", ".join(harnesses[harness] for harness in missing),
            "reason": _text(entry, "reason", signal),
        })
    return rows


def _requirements(document: dict[str, Any]) -> dict[str, tuple[str, ...]]:
    from agent_introspection.facts import capabilities

    return capabilities.requirements(document) if "capability" in document else {}


def parse_registry(document: dict[str, Any]) -> Registry:
    harnesses = cast(dict[str, str], document.get("harnesses", {}))
    views = cast(dict[str, str], document.get("views", {}))
    _require(bool(harnesses) and bool(views), "registry needs [harnesses] and [views]")
    routes, covered_by = _parse_routes(document.get("route", []), harnesses)
    signals: list[Row] = []
    support: list[Row] = []
    for order, entry in enumerate(document.get("signal", [])):
        signal = _text(entry, "id", "signal")
        _require(all(row["signal"] != signal for row in signals), f"duplicate signal {signal}")
        view = _text(entry, "view", signal)
        _require(view in views, f"{signal}: unknown view {view}")
        scope = entry.get("scope", "harness")
        _require(scope in ("harness", "system"), f"{signal}: scope must be harness or system")
        unit = _text(entry, "unit", signal)
        signals.append({
            "signal": signal,
            "view": view,
            "view_title": views[view],
            "view_order": list(views).index(view),
            "title": _text(entry, "title", signal),
            "question": _text(entry, "question", signal),
            "unit": unit,
            "formula": _text(entry, "formula", signal),
            "scope": scope,
            "sort": order,
        })
        declared = cast(dict[str, dict[str, str]], entry.get("support", {}))
        if scope == "system":
            _require(not declared, f"{signal}: system signals have no per-harness support")
        else:
            support.extend(_parse_support(signal, unit, declared, harnesses, covered_by))
    excluded = _parse_excluded(document.get("excluded", []), harnesses, views)
    listed = {row["signal"] for row in signals}
    _require(
        not listed & {row["signal"] for row in excluded},
        "a signal cannot be both listed and excluded",
    )
    return Registry(
        signals=signals,
        routes=routes,
        support=support,
        strays=_parse_strays(document.get("stray", []), harnesses, document.get("producers", {})),
        excluded=excluded,
        harnesses=dict(harnesses),
        views=dict(views),
        requires=_requirements(document),
        producers=dict(document.get("producers", {})),
    )


@lru_cache(maxsize=4)
def _parse_registry_text(raw: str) -> Registry:
    return parse_registry(tomllib.loads(raw))


def load_registry() -> Registry:
    return _parse_registry_text(_sql(REGISTRY_FILE))


def enabled_harnesses(registry: Registry, enabled: Sequence[str] | None) -> tuple[str, ...]:
    if enabled is None:
        return tuple(registry.harnesses)
    unknown = [
        key for key in enabled if key not in registry.harnesses and key not in _HARNESS_GROUPS
    ]
    if unknown:
        raise ConfigurationError(
            f"harnesses.enabled: unknown harness {', '.join(unknown)}; known: "
            + ", ".join([*registry.harnesses, *_HARNESS_GROUPS])
        )
    chosen = {harness for key in enabled for harness in _HARNESS_GROUPS.get(key, (key,))}
    return tuple(harness for harness in registry.harnesses if harness in chosen)


def harness_rows(registry: Registry, enabled: Sequence[str]) -> list[Row]:
    return [
        {"harness": harness, "label": label, "enabled": int(harness in enabled)}
        for harness, label in registry.harnesses.items()
    ]


def hidden_signals(registry: Registry, enabled: Sequence[str]) -> list[Row]:
    hidden: list[Row] = []
    for signal in registry.signals:
        by_note: dict[str, list[str]] = {}
        for row in registry.support:
            if (
                row["signal"] == signal["signal"]
                and row["harness"] in enabled
                and row["alignment"] not in REACHES
            ):
                by_note.setdefault(str(row["note"]), []).append(str(row["harness_label"]))
        hidden.extend(
            {
                "signal": signal["signal"],
                "view": signal["view"],
                "title": signal["title"],
                "missing": ", ".join(labels),
                "note": note,
            }
            for note, labels in by_note.items()
        )
    return hidden


def registry_statements(registry: Registry, enabled: Sequence[str]) -> list[str]:
    tables: dict[str, list[Row]] = {
        "harnesses": harness_rows(registry, enabled),
        "signals": registry.signals,
        "signal_routes": registry.routes,
        "signal_support": registry.support,
        "signal_strays": registry.strays,
        "signal_exclusions": registry.excluded,
    }
    return [
        f"INSERT INTO {DATABASE}.{table} SELECT * FROM format(JSONEachRow, "
        + sql_string("\n".join(json.dumps(row, ensure_ascii=False) for row in rows))
        + ")"
        for table, rows in tables.items()
        if rows
    ]


def route_check_statements(registry: Registry) -> list[str]:
    predicates = {(str(r["source"]), str(r["match"])) for r in [*registry.routes, *registry.strays]}
    return [
        f"SELECT countIf({match}) FROM {DATABASE}.{SOURCE_TABLES[source]} WHERE 0 FORMAT Null"
        for source, match in sorted(predicates)
    ]
