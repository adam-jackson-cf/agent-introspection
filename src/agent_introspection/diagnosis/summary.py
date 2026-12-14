from __future__ import annotations

import datetime as dt
from collections import defaultdict
from collections.abc import Mapping, Sequence
from typing import Any

from agent_introspection.diagnosis import _sql, theme_queries, theme_rollups, trends
from agent_introspection.diagnosis.drift import _multivariate_drift_scan, drift as drift
from agent_introspection.diagnosis.filters import (
    _bucket_class_clauses,
    _DriftSpec,
    _FilterSpec,
    _pct,
    _rollup_where,
    _tool_where,
    _validate_bucket_class,
)
from agent_introspection.diagnosis.session import SafetyPage as SafetyPage, session as session
from agent_introspection.facts import project_buckets, store as facts
from agent_introspection.foundation import stats as diagnose_stats

_TREND_STATE_ORDER: dict[str, int] = {
    "worsening_emerging": 0,
    "episodic_spike": 1,
    "persistent_flat": 2,
    "improving_partial": 3,
    "improving_resolved": 4,
    "insufficient_history": 5,
}
_TREND_LOOKBACK_DAYS = 56


def _distinct_sessions_expr(alias: str = "") -> str:
    return (
        f"toUInt64(uniqExactArray({alias}session_ids))"
        f" + toUInt64(sumIf({alias}sessions, empty({alias}session_ids)))"
    )


def _explicit_outcome_calls_expr(alias: str = "") -> str:
    return (
        f"sum(if({alias}explicit_outcome_calls > 0 OR {alias}policy_blocked_calls > 0, "
        f"{alias}explicit_outcome_calls, {alias}tool_calls))"
    )


def _resolve_explicit_calls(row: Mapping[str, Any]) -> int:
    explicit = _sql.as_int(row.get("explicit_outcome_calls"))
    if explicit > 0 or _sql.as_int(row.get("policy_blocked_calls")) > 0:
        return explicit
    return _sql.as_int(row.get("tool_calls"))


def _assistant_correction_exprs(alias: str = "") -> str:
    legacy = (
        f"sum(if({alias}v2_labelled_tasks > 0, "
        f"{alias}assistant_correction_next_tasks, {alias}corrected_next_tasks))"
    )
    num = (
        f"if(sum({alias}v2_followup_labelled_tasks) > 0, "
        f"sum({alias}v2_assistant_correction_next_tasks), {legacy})"
    )
    den = (
        f"if(sum({alias}v2_followup_labelled_tasks) > 0, "
        f"sum({alias}v2_followup_labelled_tasks), sum({alias}corrected_next_den))"
    )
    return f"    {num} AS assistant_corrected_n,\n    {den} AS assistant_corrected_den,"


def _summary_overview_sql(spec: _FilterSpec) -> str:
    return f"""
SELECT
    sum(r.tasks) AS tasks,
    {_distinct_sessions_expr("r.")} AS sessions,
    sum(r.structural_clean_tasks) AS structural_clean_tasks,
    sumIf(r.tasks, r.is_clean_interactive = 1) AS clean_interactive_tasks,
    sum(r.labelled_tasks) AS labelled_tasks,
    sum(r.corrected_next_tasks) AS corrected_n,
    sum(r.corrected_next_den) AS corrected_den,
{_assistant_correction_exprs("r.")}
    sum(r.frustrated_next_tasks) AS frustrated_n,
    sum(r.proactive_gap_next_tasks) AS proactive_gap_n,
    sum(r.proactive_gap_next_den) AS proactive_gap_den,
    sum(r.edited_source_tasks) AS edited_source_tasks,
    sum(r.verified_tasks) AS verified_tasks,
    sum(r.abandoned_red_verify_tasks) AS abandoned_red_verify_tasks,
    sum(r.ended_on_failed_tool_tasks) AS ended_on_failed_tool_tasks,
    sum(r.tool_calls) AS tool_calls,
    sum(r.policy_blocked_calls) AS policy_blocked_calls,
    {_explicit_outcome_calls_expr("r.")} AS explicit_outcome_calls,
    sum(r.failed_tool_calls) AS failed_tool_calls,
    sum(r.cache_cliff_tasks) AS cache_cliff_tasks,
    sum(r.errored_tasks) AS errored_tasks,
    sum(r.interrupted_tasks) AS interrupted_tasks,
    sum(if(r.interrupt_observed_tasks > 0, r.interrupt_observed_tasks,
        if(r.interrupted_tasks > 0, r.tasks, toUInt64(0)))) AS interrupt_observed_tasks,
    sum(r.steered_tasks) AS steered_tasks,
    sum(if(r.steer_observed_tasks > 0, r.steer_observed_tasks,
        if(r.steered_tasks > 0, r.tasks, toUInt64(0)))) AS steer_observed_tasks,
    sum(r.assistant_friction_next_tasks) AS assistant_friction_tasks,
    sum(r.env_friction_next_tasks) AS env_friction_tasks,
    sum(r.input_tokens) AS input_tokens,
    sum(r.output_tokens) AS output_tokens,
    sum(r.input_tokens) + sum(r.output_tokens) AS total_tokens,
    sum(r.subagent_tokens) AS subagent_tokens,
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
    r.harness AS harness,
    sum(r.tasks) AS tasks,
    {_distinct_sessions_expr("r.")} AS sessions,
    sum(r.edited_source_tasks) AS edited_source_tasks,
    sum(r.verified_tasks) AS verified_tasks,
    sum(r.tool_calls) AS tool_calls,
    sum(r.policy_blocked_calls) AS policy_blocked_calls,
    {_explicit_outcome_calls_expr("r.")} AS explicit_outcome_calls,
    sum(r.failed_tool_calls) AS failed_tool_calls,
    sum(r.corrected_next_tasks) AS corrected_n,
    sum(r.corrected_next_den) AS corrected_den,
{_assistant_correction_exprs("r.")}
    sum(r.input_tokens) + sum(r.output_tokens) AS total_tokens,
    sum(r.subagent_tokens) AS subagent_tokens,
    sum(r.cost_usd) AS cost_usd,
    sum(r.duration_seconds) AS total_duration_s,
    sum(r.failure_recovery_seconds) AS failure_recovery_s
FROM {spec.database}.daily_anchor_rollups AS r FINAL
WHERE {_rollup_where(spec, alias="r.")} AND r.harness != ''
GROUP BY harness
ORDER BY tasks DESC, harness ASC
FORMAT JSONEachRow
"""


def _summary_buckets_sql(spec: _FilterSpec) -> str:
    return f"""
SELECT
    r.project_bucket AS project_bucket,
    r.bucket_class AS bucket_class,
    sum(r.tasks) AS tasks,
    {_distinct_sessions_expr("r.")} AS sessions,
    sum(r.edited_source_tasks) AS edited_source_tasks,
    sum(r.verified_tasks) AS verified_tasks,
    sum(r.tool_calls) AS tool_calls,
    sum(r.policy_blocked_calls) AS policy_blocked_calls,
    {_explicit_outcome_calls_expr("r.")} AS explicit_outcome_calls,
    sum(r.failed_tool_calls) AS failed_tool_calls,
    sum(r.corrected_next_tasks) AS corrected_n,
    sum(r.corrected_next_den) AS corrected_den,
{_assistant_correction_exprs("r.")}
    sum(r.frustrated_next_tasks) AS frustrated_n,
    sum(r.input_tokens) + sum(r.output_tokens) AS total_tokens,
    sum(r.subagent_tokens) AS subagent_tokens,
    sum(r.cost_usd) AS cost_usd,
    sum(r.duration_seconds) AS total_duration_s,
    sum(r.failure_recovery_seconds) AS failure_recovery_s
FROM {spec.database}.daily_anchor_rollups AS r FINAL
WHERE {_rollup_where(spec, alias="r.")} AND r.project_bucket != ''
GROUP BY project_bucket, bucket_class
ORDER BY cost_usd DESC, tasks DESC, project_bucket ASC
LIMIT 25
FORMAT JSONEachRow
"""


def _summary_bucket_daily_sql(spec: _FilterSpec) -> str:
    trend_days = max(spec.days, _TREND_LOOKBACK_DAYS)
    return f"""
SELECT
    toString(r.date) AS day,
    r.project_bucket AS project_bucket,
    r.bucket_class AS bucket_class,
    sum(r.tasks) AS tasks,
    sum(r.abandoned_red_verify_tasks) AS abandoned_red_verify_tasks,
    sum(r.ignored_instruction_tasks) AS ignored_instruction_tasks,
    sum(r.corrected_next_tasks) AS corrected_next_tasks,
    sum(r.corrected_next_den) AS corrected_next_den,
    sum(r.assistant_correction_next_tasks) AS assistant_correction_next_tasks,
    sum(r.assistant_friction_next_tasks) AS assistant_friction_next_tasks,
    sum(r.v2_labelled_tasks) AS v2_labelled_tasks,
    sum(r.unclassified_correction_tasks) AS unclassified_correction_tasks,
    sum(r.v2_followup_labelled_tasks) AS v2_followup_labelled_tasks,
    sum(r.v2_assistant_correction_next_tasks) AS v2_assistant_correction_next_tasks,
    sum(r.tool_calls) AS tool_calls,
    sum(r.policy_blocked_calls) AS policy_blocked_calls,
    {_explicit_outcome_calls_expr("r.")} AS explicit_outcome_calls,
    sum(r.failed_tool_calls) AS failed_tool_calls,
    sum(r.errored_tasks) AS errored_tasks,
    sum(r.cache_cliff_tasks) AS cache_cliff_tasks,
    sum(r.delegated_tasks) AS delegated_tasks,
    sum(r.delegated_errored_tasks) AS delegated_errored_tasks,
    sum(r.input_tokens) AS input_tokens,
    sum(r.output_tokens) AS output_tokens,
    sum(r.errored_tokens) AS errored_tokens,
    sum(r.cost_usd) AS cost_usd,
    sum(r.errored_cost_usd) AS errored_cost_usd,
    sum(r.gate_bypass_tasks) AS gate_bypass_tasks,
    sum(r.gate_bypasses) AS gate_bypasses,
    sum(r.env_failure_tasks) AS env_failure_tasks,
    sum(r.subagent_tokens) AS subagent_tokens,
    sum(r.structural_clean_tokens) AS structural_clean_tokens,
    sum(r.verified_edit_tokens) AS verified_edit_tokens,
    sum(r.failure_recovery_tokens) AS failure_recovery_tokens,
    sum(r.duration_seconds) AS duration_seconds,
    sum(r.failure_recovery_seconds) AS failure_recovery_seconds
FROM {spec.database}.daily_anchor_rollups AS r FINAL
WHERE {_rollup_where(spec, days=trend_days, alias="r.")} AND r.project_bucket != ''
GROUP BY project_bucket, bucket_class, date
ORDER BY project_bucket ASC, date ASC
FORMAT JSONEachRow
"""


def _summary_overview(row: Mapping[str, Any]) -> dict[str, Any]:
    tasks = _sql.as_int(row.get("tasks"))
    labelled = _sql.as_int(row.get("labelled_tasks"))
    edited_source = _sql.as_int(row.get("edited_source_tasks"))
    verified = _sql.as_int(row.get("verified_tasks"))
    tool_calls = _sql.as_int(row.get("tool_calls"))
    explicit_calls = _resolve_explicit_calls(row)
    failed_tools = _sql.as_int(row.get("failed_tool_calls"))
    corr_den = _sql.as_int(row.get("corrected_den"))
    interrupted = _sql.as_int(row.get("interrupted_tasks"))
    steered = _sql.as_int(row.get("steered_tasks"))
    total_dur = _sql.as_float(row.get("total_duration_s"))
    recovery_s = _sql.as_float(row.get("failure_recovery_s"))
    input_tokens = _sql.as_int(row.get("input_tokens"))
    output_tokens = _sql.as_int(row.get("output_tokens"))
    return {
        "tasks": tasks,
        "sessions": _sql.as_int(row.get("sessions")),
        "structural_clean_tasks": _sql.as_int(row.get("structural_clean_tasks")),
        "clean_interactive_tasks": _sql.as_int(row.get("clean_interactive_tasks")),
        "labelled_tasks": labelled,
        "labelled_share_pct": _pct(labelled, tasks),
        "corrected_pct": _pct(_sql.as_int(row.get("corrected_n")), corr_den),
        "assistant_correction_pct": _pct(
            _sql.as_int(row.get("assistant_corrected_n")),
            _sql.as_int(row.get("assistant_corrected_den")),
        ),
        "frustrated_pct": _pct(_sql.as_int(row.get("frustrated_n")), corr_den or labelled),
        "proactive_gap_pct": _pct(
            _sql.as_int(row.get("proactive_gap_n")),
            _sql.as_int(row.get("proactive_gap_den")) or tasks,
        ),
        "edited_source_tasks": edited_source,
        "verified_edit_pct": _pct(verified, edited_source),
        "unverified_edit_pct": _pct(max(0, edited_source - verified), edited_source),
        "abandoned_red_verify_tasks": _sql.as_int(row.get("abandoned_red_verify_tasks")),
        "ended_on_failed_tool_tasks": _sql.as_int(row.get("ended_on_failed_tool_tasks")),
        "tool_calls": tool_calls,
        "explicit_outcome_calls": explicit_calls,
        "failed_tool_calls": failed_tools,
        "tool_failure_rate_pct": _pct(failed_tools, explicit_calls),
        "cache_cliff_pct": _pct(_sql.as_int(row.get("cache_cliff_tasks")), tasks),
        "errored_tasks": _sql.as_int(row.get("errored_tasks")),
        "interrupted_tasks": interrupted,
        "interrupted_pct": _pct(interrupted, _sql.as_int(row.get("interrupt_observed_tasks"))),
        "steered_tasks": steered,
        "steered_pct": _pct(steered, _sql.as_int(row.get("steer_observed_tasks"))),
        "assistant_friction_tasks": _sql.as_int(row.get("assistant_friction_tasks")),
        "environment_friction_tasks": _sql.as_int(row.get("env_friction_tasks")),
        "input_tokens": input_tokens,
        "output_tokens": output_tokens,
        "total_tokens": _sql.as_int(row.get("total_tokens")) or (input_tokens + output_tokens),
        "subagent_tokens": _sql.as_int(row.get("subagent_tokens")),
        "cost_usd": round(_sql.as_float(row.get("cost_usd")), 4),
        "subagent_cost_usd": round(_sql.as_float(row.get("subagent_cost_usd")), 4),
        "total_duration_s": round(total_dur, 2),
        "failure_recovery_s": round(recovery_s, 2),
        "failure_recovery_share_pct": _pct(recovery_s, total_dur),
    }


def _compute_bucket_trends(
    daily_rows: Sequence[Mapping[str, Any]],
    *,
    as_of: dt.date | None = None,
    window_mode: str = "calendar",
) -> tuple[dict[tuple[str, str], dict[str, Any]], list[dict[str, Any]]]:
    end_day = as_of or dt.datetime.now(dt.UTC).date()
    grouped: dict[tuple[str, str], list[dict[str, Any]]] = defaultdict(list)
    for row in daily_rows:
        bucket = str(row.get("project_bucket", ""))
        bclass = str(row.get("bucket_class", ""))
        day = str(row.get("day", ""))
        if not bucket or not day:
            continue
        explicit_calls = _resolve_explicit_calls(row)
        grouped[bucket, bclass].append({
            "date": day,
            "tasks": _sql.as_int(row.get("tasks")),
            "numerator": _sql.as_int(row.get("failed_tool_calls")),
            "denominator": explicit_calls,
        })
    by_key: dict[tuple[str, str], dict[str, Any]] = {}
    ordered_list: list[dict[str, Any]] = []
    for (bucket, bclass), points in grouped.items():
        gate = trends.classify_trend(
            points,
            metric_kind="rate",
            lower_is_better=True,
            window_mode=window_mode,
            as_of=end_day,
        )
        if _sql.as_int(gate["total_tasks"]) <= 0:
            continue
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
    explicit_calls = _resolve_explicit_calls(row)
    return {
        "harness": str(row["harness"]),
        "tasks": _sql.as_int(row.get("tasks")),
        "sessions": _sql.as_int(row.get("sessions")),
        "edited_source_tasks": edited,
        "verified_edit_pct": _pct(_sql.as_int(row.get("verified_tasks")), edited),
        "tool_failure_rate_pct": _pct(_sql.as_int(row.get("failed_tool_calls")), explicit_calls),
        "corrected_pct": _pct(
            _sql.as_int(row.get("corrected_n")), _sql.as_int(row.get("corrected_den"))
        ),
        "assistant_correction_pct": _pct(
            _sql.as_int(row.get("assistant_corrected_n")),
            _sql.as_int(row.get("assistant_corrected_den")),
        ),
        "total_tokens": _sql.as_int(row.get("total_tokens")),
        "subagent_tokens": _sql.as_int(row.get("subagent_tokens")),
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
    explicit_calls = _resolve_explicit_calls(row)
    corr_den = _sql.as_int(row.get("corrected_den"))
    trend = trends_by_key.get((bucket, bclass))
    return {
        "project_bucket": bucket,
        "bucket_class": bclass,
        "tasks": _sql.as_int(row.get("tasks")),
        "sessions": _sql.as_int(row.get("sessions")),
        "edited_source_tasks": edited,
        "verified_edit_pct": _pct(_sql.as_int(row.get("verified_tasks")), edited),
        "tool_failure_rate_pct": _pct(_sql.as_int(row.get("failed_tool_calls")), explicit_calls),
        "corrected_pct": _pct(_sql.as_int(row.get("corrected_n")), corr_den),
        "assistant_correction_pct": _pct(
            _sql.as_int(row.get("assistant_corrected_n")),
            _sql.as_int(row.get("assistant_corrected_den")),
        ),
        "frustrated_pct": _pct(_sql.as_int(row.get("frustrated_n")), corr_den),
        "total_tokens": _sql.as_int(row.get("total_tokens")),
        "subagent_tokens": _sql.as_int(row.get("subagent_tokens")),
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


def _summary_error_categories(
    run: facts.SqlRunner,
    db: str,
    spec: _FilterSpec,
) -> tuple[list[dict[str, Any]], dict[str, Any]]:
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
    partial = spec.days > facts.SNAPSHOT_DAYS
    extra: dict[str, Any] = (
        {"snapshot_horizon_days": facts.SNAPSHOT_DAYS, "partial_horizon": True} if partial else {}
    )
    categories = [
        {
            "error_category": str(r["error_category"]),
            "calls": _sql.as_int(r.get("calls")),
            "tasks": _sql.as_int(r.get("tasks")),
            "sessions": _sql.as_int(r.get("sessions")),
            **extra,
        }
        for r in error_rows
    ]
    horizon: dict[str, Any] = {
        "snapshot_horizon_days": facts.SNAPSHOT_DAYS,
        "requested_days": spec.days,
        "partial_horizon": partial,
    }
    if partial:
        horizon["note"] = (
            f"top_error_categories reads tool_calls_snapshot (last {facts.SNAPSHOT_DAYS} days); "
            f"counts are truncated to {facts.SNAPSHOT_DAYS}d for --days {spec.days}."
        )
    return categories, horizon


def _summary_cost_drag(
    daily_rows: Sequence[Mapping[str, Any]],
    spec: _FilterSpec,
    as_of: dt.date | None,
) -> list[dict[str, Any]]:
    end_day = as_of or dt.datetime.now(dt.UTC).date()
    start_iso = (end_day - dt.timedelta(days=max(1, spec.days) - 1)).isoformat()
    end_iso = end_day.isoformat()
    by_bucket: dict[str, dict[str, float]] = defaultdict(lambda: defaultdict(float))
    for row in daily_rows:
        day = str(row.get("day") or "")[:10]
        bname = str(row.get("project_bucket") or "")
        if not (len(day) == 10 and start_iso <= day <= end_iso and bname):
            continue
        acc = by_bucket[bname]
        acc["tasks"] += _sql.as_int(row.get("tasks"))
        acc["total_tokens"] += _sql.as_int(row.get("input_tokens")) + _sql.as_int(
            row.get("output_tokens")
        )
        acc["errored_tokens"] += _sql.as_int(row.get("errored_tokens"))
        acc["subagent_tokens"] += _sql.as_int(row.get("subagent_tokens"))
        acc["failure_recovery_tokens"] += _sql.as_float(row.get("failure_recovery_tokens"))
        acc["duration_seconds"] += _sql.as_float(row.get("duration_seconds"))
        acc["failure_recovery_seconds"] += _sql.as_float(row.get("failure_recovery_seconds"))
    return [
        {
            "project_bucket": bname,
            "tasks": round(acc["tasks"]),
            "total_tokens": round(acc["total_tokens"]),
            "errored_tokens": round(acc["errored_tokens"]),
            "errored_token_share_pct": _pct(acc["errored_tokens"], acc["total_tokens"]),
            "subagent_tokens": round(acc["subagent_tokens"]),
            "subagent_token_share_pct": _pct(acc["subagent_tokens"], acc["total_tokens"]),
            "recovery_tokens": round(acc["failure_recovery_tokens"]),
            "recovery_time_share_pct": _pct(
                acc["failure_recovery_seconds"], acc["duration_seconds"]
            ),
        }
        for bname, acc in sorted(by_bucket.items(), key=lambda kv: (-kv[1]["total_tokens"], kv[0]))[
            :25
        ]
    ]


def _summary_cost_snapshot_breakdowns(
    run: facts.SqlRunner,
    spec: _FilterSpec,
) -> tuple[dict[str, Any], list[dict[str, Any]]]:
    where = " AND ".join([
        f"d.start_ts >= now() - INTERVAL {spec.days} DAY",
        _sql.harness_clause(spec.harness, spec.database, "d."),
        f"NOT match(d.session_id, '{project_buckets.AUTOMATED_TEST_SESSION}')",
        "d.is_subagent = 0",
        *_bucket_class_clauses(spec, alias="d.", require_clean_interactive=True),
    ])
    drivers: dict[str, Any] = {}
    work_types: list[dict[str, Any]] = []
    try:
        driver_rows = _sql.query_rows(
            run,
            f"""
SELECT
    count() AS tasks,
    toUInt64(sum(d.input_tokens + d.output_tokens)) AS total_tokens,
    toUInt64(sumIf(d.input_tokens + d.output_tokens, d.cache_cliff = 1)) AS cliff_tokens,
    toUInt64(sumIf(d.input_tokens + d.output_tokens, d.compaction_count > 0)) AS compaction_tokens,
    toUInt64(sumIf(d.input_tokens + d.output_tokens, coalesce(d.corrected_next, 0) = 1))
        AS correction_tokens,
    toUInt64(sumIf(d.input_tokens + d.output_tokens, d.errored = 1)) AS errored_tokens,
    toUInt64(sum(d.failure_recovery_tokens)) AS recovery_tokens,
    toUInt64(sum(d.subagent_tokens)) AS subagent_tokens,
    toUInt64(sumIf(d.input_tokens + d.output_tokens, d.verify_calls > 0)) AS verification_tokens
FROM {spec.database}.task_diagnostics_snapshot AS d
WHERE {where}
FORMAT JSONEachRow
""",
        )
        if driver_rows and "cliff_tokens" in driver_rows[0]:
            r0 = driver_rows[0]
            tot = _sql.as_int(r0.get("total_tokens"))
            drivers = {
                "tasks": _sql.as_int(r0.get("tasks")),
                "total_tokens": tot,
                "cliff_tokens": _sql.as_int(r0.get("cliff_tokens")),
                "cliff_share_pct": _pct(_sql.as_int(r0.get("cliff_tokens")), tot),
                "compaction_tokens": _sql.as_int(r0.get("compaction_tokens")),
                "compaction_share_pct": _pct(_sql.as_int(r0.get("compaction_tokens")), tot),
                "correction_tokens": _sql.as_int(r0.get("correction_tokens")),
                "correction_share_pct": _pct(_sql.as_int(r0.get("correction_tokens")), tot),
                "errored_tokens": _sql.as_int(r0.get("errored_tokens")),
                "errored_share_pct": _pct(_sql.as_int(r0.get("errored_tokens")), tot),
                "recovery_tokens": _sql.as_int(r0.get("recovery_tokens")),
                "recovery_share_pct": _pct(_sql.as_int(r0.get("recovery_tokens")), tot),
                "subagent_tokens": _sql.as_int(r0.get("subagent_tokens")),
                "subagent_share_pct": _pct(_sql.as_int(r0.get("subagent_tokens")), tot),
                "verification_tokens": _sql.as_int(r0.get("verification_tokens")),
                "verification_share_pct": _pct(_sql.as_int(r0.get("verification_tokens")), tot),
            }
        wt_rows = _sql.query_rows(
            run,
            f"""
SELECT
    if(d.task_type != '', toString(d.task_type), 'unlabelled') AS task_type,
    count() AS tasks,
    toUInt64(sum(d.input_tokens + d.output_tokens)) AS total_tokens
FROM {spec.database}.task_diagnostics_snapshot AS d
WHERE {where}
GROUP BY task_type
ORDER BY total_tokens DESC, task_type ASC
LIMIT 20
FORMAT JSONEachRow
""",
        )
        valid_wt = [r for r in wt_rows if "task_type" in r]
        wt_total = sum(_sql.as_int(r.get("total_tokens")) for r in valid_wt)
        work_types = [
            {
                "task_type": str(r.get("task_type") or "unlabelled"),
                "tasks": _sql.as_int(r.get("tasks")),
                "total_tokens": _sql.as_int(r.get("total_tokens")),
                "token_share_pct": _pct(_sql.as_int(r.get("total_tokens")), wt_total),
            }
            for r in valid_wt
        ]
    except (facts.FactsError, OSError, RuntimeError):
        pass
    return drivers, work_types


def _summary_safety_daily(
    run: facts.SqlRunner,
    spec: _FilterSpec,
    *,
    window_mode: str,
) -> tuple[list[dict[str, Any]], bool, list[dict[str, str]]]:
    hygiene = (
        "clean_interactive"
        if (
            spec.bucket != "unattributed"
            and not spec.include_all_classes
            and not spec.include_unattributed
            and spec.bucket_class in (None, "", "code_generation", "prose_generation")
        )
        else ""
    )
    tspec = theme_queries._ThemeFilterSpec(
        days=max(spec.days, _TREND_LOOKBACK_DAYS),
        database=spec.database,
        harness=spec.harness,
        hygiene=hygiene,
        bucket_class=spec.bucket_class,
        include_unattributed=spec.include_unattributed,
    )
    by_bucket, caveats = theme_queries._theme_safety_daily(
        run,
        tspec,
        spec.bucket,
        lookback_days=max(spec.days, _TREND_LOOKBACK_DAYS),
        unbounded_lookback=(window_mode == "active_days"),
    )
    available = not any(c.get("code") == "safety_daily_unavailable" for c in caveats)
    rows = [row for bucket_rows in by_bucket.values() for row in bucket_rows]
    return rows, available, caveats


def _collect_summary_sections(
    run: facts.SqlRunner,
    spec: _FilterSpec,
    norm_mode: str,
    as_of: dt.date | None,
) -> dict[str, Any]:
    overview_rows = _sql.query_rows(run, _summary_overview_sql(spec))
    overview = _summary_overview(overview_rows[0] if overview_rows else {})
    harnesses = [_format_harness_row(r) for r in _sql.query_rows(run, _summary_harnesses_sql(spec))]
    daily_rows = _sql.query_rows(run, _summary_bucket_daily_sql(spec))
    trends_by_key, bucket_trends = _compute_bucket_trends(
        daily_rows, as_of=as_of, window_mode=norm_mode
    )
    top_buckets = [
        _format_bucket_row(r, trends_by_key)
        for r in _sql.query_rows(run, _summary_buckets_sql(spec))
    ]
    top_err, top_err_horizon = _summary_error_categories(run, spec.database, spec)
    safety_rows, safety_avail, safety_caveats = _summary_safety_daily(
        run, spec, window_mode=norm_mode
    )
    drivers, work_types = _summary_cost_snapshot_breakdowns(run, spec)
    return {
        "overview": overview,
        "harnesses": harnesses,
        "top_buckets": top_buckets,
        "bucket_trends": bucket_trends,
        "theme_health": theme_rollups.compute_portfolio_theme_health(
            daily_rows,
            safety_daily_rows=safety_rows,
            safety_daily_available=safety_avail,
            safety_daily_caveats=safety_caveats,
            pocket_days=trends.DEFAULT_RECENT_DAYS,
            window_mode=norm_mode,
            as_of=as_of,
        ),
        "cost_drivers": drivers,
        "cost_drag": _summary_cost_drag(daily_rows, spec, as_of),
        "cost_by_work_type": work_types,
        "top_error_categories": top_err,
        "top_error_categories_horizon": top_err_horizon,
    }


def summary(  # ruff: ignore[too-many-parameters]
    run: facts.SqlRunner,
    *,
    days: int = 30,
    harness: str = "",
    bucket: str = "",
    bucket_class: str = "",
    include_unattributed: bool = False,
    include_all_classes: bool = False,
    window_mode: str = "calendar",
    as_of: dt.date | None = None,
    database: str = facts.DATABASE,
) -> dict[str, Any]:
    """Rollup-backed diagnostic summary with AE-19 bucket trends and PCA Q + MEWMA drift alerts."""
    db = _sql.validate_db(database)
    norm_mode = "active_days" if window_mode == "active" else window_mode
    if norm_mode not in {"calendar", "active_days"}:
        raise ValueError("window_mode must be 'calendar' or 'active_days'")
    spec = _FilterSpec(
        days=_sql.validate_positive("days", days),
        harness=harness,
        bucket=bucket,
        bucket_class=_validate_bucket_class(
            bucket_class, include_unattributed=include_unattributed
        ),
        include_unattributed=include_unattributed,
        include_all_classes=include_all_classes,
        database=db,
    )
    sections = _collect_summary_sections(run, spec, norm_mode, as_of)
    _, drift_alerts, stop_hook_side_channel = _multivariate_drift_scan(
        run,
        _DriftSpec(
            database=db,
            baseline_days=45,
            recent_days=14,
            harness=harness,
            bucket=bucket,
            bucket_class=spec.bucket_class,
            include_unattributed=include_unattributed,
            include_all_classes=include_all_classes,
        ),
    )
    return {
        "window_days": spec.days,
        "window_mode": norm_mode,
        "filters": {
            "harness": harness,
            "bucket": bucket,
            "bucket_class": spec.bucket_class,
            "include_unattributed": include_unattributed,
            "include_all_classes": include_all_classes,
            "window_mode": norm_mode,
        },
        **sections,
        "drift_alerts": drift_alerts,
        "stop_hook_side_channel": stop_hook_side_channel,
        "highlights": _summary_highlights(
            sections["overview"], sections["bucket_trends"], drift_alerts, stop_hook_side_channel
        ),
    }
