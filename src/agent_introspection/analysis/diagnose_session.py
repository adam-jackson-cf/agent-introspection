"""Annotated per-task Facts v2 trajectory and compressed phase summary for `diagnose session`."""

from __future__ import annotations

from collections import defaultdict
from collections.abc import Mapping
from typing import Any

from agent_introspection import facts
from agent_introspection.analysis import _sql
from agent_introspection.analysis.diagnose_filters import _round_opt

_PHASE_ALIAS = {
    "explore_read": "explore",
    "explore_search": "explore",
    "mutate_edit": "edit",
}


def _phase_token(call: dict[str, Any]) -> str:
    raw = str(call.get("action_kind") or call.get("tool_family") or call.get("tool") or "other")
    kind = _PHASE_ALIAS.get(raw, raw)
    outcome = str(call.get("outcome", ""))
    if kind == "verify":
        if outcome == "succeeded":
            return "verify:ok"
        if outcome == "failed":
            return "verify:fail"
        return "verify"
    if outcome == "failed":
        return f"{kind}:fail"
    return kind


def _compress_phases(calls: list[dict[str, Any]]) -> tuple[str, list[dict[str, Any]]]:
    runs: list[dict[str, Any]] = []
    for call in calls:
        token = _phase_token(call)
        if runs and runs[-1]["phase"] == token:
            runs[-1]["count"] += 1
        else:
            runs.append({"phase": token, "count": 1})
    summary_text = " -> ".join(f"{r['phase']}({r['count']})" for r in runs)
    return summary_text, runs


def _tool_error_entry(call: dict[str, Any]) -> dict[str, Any]:
    return {
        "tool": str(call.get("tool", "")),
        "action_kind": str(call.get("action_kind", "")),
        "command_head": str(call.get("command_head", "")),
        "command_sub": str(call.get("command_sub", "")),
        "error_category": str(call.get("error_category", "")),
        "failure_class": str(call.get("failure_class", "")),
        "exit_code": _sql.as_int(call.get("exit_code"))
        if call.get("exit_code") is not None
        else None,
        "duration_ms": _round_opt(_sql.as_opt_float(call.get("duration_ms"))),
    }


def _session_tool_calls(
    run: facts.SqlRunner,
    db: str,
    h_lit: str,
    s_lit: str,
    task_rows: list[dict[str, Any]],
) -> list[dict[str, Any]]:
    task_ids = [str(row["task_id"]) for row in task_rows if row.get("task_id")]
    task_id_clause = (
        f" OR task_id IN ({', '.join(facts.sql_string(tid) for tid in task_ids)})"
        if task_ids
        else ""
    )
    return _sql.query_rows(
        run,
        f"""
SELECT
    task_id,
    tool,
    tool_family,
    action_kind,
    outcome,
    command_head,
    command_sub,
    error_category,
    failure_class,
    exit_code,
    duration_ms
FROM {db}.tool_calls_snapshot
WHERE harness = {h_lit}
    AND (root_session_id = {s_lit} OR session_id = {s_lit}{task_id_clause})
ORDER BY ts ASC
FORMAT JSONEachRow
""",
    )


def _session_task_entry(
    task: Mapping[str, Any], task_calls: list[dict[str, Any]]
) -> dict[str, Any]:
    phases_text, phase_runs = _compress_phases(task_calls)
    errors = [_tool_error_entry(c) for c in task_calls if str(c.get("outcome")) == "failed"]
    return {
        "task_id": str(task["task_id"]),
        "turn_index": _sql.as_int(task.get("turn_index")),
        "start_ts": str(task.get("start_ts", "")),
        "model": str(task.get("model", "")),
        "effort": str(task.get("effort", "")),
        "repo_key": str(task.get("repo_key", "")),
        "project_bucket": str(task.get("project_bucket", "")),
        "bucket_class": str(task.get("bucket_class", "")),
        "task_type": str(task.get("task_type", "")),
        "duration_seconds": _round_opt(_sql.as_opt_float(task.get("duration_seconds"))),
        "post_first_error_s": _round_opt(_sql.as_opt_float(task.get("post_first_error_s"))),
        "cost_usd": _round_opt(_sql.as_opt_float(task.get("cost_usd")), 6),
        "subagent_cost_usd": _round_opt(_sql.as_opt_float(task.get("subagent_cost_usd")), 6),
        "phases": phases_text,
        "phase_runs": phase_runs,
        "read_edit_ratio": _round_opt(_sql.as_opt_float(task.get("read_edit_ratio"))),
        "blind_edited_files": _sql.as_int(task.get("blind_edited_files")),
        "verify_depth": str(task.get("verify_depth", "")),
        "verified_after_last_edit": _sql.as_int(task.get("verified_after_last_edit"))
        if _sql.as_int(task.get("edited_code")) == 1
        else None,
        "cache_cliff": bool(_sql.as_int(task.get("cache_cliff"))),
        "behavioral_regime": str(task.get("behavioral_regime", "")),
        "outcome_state": str(task.get("outcome_state", "")),
        "is_structural_clean": bool(_sql.as_int(task.get("is_structural_clean"))),
        "is_clean_interactive": bool(_sql.as_int(task.get("is_clean_interactive"))),
        "corrected_next": _sql.as_int(task.get("corrected_next"))
        if task.get("corrected_next") is not None
        else None,
        "correction_kind_next": str(task.get("correction_kind_next", "")),
        "friction_target_next": str(task.get("friction_target_next", "")),
        "proactive_gap_next": _round_opt(_sql.as_opt_float(task.get("proactive_gap_next")), 4),
        "frustrated": str(task.get("sentiment_next", "")) == "frustrated",
        "tool_errors": errors,
    }


def session(
    run: facts.SqlRunner,
    *,
    harness: str,
    session_id: str,
    database: str = facts.DATABASE,
) -> dict[str, Any]:
    """Annotated per-task Facts v2 trajectory and compressed phase summary for one session."""
    db = _sql.validate_db(database)
    if not harness.strip() or not session_id.strip():
        raise ValueError("harness and session_id must be non-empty")
    h_lit = facts.sql_string(harness)
    s_lit = facts.sql_string(session_id)

    task_rows = _sql.query_rows(
        run,
        f"""
SELECT
    task_id,
    turn_index,
    start_ts,
    model,
    effort,
    repo_key,
    project_bucket,
    bucket_class,
    task_type,
    duration_seconds,
    post_first_error_s,
    cost_usd,
    subagent_cost_usd,
    read_edit_ratio,
    blind_edited_files,
    edited_code,
    verify_depth,
    verified_after_last_edit,
    cache_cliff,
    behavioral_regime,
    outcome_state,
    is_structural_clean,
    is_clean_interactive,
    corrected_next,
    correction_kind_next,
    friction_target_next,
    proactive_gap_next,
    sentiment_next
FROM {db}.task_diagnostics_snapshot
WHERE harness = {h_lit} AND session_id = {s_lit}
ORDER BY start_ts ASC, task_id ASC
FORMAT JSONEachRow
""",
    )
    call_rows = _session_tool_calls(run, db, h_lit, s_lit, task_rows)

    calls_by_task: dict[str, list[dict[str, Any]]] = defaultdict(list)
    for call in call_rows:
        calls_by_task[str(call.get("task_id", ""))].append(call)

    annotated = [
        _session_task_entry(task, calls_by_task.get(str(task["task_id"]), [])) for task in task_rows
    ]
    total_dur = sum((t["duration_seconds"] or 0.0) for t in annotated)
    total_wasted = sum((t["post_first_error_s"] or 0.0) for t in annotated)
    total_cost = sum((t["cost_usd"] or 0.0) for t in annotated)
    total_subagent_cost = sum((t["subagent_cost_usd"] or 0.0) for t in annotated)
    return {
        "harness": harness,
        "session_id": session_id,
        "task_count": len(annotated),
        "summary": {
            "total_duration_s": round(total_dur, 2),
            "total_wasted_post_error_s": round(total_wasted, 2),
            "total_cost_usd": round(total_cost, 6),
            "total_subagent_cost_usd": round(total_subagent_cost, 6),
            "corrected_tasks": sum(1 for t in annotated if t["corrected_next"] == 1),
            "frustrated_tasks": sum(1 for t in annotated if t["frustrated"]),
            "cache_cliff_tasks": sum(1 for t in annotated if t["cache_cliff"]),
            "blind_edit_tasks": sum(1 for t in annotated if t["blind_edited_files"] > 0),
        },
        "tasks": annotated,
    }
