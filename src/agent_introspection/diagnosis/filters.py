"""Shared filter specs and ClickHouse WHERE builders for diagnose commands."""

from __future__ import annotations

import math
from dataclasses import dataclass

from agent_introspection.diagnosis import _sql
from agent_introspection.facts import project_buckets, store as facts


@dataclass(frozen=True)
class _FilterSpec:
    days: int
    harness: str = ""
    bucket: str = ""
    bucket_class: str = ""
    include_unattributed: bool = False
    include_all_classes: bool = False
    model: str = ""
    database: str = facts.DATABASE


@dataclass(frozen=True)
class _DriftSpec:
    database: str
    baseline_days: int
    recent_days: int
    model: str = ""
    harness: str = ""
    bucket: str = ""
    bucket_class: str = ""
    include_unattributed: bool = False
    include_all_classes: bool = False
    by_effort: bool = False

    @property
    def total_days(self) -> int:
        return self.baseline_days + self.recent_days


def _validate_bucket_class(bucket_class: str, *, include_unattributed: bool = False) -> str:
    project_buckets.expand_bucket_class_filter(
        bucket_class, include_unattributed=include_unattributed
    )
    return bucket_class


def _round_opt(value: float | None, digits: int = 2) -> float | None:
    if value is None or not math.isfinite(value):
        return None
    return round(value, digits)


def _pct(numerator: float, denominator: float) -> float | None:
    if denominator <= 0:
        return None
    return round(100.0 * numerator / denominator, 2)


def _default_hygiene(
    *,
    bucket: str = "",
    bucket_class: str = "",
    include_unattributed: bool = False,
    include_all_classes: bool = False,
    hygiene: str = "",
) -> str:
    if hygiene:
        return hygiene
    if include_all_classes or bucket_class not in (None, "", "code_generation", "prose_generation"):
        return ""
    if bucket == "unattributed" or include_unattributed:
        return "structural_clean"
    return "clean_interactive"


def _hygiene_filter_clause(
    spec: _FilterSpec,
    *,
    alias: str,
    allow_structural_clean_fallback: bool,
) -> str | None:
    if spec.include_all_classes or spec.bucket_class not in (
        None,
        "",
        "code_generation",
        "prose_generation",
    ):
        return None
    if spec.bucket != "unattributed" and not spec.include_unattributed:
        return f"{alias}is_clean_interactive = 1"
    if allow_structural_clean_fallback:
        return f"{alias}is_structural_clean = 1"
    if spec.include_unattributed and spec.bucket != "unattributed":
        return f"({alias}is_clean_interactive = 1 OR {alias}bucket_class = 'unattributed')"
    return None


def _bucket_class_clauses(
    spec: _FilterSpec,
    *,
    alias: str = "",
    require_clean_interactive: bool = False,
    allow_structural_clean_fallback: bool = False,
) -> list[str]:
    clauses: list[str] = []
    if spec.bucket:
        clauses.append(f"{alias}project_bucket = {facts.sql_string(spec.bucket)}")
    if spec.bucket_class:
        expanded = project_buckets.expand_bucket_class_filter(
            spec.bucket_class, include_unattributed=spec.include_unattributed
        )
        if len(expanded) == 1:
            clauses.append(f"{alias}bucket_class = {facts.sql_string(expanded[0])}")
        elif expanded:
            vals = ", ".join(facts.sql_string(cls) for cls in expanded)
            clauses.append(f"{alias}bucket_class IN ({vals})")
    if require_clean_interactive and (
        hygiene_clause := _hygiene_filter_clause(
            spec,
            alias=alias,
            allow_structural_clean_fallback=allow_structural_clean_fallback,
        )
    ):
        clauses.append(hygiene_clause)
    if not spec.bucket and not spec.bucket_class and not spec.include_all_classes:
        if spec.include_unattributed:
            excluded = ", ".join(
                facts.sql_string(cls)
                for cls in _sql.NON_INTERACTIVE_BUCKET_CLASSES
                if cls != "unattributed"
            )
            clauses.append(f"{alias}bucket_class NOT IN ({excluded})")
        else:
            excluded = ", ".join(
                facts.sql_string(cls) for cls in _sql.NON_INTERACTIVE_BUCKET_CLASSES
            )
            clauses.append(f"{alias}bucket_class NOT IN ({excluded})")
    return clauses


def _spawned_child_sessions_exclusion(alias: str = "") -> str:
    return f"{alias}is_subagent = 0"


def _rollup_where(spec: _FilterSpec, *, days: int | None = None, alias: str = "") -> str:
    span = max(1, spec.days if days is None else days)
    clauses = [
        f"{alias}date >= toDate(now(), 'UTC') - INTERVAL {span - 1} DAY",
        _sql.harness_clause(spec.harness, spec.database, alias),
        *_bucket_class_clauses(spec, alias=alias, require_clean_interactive=True),
    ]
    return " AND ".join(clauses)


def _task_where(
    spec: _FilterSpec,
    *,
    ts_col: str = "start_ts",
    alias: str = "",
    structural_clean: bool = False,
) -> str:
    clauses = [
        f"{alias}{ts_col} >= now() - INTERVAL {spec.days} DAY",
        _sql.harness_clause(spec.harness, spec.database, alias),
        f"NOT match({alias}session_id, '{project_buckets.AUTOMATED_TEST_SESSION}')",
        _sql.eval_sessions_exclusion(spec.database, alias),
    ]
    if structural_clean:
        clauses.append(f"{alias}is_structural_clean = 1")
    clauses.extend(
        _bucket_class_clauses(
            spec,
            alias=alias,
            require_clean_interactive=True,
            allow_structural_clean_fallback=not structural_clean,
        )
    )
    if spec.model:
        clauses.append(f"{alias}model = {facts.sql_string(spec.model)}")
    return " AND ".join(clauses)


def _tool_where(spec: _FilterSpec, *, alias: str = "") -> str:
    clauses = [
        f"{alias}ts >= now() - INTERVAL {spec.days} DAY",
        _sql.harness_clause(spec.harness, spec.database, alias),
        f"NOT match({alias}session_id, '{project_buckets.AUTOMATED_TEST_SESSION}')",
        f"NOT match({alias}workdir, '{project_buckets.EVALUATION_PATH}')",
        *_bucket_class_clauses(spec, alias=alias),
    ]
    return " AND ".join(clauses)


def _model_call_where(days: int, *, harness: str, model: str, database: str) -> str:
    clauses = [
        f"ts >= now() - INTERVAL {days} DAY",
        _sql.harness_clause(harness, database),
        f"NOT match(session_id, '{project_buckets.AUTOMATED_TEST_SESSION}')",
        "model != ''",
    ]
    if model:
        clauses.append(f"model = {facts.sql_string(model)}")
    return " AND ".join(clauses)
