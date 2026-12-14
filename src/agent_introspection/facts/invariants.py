"""Read-only live data-invariant audit for `agent-introspection facts verify --invariants`."""

from __future__ import annotations

import json
from collections.abc import Callable, Mapping
from typing import Any, Final, cast

from agent_introspection.facts import store as facts

type SqlRunner = Callable[[str], str]

DEFAULT_INVARIANT_DAYS: Final = 14
_MAX_USAGE_DROP_PCT: Final = 5.0
_MAX_FANOUT_PCT: Final = 1.0
_MAX_ZERO_DURATION_PCT: Final = 50.0
_MIN_HOST_COVERAGE_PCT: Final = 90.0
_MAX_EMPTY_SESSION_PCT: Final = 5.0
_MAX_EMPTY_WORKDIR_PCT: Final = 80.0


def _query_rows(run: SqlRunner, sql: str) -> list[dict[str, Any]]:
    raw = run(f"{sql}\nFORMAT JSONEachRow")
    return [cast(dict[str, Any], json.loads(line)) for line in raw.splitlines() if line.strip()]


def _check_usage_to_task_attribution(run: SqlRunner, days: int) -> dict[str, Any]:
    sql = f"""
    WITH u AS (
        SELECT harness, sum(toFloat64(input_tokens + output_tokens)) AS usage_tokens
        FROM {facts.DATABASE}.usage_events_snapshot
        WHERE ts >= now64(9) - INTERVAL {days} DAY
        GROUP BY harness
    ),
    r AS (
        SELECT harness, sum(toFloat64(input_tokens + output_tokens)) AS rollup_tokens
        FROM {facts.DATABASE}.daily_anchor_rollups FINAL
        WHERE date >= toDate(now(), 'UTC') - INTERVAL {days - 1} DAY
        GROUP BY harness
    )
    SELECT
        coalesce(nullIf(u.harness, ''), r.harness) AS harness,
        coalesce(u.usage_tokens, 0.0) AS usage_tokens,
        coalesce(r.rollup_tokens, 0.0) AS rollup_tokens
    FROM u FULL OUTER JOIN r ON u.harness = r.harness
    ORDER BY harness
    """
    rows = _query_rows(run, sql)
    flagged: list[dict[str, Any]] = []
    for row in rows:
        usage_tok = float(row.get("usage_tokens") or 0.0)
        rollup_tok = float(row.get("rollup_tokens") or 0.0)
        if usage_tok <= 0:
            continue
        diff_pct = ((rollup_tok - usage_tok) / usage_tok) * 100.0
        if diff_pct > _MAX_FANOUT_PCT or diff_pct < -_MAX_USAGE_DROP_PCT:
            flagged.append({
                "harness": str(row.get("harness") or ""),
                "usage_tokens": int(usage_tok),
                "rollup_tokens": int(rollup_tok),
                "diff_pct": round(diff_pct, 2),
            })
    status = "warn" if flagged else "pass"
    detail = (
        f"{len(flagged)} harness(es) diverge between usage_events and rollups"
        if flagged
        else f"usage-to-rollup token parity within bounds ({len(rows)} harnesses)"
    )
    return {
        "name": "usage_to_task_attribution",
        "status": status,
        "detail": detail,
        "flagged": flagged,
    }


def _check_model_call_durations(run: SqlRunner, days: int) -> dict[str, Any]:
    sql = f"""
    SELECT
        harness,
        count() AS calls,
        countIf(duration_seconds < 0.1) AS sub100ms_calls
    FROM {facts.DATABASE}.model_calls_snapshot
    WHERE ts >= now64(9) - INTERVAL {days} DAY
    GROUP BY harness
    ORDER BY harness
    """
    rows = _query_rows(run, sql)
    flagged: list[dict[str, Any]] = []
    for row in rows:
        calls = int(row.get("calls") or 0)
        sub = int(row.get("sub100ms_calls") or 0)
        if calls < 20:
            continue
        pct = (100.0 * sub) / calls
        if pct > _MAX_ZERO_DURATION_PCT:
            flagged.append({
                "harness": str(row.get("harness") or ""),
                "calls": calls,
                "sub100ms_pct": round(pct, 1),
            })
    status = "warn" if flagged else "pass"
    detail = (
        f"{len(flagged)} harness(es) have >{_MAX_ZERO_DURATION_PCT:.0f}% sub-100ms model calls"
        if flagged
        else "model call durations healthy across harnesses"
    )
    return {
        "name": "model_call_duration_health",
        "status": status,
        "detail": detail,
        "flagged": flagged,
    }


def _check_host_attribution(run: SqlRunner, days: int) -> dict[str, Any]:
    sql = f"""
    SELECT
        harness,
        count() AS total_ops,
        countIf(host_name != '') AS with_host
    FROM {facts.DATABASE}.usage_events_snapshot
    WHERE ts >= now64(9) - INTERVAL {days} DAY
    GROUP BY harness
    ORDER BY harness
    """
    rows = _query_rows(run, sql)
    flagged: list[dict[str, Any]] = []
    for row in rows:
        total = int(row.get("total_ops") or 0)
        with_host = int(row.get("with_host") or 0)
        if total < 20:
            continue
        pct = (100.0 * with_host) / total
        if pct < _MIN_HOST_COVERAGE_PCT:
            flagged.append({
                "harness": str(row.get("harness") or ""),
                "total_ops": total,
                "host_pct": round(pct, 1),
            })
    status = "warn" if flagged else "pass"
    detail = (
        f"{len(flagged)} harness(es) below {_MIN_HOST_COVERAGE_PCT:.0f}% usage host.name coverage"
        if flagged
        else "usage host.name attribution healthy"
    )
    return {
        "name": "host_attribution_coverage",
        "status": status,
        "detail": detail,
        "flagged": flagged,
    }


def _check_canonical_events_quality(run: SqlRunner, days: int) -> dict[str, Any]:
    sql = f"""
    SELECT
        harness,
        count() AS rows,
        countIf(session_id = '') AS empty_session,
        countIf(workdir = '') AS empty_workdir,
        countIf(startsWith(session_id, 'e2e-rollout-')) AS synthetic_rows
    FROM {facts.DATABASE}.canonical_events FINAL
    WHERE ts >= now64(6) - INTERVAL {days} DAY AND harness != ''
    GROUP BY harness
    ORDER BY harness
    """
    rows = _query_rows(run, sql)
    flagged: list[dict[str, Any]] = []
    for row in rows:
        total = int(row.get("rows") or 0)
        if total == 0:
            continue
        empty_s_pct = (100.0 * int(row.get("empty_session") or 0)) / total
        empty_w_pct = (100.0 * int(row.get("empty_workdir") or 0)) / total
        synthetic = int(row.get("synthetic_rows") or 0)
        if (
            empty_s_pct > _MAX_EMPTY_SESSION_PCT
            or empty_w_pct > _MAX_EMPTY_WORKDIR_PCT
            or synthetic > 0
        ):
            flagged.append({
                "harness": str(row.get("harness") or ""),
                "rows": total,
                "empty_session_pct": round(empty_s_pct, 1),
                "empty_workdir_pct": round(empty_w_pct, 1),
                "synthetic_rows": synthetic,
            })
    status = "warn" if flagged else "pass"
    detail = (
        f"{len(flagged)} harness(es) have canonical_events attribution or canary anomalies"
        if flagged
        else "canonical_events session_id, workdir, and canary checks clean"
    )
    return {
        "name": "canonical_events_quality",
        "status": status,
        "detail": detail,
        "flagged": flagged,
    }


def _check_rollup_algebra(run: SqlRunner, days: int) -> dict[str, Any]:
    sql = f"""
    SELECT
        countIf(compaction_count < inferred_compaction_count) AS bad_compactions,
        countIf(explicit_outcome_calls > tool_calls) AS bad_explicit_calls,
        countIf(verified_tasks > edited_source_tasks) AS bad_verified_tasks
    FROM {facts.DATABASE}.daily_anchor_rollups FINAL
    WHERE date >= toDate(now(), 'UTC') - INTERVAL {days - 1} DAY
    """
    rows = _query_rows(run, sql)
    row: Mapping[str, Any] = rows[0] if rows else {}
    issues = {
        k: int(row.get(k) or 0)
        for k in ("bad_compactions", "bad_explicit_calls", "bad_verified_tasks")
        if int(row.get(k) or 0) > 0
    }
    status = "fail" if issues else "pass"
    detail = (
        f"rollup algebraic violations: {issues}"
        if issues
        else "daily_anchor_rollups algebraic invariants clean"
    )
    return {"name": "rollup_algebra", "status": status, "detail": detail, "issues": issues}


def verify_invariants(run: SqlRunner, *, days: int = DEFAULT_INVARIANT_DAYS) -> dict[str, Any]:
    """Run read-only live data-invariant checks over the facts store."""
    window = max(1, int(days))
    checks = [
        _check_usage_to_task_attribution(run, window),
        _check_model_call_durations(run, window),
        _check_host_attribution(run, window),
        _check_canonical_events_quality(run, window),
        _check_rollup_algebra(run, window),
    ]
    statuses = {c["status"] for c in checks}
    overall = "fail" if "fail" in statuses else ("warn" if "warn" in statuses else "pass")
    return {"status": overall, "days": window, "checks": checks}
