"""Stage 2 ClickHouse-to-ThemePacket runner (TH-01..TH-12 with AE-19 trend gating)."""

from __future__ import annotations

import datetime as dt
import math
from collections import Counter, defaultdict
from collections.abc import Mapping, Sequence
from dataclasses import dataclass, field
from pathlib import PurePosixPath
from typing import Any

from agent_introspection import diagnose_stats, error_clustering, facts, project_buckets
from agent_introspection.analysis import _sql, jev_actions, themes

_THEME_TASK_PAGE_ROWS = 50_000
_OUTPUT_TRUNCATION_CHARS = 2086
_MAX_JEV_CANDIDATES = jev_actions.DEFAULT_MAX_SLICE_ITEMS
_MIN_REGIME_SHARE = 0.60
_DRIFT_FEATURE_NAMES: tuple[str, ...] = (
    "mean_duration_seconds",
    "mean_tool_calls",
    "tool_failure_rate",
    "errored_rate",
    "mean_cost_usd",
    "mean_peak_input_tokens",
    "mean_min_cache_rate",
)
_BLOCKED_DECISIONS = frozenset({"block", "blocked", "deny", "denied", "reject", "rejected"})
_NOOP_DECISIONS = frozenset({"allow", "allowed", "pass", "passed", "ok", "noop", "unknown", ""})
_CANCELLED_DECISIONS = frozenset({"cancel", "cancelled", "canceled"})


_HYGIENE_COLUMNS: dict[str, str] = {
    "structural_clean": "is_structural_clean = 1",
    "clean_only": "is_clean_interactive = 1",
    "clean_interactive": "is_clean_interactive = 1",
}


@dataclass(frozen=True)
class _ThemeFilterSpec:
    days: int
    database: str = facts.DATABASE
    harness: str = ""
    since: str | None = None
    until: str | None = None
    hygiene: str = ""


def _harness_clause(spec: _ThemeFilterSpec, alias: str = "") -> str:
    return _sql.harness_clause(spec.harness, spec.database, alias)


def _time_clauses(spec: _ThemeFilterSpec, ts_col: str) -> list[str]:
    if spec.since or spec.until:
        clauses: list[str] = []
        if spec.since:
            lit = facts.sql_string(spec.since)
            clauses.append(f"{ts_col} >= parseDateTime64BestEffort({lit}, 6, 'UTC')")
        if spec.until:
            lit = facts.sql_string(spec.until)
            clauses.append(f"{ts_col} <= parseDateTime64BestEffort({lit}, 6, 'UTC')")
            if not spec.since:
                clauses.append(
                    f"{ts_col} >= parseDateTime64BestEffort({lit}, 6, 'UTC')"
                    f" - INTERVAL {spec.days} DAY"
                )
        return clauses
    return [f"{ts_col} >= now() - INTERVAL {spec.days} DAY"]


def _hygiene_clause(spec: _ThemeFilterSpec) -> str:
    if not spec.hygiene:
        return ""
    clause = _HYGIENE_COLUMNS.get(spec.hygiene)
    if clause is None:
        raise ValueError(f"unknown hygiene mode: {spec.hygiene!r}")
    return clause


def _task_where(spec: _ThemeFilterSpec) -> str:
    clauses = [
        *_time_clauses(spec, "start_ts"),
        _harness_clause(spec),
        f"NOT match(session_id, '{project_buckets.AUTOMATED_TEST_SESSION}')",
        _sql.eval_sessions_exclusion(spec.database),
    ]
    if hygiene := _hygiene_clause(spec):
        clauses.append(hygiene)
    return " AND ".join(clauses)


def _filtered_task_members(spec: _ThemeFilterSpec, bucket: str, columns: str) -> str:
    task_where = _task_where(spec)
    if bucket:
        task_where += f" AND project_bucket = {facts.sql_string(bucket)}"
    return (
        f"SELECT DISTINCT {columns} FROM {spec.database}.task_diagnostics_snapshot "
        f"WHERE {task_where}"
    )


def _tool_where(spec: _ThemeFilterSpec, bucket: str = "", alias: str = "") -> str:
    clauses = [
        *_time_clauses(spec, f"{alias}ts"),
        _harness_clause(spec, alias),
        f"NOT match({alias}session_id, '{project_buckets.AUTOMATED_TEST_SESSION}')",
        f"NOT match({alias}workdir, '{project_buckets.EVALUATION_PATH}')",
    ]
    if _hygiene_clause(spec):
        members = _filtered_task_members(spec, bucket, "harness, task_id")
        clauses.append(f"({alias}harness, {alias}task_id) IN ({members})")
    return " AND ".join(clauses)


def _theme_tasks_sql(
    spec: _ThemeFilterSpec, bucket: str, page_rows: int, after: Sequence[str] = ()
) -> str:
    where = _task_where(spec)
    if bucket:
        where += f" AND project_bucket = {facts.sql_string(bucket)}"
    where += _sql.cursor_clause("toString(start_ts), task_id, harness, session_id", after)
    return f"""
SELECT
    harness,
    session_id,
    task_id,
    start_ts,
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
    is_subagent,
    is_structural_clean,
    is_clean_interactive,
    behavioral_regime,
    outcome_state
FROM {spec.database}.task_diagnostics_snapshot
WHERE {where}
ORDER BY start_ts ASC, task_id ASC, harness ASC, session_id ASC
LIMIT {page_rows}
FORMAT JSONEachRow
"""


_THEME_TASK_CURSOR_KEYS: tuple[str, ...] = ("start_ts", "task_id", "harness", "session_id")


def _theme_task_rows(
    run: facts.SqlRunner,
    spec: _ThemeFilterSpec,
    bucket: str,
    page_rows: int = _THEME_TASK_PAGE_ROWS,
) -> list[dict[str, Any]]:
    return _sql.paged_rows(
        run,
        lambda after: _theme_tasks_sql(spec, bucket, page_rows, after),
        _THEME_TASK_CURSOR_KEYS,
        page_rows=page_rows,
    )


def _theme_tools_sql(spec: _ThemeFilterSpec, bucket: str) -> str:
    where = _tool_where(spec, bucket)
    if bucket:
        where += f" AND project_bucket = {facts.sql_string(bucket)}"
    return f"""
SELECT
    project_bucket,
    outcome,
    error_category,
    count() AS calls
FROM {spec.database}.tool_calls_snapshot
WHERE {where}
GROUP BY project_bucket, outcome, error_category
FORMAT JSONEachRow
"""


def _theme_task_tool_outcomes_sql(spec: _ThemeFilterSpec, bucket: str = "") -> str:
    categories = ", ".join(map(facts.sql_string, themes.ENV_FAILURE_CATEGORIES))
    where = _tool_where(spec, bucket)
    if bucket:
        where += f" AND project_bucket = {facts.sql_string(bucket)}"
    return f"""
SELECT
    harness,
    task_id,
    countIf(outcome = 'failed' AND error_category IN ({categories})) AS env_failure_calls,
    countIf(outcome = 'unknown') AS unknown_outcome_calls
FROM {spec.database}.tool_calls_snapshot
WHERE {where}
    AND task_id != ''
    AND outcome IN ('failed', 'unknown')
GROUP BY harness, task_id
FORMAT JSONEachRow
"""


def _attach_task_tool_outcomes(
    run: facts.SqlRunner,
    spec: _ThemeFilterSpec,
    rows: list[dict[str, Any]],
    bucket: str = "",
) -> list[dict[str, Any]]:
    outcomes = {
        (str(row.get("harness") or ""), str(row.get("task_id") or "")): (
            _sql.as_int(row.get("env_failure_calls")),
            _sql.as_int(row.get("unknown_outcome_calls")),
        )
        for row in _sql.query_rows(run, _theme_task_tool_outcomes_sql(spec, bucket))
    }
    for row in rows:
        key = (str(row.get("harness") or ""), str(row.get("task_id") or ""))
        row["env_failure_calls"], row["unknown_outcome_calls"] = outcomes.get(key, (0, 0))
    return rows


def _theme_error_clusters_sql(spec: _ThemeFilterSpec, bucket: str) -> str:
    where = _tool_where(spec, bucket, alias="tc.")
    if bucket:
        where += f" AND tc.project_bucket = {facts.sql_string(bucket)}"
    return f"""
SELECT
    if(tc.project_bucket != '', toString(tc.project_bucket), 'unattributed') AS project_bucket,
    tc.failure_signature AS failure_signature,
    tc.command_head AS command_head,
    tc.error_category AS error_category,
    tc.harness AS harness,
    toUInt64(count()) AS calls
FROM {spec.database}.tool_calls_snapshot AS tc
WHERE {where}
    AND tc.outcome IN ('failed', 'policy_blocked')
    AND tc.failure_signature != ''
GROUP BY project_bucket, failure_signature, command_head, error_category, harness
FORMAT JSONEachRow
"""


def _theme_error_clusters(
    run: facts.SqlRunner,
    spec: _ThemeFilterSpec,
    bucket: str,
) -> dict[str, list[dict[str, Any]]]:
    try:
        rows = _sql.query_rows(run, _theme_error_clusters_sql(spec, bucket))
    except (facts.FactsError, OSError, RuntimeError):
        return {}
    by_bucket: dict[str, list[error_clustering.ErrorRecord]] = defaultdict(list)
    for row in rows:
        sig = str(row.get("failure_signature") or "").strip()
        if not sig:
            continue
        name = str(row.get("project_bucket") or "unattributed")
        by_bucket[name].append(
            error_clustering.ErrorRecord(
                signature=sig,
                count=max(1, _sql.as_int(row.get("calls"), 1)),
                command_head=str(row.get("command_head") or ""),
                error_category=str(row.get("error_category") or "other_error"),
                harness=str(row.get("harness") or ""),
                project_bucket=name,
            )
        )
    clustered: dict[str, list[dict[str, Any]]] = {}
    for name, records in by_bucket.items():
        summary = error_clustering.summarize_error_clusters(
            records,
            min_cluster_count=error_clustering.DEFAULT_MIN_CLUSTER_COUNT,
            max_clusters=10,
        )
        entries = [
            {
                "cluster_id": str(c.get("cluster_id", "")),
                "count": _sql.as_int(c.get("total_count")),
                "representative": str(c.get("exemplar") or c.get("normalized_pattern") or ""),
            }
            for c in summary.get("clusters", ())
        ]
        if entries:
            clustered[name] = entries
    return clustered


def _theme_sidecar_judges_sql(spec: _ThemeFilterSpec, bucket: str) -> str:
    bucket_expr = "if(sb.project_bucket != '', toString(sb.project_bucket), 'unattributed')"
    clauses = [
        *_time_clauses(spec, "sj.ts"),
        _harness_clause(spec, "sj."),
        f"NOT match(sj.session_id, '{project_buckets.AUTOMATED_TEST_SESSION}')",
        _sql.eval_sessions_exclusion(spec.database, "sj."),
    ]
    if bucket:
        clauses.append(f"{bucket_expr} = {facts.sql_string(bucket)}")
    if _hygiene_clause(spec):
        members = _filtered_task_members(spec, bucket, "harness, session_id")
        clauses.append(f"(sj.harness, sj.session_id) IN ({members})")
    where = " AND ".join(clauses)
    return f"""
SELECT
    {bucket_expr} AS project_bucket,
    sj.judge_kind AS judge_name,
    count() AS calls,
    sum(sj.duration_seconds) AS seconds,
    sum(sj.cost_usd) AS cost_usd,
    sum(sj.non_noop_fired) AS fire_count
FROM {spec.database}.sidecar_judges AS sj
LEFT JOIN {spec.database}.session_buckets AS sb
    ON sb.session_id = sj.session_id
WHERE {where}
GROUP BY project_bucket, judge_name
FORMAT JSONEachRow
"""


def _observation_date(as_of: dt.date | str | None, until: str | None) -> dt.date:
    if isinstance(as_of, dt.datetime):
        return as_of.astimezone(dt.UTC).date() if as_of.tzinfo is not None else as_of.date()
    if isinstance(as_of, dt.date):
        return as_of
    if isinstance(as_of, str) and as_of.strip():
        text = as_of.strip()
        try:
            return dt.date.fromisoformat(text)
        except ValueError:
            epoch = themes.parse_iso_utc(text)
            if epoch is None:
                raise ValueError(f"invalid as_of date: {as_of!r}") from None
            return dt.datetime.fromtimestamp(epoch, dt.UTC).date()
    if not until:
        return dt.datetime.now(dt.UTC).date()
    epoch = themes.parse_iso_utc(until)
    if epoch is None:
        raise ValueError(f"invalid until timestamp: {until!r}")
    return dt.datetime.fromtimestamp(epoch, dt.UTC).date()


def _theme_sidecar_judges(
    run: facts.SqlRunner,
    spec: _ThemeFilterSpec,
    bucket: str,
) -> tuple[dict[str, list[dict[str, Any]]], list[dict[str, str]]]:
    sql = _theme_sidecar_judges_sql(spec, bucket)
    try:
        rows = _sql.query_rows(run, sql)
    except (facts.FactsError, OSError, RuntimeError) as exc:
        caveat = {
            "code": "sidecar_judges_unavailable",
            "severity": "warning",
            "message": themes.sanitize_text(f"Sidecar judge query failed: {exc}"),
        }
        return {}, [caveat]
    by_bucket: dict[str, list[dict[str, Any]]] = defaultdict(list)
    for row in rows:
        name = str(row.get("project_bucket") or "unattributed")
        by_bucket[name].append(row)
    return by_bucket, []


def _audit_tool_completeness(
    run: facts.SqlRunner,
    spec: _ThemeFilterSpec,
    bucket: str,
    by_bucket: dict[str, dict[str, Any]],
) -> None:
    where = _tool_where(spec, bucket, alias="tc.")
    if bucket:
        where += f" AND tc.project_bucket = {facts.sql_string(bucket)}"
    sql = f"""
SELECT
    if(tc.project_bucket != '', toString(tc.project_bucket), 'unattributed') AS project_bucket,
    count() AS tool_call_rows,
    countIf(tc.host_name != '') AS host_name_filled_rows,
    countIf(tc.output_length IS NULL) AS output_length_null_rows,
    countIf(
        tc.output_length IS NOT NULL AND tc.output_length >= {_OUTPUT_TRUNCATION_CHARS}
    ) AS output_length_truncated_rows
FROM {spec.database}.tool_calls_snapshot AS tc
WHERE {where}
GROUP BY project_bucket
FORMAT JSONEachRow
"""
    try:
        rows = _sql.query_rows(run, sql)
    except (facts.FactsError, OSError, RuntimeError):
        return
    for row in rows:
        if "tool_call_rows" not in row:
            continue
        total = _sql.as_int(row.get("tool_call_rows"))
        if total <= 0:
            continue
        filled = _sql.as_int(row.get("host_name_filled_rows"))
        nulls = _sql.as_int(row.get("output_length_null_rows"))
        truncated = _sql.as_int(row.get("output_length_truncated_rows"))
        non_null = total - nulls
        name = str(row.get("project_bucket") or "unattributed")
        entry = by_bucket.setdefault(name, {})
        entry["host_name_fill_rate"] = round(filled / total, 4)
        entry["output_length_null_rate"] = round(nulls / total, 4)
        entry["output_length_truncation_rate"] = (
            round(truncated / non_null, 4) if non_null > 0 else None
        )


def _audit_hook_otel_parity(
    run: facts.SqlRunner,
    spec: _ThemeFilterSpec,
    bucket: str,
    by_bucket: dict[str, dict[str, Any]],
) -> None:
    task_where = _task_where(spec)
    if bucket:
        task_where += f" AND project_bucket = {facts.sql_string(bucket)}"
    hook_clauses = [
        *_time_clauses(spec, "hr.ts"),
        _harness_clause(spec, "hr."),
        f"NOT match(hr.session_id, '{project_buckets.AUTOMATED_TEST_SESSION}')",
        "hr.session_id != ''",
    ]
    bucket_expr = "if(sb.project_bucket != '', toString(sb.project_bucket), 'unattributed')"
    if bucket:
        hook_clauses.append(f"{bucket_expr} = {facts.sql_string(bucket)}")
    hook_where = " AND ".join(hook_clauses)
    sql = f"""
WITH
    otel AS (
        SELECT DISTINCT
            if(project_bucket != '', toString(project_bucket), 'unattributed') AS project_bucket,
            harness,
            session_id
        FROM {spec.database}.task_diagnostics_snapshot
        WHERE {task_where} AND session_id != ''
    ),
    hooks AS (
        SELECT DISTINCT
            {bucket_expr} AS project_bucket,
            hr.harness AS harness,
            hr.session_id AS session_id
        FROM {spec.database}.hook_rows AS hr
        LEFT JOIN {spec.database}.session_buckets AS sb
            ON sb.session_id = hr.session_id
        WHERE {hook_where}
    ),
    combined AS (
        SELECT
            coalesce(
                nullIf(o.project_bucket, ''),
                nullIf(h.project_bucket, ''),
                'unattributed'
            ) AS project_bucket,
            toUInt8(o.session_id != '') AS has_otel,
            toUInt8(h.session_id != '') AS has_hook
        FROM otel AS o
        FULL OUTER JOIN hooks AS h
            ON o.harness = h.harness AND o.session_id = h.session_id
    )
SELECT
    project_bucket,
    countIf(has_hook = 1) AS hook_sessions,
    countIf(has_otel = 1) AS otel_sessions,
    countIf(has_hook = 1 AND has_otel = 1) AS hook_otel_matched_sessions
FROM combined
GROUP BY project_bucket
FORMAT JSONEachRow
"""
    try:
        rows = _sql.query_rows(run, sql)
    except (facts.FactsError, OSError, RuntimeError):
        return
    for row in rows:
        if "hook_sessions" not in row or "otel_sessions" not in row:
            continue
        hook_n = _sql.as_int(row.get("hook_sessions"))
        otel_n = _sql.as_int(row.get("otel_sessions"))
        matched = _sql.as_int(row.get("hook_otel_matched_sessions"))
        union_n = hook_n + otel_n - matched
        name = str(row.get("project_bucket") or "unattributed")
        entry = by_bucket.setdefault(name, {})
        entry["hook_sessions"] = hook_n
        entry["otel_sessions"] = otel_n
        entry["hook_otel_matched_sessions"] = matched
        entry["hook_otel_parity_rate"] = round(matched / union_n, 4) if union_n > 0 else None


def _theme_telemetry_audit(
    run: facts.SqlRunner,
    spec: _ThemeFilterSpec,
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
    by_bucket: dict[str, dict[str, Any]] = {}
    try:
        rows = _sql.query_rows(run, sql)
    except (facts.FactsError, OSError, RuntimeError):
        rows = []
    for row in rows:
        if "v2_labelled_tasks" not in row:
            continue
        name = str(row.get("project_bucket") or "unattributed")
        by_bucket[name] = dict(row)
    _audit_tool_completeness(run, spec, bucket, by_bucket)
    _audit_hook_otel_parity(run, spec, bucket, by_bucket)
    return by_bucket


def _probe_runs_sql(spec: _ThemeFilterSpec, recent_days: int) -> str:
    clauses = [*_time_clauses(spec, "ts"), _harness_clause(spec)]
    if spec.until:
        lit = facts.sql_string(spec.until)
        recent_cond = (
            f"ts >= parseDateTime64BestEffort({lit}, 6, 'UTC') - INTERVAL {recent_days} DAY"
        )
    else:
        recent_cond = f"ts >= now64(3) - INTERVAL {recent_days} DAY"
    baseline_cond = f"NOT ({recent_cond})"
    where = " AND ".join(clauses)
    return f"""
SELECT
    harness,
    model,
    effort,
    probe_id,
    count() AS runs,
    avg(toFloat64(passed)) AS pass_rate,
    avg(toFloat64(proactive_passed)) AS proactive_pass_rate,
    avg(toFloat64(score)) AS mean_score,
    countIf({recent_cond}) AS recent_runs,
    avgIf(toFloat64(passed), {recent_cond}) AS recent_pass_rate,
    countIf({baseline_cond}) AS baseline_runs,
    avgIf(toFloat64(passed), {baseline_cond}) AS baseline_pass_rate,
    toString(max(ts)) AS last_run_ts
FROM {spec.database}.probe_runs FINAL
WHERE {where}
GROUP BY harness, model, effort, probe_id
ORDER BY harness ASC, model ASC, effort ASC, probe_id ASC
FORMAT JSONEachRow
"""


def _theme_probe_runs(
    run: facts.SqlRunner,
    spec: _ThemeFilterSpec,
    recent_days: int,
) -> list[dict[str, Any]]:
    try:
        rows = _sql.query_rows(run, _probe_runs_sql(spec, recent_days))
    except (facts.FactsError, OSError, RuntimeError):
        return []
    return [row for row in rows if "probe_id" in row and "runs" in row]


def _row_day(row: Mapping[str, Any]) -> str:
    for key in ("date", "start_day", "event_date_utc", "start_ts"):
        raw = row.get(key)
        if isinstance(raw, str) and len(raw) >= 10:
            return raw[:10]
    return ""


def _is_subagent_row(row: Mapping[str, Any]) -> bool:
    val = row.get("is_subagent")
    if isinstance(val, bool):
        return val
    return _sql.as_int(val) != 0


def _split_drift_windows(
    dated_vecs: Sequence[tuple[str, list[float]]],
    *,
    window_mode: str,
    recent_days: int,
    prior_days: int,
    observation_date: dt.date,
) -> tuple[list[list[float]], list[list[float]], list[str]]:
    if not dated_vecs:
        return [], [], []
    if window_mode == "active_days":
        recent = dated_vecs[-recent_days:]
        before = dated_vecs[:-recent_days] if len(dated_vecs) > recent_days else []
        prior = before[-prior_days:]
        return (
            [vec for _, vec in prior],
            [vec for _, vec in recent],
            [day for day, _ in recent],
        )
    recent_start = observation_date - dt.timedelta(days=recent_days - 1)
    prior_end = recent_start - dt.timedelta(days=1)
    prior_start = prior_end - dt.timedelta(days=prior_days - 1)
    baseline: list[list[float]] = []
    observed: list[list[float]] = []
    obs_days: list[str] = []
    for day_str, vec in dated_vecs:
        try:
            day = dt.date.fromisoformat(day_str)
        except ValueError:
            continue
        if recent_start <= day <= observation_date:
            observed.append(vec)
            obs_days.append(day_str)
        elif prior_start <= day <= prior_end:
            baseline.append(vec)
    return baseline, observed, obs_days


def _daily_stratum_vectors(
    root_tasks: Sequence[Mapping[str, Any]],
) -> dict[tuple[str, str, str], list[tuple[str, list[float]]]]:
    buckets: dict[tuple[str, str, str], dict[str, list[float]]] = defaultdict(
        lambda: defaultdict(lambda: [0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0])
    )
    for task in root_tasks:
        day = _row_day(task)
        if len(day) != 10:
            continue
        key = (
            str(task.get("harness") or "unknown"),
            str(task.get("model") or "unknown"),
            str(task.get("effort") or "default"),
        )
        acc = buckets[key][day]
        acc[0] += 1.0
        acc[1] += max(0.0, _sql.as_float(task.get("duration_seconds")))
        acc[2] += max(0.0, float(_sql.as_int(task.get("tool_calls"))))
        acc[3] += max(0.0, float(_sql.as_int(task.get("failed_tool_calls"))))
        acc[4] += 1.0 if _sql.as_int(task.get("errored")) else 0.0
        acc[5] += max(0.0, _sql.as_float(task.get("cost_usd")))
        acc[6] += max(0.0, _sql.as_float(task.get("peak_input_tokens")))
        acc[7] += max(0.0, _sql.as_float(task.get("min_cache_rate")))
    out: dict[tuple[str, str, str], list[tuple[str, list[float]]]] = {}
    for key, by_day in sorted(buckets.items()):
        series: list[tuple[str, list[float]]] = []
        for day, acc in sorted(by_day.items()):
            n = acc[0]
            if n <= 0.0:
                continue
            tools = acc[2]
            series.append((
                day,
                [
                    acc[1] / n,
                    tools / n,
                    (acc[3] / tools) if tools > 0.0 else 0.0,
                    acc[4] / n,
                    acc[5] / n,
                    acc[6] / n,
                    acc[7] / n,
                ],
            ))
        out[key] = series
    return out


def _summarize_bucket_probes(
    root_tasks: Sequence[Mapping[str, Any]],
    probe_rows: Sequence[Mapping[str, Any]],
) -> dict[str, Any]:
    cohort_pairs = {
        (str(t.get("harness") or ""), str(t.get("model") or ""))
        for t in root_tasks
        if t.get("harness") and t.get("model")
    }
    matched = [
        row
        for row in probe_rows
        if (str(row.get("harness") or ""), str(row.get("model") or "")) in cohort_pairs
    ]
    if not matched:
        return {"available": False, "total_runs": 0, "pass_rate": None, "probes": []}
    total_runs = 0
    weighted_pass = 0.0
    probes_out: list[dict[str, Any]] = []
    for row in matched:
        runs = _sql.as_int(row.get("runs"))
        pass_rate = _sql.as_opt_float(row.get("pass_rate"))
        rec_runs = _sql.as_int(row.get("recent_runs"))
        base_runs = _sql.as_int(row.get("baseline_runs"))
        rec_rate = _sql.as_opt_float(row.get("recent_pass_rate")) if rec_runs > 0 else None
        base_rate = _sql.as_opt_float(row.get("baseline_pass_rate")) if base_runs > 0 else None
        delta = (
            round(rec_rate - base_rate, 4)
            if rec_rate is not None and base_rate is not None
            else None
        )
        total_runs += runs
        if pass_rate is not None:
            weighted_pass += pass_rate * runs
        probes_out.append({
            "probe_id": str(row.get("probe_id") or ""),
            "harness": str(row.get("harness") or ""),
            "model": str(row.get("model") or ""),
            "effort": str(row.get("effort") or ""),
            "runs": runs,
            "pass_rate": round(pass_rate, 4) if pass_rate is not None else None,
            "proactive_pass_rate": (
                round(val, 4)
                if (val := _sql.as_opt_float(row.get("proactive_pass_rate"))) is not None
                else None
            ),
            "recent_runs": rec_runs,
            "recent_pass_rate": round(rec_rate, 4) if rec_rate is not None else None,
            "baseline_runs": base_runs,
            "baseline_pass_rate": round(base_rate, 4) if base_rate is not None else None,
            "pass_rate_delta": delta,
            "last_run_ts": str(row.get("last_run_ts") or ""),
        })
    return {
        "available": True,
        "total_runs": total_runs,
        "pass_rate": round(weighted_pass / total_runs, 4) if total_runs > 0 else None,
        "probes": probes_out,
    }


def _resolve_drift_overall_status(
    strata: Sequence[Mapping[str, Any]],
    probe_summary: Mapping[str, Any],
) -> str:
    if any(bool(s.get("alert")) for s in strata):
        return "drift_detected"
    if any(str(s.get("status")) == "ok" for s in strata):
        return "stable"
    if probe_summary.get("available"):
        probes = probe_summary.get("probes", ())
        if any(
            (delta := _sql.as_opt_float(p.get("pass_rate_delta"))) is not None and delta <= -0.15
            for p in probes
            if isinstance(p, Mapping)
        ):
            return "probe_regression"
        return "probe_only"
    return "insufficient_data"


def _compute_bucket_drift_status(
    task_rows: Sequence[Mapping[str, Any]],
    ctx: _ThemeBuildContext,
) -> dict[str, Any]:
    window_mode = str(ctx.windows_meta.get("window_mode") or "calendar")
    recent_days = _sql.as_int(ctx.windows_meta.get("recent_days"), 14)
    prior_days = _sql.as_int(ctx.windows_meta.get("prior_days"), 42)
    root_tasks = [t for t in task_rows if not _is_subagent_row(t)]
    by_stratum = _daily_stratum_vectors(root_tasks)
    strata_out: list[dict[str, Any]] = []
    for (h_name, m_name, effort_val), series in by_stratum.items():
        base_vecs, obs_vecs, obs_days = _split_drift_windows(
            series,
            window_mode=window_mode,
            recent_days=recent_days,
            prior_days=prior_days,
            observation_date=ctx.observation_date,
        )
        detection = diagnose_stats.pca_q_mewma_detect(base_vecs, obs_vecs, lam=0.25)
        dom_names = [
            _DRIFT_FEATURE_NAMES[idx]
            for idx in detection["dominant_feature_indices"]
            if 0 <= idx < len(_DRIFT_FEATURE_NAMES)
        ]
        first_idx = detection["first_alert_index"]
        first_day = (
            obs_days[first_idx]
            if isinstance(first_idx, int) and 0 <= first_idx < len(obs_days)
            else None
        )
        strata_out.append({
            "harness": h_name,
            "model": m_name,
            "effort": effort_val,
            "status": detection["status"],
            "alert": bool(detection["triggered"]),
            "baseline_days": len(base_vecs),
            "observed_days": len(obs_vecs),
            "first_alert_day": first_day,
            "dominant_features": dom_names,
            "n_components": detection["n_components"],
            "q_ucl": detection["q_ucl"],
            "t2_ucl": detection["t2_ucl"],
        })
    probe_summary = _summarize_bucket_probes(root_tasks, ctx.probe_rows)
    return {
        "status": _resolve_drift_overall_status(strata_out, probe_summary),
        "window_mode": window_mode,
        "feature_names": list(_DRIFT_FEATURE_NAMES),
        "strata": strata_out,
        "probe_runs": probe_summary,
    }


def _uses_longitudinal_rollups(spec: _ThemeFilterSpec, observation_date: dt.date) -> bool:
    if spec.days > facts.SNAPSHOT_DAYS:
        return True
    if spec.since:
        since_epoch = themes.parse_iso_utc(spec.since)
        if since_epoch is not None:
            since_date = dt.datetime.fromtimestamp(since_epoch, dt.UTC).date()
            return (observation_date - since_date).days > facts.SNAPSHOT_DAYS
    return False


def _rollup_date_clauses(spec: _ThemeFilterSpec) -> list[str]:
    if spec.since or spec.until:
        clauses: list[str] = []
        if spec.since:
            lit = facts.sql_string(spec.since)
            clauses.append(f"date >= toDate(parseDateTime64BestEffort({lit}, 6, 'UTC'))")
        if spec.until:
            lit = facts.sql_string(spec.until)
            clauses.append(f"date <= toDate(parseDateTime64BestEffort({lit}, 6, 'UTC'))")
            if not spec.since:
                clauses.append(
                    f"date >= toDate(parseDateTime64BestEffort({lit}, 6, 'UTC'))"
                    f" - INTERVAL {spec.days} DAY"
                )
        return clauses
    return [f"date >= toDate(now(), 'UTC') - INTERVAL {spec.days} DAY"]


def _theme_rollup_rows_sql(spec: _ThemeFilterSpec, bucket: str) -> str:
    clauses = [
        *_rollup_date_clauses(spec),
        _harness_clause(spec),
        "tasks > 0",
    ]
    if bucket:
        clauses.append(f"project_bucket = {facts.sql_string(bucket)}")
    # daily_anchor_rollups partitions by is_clean_interactive (a subset of is_structural_clean);
    # filtering is_clean_interactive = 1 avoids mixing dirty tasks from is_clean_interactive = 0.
    if spec.hygiene in {"clean_only", "clean_interactive", "structural_clean"}:
        clauses.append("is_clean_interactive = 1")
    where = " AND ".join(clauses)
    return f"""
SELECT
    toString(date) AS date,
    if(project_bucket != '', toString(project_bucket), 'unattributed') AS project_bucket,
    anyIf(toString(bucket_class), bucket_class != '') AS bucket_class,
    toString(harness) AS harness,
    toString(model) AS model,
    toString(effort) AS effort,
    sum(tasks) AS tasks,
    sum(abandoned_red_verify_tasks) AS abandoned_red_verify_tasks,
    sum(ignored_instruction_tasks) AS ignored_instruction_tasks,
    sum(corrected_next_tasks) AS corrected_next_tasks,
    sum(corrected_next_den) AS corrected_next_den,
    sum(assistant_friction_next_tasks) AS assistant_friction_next_tasks,
    sum(v2_labelled_tasks) AS v2_labelled_tasks,
    sum(tool_calls) AS tool_calls,
    sum(failed_tool_calls) AS failed_tool_calls,
    sum(errored_tasks) AS errored_tasks,
    sum(cache_cliff_tasks) AS cache_cliff_tasks,
    sum(delegated_tasks) AS delegated_tasks,
    sum(delegated_errored_tasks) AS delegated_errored_tasks,
    sum(cost_usd) AS cost_usd,
    sum(errored_cost_usd) AS errored_cost_usd,
    sum(gate_bypass_tasks) AS gate_bypass_tasks,
    sum(env_failure_tasks) AS env_failure_tasks
FROM {spec.database}.daily_anchor_rollups FINAL
WHERE {where}
GROUP BY date, project_bucket, harness, model, effort
ORDER BY project_bucket ASC, date ASC
FORMAT JSONEachRow
"""


def _theme_rollup_rows(
    run: facts.SqlRunner,
    spec: _ThemeFilterSpec,
    bucket: str,
) -> tuple[dict[str, list[dict[str, Any]]], list[dict[str, str]]]:
    try:
        rows = _sql.query_rows(run, _theme_rollup_rows_sql(spec, bucket))
    except (facts.FactsError, OSError, RuntimeError) as exc:
        caveat = {
            "code": "daily_anchor_rollups_unavailable",
            "severity": "warning",
            "message": themes.sanitize_text(f"Longitudinal daily rollup query failed: {exc}"),
        }
        return {}, [caveat]
    by_bucket: dict[str, list[dict[str, Any]]] = defaultdict(list)
    for row in rows:
        if "date" not in row or "tasks" not in row:
            continue
        name = str(row.get("project_bucket") or "unattributed")
        by_bucket[name].append(row)
    return by_bucket, []


def _aggregate_rollups_by_day(
    rollup_rows: Sequence[Mapping[str, Any]],
) -> dict[str, dict[str, float]]:
    int_fields = (
        "tasks",
        "abandoned_red_verify_tasks",
        "ignored_instruction_tasks",
        "corrected_next_tasks",
        "corrected_next_den",
        "assistant_friction_next_tasks",
        "v2_labelled_tasks",
        "tool_calls",
        "failed_tool_calls",
        "errored_tasks",
        "cache_cliff_tasks",
        "delegated_tasks",
        "delegated_errored_tasks",
        "gate_bypass_tasks",
        "env_failure_tasks",
    )
    by_day: dict[str, dict[str, float]] = {}
    for row in rollup_rows:
        day = str(row.get("date") or "")[:10]
        if len(day) != 10:
            continue
        acc = by_day.setdefault(
            day, {**dict.fromkeys(int_fields, 0.0), "cost_usd": 0.0, "errored_cost_usd": 0.0}
        )
        for field_name in int_fields:
            acc[field_name] += max(0.0, float(_sql.as_int(row.get(field_name))))
        acc["cost_usd"] += max(0.0, _sql.as_float(row.get("cost_usd")))
        acc["errored_cost_usd"] += max(0.0, _sql.as_float(row.get("errored_cost_usd")))
    return by_day


def _append_rollup_point(
    series: dict[str, list[dict[str, Any]]],
    theme_id: str,
    day: str,
    spec: tuple[float, float, int, bool],
) -> None:
    num, den, tasks_n, continuous = spec
    if den <= 0.0:
        return
    point: dict[str, Any] = {
        "date": day,
        "numerator": num,
        "denominator": den,
        "tasks": tasks_n,
    }
    if continuous:
        point["weight_kind"] = "continuous"
    series[theme_id].append(point)


def _daily_series_from_rollups(
    bucket_name: str,
    rollup_rows: Sequence[Mapping[str, Any]],
) -> dict[str, list[dict[str, Any]]]:
    if not rollup_rows:
        return {}
    by_day = _aggregate_rollups_by_day(rollup_rows)
    series: dict[str, list[dict[str, Any]]] = defaultdict(list)
    for day, d in sorted(by_day.items()):
        tasks_n = round(d["tasks"])
        corr_den = round(d["corrected_next_den"])
        del_n = round(d["delegated_tasks"])
        th07_num = (
            d["assistant_friction_next_tasks"]
            if d["v2_labelled_tasks"] > 0
            else d["corrected_next_tasks"]
        )
        unattr_num = d["tasks"] if bucket_name == "unattributed" else 0.0
        specs: tuple[tuple[str, tuple[float, float, int, bool]], ...] = (
            ("TH-01", (d["abandoned_red_verify_tasks"], d["tasks"], tasks_n, False)),
            ("TH-02", (d["ignored_instruction_tasks"], d["corrected_next_den"], corr_den, False)),
            ("TH-03", (d["failed_tool_calls"], d["tool_calls"], tasks_n, False)),
            ("TH-04", (d["errored_tasks"], d["tasks"], tasks_n, False)),
            ("TH-05", (d["cache_cliff_tasks"], d["tasks"], tasks_n, False)),
            ("TH-06", (d["delegated_errored_tasks"], d["delegated_tasks"], del_n, False)),
            ("TH-07", (th07_num, d["corrected_next_den"], corr_den, False)),
            ("TH-09", (d["errored_cost_usd"], d["cost_usd"], tasks_n, True)),
            ("TH-10", (d["gate_bypass_tasks"], d["tasks"], tasks_n, False)),
            ("TH-11", (d["env_failure_tasks"], d["tasks"], tasks_n, False)),
            ("TH-12", (unattr_num, d["tasks"], tasks_n, False)),
        )
        for theme_id, point_spec in specs:
            _append_rollup_point(series, theme_id, day, point_spec)
    return dict(series)


def _dominant_value(counts: Counter[str], min_share: float = _MIN_REGIME_SHARE) -> str | None:
    total = sum(counts.values())
    if total <= 0:
        return None
    val, cnt = counts.most_common(1)[0]
    return val if (cnt / total) >= min_share else None


def _confirm_share_shift(
    days: Sequence[str],
    day_counts: Mapping[str, Counter[str]],
    idx: int,
    candidate: str,
) -> bool:
    window_days = days[idx : min(len(days), idx + 3)]
    merged: Counter[str] = Counter()
    for day in window_days:
        merged.update(day_counts[day])
    total = sum(merged.values())
    if len(window_days) >= 2 and total > 0:
        return (merged[candidate] / total) >= _MIN_REGIME_SHARE
    return idx == len(days) - 1 and total >= 3 and (merged[candidate] / total) >= 0.80


def _detect_dimension_shifts(
    dim: str,
    day_counts: Mapping[str, Counter[str]],
) -> list[dict[str, Any]]:
    days = sorted(day_counts)
    doms = [_dominant_value(day_counts[d]) for d in days]
    markers: list[dict[str, Any]] = []
    current: str | None = None
    for idx, dom in enumerate(doms):
        if dom is None:
            continue
        if current is None:
            current = dom
            continue
        if dom != current and _confirm_share_shift(days, day_counts, idx, dom):
            markers.append({
                "date": days[idx],
                "kind": f"{dim}_shift",
                "label": themes.sanitize_text(f"{dim}: {current} -> {dom}")[:80],
                "source": "telemetry",
            })
            current = dom
    return markers


def _telemetry_share_regime_markers(
    task_rows: Sequence[Mapping[str, Any]],
    rollup_rows: Sequence[Mapping[str, Any]] = (),
) -> list[dict[str, Any]]:
    source_rows = rollup_rows if rollup_rows else task_rows
    use_weight = bool(rollup_rows)
    markers: list[dict[str, Any]] = []
    for dim in ("model", "harness", "effort"):
        day_counts: dict[str, Counter[str]] = defaultdict(Counter)
        for row in source_rows:
            day = _row_day(row)
            val = str(row.get(dim) or "").strip()
            if len(day) != 10 or not val or val in {"unknown", "unset"}:
                continue
            weight = max(1, _sql.as_int(row.get("tasks"), 1)) if use_weight else 1
            day_counts[day][val] += weight
        markers.extend(_detect_dimension_shifts(dim, day_counts))
    return markers


def _labeler_version_regime_markers(
    run: facts.SqlRunner,
    spec: _ThemeFilterSpec,
    bucket: str,
) -> dict[str, list[dict[str, Any]]]:
    where = _task_where(spec)
    if bucket:
        where += f" AND project_bucket = {facts.sql_string(bucket)}"
    label_time = " AND ".join(_time_clauses(spec, "l.ts"))
    sql = f"""
WITH
    bucket_sessions AS (
        SELECT DISTINCT
            if(project_bucket != '', toString(project_bucket), 'unattributed') AS project_bucket,
            session_id
        FROM {spec.database}.task_diagnostics_snapshot
        WHERE {where} AND session_id != ''
    )
SELECT
    bs.project_bucket AS project_bucket,
    toString(toDate(l.ts)) AS day,
    l.classifier_version AS classifier_version,
    l.question_version AS question_version,
    count() AS label_rows
FROM {spec.database}.prompt_labels AS l FINAL
INNER JOIN bucket_sessions AS bs
    ON bs.session_id = l.session_id
WHERE l.status = 'labelled' AND l.session_id != '' AND {label_time}
GROUP BY project_bucket, day, classifier_version, question_version
ORDER BY project_bucket ASC, day ASC
FORMAT JSONEachRow
"""
    try:
        rows = _sql.query_rows(run, sql)
    except (facts.FactsError, OSError, RuntimeError):
        return {}
    by_bucket_cv: dict[str, dict[str, Counter[str]]] = defaultdict(lambda: defaultdict(Counter))
    by_bucket_qv: dict[str, dict[str, Counter[str]]] = defaultdict(lambda: defaultdict(Counter))
    for row in rows:
        if "label_rows" not in row or "day" not in row:
            continue
        day = str(row.get("day") or "")[:10]
        if len(day) != 10:
            continue
        name = str(row.get("project_bucket") or "unattributed")
        weight = max(1, _sql.as_int(row.get("label_rows"), 1))
        cv = _sql.as_int(row.get("classifier_version"))
        if cv > 0:
            by_bucket_cv[name][day][f"v{cv}"] += weight
        qv = str(row.get("question_version") or "").strip()
        if qv:
            by_bucket_qv[name][day][qv[:16]] += weight
    out: dict[str, list[dict[str, Any]]] = {}
    for name in set(by_bucket_cv) | set(by_bucket_qv):
        markers: list[dict[str, Any]] = []
        markers.extend(_version_step_markers("classifier_version", by_bucket_cv.get(name, {})))
        markers.extend(_version_step_markers("question_version", by_bucket_qv.get(name, {})))
        if markers:
            out[name] = markers
    return out


def _version_step_markers(
    dim: str,
    day_counts: Mapping[str, Counter[str]],
) -> list[dict[str, Any]]:
    markers: list[dict[str, Any]] = []
    prev: str | None = None
    for day in sorted(day_counts):
        counts = day_counts[day]
        if not counts:
            continue
        val = counts.most_common(1)[0][0]
        if prev is not None and val != prev:
            markers.append({
                "date": day,
                "kind": f"{dim}_shift",
                "label": themes.sanitize_text(f"{dim}: {prev} -> {val}")[:80],
                "source": "telemetry",
            })
        prev = val
    return markers


def _merge_regime_markers(
    *marker_groups: Sequence[Mapping[str, Any]],
) -> list[dict[str, Any]]:
    seen: set[tuple[str, str, str]] = set()
    merged: list[dict[str, Any]] = []
    for group in marker_groups:
        for marker in group:
            date = str(marker.get("date") or "")[:10]
            kind = str(marker.get("kind") or "")
            label = str(marker.get("label") or "")
            key = (date, kind, label)
            if len(date) != 10 or key in seen:
                continue
            seen.add(key)
            merged.append(dict(marker))
    merged.sort(
        key=lambda m: (str(m.get("date", "")), str(m.get("kind", "")), str(m.get("label", "")))
    )
    return merged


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
        "total_instruction_bytes": _sql.as_int(latest.get("total_governance_bytes")),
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
            "label": themes.sanitize_text(str(cp.get("subject", "")))[:80],
            "commit_sha": str(cp.get("commit_sha", ""))[:12],
        })
    return markers


def _commit_epoch(delta: Mapping[str, Any]) -> float:
    epoch = themes.parse_iso_utc(delta.get("commit_ts"))
    return -math.inf if epoch is None else epoch


def _current_test_deltas(test_deltas: Any) -> list[Mapping[str, Any]]:
    latest: dict[str, tuple[float, Mapping[str, Any]]] = {}
    for td in test_deltas:
        if not isinstance(td, Mapping):
            continue
        path = str(td.get("file_path", ""))
        epoch = _commit_epoch(td)
        current = latest.get(path)
        if current is None or epoch > current[0]:
            latest[path] = (epoch, td)
    return [td for _, td in latest.values() if isinstance(td.get("after"), Mapping)]


def _comment_only_snapshots(
    commits: Any,
    attached_shas: set[str],
) -> list[dict[str, Any]]:
    if not isinstance(commits, Sequence) or isinstance(commits, str | bytes):
        return []
    out: list[dict[str, Any]] = []
    seen_shas = set(attached_shas)
    for commit in commits:
        if not isinstance(commit, Mapping):
            continue
        comments = commit.get("comments_added")
        if not isinstance(comments, Mapping):
            continue
        sha = str(commit.get("commit_sha", ""))
        if sha and sha in seen_shas:
            continue
        if sha:
            seen_shas.add(sha)
        if any(_sql.as_int(v) > 0 for v in comments.values()):
            out.append({
                "is_test_file": False,
                "comment_only": True,
                "comment_subtypes": dict(comments),
            })
    return out


def _ast_snapshots_from_extract(extract_data: Mapping[str, Any]) -> list[dict[str, Any]]:
    git_block = extract_data.get("git")
    if not isinstance(git_block, Mapping):
        return []
    snapshots: list[dict[str, Any]] = []
    for td in _current_test_deltas(git_block.get("test_deltas", ())):
        after = td["after"]
        test_entry: dict[str, Any] = {
            "is_test_file": True,
            "file_path": str(td.get("file_path", "")),
            "language": str(td.get("language", "unknown")),
            "assertion_count": _sql.as_int(after.get("assertion_count")),
            "mock_to_assertion_ratio": _sql.as_opt_float(after.get("mock_to_assertion_ratio")),
            "control_flow_count": _sql.as_int(after.get("in_test_control_flow")),
            "sleep_wait_markers": _sql.as_int(after.get("sleep_wait_markers")),
        }
        if after.get("zero_assertion_tests") is not None:
            test_entry["zero_assertion_tests"] = _sql.as_int(after.get("zero_assertion_tests"))
        if after.get("test_count") is not None:
            test_entry["test_count"] = _sql.as_int(after.get("test_count"))
        snapshots.append(test_entry)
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
            "sloc_delta": _sql.as_int(sd.get("delta_sloc", sd.get("sloc_delta"))),
            "cognitive_delta": _sql.as_int(sd.get("delta_cognitive", sd.get("cognitive_delta"))),
        }
        if sha and sha in comments_by_sha and sha not in attached_comments:
            entry["comment_subtypes"] = comments_by_sha[sha]
            attached_comments.add(sha)
        snapshots.append(entry)
    snapshots.extend(_comment_only_snapshots(git_block.get("commits", ()), attached_comments))
    return snapshots


def _window_has_fault(window: Any) -> bool:
    if not isinstance(window, Mapping):
        return False
    return (
        _sql.as_int(window.get("tool_failures"))
        + _sql.as_int(window.get("user_corrections"))
        + _sql.as_int(window.get("verify_failures"))
        + _sql.as_int(window.get("build_errors"))
        + _sql.as_int(window.get("reverts_or_fixups"))
    ) > 0


def _fault_linkages_from_extract(
    extract_data: Mapping[str, Any],
) -> tuple[list[dict[str, Any]], str | None]:
    block = extract_data.get("fault_linkage")
    if not isinstance(block, Mapping):
        return [], None
    raw_cutoff = block.get("observation_cutoff")
    if not (isinstance(raw_cutoff, str) and raw_cutoff.strip()):
        raw_window = extract_data.get("window")
        if isinstance(raw_window, Mapping):
            raw_cutoff = raw_window.get("until")
    cutoff = raw_cutoff.strip() if isinstance(raw_cutoff, str) and raw_cutoff.strip() else None
    coverage_end = block.get("telemetry_coverage_end")
    end_epoch = themes.parse_iso_utc(coverage_end)
    cutoff_epoch = themes.parse_iso_utc(cutoff)
    if end_epoch is not None and (cutoff_epoch is None or end_epoch < cutoff_epoch):
        cutoff = str(coverage_end).strip()
    out: list[dict[str, Any]] = []
    for rec in block.get("records", ()):
        if not isinstance(rec, Mapping):
            continue
        raw_windows = rec.get("windows")
        windows: Mapping[str, Any] = raw_windows if isinstance(raw_windows, Mapping) else {}
        out.append({
            "commit_sha": str(rec.get("commit_sha", "")),
            "commit_ts": str(rec.get("commit_ts", "")),
            "file_path": str(rec.get("file_path", "")),
            "qualified_name": str(rec.get("qualified_name", "")),
            "fault_7d": _window_has_fault(windows.get("7d")),
            "fault_30d": _window_has_fault(windows.get("30d")),
            "monotonic_complexity_ratchet": _sql.as_int(rec.get("complexity_ratchet_streak")) > 0,
            "telemetry_covered": rec.get("telemetry_covered") is not False,
        })
    return out, cutoff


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
                "latency_ms": _sql.as_opt_float(ev.get("latency_ms")),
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
                "latency_ms": _sql.as_opt_float(ev.get("latency_ms")),
            })
    return events


def _derive_weakened_test_candidates(extract_data: Mapping[str, Any]) -> list[dict[str, Any]]:
    git_block = extract_data.get("git")
    if not isinstance(git_block, Mapping):
        return []
    weakened: list[dict[str, Any]] = []
    for td in git_block.get("test_deltas", ()):
        if not isinstance(td, Mapping):
            continue
        if (
            _sql.as_int(td.get("delta_assertion_count")) < 0
            or _sql.as_int(td.get("delta_skip_xfail_count")) > 0
        ):
            weakened.append({
                "item_id": f"{td.get('commit_sha', '')}:{td.get('file_path', '')}",
                "diff_summary": themes.sanitize_text(
                    f"test_file={td.get('file_path', '')} "
                    f"delta_assertions={_sql.as_int(td.get('delta_assertion_count'))} "
                    f"delta_skips={_sql.as_int(td.get('delta_skip_xfail_count'))} "
                    f"delta_mocks={_sql.as_int(td.get('delta_mock_count'))}"
                ),
            })
            if len(weakened) >= _MAX_JEV_CANDIDATES:
                break
    return weakened


def _derive_rule_candidates(extract_data: Mapping[str, Any]) -> list[dict[str, Any]]:
    sources: list[Any] = [extract_data.get("governance_rules")]
    ae18 = extract_data.get("ae18")
    if isinstance(ae18, Mapping):
        sources.append(ae18.get("governance_rules"))
        latest = ae18.get("latest_baseline")
        if isinstance(latest, Mapping):
            sources.append(latest.get("governance_rules"))
    git_block = extract_data.get("git")
    if isinstance(git_block, Mapping):
        sources.append(git_block.get("governance_rules"))
    out: list[dict[str, Any]] = []
    for block in sources:
        if not isinstance(block, Sequence) or isinstance(block, str | bytes):
            continue
        for idx, item in enumerate(block):
            if len(out) >= _MAX_JEV_CANDIDATES:
                return out
            if isinstance(item, Mapping):
                raw_text = str(item.get("rule_text") or item.get("text") or "").strip()
                item_id = str(item.get("item_id") or f"rule-{idx}")
            else:
                raw_text = str(item).strip()
                item_id = f"rule-{idx}"
            cleaned = themes.sanitize_text(raw_text).strip()
            if cleaned:
                out.append({"item_id": themes.sanitize_text(item_id), "rule_text": cleaned})
    return out


def _derive_comment_candidates(extract_data: Mapping[str, Any]) -> list[dict[str, Any]]:
    git_block = extract_data.get("git")
    if not isinstance(git_block, Mapping):
        return []
    sources: list[Any] = [git_block.get("comment_excerpts")]
    for commit in git_block.get("commits", ()):
        if isinstance(commit, Mapping):
            sources.append(commit.get("comment_excerpts") or commit.get("added_comments"))
    out: list[dict[str, Any]] = []
    for block in sources:
        if not isinstance(block, Sequence) or isinstance(block, str | bytes):
            continue
        for idx, item in enumerate(block):
            if len(out) >= _MAX_JEV_CANDIDATES:
                return out
            if isinstance(item, Mapping):
                raw_text = str(item.get("comment_excerpt") or item.get("text") or "").strip()
                item_id = str(item.get("item_id") or f"comment-{idx}")
            else:
                raw_text = str(item).strip()
                item_id = f"comment-{idx}"
            cleaned = themes.sanitize_text(raw_text).strip()
            if cleaned:
                out.append({
                    "item_id": themes.sanitize_text(item_id),
                    "comment_excerpt": cleaned,
                })
    return out


def _jev_candidates_from_extract(
    extract_data: Mapping[str, Any],
) -> dict[str, list[dict[str, Any]]]:
    out: dict[str, list[dict[str, Any]]] = {}
    explicit = extract_data.get("jev_candidates")
    if isinstance(explicit, Mapping):
        for k, v in explicit.items():
            if isinstance(v, Sequence) and not isinstance(v, str | bytes):
                items = [dict(item) for item in v if isinstance(item, Mapping)]
                if items:
                    out[str(k)] = items[:_MAX_JEV_CANDIDATES]
    derivations = (
        ("test_assertion_weakened", _derive_weakened_test_candidates),
        ("rule_mechanizable", _derive_rule_candidates),
        ("comment_value", _derive_comment_candidates),
    )
    for action_id, derive_fn in derivations:
        if action_id not in out and (derived := derive_fn(extract_data)):
            out[action_id] = derived
    return out


@dataclass(frozen=True)
class _ThemeBuildContext:
    windows_meta: Mapping[str, Any]
    observation_date: dt.date
    extracts_by_bucket: Mapping[str, Mapping[str, Any]]
    all_extracts: Sequence[tuple[str, Mapping[str, Any]]]
    extra_caveats: Sequence[dict[str, str]]
    telemetry_audits: Mapping[str, Mapping[str, Any]] = field(default_factory=dict)
    error_clusters_by_bucket: Mapping[str, Sequence[Mapping[str, Any]]] = field(
        default_factory=dict
    )
    probe_rows: Sequence[Mapping[str, Any]] = ()
    rollups_by_bucket: Mapping[str, Sequence[Mapping[str, Any]]] = field(default_factory=dict)
    label_markers_by_bucket: Mapping[str, Sequence[Mapping[str, Any]]] = field(default_factory=dict)


def _fault_telemetry_available(extract_data: Mapping[str, Any]) -> bool:
    if extract_data.get("clickhouse_enriched") is False:
        return False
    block = extract_data.get("fault_linkage")
    if isinstance(block, Mapping):
        summary = block.get("summary")
        if isinstance(summary, Mapping) and summary.get("fault_evidence") == "git_only":
            return False
        if "telemetry_coverage_start" in block or "telemetry_coverage_end" in block:
            return bool(block.get("telemetry_coverage_start")) and bool(
                block.get("telemetry_coverage_end")
            )
    return True


def _collect_hook_events(
    all_extracts: Sequence[tuple[str, Mapping[str, Any]]],
    bucket_name: str,
) -> list[dict[str, Any]]:
    events: list[dict[str, Any]] = []
    for extract_bucket, payload in all_extracts:
        events.extend(_hook_events_from_extract(payload, bucket_name, extract_bucket))
    return events


def _extract_fields_for_bucket(
    extract_for_bucket: Mapping[str, Any] | None,
) -> tuple[
    dict[str, Any],
    list[dict[str, Any]],
    list[dict[str, Any]],
    list[dict[str, Any]],
    str | None,
    dict[str, list[dict[str, Any]]],
    bool,
    list[dict[str, Any]],
]:
    if extract_for_bucket is None:
        return {}, [], [], [], None, {}, True, []
    faults, fault_cutoff = _fault_linkages_from_extract(extract_for_bucket)
    raw_caveats = extract_for_bucket.get("caveats")
    extract_caveats = [
        dict(item)
        for item in (raw_caveats if isinstance(raw_caveats, list) else ())
        if isinstance(item, Mapping)
    ]
    return (
        _ae18_baseline_for_themes(extract_for_bucket),
        _regime_markers_from_extract(extract_for_bucket),
        _ast_snapshots_from_extract(extract_for_bucket),
        faults,
        fault_cutoff,
        _jev_candidates_from_extract(extract_for_bucket),
        _fault_telemetry_available(extract_for_bucket),
        extract_caveats,
    )


def _build_bucket_data(
    name: str,
    task_rows: Sequence[Mapping[str, Any]],
    tool_rows: Sequence[Mapping[str, Any]],
    judge_rows: Sequence[Mapping[str, Any]],
    ctx: _ThemeBuildContext,
) -> themes.BucketData:
    rollup_rows = ctx.rollups_by_bucket.get(name, ())
    bucket_class = next(
        (str(t["bucket_class"]) for t in task_rows if t.get("bucket_class")),
        next((str(r["bucket_class"]) for r in rollup_rows if r.get("bucket_class")), ""),
    )
    (
        ae18_base,
        git_markers,
        ast_snaps,
        faults,
        fault_cutoff,
        jev_cands,
        telemetry_available,
        extract_caveats,
    ) = _extract_fields_for_bucket(ctx.extracts_by_bucket.get(name))
    telemetry_markers = _telemetry_share_regime_markers(task_rows, rollup_rows)
    label_markers = ctx.label_markers_by_bucket.get(name, ())
    markers = _merge_regime_markers(git_markers, telemetry_markers, label_markers)
    drift_status = _compute_bucket_drift_status(task_rows, ctx)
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
        fault_observation_cutoff=fault_cutoff,
        fault_telemetry_available=telemetry_available,
        hook_events=_collect_hook_events(ctx.all_extracts, name),
        error_clusters=ctx.error_clusters_by_bucket.get(name, ()),
        drift_status=drift_status,
        sidecar_judges=judge_rows,
        telemetry_audit=dict(ctx.telemetry_audits.get(name, {})),
        daily_series=_daily_series_from_rollups(name, rollup_rows),
        jev_candidates=jev_cands,
        extra_caveats=[*ctx.extra_caveats, *extract_caveats],
    )


def _group_rows_by_bucket(rows: Sequence[dict[str, Any]]) -> dict[str, list[dict[str, Any]]]:
    grouped: dict[str, list[dict[str, Any]]] = defaultdict(list)
    for row in rows:
        grouped[str(row.get("project_bucket") or "unattributed")].append(row)
    return grouped


def _index_extract_inputs(
    extract_data: Mapping[str, Any] | None,
    extract_by_bucket: Mapping[str, Mapping[str, Any]] | None,
) -> tuple[dict[str, Mapping[str, Any]], list[tuple[str, Mapping[str, Any]]]]:
    indexed: dict[str, Mapping[str, Any]] = {}
    all_extracts: list[tuple[str, Mapping[str, Any]]] = []
    seen_ids: set[int] = set()
    if isinstance(extract_by_bucket, Mapping):
        for raw_key, payload in extract_by_bucket.items():
            if not isinstance(payload, Mapping):
                continue
            b_name = str(raw_key or payload.get("project_bucket") or "").strip()
            if b_name:
                indexed[b_name] = payload
            if id(payload) not in seen_ids:
                seen_ids.add(id(payload))
                all_extracts.append((b_name, payload))
    if isinstance(extract_data, Mapping):
        b_name = str(extract_data.get("project_bucket") or "").strip()
        if b_name:
            indexed[b_name] = extract_data
        if id(extract_data) not in seen_ids:
            all_extracts.append((b_name, extract_data))
    return indexed, all_extracts


def _collect_bucket_names(
    bucket: str,
    sources: Sequence[Mapping[str, Any]],
    extracts_by_bucket: Mapping[str, Mapping[str, Any]],
    all_extracts: Sequence[tuple[str, Mapping[str, Any]]],
) -> set[str]:
    names: set[str] = set()
    for src in sources:
        names.update(src)
    for eb in extracts_by_bucket:
        if eb and (not bucket or bucket == eb):
            names.add(eb)
    for _, payload in all_extracts:
        for bridge_bucket in _extract_bridge_buckets(payload):
            if not bucket or bucket == bridge_bucket:
                names.add(bridge_bucket)
    if bucket and not names:
        names.add(bucket)
    return names


def theme_packets(  # noqa: PLR0913, PLR0914
    run: facts.SqlRunner,
    *,
    bucket: str = "",
    theme_ids: Sequence[str] = (),
    days: int = 90,
    recent_days: int = 14,
    prior_days: int = 42,
    window_mode: str = "calendar",
    harness: str = "",
    since: str | None = None,
    until: str | None = None,
    hygiene: str = "",
    extract_data: Mapping[str, Any] | None = None,
    extract_by_bucket: Mapping[str, Mapping[str, Any]] | None = None,
    jev_runner: themes.JevSliceRunner | None = None,
    extra_caveats: Sequence[dict[str, str]] = (),
    database: str = facts.DATABASE,
    as_of: dt.date | str | None = None,
) -> dict[str, Any]:
    """Stage 2 deterministic TH-01..TH-12 theme packets with AE-19 trend gating."""
    db = _sql.validate_db(database)
    _sql.validate_positive("days", days)
    _sql.validate_positive("recent_days", recent_days)
    _sql.validate_positive("prior_days", prior_days)
    if window_mode not in {"calendar", "active_days"}:
        raise ValueError("window_mode must be 'calendar' or 'active_days'")
    selected_themes = list(theme_ids) if theme_ids else list(themes.THEME_REGISTRY)
    unknown = [tid for tid in selected_themes if tid not in themes.THEME_REGISTRY]
    if unknown:
        raise ValueError(f"unknown theme_id(s): {', '.join(unknown)}")

    spec = _ThemeFilterSpec(
        days=days,
        database=db,
        harness=harness,
        since=since,
        until=until,
        hygiene=hygiene,
    )
    _hygiene_clause(spec)
    observation_date = _observation_date(as_of, until)
    tasks_by_bucket = _group_rows_by_bucket(
        _attach_task_tool_outcomes(
            run,
            spec,
            _theme_task_rows(run, spec, bucket),
            bucket,
        )
    )
    tools_by_bucket = _group_rows_by_bucket(_sql.query_rows(run, _theme_tools_sql(spec, bucket)))
    judges_by_bucket, judge_caveats = _theme_sidecar_judges(run, spec, bucket)
    audits_by_bucket = _theme_telemetry_audit(run, spec, bucket)
    clusters_by_bucket = (
        _theme_error_clusters(run, spec, bucket) if "TH-03" in selected_themes else {}
    )
    probe_rows = _theme_probe_runs(run, spec, recent_days) if "TH-04" in selected_themes else []
    label_markers = _labeler_version_regime_markers(run, spec, bucket)
    rollups_by_bucket: dict[str, list[dict[str, Any]]] = {}
    rollup_caveats: list[dict[str, str]] = []
    if _uses_longitudinal_rollups(spec, observation_date):
        rollups_by_bucket, rollup_caveats = _theme_rollup_rows(run, spec, bucket)

    extracts_by_bucket, all_extracts = _index_extract_inputs(extract_data, extract_by_bucket)
    bucket_names = _collect_bucket_names(
        bucket,
        (
            tasks_by_bucket,
            tools_by_bucket,
            judges_by_bucket,
            audits_by_bucket,
            rollups_by_bucket,
        ),
        extracts_by_bucket,
        all_extracts,
    )
    ctx = _ThemeBuildContext(
        windows_meta={
            "days": days,
            "recent_days": recent_days,
            "baseline_days": prior_days,
            "prior_days": prior_days,
            "window_mode": window_mode,
            "as_of": observation_date.isoformat(),
        },
        observation_date=observation_date,
        extracts_by_bucket=extracts_by_bucket,
        all_extracts=all_extracts,
        extra_caveats=[*extra_caveats, *judge_caveats, *rollup_caveats],
        telemetry_audits=audits_by_bucket,
        error_clusters_by_bucket=clusters_by_bucket,
        probe_rows=probe_rows,
        rollups_by_bucket=rollups_by_bucket,
        label_markers_by_bucket=label_markers,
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
        trend_gate=themes.make_trend_gate(window_mode, as_of=observation_date),
        jev_runner=jev_runner,
    )
    return {
        "schema_version": themes.THEME_PACKET_SCHEMA_VERSION,
        "window_days": days,
        "windows": {
            "recent_days": recent_days,
            "prior_days": prior_days,
            "window_mode": window_mode,
            "as_of": observation_date.isoformat(),
        },
        "filters": {
            "bucket": bucket,
            "themes": selected_themes,
            "harness": harness,
            "since": since,
            "until": until,
            "hygiene": hygiene,
        },
        "jev_enabled": jev_runner is not None,
        "bucket_count": len(packets),
        "packets": packets,
    }
