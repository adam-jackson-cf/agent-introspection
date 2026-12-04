from __future__ import annotations

import math
import statistics
from collections.abc import Sequence
from typing import Any

MIN_RATE_N = 20


def _pct(numerator: float, denominator: float) -> float | None:
    if denominator <= 0:
        return None
    return round(100.0 * numerator / denominator, 2)


def _finite(value: float | None) -> float | None:
    if value is None or not math.isfinite(value):
        return None
    return value


def baseline_stats(values: Sequence[float]) -> tuple[float, float]:
    """Return `(mean, sample_stdev)` over finite values (`(0.0, 0.0)` when empty)."""
    clean = [float(v) for v in values if math.isfinite(v)]
    if not clean:
        return (0.0, 0.0)
    mean = statistics.fmean(clean)
    std = statistics.stdev(clean) if len(clean) >= 2 else 0.0
    return (mean, std)


def wilson_interval(
    successes: int, total: int, z: float = 1.96
) -> tuple[float | None, float | None]:
    """Return a percentage [0, 100] Wilson score confidence interval."""
    if total <= 0:
        return (None, None)
    clamped = max(0, min(successes, total))
    p = clamped / total
    z2 = z * z
    denom = 1.0 + z2 / total
    center = (p + z2 / (2.0 * total)) / denom
    margin = (z / denom) * math.sqrt((p * (1.0 - p)) / total + z2 / (4.0 * total * total))
    lo = max(0.0, (center - margin) * 100.0)
    hi = min(100.0, (center + margin) * 100.0)
    return (round(lo, 2), round(hi, 2))


def rate_comparison(
    recent_n: int,
    recent_den: int,
    base_n: int,
    base_den: int,
    *,
    min_n: int = MIN_RATE_N,
) -> dict[str, Any]:
    """Compare recent vs baseline proportions using non-overlapping 95% Wilson CIs."""
    recent_rate = _pct(recent_n, recent_den)
    baseline_rate = _pct(base_n, base_den)
    delta_pp = (
        round(recent_rate - baseline_rate, 2)
        if recent_rate is not None and baseline_rate is not None
        else None
    )
    recent_ci = wilson_interval(recent_n, recent_den)
    baseline_ci = wilson_interval(base_n, base_den)
    low_n = recent_den < min_n or base_den < min_n
    r_lo, r_hi = recent_ci
    b_lo, b_hi = baseline_ci
    non_overlapping = (
        r_lo is not None
        and r_hi is not None
        and b_lo is not None
        and b_hi is not None
        and (r_lo > b_hi or b_lo > r_hi)
    )
    return {
        "recent_n": recent_n,
        "recent_den": recent_den,
        "base_n": base_n,
        "base_den": base_den,
        "recent_rate": recent_rate,
        "baseline_rate": baseline_rate,
        "delta_pp": delta_pp,
        "recent_ci": recent_ci,
        "baseline_ci": baseline_ci,
        "significant": (not low_n) and non_overlapping,
        "low_n": low_n,
    }


def mix_adjusted_rate(strata: list[dict[str, Any]], *, min_stratum_n: int = 3) -> dict[str, Any]:
    """Direct task-mix standardization of a binary rate using baseline stratum weights."""
    total_recent_n = sum(int(s.get("recent_n", 0)) for s in strata)
    total_recent_den = sum(int(s.get("recent_den", 0)) for s in strata)
    total_base_n = sum(int(s.get("base_n", 0)) for s in strata)
    total_base_den = sum(int(s.get("base_den", 0)) for s in strata)
    unadj_recent = _pct(total_recent_n, total_recent_den)
    unadj_base = _pct(total_base_n, total_base_den)
    unadjusted_delta = (
        round(unadj_recent - unadj_base, 2)
        if unadj_recent is not None and unadj_base is not None
        else None
    )
    eligible = [
        s
        for s in strata
        if int(s.get("recent_den", 0)) >= min_stratum_n
        and int(s.get("base_den", 0)) >= min_stratum_n
    ]
    covered_base_den = sum(int(s["base_den"]) for s in eligible)
    if not eligible or covered_base_den <= 0:
        return {
            "covered_baseline_share": 0.0,
            "strata_used": [],
            "recent_adjusted": None,
            "baseline_adjusted": None,
            "delta_pp": None,
            "unadjusted_delta_pp": unadjusted_delta,
        }
    recent_adj = sum(
        (int(s["base_den"]) / covered_base_den)
        * (100.0 * int(s["recent_n"]) / int(s["recent_den"]))
        for s in eligible
    )
    base_adj = sum(
        (int(s["base_den"]) / covered_base_den) * (100.0 * int(s["base_n"]) / int(s["base_den"]))
        for s in eligible
    )
    recent_rounded = round(recent_adj, 2)
    base_rounded = round(base_adj, 2)
    return {
        "covered_baseline_share": round(covered_base_den / total_base_den, 4)
        if total_base_den > 0
        else 0.0,
        "strata_used": [str(s["task_type"]) for s in eligible],
        "recent_adjusted": recent_rounded,
        "baseline_adjusted": base_rounded,
        "delta_pp": round(recent_rounded - base_rounded, 2),
        "unadjusted_delta_pp": unadjusted_delta,
    }


def _weighted_median(strata: list[dict[str, Any]], med_key: str, den_key: str) -> float | None:
    pairs = [
        (float(med), int(s.get(den_key, 0)))
        for s in strata
        if (med := _finite(s.get(med_key))) is not None and int(s.get(den_key, 0)) > 0
    ]
    total_den = sum(den for _, den in pairs)
    if total_den <= 0:
        return None
    return sum(med * (den / total_den) for med, den in pairs)


def mix_adjusted_median(strata: list[dict[str, Any]], *, min_stratum_n: int = 3) -> dict[str, Any]:
    """Direct task-mix standardization of stratum medians using baseline stratum weights."""
    total_base_den = sum(int(s.get("base_den", 0)) for s in strata)
    unadj_recent = _weighted_median(strata, "recent_median", "recent_den")
    unadj_base = _weighted_median(strata, "base_median", "base_den")
    unadj_delta = (
        round(unadj_recent - unadj_base, 4)
        if unadj_recent is not None and unadj_base is not None
        else None
    )
    eligible = [
        s
        for s in strata
        if int(s.get("recent_den", 0)) >= min_stratum_n
        and int(s.get("base_den", 0)) >= min_stratum_n
        and _finite(s.get("recent_median")) is not None
        and _finite(s.get("base_median")) is not None
    ]
    covered_base_den = sum(int(s["base_den"]) for s in eligible)
    if not eligible or covered_base_den <= 0:
        return {
            "covered_baseline_share": 0.0,
            "strata_used": [],
            "recent_adjusted": None,
            "baseline_adjusted": None,
            "delta": None,
            "pct_change": None,
            "unadjusted_delta": unadj_delta,
        }
    recent_adj = sum(
        (int(s["base_den"]) / covered_base_den) * float(s["recent_median"]) for s in eligible
    )
    base_adj = sum(
        (int(s["base_den"]) / covered_base_den) * float(s["base_median"]) for s in eligible
    )
    recent_rounded = round(recent_adj, 4)
    base_rounded = round(base_adj, 4)
    delta = round(recent_rounded - base_rounded, 4)
    pct_change = round(100.0 * delta / base_rounded, 2) if base_rounded != 0 else None
    return {
        "covered_baseline_share": round(covered_base_den / total_base_den, 4)
        if total_base_den > 0
        else 0.0,
        "strata_used": [str(s["task_type"]) for s in eligible],
        "recent_adjusted": recent_rounded,
        "baseline_adjusted": base_rounded,
        "delta": delta,
        "pct_change": pct_change,
        "unadjusted_delta": unadj_delta,
    }


def cusum_detect(
    series: list[tuple[str, float]],
    *,
    baseline_mean: float,
    baseline_std: float,
    k_sigma: float = 0.5,
    h_sigma: float = 4.0,
) -> dict[str, Any]:
    """Two-sided tabular CUSUM step-change detector over ordered `(day, value)` points."""
    if not series or not math.isfinite(baseline_std) or baseline_std <= 0:
        return {
            "triggered": False,
            "direction": "none",
            "first_trigger_day": None,
            "peak_day": None,
            "peak_stat": 0.0,
            "threshold": 0.0 if baseline_std <= 0 else round(h_sigma, 3),
        }
    s_pos = 0.0
    s_neg = 0.0
    first_trigger_day: str | None = None
    peak_day: str | None = None
    peak_stat = 0.0
    peak_dir = "none"
    for day, raw in series:
        if not math.isfinite(raw):
            continue
        z = (raw - baseline_mean) / baseline_std
        s_pos = max(0.0, s_pos + z - k_sigma)
        s_neg = max(0.0, s_neg - z - k_sigma)
        if first_trigger_day is None and (s_pos >= h_sigma or s_neg >= h_sigma):
            first_trigger_day = day
        current = s_pos if s_pos >= s_neg else s_neg
        if current > peak_stat:
            peak_stat = current
            peak_day = day
            peak_dir = "up" if s_pos >= s_neg else "down"
    triggered = first_trigger_day is not None
    return {
        "triggered": triggered,
        "direction": peak_dir if triggered else "none",
        "first_trigger_day": first_trigger_day,
        "peak_day": peak_day,
        "peak_stat": round(peak_stat, 3),
        "threshold": round(h_sigma, 3),
    }


def ewma_detect(
    series: list[tuple[str, float]],
    *,
    baseline_mean: float,
    baseline_std: float,
    lam: float = 0.2,
    l_sigma: float = 2.7,
) -> dict[str, Any]:
    """EWMA control chart with exact time-varying control limits."""
    if not (0.0 < lam <= 1.0):
        raise ValueError("lam must be in (0, 1]")
    valid = [(day, value) for day, value in series if math.isfinite(value)]
    if not valid or not math.isfinite(baseline_std) or baseline_std <= 0:
        latest = _ewma_latest(valid, baseline_mean, lam)
        bound = round(baseline_mean, 4) if valid else None
        return {
            "triggered": False,
            "direction": "none",
            "latest_z": latest,
            "ucl": bound,
            "lcl": bound,
            "first_trigger_day": None,
        }
    z = baseline_mean
    first_trigger_day: str | None = None
    trigger_dir = "none"
    ucl = baseline_mean
    lcl = baseline_mean
    scale = lam / (2.0 - lam)
    for step, (day, value) in enumerate(valid, start=1):
        z = lam * value + (1.0 - lam) * z
        half = l_sigma * baseline_std * math.sqrt(scale * (1.0 - (1.0 - lam) ** (2 * step)))
        ucl = baseline_mean + half
        lcl = baseline_mean - half
        if z > ucl or z < lcl:
            if first_trigger_day is None:
                first_trigger_day = day
            trigger_dir = "up" if z > ucl else "down"
    if z > ucl:
        direction = "up"
    elif z < lcl:
        direction = "down"
    else:
        direction = trigger_dir if first_trigger_day is not None else "none"
    return {
        "triggered": first_trigger_day is not None,
        "direction": direction,
        "latest_z": round(z, 4),
        "ucl": round(ucl, 4),
        "lcl": round(lcl, 4),
        "first_trigger_day": first_trigger_day,
    }


def _ewma_latest(valid: list[tuple[str, float]], baseline_mean: float, lam: float) -> float | None:
    if not valid:
        return None
    z = baseline_mean
    for _, value in valid:
        z = lam * value + (1.0 - lam) * z
    return round(z, 4)


def lift_row(  # noqa: PLR0913
    group_name: str,
    group_n: int,
    group_den: int,
    overall_n: int,
    overall_den: int,
    *,
    min_n: int = 10,
) -> dict[str, Any]:
    """Compute a root-cause lift row comparing one group against the overall population."""
    rate = _pct(group_n, group_den)
    overall_rate = _pct(overall_n, overall_den)
    delta_pp = (
        round(rate - overall_rate, 2) if rate is not None and overall_rate is not None else None
    )
    relative_lift = (
        round(rate / overall_rate, 2)
        if rate is not None and overall_rate is not None and overall_rate > 0
        else None
    )
    return {
        "group": group_name,
        "n": group_n,
        "den": group_den,
        "rate": rate,
        "overall_rate": overall_rate,
        "delta_pp": delta_pp,
        "relative_lift": relative_lift,
        "wilson_ci": wilson_interval(group_n, group_den),
        "low_n": group_den < min_n,
    }
