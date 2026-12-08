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
    column: str = "date",
) -> list[str]:
    span = max(spec.days, lookback_days) if lookback_days is not None else spec.days
    if spec.since or spec.until:
        clauses: list[str] = []
        if spec.since:
            lit = facts.sql_string(spec.since)
            clauses.append(f"{column} >= toDate(parseDateTime64BestEffort({lit}, 6, 'UTC'))")
        if spec.until:
            lit = facts.sql_string(spec.until)
            clauses.append(f"{column} <= toDate(parseDateTime64BestEffort({lit}, 6, 'UTC'))")
            if not spec.since:
                clauses.append(
                    f"{column} >= toDate(parseDateTime64BestEffort({lit}, 6, 'UTC'))"
                    f" - INTERVAL {span} DAY"
                )
        return clauses
    return [f"{column} >= toDate(now(), 'UTC') - INTERVAL {span} DAY"]


_ROLLUP_SUM_COLUMNS = (
    "tasks",
    "edited_source_tasks",
    "verified_tasks",
    "abandoned_red_verify_tasks",
    "ended_on_failed_tool_tasks",
    "post_edit_vcs_diff_tasks",
    "error_burst_tasks",
    "edit_ping_pong_tasks",
    "ignored_instruction_tasks",
    "missed_context_tasks",
    "labelled_tasks",
    "corrected_next_tasks",
    "corrected_next_den",
    "assistant_friction_next_tasks",
    "env_friction_next_tasks",
    "proactive_gap_next_tasks",
    "proactive_gap_next_den",
    "assistant_correction_next_tasks",
    "v2_labelled_tasks",
    "v2_followup_labelled_tasks",
    "v2_assistant_correction_next_tasks",
    "tool_calls",
    "failed_tool_calls",
    "explicit_outcome_calls",
    "verify_calls",
    "zero_edit_verify_flakes",
    "duplicate_exact_rereads",
    "compaction_count",
    "inferred_compaction_count",
    "sidecar_judge_calls",
    "sidecar_judge_seconds",
    "sidecar_judge_cost_usd",
    "sidecar_judge_fired",
    "errored_tasks",
    "interrupted_tasks",
    "steered_tasks",
    "interrupt_observed_tasks",
    "steer_observed_tasks",
    "cache_cliff_tasks",
    "delegated_tasks",
    "delegated_errored_tasks",
    "delegations",
    "cost_usd",
    "subagent_cost_usd",
    "errored_cost_usd",
    "failure_recovery_seconds",
    "failure_recovery_tokens",
    "cache_creation_5m_tokens",
    "cache_creation_1h_tokens",
    "input_tokens",
    "output_tokens",
    "subagent_tokens",
    "errored_tokens",
    "structural_clean_tokens",
    "verified_edit_tokens",
    "gate_bypasses",
    "gate_bypass_tasks",
    "env_failure_calls",
    "env_failure_tasks",
    "duration_seconds",
)

_ROLLUP_SUPPORTED_HYGIENE_MODES = frozenset({"clean_only", "clean_interactive"})


def _theme_rollup_rows_sql(
    spec: _ThemeFilterSpec,
    bucket: str,
    *,
    lookback_days: int | None = None,
) -> str:
    clauses = [
        *_rollup_date_clauses(spec, lookback_days=lookback_days, column="r.date"),
        _harness_clause(spec, "r."),
        facts.rollup_non_empty_predicate("r."),
    ]
    if bucket:
        clauses.append(f"r.project_bucket = {facts.sql_string(bucket)}")
    if bclass_clause := _bucket_class_clause(spec, "r.bucket_class"):
        clauses.append(bclass_clause)
    if spec.hygiene in _ROLLUP_SUPPORTED_HYGIENE_MODES:
        clauses.append("r.is_clean_interactive = 1")
    where = " AND ".join(clauses)
    sums = ",\n".join(f"    sum(r.{col}) AS {col}" for col in _ROLLUP_SUM_COLUMNS)
    return f"""
SELECT
    toString(r.date) AS date,
    if(r.project_bucket != '', toString(r.project_bucket), 'unattributed') AS project_bucket,
    anyIf(toString(r.bucket_class), r.bucket_class != '') AS bucket_class,
    toString(r.harness) AS harness,
    toString(r.model) AS model,
    toString(r.effort) AS effort,
    toString(r.service_tier) AS service_tier,
{sums}
FROM {spec.database}.daily_anchor_rollups AS r FINAL
WHERE {where}
GROUP BY date, project_bucket, harness, model, effort, service_tier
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
    if spec.hygiene and spec.hygiene not in _ROLLUP_SUPPORTED_HYGIENE_MODES:
        caveat = {
            "code": "daily_anchor_rollups_hygiene_unsupported",
            "severity": "warning",
            "message": themes.sanitize_text(
                f"Daily rollups cannot apply hygiene={spec.hygiene}; longitudinal trends use "
                f"only the {facts.SNAPSHOT_DAYS}-day snapshot tasks."
            ),
        }
        return {}, [caveat]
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
    if max(0, _sql.as_int(row.get("v2_followup_labelled_tasks"))) > 0:
        return float(max(0, _sql.as_int(row.get("v2_assistant_correction_next_tasks"))))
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


def _row_explicit_outcome_calls(row: Mapping[str, Any]) -> float:
    explicit = max(0, _sql.as_int(row.get("explicit_outcome_calls")))
    if explicit > 0:
        return float(explicit)
    tool_calls = max(0, _sql.as_int(row.get("tool_calls")))
    return float(tool_calls) if tool_calls > 0 else 0.0


def _filter_rollups_to_requested_window(
    rollup_rows: Sequence[Mapping[str, Any]],
    spec: _ThemeFilterSpec,
    observation_date: dt.date,
) -> list[Mapping[str, Any]]:
    if not rollup_rows:
        return []
    end_date = _parse_iso_date(spec.until) or observation_date
    start_date = _parse_iso_date(spec.since) or (end_date - dt.timedelta(days=spec.days))
    start_iso = start_date.isoformat()
    end_iso = end_date.isoformat()
    return [
        row
        for row in rollup_rows
        if len(day := str(row.get("date") or "")[:10]) == 10 and start_iso <= day <= end_iso
    ]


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
        "v2_followup_labelled_tasks",
        "v2_assistant_correction_next_tasks",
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
                "explicit_outcome_calls": 0.0,
            },
        )
        for field_name in int_fields:
            acc[field_name] += max(0.0, float(_sql.as_int(row.get(field_name))))
        for field_name in float_fields:
            acc[field_name] += max(0.0, _sql.as_float(row.get(field_name)))
        acc["assistant_correction_next_tasks"] += _row_assistant_corrections(row)
        acc["explicit_outcome_calls"] += _row_explicit_outcome_calls(row)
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
        if d["v2_followup_labelled_tasks"] > 0.0:
            th07_num = d["v2_assistant_correction_next_tasks"]
            th07_den = d["v2_followup_labelled_tasks"]
        else:
            th07_num = d["assistant_correction_next_tasks"]
            th07_den = d["corrected_next_den"]
        th07_tasks = round(th07_den)
        unattr_num = d["tasks"] if bucket_name == "unattributed" else 0.0
        specs: tuple[tuple[str, tuple[float, float, int, bool]], ...] = (
            ("TH-01", (d["abandoned_red_verify_tasks"], d["tasks"], tasks_n, False)),
            ("TH-02", (d["ignored_instruction_tasks"], d["corrected_next_den"], corr_den, False)),
            ("TH-03", (d["failed_tool_calls"], d["explicit_outcome_calls"], tasks_n, False)),
            ("TH-04", (d["errored_tasks"], d["tasks"], tasks_n, False)),
            ("TH-05", (d["cache_cliff_tasks"], d["tasks"], tasks_n, False)),
            ("TH-06", (d["delegated_errored_tasks"], d["delegated_tasks"], del_n, False)),
            ("TH-07", (th07_num, th07_den, th07_tasks, False)),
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
