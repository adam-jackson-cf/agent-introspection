"""PCA Q + MEWMA and control-chart drift analysis for `diagnose drift` and `diagnose summary`."""

from __future__ import annotations

from collections import defaultdict
from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from typing import Any

from agent_introspection.diagnosis import _sql, attribution_guard
from agent_introspection.diagnosis.drift_sql import (
    _MULTIVARIATE_ROWS_PER_WINDOW,
    _drift_calls_sql,
    _drift_daily_calls_sql,
    _drift_daily_tasks_sql,
    _drift_multivariate_tasks_sql,
    _drift_stop_hook_sql,
    _drift_task_strata_sql,
)
from agent_introspection.diagnosis.filters import _DriftSpec, _round_opt, _validate_bucket_class
from agent_introspection.facts import store as facts
from agent_introspection.foundation import stats as diagnose_stats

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
    rec_rated = (
        _sql.as_int(rec_calls["rated_calls"])
        if rec_calls.get("rated_calls") is not None
        else _sql.as_int(rec_calls.get("calls"))
    )
    base_rated = (
        _sql.as_int(base_calls["rated_calls"])
        if base_calls.get("rated_calls") is not None
        else _sql.as_int(base_calls.get("calls"))
    )
    sections["operational"]["call_error_rate"] = diagnose_stats.rate_comparison(
        _sql.as_int(rec_calls.get("failed_calls")),
        rec_rated,
        _sql.as_int(base_calls.get("failed_calls")),
        base_rated,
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
    calls_by_cohort: dict[tuple[str, str, str], dict[str, dict[str, Any]]]
    daily_tasks: dict[tuple[str, str, str], list[dict[str, Any]]]
    daily_calls: dict[tuple[str, str, str], list[dict[str, Any]]]


def _index_drift_rows(
    task_rows: list[dict[str, Any]],
    call_rows: list[dict[str, Any]],
    daily_task_rows: list[dict[str, Any]],
    daily_call_rows: list[dict[str, Any]],
) -> _DriftIndex:
    cohorts: dict[tuple[str, str, str], dict[str, dict[str, dict[str, Any]]]] = defaultdict(
        lambda: defaultdict(dict)
    )
    calls_by_cohort: dict[tuple[str, str, str], dict[str, dict[str, Any]]] = defaultdict(dict)
    daily_tasks: dict[tuple[str, str, str], list[dict[str, Any]]] = defaultdict(list)
    daily_calls: dict[tuple[str, str, str], list[dict[str, Any]]] = defaultdict(list)
    for row in task_rows:
        cohorts[str(row["model"]), str(row["harness"]), str(row.get("effort", ""))][
            str(row["task_type"])
        ][str(row["window"])] = row
    for row in call_rows:
        calls_by_cohort[str(row["model"]), str(row["harness"]), str(row.get("effort", ""))][
            str(row["window"])
        ] = row
    for row in daily_task_rows:
        daily_tasks[str(row["model"]), str(row["harness"]), str(row.get("effort", ""))].append(row)
    for row in daily_call_rows:
        daily_calls[str(row["model"]), str(row["harness"]), str(row.get("effort", ""))].append(row)
    return _DriftIndex(cohorts, calls_by_cohort, daily_tasks, daily_calls)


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
    call_windows = index.calls_by_cohort.get(key, {})
    base_tasks = sum(_sql.as_int(w.get("baseline", {}).get("tasks")) for w in by_type.values())
    rec_tasks = sum(_sql.as_int(w.get("recent", {}).get("tasks")) for w in by_type.values())
    metrics, watch_hits = _drift_metrics_bundle(by_type, call_windows)
    charts, cusum_hits, ewma_hits = _drift_control_charts(
        index.daily_tasks.get(key, []), index.daily_calls.get(key, [])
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


def drift(  # ruff: ignore[too-many-parameters]
    run: facts.SqlRunner,
    *,
    model: str = "",
    harness: str = "",
    bucket: str = "",
    bucket_class: str = "",
    include_unattributed: bool = False,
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
        bucket_class=_validate_bucket_class(
            bucket_class, include_unattributed=include_unattributed
        ),
        include_unattributed=include_unattributed,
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
    attr_caveats = attribution_guard.attribution_completeness_caveats(
        run,
        database=cfg.database,
        days=cfg.recent_days,
        harness=harness,
        include_unattributed=include_unattributed or cfg.bucket_class == "unattributed",
        include_all_classes=include_all_classes,
        bucket=bucket,
    )
    payload: dict[str, Any] = {
        "primary_detector": "pca_q_mewma",
        "windows": {"baseline_days": cfg.baseline_days, "recent_days": cfg.recent_days},
        "filters": {
            "model": model,
            "harness": harness,
            "bucket": bucket,
            "bucket_class": cfg.bucket_class,
            "include_unattributed": include_unattributed,
            "include_all_classes": include_all_classes,
            "by_effort": by_effort,
        },
        "alerts": alerts,
        "multivariate_drift": multivariate,
        "stop_hook_side_channel": stop_hook_side_channel,
        "models": models_out,
    }
    if attr_caveats:
        payload["data_caveats"] = attr_caveats
    return payload
