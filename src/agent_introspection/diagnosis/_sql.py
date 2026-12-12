"""Shared ClickHouse SQL filter, pagination, and row-parsing helpers for diagnosis modules."""

from __future__ import annotations

import json
import math
import re
from collections.abc import Callable, Sequence
from typing import Any, Final

from agent_introspection.facts import project_buckets, store as facts

_DB_IDENTIFIER: Final[re.Pattern[str]] = re.compile(r"^[A-Za-z_][A-Za-z0-9_]*$")

HARNESS_GROUPS: Final[dict[str, tuple[str, ...]]] = {
    "codex": ("codex-app-server", "codex_cli_rs", "codex_exec"),
}

NON_INTERACTIVE_BUCKET_CLASSES: Final[tuple[str, ...]] = (
    project_buckets.NON_INTERACTIVE_BUCKET_CLASSES
)
ENV_FAILURE_CATEGORIES: Final[tuple[str, ...]] = project_buckets.ENV_FAILURE_CATEGORIES


def validate_db(database: str) -> str:
    if not _DB_IDENTIFIER.fullmatch(database):
        raise ValueError(f"invalid database identifier: {database!r}")
    return database


def validate_positive(name: str, value: int) -> int:
    if value < 1:
        raise ValueError(f"{name} must be >= 1, got {value}")
    return value


def query_rows(run: facts.SqlRunner, sql: str) -> list[dict[str, Any]]:
    raw = run(sql)
    return [json.loads(line) for line in raw.splitlines() if line.strip()]


def as_int(value: Any, default: int = 0) -> int:
    if value is None or value == "":
        return default
    try:
        numeric = float(value)
    except (TypeError, ValueError):
        return default
    if not math.isfinite(numeric):
        return default
    return round(numeric)


def as_opt_float(value: Any) -> float | None:
    if value is None or value == "":
        return None
    try:
        numeric = float(value)
    except (TypeError, ValueError):
        return None
    return numeric if math.isfinite(numeric) else None


def as_float(value: Any, default: float = 0.0) -> float:
    parsed = as_opt_float(value)
    return default if parsed is None else parsed


def harness_clause(harness: str, database: str, alias: str = "") -> str:
    if harness:
        members = HARNESS_GROUPS.get(harness, (harness,))
        if len(members) == 1:
            return f"{alias}harness = {facts.sql_string(members[0])}"
        vals = ", ".join(facts.sql_string(member) for member in members)
        return f"{alias}harness IN ({vals})"
    if database == facts.DATABASE:
        return facts.enabled_filter(f"{alias}harness")
    return f"{alias}harness IN (SELECT harness FROM {database}.harnesses WHERE enabled = 1)"


def eval_sessions_exclusion(database: str, alias: str = "") -> str:
    return (
        f"({alias}harness, {alias}session_id) NOT IN ("
        f"SELECT harness, session_id FROM {database}.tool_calls_snapshot "
        "WHERE session_id != '' AND workdir != '' "
        "GROUP BY harness, session_id "
        f"HAVING min(match(workdir, '{project_buckets.EVALUATION_PATH}')) = 1)"
    )


def cursor_clause(columns: str, after: Sequence[str]) -> str:
    if not after:
        return ""
    cursor = ", ".join(facts.sql_string(value) for value in after)
    return f" AND ({columns}) > ({cursor})"


def paged_rows(
    run: facts.SqlRunner,
    build_sql: Callable[[Sequence[str]], str],
    cursor_keys: Sequence[str],
    *,
    page_rows: int,
) -> list[dict[str, Any]]:
    validate_positive("page_rows", page_rows)
    rows: list[dict[str, Any]] = []
    after: tuple[str, ...] = ()
    while True:
        page = query_rows(run, build_sql(after))
        rows.extend(page)
        if len(page) < page_rows:
            return rows
        last = page[-1]
        after = tuple(str(last.get(key) or "") for key in cursor_keys)
