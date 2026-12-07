from __future__ import annotations

import json
import math
import re
from collections import defaultdict
from collections.abc import Mapping, Sequence
from dataclasses import dataclass, field
from pathlib import Path, PurePosixPath
from typing import Any

from agent_introspection import diagnose_stats as stats, facts, findings
from agent_introspection.analysis import (
    ast_metrics,
    bridges,
    fault_linkage,
    git_extract,
    jev_actions,
    scope as analysis_scope,
    themes,
    trends,
)

_DB_IDENTIFIER = re.compile(r"^[A-Za-z_][A-Za-z0-9_]*$")
_LOW_EFFORTS = frozenset({"minimal", "low", "medium"})
_HIGH_EFFORTS = frozenset({"high", "xhigh", "max"})
_NGRAM_ROW_LIMIT = 50_000
_POLLING_TOOLS = (
    "'wait', 'write_stdin', 'wait_agent', 'wait_threads', "
    "'collaborationwait_agent', 'sleep', 'get_goal', 'get_usage_limits'"
)

_DRIFT_RATE_SPECS: tuple[tuple[str, str, str, str, str], ...] = (
    ("operational", "cache_cliff_rate", "cache_cliff_n", "tasks", "up"),
    ("epistemic_thoroughness", "blind_edit_rate", "blind_edit_n", "edited_den", "up"),
    ("proactiveness", "verified_after_edit_rate", "verified_after_edit_n", "edited_den", "down"),
    ("proactiveness", "green_at_stop_rate", "green_at_stop_n", "green_at_stop_den", "down"),
    ("proactiveness", "continue_tax_rate", "continue_tax_n", "continue_tax_den", "up"),
    ("proactiveness", "ask_user_rate", "ask_user_n", "tasks", "up"),
    (
        "proactiveness",
        "incomplete_correction_rate",
        "incomplete_correction_n",
        "corrected_den",
        "up",
    ),
    ("proactiveness", "proactive_gap_rate", "proactive_gap_n", "proactive_gap_den", "up"),
    ("outcome_fidelity", "corrected_rate", "corrected_n", "corrected_den", "up"),
    ("outcome_fidelity", "frustrated_rate", "frustrated_n", "frustrated_den", "up"),
    ("outcome_fidelity", "clean_rate", "clean_n", "clean_den", "down"),
    ("outcome_fidelity", "loop_rate", "loop_n", "tasks", "up"),
)

_DRIFT_MEDIAN_SPECS: tuple[tuple[str, str, str, str], ...] = (
    ("operational", "min_cache_rate_p50", "min_cache_rate_p50", "tasks"),
    ("thinking_depth", "reasoning_per_step_p50", "reasoning_per_step_p50", "tasks"),
    ("thinking_depth", "reasoning_share_p50", "reasoning_share_p50", "tasks"),
    ("thinking_depth", "model_steps_p50", "model_steps_p50", "tasks"),
    ("epistemic_thoroughness", "read_edit_ratio_p50", "read_edit_ratio_p50", "edited_den"),
    ("epistemic_thoroughness", "reads_before_edit_p50", "reads_before_edit_p50", "edited_den"),
)

_DAILY_CONTROL_SPECS: tuple[tuple[str, str, str], ...] = (
    ("corrected_rate", "tasks", "up"),
    ("reasoning_per_step_p50", "tasks", "down"),
    ("read_edit_ratio_p50", "tasks", "down"),
    ("verified_after_edit_rate", "tasks", "down"),
    ("ttft_p50", "calls", "up"),
    ("output_rate", "calls", "down"),
)

_SIGNIFICANT_WATCH_METRICS = frozenset({
    "corrected_rate",
    "frustrated_rate",
    "clean_rate",
    "verified_after_edit_rate",
    "blind_edit_rate",
    "cache_cliff_rate",
    "proactive_gap_rate",
})


@dataclass(frozen=True)
class _FilterSpec:
    days: int
    harness: str = ""
    repo: str = ""
    model: str = ""
    database: str = facts.DATABASE


@dataclass(frozen=True)
class _DriftSpec:
    database: str
    baseline_days: int
    recent_days: int
    model: str = ""
    harness: str = ""
    by_effort: bool = False

    @property
    def total_days(self) -> int:
        return self.baseline_days + self.recent_days


def _validate_db(database: str) -> str:
    if not _DB_IDENTIFIER.fullmatch(database):
        raise ValueError(f"invalid database identifier: {database!r}")
    return database


def _validate_positive(name: str, value: int) -> int:
    if value < 1:
        raise ValueError(f"{name} must be >= 1, got {value}")
    return value


def _query_rows(run: facts.SqlRunner, sql: str) -> list[dict[str, Any]]:
    raw = run(sql)
    return [json.loads(line) for line in raw.splitlines() if line.strip()]


def _as_int(value: Any, default: int = 0) -> int:
    if value is None or value == "":
        return default
    try:
        numeric = float(value)
    except (TypeError, ValueError):
        return default
    if not math.isfinite(numeric):
        return default
    return round(numeric)


def _as_float(value: Any) -> float | None:
    if value is None or value == "":
        return None
    try:
        numeric = float(value)
    except (TypeError, ValueError):
        return None
    return numeric if math.isfinite(numeric) else None


def _round_opt(value: float | None, digits: int = 2) -> float | None:
    if value is None or not math.isfinite(value):
        return None
    return round(value, digits)


def _pct(numerator: float, denominator: float) -> float | None:
    if denominator <= 0:
        return None
    return round(100.0 * numerator / denominator, 2)


def _harness_clause(harness: str, database: str, alias: str = "") -> str:
    if harness:
        return f"{alias}harness = {facts.sql_string(harness)}"
    if database == facts.DATABASE:
        return facts.enabled_filter(f"{alias}harness")
    return f"{alias}harness IN (SELECT harness FROM {database}.harnesses WHERE enabled = 1)"


def _eval_sessions_exclusion(database: str, alias: str = "") -> str:
    return (
        f"({alias}harness, {alias}session_id) NOT IN ("
        f"SELECT harness, session_id FROM {database}.tool_calls_snapshot "
        "WHERE session_id != '' AND workdir != '' "
        "GROUP BY harness, session_id "
        f"HAVING min(match(workdir, '{findings.EVALUATION_PATH}')) = 1)"
    )


def _task_where(spec: _FilterSpec, *, ts_col: str = "start_ts", alias: str = "") -> str:
    clauses = [
        f"{alias}{ts_col} >= now() - INTERVAL {spec.days} DAY",
        _harness_clause(spec.harness, spec.database, alias),
        f"NOT match({alias}session_id, '{findings.AUTOMATED_TEST_SESSION}')",
        _eval_sessions_exclusion(spec.database, alias),
    ]
    if spec.repo:
        clauses.append(f"{alias}repo_key = {facts.sql_string(spec.repo)}")
    if spec.model:
        clauses.append(f"{alias}model = {facts.sql_string(spec.model)}")
    return " AND ".join(clauses)


def _tool_where(spec: _FilterSpec, *, alias: str = "") -> str:
    clauses = [
        f"{alias}ts >= now() - INTERVAL {spec.days} DAY",
        _harness_clause(spec.harness, spec.database, alias),
        f"NOT match({alias}session_id, '{findings.AUTOMATED_TEST_SESSION}')",
        f"NOT match({alias}workdir, '{findings.EVALUATION_PATH}')",
    ]
    if spec.repo:
        clauses.append(f"{alias}repo_key = {facts.sql_string(spec.repo)}")
    return " AND ".join(clauses)


def _model_call_where(days: int, *, harness: str, model: str, database: str) -> str:
    clauses = [
        f"ts >= now() - INTERVAL {days} DAY",
        _harness_clause(harness, database),
        f"NOT match(session_id, '{findings.AUTOMATED_TEST_SESSION}')",
        "model != ''",
    ]
    if model:
        clauses.append(f"model = {facts.sql_string(model)}")
    return " AND ".join(clauses)


def _summary_overview_sql(spec: _FilterSpec) -> str:
    where = _task_where(spec)
    return f"""
SELECT
    count() AS tasks,
    countIf(labelled = 1) AS labelled_tasks,
    countIf(clean_completion = 1) AS clean_n,
    countIf(clean_completion IS NOT NULL) AS clean_den,
    countIf(corrected_next = 1) AS corrected_n,
    countIf(corrected_next IS NOT NULL) AS corrected_den,
    countIf(sentiment_next = 'frustrated') AS frustrated_n,
    countIf(sentiment_next != '') AS frustrated_den,
    countIf(proactive_gap_next >= 0.5) AS proactive_gap_n,
    countIf(proactive_gap_next IS NOT NULL) AS proactive_gap_den,
    countIf(edited_code = 1) AS edited_den,
    countIf(edited_code = 1 AND verified_after_last_edit = 0) AS unverified_edit_n,
    countIf(edited_code = 1 AND blind_edited_files > 0) AS blind_edit_n,
    countIf(cache_cliff = 1) AS cache_cliff_n,
    sum(duration_seconds) AS total_duration_s,
    sum(post_first_error_s) AS wasted_post_error_s,
    countIf(edited_code = 1 AND verified_after_last_edit = 0 AND corrected_next = 1)
        AS unverified_corr_n,
    countIf(edited_code = 1 AND verified_after_last_edit = 0 AND corrected_next IS NOT NULL)
        AS unverified_corr_den,
    countIf(edited_code = 1 AND verified_after_last_edit = 1 AND corrected_next = 1)
        AS verified_corr_n,
    countIf(edited_code = 1 AND verified_after_last_edit = 1 AND corrected_next IS NOT NULL)
        AS verified_corr_den,
    countIf(edited_code = 1 AND blind_edited_files > 0 AND corrected_next = 1) AS blind_corr_n,
    countIf(edited_code = 1 AND blind_edited_files > 0 AND corrected_next IS NOT NULL)
        AS blind_corr_den,
    countIf(edited_code = 1 AND blind_edited_files = 0 AND corrected_next = 1) AS nonblind_corr_n,
    countIf(edited_code = 1 AND blind_edited_files = 0 AND corrected_next IS NOT NULL)
        AS nonblind_corr_den,
    countIf(coalesce(peak_input_tokens, 0.0) >= 100000
        AND correction_kind_next = 'ignored_instruction') AS high_ctx_ignored_n,
    countIf(coalesce(peak_input_tokens, 0.0) >= 100000 AND corrected_next IS NOT NULL)
        AS high_ctx_den,
    countIf(peak_input_tokens IS NOT NULL AND peak_input_tokens < 100000
        AND correction_kind_next = 'ignored_instruction') AS low_ctx_ignored_n,
    countIf(peak_input_tokens IS NOT NULL AND peak_input_tokens < 100000
        AND corrected_next IS NOT NULL) AS low_ctx_den,
    countIf(cache_cliff = 1 AND corrected_next = 1) AS cliff_corr_n,
    countIf(cache_cliff = 1 AND corrected_next IS NOT NULL) AS cliff_corr_den,
    countIf(cache_cliff = 0 AND corrected_next = 1) AS nocliff_corr_n,
    countIf(cache_cliff = 0 AND corrected_next IS NOT NULL) AS nocliff_corr_den,
    countIf(is_structural_clean = 1) AS structural_clean_n,
    countIf(is_clean_interactive = 1) AS clean_interactive_n,
    countIf(friction_target_next = 'assistant') AS assistant_friction_n,
    countIf(friction_target_next = 'environment_or_tooling') AS env_friction_n
FROM {spec.database}.task_diagnostics_snapshot
WHERE {where}
FORMAT JSONEachRow
"""


def _summary_overview(row: dict[str, Any]) -> dict[str, Any]:
    tasks = _as_int(row.get("tasks"))
    labelled = _as_int(row.get("labelled_tasks"))
    edited_den = _as_int(row.get("edited_den"))
    total_dur = _as_float(row.get("total_duration_s")) or 0.0
    wasted = _as_float(row.get("wasted_post_error_s")) or 0.0
    proactive_den = _as_int(row.get("proactive_gap_den")) or tasks
    return {
        "tasks": tasks,
        "labelled_tasks": labelled,
        "labelled_share_pct": _pct(labelled, tasks),
        "clean_completion_pct": _pct(_as_int(row.get("clean_n")), _as_int(row.get("clean_den"))),
        "corrected_pct": _pct(_as_int(row.get("corrected_n")), _as_int(row.get("corrected_den"))),
        "frustrated_pct": _pct(
            _as_int(row.get("frustrated_n")), _as_int(row.get("frustrated_den"))
        ),
        "proactive_gap_pct": _pct(_as_int(row.get("proactive_gap_n")), proactive_den),
        "edited_tasks": edited_den,
        "unverified_edit_pct": _pct(_as_int(row.get("unverified_edit_n")), edited_den),
        "blind_edit_pct": _pct(_as_int(row.get("blind_edit_n")), edited_den),
        "cache_cliff_pct": _pct(_as_int(row.get("cache_cliff_n")), tasks),
        "total_duration_s": round(total_dur, 2),
        "wasted_post_error_s": round(wasted, 2),
        "wasted_post_error_share_pct": _pct(wasted, total_dur),
        "structural_clean_tasks": _as_int(row.get("structural_clean_n")),
        "clean_interactive_tasks": _as_int(row.get("clean_interactive_n")),
        "assistant_friction_tasks": _as_int(row.get("assistant_friction_n")),
        "environment_friction_tasks": _as_int(row.get("env_friction_n")),
    }


def _rate_highlight(
    row: dict[str, Any],
    keys: tuple[str, str, str, str],
    template: str,
) -> str | None:
    comp = stats.rate_comparison(
        _as_int(row.get(keys[0])),
        _as_int(row.get(keys[1])),
        _as_int(row.get(keys[2])),
        _as_int(row.get(keys[3])),
        min_n=stats.MIN_RATE_N,
    )
    delta = comp["delta_pp"]
    if comp["significant"] and delta is not None and delta > 0:
        return template.format(delta=delta, n=_as_int(row.get(keys[1])))
    return None


def _summary_highlights(
    row: dict[str, Any], overview: dict[str, Any], drift_alerts: list[dict[str, Any]]
) -> list[str]:
    highlights: list[str] = []
    rate_checks = (
        (
            ("unverified_corr_n", "unverified_corr_den", "verified_corr_n", "verified_corr_den"),
            "Unverified edits correlate with +{delta}pp higher user corrections (n={n})",
        ),
        (
            ("blind_corr_n", "blind_corr_den", "nonblind_corr_n", "nonblind_corr_den"),
            "Blind edits correlate with +{delta}pp higher user corrections (n={n})",
        ),
        (
            ("cliff_corr_n", "cliff_corr_den", "nocliff_corr_n", "nocliff_corr_den"),
            "Cache cliffs correlate with +{delta}pp higher user corrections (n={n})",
        ),
    )
    for keys, template in rate_checks:
        note = _rate_highlight(row, keys, template)
        if note is not None:
            highlights.append(note)
    ctx_comp = stats.rate_comparison(
        _as_int(row.get("high_ctx_ignored_n")),
        _as_int(row.get("high_ctx_den")),
        _as_int(row.get("low_ctx_ignored_n")),
        _as_int(row.get("low_ctx_den")),
        min_n=stats.MIN_RATE_N,
    )
    if (
        ctx_comp["significant"]
        and ctx_comp["recent_rate"] is not None
        and ctx_comp["baseline_rate"]
        and ctx_comp["recent_rate"] / ctx_comp["baseline_rate"] >= 1.5
    ):
        ratio = round(ctx_comp["recent_rate"] / ctx_comp["baseline_rate"], 2)
        highlights.append(
            f"Context >= 100k tokens lifts ignored_instruction corrections by {ratio}x "
            f"(n={_as_int(row.get('high_ctx_den'))})"
        )
    wasted_share = overview["wasted_post_error_share_pct"]
    if overview["tasks"] >= stats.MIN_RATE_N and wasted_share is not None and wasted_share >= 15.0:
        highlights.append(
            f"Post-error recovery consumes {wasted_share}% of task wall time "
            f"({overview['wasted_post_error_s']}s across n={overview['tasks']})"
        )
    for alert in drift_alerts[:5]:
        signals = ", ".join(s["metric"] for s in alert["triggered_signals"][:3])
        highlights.append(
            f"Model {alert['model']} ({alert['harness']}): {alert['status']}"
            + (f" on {signals}" if signals else "")
        )
    return highlights


def summary(
    run: facts.SqlRunner,
    *,
    days: int = 30,
    harness: str = "",
    repo: str = "",
    database: str = facts.DATABASE,
) -> dict[str, Any]:
    """High-level diagnostic summary with archetypes, errors, repos, drift alerts, highlights."""
    db = _validate_db(database)
    spec = _FilterSpec(
        days=_validate_positive("days", days), harness=harness, repo=repo, database=db
    )
    where = _task_where(spec)
    overview_rows = _query_rows(run, _summary_overview_sql(spec))
    overview_raw = overview_rows[0] if overview_rows else {}
    overview = _summary_overview(overview_raw)
    total_tasks = overview["tasks"]

    archetype_rows = _query_rows(
        run,
        f"""
SELECT
    if(archetype = '', 'unknown', archetype) AS archetype,
    count() AS tasks,
    sum(duration_seconds) AS duration_s,
    sum(post_first_error_s) AS wasted_post_error_s
FROM {db}.task_diagnostics_snapshot
WHERE {where}
GROUP BY archetype
ORDER BY tasks DESC, archetype ASC
FORMAT JSONEachRow
""",
    )
    archetypes = [
        {
            "archetype": str(r["archetype"]),
            "tasks": _as_int(r.get("tasks")),
            "share_pct": _pct(_as_int(r.get("tasks")), total_tasks),
            "duration_s": round(_as_float(r.get("duration_s")) or 0.0, 2),
            "wasted_post_error_s": round(_as_float(r.get("wasted_post_error_s")) or 0.0, 2),
        }
        for r in archetype_rows
    ]

    error_rows = _query_rows(
        run,
        f"""
SELECT
    error_category,
    count() AS calls,
    uniqExactIf(task_id, task_id != '') AS tasks,
    uniqExactIf(session_id, session_id != '') AS sessions
FROM {db}.tool_calls_snapshot
WHERE {_tool_where(spec)} AND outcome = 'failed' AND error_category != ''
GROUP BY error_category
ORDER BY calls DESC, error_category ASC
LIMIT 15
FORMAT JSONEachRow
""",
    )
    top_error_categories = [
        {
            "error_category": str(r["error_category"]),
            "calls": _as_int(r.get("calls")),
            "tasks": _as_int(r.get("tasks")),
            "sessions": _as_int(r.get("sessions")),
        }
        for r in error_rows
    ]

    repo_rows = _query_rows(
        run,
        f"""
SELECT
    repo_key,
    anyIf(project_bucket, project_bucket != '') AS project_bucket,
    anyIf(bucket_class, bucket_class != '') AS bucket_class,
    count() AS tasks,
    countIf(corrected_next = 1) AS corrected_n,
    countIf(corrected_next IS NOT NULL) AS corrected_den,
    countIf(sentiment_next = 'frustrated') AS frustrated_n,
    countIf(sentiment_next != '') AS frustrated_den,
    sum(post_first_error_s) AS wasted_post_error_s,
    sum(duration_seconds) AS total_duration_s
FROM {db}.task_diagnostics_snapshot
WHERE {where} AND repo_key != ''
GROUP BY repo_key
ORDER BY wasted_post_error_s DESC, tasks DESC, repo_key ASC
LIMIT 15
FORMAT JSONEachRow
""",
    )
    top_repos = [
        {
            "repo_key": str(r["repo_key"]),
            "project_bucket": str(r.get("project_bucket", "")),
            "bucket_class": str(r.get("bucket_class", "")),
            "tasks": _as_int(r.get("tasks")),
            "corrected_pct": _pct(_as_int(r.get("corrected_n")), _as_int(r.get("corrected_den"))),
            "frustrated_pct": _pct(
                _as_int(r.get("frustrated_n")), _as_int(r.get("frustrated_den"))
            ),
            "wasted_post_error_s": round(_as_float(r.get("wasted_post_error_s")) or 0.0, 2),
            "total_duration_s": round(_as_float(r.get("total_duration_s")) or 0.0, 2),
        }
        for r in repo_rows
    ]

    drift_scan = drift(run, harness=harness, baseline_days=45, recent_days=14, database=db)
    drift_alerts = [
        {
            "model": m["model"],
            "harness": m["harness"],
            "status": m["status"],
            "triggered_signals": m["triggered_signals"],
            "sample_counts": m["sample_counts"],
        }
        for m in drift_scan["models"]
        if m["status"] not in ("stable", "insufficient_data")
    ]

    return {
        "window_days": spec.days,
        "filters": {"harness": harness, "repo": repo},
        "overview": overview,
        "archetypes": archetypes,
        "top_error_categories": top_error_categories,
        "top_repos": top_repos,
        "drift_alerts": drift_alerts,
        "highlights": _summary_highlights(overview_raw, overview, drift_alerts),
    }


def _drift_group_cols(by_effort: bool) -> tuple[str, str]:
    if by_effort:
        return ("model, harness, effort", "model, harness, effort")
    return ("model, harness, '' AS effort", "model, harness")


def _drift_task_strata_sql(cfg: _DriftSpec) -> str:
    spec = _FilterSpec(
        days=cfg.total_days, harness=cfg.harness, model=cfg.model, database=cfg.database
    )
    select_cols, group_cols = _drift_group_cols(cfg.by_effort)
    where = _task_where(spec) + " AND model != ''"
    return f"""
SELECT
    {select_cols},
    if(task_type = '', 'unlabelled', task_type) AS task_type,
    if(start_ts >= now() - INTERVAL {cfg.recent_days} DAY, 'recent', 'baseline') AS window,
    count() AS tasks,
    countIf(clean_completion = 1) AS clean_n,
    countIf(clean_completion IS NOT NULL) AS clean_den,
    countIf(corrected_next = 1) AS corrected_n,
    countIf(corrected_next IS NOT NULL) AS corrected_den,
    countIf(sentiment_next = 'frustrated') AS frustrated_n,
    countIf(sentiment_next != '') AS frustrated_den,
    countIf(has_loop = 1) AS loop_n,
    countIf(cache_cliff = 1) AS cache_cliff_n,
    quantileExactIf(0.5)(min_cache_rate, min_cache_rate IS NOT NULL) AS min_cache_rate_p50,
    quantileExactIf(0.5)(reasoning_per_step, reasoning_per_step IS NOT NULL)
        AS reasoning_per_step_p50,
    quantileExactIf(0.5)(reasoning_share, reasoning_share IS NOT NULL) AS reasoning_share_p50,
    quantileExact(0.5)(model_steps) AS model_steps_p50,
    quantileExactIf(0.5)(read_edit_ratio, edited_code = 1 AND read_edit_ratio IS NOT NULL)
        AS read_edit_ratio_p50,
    quantileExactIf(0.5)(reads_before_first_edit, edited_code = 1)
        AS reads_before_edit_p50,
    countIf(edited_code = 1 AND blind_edited_files > 0) AS blind_edit_n,
    countIf(edited_code = 1) AS edited_den,
    countIf(edited_code = 1 AND verified_after_last_edit = 1) AS verified_after_edit_n,
    countIf(last_verify_passed = 1) AS green_at_stop_n,
    countIf(last_verify_passed IS NOT NULL) AS green_at_stop_den,
    countIf(followed_by_continue = 1) AS continue_tax_n,
    countIf(followed_by_continue IS NOT NULL) AS continue_tax_den,
    countIf(ask_user_calls > 0) AS ask_user_n,
    countIf(correction_kind_next = 'incomplete') AS incomplete_correction_n,
    countIf(proactive_gap_next >= 0.5) AS proactive_gap_n,
    countIf(proactive_gap_next IS NOT NULL) AS proactive_gap_den
FROM {cfg.database}.task_diagnostics_snapshot
WHERE {where}
GROUP BY {group_cols}, task_type, window
FORMAT JSONEachRow
"""


def _drift_calls_sql(cfg: _DriftSpec) -> str:
    where = _model_call_where(
        cfg.total_days, harness=cfg.harness, model=cfg.model, database=cfg.database
    )
    return f"""
SELECT
    model,
    harness,
    if(ts >= now() - INTERVAL {cfg.recent_days} DAY, 'recent', 'baseline') AS window,
    count() AS calls,
    countIf(outcome = 'failed') AS failed_calls,
    quantileExactIf(0.5)(ttft_seconds, ttft_seconds IS NOT NULL) AS ttft_p50,
    quantileExactIf(0.5)(
        output_tokens / duration_seconds,
        duration_seconds > 0 AND output_tokens > 0
    ) AS output_rate
FROM {cfg.database}.model_calls_snapshot
WHERE {where}
GROUP BY model, harness, window
FORMAT JSONEachRow
"""


def _drift_daily_tasks_sql(cfg: _DriftSpec) -> str:
    spec = _FilterSpec(
        days=cfg.total_days, harness=cfg.harness, model=cfg.model, database=cfg.database
    )
    select_cols, group_cols = _drift_group_cols(cfg.by_effort)
    where = _task_where(spec) + " AND model != ''"
    return f"""
SELECT
    toString(toDate(start_ts)) AS day,
    {select_cols},
    if(start_ts >= now() - INTERVAL {cfg.recent_days} DAY, 'recent', 'baseline') AS window,
    if(
        countIf(corrected_next IS NOT NULL) > 0,
        100.0 * countIf(corrected_next = 1) / countIf(corrected_next IS NOT NULL),
        NULL
    ) AS corrected_rate,
    quantileExactIf(0.5)(reasoning_per_step, reasoning_per_step IS NOT NULL)
        AS reasoning_per_step_p50,
    quantileExactIf(0.5)(read_edit_ratio, edited_code = 1 AND read_edit_ratio IS NOT NULL)
        AS read_edit_ratio_p50,
    if(
        countIf(edited_code = 1) > 0,
        100.0 * countIf(edited_code = 1 AND verified_after_last_edit = 1)
            / countIf(edited_code = 1),
        NULL
    ) AS verified_after_edit_rate
FROM {cfg.database}.task_diagnostics_snapshot
WHERE {where}
GROUP BY day, {group_cols}, window
ORDER BY day ASC
FORMAT JSONEachRow
"""


def _drift_daily_calls_sql(cfg: _DriftSpec) -> str:
    where = _model_call_where(
        cfg.total_days, harness=cfg.harness, model=cfg.model, database=cfg.database
    )
    return f"""
SELECT
    toString(toDate(ts)) AS day,
    model,
    harness,
    if(ts >= now() - INTERVAL {cfg.recent_days} DAY, 'recent', 'baseline') AS window,
    quantileExactIf(0.5)(ttft_seconds, ttft_seconds IS NOT NULL) AS ttft_p50,
    quantileExactIf(0.5)(
        output_tokens / duration_seconds,
        duration_seconds > 0 AND output_tokens > 0
    ) AS output_rate
FROM {cfg.database}.model_calls_snapshot
WHERE {where}
GROUP BY day, model, harness, window
ORDER BY day ASC
FORMAT JSONEachRow
"""


def _build_rate_strata(
    by_task_type: dict[str, dict[str, dict[str, Any]]], n_key: str, den_key: str
) -> tuple[list[dict[str, Any]], tuple[int, int, int, int]]:
    strata: list[dict[str, Any]] = []
    tot_rn = tot_rd = tot_bn = tot_bd = 0
    for task_type, windows in sorted(by_task_type.items()):
        rec = windows.get("recent", {})
        base = windows.get("baseline", {})
        rn, rd = _as_int(rec.get(n_key)), _as_int(rec.get(den_key))
        bn, bd = _as_int(base.get(n_key)), _as_int(base.get(den_key))
        tot_rn += rn
        tot_rd += rd
        tot_bn += bn
        tot_bd += bd
        strata.append({
            "task_type": task_type,
            "recent_n": rn,
            "recent_den": rd,
            "base_n": bn,
            "base_den": bd,
        })
    return strata, (tot_rn, tot_rd, tot_bn, tot_bd)


def _build_median_strata(
    by_task_type: dict[str, dict[str, dict[str, Any]]], med_key: str, den_key: str
) -> list[dict[str, Any]]:
    strata: list[dict[str, Any]] = []
    for task_type, windows in sorted(by_task_type.items()):
        rec = windows.get("recent", {})
        base = windows.get("baseline", {})
        strata.append({
            "task_type": task_type,
            "recent_median": _as_float(rec.get(med_key)),
            "recent_den": _as_int(rec.get(den_key)),
            "base_median": _as_float(base.get(med_key)),
            "base_den": _as_int(base.get(den_key)),
        })
    return strata


def _scalar_delta(recent: float | None, baseline: float | None) -> dict[str, Any]:
    r_val = _round_opt(recent, 4)
    b_val = _round_opt(baseline, 4)
    delta = round(r_val - b_val, 4) if r_val is not None and b_val is not None else None
    pct_change = (
        round(100.0 * delta / b_val, 2) if delta is not None and b_val not in (None, 0.0) else None
    )
    return {"recent": r_val, "baseline": b_val, "delta": delta, "pct_change": pct_change}


def _drift_metrics_bundle(
    by_task_type: dict[str, dict[str, dict[str, Any]]],
    call_windows: dict[str, dict[str, Any]],
) -> tuple[dict[str, dict[str, Any]], list[dict[str, Any]]]:
    sections: dict[str, dict[str, Any]] = {
        "operational": {},
        "thinking_depth": {},
        "epistemic_thoroughness": {},
        "proactiveness": {},
        "outcome_fidelity": {},
    }
    rec_calls = call_windows.get("recent", {})
    base_calls = call_windows.get("baseline", {})
    sections["operational"]["ttft_p50"] = _scalar_delta(
        _as_float(rec_calls.get("ttft_p50")), _as_float(base_calls.get("ttft_p50"))
    )
    sections["operational"]["output_rate"] = _scalar_delta(
        _as_float(rec_calls.get("output_rate")), _as_float(base_calls.get("output_rate"))
    )
    sections["operational"]["call_error_rate"] = stats.rate_comparison(
        _as_int(rec_calls.get("failed_calls")),
        _as_int(rec_calls.get("calls")),
        _as_int(base_calls.get("failed_calls")),
        _as_int(base_calls.get("calls")),
    )
    watch_signals: list[dict[str, Any]] = []
    for section, metric, n_key, den_key, adverse in _DRIFT_RATE_SPECS:
        strata, (rn, rd, bn, bd) = _build_rate_strata(by_task_type, n_key, den_key)
        comp = stats.rate_comparison(rn, rd, bn, bd)
        mix = stats.mix_adjusted_rate(strata)
        sections[section][metric] = {**comp, "mix_adjusted": mix}
        delta = comp["delta_pp"]
        is_adverse = delta is not None and (
            (adverse == "up" and delta > 0) or (adverse == "down" and delta < 0)
        )
        if metric in _SIGNIFICANT_WATCH_METRICS and comp["significant"] and is_adverse:
            watch_signals.append({
                "metric": metric,
                "detector": "wilson_ci",
                "direction": adverse,
                "delta_pp": delta,
            })
    for section, metric, med_key, den_key in _DRIFT_MEDIAN_SPECS:
        strata = _build_median_strata(by_task_type, med_key, den_key)
        sections[section][metric] = stats.mix_adjusted_median(strata)
    return sections, watch_signals


def _drift_control_charts(
    daily_tasks: list[dict[str, Any]],
    daily_calls: list[dict[str, Any]],
) -> tuple[dict[str, Any], list[dict[str, Any]], list[dict[str, Any]]]:
    charts: dict[str, Any] = {}
    cusum_hits: list[dict[str, Any]] = []
    ewma_hits: list[dict[str, Any]] = []
    for metric, source, adverse in _DAILY_CONTROL_SPECS:
        rows = daily_tasks if source == "tasks" else daily_calls
        base_vals = [
            val
            for r in rows
            if r.get("window") == "baseline" and (val := _as_float(r.get(metric))) is not None
        ]
        rec_series = [
            (str(r["day"]), val)
            for r in rows
            if r.get("window") == "recent" and (val := _as_float(r.get(metric))) is not None
        ]
        mean, std = stats.baseline_stats(base_vals)
        cusum = stats.cusum_detect(rec_series, baseline_mean=mean, baseline_std=std)
        ewma = stats.ewma_detect(rec_series, baseline_mean=mean, baseline_std=std)
        charts[metric] = {
            "baseline_mean": round(mean, 4) if base_vals else None,
            "baseline_std": round(std, 4) if base_vals else None,
            "baseline_days": len(base_vals),
            "recent_days": len(rec_series),
            "cusum": cusum,
            "ewma": ewma,
        }
        if cusum["triggered"] and cusum["direction"] == adverse:
            cusum_hits.append({
                "metric": metric,
                "detector": "cusum",
                "direction": adverse,
                "first_trigger_day": cusum["first_trigger_day"],
                "peak_stat": cusum["peak_stat"],
            })
        if ewma["triggered"] and ewma["direction"] == adverse:
            ewma_hits.append({
                "metric": metric,
                "detector": "ewma",
                "direction": adverse,
                "first_trigger_day": ewma["first_trigger_day"],
                "latest_z": ewma["latest_z"],
            })
    return charts, cusum_hits, ewma_hits


def _drift_status(
    baseline_tasks: int,
    recent_tasks: int,
    cusum_hits: list[dict[str, Any]],
    ewma_hits: list[dict[str, Any]],
    watch_hits: list[dict[str, Any]],
) -> tuple[str, list[dict[str, Any]]]:
    if baseline_tasks < stats.MIN_RATE_N or recent_tasks < stats.MIN_RATE_N:
        return ("insufficient_data", [])
    triggered = [*cusum_hits, *ewma_hits, *watch_hits]
    if cusum_hits:
        return ("step_regression", triggered)
    if ewma_hits:
        return ("gradual_erosion", triggered)
    if watch_hits:
        return ("watch", triggered)
    return ("stable", [])


@dataclass(frozen=True)
class _DriftIndex:
    cohorts: dict[tuple[str, str, str], dict[str, dict[str, dict[str, Any]]]]
    calls_by_mh: dict[tuple[str, str], dict[str, dict[str, Any]]]
    daily_tasks: dict[tuple[str, str, str], list[dict[str, Any]]]
    daily_calls: dict[tuple[str, str], list[dict[str, Any]]]


def _index_drift_rows(
    task_rows: list[dict[str, Any]],
    call_rows: list[dict[str, Any]],
    daily_task_rows: list[dict[str, Any]],
    daily_call_rows: list[dict[str, Any]],
) -> _DriftIndex:
    cohorts: dict[tuple[str, str, str], dict[str, dict[str, dict[str, Any]]]] = defaultdict(
        lambda: defaultdict(dict)
    )
    for row in task_rows:
        key = (str(row["model"]), str(row["harness"]), str(row.get("effort", "")))
        cohorts[key][str(row["task_type"])][str(row["window"])] = row
    calls_by_mh: dict[tuple[str, str], dict[str, dict[str, Any]]] = defaultdict(dict)
    for row in call_rows:
        calls_by_mh[str(row["model"]), str(row["harness"])][str(row["window"])] = row
    daily_tasks: dict[tuple[str, str, str], list[dict[str, Any]]] = defaultdict(list)
    for row in daily_task_rows:
        key = (str(row["model"]), str(row["harness"]), str(row.get("effort", "")))
        daily_tasks[key].append(row)
    daily_calls: dict[tuple[str, str], list[dict[str, Any]]] = defaultdict(list)
    for row in daily_call_rows:
        daily_calls[str(row["model"]), str(row["harness"])].append(row)
    return _DriftIndex(
        cohorts=cohorts,
        calls_by_mh=calls_by_mh,
        daily_tasks=daily_tasks,
        daily_calls=daily_calls,
    )


def _build_drift_entry(
    key: tuple[str, str, str],
    index: _DriftIndex,
    *,
    by_effort: bool,
) -> dict[str, Any]:
    m_name, h_name, effort_val = key
    by_type = index.cohorts[key]
    call_windows = index.calls_by_mh.get((m_name, h_name), {})
    base_tasks = sum(_as_int(w.get("baseline", {}).get("tasks")) for w in by_type.values())
    rec_tasks = sum(_as_int(w.get("recent", {}).get("tasks")) for w in by_type.values())
    metrics, watch_hits = _drift_metrics_bundle(by_type, call_windows)
    charts, cusum_hits, ewma_hits = _drift_control_charts(
        index.daily_tasks.get(key, []), index.daily_calls.get((m_name, h_name), [])
    )
    status, triggered = _drift_status(base_tasks, rec_tasks, cusum_hits, ewma_hits, watch_hits)
    entry: dict[str, Any] = {
        "model": m_name,
        "harness": h_name,
        "status": status,
        "triggered_signals": triggered,
        "sample_counts": {
            "baseline_tasks": base_tasks,
            "recent_tasks": rec_tasks,
            "baseline_calls": _as_int(call_windows.get("baseline", {}).get("calls")),
            "recent_calls": _as_int(call_windows.get("recent", {}).get("calls")),
        },
        "metrics": metrics,
        "control_charts": charts,
    }
    if by_effort:
        entry["effort"] = effort_val
    return entry


_PCA_FEATURE_NAMES: tuple[str, ...] = (
    "duration_seconds",
    "model_steps",
    "tool_calls",
    "failed_tool_calls",
    "reasoning_per_step",
    "min_cache_rate",
    "peak_input_tokens",
    "cost_usd",
)
_MULTIVARIATE_ROW_LIMIT = 20_000


def _drift_multivariate_tasks_sql(cfg: _DriftSpec) -> str:
    spec = _FilterSpec(
        days=cfg.total_days, harness=cfg.harness, model=cfg.model, database=cfg.database
    )
    where = _task_where(spec) + " AND model != '' AND is_structural_clean = 1"
    return f"""
SELECT
    harness,
    model,
    effort,
    service_tier,
    if(start_ts >= now() - INTERVAL {cfg.recent_days} DAY, 'recent', 'baseline') AS window,
    duration_seconds,
    model_steps,
    tool_calls,
    failed_tool_calls,
    coalesce(reasoning_per_step, 0.0) AS reasoning_per_step,
    coalesce(min_cache_rate, 0.0) AS min_cache_rate,
    coalesce(peak_input_tokens, 0.0) AS peak_input_tokens,
    cost_usd
FROM {cfg.database}.task_diagnostics_snapshot
WHERE {where}
ORDER BY start_ts ASC, task_id ASC
LIMIT {_MULTIVARIATE_ROW_LIMIT}
FORMAT JSONEachRow
"""


def _drift_stop_hook_sql(cfg: _DriftSpec) -> str:
    return f"""
SELECT
    if(ts >= now() - INTERVAL {cfg.recent_days} DAY, 'recent', 'baseline') AS window,
    multiIf(
        mapContains(attrs_number, 'latency_ms'), attrs_number['latency_ms'],
        mapContains(attrs_number, 'duration_ms'), attrs_number['duration_ms'],
        toFloat64OrNull(attrs_string['latency_ms'])
    ) AS latency_ms
FROM {cfg.database}.hook_rows
WHERE ts >= now() - INTERVAL {cfg.total_days} DAY
    AND {_harness_clause(cfg.harness, cfg.database)}
    AND NOT match(session_id, '{findings.AUTOMATED_TEST_SESSION}')
    AND event_type = 'turn_stop'
    AND (
        mapContains(attrs_number, 'latency_ms')
        OR mapContains(attrs_number, 'duration_ms')
        OR mapContains(attrs_string, 'latency_ms')
    )
ORDER BY ts ASC
LIMIT {_MULTIVARIATE_ROW_LIMIT}
FORMAT JSONEachRow
"""


def _feature_vector(row: Mapping[str, Any]) -> list[float] | None:
    vec: list[float] = []
    for name in _PCA_FEATURE_NAMES:
        val = _as_float(row.get(name))
        if val is None:
            return None
        vec.append(val)
    return vec


def _build_multivariate_drift(rows: Sequence[Mapping[str, Any]]) -> list[dict[str, Any]]:
    grouped: dict[tuple[str, str, str, str], dict[str, list[list[float]]]] = defaultdict(
        lambda: {"baseline": [], "recent": []}
    )
    for row in rows:
        if row.get("is_subagent"):
            continue
        window = str(row.get("window", ""))
        if window not in ("baseline", "recent"):
            continue
        vec = _feature_vector(row)
        if vec is None:
            continue
        key = (
            str(row.get("harness", "")),
            str(row.get("model", "")),
            str(row.get("effort", "")),
            str(row.get("service_tier", "")),
        )
        grouped[key][window].append(vec)
    results: list[dict[str, Any]] = []
    for key in sorted(grouped):
        h_name, m_name, effort_val, tier_val = key
        base_vecs = grouped[key]["baseline"]
        obs_vecs = grouped[key]["recent"]
        detection = stats.pca_q_mewma_detect(base_vecs, obs_vecs, lam=0.25)
        dom_names = [
            _PCA_FEATURE_NAMES[idx]
            for idx in detection["dominant_feature_indices"]
            if 0 <= idx < len(_PCA_FEATURE_NAMES)
        ]
        results.append({
            "harness": h_name,
            "model": m_name,
            "effort": effort_val,
            "service_tier": tier_val,
            "baseline_n": len(base_vecs),
            "observed_n": len(obs_vecs),
            "feature_names": list(_PCA_FEATURE_NAMES),
            "dominant_features": dom_names,
            **detection,
        })
    return results


def _build_stop_hook_side_channel(rows: Sequence[Mapping[str, Any]]) -> dict[str, Any]:
    baseline_ms: list[float] = []
    observed_ms: list[float] = []
    for row in rows:
        latency = _as_float(row.get("latency_ms"))
        if latency is None:
            continue
        window = str(row.get("window", ""))
        if window == "baseline":
            baseline_ms.append(latency)
        elif window == "recent":
            observed_ms.append(latency)
    return stats.stop_hook_side_channel(baseline_ms, observed_ms)


def drift(  # noqa: PLR0913
    run: facts.SqlRunner,
    *,
    model: str = "",
    harness: str = "",
    baseline_days: int = 60,
    recent_days: int = 14,
    by_effort: bool = False,
    database: str = facts.DATABASE,
) -> dict[str, Any]:
    """Mix-adjusted drift detector with CUSUM, EWMA, PCA Q + MEWMA, and Stop-hook side-channel."""
    cfg = _DriftSpec(
        database=_validate_db(database),
        baseline_days=_validate_positive("baseline_days", baseline_days),
        recent_days=_validate_positive("recent_days", recent_days),
        model=model,
        harness=harness,
        by_effort=by_effort,
    )
    index = _index_drift_rows(
        _query_rows(run, _drift_task_strata_sql(cfg)),
        _query_rows(run, _drift_calls_sql(cfg)),
        _query_rows(run, _drift_daily_tasks_sql(cfg)),
        _query_rows(run, _drift_daily_calls_sql(cfg)),
    )
    models_out = [
        _build_drift_entry(key, index, by_effort=by_effort) for key in sorted(index.cohorts)
    ]
    mv_rows = _query_rows(run, _drift_multivariate_tasks_sql(cfg))
    stop_hook_rows = _query_rows(run, _drift_stop_hook_sql(cfg))
    return {
        "windows": {"baseline_days": cfg.baseline_days, "recent_days": cfg.recent_days},
        "filters": {"model": model, "harness": harness, "by_effort": by_effort},
        "models": models_out,
        "multivariate_drift": _build_multivariate_drift(mv_rows),
        "stop_hook_side_channel": _build_stop_hook_side_channel(stop_hook_rows),
    }


def _friction_lifts_sql(spec: _FilterSpec) -> str:
    where = _task_where(spec)
    return f"""
WITH scoped AS (
    SELECT * FROM {spec.database}.task_diagnostics_snapshot WHERE {where}
)
SELECT 'overall' AS dimension, 'all' AS bucket, count() AS tasks,
    countIf(corrected_next = 1) AS corr_n, countIf(corrected_next IS NOT NULL) AS corr_den,
    countIf(sentiment_next = 'frustrated') AS frust_n, countIf(sentiment_next != '') AS frust_den
FROM scoped
UNION ALL
SELECT 'overall' AS dimension, 'edited' AS bucket, count() AS tasks,
    countIf(corrected_next = 1), countIf(corrected_next IS NOT NULL),
    countIf(sentiment_next = 'frustrated'), countIf(sentiment_next != '')
FROM scoped WHERE edited_code = 1
UNION ALL
SELECT 'context_bucket' AS dimension,
    multiIf(
        peak_input_tokens < 30000, '<30k',
        peak_input_tokens < 80000, '30k-80k',
        peak_input_tokens < 150000, '80k-150k',
        '>=150k'
    ) AS bucket,
    count() AS tasks, countIf(corrected_next = 1), countIf(corrected_next IS NOT NULL),
    countIf(sentiment_next = 'frustrated'), countIf(sentiment_next != '')
FROM scoped WHERE peak_input_tokens IS NOT NULL GROUP BY bucket
UNION ALL
SELECT 'turn_bucket' AS dimension,
    multiIf(turn_index <= 3, '1-3', turn_index <= 7, '4-7', '8+') AS bucket,
    count() AS tasks, countIf(corrected_next = 1), countIf(corrected_next IS NOT NULL),
    countIf(sentiment_next = 'frustrated'), countIf(sentiment_next != '')
FROM scoped GROUP BY bucket
UNION ALL
SELECT 'prompt_length_bucket' AS dimension,
    multiIf(prompt_length < 80, '<80', prompt_length < 300, '80-300', '300+') AS bucket,
    count() AS tasks, countIf(corrected_next = 1), countIf(corrected_next IS NOT NULL),
    countIf(sentiment_next = 'frustrated'), countIf(sentiment_next != '')
FROM scoped WHERE labelled = 1 GROUP BY bucket
UNION ALL
SELECT 'discipline' AS dimension,
    if(verified_after_last_edit = 1, 'verified_after_last_edit:yes', 'verified_after_last_edit:no')
        AS bucket,
    count() AS tasks, countIf(corrected_next = 1), countIf(corrected_next IS NOT NULL),
    countIf(sentiment_next = 'frustrated'), countIf(sentiment_next != '')
FROM scoped WHERE edited_code = 1 GROUP BY bucket
UNION ALL
SELECT 'discipline' AS dimension,
    if(blind_edited_files > 0, 'blind_edit:yes', 'blind_edit:no') AS bucket,
    count() AS tasks, countIf(corrected_next = 1), countIf(corrected_next IS NOT NULL),
    countIf(sentiment_next = 'frustrated'), countIf(sentiment_next != '')
FROM scoped WHERE edited_code = 1 GROUP BY bucket
UNION ALL
SELECT 'discipline' AS dimension,
    if(cache_cliff = 1, 'cache_cliff:yes', 'cache_cliff:no') AS bucket,
    count() AS tasks, countIf(corrected_next = 1), countIf(corrected_next IS NOT NULL),
    countIf(sentiment_next = 'frustrated'), countIf(sentiment_next != '')
FROM scoped GROUP BY bucket
UNION ALL
SELECT * FROM (
    SELECT 'repo' AS dimension, toString(repo_key) AS bucket,
        count() AS tasks, countIf(corrected_next = 1) AS corr_n,
        countIf(corrected_next IS NOT NULL) AS corr_den,
        countIf(sentiment_next = 'frustrated') AS frust_n,
        countIf(sentiment_next != '') AS frust_den
    FROM scoped WHERE repo_key != '' GROUP BY repo_key ORDER BY tasks DESC LIMIT 15
)
UNION ALL
SELECT * FROM (
    SELECT 'model_effort' AS dimension, concat(model, ' (', effort, ')') AS bucket,
        count() AS tasks, countIf(corrected_next = 1) AS corr_n,
        countIf(corrected_next IS NOT NULL) AS corr_den,
        countIf(sentiment_next = 'frustrated') AS frust_n,
        countIf(sentiment_next != '') AS frust_den
    FROM scoped WHERE model != '' GROUP BY model, effort ORDER BY tasks DESC LIMIT 20
)
UNION ALL
SELECT * FROM (
    SELECT 'project_bucket' AS dimension, toString(project_bucket) AS bucket,
        count() AS tasks, countIf(corrected_next = 1) AS corr_n,
        countIf(corrected_next IS NOT NULL) AS corr_den,
        countIf(sentiment_next = 'frustrated') AS frust_n,
        countIf(sentiment_next != '') AS frust_den
    FROM scoped WHERE project_bucket != '' GROUP BY project_bucket ORDER BY tasks DESC LIMIT 15
)
UNION ALL
SELECT 'behavioral_regime' AS dimension, toString(behavioral_regime) AS bucket,
    count() AS tasks, countIf(corrected_next = 1), countIf(corrected_next IS NOT NULL),
    countIf(sentiment_next = 'frustrated'), countIf(sentiment_next != '')
FROM scoped WHERE behavioral_regime != '' GROUP BY behavioral_regime
UNION ALL
SELECT 'outcome_state' AS dimension, toString(outcome_state) AS bucket,
    count() AS tasks, countIf(corrected_next = 1), countIf(corrected_next IS NOT NULL),
    countIf(sentiment_next = 'frustrated'), countIf(sentiment_next != '')
FROM scoped WHERE outcome_state != '' GROUP BY outcome_state
UNION ALL
SELECT 'friction_target_next' AS dimension, toString(friction_target_next) AS bucket,
    count() AS tasks, countIf(corrected_next = 1), countIf(corrected_next IS NOT NULL),
    countIf(sentiment_next = 'frustrated'), countIf(sentiment_next != '')
FROM scoped WHERE friction_target_next != '' GROUP BY friction_target_next
UNION ALL
SELECT 'service_tier' AS dimension, toString(service_tier) AS bucket,
    count() AS tasks, countIf(corrected_next = 1), countIf(corrected_next IS NOT NULL),
    countIf(sentiment_next = 'frustrated'), countIf(sentiment_next != '')
FROM scoped WHERE service_tier != '' GROUP BY service_tier
FORMAT JSONEachRow
"""


def _assemble_lift_tables(rows: list[dict[str, Any]]) -> dict[str, list[dict[str, Any]]]:
    baselines: dict[str, dict[str, Any]] = {}
    grouped: dict[str, list[dict[str, Any]]] = defaultdict(list)
    for row in rows:
        dim = str(row["dimension"])
        if dim == "overall":
            baselines[str(row["bucket"])] = row
        else:
            grouped[dim].append(row)
    all_base = baselines.get("all", {})
    edited_base = baselines.get("edited", all_base)
    tables: dict[str, list[dict[str, Any]]] = {}
    for dim, dim_rows in grouped.items():
        items: list[dict[str, Any]] = []
        for row in dim_rows:
            bucket = str(row["bucket"])
            use_edited = dim == "discipline" and (
                bucket.startswith(("verified_after_last_edit:", "blind_edit:"))
            )
            base = edited_base if use_edited else all_base
            items.append({
                "bucket": bucket,
                "tasks": _as_int(row.get("tasks")),
                "corrected_next": stats.lift_row(
                    bucket,
                    _as_int(row.get("corr_n")),
                    _as_int(row.get("corr_den")),
                    _as_int(base.get("corr_n")),
                    _as_int(base.get("corr_den")),
                ),
                "frustrated": stats.lift_row(
                    bucket,
                    _as_int(row.get("frust_n")),
                    _as_int(row.get("frust_den")),
                    _as_int(base.get("frust_n")),
                    _as_int(base.get("frust_den")),
                ),
            })
        tables[dim] = items
    return tables


def friction(  # noqa: PLR0913
    run: facts.SqlRunner,
    *,
    days: int = 30,
    harness: str = "",
    repo: str = "",
    model: str = "",
    database: str = facts.DATABASE,
) -> dict[str, Any]:
    """Friction root-cause analysis: archetypes, lift tables, correction kinds, chains, burn."""
    db = _validate_db(database)
    spec = _FilterSpec(
        days=_validate_positive("days", days), harness=harness, repo=repo, model=model, database=db
    )
    where = _task_where(spec)

    arch_rows = _query_rows(
        run,
        f"""
SELECT
    if(archetype = '', 'unknown', archetype) AS archetype,
    count() AS tasks,
    sum(duration_seconds) AS total_duration_s,
    sum(post_first_error_s) AS wasted_post_error_s,
    countIf(corrected_next = 1) AS corr_n,
    countIf(corrected_next IS NOT NULL) AS corr_den
FROM {db}.task_diagnostics_snapshot
WHERE {where}
GROUP BY archetype
ORDER BY tasks DESC, archetype ASC
FORMAT JSONEachRow
""",
    )
    total_tasks = sum(_as_int(r.get("tasks")) for r in arch_rows)
    archetypes = [
        {
            "archetype": str(r["archetype"]),
            "tasks": _as_int(r.get("tasks")),
            "share_pct": _pct(_as_int(r.get("tasks")), total_tasks),
            "total_duration_s": round(_as_float(r.get("total_duration_s")) or 0.0, 2),
            "wasted_post_error_s": round(_as_float(r.get("wasted_post_error_s")) or 0.0, 2),
            "corrected_pct": _pct(_as_int(r.get("corr_n")), _as_int(r.get("corr_den"))),
        }
        for r in arch_rows
    ]

    lift_rows = _query_rows(run, _friction_lifts_sql(spec))
    root_cause_lifts = _assemble_lift_tables(lift_rows)

    kind_rows = _query_rows(
        run,
        f"""
SELECT
    correction_kind_next AS correction_kind,
    count() AS tasks,
    sum(post_first_error_s) AS wasted_post_error_s
FROM {db}.task_diagnostics_snapshot
WHERE {where} AND correction_kind_next != ''
GROUP BY correction_kind
ORDER BY tasks DESC, correction_kind ASC
FORMAT JSONEachRow
""",
    )
    total_corr = sum(_as_int(r.get("tasks")) for r in kind_rows)
    correction_kinds = [
        {
            "correction_kind": str(r["correction_kind"]),
            "tasks": _as_int(r.get("tasks")),
            "share_pct": _pct(_as_int(r.get("tasks")), total_corr),
            "wasted_post_error_s": round(_as_float(r.get("wasted_post_error_s")) or 0.0, 2),
        }
        for r in kind_rows
    ]

    chain_rows = _query_rows(
        run,
        f"""
SELECT
    harness,
    session_id,
    anyIf(repo_key, repo_key != '') AS repo_key,
    anyIf(model, model != '') AS model,
    max(correction_chain_len) AS max_chain_len,
    countIf(corrected_next = 1) AS corrected_tasks,
    count() AS tasks,
    sum(post_first_error_s) AS wasted_post_error_s
FROM (
    SELECT
        harness,
        session_id,
        repo_key,
        model,
        correction_chain_len,
        corrected_next,
        post_first_error_s
    FROM {db}.task_diagnostics_snapshot
    WHERE {where} AND session_id != ''
)
GROUP BY harness, session_id
HAVING max_chain_len >= 2
ORDER BY max_chain_len DESC, wasted_post_error_s DESC
LIMIT 20
FORMAT JSONEachRow
""",
    )
    correction_chains = [
        {
            "harness": str(r["harness"]),
            "session_id": str(r["session_id"]),
            "repo_key": str(r.get("repo_key", "")),
            "model": str(r.get("model", "")),
            "max_chain_len": _as_int(r.get("max_chain_len")),
            "corrected_tasks": _as_int(r.get("corrected_tasks")),
            "tasks": _as_int(r.get("tasks")),
            "wasted_post_error_s": round(_as_float(r.get("wasted_post_error_s")) or 0.0, 2),
        }
        for r in chain_rows
    ]

    burn_rows = _query_rows(
        run,
        f"""
SELECT
    harness,
    session_id,
    task_id,
    start_ts,
    model,
    effort,
    service_tier,
    repo_key,
    project_bucket,
    bucket_class,
    archetype,
    behavioral_regime,
    outcome_state,
    duration_seconds,
    post_first_error_s,
    reasoning_per_step,
    corrected_next,
    correction_kind_next,
    friction_target_next
FROM {db}.task_diagnostics_snapshot
WHERE {where} AND (post_first_error_s > 0 OR (corrected_next = 1 AND reasoning_per_step > 0))
ORDER BY post_first_error_s DESC, duration_seconds DESC
LIMIT 20
FORMAT JSONEachRow
""",
    )
    top_wasted_burn_tasks = [
        {
            "harness": str(r["harness"]),
            "session_id": str(r["session_id"]),
            "task_id": str(r["task_id"]),
            "start_ts": str(r["start_ts"]),
            "model": str(r.get("model", "")),
            "effort": str(r.get("effort", "")),
            "service_tier": str(r.get("service_tier", "")),
            "repo_key": str(r.get("repo_key", "")),
            "project_bucket": str(r.get("project_bucket", "")),
            "bucket_class": str(r.get("bucket_class", "")),
            "archetype": str(r.get("archetype", "")),
            "behavioral_regime": str(r.get("behavioral_regime", "")),
            "outcome_state": str(r.get("outcome_state", "")),
            "duration_seconds": _round_opt(_as_float(r.get("duration_seconds"))),
            "post_first_error_s": _round_opt(_as_float(r.get("post_first_error_s"))),
            "reasoning_per_step": _round_opt(_as_float(r.get("reasoning_per_step"))),
            "corrected_next": _as_int(r.get("corrected_next"))
            if r.get("corrected_next") is not None
            else None,
            "correction_kind_next": str(r.get("correction_kind_next", "")),
            "friction_target_next": str(r.get("friction_target_next", "")),
        }
        for r in burn_rows
    ]

    return {
        "window_days": spec.days,
        "filters": {"harness": harness, "repo": repo, "model": model},
        "archetypes": archetypes,
        "root_cause_lifts": root_cause_lifts,
        "correction_kinds": correction_kinds,
        "correction_chains": correction_chains,
        "top_wasted_burn_tasks": top_wasted_burn_tasks,
    }


def _effort_tier_totals(rows: list[dict[str, Any]], tier: frozenset[str]) -> dict[str, Any]:
    subset = [r for r in rows if str(r.get("effort", "")).lower() in tier]
    tasks = sum(_as_int(r.get("tasks")) for r in subset)
    corr_n = sum(_as_int(r.get("corr_n")) for r in subset)
    corr_den = sum(_as_int(r.get("corr_den")) for r in subset)
    dur_pairs = [
        (dur, _as_int(r.get("tasks")))
        for r in subset
        if (dur := _as_float(r.get("duration_p50"))) is not None and _as_int(r.get("tasks")) > 0
    ]
    dur_w = sum(w for _, w in dur_pairs)
    dur_p50 = round(sum(d * w for d, w in dur_pairs) / dur_w, 2) if dur_w > 0 else None
    return {"tasks": tasks, "corr_n": corr_n, "corr_den": corr_den, "duration_p50": dur_p50}


def _effort_recommendations(rows: list[dict[str, Any]]) -> list[dict[str, Any]]:
    by_pair: dict[tuple[str, str], list[dict[str, Any]]] = defaultdict(list)
    for row in rows:
        by_pair[str(row["model"]), str(row["task_type"])].append(row)
    recs: list[dict[str, Any]] = []
    for (m_name, t_type), pair_rows in sorted(by_pair.items()):
        low = _effort_tier_totals(pair_rows, _LOW_EFFORTS)
        high = _effort_tier_totals(pair_rows, _HIGH_EFFORTS)
        if low["corr_den"] < stats.MIN_RATE_N or high["corr_den"] < stats.MIN_RATE_N:
            continue
        comp = stats.rate_comparison(
            high["corr_n"], high["corr_den"], low["corr_n"], low["corr_den"]
        )
        delta = comp["delta_pp"]
        dur_ratio = (
            round(high["duration_p50"] / low["duration_p50"], 2)
            if high["duration_p50"] is not None and low["duration_p50"] not in (None, 0.0)
            else None
        )
        if comp["significant"] and delta is not None and delta < 0:
            action = "prefer_high_effort"
            reason = f"High effort lowers corrections by {abs(delta)}pp with statistical confidence"
        elif (
            dur_ratio is not None
            and dur_ratio >= 1.5
            and (not comp["significant"] or (delta or 0) >= 0)
        ):
            action = "prefer_lower_effort"
            reason = f"High effort is {dur_ratio}x slower without significant correction reduction"
        else:
            action = "no_clear_difference"
            reason = "No statistically significant correction payoff between effort tiers"
        recs.append({
            "model": m_name,
            "task_type": t_type,
            "recommendation": action,
            "reason": reason,
            "low_tier_tasks": low["tasks"],
            "high_tier_tasks": high["tasks"],
            "corrected_delta_pp": delta,
            "duration_ratio": dur_ratio,
        })
    return recs


def _format_step(row: dict[str, Any]) -> str:
    kind = str(row.get("action_kind", "")).strip()
    head = str(row.get("command_head", "")).strip()
    sub = str(row.get("command_sub", "")).strip()
    if head and sub:
        return f"{kind}:{head} {sub}"
    if head:
        return f"{kind}:{head}"
    return kind


def _mine_ngrams(rows: list[dict[str, Any]], *, limit: int = 15) -> dict[str, list[dict[str, Any]]]:
    by_task: dict[tuple[str, str], list[tuple[str, str, str]]] = defaultdict(list)
    for row in rows:
        step = _format_step(row)
        if not step:
            continue
        task_key = (str(row.get("harness", "")), str(row.get("task_id", "")))
        by_task[task_key].append((step, str(row.get("session_id", "")), str(row.get("day", ""))))

    def collect(width: int) -> list[dict[str, Any]]:
        counts: dict[tuple[str, ...], int] = defaultdict(int)
        tasks_seen: dict[tuple[str, ...], set[tuple[str, str]]] = defaultdict(set)
        sessions_seen: dict[tuple[str, ...], set[str]] = defaultdict(set)
        days_seen: dict[tuple[str, ...], set[str]] = defaultdict(set)
        for task_key, steps in by_task.items():
            if len(steps) < width:
                continue
            for idx in range(len(steps) - width + 1):
                gram = tuple(steps[idx + offset][0] for offset in range(width))
                counts[gram] += 1
                tasks_seen[gram].add(task_key)
                session_id = steps[idx][1]
                day = steps[idx][2]
                if session_id:
                    sessions_seen[gram].add(session_id)
                if day:
                    days_seen[gram].add(day)
        ranked = sorted(
            counts,
            key=lambda g: (len(sessions_seen[g]), len(days_seen[g]), counts[g], g),
            reverse=True,
        )
        return [
            {
                "sequence": list(gram),
                "occurrences": counts[gram],
                "tasks": len(tasks_seen[gram]),
                "sessions": len(sessions_seen[gram]),
                "days": len(days_seen[gram]),
            }
            for gram in ranked
            if counts[gram] >= 2
        ][:limit]

    return {"bigrams": collect(2), "trigrams": collect(3)}


def _scorecard_entry(row: dict[str, Any], name_key: str) -> dict[str, Any]:
    calls = _as_int(row.get("calls"))
    failed = _as_int(row.get("failed_calls"))
    return {
        name_key: str(row[name_key]),
        "calls": calls,
        "failed_calls": failed,
        "failure_rate_pct": _pct(failed, calls),
        "duration_p50_ms": _round_opt(_as_float(row.get("duration_p50_ms"))),
        "duration_p95_ms": _round_opt(_as_float(row.get("duration_p95_ms"))),
        "dominant_error_category": str(row.get("dominant_error_category", "")),
    }


def _workflows_time_split(row: dict[str, Any]) -> dict[str, Any]:
    model_s = _as_float(row.get("total_model_time_s")) or 0.0
    tool_s = _as_float(row.get("total_tool_time_s")) or 0.0
    wait_s = _as_float(row.get("total_wait_time_s")) or 0.0
    total = model_s + tool_s + wait_s
    return {
        "tasks": _as_int(row.get("tasks")),
        "total_model_time_s": round(model_s, 2),
        "total_tool_time_s": round(tool_s, 2),
        "total_wait_time_s": round(wait_s, 2),
        "median_model_time_s": _round_opt(_as_float(row.get("median_model_time_s"))),
        "median_tool_time_s": _round_opt(_as_float(row.get("median_tool_time_s"))),
        "median_wait_time_s": _round_opt(_as_float(row.get("median_wait_time_s"))),
        "model_share_pct": _pct(model_s, total),
        "tool_share_pct": _pct(tool_s, total),
        "wait_share_pct": _pct(wait_s, total),
    }


def workflows(
    run: facts.SqlRunner,
    *,
    days: int = 30,
    harness: str = "",
    repo: str = "",
    database: str = facts.DATABASE,
) -> dict[str, Any]:
    """Workflow & efficiency diagnostics: effort payoff, time split, tool/MCP, n-grams, repos."""
    db = _validate_db(database)
    spec = _FilterSpec(
        days=_validate_positive("days", days), harness=harness, repo=repo, database=db
    )
    t_where = _task_where(spec)
    c_where = _tool_where(spec)

    effort_rows = _query_rows(
        run,
        f"""
SELECT
    model,
    task_type,
    effort,
    anyIf(service_tier, service_tier != '') AS service_tier,
    count() AS tasks,
    quantileExactIf(0.5)(reasoning_per_step, reasoning_per_step IS NOT NULL)
        AS reasoning_per_step_p50,
    quantileExact(0.5)(duration_seconds) AS duration_p50,
    countIf(corrected_next = 1) AS corr_n,
    countIf(corrected_next IS NOT NULL) AS corr_den,
    countIf(clean_completion = 1) AS clean_n,
    countIf(clean_completion IS NOT NULL) AS clean_den
FROM {db}.task_diagnostics_snapshot
WHERE {t_where} AND model != '' AND task_type != ''
GROUP BY model, task_type, effort
ORDER BY model ASC, task_type ASC, tasks DESC
FORMAT JSONEachRow
""",
    )
    effort_matrix = [
        {
            "model": str(r["model"]),
            "task_type": str(r["task_type"]),
            "effort": str(r["effort"]),
            "service_tier": str(r.get("service_tier", "")),
            "tasks": _as_int(r.get("tasks")),
            "reasoning_per_step_p50": _round_opt(_as_float(r.get("reasoning_per_step_p50"))),
            "duration_p50": _round_opt(_as_float(r.get("duration_p50"))),
            "corrected_rate": _pct(_as_int(r.get("corr_n")), _as_int(r.get("corr_den"))),
            "corrected_ci": stats.wilson_interval(
                _as_int(r.get("corr_n")), _as_int(r.get("corr_den"))
            ),
            "clean_rate": _pct(_as_int(r.get("clean_n")), _as_int(r.get("clean_den"))),
        }
        for r in effort_rows
    ]

    split_rows = _query_rows(
        run,
        f"""
SELECT
    count() AS tasks,
    sum(model_time_s) AS total_model_time_s,
    sum(tool_time_s) AS total_tool_time_s,
    sum(wait_time_s) AS total_wait_time_s,
    quantileExact(0.5)(model_time_s) AS median_model_time_s,
    quantileExact(0.5)(tool_time_s) AS median_tool_time_s,
    quantileExact(0.5)(wait_time_s) AS median_wait_time_s
FROM {db}.task_diagnostics_snapshot
WHERE {t_where}
FORMAT JSONEachRow
""",
    )
    time_split = _workflows_time_split(split_rows[0] if split_rows else {})

    tool_rows = _query_rows(
        run,
        f"""
SELECT
    tool,
    count() AS calls,
    countIf(outcome = 'failed') AS failed_calls,
    quantileExactIf(0.5)(duration_ms, duration_ms IS NOT NULL) AS duration_p50_ms,
    quantileExactIf(0.95)(duration_ms, duration_ms IS NOT NULL) AS duration_p95_ms,
    arrayElement(
        topKIf(1)(error_category, outcome = 'failed' AND error_category != ''), 1
    ) AS dominant_error_category
FROM {db}.tool_calls_snapshot
WHERE {c_where} AND tool != ''
GROUP BY tool
ORDER BY calls DESC, tool ASC
LIMIT 30
FORMAT JSONEachRow
""",
    )
    mcp_rows = _query_rows(
        run,
        f"""
SELECT
    mcp_server_name,
    count() AS calls,
    countIf(outcome = 'failed') AS failed_calls,
    quantileExactIf(0.5)(duration_ms, duration_ms IS NOT NULL) AS duration_p50_ms,
    quantileExactIf(0.95)(duration_ms, duration_ms IS NOT NULL) AS duration_p95_ms,
    arrayElement(
        topKIf(1)(error_category, outcome = 'failed' AND error_category != ''), 1
    ) AS dominant_error_category
FROM {db}.tool_calls_snapshot
WHERE {c_where} AND mcp_server_name != ''
GROUP BY mcp_server_name
ORDER BY calls DESC, mcp_server_name ASC
LIMIT 20
FORMAT JSONEachRow
""",
    )

    ngram_rows = _query_rows(
        run,
        f"""
SELECT
    harness,
    session_id,
    task_id,
    toString(toDate(ts)) AS day,
    action_kind,
    command_head,
    command_sub
FROM {db}.tool_calls_snapshot
WHERE {c_where} AND task_id != '' AND action_kind != '' AND tool NOT IN ({_POLLING_TOOLS})
ORDER BY harness ASC, session_id ASC, task_id ASC, ts ASC
LIMIT {_NGRAM_ROW_LIMIT}
FORMAT JSONEachRow
""",
    )

    repo_rows = _query_rows(
        run,
        f"""
SELECT
    repo_key,
    anyIf(project_bucket, project_bucket != '') AS project_bucket,
    anyIf(bucket_class, bucket_class != '') AS bucket_class,
    count() AS tasks,
    sum(tool_calls) AS tool_calls,
    sum(failed_tool_calls) AS tool_failures,
    countIf(edited_code = 1 AND verified_after_last_edit = 1) AS verified_n,
    countIf(edited_code = 1) AS edited_den,
    countIf(edited_code = 1 AND blind_edited_files > 0) AS blind_edit_n,
    countIf(corrected_next = 1) AS corr_n,
    countIf(corrected_next IS NOT NULL) AS corr_den,
    sum(post_first_error_s) AS wasted_post_error_s,
    sum(duration_seconds) AS total_duration_s
FROM {db}.task_diagnostics_snapshot
WHERE {t_where} AND repo_key != ''
GROUP BY repo_key
ORDER BY tasks DESC, repo_key ASC
LIMIT 25
FORMAT JSONEachRow
""",
    )
    repo_scorecard = [
        {
            "repo_key": str(r["repo_key"]),
            "project_bucket": str(r.get("project_bucket", "")),
            "bucket_class": str(r.get("bucket_class", "")),
            "tasks": _as_int(r.get("tasks")),
            "tool_calls": _as_int(r.get("tool_calls")),
            "tool_failures": _as_int(r.get("tool_failures")),
            "tool_failure_rate_pct": _pct(
                _as_int(r.get("tool_failures")), _as_int(r.get("tool_calls"))
            ),
            "verified_after_edit_pct": _pct(
                _as_int(r.get("verified_n")), _as_int(r.get("edited_den"))
            ),
            "blind_edit_pct": _pct(_as_int(r.get("blind_edit_n")), _as_int(r.get("edited_den"))),
            "corrected_pct": _pct(_as_int(r.get("corr_n")), _as_int(r.get("corr_den"))),
            "wasted_post_error_s": round(_as_float(r.get("wasted_post_error_s")) or 0.0, 2),
            "total_duration_s": round(_as_float(r.get("total_duration_s")) or 0.0, 2),
        }
        for r in repo_rows
    ]

    return {
        "window_days": spec.days,
        "filters": {"harness": harness, "repo": repo},
        "effort_payoff": {
            "matrix": effort_matrix,
            "recommendations": _effort_recommendations(effort_rows),
        },
        "time_split": time_split,
        "tool_scorecard": [_scorecard_entry(r, "tool") for r in tool_rows],
        "mcp_scorecard": [_scorecard_entry(r, "mcp_server_name") for r in mcp_rows],
        "ngrams": _mine_ngrams(ngram_rows),
        "repo_scorecard": repo_scorecard,
    }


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
        "exit_code": _as_int(call.get("exit_code")) if call.get("exit_code") is not None else None,
        "duration_ms": _round_opt(_as_float(call.get("duration_ms"))),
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
    return _query_rows(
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


def session(
    run: facts.SqlRunner,
    *,
    harness: str,
    session_id: str,
    database: str = facts.DATABASE,
) -> dict[str, Any]:
    """Annotated per-task trajectory and compressed phase summary for one session."""
    db = _validate_db(database)
    if not harness.strip() or not session_id.strip():
        raise ValueError("harness and session_id must be non-empty")
    h_lit = facts.sql_string(harness)
    s_lit = facts.sql_string(session_id)

    task_rows = _query_rows(
        run,
        f"""
SELECT
    task_id,
    turn_index,
    start_ts,
    model,
    effort,
    repo_key,
    task_type,
    duration_seconds,
    post_first_error_s,
    read_edit_ratio,
    blind_edited_files,
    edited_code,
    verified_after_last_edit,
    cache_cliff,
    archetype,
    clean_completion,
    corrected_next,
    correction_kind_next,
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

    annotated: list[dict[str, Any]] = []
    for task in task_rows:
        tid = str(task["task_id"])
        task_calls = calls_by_task.get(tid, [])
        phases_text, phase_runs = _compress_phases(task_calls)
        errors = [_tool_error_entry(c) for c in task_calls if str(c.get("outcome")) == "failed"]
        annotated.append({
            "task_id": tid,
            "turn_index": _as_int(task.get("turn_index")),
            "start_ts": str(task.get("start_ts", "")),
            "model": str(task.get("model", "")),
            "effort": str(task.get("effort", "")),
            "repo_key": str(task.get("repo_key", "")),
            "task_type": str(task.get("task_type", "")),
            "duration_seconds": _round_opt(_as_float(task.get("duration_seconds"))),
            "post_first_error_s": _round_opt(_as_float(task.get("post_first_error_s"))),
            "phases": phases_text,
            "phase_runs": phase_runs,
            "read_edit_ratio": _round_opt(_as_float(task.get("read_edit_ratio"))),
            "blind_edited_files": _as_int(task.get("blind_edited_files")),
            "verified_after_last_edit": _as_int(task.get("verified_after_last_edit"))
            if _as_int(task.get("edited_code")) == 1
            else None,
            "cache_cliff": bool(_as_int(task.get("cache_cliff"))),
            "archetype": str(task.get("archetype", "")),
            "clean_completion": _as_int(task.get("clean_completion"))
            if task.get("clean_completion") is not None
            else None,
            "corrected_next": _as_int(task.get("corrected_next"))
            if task.get("corrected_next") is not None
            else None,
            "correction_kind_next": str(task.get("correction_kind_next", "")),
            "frustrated": str(task.get("sentiment_next", "")) == "frustrated",
            "tool_errors": errors,
        })

    total_dur = sum((t["duration_seconds"] or 0.0) for t in annotated)
    total_wasted = sum((t["post_first_error_s"] or 0.0) for t in annotated)
    return {
        "harness": harness,
        "session_id": session_id,
        "task_count": len(annotated),
        "summary": {
            "total_duration_s": round(total_dur, 2),
            "total_wasted_post_error_s": round(total_wasted, 2),
            "corrected_tasks": sum(1 for t in annotated if t["corrected_next"] == 1),
            "frustrated_tasks": sum(1 for t in annotated if t["frustrated"]),
            "cache_cliff_tasks": sum(1 for t in annotated if t["cache_cliff"]),
            "blind_edit_tasks": sum(1 for t in annotated if t["blind_edited_files"] > 0),
        },
        "tasks": annotated,
    }


_EXTRACT_ROW_LIMIT = 20_000
_THEME_ROW_LIMIT = 50_000
_BLOCKED_DECISIONS = frozenset({"block", "blocked", "deny", "denied", "reject", "rejected"})
_NOOP_DECISIONS = frozenset({"allow", "allowed", "pass", "passed", "ok", "noop", "unknown", ""})
_CANCELLED_DECISIONS = frozenset({"cancel", "cancelled", "canceled"})


def _sanitize_scope_manifest(manifest_dict: dict[str, Any]) -> dict[str, Any]:
    buckets_out: list[dict[str, Any]] = []
    for raw_bucket in manifest_dict.get("buckets", []):
        bucket = dict(raw_bucket)
        local_path = bucket.get("local_path")
        if isinstance(local_path, str):
            bucket["local_path"] = jev_actions.sanitize_text(local_path)
        bucket["changepoints"] = [
            {**cp, "subject": jev_actions.sanitize_text(str(cp.get("subject", "")))}
            for cp in bucket.get("changepoints", [])
        ]
        buckets_out.append(bucket)
    return {**manifest_dict, "buckets": buckets_out}


def scope_study(
    run: facts.SqlRunner,
    *,
    search_roots: Sequence[Path] = (),
    overrides_path: Path | None = None,
    days: int | None = None,
    include_history: bool = True,
) -> dict[str, Any]:
    """Stage 0 scoping: inventory project buckets, assign tiers, and extract AE-18 baselines."""
    manifest = analysis_scope.build_study_manifest(
        run,
        search_roots=search_roots,
        overrides_path=overrides_path,
        days=days,
        include_history=include_history,
    )
    return _sanitize_scope_manifest(manifest.to_dict())


_HOME_PREFIX_RE = re.compile(r"^(?:/private)?/(?:Users|home)/[^/]+(?=/|$)|^/root(?=/|$)")
_DRIVE_PATH_RE = re.compile(r"^[A-Za-z]:/")


@dataclass(frozen=True)
class _ExtractBridgeConfig:
    project_bucket: str
    since: str | None
    until: str | None
    agent_rails_logs: tuple[Path, ...]
    jev_audit_dir: Path | None
    session_jsonls: tuple[Path, ...]
    session_harness: str
    include_gh: bool
    gh_repo: str | None
    gh_runner: bridges.CommandRunner | None


def _collapse_posix_segments(path: str, *, allow_root_clamp: bool) -> str | None:
    stack: list[str] = []
    for part in path.split("/"):
        if not part or part == ".":
            continue
        if part == "..":
            if stack:
                stack.pop()
            elif not allow_root_clamp:
                return None
            continue
        stack.append(part)
    return "/".join(stack)


def _repo_path_prefixes(resolved_repo: Path, raw_repo: Path) -> tuple[str, ...]:
    candidates: list[str] = []
    for base in (resolved_repo, raw_repo):
        posix = base.as_posix().rstrip("/")
        if not posix:
            continue
        candidates.append(posix)
        if posix.startswith(("/private/var/", "/private/tmp/")):
            candidates.append(posix.removeprefix("/private"))
    home_posix = Path.home().resolve().as_posix().rstrip("/")
    for posix in list(candidates):
        if home_posix and posix.startswith(f"{home_posix}/"):
            candidates.append("~/" + posix[len(home_posix) + 1 :])
        shortened = _HOME_PREFIX_RE.sub("~", posix, count=1)
        if shortened.startswith("~/"):
            candidates.append(shortened)
    return tuple(sorted(dict.fromkeys(candidates), key=len, reverse=True))


def _match_prefixed_path(norm: str, prefixes: tuple[str, ...]) -> str | None:
    for prefix in prefixes:
        if norm.startswith(f"{prefix}/"):
            return norm[len(prefix) + 1 :]
    return None


def _to_repo_relative_path(raw: str, prefixes: tuple[str, ...]) -> str | None:
    cleaned = raw.strip().replace("\\", "/")
    if not cleaned or cleaned == "~" or _DRIVE_PATH_RE.match(cleaned):
        return None
    if cleaned.startswith("~"):
        if not cleaned.startswith("~/"):
            return None
        collapsed = _collapse_posix_segments(cleaned[2:], allow_root_clamp=False)
        return _match_prefixed_path(f"~/{collapsed}", prefixes) if collapsed else None
    if cleaned.startswith("/"):
        collapsed = _collapse_posix_segments(cleaned, allow_root_clamp=True)
        return _match_prefixed_path(f"/{collapsed}", prefixes) if collapsed else None
    return _collapse_posix_segments(cleaned, allow_root_clamp=False) or None


def _normalize_extract_telemetry(
    session_windows: Sequence[Mapping[str, Any]],
    telemetry_events: Sequence[Mapping[str, Any]],
    prefixes: tuple[str, ...],
) -> tuple[list[dict[str, Any]], list[dict[str, Any]]]:
    norm_windows: list[dict[str, Any]] = []
    for row in session_windows:
        raw_files = row.get("edited_files", ())
        seq = (
            raw_files if isinstance(raw_files, Sequence) and not isinstance(raw_files, str) else ()
        )
        files = [
            rel
            for item in seq
            if item and (rel := _to_repo_relative_path(str(item), prefixes)) is not None
        ]
        if files:
            norm_windows.append({**dict(row), "edited_files": list(dict.fromkeys(files))})
    norm_events: list[dict[str, Any]] = []
    for event in telemetry_events:
        rel = _to_repo_relative_path(str(event.get("file_path", "")), prefixes)
        if rel is not None:
            norm_events.append({**dict(event), "file_path": rel})
    return norm_windows, norm_events


def _date_bounds_clause(ts_col: str, since: str | None, until: str | None) -> str:
    clauses: list[str] = []
    if since:
        lit = facts.sql_string(since)
        clauses.append(f"{ts_col} >= parseDateTime64BestEffort({lit}, 6, 'UTC')")
    if until:
        lit = facts.sql_string(until)
        clauses.append(f"{ts_col} <= parseDateTime64BestEffort({lit}, 6, 'UTC')")
    return (" AND " + " AND ".join(clauses)) if clauses else ""


def _map_tool_failure_kind(action_kind: str, error_category: str) -> str:
    if action_kind == "verify":
        return "verify_failure"
    if error_category in {"build_compile", "runtime_or_syntax"}:
        return "build_error"
    return "tool_failure"


def _fetch_extract_clickhouse(
    run: facts.SqlRunner | None,
    project_bucket: str,
    since: str | None,
    until: str | None,
    database: str,
) -> tuple[list[dict[str, Any]], list[dict[str, Any]], bool, list[dict[str, str]]]:
    if run is None:
        return [], [], False, []
    db = _validate_db(database)
    bucket_lit = facts.sql_string(project_bucket)
    bounds = _date_bounds_clause("ts", since, until)
    window_sql = f"""
SELECT
    session_id,
    formatDateTime(min(ts), '%Y-%m-%dT%H:%i:%SZ', 'UTC') AS start_ts,
    formatDateTime(max(ts), '%Y-%m-%dT%H:%i:%SZ', 'UTC') AS end_ts,
    groupUniqArrayIf(target, action_kind = 'mutate_edit' AND target != '') AS edited_files
FROM {db}.tool_calls_snapshot
LEFT ARRAY JOIN targets AS target
WHERE project_bucket = {bucket_lit} AND session_id != ''{bounds}
GROUP BY session_id
ORDER BY start_ts ASC
LIMIT {_EXTRACT_ROW_LIMIT}
FORMAT JSONEachRow
"""
    failure_sql = f"""
SELECT
    session_id,
    formatDateTime(ts, '%Y-%m-%dT%H:%i:%SZ', 'UTC') AS ts,
    target AS file_path,
    action_kind,
    error_category
FROM {db}.tool_calls_snapshot
ARRAY JOIN targets AS target
WHERE project_bucket = {bucket_lit}
    AND outcome != 'succeeded'
    AND target != ''{bounds}
ORDER BY ts ASC
LIMIT {_EXTRACT_ROW_LIMIT}
FORMAT JSONEachRow
"""
    try:
        win_rows = _query_rows(run, window_sql)
        fail_rows = _query_rows(run, failure_sql)
    except (facts.FactsError, OSError, RuntimeError) as exc:
        caveat = {
            "code": "clickhouse_unavailable",
            "message": jev_actions.sanitize_text(f"ClickHouse enrichment skipped: {exc}"),
        }
        return [], [], False, [caveat]
    telemetry_events = [
        {
            "project_bucket": project_bucket,
            "file_path": str(row.get("file_path", "")),
            "ts": str(row.get("ts", "")),
            "event_kind": _map_tool_failure_kind(
                str(row.get("action_kind", "")), str(row.get("error_category", ""))
            ),
            "session_id": str(row.get("session_id", "")),
        }
        for row in fail_rows
        if row.get("ts") and row.get("file_path")
    ]
    return win_rows, telemetry_events, True, []


def _to_entity_changes(symbol_deltas: Sequence[Mapping[str, Any]]) -> list[dict[str, Any]]:
    entities: list[dict[str, Any]] = []
    for delta in symbol_deltas:
        sloc_delta = _as_int(delta.get("delta_sloc", delta.get("sloc_delta")))
        cog_delta = _as_int(delta.get("delta_cognitive", delta.get("cognitive_delta")))
        entities.append({
            "project_bucket": str(delta.get("project_bucket", "")),
            "commit_sha": str(delta.get("commit_sha", "")),
            "commit_ts": str(delta.get("commit_ts", "")),
            "file_path": str(delta.get("file_path", "")),
            "qualified_name": str(delta.get("qualified_name", "")),
            "is_test_file": bool(delta.get("is_test_file", False)),
            "change_type": str(delta.get("change_type", "modified")),
            "cognitive_delta": cog_delta,
            "sloc_delta": sloc_delta,
            "session_id": str(delta.get("session_id") or ""),
            "commit_author_mode": str(delta.get("commit_author_mode") or "unmatched_commit"),
        })
    return entities


def _to_followup_commits(commits: Sequence[Mapping[str, Any]]) -> list[dict[str, Any]]:
    followups: list[dict[str, Any]] = []
    for commit in commits:
        touched = [str(p) for p in commit.get("touched_files", ()) if p]
        test_files = [p for p in touched if ast_metrics.is_test_file(p)]
        raw_file_churn = commit.get("file_churn")
        file_churn: Mapping[str, Any] | None = (
            raw_file_churn if isinstance(raw_file_churn, Mapping) else None
        )
        fallback_churn = (
            _as_int(commit.get("lines_added")) + _as_int(commit.get("lines_removed"))
            if len(touched) == 1
            else 0
        )
        for file_path in touched:
            churn = (
                _as_int(file_churn.get(file_path, 0)) if file_churn is not None else fallback_churn
            )
            followups.append({
                "project_bucket": str(commit.get("project_bucket", "")),
                "commit_sha": str(commit.get("commit_sha", "")),
                "commit_ts": str(commit.get("commit_ts", "")),
                "file_path": file_path,
                "commit_kind": str(commit.get("commit_kind", "regular")),
                "is_revert": bool(commit.get("is_revert", False)),
                "is_fixup": bool(commit.get("is_fixup", False)),
                "churn_lines": churn,
                "session_id": str(commit.get("session_id") or ""),
                "touched_test_files": test_files,
            })
    return followups


def _scope_agent_rails_bridge(
    rails: Mapping[str, Any],
    project_bucket: str,
) -> dict[str, Any]:
    events = [
        dict(ev)
        for ev in rails.get("events", ())
        if isinstance(ev, Mapping) and str(ev.get("project_bucket") or "") == project_bucket
    ]
    by_decision: dict[str, int] = defaultdict(int)
    by_rule_id: dict[str, int] = defaultdict(int)
    by_hook_event: dict[str, int] = defaultdict(int)
    for ev in events:
        by_decision[str(ev.get("decision") or "unknown")] += 1
        if ev.get("rule_id"):
            by_rule_id[str(ev["rule_id"])] += 1
        if ev.get("hook_event"):
            by_hook_event[str(ev["hook_event"])] += 1
    return {
        **dict(rails),
        "project_bucket": project_bucket,
        "event_count": len(events),
        "events": events,
        "summary": {
            "by_decision": dict(sorted(by_decision.items())),
            "by_rule_id": dict(sorted(by_rule_id.items())),
            "by_hook_event": dict(sorted(by_hook_event.items())),
        },
    }


def _scope_jev_guard_bridge(jev: Mapping[str, Any]) -> dict[str, Any]:
    events = [
        {**dict(ev), "project_bucket": str(ev.get("project_bucket") or "unattributed")}
        for ev in jev.get("events", ())
        if isinstance(ev, Mapping)
    ]
    return {
        **dict(jev),
        "project_bucket": "unattributed",
        "event_count": len(events),
        "events": events,
    }


def _run_extract_bridges(cfg: _ExtractBridgeConfig) -> dict[str, Any]:
    out: dict[str, Any] = {}
    if cfg.agent_rails_logs:
        raw_rails = bridges.read_agent_rails_events(
            cfg.agent_rails_logs, since=cfg.since, until=cfg.until
        )
        out["agent_rails"] = _scope_agent_rails_bridge(raw_rails, cfg.project_bucket)
    if cfg.jev_audit_dir is not None:
        raw_jev = bridges.read_jev_guard_audit(cfg.jev_audit_dir, since=cfg.since, until=cfg.until)
        out["jev_guard"] = _scope_jev_guard_bridge(raw_jev)
    if cfg.session_jsonls:
        out["session_jsonl"] = bridges.read_session_jsonl_metadata(
            cfg.session_jsonls, harness=cfg.session_harness
        )
    if cfg.include_gh:
        if cfg.gh_repo:
            out["gh_pr"] = bridges.fetch_gh_pr_metadata(
                cfg.gh_repo, since=cfg.since, until=cfg.until, runner=cfg.gh_runner
            )
        else:
            out["gh_pr"] = {
                "bridge": "gh_pr",
                "anchor": "AE-11",
                "status": "missing_gh_repo",
                "pr_count": 0,
                "prs": [],
            }
    return out


def extract(  # noqa: PLR0913
    repo: Path,
    *,
    bucket: str = "",
    since: str | None = None,
    until: str | None = None,
    max_commits: int = 200,
    run: facts.SqlRunner | None = None,
    database: str = facts.DATABASE,
    agent_rails_logs: Sequence[Path] = (),
    jev_audit_dir: Path | None = None,
    session_jsonls: Sequence[Path] = (),
    session_harness: str = "claude-code",
    include_gh: bool = False,
    gh_repo: str | None = None,
    gh_runner: bridges.CommandRunner | None = None,
) -> dict[str, Any]:
    """Stage 1 external anchor extraction: git/AST/AE-18/AE-16 plus P5-safe external bridges."""
    _validate_positive("max_commits", max_commits)
    resolved_repo = Path(repo).expanduser().resolve()
    if not resolved_repo.is_dir():
        safe_path = jev_actions.sanitize_text(str(resolved_repo))
        raise ValueError(f"repository directory does not exist: {safe_path}")
    project_bucket = bucket.strip() or resolved_repo.name

    session_windows, telemetry_events, ch_enriched, caveats = _fetch_extract_clickhouse(
        run, project_bucket, since, until, database
    )
    session_windows, telemetry_events = _normalize_extract_telemetry(
        session_windows,
        telemetry_events,
        _repo_path_prefixes(resolved_repo, Path(repo).expanduser()),
    )
    git_data = git_extract.extract_repo_commits(
        resolved_repo,
        project_bucket,
        since=since,
        until=until,
        session_windows=session_windows,
        max_commits=max_commits,
    )
    baseline_history, changepoints = analysis_scope.extract_ae18_timeline(
        resolved_repo,
        since=since,
        until=until,
        project_bucket=project_bucket,
    )
    linkage_records = fault_linkage.link_faults(
        _to_entity_changes(git_data["symbol_deltas"]),
        telemetry_events=telemetry_events,
        followup_commits=_to_followup_commits(git_data["commits"]),
    )
    linkage_summary = fault_linkage.summarize_fault_linkage(linkage_records)
    bridge_cfg = _ExtractBridgeConfig(
        project_bucket=project_bucket,
        since=since,
        until=until,
        agent_rails_logs=tuple(agent_rails_logs),
        jev_audit_dir=jev_audit_dir,
        session_jsonls=tuple(session_jsonls),
        session_harness=session_harness,
        include_gh=include_gh,
        gh_repo=gh_repo,
        gh_runner=gh_runner,
    )
    sanitized_changepoints = [
        {**cp.to_dict(), "subject": jev_actions.sanitize_text(cp.subject)} for cp in changepoints
    ]
    return {
        "schema_version": "1.0",
        "project_bucket": project_bucket,
        "repo_path": jev_actions.sanitize_text(str(resolved_repo)),
        "window": {"since": since, "until": until, "max_commits": max_commits},
        "clickhouse_enriched": ch_enriched,
        "session_windows_matched": len(session_windows),
        "ae18": {
            "latest_baseline": baseline_history[-1].to_dict() if baseline_history else None,
            "baseline_history": [snap.to_dict() for snap in baseline_history],
            "changepoints": sanitized_changepoints,
        },
        "git": {
            "commit_count": git_data["commit_count"],
            "cochange_edges": git_data["cochange_edges"],
            "commits": git_data["commits"],
            "symbol_deltas": git_data["symbol_deltas"],
            "test_deltas": git_data["test_deltas"],
        },
        "fault_linkage": {
            "summary": linkage_summary,
            "records": [rec.to_dict() for rec in linkage_records],
        },
        "bridges": _run_extract_bridges(bridge_cfg),
        "caveats": caveats,
    }


def _make_trend_gate(window_mode: str) -> themes.TrendGateFn:
    def _gate(
        daily_points: Sequence[Mapping[str, Any]],
        *,
        lower_is_better: bool = True,
        regime_markers: Sequence[Mapping[str, Any]] = (),
        recent_days: int = themes.DEFAULT_RECENT_DAYS,
        baseline_days: int = themes.DEFAULT_BASELINE_DAYS,
    ) -> dict[str, Any]:
        return trends.classify_trend(
            daily_points,
            metric_kind="rate",
            lower_is_better=lower_is_better,
            window_mode=window_mode,
            recent_days=recent_days,
            prior_days=baseline_days,
            regime_markers=regime_markers,
        )

    return _gate


def _theme_tasks_sql(spec: _FilterSpec, bucket: str) -> str:
    where = _task_where(spec)
    if bucket:
        where += f" AND project_bucket = {facts.sql_string(bucket)}"
    return f"""
SELECT
    harness,
    session_id,
    task_id,
    toString(start_ts) AS start_ts,
    model,
    effort,
    service_tier,
    project_bucket,
    bucket_class,
    task_type,
    duration_seconds,
    cost_usd,
    subagent_cost_usd,
    peak_input_tokens,
    min_cache_rate,
    cache_cliff,
    cache_creation_5m_tokens,
    cache_creation_1h_tokens,
    delegations,
    tool_calls,
    failed_tool_calls,
    edit_mismatch_errors,
    env_errors,
    mcp_errors,
    verify_calls,
    verify_depth,
    edited_code,
    edited_source_code,
    verified_after_last_edit,
    abandoned_red_verify,
    gate_bypasses,
    has_repeat,
    has_loop,
    has_error_burst,
    error_burst_count,
    duplicate_exact_rereads,
    edit_ping_pong_count,
    has_edit_ping_pong,
    zero_edit_verify_flakes,
    post_edit_vcs_diff,
    ended_on_failed_tool,
    failure_recovery_seconds,
    failure_recovery_tokens,
    dominant_error_category,
    interrupted,
    steered,
    errored,
    labelled,
    corrected_next,
    correction_kind_next,
    proactive_gap_next,
    handoff_intent_next,
    prompt_specificity,
    rework_severity_next,
    friction_target,
    friction_target_next,
    compaction_count,
    inferred_compaction_count,
    sidecar_judge_calls,
    sidecar_judge_seconds,
    sidecar_judge_cost_usd,
    is_structural_clean,
    is_clean_interactive,
    behavioral_regime,
    outcome_state
FROM {spec.database}.task_diagnostics_snapshot
WHERE {where}
ORDER BY start_ts ASC, task_id ASC
LIMIT {_THEME_ROW_LIMIT}
FORMAT JSONEachRow
"""


def _theme_tools_sql(spec: _FilterSpec, bucket: str) -> str:
    where = _tool_where(spec)
    if bucket:
        where += f" AND project_bucket = {facts.sql_string(bucket)}"
    return f"""
SELECT
    project_bucket,
    outcome,
    error_category
FROM {spec.database}.tool_calls_snapshot
WHERE {where}
LIMIT {_THEME_ROW_LIMIT}
FORMAT JSONEachRow
"""


def _theme_sidecar_judges(
    run: facts.SqlRunner,
    database: str,
    days: int,
    bucket: str,
) -> dict[str, list[dict[str, Any]]]:
    bucket_clause = f" AND sb.project_bucket = {facts.sql_string(bucket)}" if bucket else ""
    sql = f"""
SELECT
    if(sb.project_bucket != '', toString(sb.project_bucket), 'unattributed') AS project_bucket,
    sj.judge_kind AS judge_name,
    count() AS calls,
    sum(sj.duration_seconds) AS seconds,
    sum(sj.cost_usd) AS cost_usd,
    sum(sj.non_noop_fired) AS fire_count
FROM {database}.sidecar_judges AS sj
LEFT JOIN {database}.session_buckets AS sb
    ON sj.harness = sb.harness AND sj.session_id = sb.session_id
WHERE sj.ts >= now() - INTERVAL {days} DAY{bucket_clause}
GROUP BY project_bucket, judge_name
FORMAT JSONEachRow
"""
    try:
        rows = _query_rows(run, sql)
    except facts.FactsError:
        return {}
    by_bucket: dict[str, list[dict[str, Any]]] = defaultdict(list)
    for row in rows:
        name = str(row.get("project_bucket") or "unattributed")
        by_bucket[name].append(row)
    return by_bucket


def _theme_telemetry_audit(
    run: facts.SqlRunner,
    spec: _FilterSpec,
    bucket: str,
) -> dict[str, dict[str, Any]]:
    where = _task_where(spec)
    if bucket:
        where += f" AND project_bucket = {facts.sql_string(bucket)}"
    sql = f"""
WITH
    labels AS (
        SELECT
            session_id,
            ts AS label_ts,
            classifier_version,
            question_version,
            friction_target
        FROM {spec.database}.prompt_labels FINAL
        WHERE status = 'labelled' AND session_id != ''
    ),
    scoped_tasks AS (
        SELECT
            session_id,
            start_ts,
            least(start_ts + INTERVAL 5 SECOND, end_ts) AS label_before,
            project_bucket,
            labelled
        FROM {spec.database}.task_diagnostics_snapshot
        WHERE {where}
    )
SELECT
    if(t.project_bucket != '', toString(t.project_bucket), 'unattributed') AS project_bucket,
    count() AS total_tasks,
    countIf(t.labelled = 1) AS labelled_tasks,
    countIf(
        o.session_id != ''
        AND o.label_ts >= t.start_ts - INTERVAL 5 SECOND
        AND o.classifier_version >= 2
    ) AS v2_labelled_tasks,
    countIf(
        o.session_id != ''
        AND o.label_ts >= t.start_ts - INTERVAL 5 SECOND
        AND o.question_version != ''
    ) AS question_version_tasks,
    countIf(
        o.session_id != ''
        AND o.label_ts >= t.start_ts - INTERVAL 5 SECOND
        AND o.friction_target != ''
    ) AS friction_target_tasks,
    countIf(toString(t.project_bucket) IN ('', 'unattributed')) AS unattributed_tasks
FROM scoped_tasks AS t
ASOF LEFT JOIN labels AS o
    ON o.session_id = t.session_id AND t.label_before >= o.label_ts
GROUP BY project_bucket
FORMAT JSONEachRow
"""
    try:
        rows = _query_rows(run, sql)
    except facts.FactsError:
        return {}
    by_bucket: dict[str, dict[str, Any]] = {}
    for row in rows:
        if "v2_labelled_tasks" not in row:
            continue
        name = str(row.get("project_bucket") or "unattributed")
        by_bucket[name] = row
    return by_bucket


def _ae18_baseline_for_themes(extract_data: Mapping[str, Any]) -> dict[str, Any]:
    ae18 = extract_data.get("ae18")
    if not isinstance(ae18, Mapping):
        return {}
    latest = ae18.get("latest_baseline")
    if not isinstance(latest, Mapping):
        return {}
    raw_gates = latest.get("gates")
    gates: Mapping[str, Any] = raw_gates if isinstance(raw_gates, Mapping) else {}
    raw_gov = latest.get("governance_files")
    gov: Mapping[str, Any] = raw_gov if isinstance(raw_gov, Mapping) else {}
    gov_paths = [str(path) for path in gov]
    has_agents_md = any(PurePosixPath(p).name == "AGENTS.md" for p in gov_paths)
    has_claude_md = any(PurePosixPath(p).name == "CLAUDE.md" for p in gov_paths)
    skills_count = sum(
        1
        for p in gov_paths
        if PurePosixPath(p).name == "SKILL.md"
        or p.startswith((".agents/skills/", ".claude/skills/"))
    )
    return {
        "has_agents_md": has_agents_md or bool(gates.get("agents_md")),
        "has_claude_md": has_claude_md,
        "skills_count": skills_count,
        "total_instruction_bytes": _as_int(latest.get("total_governance_bytes")),
        "pre_commit_present": bool(gates.get("pre_commit")),
        "ci_present": bool(gates.get("ci")),
    }


def _regime_markers_from_extract(extract_data: Mapping[str, Any]) -> list[dict[str, Any]]:
    ae18 = extract_data.get("ae18")
    if not isinstance(ae18, Mapping):
        return []
    raw_cps = ae18.get("changepoints", ())
    if not isinstance(raw_cps, Sequence):
        return []
    markers: list[dict[str, Any]] = []
    for cp in raw_cps:
        if not isinstance(cp, Mapping):
            continue
        date = str(cp.get("commit_ts", ""))[:10]
        if len(date) != 10:
            continue
        cats = cp.get("categories", ())
        kind = ",".join(str(c) for c in cats) if isinstance(cats, Sequence) else "governance"
        markers.append({
            "date": date,
            "kind": kind or "governance",
            "label": jev_actions.sanitize_text(str(cp.get("subject", "")))[:80],
            "commit_sha": str(cp.get("commit_sha", ""))[:12],
        })
    return markers


def _ast_snapshots_from_extract(extract_data: Mapping[str, Any]) -> list[dict[str, Any]]:
    git_block = extract_data.get("git")
    if not isinstance(git_block, Mapping):
        return []
    snapshots: list[dict[str, Any]] = []
    for td in git_block.get("test_deltas", ()):
        if not isinstance(td, Mapping):
            continue
        after = td.get("after")
        if not isinstance(after, Mapping):
            continue
        snapshots.append({
            "is_test_file": True,
            "file_path": str(td.get("file_path", "")),
            "language": str(td.get("language", "unknown")),
            "assertion_count": _as_int(after.get("assertion_count")),
            "mock_to_assertion_ratio": _as_float(after.get("mock_to_assertion_ratio")),
            "control_flow_count": _as_int(after.get("in_test_control_flow")),
            "sleep_wait_markers": _as_int(after.get("sleep_wait_markers")),
        })
    comments_by_sha = {
        str(c.get("commit_sha", "")): c.get("comments_added")
        for c in git_block.get("commits", ())
        if isinstance(c, Mapping) and isinstance(c.get("comments_added"), Mapping)
    }
    attached_comments: set[str] = set()
    for sd in git_block.get("symbol_deltas", ()):
        if not isinstance(sd, Mapping) or bool(sd.get("is_test_file")):
            continue
        sha = str(sd.get("commit_sha", ""))
        entry: dict[str, Any] = {
            "is_test_file": False,
            "file_path": str(sd.get("file_path", "")),
            "language": str(sd.get("language", "unknown")),
            "change_type": str(sd.get("change_type", "modified")),
            "sloc_after": sd.get("after_sloc", sd.get("sloc_after")),
            "cognitive_after": sd.get("after_cognitive", sd.get("cognitive_after")),
            "sloc_delta": _as_int(sd.get("delta_sloc", sd.get("sloc_delta"))),
            "cognitive_delta": _as_int(sd.get("delta_cognitive", sd.get("cognitive_delta"))),
        }
        if sha and sha in comments_by_sha and sha not in attached_comments:
            entry["comment_subtypes"] = comments_by_sha[sha]
            attached_comments.add(sha)
        snapshots.append(entry)
    return snapshots


def _window_has_fault(window: Any) -> bool:
    if not isinstance(window, Mapping):
        return False
    return (
        _as_int(window.get("tool_failures"))
        + _as_int(window.get("user_corrections"))
        + _as_int(window.get("verify_failures"))
        + _as_int(window.get("build_errors"))
        + _as_int(window.get("reverts_or_fixups"))
    ) > 0


def _fault_linkages_from_extract(extract_data: Mapping[str, Any]) -> list[dict[str, Any]]:
    block = extract_data.get("fault_linkage")
    if not isinstance(block, Mapping):
        return []
    out: list[dict[str, Any]] = []
    for rec in block.get("records", ()):
        if not isinstance(rec, Mapping):
            continue
        raw_windows = rec.get("windows")
        windows: Mapping[str, Any] = raw_windows if isinstance(raw_windows, Mapping) else {}
        out.append({
            "commit_ts": str(rec.get("commit_ts", "")),
            "file_path": str(rec.get("file_path", "")),
            "qualified_name": str(rec.get("qualified_name", "")),
            "fault_7d": _window_has_fault(windows.get("7d")),
            "fault_30d": _window_has_fault(windows.get("30d")),
            "monotonic_complexity_ratchet": _as_int(rec.get("complexity_ratchet_streak")) > 0,
        })
    return out


def _event_matches_bucket(ev: Mapping[str, Any], target_bucket: str, extract_bucket: str) -> bool:
    ev_bucket = str(ev.get("project_bucket") or "").strip()
    if ev_bucket:
        return ev_bucket == target_bucket
    return target_bucket == extract_bucket


def _extract_bridge_buckets(extract_data: Mapping[str, Any] | None) -> set[str]:
    if not isinstance(extract_data, Mapping):
        return set()
    block = extract_data.get("bridges")
    if not isinstance(block, Mapping):
        return set()
    buckets: set[str] = set()
    for key in ("agent_rails", "jev_guard"):
        bridge = block.get(key)
        if not isinstance(bridge, Mapping):
            continue
        for ev in bridge.get("events", ()):
            if isinstance(ev, Mapping):
                ev_bucket = str(ev.get("project_bucket") or "").strip()
                if ev_bucket:
                    buckets.add(ev_bucket)
    return buckets


def _hook_events_from_extract(
    extract_data: Mapping[str, Any],
    target_bucket: str,
    extract_bucket: str,
) -> list[dict[str, Any]]:
    block = extract_data.get("bridges")
    if not isinstance(block, Mapping):
        return []
    events: list[dict[str, Any]] = []
    rails = block.get("agent_rails")
    if isinstance(rails, Mapping):
        for ev in rails.get("events", ()):
            if not isinstance(ev, Mapping) or not _event_matches_bucket(
                ev, target_bucket, extract_bucket
            ):
                continue
            dec = str(ev.get("decision", "")).lower()
            src = str(ev.get("rule_id") or ev.get("hook_event") or "unknown")
            events.append({
                "source": f"agent_rails:{src}",
                "blocked": dec in _BLOCKED_DECISIONS,
                "triggered": dec not in _NOOP_DECISIONS,
                "cancelled": dec in _CANCELLED_DECISIONS,
                "latency_ms": _as_float(ev.get("latency_ms")) or 0.0,
            })
    jev = block.get("jev_guard")
    if isinstance(jev, Mapping):
        for ev in jev.get("events", ()):
            if not isinstance(ev, Mapping) or not _event_matches_bucket(
                ev, target_bucket, extract_bucket
            ):
                continue
            dec = str(ev.get("decision", "")).lower()
            events.append({
                "source": f"jev_guard:{ev.get('policy') or 'unknown'}",
                "blocked": dec in _BLOCKED_DECISIONS,
                "triggered": dec not in _NOOP_DECISIONS,
                "cancelled": False,
                "latency_ms": _as_float(ev.get("latency_ms")) or 0.0,
            })
    return events


def _jev_candidates_from_extract(
    extract_data: Mapping[str, Any],
) -> dict[str, list[dict[str, Any]]]:
    explicit = extract_data.get("jev_candidates")
    if isinstance(explicit, Mapping):
        return {
            str(k): [dict(item) for item in v if isinstance(item, Mapping)]
            for k, v in explicit.items()
            if isinstance(v, Sequence)
        }
    git_block = extract_data.get("git")
    if not isinstance(git_block, Mapping):
        return {}
    weakened: list[dict[str, Any]] = []
    for td in git_block.get("test_deltas", ()):
        if not isinstance(td, Mapping):
            continue
        if (
            _as_int(td.get("delta_assertion_count")) < 0
            or _as_int(td.get("delta_skip_xfail_count")) > 0
        ):
            weakened.append({
                "item_id": f"{td.get('commit_sha', '')}:{td.get('file_path', '')}",
                "diff_summary": (
                    f"test_file={td.get('file_path', '')} "
                    f"delta_assertions={_as_int(td.get('delta_assertion_count'))} "
                    f"delta_skips={_as_int(td.get('delta_skip_xfail_count'))} "
                    f"delta_mocks={_as_int(td.get('delta_mock_count'))}"
                ),
            })
    return {"test_assertion_weakened": weakened} if weakened else {}


@dataclass(frozen=True)
class _ThemeBuildContext:
    windows_meta: Mapping[str, Any]
    extract_bucket: str
    extract_data: Mapping[str, Any] | None
    extra_caveats: Sequence[dict[str, str]]
    telemetry_audits: Mapping[str, Mapping[str, Any]] = field(default_factory=dict)


def _build_bucket_data(
    name: str,
    task_rows: Sequence[Mapping[str, Any]],
    tool_rows: Sequence[Mapping[str, Any]],
    judge_rows: Sequence[Mapping[str, Any]],
    ctx: _ThemeBuildContext,
) -> themes.BucketData:
    bucket_class = next(
        (str(t["bucket_class"]) for t in task_rows if t.get("bucket_class")),
        "",
    )
    extract_for_bucket = ctx.extract_data if name == ctx.extract_bucket else None
    if extract_for_bucket is not None:
        ae18_base = _ae18_baseline_for_themes(extract_for_bucket)
        markers = _regime_markers_from_extract(extract_for_bucket)
        ast_snaps = _ast_snapshots_from_extract(extract_for_bucket)
        faults = _fault_linkages_from_extract(extract_for_bucket)
        jev_cands = _jev_candidates_from_extract(extract_for_bucket)
    else:
        ae18_base, markers, ast_snaps, faults, jev_cands = {}, [], [], [], {}
    hook_evs = (
        _hook_events_from_extract(ctx.extract_data, name, ctx.extract_bucket)
        if ctx.extract_data is not None
        else []
    )
    return themes.BucketData(
        project_bucket=name,
        bucket_class=bucket_class,
        windows=dict(ctx.windows_meta),
        ae18_baseline=ae18_base,
        regime_markers=markers,
        tasks=task_rows,
        tool_calls=tool_rows,
        ast_snapshots=ast_snaps,
        fault_linkages=faults,
        hook_events=hook_evs,
        sidecar_judges=judge_rows,
        telemetry_audit=dict(ctx.telemetry_audits.get(name, {})),
        jev_candidates=jev_cands,
        extra_caveats=ctx.extra_caveats,
    )


def _group_rows_by_bucket(rows: Sequence[dict[str, Any]]) -> dict[str, list[dict[str, Any]]]:
    grouped: dict[str, list[dict[str, Any]]] = defaultdict(list)
    for row in rows:
        grouped[str(row.get("project_bucket") or "unattributed")].append(row)
    return grouped


def theme_packets(  # noqa: PLR0913
    run: facts.SqlRunner,
    *,
    bucket: str = "",
    theme_ids: Sequence[str] = (),
    days: int = 90,
    recent_days: int = 14,
    prior_days: int = 42,
    window_mode: str = "calendar",
    extract_data: Mapping[str, Any] | None = None,
    jev_runner: themes.JevSliceRunner | None = None,
    extra_caveats: Sequence[dict[str, str]] = (),
    database: str = facts.DATABASE,
) -> dict[str, Any]:
    """Stage 2 deterministic TH-01..TH-12 theme packets with AE-19 trend gating."""
    db = _validate_db(database)
    _validate_positive("days", days)
    _validate_positive("recent_days", recent_days)
    _validate_positive("prior_days", prior_days)
    if window_mode not in {"calendar", "active_days"}:
        raise ValueError("window_mode must be 'calendar' or 'active_days'")
    selected_themes = list(theme_ids) if theme_ids else list(themes.THEME_REGISTRY)
    unknown = [tid for tid in selected_themes if tid not in themes.THEME_REGISTRY]
    if unknown:
        raise ValueError(f"unknown theme_id(s): {', '.join(unknown)}")

    spec = _FilterSpec(days=days, database=db)
    tasks_by_bucket = _group_rows_by_bucket(_query_rows(run, _theme_tasks_sql(spec, bucket)))
    tools_by_bucket = _group_rows_by_bucket(_query_rows(run, _theme_tools_sql(spec, bucket)))
    judges_by_bucket = _theme_sidecar_judges(run, db, days, bucket)
    audits_by_bucket = _theme_telemetry_audit(run, spec, bucket)

    extract_bucket = (
        str(extract_data.get("project_bucket", "")).strip()
        if isinstance(extract_data, Mapping)
        else ""
    )
    bucket_names = (
        set(tasks_by_bucket) | set(tools_by_bucket) | set(judges_by_bucket) | set(audits_by_bucket)
    )
    if extract_bucket and (not bucket or bucket == extract_bucket):
        bucket_names.add(extract_bucket)
    for bridge_bucket in _extract_bridge_buckets(extract_data):
        if not bucket or bucket == bridge_bucket:
            bucket_names.add(bridge_bucket)
    if bucket and not bucket_names:
        bucket_names.add(bucket)

    ctx = _ThemeBuildContext(
        windows_meta={
            "days": days,
            "recent_days": recent_days,
            "baseline_days": prior_days,
            "prior_days": prior_days,
            "window_mode": window_mode,
        },
        extract_bucket=extract_bucket,
        extract_data=extract_data,
        extra_caveats=extra_caveats,
        telemetry_audits=audits_by_bucket,
    )
    bucket_models = [
        _build_bucket_data(
            name,
            tasks_by_bucket.get(name, []),
            tools_by_bucket.get(name, []),
            judges_by_bucket.get(name, []),
            ctx,
        )
        for name in sorted(bucket_names)
    ]
    packets = themes.build_all_theme_packets(
        bucket_models,
        theme_ids=selected_themes,
        trend_gate=_make_trend_gate(window_mode),
        jev_runner=jev_runner,
    )
    return {
        "schema_version": themes.THEME_PACKET_SCHEMA_VERSION,
        "window_days": days,
        "windows": {
            "recent_days": recent_days,
            "prior_days": prior_days,
            "window_mode": window_mode,
        },
        "filters": {"bucket": bucket, "themes": selected_themes},
        "jev_enabled": jev_runner is not None,
        "bucket_count": len(packets),
        "packets": packets,
    }
