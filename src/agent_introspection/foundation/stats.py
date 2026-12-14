from __future__ import annotations

import math
import statistics
from collections.abc import Sequence
from dataclasses import dataclass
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


def lift_row(  # ruff: ignore[too-many-parameters]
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


_EIG_TOL = 1e-12
_RIDGE_FLOOR = 1e-2
_ZERO_STD_TOL = 1e-12
_NORMAL = statistics.NormalDist()


def _chi2_ppf(df: float, prob: float) -> float:
    """Chi-square quantile via exact df=1/2 formulas and Wilson-Hilferty for df>=3."""
    if df <= 0.0 or not (0.0 < prob < 1.0):
        raise ValueError("df must be > 0 and prob in (0, 1)")
    if math.isclose(df, 1.0):
        z = _NORMAL.inv_cdf(0.5 + 0.5 * prob)
        return z * z
    if math.isclose(df, 2.0):
        return -2.0 * math.log(1.0 - prob)
    z = _NORMAL.inv_cdf(prob)
    h = 2.0 / (9.0 * df)
    term = 1.0 - h + z * math.sqrt(h)
    return df * (term**3) if term > 0.0 else 0.0


def _f_ppf(df1: float, df2: float, prob: float) -> float:
    """Upper quantile of F(df1, df2) using Paulson's cube-root normal approximation."""
    if df2 <= 6.0:
        df2 = 6.0
    z = _NORMAL.inv_cdf(prob)
    a1 = 2.0 / (9.0 * df1)
    a2 = 2.0 / (9.0 * df2)
    w1 = 1.0 - a1
    w2 = 1.0 - a2
    denom = w2 * w2 - a2 * z * z
    disc = w1 * w1 * a2 + w2 * w2 * a1 - a1 * a2 * z * z
    if denom <= 1e-6 or disc < 0.0:
        return _chi2_ppf(df1, prob) / df1
    root = (w1 * w2 + z * math.sqrt(disc)) / denom
    return root**3 if root > 0.0 else 0.0


def _clean_rows(rows: Sequence[Sequence[float]], width: int) -> list[list[float]]:
    cleaned: list[list[float]] = []
    for row in rows:
        if len(row) != width:
            continue
        vals = [float(v) for v in row]
        if all(math.isfinite(v) for v in vals):
            cleaned.append(vals)
    return cleaned


def _standardize_folds(
    baseline: list[list[float]],
    observed: list[list[float]],
) -> tuple[list[int], list[list[float]], list[list[float]]]:
    """Standardize baseline and observed rows using baseline-fold mean/std only."""
    width = len(baseline[0])
    active_cols: list[int] = []
    means: list[float] = []
    stds: list[float] = []
    for col in range(width):
        col_vals = [row[col] for row in baseline]
        mu = statistics.fmean(col_vals)
        sd = statistics.stdev(col_vals) if len(col_vals) >= 2 else 0.0
        if sd > _ZERO_STD_TOL:
            active_cols.append(col)
            means.append(mu)
            stds.append(sd)
    z_base = [
        [(row[col] - mu) / sd for col, mu, sd in zip(active_cols, means, stds, strict=True)]
        for row in baseline
    ]
    z_obs = [
        [(row[col] - mu) / sd for col, mu, sd in zip(active_cols, means, stds, strict=True)]
        for row in observed
    ]
    return active_cols, z_base, z_obs


def _column_cross_product(matrix: list[list[float]], i: int, j: int) -> float:
    return sum(row[i] * row[j] for row in matrix)


def _sample_covariance(matrix: list[list[float]]) -> list[list[float]]:
    n_rows = len(matrix)
    dim = len(matrix[0])
    denom = float(n_rows - 1)
    cov = [[0.0] * dim for _ in range(dim)]
    for i in range(dim):
        for j in range(i, dim):
            val = _column_cross_product(matrix, i, j) / denom
            cov[i][j] = val
            cov[j][i] = val
    return cov


def _max_off_diagonal(mat: list[list[float]]) -> tuple[float, int, int]:
    dim = len(mat)
    best = 0.0
    p_idx = 0
    q_idx = 1
    for i in range(dim):
        for j in range(i + 1, dim):
            mag = abs(mat[i][j])
            if mag > best:
                best = mag
                p_idx = i
                q_idx = j
    return best, p_idx, q_idx


def _jacobi_rotate(mat: list[list[float]], vecs: list[list[float]], p: int, q: int) -> None:
    apq = mat[p][q]
    tau = (mat[q][q] - mat[p][p]) / (2.0 * apq)
    t = 1.0 / (tau + math.hypot(1.0, tau)) if tau >= 0.0 else -1.0 / (-tau + math.hypot(1.0, tau))
    cos_t = 1.0 / math.hypot(1.0, t)
    sin_t = t * cos_t
    mat[p][p] -= t * apq
    mat[q][q] += t * apq
    mat[p][q] = 0.0
    mat[q][p] = 0.0
    dim = len(mat)
    for i in range(dim):
        if i != p and i != q:
            aip, aiq = mat[i][p], mat[i][q]
            mat[i][p] = mat[p][i] = cos_t * aip - sin_t * aiq
            mat[i][q] = mat[q][i] = sin_t * aip + cos_t * aiq
        vip, viq = vecs[i][p], vecs[i][q]
        vecs[i][p] = cos_t * vip - sin_t * viq
        vecs[i][q] = sin_t * vip + cos_t * viq


def _jacobi_eigen(matrix: list[list[float]]) -> tuple[list[float], list[list[float]]]:
    """Symmetric Jacobi eigendecomposition returning eigenvalues desc and column eigenvectors."""
    dim = len(matrix)
    if dim == 1:
        return [max(0.0, matrix[0][0])], [[1.0]]
    mat = [row[:] for row in matrix]
    vecs = [[1.0 if i == j else 0.0 for j in range(dim)] for i in range(dim)]
    max_iter = 100 * dim * dim
    for _ in range(max_iter):
        best, p, q = _max_off_diagonal(mat)
        if best < _EIG_TOL:
            break
        _jacobi_rotate(mat, vecs, p, q)
    order = sorted(range(dim), key=lambda idx: mat[idx][idx], reverse=True)
    eigenvalues = [max(0.0, mat[idx][idx]) for idx in order]
    eigenvectors = [[vecs[row][idx] for idx in order] for row in range(dim)]
    return eigenvalues, eigenvectors


def _select_pc_count(eigenvalues: list[float], variance_explained: float) -> int:
    dim = len(eigenvalues)
    total = sum(eigenvalues)
    if dim <= 1 or total <= _EIG_TOL:
        return 1
    cumulative = 0.0
    chosen = 0
    for val in eigenvalues:
        cumulative += val
        chosen += 1
        if cumulative / total >= variance_explained:
            break
    return min(chosen, dim - 1)


def _jackson_mudholkar_ucl(
    residual_eigenvalues: list[float],
    baseline_n: int,
    n_components: int,
    alpha_q: float,
) -> float:
    """Jackson-Mudholkar SPE upper control limit with finite-sample predictive scaling."""
    if not residual_eigenvalues:
        return 0.0
    theta1 = sum(residual_eigenvalues)
    if theta1 <= _EIG_TOL:
        return 1e-4
    theta2 = sum(ev * ev for ev in residual_eigenvalues)
    theta3 = sum(ev * ev * ev for ev in residual_eigenvalues)
    h0 = max(1e-6, 1.0 - (2.0 * theta1 * theta3) / (3.0 * theta2 * theta2))
    c_alpha = _NORMAL.inv_cdf(1.0 - alpha_q)
    inner = (
        c_alpha * math.sqrt(2.0 * theta2 * h0 * h0) / theta1
        + 1.0
        + theta2 * h0 * (h0 - 1.0) / (theta1 * theta1)
    )
    if inner > 0.0:
        base_ucl = theta1 * float(inner ** (1.0 / h0))
    else:
        eff_df = max(1.0, (theta1 * theta1) / theta2)
        base_ucl = (theta2 / theta1) * _chi2_ppf(eff_df, 1.0 - alpha_q)
    eff_res_df = max(1.0, (theta1 * theta1) / theta2)
    df2 = max(6.0, float(baseline_n - n_components - 1))
    chi2_per_df = _chi2_ppf(eff_res_df, 1.0 - alpha_q) / eff_res_df
    f_ratio = _f_ppf(eff_res_df, df2, 1.0 - alpha_q) / chi2_per_df
    pred_scale = ((baseline_n + 1.0) / baseline_n) * max(1.0, f_ratio)
    return base_ucl * pred_scale


def _mewma_ucl(dim: int, baseline_n: int, alpha_t2: float) -> float:
    """MEWMA T^2 upper control limit calibrated with finite-sample Hotelling F scaling."""
    df1 = float(dim)
    df2 = max(6.0, float(baseline_n - dim))
    f_crit = _f_ppf(df1, df2, 1.0 - alpha_t2)
    hotelling_scale = ((baseline_n + 1.0) * (baseline_n - 1.0) * df1) / (
        baseline_n * max(6.0, float(baseline_n - dim))
    )
    return max(_chi2_ppf(df1, 1.0 - alpha_t2), hotelling_scale * f_crit)


def _insufficient_pca_result() -> dict[str, Any]:
    return {
        "status": "insufficient_baseline",
        "q_values": [],
        "t2_values": [],
        "q_alerts": [],
        "t2_alerts": [],
        "q_ucl": None,
        "t2_ucl": None,
        "n_components": 0,
        "triggered": False,
        "first_alert_index": None,
        "dominant_feature_indices": [],
        "constant_feature_shifts": [],
    }


_RULE_OF_THREE = 3.0


def _constant_feature_shifts(
    baseline: list[list[float]],
    observed: list[list[float]],
    active_cols: list[int],
) -> list[dict[str, Any]]:
    if not observed:
        return []
    active = set(active_cols)
    rate_bound = _RULE_OF_THREE / len(baseline)
    shifts: list[dict[str, Any]] = []
    for col in range(len(baseline[0])):
        if col in active:
            continue
        constant = baseline[0][col]
        tol = _ZERO_STD_TOL * max(1.0, abs(constant))
        departures = [idx for idx, row in enumerate(observed) if abs(row[col] - constant) > tol]
        if len(departures) >= 2 and len(departures) / len(observed) > rate_bound:
            shifts.append({
                "feature_index": col,
                "baseline_value": round(constant, 6),
                "departures": len(departures),
                "first_departure_index": departures[0],
            })
    return shifts


def _merge_constant_shifts(result: dict[str, Any], shifts: list[dict[str, Any]]) -> dict[str, Any]:
    result["constant_feature_shifts"] = shifts
    if not shifts:
        return result
    first_shift = min(shift["first_departure_index"] for shift in shifts)
    prior = result["first_alert_index"]
    result["first_alert_index"] = first_shift if prior is None else min(prior, first_shift)
    shift_cols = [shift["feature_index"] for shift in shifts]
    result["dominant_feature_indices"] = [
        *shift_cols,
        *(col for col in result["dominant_feature_indices"] if col not in shift_cols),
    ][:3]
    result["triggered"] = True
    if result["status"] == "insufficient_baseline":
        result["status"] = "ok"
    return result


@dataclass(frozen=True)
class _PcaMewmaModel:
    eigenvectors: list[list[float]]
    inv_eigenvalues: list[float]
    n_components: int
    lam: float
    q_ucl: float
    t2_ucl: float
    active_cols: list[int]


def _step_residual(
    x: list[float],
    eigenvectors: list[list[float]],
    n_components: int,
) -> tuple[float, list[float]]:
    dim = len(x)
    scores = [
        sum(eigenvectors[row][col] * x[row] for row in range(dim)) for col in range(n_components)
    ]
    x_hat = [
        sum(eigenvectors[row][col] * scores[col] for col in range(n_components))
        for row in range(dim)
    ]
    residual = [x[row] - x_hat[row] for row in range(dim)]
    q_val = sum(val * val for val in residual)
    return q_val, residual


def _step_mewma_t2(
    z_vec: list[float],
    model: _PcaMewmaModel,
    step: int,
) -> float:
    dim = len(z_vec)
    vecs = model.eigenvectors
    z_proj = [sum(vecs[row][col] * z_vec[row] for row in range(dim)) for col in range(dim)]
    cov_scale = (model.lam / (2.0 - model.lam)) * (1.0 - (1.0 - model.lam) ** (2 * step))
    return sum(z_proj[c] * z_proj[c] * model.inv_eigenvalues[c] for c in range(dim)) / cov_scale


def _accumulate_contributions(
    contrib: list[float],
    residual: list[float],
    z_vec: list[float],
    q_alert: bool,
    t2_alert: bool,
) -> None:
    if q_alert:
        q_sum = sum(val * val for val in residual)
        if q_sum > _EIG_TOL:
            for idx, val in enumerate(residual):
                contrib[idx] += (val * val) / q_sum
    if t2_alert:
        z_sum = sum(val * val for val in z_vec)
        if z_sum > _EIG_TOL:
            for idx, val in enumerate(z_vec):
                contrib[idx] += (val * val) / z_sum


def _rank_dominant_features(
    contrib: list[float],
    active_cols: list[int],
    triggered: bool,
) -> list[int]:
    if not triggered:
        return []
    total = sum(contrib)
    if total <= _EIG_TOL:
        return []
    ranked = sorted(
        ((score / total, active_cols[idx]) for idx, score in enumerate(contrib)),
        key=lambda item: (-item[0], item[1]),
    )
    selected = [col for share, col in ranked if share >= 0.15][:3]
    return selected if selected else [ranked[0][1]]


def _score_observed(
    z_obs: list[list[float]],
    model: _PcaMewmaModel,
) -> dict[str, Any]:
    dim = len(model.active_cols)
    q_values: list[float] = []
    t2_values: list[float] = []
    q_alerts: list[bool] = []
    t2_alerts: list[bool] = []
    z_vec = [0.0] * dim
    contrib = [0.0] * dim
    first_alert_index: int | None = None
    has_residual = dim > model.n_components

    for step, x in enumerate(z_obs, start=1):
        q_val, residual = (
            _step_residual(x, model.eigenvectors, model.n_components)
            if has_residual
            else (0.0, [0.0] * dim)
        )
        z_vec = [model.lam * x[j] + (1.0 - model.lam) * z_vec[j] for j in range(dim)]
        t2_val = _step_mewma_t2(z_vec, model, step)
        qa = has_residual and q_val > model.q_ucl
        ta = t2_val > model.t2_ucl
        q_values.append(round(q_val, 6))
        t2_values.append(round(t2_val, 6))
        q_alerts.append(qa)
        t2_alerts.append(ta)
        if qa or ta:
            if first_alert_index is None:
                first_alert_index = step - 1
            _accumulate_contributions(contrib, residual, z_vec, qa, ta)

    triggered = first_alert_index is not None
    return {
        "status": "ok",
        "q_values": q_values,
        "t2_values": t2_values,
        "q_alerts": q_alerts,
        "t2_alerts": t2_alerts,
        "q_ucl": round(model.q_ucl, 6),
        "t2_ucl": round(model.t2_ucl, 6),
        "n_components": model.n_components,
        "triggered": triggered,
        "first_alert_index": first_alert_index,
        "dominant_feature_indices": _rank_dominant_features(contrib, model.active_cols, triggered),
    }


_MIN_ALERT_HORIZON = 10
_MIN_STEP_ALPHA = 1e-9


def _step_alpha(alpha: float, horizon: int) -> float:
    chart_steps = 2 * max(_MIN_ALERT_HORIZON, horizon)
    return max(_MIN_STEP_ALPHA, alpha / chart_steps)


def _fit_pca_mewma_model(
    z_base: list[list[float]],
    active_cols: list[int],
    lam: float,
    variance_explained: float,
    alpha_step: float,
) -> _PcaMewmaModel:
    cov = _sample_covariance(z_base)
    eigenvalues, eigenvectors = _jacobi_eigen(cov)
    n_components = _select_pc_count(eigenvalues, variance_explained)
    q_ucl = _jackson_mudholkar_ucl(
        eigenvalues[n_components:], len(z_base), n_components, alpha_step
    )
    t2_ucl = _mewma_ucl(len(active_cols), len(z_base), alpha_step)
    ridge = max(_RIDGE_FLOOR, len(active_cols) / float(len(z_base) * len(z_base)))
    inv_eigenvalues = [1.0 / max(ev, ridge) for ev in eigenvalues]
    return _PcaMewmaModel(
        eigenvectors=eigenvectors,
        inv_eigenvalues=inv_eigenvalues,
        n_components=n_components,
        lam=lam,
        q_ucl=q_ucl,
        t2_ucl=t2_ucl,
        active_cols=active_cols,
    )


def pca_q_mewma_detect(  # ruff: ignore[too-many-parameters]
    baseline_rows: Sequence[Sequence[float]],
    observed_rows: Sequence[Sequence[float]],
    *,
    lam: float = 0.25,
    variance_explained: float = 0.85,
    alpha: float = 0.01,
    min_baseline: int = 10,
) -> dict[str, Any]:
    """Multivariate drift detector combining PCA Q-statistic (SPE) and MEWMA T^2 charts."""
    if not (0.0 < lam <= 1.0):
        raise ValueError("lam must be in (0, 1]")
    if not (0.0 < variance_explained <= 1.0):
        raise ValueError("variance_explained must be in (0, 1]")
    if not (0.0 < alpha < 1.0):
        raise ValueError("alpha must be in (0, 1)")
    if min_baseline < 2:
        raise ValueError("min_baseline must be >= 2")
    if not baseline_rows or not baseline_rows[0]:
        return _insufficient_pca_result()

    width = len(baseline_rows[0])
    clean_base = _clean_rows(baseline_rows, width)
    if len(clean_base) < min_baseline:
        return _insufficient_pca_result()
    clean_obs = _clean_rows(observed_rows, width)
    active_cols, z_base, z_obs = _standardize_folds(clean_base, clean_obs)
    shifts = _constant_feature_shifts(clean_base, clean_obs, active_cols)
    if not active_cols:
        return _merge_constant_shifts(_insufficient_pca_result(), shifts)

    model = _fit_pca_mewma_model(
        z_base, active_cols, lam, variance_explained, _step_alpha(alpha, len(clean_obs))
    )
    result = _score_observed(z_obs, model)
    if not clean_obs:
        result["status"] = "insufficient_observations"
    return _merge_constant_shifts(result, shifts)


def _hook_shift_direction(
    base_med: float,
    obs_med: float,
    base_std: float,
    z_score: float | None,
) -> str:
    delta_ms = obs_med - base_med
    ratio = (obs_med / base_med) if base_med > 0.0 else None
    rel_up = (ratio is not None and ratio >= 1.25) or (base_med <= 0.0 and obs_med >= 50.0)
    rel_down = ratio is not None and ratio <= 0.8
    stat_sig = (z_score is not None and abs(z_score) >= 2.0) or (
        base_std <= 0.0 and abs(delta_ms) >= 50.0
    )
    if delta_ms >= 50.0 and rel_up and stat_sig:
        return "up"
    if delta_ms <= -50.0 and rel_down and stat_sig:
        return "down"
    return "none"


def stop_hook_side_channel(
    baseline_ms: Sequence[float],
    observed_ms: Sequence[float],
) -> dict[str, Any]:
    """Flag concurrent Stop-hook latency shifts to avoid misattribution to model latency."""
    base = [float(v) for v in baseline_ms if math.isfinite(v) and v >= 0.0]
    obs = [float(v) for v in observed_ms if math.isfinite(v) and v >= 0.0]
    if len(base) < 3 or len(obs) < 3:
        return {
            "status": "insufficient_data",
            "shifted": False,
            "direction": "none",
            "may_confound_model_latency": False,
            "baseline_n": len(base),
            "observed_n": len(obs),
            "baseline_median_ms": round(statistics.median(base), 2) if base else None,
            "observed_median_ms": round(statistics.median(obs), 2) if obs else None,
            "delta_ms": None,
            "ratio": None,
            "z_score": None,
        }
    base_med = statistics.median(base)
    obs_med = statistics.median(obs)
    delta_ms = obs_med - base_med
    ratio = (obs_med / base_med) if base_med > 0.0 else None
    base_mean, base_std = baseline_stats(base)
    se = (base_std / math.sqrt(len(obs))) if base_std > 0.0 else 0.0
    z_score = ((statistics.fmean(obs) - base_mean) / se) if se > 0.0 else None
    direction = _hook_shift_direction(base_med, obs_med, base_std, z_score)
    return {
        "status": "ok",
        "shifted": direction != "none",
        "direction": direction,
        "may_confound_model_latency": direction == "up",
        "baseline_n": len(base),
        "observed_n": len(obs),
        "baseline_median_ms": round(base_med, 2),
        "observed_median_ms": round(obs_med, 2),
        "delta_ms": round(delta_ms, 2),
        "ratio": round(ratio, 4) if ratio is not None else None,
        "z_score": round(z_score, 4) if z_score is not None else None,
    }
