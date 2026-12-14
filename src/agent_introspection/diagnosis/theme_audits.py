"""Telemetry audit, probe run, and labeler-version marker queries for theme packets."""

from __future__ import annotations

from collections import Counter, defaultdict
from collections.abc import Mapping
from typing import Any

from agent_introspection.diagnosis import _sql, themes
from agent_introspection.diagnosis.theme_queries import (
    _bucket_class_clause,
    _filtered_task_members,
    _harness_clause,
    _hygiene_clause,
    _task_where,
    _ThemeFilterSpec,
    _time_clauses,
    _tool_where,
)
from agent_introspection.facts import probes, project_buckets, store as facts

_HOOK_ELIGIBLE_HARNESSES = ("claude-code", "oh-my-pi")
_OUTPUT_TRUNCATION_CHARS = 2086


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
    eligible_sql = ", ".join(facts.sql_string(h) for h in _HOOK_ELIGIBLE_HARNESSES)
    task_where = f"{_task_where(spec)} AND harness IN ({eligible_sql})"
    if bucket:
        task_where += f" AND project_bucket = {facts.sql_string(bucket)}"
    bucket_expr = "if(sb.project_bucket != '', toString(sb.project_bucket), 'unattributed')"
    class_expr = "if(sb.project_bucket != '', toString(sb.bucket_class), 'unattributed')"
    hook_clauses = [
        *_time_clauses(spec, "hr.ts"),
        _harness_clause(spec, "hr."),
        f"hr.harness IN ({eligible_sql})",
        f"NOT match(hr.session_id, '{project_buckets.AUTOMATED_TEST_SESSION}')",
        "hr.session_id != ''",
    ]
    if bucket:
        hook_clauses.append(f"{bucket_expr} = {facts.sql_string(bucket)}")
    if bclass_clause := _bucket_class_clause(spec, class_expr):
        hook_clauses.append(bclass_clause)
    if _hygiene_clause(spec):
        members = _filtered_task_members(spec, bucket, "harness, session_id")
        hook_clauses.append(f"(hr.harness, hr.session_id) IN ({members})")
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
        LEFT JOIN {spec.database}.session_buckets_cache AS sb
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
        WHERE {where} AND is_subagent = 0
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
    completed_cond = "exec_status = 'completed'"
    recent_completed = f"({recent_cond}) AND {completed_cond}"
    baseline_completed = f"({baseline_cond}) AND {completed_cond}"
    where = " AND ".join(clauses)
    return f"""
WITH filtered AS (
    SELECT
        harness,
        {probes.EFFECTIVE_MODEL_SQL} AS model,
        effort,
        probe_id,
        ts,
        multiIf(
            execution_status != '', execution_status,
            JSONExtractString(details_json, 'status') = 'error',
                if(JSONExtractInt(details_json, 'exit_code') = 127, 'missing_binary', 'exec_error'),
            JSONExtractString(details_json, 'status') != '',
                JSONExtractString(details_json, 'status'),
            'completed'
        ) AS exec_status,
        toFloat64(passed) AS passed_f,
        toFloat64(proactive_passed) AS proactive_f,
        toFloat64(score) AS score_f
    FROM {spec.database}.probe_runs FINAL
    WHERE {where}
)
SELECT
    harness,
    model,
    effort,
    probe_id,
    count() AS runs,
    countIf({completed_cond}) AS completed_runs,
    countIf(exec_status = 'timeout') AS timeout_runs,
    countIf(exec_status NOT IN ('completed', 'timeout')) AS error_runs,
    avgIf(passed_f, {completed_cond}) AS pass_rate,
    avgIf(proactive_f, {completed_cond}) AS proactive_pass_rate,
    avgIf(score_f, {completed_cond}) AS mean_score,
    countIf({recent_completed}) AS recent_runs,
    avgIf(passed_f, {recent_completed}) AS recent_pass_rate,
    countIf({baseline_completed}) AS baseline_runs,
    avgIf(passed_f, {baseline_completed}) AS baseline_pass_rate,
    toString(max(ts)) AS last_run_ts
FROM filtered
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
