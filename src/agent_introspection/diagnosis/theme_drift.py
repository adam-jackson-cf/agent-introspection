"""PCA-Q / MEWMA drift detection and probe run summaries for Stage 2 theme packets."""

from __future__ import annotations

import datetime as dt
from collections import defaultdict
from collections.abc import Mapping, Sequence
from typing import Any

from agent_introspection.diagnosis import _sql
from agent_introspection.foundation import stats as diagnose_stats

_DRIFT_FEATURE_NAMES: tuple[str, ...] = (
    "mean_duration_seconds",
    "mean_tool_calls",
    "tool_failure_rate",
    "errored_rate",
    "mean_cost_usd",
    "mean_peak_input_tokens",
    "mean_min_cache_rate",
)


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
        cutoff = observation_date.isoformat()
        eligible = sorted(
            ((day, vec) for day, vec in dated_vecs if day <= cutoff),
            key=lambda item: item[0],
        )
        recent = eligible[-recent_days:]
        before = eligible[:-recent_days] if len(eligible) > recent_days else []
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


def _probe_effective_model(row: Mapping[str, Any]) -> str:
    return str(row.get("model") or row.get("response_model") or "")


def _format_probe_entry(row: Mapping[str, Any]) -> tuple[dict[str, Any], int, int, float | None]:
    runs = _sql.as_int(row.get("runs"))
    completed = (
        _sql.as_int(row["completed_runs"]) if row.get("completed_runs") is not None else runs
    )
    pass_rate = _sql.as_opt_float(row.get("pass_rate")) if completed > 0 else None
    proactive_rate = _sql.as_opt_float(row.get("proactive_pass_rate")) if completed > 0 else None
    rec_runs = _sql.as_int(row.get("recent_runs"))
    base_runs = _sql.as_int(row.get("baseline_runs"))
    rec_rate = _sql.as_opt_float(row.get("recent_pass_rate")) if rec_runs > 0 else None
    base_rate = _sql.as_opt_float(row.get("baseline_pass_rate")) if base_runs > 0 else None
    delta = (
        round(rec_rate - base_rate, 4) if rec_rate is not None and base_rate is not None else None
    )
    entry = {
        "probe_id": str(row.get("probe_id") or ""),
        "harness": str(row.get("harness") or ""),
        "model": _probe_effective_model(row),
        "effort": str(row.get("effort") or ""),
        "runs": runs,
        "completed_runs": completed,
        "timeout_runs": _sql.as_int(row.get("timeout_runs")),
        "error_runs": _sql.as_int(row.get("error_runs")),
        "pass_rate": round(pass_rate, 4) if pass_rate is not None else None,
        "proactive_pass_rate": round(proactive_rate, 4) if proactive_rate is not None else None,
        "recent_runs": rec_runs,
        "recent_pass_rate": round(rec_rate, 4) if rec_rate is not None else None,
        "baseline_runs": base_runs,
        "baseline_pass_rate": round(base_rate, 4) if base_rate is not None else None,
        "pass_rate_delta": delta,
        "last_run_ts": str(row.get("last_run_ts") or ""),
    }
    return entry, runs, completed, pass_rate


def _summarize_bucket_probes(
    root_tasks: Sequence[Mapping[str, Any]],
    probe_rows: Sequence[Mapping[str, Any]],
) -> dict[str, Any]:
    cohort_pairs = {
        (str(t.get("harness") or ""), _probe_effective_model(t))
        for t in root_tasks
        if t.get("harness") and _probe_effective_model(t)
    }
    matched = [
        row
        for row in probe_rows
        if (str(row.get("harness") or ""), _probe_effective_model(row)) in cohort_pairs
    ]
    if not matched:
        return {
            "available": False,
            "total_runs": 0,
            "completed_runs": 0,
            "pass_rate": None,
            "probes": [],
        }
    total_runs = 0
    total_completed = 0
    weighted_pass = 0.0
    probes_out: list[dict[str, Any]] = []
    for row in matched:
        entry, runs, completed, pass_rate = _format_probe_entry(row)
        total_runs += runs
        total_completed += completed
        if completed > 0 and pass_rate is not None:
            weighted_pass += pass_rate * completed
        probes_out.append(entry)
    return {
        "available": total_completed > 0,
        "total_runs": total_runs,
        "completed_runs": total_completed,
        "pass_rate": round(weighted_pass / total_completed, 4) if total_completed > 0 else None,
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
    *,
    windows_meta: Mapping[str, Any],
    observation_date: dt.date,
    probe_rows: Sequence[Mapping[str, Any]],
) -> dict[str, Any]:
    window_mode = str(windows_meta.get("window_mode") or "calendar")
    recent_days = _sql.as_int(windows_meta.get("recent_days"), 14)
    prior_days = _sql.as_int(windows_meta.get("prior_days"), 42)
    root_tasks = [t for t in task_rows if not _is_subagent_row(t)]
    by_stratum = _daily_stratum_vectors(root_tasks)
    strata_out: list[dict[str, Any]] = []
    for (h_name, m_name, effort_val), series in by_stratum.items():
        base_vecs, obs_vecs, obs_days = _split_drift_windows(
            series,
            window_mode=window_mode,
            recent_days=recent_days,
            prior_days=prior_days,
            observation_date=observation_date,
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
    probe_summary = _summarize_bucket_probes(root_tasks, probe_rows)
    return {
        "status": _resolve_drift_overall_status(strata_out, probe_summary),
        "window_mode": window_mode,
        "feature_names": list(_DRIFT_FEATURE_NAMES),
        "strata": strata_out,
        "probe_runs": probe_summary,
    }
