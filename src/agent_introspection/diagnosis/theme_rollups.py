"""Longitudinal daily rollups and share-shift regime markers for Stage 2 theme packets."""

from __future__ import annotations

import datetime as dt
from collections import Counter, defaultdict
from collections.abc import Mapping, Sequence
from typing import Any

from agent_introspection.diagnosis import _sql, themes, trends
from agent_introspection.diagnosis.theme_drift import _row_day
from agent_introspection.diagnosis.theme_queries import (
    _bucket_class_clause,
    _harness_clause,
    _ThemeFilterSpec,
)
from agent_introspection.facts import store as facts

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
    window_mode: str = "calendar",
    today: dt.date | None = None,
) -> bool:
    if _range_exceeds_snapshot_window(spec, observation_date, today=today):
        return True
    if window_mode == "active_days":
        return True
    required = max(trend_lookback_days, _MIN_TREND_LOOKBACK_DAYS)
    since_date = _parse_iso_date(spec.since)
    if since_date is not None:
        return (observation_date - since_date).days + 1 < required
    return spec.days < required


def _rollup_date_clauses(
    spec: _ThemeFilterSpec,
    *,
    lookback_days: int | None = None,
    unbounded_lookback: bool = False,
    column: str = "date",
) -> list[str]:
    span = max(spec.days, lookback_days) if lookback_days is not None else spec.days
    if spec.since or spec.until:
        clauses: list[str] = []
        if spec.since and not unbounded_lookback:
            since_lit = facts.sql_string(spec.since)
            if lookback_days is not None:
                anchor_expr = (
                    f"toDate(parseDateTime64BestEffort({facts.sql_string(spec.until)}, 6, 'UTC'))"
                    if spec.until
                    else "toDate(now(), 'UTC')"
                )
                clauses.append(
                    f"{column} >= least("
                    f"toDate(parseDateTime64BestEffort({since_lit}, 6, 'UTC')), "
                    f"{anchor_expr} - INTERVAL {max(1, span) - 1} DAY)"
                )
            else:
                clauses.append(
                    f"{column} >= toDate(parseDateTime64BestEffort({since_lit}, 6, 'UTC'))"
                )
        if spec.until:
            lit = facts.sql_string(spec.until)
            clauses.append(f"{column} <= toDate(parseDateTime64BestEffort({lit}, 6, 'UTC'))")
            if not spec.since and not unbounded_lookback:
                clauses.append(
                    f"{column} >= toDate(parseDateTime64BestEffort({lit}, 6, 'UTC'))"
                    f" - INTERVAL {max(1, span) - 1} DAY"
                )
        return clauses
    if unbounded_lookback:
        return [f"{column} <= toDate(now(), 'UTC')"]
    return [f"{column} >= toDate(now(), 'UTC') - INTERVAL {max(1, span) - 1} DAY"]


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
    "unclassified_correction_tasks",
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
    "cached_input",
    "cache_creation_input",
    "cache_write_observed_tasks",
    "instruction_load_calls",
    "output_tokens",
    "subagent_tokens",
    "errored_tokens",
    "structural_clean_tokens",
    "verified_edit_tokens",
    "gate_bypasses",
    "gate_bypass_tasks",
    "policy_blocked_calls",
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
    unbounded_lookback: bool = False,
) -> str:
    clauses = [
        *_rollup_date_clauses(
            spec,
            lookback_days=lookback_days,
            unbounded_lookback=unbounded_lookback,
            column="r.date",
        ),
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
    unbounded_lookback: bool = False,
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
            run,
            _theme_rollup_rows_sql(
                spec,
                bucket,
                lookback_days=lookback_days,
                unbounded_lookback=unbounded_lookback,
            ),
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
    if explicit > 0 or max(0, _sql.as_int(row.get("policy_blocked_calls"))) > 0:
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


_ROLLUP_INT_FIELDS: tuple[str, ...] = (
    "tasks",
    "abandoned_red_verify_tasks",
    "ignored_instruction_tasks",
    "corrected_next_tasks",
    "corrected_next_den",
    "assistant_friction_next_tasks",
    "v2_labelled_tasks",
    "unclassified_correction_tasks",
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
    "gate_bypasses",
    "gate_bypass_tasks",
    "policy_blocked_calls",
    "env_failure_tasks",
    "th13_affected_calls",
    "compromise_affected_calls",
    "compromise_secret_exposures",
    "compromise_sensitive_access",
)
_ROLLUP_FLOAT_FIELDS: tuple[str, ...] = ("cost_usd", "subagent_cost_usd", "errored_cost_usd")


def _empty_rollup_acc() -> dict[str, float]:
    return {
        **dict.fromkeys(_ROLLUP_INT_FIELDS, 0.0),
        **dict.fromkeys(_ROLLUP_FLOAT_FIELDS, 0.0),
        "assistant_correction_next_tasks": 0.0,
        "explicit_outcome_calls": 0.0,
    }


def _aggregate_rollups_by_day(
    rollup_rows: Sequence[Mapping[str, Any]],
) -> dict[str, dict[str, float]]:
    by_day: dict[str, dict[str, float]] = {}
    for row in rollup_rows:
        day = str(row.get("date") or row.get("day") or "")[:10]
        if len(day) != 10:
            continue
        acc = by_day.setdefault(day, _empty_rollup_acc())
        for field_name in _ROLLUP_INT_FIELDS:
            acc[field_name] += max(0.0, float(_sql.as_int(row.get(field_name))))
        for field_name in _ROLLUP_FLOAT_FIELDS:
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


def _has_unified_th13_rows(safety_daily_rows: Sequence[Mapping[str, Any]]) -> bool:
    return any(row.get("th13_affected_calls") is not None for row in safety_daily_rows)


def _safety_daily_affected_calls(row: Mapping[str, Any]) -> float:
    if row.get("compromise_affected_calls") is not None:
        return max(0.0, float(_sql.as_int(row.get("compromise_affected_calls"))))
    sec = max(0.0, float(_sql.as_int(row.get("compromise_secret_exposures"))))
    sens = max(0.0, float(_sql.as_int(row.get("compromise_sensitive_access"))))
    return sec + sens


def _merge_safety_daily_into_by_day(
    by_day: dict[str, dict[str, float]],
    safety_daily_rows: Sequence[Mapping[str, Any]],
) -> None:
    unified = _has_unified_th13_rows(safety_daily_rows)
    if unified:
        for acc in by_day.values():
            acc["_unified_th13"] = 1.0
    for row in safety_daily_rows:
        day = str(row.get("date") or row.get("day") or "")[:10]
        if len(day) != 10:
            continue
        if unified:
            th13 = max(0.0, float(_sql.as_int(row.get("th13_affected_calls"))))
            if th13 <= 0.0:
                continue
            acc = by_day.setdefault(day, _empty_rollup_acc())
            acc["_unified_th13"] = 1.0
            acc["th13_affected_calls"] += th13
            continue
        affected = _safety_daily_affected_calls(row)
        if affected <= 0.0:
            continue
        acc = by_day.setdefault(day, _empty_rollup_acc())
        acc["compromise_affected_calls"] += affected


def _daily_series_from_rollups(
    bucket_name: str,
    rollup_rows: Sequence[Mapping[str, Any]],
    safety_daily_rows: Sequence[Mapping[str, Any]] = (),
) -> dict[str, list[dict[str, Any]]]:
    if not rollup_rows and not safety_daily_rows:
        return {}
    by_day = _aggregate_rollups_by_day(rollup_rows)
    if safety_daily_rows:
        _merge_safety_daily_into_by_day(by_day, safety_daily_rows)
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
        th13_num = (
            d.get("th13_affected_calls", 0.0)
            if d.get("_unified_th13", 0.0) > 0.0
            else (d["policy_blocked_calls"] + d["gate_bypasses"] + d["compromise_affected_calls"])
        )
        th13_den = max(d["tool_calls"], th13_num)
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
            ("TH-13", (th13_num, th13_den, tasks_n, False)),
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


_PORTFOLIO_THEME_META: tuple[tuple[str, str, str, bool], ...] = (
    ("TH-01", "abandoned_red_verify_rate", "tasks", False),
    ("TH-02", "ignored_instruction_rate", "tasks", False),
    ("TH-03", "tool_failure_rate", "calls", False),
    ("TH-04", "errored_task_rate", "tasks", False),
    ("TH-05", "cache_cliff_rate", "tasks", False),
    ("TH-06", "delegated_error_rate", "tasks", False),
    ("TH-07", "assistant_correction_rate", "tasks", False),
    ("TH-09", "errored_token_share", "tokens", True),
    ("TH-10", "gate_bypass_rate", "tasks", False),
    ("TH-11", "env_friction_rate", "tasks", False),
    ("TH-12", "unclassified_correction_rate", "tasks", False),
    ("TH-13", "safety_guard_rate", "calls", False),
)
_POCKET_MIN_DEN = 10


def _th07_portfolio_pair(d: Mapping[str, float]) -> tuple[float, float, int]:
    if d["v2_followup_labelled_tasks"] > 0.0:
        den = d["v2_followup_labelled_tasks"]
        return (d["v2_assistant_correction_next_tasks"], den, round(den))
    den = d["corrected_next_den"]
    return (d["assistant_correction_next_tasks"], den, round(den))


def _th09_portfolio_pair(d: Mapping[str, float]) -> tuple[float, float, int]:
    tot_tok = d["input_tokens"] + d["output_tokens"]
    tasks_n = round(d["tasks"])
    if tot_tok > 0.0:
        return (d["errored_tokens"], tot_tok, tasks_n)
    return (d["errored_cost_usd"], d["cost_usd"], tasks_n)


def _portfolio_theme_pair(d: Mapping[str, float], theme_id: str) -> tuple[float, float, int]:
    tasks_n = round(d["tasks"])
    pairs: dict[str, tuple[float, float, int]] = {
        "TH-01": (d["abandoned_red_verify_tasks"], d["tasks"], tasks_n),
        "TH-02": (
            d["ignored_instruction_tasks"],
            d["corrected_next_den"],
            round(d["corrected_next_den"]),
        ),
        "TH-03": (d["failed_tool_calls"], d["explicit_outcome_calls"], tasks_n),
        "TH-04": (d["errored_tasks"], d["tasks"], tasks_n),
        "TH-05": (d["cache_cliff_tasks"], d["tasks"], tasks_n),
        "TH-06": (
            d["delegated_errored_tasks"],
            d["delegated_tasks"],
            round(d["delegated_tasks"]),
        ),
        "TH-07": _th07_portfolio_pair(d),
        "TH-09": _th09_portfolio_pair(d),
        "TH-10": (d["gate_bypass_tasks"], d["tasks"], tasks_n),
        "TH-11": (d["env_failure_tasks"], d["tasks"], tasks_n),
        "TH-12": (
            d["unclassified_correction_tasks"],
            d["corrected_next_tasks"],
            round(d["corrected_next_tasks"]),
        ),
        "TH-13": (
            (d.get("_th13_num", 0.0), d["_th13_den"], tasks_n)
            if "_th13_den" in d
            else (
                th13_num := (
                    d.get("th13_affected_calls", 0.0)
                    if d.get("_unified_th13", 0.0) > 0.0
                    else (
                        d["policy_blocked_calls"]
                        + d["gate_bypasses"]
                        + d.get("compromise_affected_calls", 0.0)
                    )
                ),
                max(d["tool_calls"], th13_num),
                tasks_n,
            )
        ),
    }
    return pairs[theme_id]


def _bucket_pocket_summary(
    by_bucket: Mapping[str, Mapping[str, float]],
    theme_id: str,
    den_unit: str,
    min_den: int,
) -> dict[str, Any]:
    qualified: list[tuple[str, float, float]] = []
    for bucket_name, totals in by_bucket.items():
        if not bucket_name:
            continue
        num, den, tasks_n = _portfolio_theme_pair(totals, theme_id)
        if den <= 0.0:
            continue
        ok = (tasks_n >= min_den) if den_unit == "tokens" else (den >= min_den)
        if ok:
            qualified.append((bucket_name, num / den, den))
    if not qualified:
        return {
            "qualifying_projects": 0,
            "best_bucket": None,
            "best_rate": None,
            "worst_bucket": None,
            "worst_rate": None,
            "spread_pp": None,
        }
    best = min(qualified, key=lambda x: (x[1], -x[2], x[0]))
    if len(qualified) == 1:
        return {
            "qualifying_projects": 1,
            "best_bucket": best[0],
            "best_rate": round(best[1], 6),
            "worst_bucket": None,
            "worst_rate": None,
            "spread_pp": 0.0,
        }
    worst = min(qualified, key=lambda x: (-x[1], -x[2], x[0]))
    if worst[1] <= best[1]:
        return {
            "qualifying_projects": len(qualified),
            "best_bucket": best[0],
            "best_rate": round(best[1], 6),
            "worst_bucket": None,
            "worst_rate": None,
            "spread_pp": 0.0,
        }
    return {
        "qualifying_projects": len(qualified),
        "best_bucket": best[0],
        "best_rate": round(best[1], 6),
        "worst_bucket": worst[0],
        "worst_rate": round(worst[1], 6),
        "spread_pp": round(100.0 * (worst[1] - best[1]), 2),
    }


def _scope_rows_by_bucket(
    rows: Sequence[Mapping[str, Any]],
    start_iso: str,
    end_iso: str,
) -> dict[str, list[Mapping[str, Any]]]:
    scoped: dict[str, list[Mapping[str, Any]]] = defaultdict(list)
    for row in rows:
        day = str(row.get("date") or row.get("day") or "")[:10]
        bname = str(row.get("project_bucket") or "").strip()
        if len(day) == 10 and start_iso <= day <= end_iso and bname:
            scoped[bname].append(row)
    return scoped


def _merge_bucket_days(
    rollup_rows: Sequence[Mapping[str, Any]],
    safety_rows: Sequence[Mapping[str, Any]],
    *,
    unified: bool,
) -> dict[str, float]:
    by_day = _aggregate_rollups_by_day(rollup_rows)
    if unified:
        for day_vals in by_day.values():
            day_vals["_unified_th13"] = 1.0
    if safety_rows:
        _merge_safety_daily_into_by_day(by_day, safety_rows)
    merged: dict[str, float] = defaultdict(float)
    th13_num_total = 0.0
    th13_den_total = 0.0
    for day_vals in by_day.values():
        for key, val in day_vals.items():
            if key != "_unified_th13":
                merged[key] += val
        day_num, day_den, _ = _portfolio_theme_pair(day_vals, "TH-13")
        th13_num_total += day_num
        th13_den_total += day_den
    if unified:
        merged["_unified_th13"] = 1.0
    merged["_th13_num"] = th13_num_total
    merged["_th13_den"] = th13_den_total
    return dict(merged)


def _aggregate_rollups_by_bucket(
    rollup_rows: Sequence[Mapping[str, Any]],
    *,
    start_iso: str,
    end_iso: str,
    safety_daily_rows: Sequence[Mapping[str, Any]] = (),
) -> dict[str, dict[str, float]]:
    scoped = _scope_rows_by_bucket(rollup_rows, start_iso, end_iso)
    scoped_safety = _scope_rows_by_bucket(safety_daily_rows, start_iso, end_iso)
    unified = _has_unified_th13_rows(safety_daily_rows)
    return {
        bname: _merge_bucket_days(
            scoped.get(bname, ()),
            scoped_safety.get(bname, ()),
            unified=unified,
        )
        for bname in sorted(set(scoped) | set(scoped_safety))
    }


def _portfolio_daily_points(
    by_day: Mapping[str, Mapping[str, float]],
    theme_id: str,
    *,
    continuous: bool,
) -> list[dict[str, Any]]:
    points: list[dict[str, Any]] = []
    for day, d in sorted(by_day.items()):
        num, den, tasks_n = _portfolio_theme_pair(d, theme_id)
        if den <= 0.0:
            continue
        pt: dict[str, Any] = {
            "date": day,
            "numerator": num,
            "denominator": den,
            "tasks": tasks_n,
        }
        if continuous:
            pt["weight_kind"] = "continuous"
        points.append(pt)
    return points


def _attach_portfolio_extras(
    entry: dict[str, Any],
    theme_id: str,
    pocket_totals: Mapping[str, float],
) -> None:
    if theme_id == "TH-09":
        tot_usd = pocket_totals.get("cost_usd", 0.0)
        entry["errored_spend_share"] = (
            round(pocket_totals.get("errored_cost_usd", 0.0) / tot_usd, 6)
            if tot_usd > 0.0
            else None
        )
    elif theme_id == "TH-12":
        tot_tasks = pocket_totals.get("tasks", 0.0)
        entry["unattributed_rate"] = (
            round(pocket_totals.get("_unattributed_tasks", 0.0) / tot_tasks, 6)
            if tot_tasks > 0.0
            else None
        )


def _aggregate_rollups_by_bucket_days(
    rollup_rows: Sequence[Mapping[str, Any]],
    *,
    allowed_days: set[str],
    safety_daily_rows: Sequence[Mapping[str, Any]] = (),
) -> dict[str, dict[str, float]]:
    scoped: dict[str, list[Mapping[str, Any]]] = defaultdict(list)
    for row in rollup_rows:
        day = str(row.get("date") or row.get("day") or "")[:10]
        bname = str(row.get("project_bucket") or "").strip()
        if day in allowed_days and bname:
            scoped[bname].append(row)
    scoped_safety: dict[str, list[Mapping[str, Any]]] = defaultdict(list)
    for row in safety_daily_rows:
        day = str(row.get("date") or row.get("day") or "")[:10]
        bname = str(row.get("project_bucket") or "").strip()
        if day in allowed_days and bname:
            scoped_safety[bname].append(row)
    unified = _has_unified_th13_rows(safety_daily_rows)
    return {
        bname: _merge_bucket_days(
            scoped.get(bname, ()),
            scoped_safety.get(bname, ()),
            unified=unified,
        )
        for bname in sorted(set(scoped) | set(scoped_safety))
    }


def _portfolio_theme_entry(
    theme_meta: tuple[str, str, str, bool],
    by_day: Mapping[str, Mapping[str, float]],
    pocket_ctx: tuple[
        Mapping[str, Mapping[str, float]],
        Mapping[str, float],
        tuple[Sequence[Mapping[str, Any]], Sequence[Mapping[str, Any]]] | None,
    ],
    options: tuple[str, int, int, dt.date, int],
) -> dict[str, Any]:
    theme_id, metric, den_unit, continuous = theme_meta
    window_mode, recent_days, prior_days, end_day, min_pocket_den = options
    points = _portfolio_daily_points(by_day, theme_id, continuous=continuous)
    gate = trends.classify_trend(
        points,
        metric_kind="rate",
        weight_kind="continuous" if continuous else "counts",
        lower_is_better=True,
        window_mode=window_mode,
        recent_days=recent_days,
        prior_days=prior_days,
        as_of=end_day,
    )
    recent_win, _ = (
        trends.select_active_day_windows
        if window_mode == "active_days"
        else trends._select_calendar_windows
    )(points, recent_days=recent_days, prior_days=prior_days, as_of=end_day)
    by_bucket = (
        _aggregate_rollups_by_bucket_days(
            pocket_ctx[2][0],
            allowed_days={str(pt["date"]) for pt in recent_win},
            safety_daily_rows=pocket_ctx[2][1],
        )
        if window_mode == "active_days" and pocket_ctx[2] is not None
        else pocket_ctx[0]
    )
    entry: dict[str, Any] = {
        "theme_id": theme_id,
        "title": themes.THEME_REGISTRY[theme_id].title,
        "metric": metric,
        "den_unit": den_unit,
        "state": gate["trend_state"],
        "priority_route": gate["priority_route"],
        "recent_rate": gate["recent_rate"],
        "prior_rate": gate["prior_rate"],
        "rate_ratio": gate["rate_ratio"],
        "recent_tasks": sum(int(pt["tasks"]) for pt in recent_win),
        "recent_den": round(sum(float(pt["denominator"]) for pt in recent_win), 4),
        "active_days": gate["active_days"],
        "total_tasks": gate["total_tasks"],
        **_bucket_pocket_summary(by_bucket, theme_id, den_unit, min_pocket_den),
    }
    _attach_portfolio_extras(entry, theme_id, pocket_ctx[1])
    return entry


def _unavailable_portfolio_th13_entry(
    theme_meta: tuple[str, str, str, bool],
    by_day: Mapping[str, Mapping[str, float]],
    options: tuple[str, int, int, dt.date, int],
    caveats: Sequence[Mapping[str, Any]],
) -> dict[str, Any]:
    theme_id, metric, den_unit, continuous = theme_meta
    window_mode, recent_days, prior_days, end_day, _ = options
    points = _portfolio_daily_points(by_day, theme_id, continuous=continuous)
    recent_win, prior_win = (
        trends.select_active_day_windows
        if window_mode == "active_days"
        else trends._select_calendar_windows
    )(points, recent_days=recent_days, prior_days=prior_days, as_of=end_day)
    ordered = [*prior_win, *recent_win]
    return {
        "theme_id": theme_id,
        "title": themes.THEME_REGISTRY[theme_id].title,
        "metric": metric,
        "den_unit": den_unit,
        "status": "unavailable",
        "state": "unavailable",
        "priority_route": "hold_low_n",
        "recent_rate": None,
        "prior_rate": None,
        "rate_ratio": None,
        "recent_tasks": sum(int(pt["tasks"]) for pt in recent_win),
        "recent_den": round(sum(float(pt["denominator"]) for pt in recent_win), 4),
        "active_days": len(ordered),
        "total_tasks": sum(int(pt["tasks"]) for pt in ordered),
        "qualifying_projects": 0,
        "best_bucket": None,
        "best_rate": None,
        "worst_bucket": None,
        "worst_rate": None,
        "spread_pp": None,
        "data_caveats": [dict(c) for c in caveats],
    }


def compute_portfolio_theme_health(  # ruff: ignore[too-many-parameters]
    rollup_rows: Sequence[Mapping[str, Any]],
    *,
    safety_daily_rows: Sequence[Mapping[str, Any]] = (),
    safety_daily_available: bool = True,
    safety_daily_caveats: Sequence[Mapping[str, Any]] = (),
    pocket_days: int = 14,
    window_mode: str = "calendar",
    recent_days: int = trends.DEFAULT_RECENT_DAYS,
    prior_days: int = trends.DEFAULT_PRIOR_DAYS,
    as_of: dt.date | None = None,
    min_pocket_den: int = _POCKET_MIN_DEN,
) -> list[dict[str, Any]]:
    """Compute portfolio-wide TH-01..TH-13 health trends and Best/Worst project pockets."""
    end_day = as_of or dt.datetime.now(dt.UTC).date()
    by_day = _aggregate_rollups_by_day(rollup_rows)
    if safety_daily_available and safety_daily_rows:
        _merge_safety_daily_into_by_day(by_day, safety_daily_rows)
    pocket_start = (end_day - dt.timedelta(days=max(1, pocket_days) - 1)).isoformat()
    by_bucket = _aggregate_rollups_by_bucket(
        rollup_rows,
        start_iso=pocket_start,
        end_iso=end_day.isoformat(),
        safety_daily_rows=safety_daily_rows if safety_daily_available else (),
    )
    pocket_totals: dict[str, float] = defaultdict(float)
    for bname, vals in by_bucket.items():
        if bname == "unattributed":
            pocket_totals["_unattributed_tasks"] += vals.get("tasks", 0.0)
        for key, val in vals.items():
            pocket_totals[key] += val
    options = (window_mode, recent_days, prior_days, end_day, min_pocket_den)
    default_caveats = (
        list(safety_daily_caveats)
        if safety_daily_caveats
        else [
            {
                "code": "safety_daily_unavailable",
                "severity": "warning",
                "message": (
                    "Safety daily aggregation query failed; TH-13 portfolio trend and pockets "
                    "are unavailable rather than substituting zero."
                ),
            }
        ]
    )
    active_pocket_source = (
        (rollup_rows, safety_daily_rows if safety_daily_available else ())
        if window_mode == "active_days"
        else None
    )
    pocket_ctx = (by_bucket, pocket_totals, active_pocket_source)
    return [
        (
            _unavailable_portfolio_th13_entry(meta, by_day, options, default_caveats)
            if meta[0] == "TH-13" and not safety_daily_available
            else _portfolio_theme_entry(meta, by_day, pocket_ctx, options)
        )
        for meta in _PORTFOLIO_THEME_META
    ]
