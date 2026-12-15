"""Attribution-completeness caveat checks for CLI diagnosis views."""

from __future__ import annotations

from collections.abc import Mapping, Sequence
from typing import Any

from agent_introspection.diagnosis import _sql
from agent_introspection.facts import store as facts

HARNESS_UNATTRIBUTED_WARN_RATIO = 0.50
HARNESS_MIN_TASKS = 10
OVERALL_UNATTRIBUTED_WARN_RATIO = 0.25
OVERALL_MIN_TASKS = 20

_REMEDIATION = (
    "Inspect `agent-introspection doctor` and hook/plugin `workdir` capture, "
    "or re-run with `--include-unattributed`."
)


def _attribution_sql(database: str, span_days: int, harness: str) -> str:
    return (
        "SELECT\n"
        "    r.harness AS harness,\n"
        "    sum(r.tasks) AS tasks,\n"
        "    sumIf(r.tasks, r.bucket_class = 'unattributed' "
        "OR r.project_bucket = 'unattributed') AS unattributed_tasks\n"
        f"FROM {database}.daily_anchor_rollups AS r FINAL\n"
        f"WHERE r.date >= toDate(now(), 'UTC') - INTERVAL {span_days - 1} DAY\n"
        f"  AND {_sql.harness_clause(harness, database, 'r.')}\n"
        "  AND r.harness != ''\n"
        "GROUP BY r.harness\n"
        "ORDER BY unattributed_tasks DESC, tasks DESC, harness ASC\n"
        "FORMAT JSONEachRow\n"
    )


def _evaluate_rows(rows: Sequence[Mapping[str, Any]], span: int) -> list[dict[str, Any]]:
    affected: list[dict[str, Any]] = []
    total_tasks = 0
    unattributed_total = 0
    for row in rows:
        if "unattributed_tasks" not in row:
            continue
        h_name = str(row.get("harness") or "").strip()
        tasks = _sql.as_int(row.get("tasks"))
        if not h_name or tasks <= 0:
            continue
        unattr = max(0, min(_sql.as_int(row.get("unattributed_tasks")), tasks))
        total_tasks += tasks
        unattributed_total += unattr
        ratio = unattr / tasks
        if tasks >= HARNESS_MIN_TASKS and ratio >= HARNESS_UNATTRIBUTED_WARN_RATIO:
            affected.append({
                "harness": h_name,
                "unattributed_tasks": unattr,
                "total_tasks": tasks,
                "unattributed_share_pct": round(100.0 * ratio, 1),
            })

    caveats: list[dict[str, Any]] = []
    if affected:
        summary = ", ".join(
            f"{item['harness']} ({item['unattributed_tasks']}/{item['total_tasks']}, "
            f"{item['unattributed_share_pct']:.1f}%)"
            for item in affected
        )
        caveats.append({
            "code": "harness_attribution_drop",
            "severity": "warning",
            "message": (
                f"Attribution drop in the last {span}d: {summary} tasks are unattributed "
                f"and excluded from default attributed views. {_REMEDIATION}"
            ),
            "affected_harnesses": affected,
        })
    if total_tasks >= OVERALL_MIN_TASKS:
        overall_ratio = unattributed_total / total_tasks
        if overall_ratio >= OVERALL_UNATTRIBUTED_WARN_RATIO:
            share_pct = round(100.0 * overall_ratio, 1)
            caveats.append({
                "code": "high_unattributed_share",
                "severity": "warning",
                "message": (
                    f"{unattributed_total}/{total_tasks} tasks ({share_pct:.1f}%) in the "
                    f"last {span}d are unattributed and excluded from default attributed views. "
                    f"{_REMEDIATION}"
                ),
                "unattributed_tasks": unattributed_total,
                "total_tasks": total_tasks,
                "unattributed_share_pct": share_pct,
            })
    return caveats


def attribution_completeness_caveats(  # ruff: ignore[too-many-parameters]
    run: facts.SqlRunner,
    *,
    database: str,
    days: int,
    harness: str = "",
    include_unattributed: bool = False,
    include_all_classes: bool = False,
    bucket: str = "",
) -> list[dict[str, Any]]:
    """Warn when recent unattributed task volume indicates broken attribution hidden by defaults."""
    if include_unattributed or include_all_classes or bucket == "unattributed":
        return []
    try:
        db = _sql.validate_db(database)
        span = min(max(1, int(days)), 30)
        rows = _sql.query_rows(run, _attribution_sql(db, span, harness))
    except (facts.FactsError, OSError, RuntimeError, ValueError):
        return []
    return _evaluate_rows(rows, span)
