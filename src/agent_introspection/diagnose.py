from __future__ import annotations

import math
from collections import defaultdict
from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from typing import Any

from agent_introspection import diagnose_stats, facts, project_buckets
from agent_introspection.analysis import _sql, trends

_VALID_BUCKET_CLASSES = frozenset(project_buckets.BUCKET_CLASSES)
_TREND_STATE_ORDER: dict[str, int] = {
    "worsening_emerging": 0,
    "episodic_spike": 1,
    "persistent_flat": 2,
    "improving_partial": 3,
    "improving_resolved": 4,
    "insufficient_history": 5,
}
_TREND_LOOKBACK_DAYS = 56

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
    "verified_after_edit_rate",
    "blind_edit_rate",
    "cache_cliff_rate",
    "proactive_gap_rate",
})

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
_MULTIVARIATE_ROWS_PER_WINDOW = 5_000
_STOP_HOOK_ROWS_PER_WINDOW = 10_000


@dataclass(frozen=True)
class _FilterSpec:
    days: int
    harness: str = ""
    bucket: str = ""
    bucket_class: str = ""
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
    include_all_classes: bool = False
    by_effort: bool = False

    @property
    def total_days(self) -> int:
        return self.baseline_days + self.recent_days


def _validate_bucket_class(bucket_class: str) -> str:
    if bucket_class and bucket_class not in _VALID_BUCKET_CLASSES:
        raise ValueError(f"unknown bucket_class: {bucket_class!r}")
    return bucket_class


def _round_opt(value: float | None, digits: int = 2) -> float | None:
    if value is None or not math.isfinite(value):
        return None
    return round(value, digits)


def _pct(numerator: float, denominator: float) -> float | None:
    if denominator <= 0:
        return None
    return round(100.0 * numerator / denominator, 2)


def _bucket_class_clauses(
    spec: _FilterSpec,
    *,
    alias: str = "",
    require_clean_interactive: bool = False,
) -> list[str]:
    clauses: list[str] = []
    if spec.bucket:
        clauses.append(f"{alias}project_bucket = {facts.sql_string(spec.bucket)}")
    if spec.bucket_class:
        clauses.append(f"{alias}bucket_class = {facts.sql_string(spec.bucket_class)}")
    if not spec.bucket and not spec.bucket_class and not spec.include_all_classes:
        if require_clean_interactive:
            clauses.append(f"{alias}is_clean_interactive = 1")
        excluded = ", ".join(facts.sql_string(cls) for cls in _sql.NON_INTERACTIVE_BUCKET_CLASSES)
        clauses.append(f"{alias}bucket_class NOT IN ({excluded})")
    return clauses


def _spawned_child_sessions_exclusion(alias: str = "") -> str:
    return f"{alias}is_subagent = 0"


def _rollup_where(spec: _FilterSpec, *, days: int | None = None, alias: str = "") -> str:
    span = spec.days if days is None else days
    clauses = [
        f"{alias}date >= toDate(now(), 'UTC') - INTERVAL {span} DAY",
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
    clauses.extend(_bucket_class_clauses(spec, alias=alias, require_clean_interactive=True))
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


def _summary_overview_sql(spec: _FilterSpec) -> str:
    return f"""
SELECT
    sum(r.tasks) AS tasks,
    sum(r.sessions) AS sessions,
    sum(r.structural_clean_tasks) AS structural_clean_tasks,
    sumIf(r.tasks, r.is_clean_interactive = 1) AS clean_interactive_tasks,
    sum(r.labelled_tasks) AS labelled_tasks,
    sum(r.corrected_next_tasks) AS corrected_n,
    sum(r.corrected_next_den) AS corrected_den,
    sum(r.frustrated_next_tasks) AS frustrated_n,
    sum(r.proactive_gap_next_tasks) AS proactive_gap_n,
    sum(r.proactive_gap_next_den) AS proactive_gap_den,
    sum(r.edited_source_tasks) AS edited_source_tasks,
    sum(r.verified_tasks) AS verified_tasks,
    sum(r.abandoned_red_verify_tasks) AS abandoned_red_verify_tasks,
    sum(r.ended_on_failed_tool_tasks) AS ended_on_failed_tool_tasks,
    sum(r.tool_calls) AS tool_calls,
    sum(r.failed_tool_calls) AS failed_tool_calls,
    sum(r.cache_cliff_tasks) AS cache_cliff_tasks,
    sum(r.errored_tasks) AS errored_tasks,
    sum(r.interrupted_tasks) AS interrupted_tasks,
    sum(r.assistant_friction_next_tasks) AS assistant_friction_tasks,
    sum(r.env_friction_next_tasks) AS env_friction_tasks,
    sum(r.cost_usd) AS cost_usd,
    sum(r.subagent_cost_usd) AS subagent_cost_usd,
    sum(r.duration_seconds) AS total_duration_s,
    sum(r.failure_recovery_seconds) AS failure_recovery_s
FROM {spec.database}.daily_anchor_rollups AS r FINAL
WHERE {_rollup_where(spec)}
FORMAT JSONEachRow
"""


def _summary_harnesses_sql(spec: _FilterSpec) -> str:
    return f"""
SELECT
    harness,
    sum(tasks) AS tasks,
    sum(sessions) AS sessions,
    sum(edited_source_tasks) AS edited_source_tasks,
    sum(verified_tasks) AS verified_tasks,
    sum(tool_calls) AS tool_calls,
    sum(failed_tool_calls) AS failed_tool_calls,
    sum(corrected_next_tasks) AS corrected_n,
    sum(corrected_next_den) AS corrected_den,
    sum(cost_usd) AS cost_usd,
    sum(duration_seconds) AS total_duration_s,
    sum(failure_recovery_seconds) AS failure_recovery_s
FROM {spec.database}.daily_anchor_rollups FINAL
WHERE {_rollup_where(spec)} AND harness != ''
GROUP BY harness
ORDER BY tasks DESC, harness ASC
FORMAT JSONEachRow
"""


def _summary_buckets_sql(spec: _FilterSpec) -> str:
    return f"""
SELECT
    project_bucket,
    bucket_class,
    sum(tasks) AS tasks,
    sum(sessions) AS sessions,
    sum(edited_source_tasks) AS edited_source_tasks,
    sum(verified_tasks) AS verified_tasks,
    sum(tool_calls) AS tool_calls,
    sum(failed_tool_calls) AS failed_tool_calls,
    sum(corrected_next_tasks) AS corrected_n,
    sum(corrected_next_den) AS corrected_den,
    sum(frustrated_next_tasks) AS frustrated_n,
    sum(cost_usd) AS cost_usd,
    sum(duration_seconds) AS total_duration_s,
    sum(failure_recovery_seconds) AS failure_recovery_s
FROM {spec.database}.daily_anchor_rollups FINAL
WHERE {_rollup_where(spec)} AND project_bucket != ''
GROUP BY project_bucket, bucket_class
ORDER BY cost_usd DESC, tasks DESC, project_bucket ASC
LIMIT 25
FORMAT JSONEachRow
"""


def _summary_bucket_daily_sql(spec: _FilterSpec) -> str:
    trend_days = max(spec.days, _TREND_LOOKBACK_DAYS)
    return f"""
SELECT
    toString(date) AS day,
    project_bucket,
    bucket_class,
    sum(tasks) AS tasks,
    sum(tool_calls) AS tool_calls,
    sum(failed_tool_calls) AS failed_tool_calls
FROM {spec.database}.daily_anchor_rollups FINAL
WHERE {_rollup_where(spec, days=trend_days)} AND project_bucket != ''
GROUP BY project_bucket, bucket_class, date
ORDER BY project_bucket ASC, date ASC
FORMAT JSONEachRow
"""


def _summary_overview(row: Mapping[str, Any]) -> dict[str, Any]:
    tasks = _sql.as_int(row.get("tasks"))
    labelled = _sql.as_int(row.get("labelled_tasks"))
    edited_source = _sql.as_int(row.get("edited_source_tasks"))
    verified = _sql.as_int(row.get("verified_tasks"))
    unverified = max(0, edited_source - verified)
    tool_calls = _sql.as_int(row.get("tool_calls"))
    failed_tools = _sql.as_int(row.get("failed_tool_calls"))
    corr_den = _sql.as_int(row.get("corrected_den"))
    proactive_den = _sql.as_int(row.get("proactive_gap_den")) or tasks
    total_dur = _sql.as_float(row.get("total_duration_s"))
    recovery_s = _sql.as_float(row.get("failure_recovery_s"))
    cost_usd = _sql.as_float(row.get("cost_usd"))
    subagent_cost = _sql.as_float(row.get("subagent_cost_usd"))
    return {
        "tasks": tasks,
        "sessions": _sql.as_int(row.get("sessions")),
        "structural_clean_tasks": _sql.as_int(row.get("structural_clean_tasks")),
        "clean_interactive_tasks": _sql.as_int(row.get("clean_interactive_tasks")),
        "labelled_tasks": labelled,
        "labelled_share_pct": _pct(labelled, tasks),
        "corrected_pct": _pct(_sql.as_int(row.get("corrected_n")), corr_den),
        "frustrated_pct": _pct(_sql.as_int(row.get("frustrated_n")), corr_den or labelled),
        "proactive_gap_pct": _pct(_sql.as_int(row.get("proactive_gap_n")), proactive_den),
        "edited_source_tasks": edited_source,
        "verified_edit_pct": _pct(verified, edited_source),
        "unverified_edit_pct": _pct(unverified, edited_source),
        "abandoned_red_verify_tasks": _sql.as_int(row.get("abandoned_red_verify_tasks")),
        "ended_on_failed_tool_tasks": _sql.as_int(row.get("ended_on_failed_tool_tasks")),
        "tool_calls": tool_calls,
        "failed_tool_calls": failed_tools,
        "tool_failure_rate_pct": _pct(failed_tools, tool_calls),
        "cache_cliff_pct": _pct(_sql.as_int(row.get("cache_cliff_tasks")), tasks),
        "errored_tasks": _sql.as_int(row.get("errored_tasks")),
        "interrupted_tasks": _sql.as_int(row.get("interrupted_tasks")),
        "assistant_friction_tasks": _sql.as_int(row.get("assistant_friction_tasks")),
        "environment_friction_tasks": _sql.as_int(row.get("env_friction_tasks")),
        "cost_usd": round(cost_usd, 4),
        "subagent_cost_usd": round(subagent_cost, 4),
        "total_duration_s": round(total_dur, 2),
        "failure_recovery_s": round(recovery_s, 2),
        "failure_recovery_share_pct": _pct(recovery_s, total_dur),
    }


def _compute_bucket_trends(
    daily_rows: Sequence[Mapping[str, Any]],
) -> tuple[dict[tuple[str, str], dict[str, Any]], list[dict[str, Any]]]:
    grouped: dict[tuple[str, str], list[dict[str, Any]]] = defaultdict(list)
    for row in daily_rows:
        bucket = str(row.get("project_bucket", ""))
        bclass = str(row.get("bucket_class", ""))
        day = str(row.get("day", ""))
        if not bucket or not day:
            continue
        grouped[bucket, bclass].append({
            "date": day,
            "tasks": _sql.as_int(row.get("tasks")),
            "numerator": _sql.as_int(row.get("failed_tool_calls")),
            "denominator": _sql.as_int(row.get("tool_calls")),
        })
    by_key: dict[tuple[str, str], dict[str, Any]] = {}
    ordered_list: list[dict[str, Any]] = []
    for (bucket, bclass), points in grouped.items():
        gate = trends.classify_trend(points, metric_kind="rate", lower_is_better=True)
        entry = {
            "project_bucket": bucket,
            "bucket_class": bclass,
            "trend_state": gate["trend_state"],
            "priority_route": gate["priority_route"],
            "active_days": gate["active_days"],
            "total_tasks": gate["total_tasks"],
            "recent_failure_rate": gate["recent_rate"],
            "prior_failure_rate": gate["prior_rate"],
            "rate_ratio": gate["rate_ratio"],
        }
        by_key[bucket, bclass] = entry
        ordered_list.append(entry)
    ordered_list.sort(
        key=lambda item: (
            _TREND_STATE_ORDER.get(str(item["trend_state"]), 99),
            -_sql.as_int(item["total_tasks"]),
            str(item["project_bucket"]),
        )
    )
    return by_key, ordered_list


def _format_harness_row(row: Mapping[str, Any]) -> dict[str, Any]:
    edited = _sql.as_int(row.get("edited_source_tasks"))
    tool_calls = _sql.as_int(row.get("tool_calls"))
    return {
        "harness": str(row["harness"]),
        "tasks": _sql.as_int(row.get("tasks")),
        "sessions": _sql.as_int(row.get("sessions")),
        "edited_source_tasks": edited,
        "verified_edit_pct": _pct(_sql.as_int(row.get("verified_tasks")), edited),
        "tool_failure_rate_pct": _pct(_sql.as_int(row.get("failed_tool_calls")), tool_calls),
        "corrected_pct": _pct(
            _sql.as_int(row.get("corrected_n")), _sql.as_int(row.get("corrected_den"))
        ),
        "cost_usd": round(_sql.as_float(row.get("cost_usd")), 4),
        "total_duration_s": round(_sql.as_float(row.get("total_duration_s")), 2),
        "failure_recovery_s": round(_sql.as_float(row.get("failure_recovery_s")), 2),
    }


def _format_bucket_row(
    row: Mapping[str, Any],
    trends_by_key: Mapping[tuple[str, str], Mapping[str, Any]],
) -> dict[str, Any]:
    bucket = str(row["project_bucket"])
    bclass = str(row.get("bucket_class", ""))
    edited = _sql.as_int(row.get("edited_source_tasks"))
    tool_calls = _sql.as_int(row.get("tool_calls"))
    corr_den = _sql.as_int(row.get("corrected_den"))
    trend = trends_by_key.get((bucket, bclass))
    return {
        "project_bucket": bucket,
        "bucket_class": bclass,
        "tasks": _sql.as_int(row.get("tasks")),
        "sessions": _sql.as_int(row.get("sessions")),
        "edited_source_tasks": edited,
        "verified_edit_pct": _pct(_sql.as_int(row.get("verified_tasks")), edited),
        "tool_failure_rate_pct": _pct(_sql.as_int(row.get("failed_tool_calls")), tool_calls),
        "corrected_pct": _pct(_sql.as_int(row.get("corrected_n")), corr_den),
        "frustrated_pct": _pct(_sql.as_int(row.get("frustrated_n")), corr_den),
        "cost_usd": round(_sql.as_float(row.get("cost_usd")), 4),
        "total_duration_s": round(_sql.as_float(row.get("total_duration_s")), 2),
        "failure_recovery_s": round(_sql.as_float(row.get("failure_recovery_s")), 2),
        "trend_state": str(trend["trend_state"]) if trend else "insufficient_history",
        "priority_route": str(trend["priority_route"]) if trend else "hold_low_n",
        "rate_ratio": trend["rate_ratio"] if trend else None,
    }


def _summary_highlights(
    overview: Mapping[str, Any],
    bucket_trends: Sequence[Mapping[str, Any]],
    drift_alerts: Sequence[Mapping[str, Any]],
    stop_hook_side_channel: Mapping[str, Any],
) -> list[str]:
    highlights: list[str] = []
    min_n = diagnose_stats.MIN_RATE_N
    unverified = overview["unverified_edit_pct"]
    if overview["edited_source_tasks"] >= min_n and unverified is not None and unverified >= 25.0:
        highlights.append(
            f"Unverified source edits account for {unverified}% of edited tasks "
            f"(n={overview['edited_source_tasks']})"
        )
    tool_fail = overview["tool_failure_rate_pct"]
    if overview["tool_calls"] >= min_n and tool_fail is not None and tool_fail >= 15.0:
        highlights.append(
            f"Tool failures affect {tool_fail}% of tool calls (n={overview['tool_calls']})"
        )
    recovery_share = overview["failure_recovery_share_pct"]
    if overview["tasks"] >= min_n and recovery_share is not None and recovery_share >= 15.0:
        highlights.append(
            f"Failure recovery consumes {recovery_share}% of task wall time "
            f"({overview['failure_recovery_s']}s across n={overview['tasks']})"
        )
    for item in bucket_trends:
        if item["trend_state"] in ("worsening_emerging", "episodic_spike"):
            highlights.append(
                f"Bucket {item['project_bucket']} ({item['bucket_class']}): "
                f"{item['trend_state']} (route={item['priority_route']}, n={item['total_tasks']})"
            )
    for alert in drift_alerts[:5]:
        features = ", ".join(alert.get("dominant_features", ())[:3])
        highlights.append(
            f"PCA Q + MEWMA drift on {alert['model']} ({alert['harness']})"
            + (f" driven by {features}" if features else "")
        )
    if stop_hook_side_channel.get("may_confound_model_latency"):
        highlights.append(
            "Stop-hook side-channel latency shifted upward and may confound model latency"
        )
    return highlights


def summary(  # noqa: PLR0913
    run: facts.SqlRunner,
    *,
    days: int = 30,
    harness: str = "",
    bucket: str = "",
    bucket_class: str = "",
    include_all_classes: bool = False,
    database: str = facts.DATABASE,
) -> dict[str, Any]:
    """Rollup-backed diagnostic summary with AE-19 bucket trends and PCA Q + MEWMA drift alerts."""
    db = _sql.validate_db(database)
    spec = _FilterSpec(
        days=_sql.validate_positive("days", days),
        harness=harness,
        bucket=bucket,
        bucket_class=_validate_bucket_class(bucket_class),
        include_all_classes=include_all_classes,
        database=db,
    )
    overview_rows = _sql.query_rows(run, _summary_overview_sql(spec))
    overview = _summary_overview(overview_rows[0] if overview_rows else {})
    harnesses = [_format_harness_row(r) for r in _sql.query_rows(run, _summary_harnesses_sql(spec))]
    trends_by_key, bucket_trends = _compute_bucket_trends(
        _sql.query_rows(run, _summary_bucket_daily_sql(spec))
    )
    top_buckets = [
        _format_bucket_row(r, trends_by_key)
        for r in _sql.query_rows(run, _summary_buckets_sql(spec))
    ]
    error_rows = _sql.query_rows(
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
            "calls": _sql.as_int(r.get("calls")),
            "tasks": _sql.as_int(r.get("tasks")),
            "sessions": _sql.as_int(r.get("sessions")),
        }
        for r in error_rows
    ]
    drift_cfg = _DriftSpec(
        database=db,
        baseline_days=45,
        recent_days=14,
        harness=harness,
        bucket=bucket,
        bucket_class=spec.bucket_class,
        include_all_classes=include_all_classes,
    )
    _, drift_alerts, stop_hook_side_channel = _multivariate_drift_scan(run, drift_cfg)
    return {
        "window_days": spec.days,
        "filters": {
            "harness": harness,
            "bucket": bucket,
            "bucket_class": spec.bucket_class,
            "include_all_classes": include_all_classes,
        },
        "overview": overview,
        "harnesses": harnesses,
        "top_buckets": top_buckets,
        "bucket_trends": bucket_trends,
        "top_error_categories": top_error_categories,
        "drift_alerts": drift_alerts,
        "stop_hook_side_channel": stop_hook_side_channel,
        "highlights": _summary_highlights(
            overview, bucket_trends, drift_alerts, stop_hook_side_channel
        ),
    }


def _drift_group_cols(by_effort: bool) -> tuple[str, str]:
    if by_effort:
        return ("model, harness, effort", "model, harness, effort")
    return ("model, harness, '' AS effort", "model, harness")


def _drift_filter_spec(cfg: _DriftSpec) -> _FilterSpec:
    return _FilterSpec(
        days=cfg.total_days,
        harness=cfg.harness,
        bucket=cfg.bucket,
        bucket_class=cfg.bucket_class,
        include_all_classes=cfg.include_all_classes,
        model=cfg.model,
        database=cfg.database,
    )


def _drift_task_strata_sql(cfg: _DriftSpec) -> str:
    select_cols, group_cols = _drift_group_cols(cfg.by_effort)
    where = _task_where(_drift_filter_spec(cfg), structural_clean=True) + " AND model != ''"
    return f"""
SELECT
    {select_cols},
    if(task_type = '', 'unlabelled', task_type) AS task_type,
    if(start_ts >= now() - INTERVAL {cfg.recent_days} DAY, 'recent', 'baseline') AS window,
    count() AS tasks,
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
    select_cols, group_cols = _drift_group_cols(cfg.by_effort)
    where = _task_where(_drift_filter_spec(cfg), structural_clean=True) + " AND model != ''"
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
        rn, rd = _sql.as_int(rec.get(n_key)), _sql.as_int(rec.get(den_key))
        bn, bd = _sql.as_int(base.get(n_key)), _sql.as_int(base.get(den_key))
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
            "recent_median": _sql.as_opt_float(rec.get(med_key)),
            "recent_den": _sql.as_int(rec.get(den_key)),
            "base_median": _sql.as_opt_float(base.get(med_key)),
            "base_den": _sql.as_int(base.get(den_key)),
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
        _sql.as_opt_float(rec_calls.get("ttft_p50")),
        _sql.as_opt_float(base_calls.get("ttft_p50")),
    )
    sections["operational"]["output_rate"] = _scalar_delta(
        _sql.as_opt_float(rec_calls.get("output_rate")),
        _sql.as_opt_float(base_calls.get("output_rate")),
    )
    sections["operational"]["call_error_rate"] = diagnose_stats.rate_comparison(
        _sql.as_int(rec_calls.get("failed_calls")),
        _sql.as_int(rec_calls.get("calls")),
        _sql.as_int(base_calls.get("failed_calls")),
        _sql.as_int(base_calls.get("calls")),
    )
    watch_signals: list[dict[str, Any]] = []
    for section, metric, n_key, den_key, adverse in _DRIFT_RATE_SPECS:
        strata, (rn, rd, bn, bd) = _build_rate_strata(by_task_type, n_key, den_key)
        comp = diagnose_stats.rate_comparison(rn, rd, bn, bd)
        mix = diagnose_stats.mix_adjusted_rate(strata)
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
        sections[section][metric] = diagnose_stats.mix_adjusted_median(strata)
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
            if r.get("window") == "baseline"
            and (val := _sql.as_opt_float(r.get(metric))) is not None
        ]
        rec_series = [
            (str(r["day"]), val)
            for r in rows
            if r.get("window") == "recent" and (val := _sql.as_opt_float(r.get(metric))) is not None
        ]
        mean, std = diagnose_stats.baseline_stats(base_vals)
        cusum = diagnose_stats.cusum_detect(rec_series, baseline_mean=mean, baseline_std=std)
        ewma = diagnose_stats.ewma_detect(rec_series, baseline_mean=mean, baseline_std=std)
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


@dataclass(frozen=True)
class _DriftHits:
    pca: list[dict[str, Any]]
    cusum: list[dict[str, Any]]
    ewma: list[dict[str, Any]]
    watch: list[dict[str, Any]]


def _drift_status(
    baseline_tasks: int,
    recent_tasks: int,
    hits: _DriftHits,
) -> tuple[str, list[dict[str, Any]]]:
    triggered = [*hits.pca, *hits.cusum, *hits.ewma, *hits.watch]
    if hits.pca:
        return ("multivariate_drift", triggered)
    if baseline_tasks < diagnose_stats.MIN_RATE_N or recent_tasks < diagnose_stats.MIN_RATE_N:
        return ("insufficient_data", [])
    if hits.cusum:
        return ("step_regression", triggered)
    if hits.ewma:
        return ("gradual_erosion", triggered)
    if hits.watch:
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


def _matching_pca_signals(
    key: tuple[str, str, str],
    mv_alerts: Sequence[Mapping[str, Any]],
    *,
    by_effort: bool,
) -> list[dict[str, Any]]:
    m_name, h_name, effort_val = key
    hits: list[dict[str, Any]] = []
    for alert in mv_alerts:
        if alert["model"] != m_name or alert["harness"] != h_name:
            continue
        if by_effort and alert["effort"] != effort_val:
            continue
        features = list(alert.get("dominant_features", ()))
        hits.append({
            "metric": ", ".join(features) or "multivariate",
            "detector": "pca_q_mewma",
            "effort": alert["effort"],
            "service_tier": alert["service_tier"],
            "dominant_features": features,
            "first_alert_index": alert["first_alert_index"],
        })
    return hits


def _build_drift_entry(
    key: tuple[str, str, str],
    index: _DriftIndex,
    mv_alerts: Sequence[Mapping[str, Any]],
    *,
    by_effort: bool,
) -> dict[str, Any]:
    m_name, h_name, effort_val = key
    by_type = index.cohorts[key]
    call_windows = index.calls_by_mh.get((m_name, h_name), {})
    base_tasks = sum(_sql.as_int(w.get("baseline", {}).get("tasks")) for w in by_type.values())
    rec_tasks = sum(_sql.as_int(w.get("recent", {}).get("tasks")) for w in by_type.values())
    metrics, watch_hits = _drift_metrics_bundle(by_type, call_windows)
    charts, cusum_hits, ewma_hits = _drift_control_charts(
        index.daily_tasks.get(key, []), index.daily_calls.get((m_name, h_name), [])
    )
    status, triggered = _drift_status(
        base_tasks,
        rec_tasks,
        _DriftHits(
            pca=_matching_pca_signals(key, mv_alerts, by_effort=by_effort),
            cusum=cusum_hits,
            ewma=ewma_hits,
            watch=watch_hits,
        ),
    )
    entry: dict[str, Any] = {
        "model": m_name,
        "harness": h_name,
        "status": status,
        "triggered_signals": triggered,
        "sample_counts": {
            "baseline_tasks": base_tasks,
            "recent_tasks": rec_tasks,
            "baseline_calls": _sql.as_int(call_windows.get("baseline", {}).get("calls")),
            "recent_calls": _sql.as_int(call_windows.get("recent", {}).get("calls")),
        },
        "metrics": metrics,
        "control_charts": charts,
    }
    if by_effort:
        entry["effort"] = effort_val
    return entry


def _drift_multivariate_tasks_sql(cfg: _DriftSpec) -> str:
    where = (
        _task_where(_drift_filter_spec(cfg), structural_clean=True)
        + " AND model != '' AND "
        + _spawned_child_sessions_exclusion()
    )
    cohort = "harness, model, effort, service_tier, drift_window"
    return f"""
SELECT
    harness,
    model,
    effort,
    service_tier,
    drift_window AS window,
    window_total,
    duration_seconds,
    model_steps,
    tool_calls,
    failed_tool_calls,
    reasoning_per_step,
    min_cache_rate,
    peak_input_tokens,
    cost_usd
FROM (
    SELECT
        *,
        count() OVER (PARTITION BY {cohort}) AS window_total
    FROM (
        SELECT
            harness,
            model,
            effort,
            service_tier,
            start_ts,
            task_id,
            if(start_ts >= now() - INTERVAL {cfg.recent_days} DAY, 'recent', 'baseline')
                AS drift_window,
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
    )
    ORDER BY start_ts DESC, task_id DESC
    LIMIT {_MULTIVARIATE_ROWS_PER_WINDOW} BY {cohort}
)
ORDER BY start_ts ASC, task_id ASC
FORMAT JSONEachRow
"""


def _drift_stop_hook_sql(cfg: _DriftSpec) -> str:
    return f"""
SELECT hook_window AS window, latency_ms
FROM (
    SELECT
        ts,
        if(ts >= now() - INTERVAL {cfg.recent_days} DAY, 'recent', 'baseline') AS hook_window,
        multiIf(
            mapContains(attrs_number, 'latency_ms'), attrs_number['latency_ms'],
            mapContains(attrs_number, 'duration_ms'), attrs_number['duration_ms'],
            toFloat64OrNull(attrs_string['latency_ms'])
        ) AS latency_ms
    FROM {cfg.database}.hook_rows
    WHERE ts >= now() - INTERVAL {cfg.total_days} DAY
        AND {_sql.harness_clause(cfg.harness, cfg.database)}
        AND NOT match(session_id, '{project_buckets.AUTOMATED_TEST_SESSION}')
        AND event_type = 'turn_stop'
        AND (
            mapContains(attrs_number, 'latency_ms')
            OR mapContains(attrs_number, 'duration_ms')
            OR mapContains(attrs_string, 'latency_ms')
        )
)
ORDER BY ts DESC
LIMIT {_STOP_HOOK_ROWS_PER_WINDOW} BY hook_window
FORMAT JSONEachRow
"""


def _feature_vector(row: Mapping[str, Any]) -> list[float] | None:
    vec: list[float] = []
    for name in _PCA_FEATURE_NAMES:
        val = _sql.as_opt_float(row.get(name))
        if val is None:
            return None
        vec.append(val)
    return vec


def _build_multivariate_drift(rows: Sequence[Mapping[str, Any]]) -> list[dict[str, Any]]:
    grouped: dict[tuple[str, str, str, str], dict[str, list[list[float]]]] = defaultdict(
        lambda: {"baseline": [], "recent": []}
    )
    totals: dict[tuple[str, str, str, str, str], int] = {}
    for row in rows:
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
        totals[*key, window] = _sql.as_int(row.get("window_total"))
    results: list[dict[str, Any]] = []
    for key in sorted(grouped):
        h_name, m_name, effort_val, tier_val = key
        base_vecs = grouped[key]["baseline"]
        obs_vecs = grouped[key]["recent"]
        baseline_total = max(len(base_vecs), totals.get((*key, "baseline"), 0))
        observed_total = max(len(obs_vecs), totals.get((*key, "recent"), 0))
        detection = diagnose_stats.pca_q_mewma_detect(base_vecs, obs_vecs, lam=0.25)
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
            "baseline_total": baseline_total,
            "observed_total": observed_total,
            "truncated": max(baseline_total, observed_total) > _MULTIVARIATE_ROWS_PER_WINDOW,
            "feature_names": list(_PCA_FEATURE_NAMES),
            "dominant_features": dom_names,
            **detection,
        })
    return results


def _multivariate_alerts(multivariate: Sequence[Mapping[str, Any]]) -> list[dict[str, Any]]:
    return [
        {
            "detector": "pca_q_mewma",
            "harness": str(entry["harness"]),
            "model": str(entry["model"]),
            "effort": str(entry["effort"]),
            "service_tier": str(entry["service_tier"]),
            "status": str(entry["status"]),
            "dominant_features": list(entry["dominant_features"]),
            "baseline_n": _sql.as_int(entry["baseline_n"]),
            "observed_n": _sql.as_int(entry["observed_n"]),
            "first_alert_index": entry["first_alert_index"],
        }
        for entry in multivariate
        if entry.get("triggered")
    ]


def _build_stop_hook_side_channel(rows: Sequence[Mapping[str, Any]]) -> dict[str, Any]:
    baseline_ms: list[float] = []
    observed_ms: list[float] = []
    for row in rows:
        latency = _sql.as_opt_float(row.get("latency_ms"))
        if latency is None:
            continue
        window = str(row.get("window", ""))
        if window == "baseline":
            baseline_ms.append(latency)
        elif window == "recent":
            observed_ms.append(latency)
    return diagnose_stats.stop_hook_side_channel(baseline_ms, observed_ms)


def _multivariate_drift_scan(
    run: facts.SqlRunner,
    cfg: _DriftSpec,
) -> tuple[list[dict[str, Any]], list[dict[str, Any]], dict[str, Any]]:
    mv_rows = _sql.query_rows(run, _drift_multivariate_tasks_sql(cfg))
    stop_hook_rows = _sql.query_rows(run, _drift_stop_hook_sql(cfg))
    multivariate = _build_multivariate_drift(mv_rows)
    return (
        multivariate,
        _multivariate_alerts(multivariate),
        _build_stop_hook_side_channel(stop_hook_rows),
    )


def drift(  # noqa: PLR0913
    run: facts.SqlRunner,
    *,
    model: str = "",
    harness: str = "",
    bucket: str = "",
    bucket_class: str = "",
    include_all_classes: bool = False,
    baseline_days: int = 60,
    recent_days: int = 14,
    by_effort: bool = False,
    database: str = facts.DATABASE,
) -> dict[str, Any]:
    """PCA Q + MEWMA and Stop-hook drift detector with mix-adjusted structural-clean breakdown."""
    cfg = _DriftSpec(
        database=_sql.validate_db(database),
        baseline_days=_sql.validate_positive("baseline_days", baseline_days),
        recent_days=_sql.validate_positive("recent_days", recent_days),
        model=model,
        harness=harness,
        bucket=bucket,
        bucket_class=_validate_bucket_class(bucket_class),
        include_all_classes=include_all_classes,
        by_effort=by_effort,
    )
    multivariate, alerts, stop_hook_side_channel = _multivariate_drift_scan(run, cfg)
    index = _index_drift_rows(
        _sql.query_rows(run, _drift_task_strata_sql(cfg)),
        _sql.query_rows(run, _drift_calls_sql(cfg)),
        _sql.query_rows(run, _drift_daily_tasks_sql(cfg)),
        _sql.query_rows(run, _drift_daily_calls_sql(cfg)),
    )
    models_out = [
        _build_drift_entry(key, index, alerts, by_effort=by_effort) for key in sorted(index.cohorts)
    ]
    return {
        "primary_detector": "pca_q_mewma",
        "windows": {"baseline_days": cfg.baseline_days, "recent_days": cfg.recent_days},
        "filters": {
            "model": model,
            "harness": harness,
            "bucket": bucket,
            "bucket_class": cfg.bucket_class,
            "include_all_classes": include_all_classes,
            "by_effort": by_effort,
        },
        "alerts": alerts,
        "multivariate_drift": multivariate,
        "stop_hook_side_channel": stop_hook_side_channel,
        "models": models_out,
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
