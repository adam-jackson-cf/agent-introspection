from __future__ import annotations

import datetime as dt
import math
import statistics
from collections import Counter
from collections.abc import Mapping, Sequence
from typing import Any, Final

from agent_introspection.foundation.stats import wilson_interval as wilson_interval

MIN_TREND_TASKS: Final[int] = 20
MIN_TREND_ACTIVE_DAYS: Final[int] = 14
DEFAULT_RECENT_DAYS: Final[int] = 14
DEFAULT_PRIOR_DAYS: Final[int] = 42

MK_ALPHA: Final[float] = 0.05
RATE_MIN_REL_CHANGE: Final[float] = 0.30
RATE_MIN_ABS_CHANGE: Final[float] = 0.05
RATE_RESOLVED_REDUCTION: Final[float] = 0.70
RATE_RESOLVED_NEAR_ZERO_REDUCTION: Final[float] = 0.50
RATE_RESOLVED_NEAR_ZERO_MAX: Final[float] = 0.05
CONTINUOUS_WORSEN_REL: Final[float] = 0.25
CONTINUOUS_IMPROVE_REL: Final[float] = 0.20
CONTINUOUS_RESOLVED_REL: Final[float] = 0.50
SPIKE_MAX_FRACTION: Final[float] = 0.15
SPIKE_MIN_MAX_DAYS: Final[int] = 3
SPIKE_RATE_MULT: Final[float] = 3.0
SPIKE_RATE_ADD: Final[float] = 0.25
SPIKE_RATE_MEDIAN_DRIFT_MAX: Final[float] = 0.08
SPIKE_MAD_SIGMA_MULT: Final[float] = 3.5

TREND_STATES: Final[tuple[str, ...]] = (
    "improving_resolved",
    "improving_partial",
    "persistent_flat",
    "worsening_emerging",
    "episodic_spike",
    "insufficient_history",
)

NOT_APPLICABLE_ROUTE: Final[str] = "not_applicable"

PRIORITY_ROUTES: Final[dict[str, str]] = {
    "improving_resolved": "replicate_lever",
    "improving_partial": "monitor_rollout",
    "persistent_flat": "active_gap",
    "worsening_emerging": "active_gap",
    "episodic_spike": "incident_guard",
    "insufficient_history": "hold_low_n",
}

VALID_PRIORITY_ROUTES: Final[frozenset[str]] = frozenset((
    *PRIORITY_ROUTES.values(),
    NOT_APPLICABLE_ROUTE,
))


def mann_kendall_test(values: Sequence[float]) -> dict[str, float]:
    """Non-parametric Mann-Kendall monotonic trend test with tie-adjusted variance."""
    clean = [float(v) for v in values if math.isfinite(v)]
    n = len(clean)
    if n < 2:
        return {"s_stat": 0.0, "z_score": 0.0, "p_value": 1.0, "tau": 0.0}

    s_stat = 0
    for i in range(n - 1):
        vi = clean[i]
        for j in range(i + 1, n):
            diff = clean[j] - vi
            if diff > 0.0:
                s_stat += 1
            elif diff < 0.0:
                s_stat -= 1

    tie_counts = Counter(clean)
    tie_term = sum(t * (t - 1) * (2 * t + 5) for t in tie_counts.values() if t > 1)
    var_s = (n * (n - 1) * (2 * n + 5) - tie_term) / 18.0
    if var_s <= 0.0 or s_stat == 0:
        z_score = 0.0
    elif s_stat > 0:
        z_score = (s_stat - 1.0) / math.sqrt(var_s)
    else:
        z_score = (s_stat + 1.0) / math.sqrt(var_s)

    p_value = math.erfc(abs(z_score) / math.sqrt(2.0))
    tau = s_stat / (n * (n - 1) / 2.0)
    return {
        "s_stat": float(s_stat),
        "z_score": round(z_score, 6),
        "p_value": round(p_value, 6),
        "tau": round(tau, 6),
    }


def theil_sen_slope(xs: Sequence[float], ys: Sequence[float]) -> float:
    """Robust median pairwise slope (Theil-Sen estimator) over finite `(x, y)` pairs."""
    if len(xs) != len(ys):
        raise ValueError("xs and ys must have identical length")
    pairs = [
        (float(x), float(y))
        for x, y in zip(xs, ys, strict=True)
        if math.isfinite(x) and math.isfinite(y)
    ]
    slopes: list[float] = []
    n = len(pairs)
    for i in range(n - 1):
        xi, yi = pairs[i]
        for j in range(i + 1, n):
            dx = pairs[j][0] - xi
            if abs(dx) > 1e-12:
                slopes.append((pairs[j][1] - yi) / dx)
    if not slopes:
        return 0.0
    return round(statistics.median(slopes), 8)


def _finite_nonneg(value: Any) -> float:
    if isinstance(value, bool) or value is None:
        return 0.0
    try:
        parsed = float(value)
    except (TypeError, ValueError):
        return 0.0
    return parsed if math.isfinite(parsed) and parsed > 0.0 else 0.0


def _is_non_integer_number(value: Any) -> bool:
    if isinstance(value, bool) or value is None:
        return False
    try:
        parsed = float(value)
    except (TypeError, ValueError):
        return False
    return math.isfinite(parsed) and abs(parsed - round(parsed)) > 1e-9


def _point_tasks(point: Mapping[str, Any]) -> int:
    raw = point.get("tasks")
    if raw is not None:
        return max(0, int(raw))
    den = point.get("denominator", 0)
    if den is None:
        return 0
    return max(0, int(den))


def _point_is_active(point: Mapping[str, Any]) -> bool:
    if _finite_nonneg(point.get("denominator")) > 0.0:
        return True
    if "tasks" in point and point["tasks"] is not None:
        return _point_tasks(point) > 0
    return False


def _point_date(point: Mapping[str, Any]) -> str:
    raw = point.get("date")
    if not isinstance(raw, str) or len(raw) < 10:
        return ""
    return raw[:10]


def select_active_day_windows(
    daily_points: Sequence[Mapping[str, Any]],
    *,
    recent_days: int = DEFAULT_RECENT_DAYS,
    prior_days: int = DEFAULT_PRIOR_DAYS,
    as_of: dt.date | None = None,
) -> tuple[list[Mapping[str, Any]], list[Mapping[str, Any]]]:
    """Select recent and prior windows from active days (`tasks > 0`) on or before `as_of`."""
    if recent_days < 1 or prior_days < 1:
        raise ValueError("recent_days and prior_days must be >= 1")
    cutoff = as_of.isoformat() if as_of is not None else None
    active = [
        pt
        for pt in daily_points
        if _point_is_active(pt) and (day := _point_date(pt)) and (cutoff is None or day <= cutoff)
    ]
    active.sort(key=_point_date)
    recent = active[-recent_days:]
    before_recent = active[:-recent_days] if len(active) > recent_days else []
    prior = before_recent[-prior_days:]
    return recent, prior


def _select_calendar_windows(
    daily_points: Sequence[Mapping[str, Any]],
    *,
    recent_days: int,
    prior_days: int,
    as_of: dt.date | None,
) -> tuple[list[Mapping[str, Any]], list[Mapping[str, Any]]]:
    dated = [(_point_date(pt), pt) for pt in daily_points if _point_date(pt)]
    if not dated:
        return [], []
    dated.sort(key=lambda item: item[0])
    end_day = as_of or dt.date.fromisoformat(dated[-1][0])
    recent_start = end_day - dt.timedelta(days=recent_days - 1)
    prior_end = recent_start - dt.timedelta(days=1)
    prior_start = prior_end - dt.timedelta(days=prior_days - 1)

    recent: list[Mapping[str, Any]] = []
    prior: list[Mapping[str, Any]] = []
    for iso_day, pt in dated:
        if not _point_is_active(pt):
            continue
        day = dt.date.fromisoformat(iso_day)
        if recent_start <= day <= end_day:
            recent.append(pt)
        elif prior_start <= day <= prior_end:
            prior.append(pt)
    return recent, prior


def align_regime_markers(
    markers: Sequence[Mapping[str, Any]],
    *,
    start_date: str,
    end_date: str,
) -> list[dict[str, Any]]:
    """Align regime-change markers falling within `[start_date, end_date]`."""
    if not start_date or not end_date or start_date > end_date:
        return []
    aligned: list[dict[str, Any]] = []
    for marker in markers:
        raw_date = marker.get("date") or marker.get("ts") or ""
        iso_date = str(raw_date)[:10]
        if len(iso_date) != 10 or not (start_date <= iso_date <= end_date):
            continue
        entry = dict(marker)
        entry["date"] = iso_date
        entry["kind"] = str(marker.get("kind") or marker.get("category") or "unknown")
        entry["label"] = str(
            marker.get("label") or marker.get("description") or marker.get("summary") or ""
        )
        aligned.append(entry)
    aligned.sort(key=lambda item: (item["date"], item["kind"], item["label"]))
    return aligned


def _resolve_weight_kind(points: Sequence[Mapping[str, Any]], weight_kind: str) -> str:
    if weight_kind in {"counts", "continuous"}:
        return weight_kind
    if weight_kind != "auto":
        raise ValueError("weight_kind must be 'auto', 'counts', or 'continuous'")
    for pt in points:
        if str(pt.get("weight_kind") or "") == "continuous":
            return "continuous"
        if _is_non_integer_number(pt.get("denominator")):
            return "continuous"
        if any(
            _is_non_integer_number(pt.get(key))
            for key in ("numerator", "count", "events", "successes")
        ):
            return "continuous"
    return "counts"


def _point_rate_counts(point: Mapping[str, Any]) -> tuple[int, int]:
    den = max(0, int(point.get("denominator", _point_tasks(point))))
    if den <= 0:
        return (0, 0)
    for key in ("numerator", "count", "events", "successes"):
        if key in point and point[key] is not None:
            num = int(point[key])
            return (max(0, min(num, den)), den)
    rate = point.get("rate")
    if rate is not None and math.isfinite(float(rate)):
        num = round(float(rate) * den)
        return (max(0, min(num, den)), den)
    return (0, den)


def _point_rate_floats(point: Mapping[str, Any]) -> tuple[float, float]:
    den = _finite_nonneg(point.get("denominator", point.get("tasks", 0.0)))
    if den <= 0.0:
        return (0.0, 0.0)
    for key in ("numerator", "count", "events", "successes"):
        if key in point and point[key] is not None:
            num = _finite_nonneg(point[key])
            return (min(num, den), den)
    rate = point.get("rate")
    if rate is not None and math.isfinite(float(rate)):
        clamped = max(0.0, min(1.0, float(rate)))
        return (clamped * den, den)
    return (0.0, den)


def weighted_ratio_interval(
    pairs: Sequence[tuple[float, float]],
    *,
    z: float = 1.959963984540054,
) -> tuple[float | None, float | None]:
    """Scale-invariant 95% normal-approx CI for a weighted ratio `sum(num) / sum(den)`."""
    positive = [(num, den) for num, den in pairs if den > 0.0]
    n = len(positive)
    total_den = sum(den for _, den in positive)
    if n < 2 or total_den <= 0.0:
        return (None, None)
    p_hat = max(0.0, min(1.0, sum(num for num, _ in positive) / total_den))
    ss_res = sum((num - p_hat * den) ** 2 for num, den in positive)
    var = (n * ss_res) / ((n - 1) * (total_den * total_den))
    se = math.sqrt(max(0.0, var))
    return (max(0.0, p_hat - z * se), min(1.0, p_hat + z * se))


def _intervals_overlap(
    first: tuple[float | None, float | None],
    second: tuple[float | None, float | None],
) -> bool | None:
    r_lo, r_hi = first
    p_lo, p_hi = second
    if r_lo is None or r_hi is None or p_lo is None or p_hi is None:
        return None
    return not (r_lo > p_hi or p_lo > r_hi)


def _point_metric_value(
    point: Mapping[str, Any],
    metric_kind: str,
    weight_kind: str = "counts",
) -> float:
    if metric_kind == "rate":
        for key in ("numerator", "count", "events", "successes"):
            if key in point and point[key] is not None:
                if weight_kind == "continuous":
                    num_f, den_f = _point_rate_floats(point)
                    return num_f / den_f if den_f > 0.0 else 0.0
                num, den = _point_rate_counts(point)
                return num / den if den > 0 else 0.0
        rate = point.get("rate")
        if rate is not None and math.isfinite(float(rate)):
            return float(rate)
        return 0.0
    for key in ("value", "median", "rate"):
        raw = point.get(key)
        if raw is not None and math.isfinite(float(raw)):
            return float(raw)
    return 0.0


def _window_summary(
    recent: Sequence[Mapping[str, Any]],
    prior: Sequence[Mapping[str, Any]],
    metric_kind: str,
    weight_kind: str = "counts",
) -> tuple[float | None, float | None, bool | None]:
    if not recent or not prior:
        return (None, None, None)
    if metric_kind == "rate":
        if weight_kind == "continuous":
            r_pairs = [_point_rate_floats(pt) for pt in recent]
            p_pairs = [_point_rate_floats(pt) for pt in prior]
            r_num = sum(num for num, _ in r_pairs)
            r_den = sum(den for _, den in r_pairs)
            p_num = sum(num for num, _ in p_pairs)
            p_den = sum(den for _, den in p_pairs)
            if r_den <= 0.0 or p_den <= 0.0:
                return (None, None, None)
            overlap = _intervals_overlap(
                weighted_ratio_interval(r_pairs),
                weighted_ratio_interval(p_pairs),
            )
            return (r_num / r_den, p_num / p_den, overlap)
        r_num_i = sum(_point_rate_counts(pt)[0] for pt in recent)
        r_den_i = sum(_point_rate_counts(pt)[1] for pt in recent)
        p_num_i = sum(_point_rate_counts(pt)[0] for pt in prior)
        p_den_i = sum(_point_rate_counts(pt)[1] for pt in prior)
        if r_den_i <= 0 or p_den_i <= 0:
            return (None, None, None)
        overlap = _intervals_overlap(
            wilson_interval(r_num_i, r_den_i),
            wilson_interval(p_num_i, p_den_i),
        )
        return (r_num_i / r_den_i, p_num_i / p_den_i, overlap)

    def _weighted_mean(points: Sequence[Mapping[str, Any]]) -> float | None:
        total_w = sum(_point_tasks(pt) for pt in points)
        if total_w <= 0:
            return None
        weighted_sum = sum(
            _point_metric_value(pt, metric_kind, weight_kind) * _point_tasks(pt) for pt in points
        )
        return weighted_sum / total_w

    return (_weighted_mean(recent), _weighted_mean(prior), None)


def _to_badness(value: float, metric_kind: str, lower_is_better: bool) -> float:
    if lower_is_better:
        return value
    if metric_kind == "rate":
        return max(0.0, 1.0 - value)
    return -value


def _spike_counts(
    prior_bad: list[float],
    recent_bad: list[float],
    metric_kind: str,
) -> tuple[bool, int]:
    all_bad = prior_bad + recent_bad
    active_days = len(all_bad)
    if active_days < MIN_TREND_ACTIVE_DAYS or not prior_bad or not recent_bad:
        return (False, 0)
    base_med = statistics.median(all_bad)
    recent_med = statistics.median(recent_bad)
    prior_med = statistics.median(prior_bad)
    max_spike_days = max(SPIKE_MIN_MAX_DAYS, int(SPIKE_MAX_FRACTION * active_days))

    if metric_kind == "rate":
        spike_thresh = max(base_med * SPIKE_RATE_MULT, base_med + SPIKE_RATE_ADD)
        spike_days = sum(1 for val in all_bad if val >= spike_thresh)
        recent_spikes = sum(1 for val in recent_bad if val >= spike_thresh)
        is_spike = (
            1 <= spike_days <= max_spike_days
            and abs(recent_med - prior_med) <= SPIKE_RATE_MEDIAN_DRIFT_MAX
        )
        return (is_spike, recent_spikes)

    mad = statistics.median([abs(val - base_med) for val in all_bad])
    mad_sigma = max(1.4826 * mad, abs(base_med) * 0.15, 1e-6)
    spike_thresh = base_med + SPIKE_MAD_SIGMA_MULT * mad_sigma
    spike_days = sum(1 for val in all_bad if val >= spike_thresh)
    recent_spikes = sum(1 for val in recent_bad if val >= spike_thresh)
    is_spike = 1 <= spike_days <= max_spike_days and abs(recent_med - prior_med) <= mad_sigma
    return (is_spike, recent_spikes)


def _is_resolved_rate(recent_bad: float, prior_bad: float) -> bool:
    if prior_bad <= 0.0 or recent_bad >= prior_bad:
        return False
    reduction = (prior_bad - recent_bad) / prior_bad
    return reduction >= RATE_RESOLVED_REDUCTION or (
        reduction >= RATE_RESOLVED_NEAR_ZERO_REDUCTION and recent_bad <= RATE_RESOLVED_NEAR_ZERO_MAX
    )


def _classify_rate_state(
    recent_bad: float,
    prior_bad: float,
    wilson_overlap: bool | None,
    mk_p: float,
    oriented_mk_z: float,
) -> str:
    delta = recent_bad - prior_bad
    ci_sep = wilson_overlap is False
    mk_worsen = mk_p < MK_ALPHA and oriented_mk_z < 0.0
    mk_improve = mk_p < MK_ALPHA and oriented_mk_z > 0.0
    if delta > 0.0:
        rel_worse = (
            (delta / prior_bad)
            if prior_bad > 0.0
            else (1.0 if recent_bad >= RATE_MIN_ABS_CHANGE else 0.0)
        )
        if (
            ci_sep
            or mk_worsen
            or (rel_worse >= RATE_MIN_REL_CHANGE and delta >= RATE_MIN_ABS_CHANGE)
        ):
            return "worsening_emerging"
    elif delta < 0.0:
        reduction = (-delta / prior_bad) if prior_bad > 0.0 else 0.0
        if (
            ci_sep
            or mk_improve
            or (reduction >= RATE_MIN_REL_CHANGE and -delta >= RATE_MIN_ABS_CHANGE)
        ):
            if reduction >= RATE_RESOLVED_REDUCTION or (
                reduction >= RATE_RESOLVED_NEAR_ZERO_REDUCTION
                and recent_bad <= RATE_RESOLVED_NEAR_ZERO_MAX
            ):
                return "improving_resolved"
            return "improving_partial"
    return "persistent_flat"


def _classify_continuous_state(
    recent_bad: float,
    prior_bad: float,
    prior_raw: float,
    mk_p: float,
    oriented_mk_z: float,
) -> str:
    delta = recent_bad - prior_bad
    scale = abs(prior_raw) if abs(prior_raw) > 1e-9 else 1.0
    rel = abs(delta) / scale
    if delta > 0.0 and ((mk_p < MK_ALPHA and oriented_mk_z < 0.0) or rel >= CONTINUOUS_WORSEN_REL):
        return "worsening_emerging"
    if delta < 0.0 and ((mk_p < MK_ALPHA and oriented_mk_z > 0.0) or rel >= CONTINUOUS_IMPROVE_REL):
        return "improving_resolved" if rel >= CONTINUOUS_RESOLVED_REL else "improving_partial"
    return "persistent_flat"


def _series_trend_stats(
    ordered_points: Sequence[Mapping[str, Any]],
    metric_kind: str,
    weight_kind: str = "counts",
) -> tuple[float, dict[str, float]]:
    if not ordered_points:
        return 0.0, {"s_stat": 0.0, "z_score": 0.0, "p_value": 1.0, "tau": 0.0}
    origin = dt.date.fromisoformat(_point_date(ordered_points[0]))
    xs = [float((dt.date.fromisoformat(_point_date(pt)) - origin).days) for pt in ordered_points]
    ys = [_point_metric_value(pt, metric_kind, weight_kind) for pt in ordered_points]
    return theil_sen_slope(xs, ys), mann_kendall_test(ys)


def _resolve_trend_state(
    recent_win: Sequence[Mapping[str, Any]],
    prior_win: Sequence[Mapping[str, Any]],
    summary: tuple[float | None, float | None, bool | None],
    mk: Mapping[str, float],
    options: tuple[str, bool, str],
) -> str:
    metric_kind, lower_is_better, weight_kind = options
    recent_rate, prior_rate, wilson_overlap = summary
    if recent_rate is None or prior_rate is None:
        return "insufficient_history"
    prior_bad_series = [
        _to_badness(_point_metric_value(pt, metric_kind, weight_kind), metric_kind, lower_is_better)
        for pt in prior_win
    ]
    recent_bad_series = [
        _to_badness(_point_metric_value(pt, metric_kind, weight_kind), metric_kind, lower_is_better)
        for pt in recent_win
    ]
    recent_bad = _to_badness(recent_rate, metric_kind, lower_is_better)
    prior_bad = _to_badness(prior_rate, metric_kind, lower_is_better)
    oriented_z = -mk["z_score"] if lower_is_better else mk["z_score"]
    base_state = (
        _classify_rate_state(recent_bad, prior_bad, wilson_overlap, mk["p_value"], oriented_z)
        if metric_kind == "rate"
        else _classify_continuous_state(
            recent_bad, prior_bad, prior_rate, mk["p_value"], oriented_z
        )
    )
    is_spike, recent_spikes = _spike_counts(prior_bad_series, recent_bad_series, metric_kind)
    if is_spike:
        prior_only_resolved = recent_spikes == 0 and (
            base_state == "improving_resolved"
            or (metric_kind == "rate" and _is_resolved_rate(recent_bad, prior_bad))
        )
        if not prior_only_resolved:
            return "episodic_spike"
    return base_state


def classify_trend(  # ruff: ignore[too-many-parameters]
    daily_points: Sequence[Mapping[str, Any]],
    *,
    metric_kind: str = "rate",
    weight_kind: str = "auto",
    lower_is_better: bool = True,
    window_mode: str = "calendar",
    recent_days: int = DEFAULT_RECENT_DAYS,
    prior_days: int = DEFAULT_PRIOR_DAYS,
    regime_markers: Sequence[Mapping[str, Any]] = (),
    as_of: dt.date | None = None,
) -> dict[str, Any]:
    """Classify an AE-19 longitudinal trend and route priority deterministically."""
    if window_mode not in {"calendar", "active_days"}:
        raise ValueError("window_mode must be 'calendar' or 'active_days'")
    if weight_kind not in {"auto", "counts", "continuous"}:
        raise ValueError("weight_kind must be 'auto', 'counts', or 'continuous'")
    if recent_days < 1 or prior_days < 1:
        raise ValueError("recent_days and prior_days must be >= 1")

    if window_mode == "active_days":
        recent_win, prior_win = select_active_day_windows(
            daily_points, recent_days=recent_days, prior_days=prior_days, as_of=as_of
        )
    else:
        recent_win, prior_win = _select_calendar_windows(
            daily_points, recent_days=recent_days, prior_days=prior_days, as_of=as_of
        )

    ordered = [*prior_win, *recent_win]
    active_days = len(ordered)
    total_tasks = sum(_point_tasks(pt) for pt in ordered)
    resolved_weight = (
        _resolve_weight_kind(ordered, weight_kind) if metric_kind == "rate" else "counts"
    )
    summary = _window_summary(recent_win, prior_win, metric_kind, resolved_weight)
    recent_rate, prior_rate, wilson_overlap = summary
    slope, mk = _series_trend_stats(ordered, metric_kind, resolved_weight)
    aligned_markers = (
        align_regime_markers(
            regime_markers,
            start_date=_point_date(ordered[0]),
            end_date=_point_date(ordered[-1]),
        )
        if ordered
        else []
    )
    rate_ratio = (
        round(recent_rate / prior_rate, 4)
        if recent_rate is not None and prior_rate is not None and prior_rate > 0.0
        else None
    )

    if total_tasks < MIN_TREND_TASKS or active_days < MIN_TREND_ACTIVE_DAYS:
        state = "insufficient_history"
    else:
        state = _resolve_trend_state(
            recent_win,
            prior_win,
            summary,
            mk,
            (metric_kind, lower_is_better, resolved_weight),
        )

    return {
        "trend_state": state,
        "priority_route": PRIORITY_ROUTES[state],
        "window_mode": window_mode,
        "recent_rate": round(recent_rate, 6) if recent_rate is not None else None,
        "prior_rate": round(prior_rate, 6) if prior_rate is not None else None,
        "rate_ratio": rate_ratio,
        "wilson_overlap": wilson_overlap,
        "slope": slope,
        "mk_p_value": mk["p_value"],
        "active_days": active_days,
        "total_tasks": total_tasks,
        "regime_markers": aligned_markers,
    }
