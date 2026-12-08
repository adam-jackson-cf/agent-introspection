"""Longitudinal daily rollups and share-shift regime markers for Stage 2 theme packets."""

from __future__ import annotations

import datetime as dt
from collections import Counter, defaultdict
from collections.abc import Mapping, Sequence
from typing import Any

from agent_introspection import facts
from agent_introspection.analysis import _sql, themes
from agent_introspection.analysis.theme_drift import _row_day
from agent_introspection.analysis.theme_queries import (
    _bucket_class_clause,
    _harness_clause,
    _ThemeFilterSpec,
)

_MIN_REGIME_SHARE = 0.60
_MIN_TREND_LOOKBACK_DAYS = 56


def _parse_iso_date(raw: str | None) -> dt.date | None:
    if not raw:
        return None
    epoch = themes.parse_iso_utc(raw)
    if epoch is None:
        return None
    return dt.datetime.fromtimestamp(epoch, dt.UTC).date()


def _range_exceeds_snapshot_window(
    spec: _ThemeFilterSpec,
    observation_date: dt.date,
    *,
    today: dt.date | None = None,
) -> bool:
    if spec.days > facts.SNAPSHOT_DAYS:
        return True
    now_date = today if today is not None else dt.datetime.now(dt.UTC).date()
    since_date = _parse_iso_date(spec.since)
    if since_date is not None:
        return (now_date - since_date).days > facts.SNAPSHOT_DAYS or (
            observation_date - since_date
        ).days > facts.SNAPSHOT_DAYS
    until_date = _parse_iso_date(spec.until)
    anchor_date = until_date if until_date is not None else observation_date
    start_date = anchor_date - dt.timedelta(days=spec.days)
    return (now_date - start_date).days > facts.SNAPSHOT_DAYS


def _uses_longitudinal_rollups(
    spec: _ThemeFilterSpec,
    observation_date: dt.date,
    *,
    trend_lookback_days: int = _MIN_TREND_LOOKBACK_DAYS,
    today: dt.date | None = None,
) -> bool:
    if _range_exceeds_snapshot_window(spec, observation_date, today=today):
        return True
    return not spec.since and spec.days < max(trend_lookback_days, _MIN_TREND_LOOKBACK_DAYS)


def _rollup_date_clauses(
    spec: _ThemeFilterSpec,
    *,
    lookback_days: int | None = None,
) -> list[str]:
    span = max(spec.days, lookback_days) if lookback_days is not None else spec.days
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
                    f" - INTERVAL {span} DAY"
                )
        return clauses
    return [f"date >= toDate(now(), 'UTC') - INTERVAL {span} DAY"]


def _theme_rollup_rows_sql(
    spec: _ThemeFilterSpec,
    bucket: str,
    *,
    lookback_days: int | None = None,
) -> str:
    clauses = [
        *_rollup_date_clauses(spec, lookback_days=lookback_days),
        _harness_clause(spec),
        facts.ROLLUP_NON_EMPTY_PREDICATE,
    ]
    if bucket:
        clauses.append(f"project_bucket = {facts.sql_string(bucket)}")
    if bclass_clause := _bucket_class_clause(spec):
        clauses.append(bclass_clause)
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
    sum(assistant_correction_next_tasks) AS assistant_correction_next_tasks,
    sum(v2_labelled_tasks) AS v2_labelled_tasks,
    sum(tool_calls) AS tool_calls,
    sum(failed_tool_calls) AS failed_tool_calls,
    sum(errored_tasks) AS errored_tasks,
    sum(cache_cliff_tasks) AS cache_cliff_tasks,
    sum(delegated_tasks) AS delegated_tasks,
    sum(delegated_errored_tasks) AS delegated_errored_tasks,
    sum(cost_usd) AS cost_usd,
    sum(subagent_cost_usd) AS subagent_cost_usd,
    sum(errored_cost_usd) AS errored_cost_usd,
    sum(input_tokens) AS input_tokens,
    sum(output_tokens) AS output_tokens,
    sum(subagent_tokens) AS subagent_tokens,
    sum(errored_tokens) AS errored_tokens,
    sum(structural_clean_tokens) AS structural_clean_tokens,
    sum(verified_edit_tokens) AS verified_edit_tokens,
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
    *,
    lookback_days: int | None = None,
) -> tuple[dict[str, list[dict[str, Any]]], list[dict[str, str]]]:
    try:
        rows = _sql.query_rows(
            run, _theme_rollup_rows_sql(spec, bucket, lookback_days=lookback_days)
        )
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


def _row_assistant_corrections(row: Mapping[str, Any]) -> float:
    raw_ac = row.get("assistant_correction_next_tasks")
    v2_n = max(0, _sql.as_int(row.get("v2_labelled_tasks")))
    corr_n = max(0, _sql.as_int(row.get("corrected_next_tasks")))
    if raw_ac is None:
        if v2_n > 0:
            return float(max(0, _sql.as_int(row.get("assistant_friction_next_tasks"))))
        return float(corr_n)
    ac_n = max(0, _sql.as_int(raw_ac))
    if ac_n == 0 and v2_n == 0 and corr_n > 0:
        return float(corr_n)
    return float(ac_n)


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
        "input_tokens",
        "output_tokens",
        "subagent_tokens",
        "errored_tokens",
        "structural_clean_tokens",
        "verified_edit_tokens",
        "gate_bypass_tasks",
        "env_failure_tasks",
    )
    float_fields = ("cost_usd", "subagent_cost_usd", "errored_cost_usd")
    by_day: dict[str, dict[str, float]] = {}
    for row in rollup_rows:
        day = str(row.get("date") or "")[:10]
        if len(day) != 10:
            continue
        acc = by_day.setdefault(
            day,
            {
                **dict.fromkeys(int_fields, 0.0),
                **dict.fromkeys(float_fields, 0.0),
                "assistant_correction_next_tasks": 0.0,
            },
        )
        for field_name in int_fields:
            acc[field_name] += max(0.0, float(_sql.as_int(row.get(field_name))))
        for field_name in float_fields:
            acc[field_name] += max(0.0, _sql.as_float(row.get(field_name)))
        acc["assistant_correction_next_tasks"] += _row_assistant_corrections(row)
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
        th07_num = d["assistant_correction_next_tasks"]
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
            if use_weight:
                tasks_n = _sql.as_int(row.get("tasks"))
                if tasks_n <= 0:
                    continue
                weight = tasks_n
            else:
                weight = 1
            day_counts[day][val] += weight
        markers.extend(_detect_dimension_shifts(dim, day_counts))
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
