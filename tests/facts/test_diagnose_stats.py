from __future__ import annotations

import math
import random
import statistics
from typing import Any

import pytest

from agent_introspection.foundation import stats as stats


def test_wilson_interval_handles_empty_extremes_and_midpoint() -> None:
    assert stats.wilson_interval(0, 0) == (None, None)
    assert stats.wilson_interval(5, -1) == (None, None)

    lo_zero, hi_zero = stats.wilson_interval(0, 100)
    assert lo_zero == pytest.approx(0.0)
    assert hi_zero is not None
    assert 3.0 < hi_zero < 4.5

    lo_full, hi_full = stats.wilson_interval(100, 100)
    assert lo_full is not None
    assert 95.5 < lo_full < 97.0
    assert hi_full == pytest.approx(100.0)

    lo_mid, hi_mid = stats.wilson_interval(50, 100)
    assert lo_mid is not None
    assert hi_mid is not None
    assert 40.0 < lo_mid < 41.0
    assert 59.0 < hi_mid < 60.0
    assert math.isclose((lo_mid + hi_mid) / 2.0, 50.0, abs_tol=0.1)


def test_wilson_interval_clamps_out_of_range_successes() -> None:
    assert stats.wilson_interval(-5, 20) == stats.wilson_interval(0, 20)
    assert stats.wilson_interval(25, 20) == stats.wilson_interval(20, 20)


def test_rate_comparison_enforces_noise_floor_and_non_overlapping_wilson_cis() -> None:
    low_n = stats.rate_comparison(9, 10, 1, 10)
    assert low_n["low_n"] is True
    assert low_n["significant"] is False
    assert low_n["delta_pp"] == pytest.approx(80.0)

    sig = stats.rate_comparison(40, 100, 15, 100)
    assert sig["low_n"] is False
    assert sig["significant"] is True
    assert sig["recent_rate"] == pytest.approx(40.0)
    assert sig["baseline_rate"] == pytest.approx(15.0)
    assert sig["delta_pp"] == pytest.approx(25.0)

    overlapping = stats.rate_comparison(25, 100, 20, 100)
    assert overlapping["low_n"] is False
    assert overlapping["significant"] is False

    empty = stats.rate_comparison(0, 0, 10, 50)
    assert empty["recent_rate"] is None
    assert empty["delta_pp"] is None
    assert empty["significant"] is False


def test_mix_adjusted_rate_removes_simpsons_paradox_task_mix_shift() -> None:
    # Within each task_type the rate did NOT change (bugfix=40%, docs=10%),
    # but recent shifted heavily toward bugfix so unadjusted rate jumped +21pp.
    strata = [
        {"task_type": "bugfix", "recent_n": 32, "recent_den": 80, "base_n": 8, "base_den": 20},
        {"task_type": "docs", "recent_n": 2, "recent_den": 20, "base_n": 8, "base_den": 80},
        {"task_type": "rare", "recent_n": 1, "recent_den": 1, "base_n": 0, "base_den": 2},
    ]
    result = stats.mix_adjusted_rate(strata, min_stratum_n=3)
    assert result["strata_used"] == ["bugfix", "docs"]
    assert result["baseline_adjusted"] == pytest.approx(16.0)
    assert result["recent_adjusted"] == pytest.approx(16.0)
    assert result["delta_pp"] == pytest.approx(0.0)
    assert result["unadjusted_delta_pp"] is not None
    assert result["unadjusted_delta_pp"] > 15.0
    assert math.isclose(result["covered_baseline_share"], 100 / 102, abs_tol=0.001)


def test_mix_adjusted_rate_handles_no_eligible_strata() -> None:
    strata = [
        {"task_type": "bugfix", "recent_n": 1, "recent_den": 2, "base_n": 1, "base_den": 2},
    ]
    result = stats.mix_adjusted_rate(strata, min_stratum_n=3)
    assert result["strata_used"] == []
    assert result["covered_baseline_share"] == pytest.approx(0.0)
    assert result["recent_adjusted"] is None
    assert result["baseline_adjusted"] is None
    assert result["delta_pp"] is None


def test_mix_adjusted_median_uses_baseline_weights_and_handles_missing() -> None:
    strata: list[dict[str, Any]] = [
        {
            "task_type": "bugfix",
            "recent_median": 500.0,
            "recent_den": 50,
            "base_median": 1000.0,
            "base_den": 60,
        },
        {
            "task_type": "docs",
            "recent_median": 200.0,
            "recent_den": 10,
            "base_median": 200.0,
            "base_den": 40,
        },
        {
            "task_type": "ops",
            "recent_median": None,
            "recent_den": 10,
            "base_median": 300.0,
            "base_den": 10,
        },
    ]
    result = stats.mix_adjusted_median(strata, min_stratum_n=3)
    assert result["strata_used"] == ["bugfix", "docs"]
    assert result["baseline_adjusted"] == pytest.approx(680.0)
    assert result["recent_adjusted"] == pytest.approx(380.0)
    assert result["delta"] == pytest.approx(-300.0)
    assert result["pct_change"] == pytest.approx(-44.12)
    assert math.isclose(result["covered_baseline_share"], 100 / 110, abs_tol=0.001)

    empty_strata: list[dict[str, Any]] = []
    empty = stats.mix_adjusted_median(empty_strata, min_stratum_n=3)
    assert empty["recent_adjusted"] is None
    assert empty["unadjusted_delta"] is None


def test_cusum_detect_catches_upward_and_downward_step_changes_and_zero_std() -> None:
    up_series = [
        ("2026-11-01", 10.0),
        ("2026-11-02", 10.2),
        ("2026-11-03", 9.8),
        ("2026-11-04", 15.0),
        ("2026-11-05", 15.0),
        ("2026-11-06", 15.0),
    ]
    up = stats.cusum_detect(up_series, baseline_mean=10.0, baseline_std=2.0)
    assert up["triggered"] is True
    assert up["direction"] == "up"
    assert up["first_trigger_day"] == "2026-11-05"
    assert up["peak_day"] == "2026-11-06"
    assert up["threshold"] == pytest.approx(4.0)
    assert up["peak_stat"] >= up["threshold"]

    down_series = [
        ("2026-11-01", 10.0),
        ("2026-11-02", 4.0),
        ("2026-11-03", 4.0),
        ("2026-11-04", 4.0),
    ]
    down = stats.cusum_detect(down_series, baseline_mean=10.0, baseline_std=2.0)
    assert down["triggered"] is True
    assert down["direction"] == "down"
    assert down["first_trigger_day"] == "2026-11-03"

    stable = stats.cusum_detect(
        [("2026-11-01", 10.1), ("2026-11-02", 9.9), ("2026-11-03", float("nan"))],
        baseline_mean=10.0,
        baseline_std=2.0,
    )
    assert stable["triggered"] is False
    assert stable["direction"] == "none"

    zero_std = stats.cusum_detect(up_series, baseline_mean=10.0, baseline_std=0.0)
    assert zero_std["triggered"] is False
    assert zero_std["threshold"] == pytest.approx(0.0)


def test_ewma_detect_time_varying_limits_drift_and_edge_cases() -> None:
    drift_series = [(f"2026-11-{day:02d}", 13.0) for day in range(1, 15)]
    res = stats.ewma_detect(drift_series, baseline_mean=10.0, baseline_std=2.0)
    assert res["triggered"] is True
    assert res["direction"] == "up"
    assert res["first_trigger_day"] is not None
    assert res["latest_z"] > res["ucl"]

    # t=1 -> z_1 = 0.2*12 + 0.8*10 = 10.4
    # half = 2.7 * 2.0 * sqrt((0.2/1.8) * (1 - 0.8^2)) = 5.4 * sqrt(0.04) = 1.08
    one_step = stats.ewma_detect(
        [("2026-11-01", 12.0)], baseline_mean=10.0, baseline_std=2.0, lam=0.2, l_sigma=2.7
    )
    assert one_step["triggered"] is False
    assert one_step["latest_z"] == pytest.approx(10.4)
    assert one_step["ucl"] == pytest.approx(11.08)
    assert one_step["lcl"] == pytest.approx(8.92)

    recovered = stats.ewma_detect(
        [("2026-11-01", 0.0), ("2026-11-02", 18.0)],
        baseline_mean=10.0,
        baseline_std=2.0,
    )
    assert recovered["triggered"] is True
    assert recovered["direction"] == "down"
    assert recovered["first_trigger_day"] == "2026-11-01"

    zero_std = stats.ewma_detect([("2026-11-01", 12.0)], baseline_mean=10.0, baseline_std=0.0)
    assert zero_std["triggered"] is False
    assert zero_std["latest_z"] == pytest.approx(10.4)
    assert zero_std["ucl"] == pytest.approx(10.0)

    empty = stats.ewma_detect([], baseline_mean=10.0, baseline_std=2.0)
    assert empty["triggered"] is False
    assert empty["latest_z"] is None

    with pytest.raises(ValueError, match="lam"):
        stats.ewma_detect([], baseline_mean=10.0, baseline_std=2.0, lam=0.0)


def test_lift_row_and_baseline_stats() -> None:
    row = stats.lift_row(">=150k", 15, 50, 30, 200, min_n=10)
    assert row["group"] == ">=150k"
    assert row["rate"] == pytest.approx(30.0)
    assert row["overall_rate"] == pytest.approx(15.0)
    assert row["delta_pp"] == pytest.approx(15.0)
    assert row["relative_lift"] == pytest.approx(2.0)
    assert row["low_n"] is False
    assert row["wilson_ci"][0] is not None

    low = stats.lift_row("tiny", 1, 5, 0, 100, min_n=10)
    assert low["low_n"] is True
    assert low["relative_lift"] is None

    assert stats.baseline_stats([]) == (0.0, 0.0)
    assert stats.baseline_stats([5.0]) == (5.0, 0.0)
    mean, std = stats.baseline_stats([10.0, 12.0, 14.0, float("nan")])
    assert mean == pytest.approx(12.0)
    assert std == pytest.approx(2.0)


def _sample_correlated_row(
    rng: random.Random,
    *,
    shift: tuple[float, ...] | None = None,
    off_manifold: float = 0.0,
) -> list[float]:
    f1 = rng.gauss(0.0, 1.0)
    f2 = rng.gauss(0.0, 1.0)
    row = [
        f1 + 0.30 * rng.gauss(0.0, 1.0),
        0.90 * f1 + 0.30 * rng.gauss(0.0, 1.0),
        f2 + 0.30 * rng.gauss(0.0, 1.0),
        0.85 * f2 + 0.30 * rng.gauss(0.0, 1.0),
        0.50 * f1 - 0.50 * f2 + 0.40 * rng.gauss(0.0, 1.0),
    ]
    if shift is not None:
        for idx, delta in enumerate(shift):
            row[idx] += delta
    if off_manifold:
        row[1] -= off_manifold
    return row


def test_pca_q_mewma_monte_carlo_stationary_far_and_drift_detection() -> None:
    rng = random.Random(42)
    n_trials = 120
    baseline_len = 30
    horizon_len = 14

    stationary_alerts = 0
    for _ in range(n_trials):
        base = [_sample_correlated_row(rng) for _ in range(baseline_len)]
        obs = [_sample_correlated_row(rng) for _ in range(horizon_len)]
        res = stats.pca_q_mewma_detect(base, obs)
        assert res["status"] == "ok"
        assert len(res["q_values"]) == horizon_len
        assert len(res["t2_values"]) == horizon_len
        if res["triggered"]:
            stationary_alerts += 1
    assert stationary_alerts / n_trials <= 0.10

    step_detections = 0
    step_leads: list[int] = []
    for _ in range(n_trials):
        base = [_sample_correlated_row(rng) for _ in range(baseline_len)]
        obs = [
            _sample_correlated_row(rng, shift=(1.8, 0.0, 0.0, 0.0, 0.0)) for _ in range(horizon_len)
        ]
        res = stats.pca_q_mewma_detect(base, obs)
        if res["triggered"]:
            step_detections += 1
            assert res["first_alert_index"] is not None
            step_leads.append(res["first_alert_index"])
    assert step_detections / n_trials >= 0.80
    assert statistics.median(step_leads) <= 5

    gradual_detections = 0
    for _ in range(n_trials):
        base = [_sample_correlated_row(rng) for _ in range(baseline_len)]
        obs = [
            _sample_correlated_row(rng, shift=(0.30 * step, 0.0, 0.30 * step, 0.0, 0.0))
            for step in range(1, horizon_len + 1)
        ]
        res = stats.pca_q_mewma_detect(base, obs)
        if res["triggered"]:
            gradual_detections += 1
    assert gradual_detections / n_trials >= 0.80

    off_manifold_detections = 0
    off_leads: list[int] = []
    for _ in range(n_trials):
        base = [_sample_correlated_row(rng) for _ in range(baseline_len)]
        obs = [_sample_correlated_row(rng, off_manifold=2.2) for _ in range(horizon_len)]
        res = stats.pca_q_mewma_detect(base, obs)
        if res["triggered"] and any(res["q_alerts"]):
            off_manifold_detections += 1
            assert res["first_alert_index"] is not None
            off_leads.append(res["first_alert_index"])
    assert off_manifold_detections / n_trials >= 0.80
    assert statistics.median(off_leads) <= 3


def test_pca_q_mewma_30d_far_and_dominant_feature_attribution() -> None:
    rng = random.Random(101)
    n_trials = 100
    stationary_alerts_30d = 0
    for _ in range(n_trials):
        base = [_sample_correlated_row(rng) for _ in range(30)]
        obs = [_sample_correlated_row(rng) for _ in range(30)]
        if stats.pca_q_mewma_detect(base, obs)["triggered"]:
            stationary_alerts_30d += 1
    assert stationary_alerts_30d / n_trials <= 0.10

    feat0_identified = 0
    triggered_count = 0
    for _ in range(n_trials):
        base = [_sample_correlated_row(rng) for _ in range(30)]
        obs = [_sample_correlated_row(rng, shift=(2.0, 0.0, 0.0, 0.0, 0.0)) for _ in range(14)]
        res = stats.pca_q_mewma_detect(base, obs)
        if res["triggered"]:
            triggered_count += 1
            if 0 in res["dominant_feature_indices"]:
                feat0_identified += 1
    assert triggered_count / n_trials >= 0.90
    assert feat0_identified / triggered_count >= 0.80


def test_pca_q_mewma_handles_constant_singular_insufficient_and_no_leakage() -> None:
    rng = random.Random(7)
    # Col 0 constant, Col 2 == 2 * Col 1 (perfect collinearity), Col 3 independent.
    base = []
    for _ in range(25):
        x1 = rng.gauss(0.0, 1.0)
        x3 = rng.gauss(0.0, 1.0)
        base.append([5.0, x1, 2.0 * x1, x3])

    obs_shift = [[5.0, rng.gauss(0.0, 1.0), rng.gauss(0.0, 1.0), 4.0] for _ in range(8)]
    res = stats.pca_q_mewma_detect(base, obs_shift)
    assert res["status"] == "ok"
    assert res["triggered"] is True
    # Constant col 0 dropped cleanly; original indices >= 1 preserved.
    assert 0 not in res["dominant_feature_indices"]
    assert res["dominant_feature_indices"]

    # Zero future leakage: UCLs depend only on baseline, never on observed_rows.
    res_empty_obs = stats.pca_q_mewma_detect(base, [])
    assert res_empty_obs["status"] == "insufficient_observations"
    assert res_empty_obs["triggered"] is False
    assert res_empty_obs["q_ucl"] == res["q_ucl"]
    assert res_empty_obs["t2_ucl"] == res["t2_ucl"]
    assert res_empty_obs["n_components"] == res["n_components"]

    # Single active feature (d == 1) works cleanly via MEWMA without crashing Q.
    base_1d = [[float(i % 5)] for i in range(15)]
    obs_1d = [[20.0] for _ in range(5)]
    res_1d = stats.pca_q_mewma_detect(base_1d, obs_1d)
    assert res_1d["status"] == "ok"
    assert res_1d["n_components"] == 1
    assert res_1d["q_alerts"] == [False] * 5
    assert res_1d["triggered"] is True
    assert res_1d["dominant_feature_indices"] == [0]

    # Insufficient baseline cases
    short = stats.pca_q_mewma_detect(base[:5], obs_shift, min_baseline=10)
    assert short["status"] == "insufficient_baseline"
    assert short["triggered"] is False
    assert short["q_ucl"] is None

    all_const = stats.pca_q_mewma_detect([[1.0, 2.0]] * 15, [[1.0, 2.0]] * 5)
    assert all_const["status"] == "insufficient_baseline"

    empty = stats.pca_q_mewma_detect([], obs_shift)
    assert empty["status"] == "insufficient_baseline"

    with pytest.raises(ValueError, match="lam"):
        stats.pca_q_mewma_detect(base, obs_shift, lam=0.0)
    with pytest.raises(ValueError, match="variance_explained"):
        stats.pca_q_mewma_detect(base, obs_shift, variance_explained=1.5)
    with pytest.raises(ValueError, match="alpha"):
        stats.pca_q_mewma_detect(base, obs_shift, alpha=1.0)
    with pytest.raises(ValueError, match="min_baseline"):
        stats.pca_q_mewma_detect(base, obs_shift, min_baseline=1)


def test_stop_hook_side_channel_flags_latency_shifts_and_low_n() -> None:
    base = [110.0, 120.0, 115.0, 125.0, 118.0, 122.0]
    slow = [280.0, 310.0, 295.0, 305.0, 320.0]
    up = stats.stop_hook_side_channel(base, slow)
    assert up["status"] == "ok"
    assert up["shifted"] is True
    assert up["direction"] == "up"
    assert up["may_confound_model_latency"] is True
    assert up["delta_ms"] is not None
    assert up["delta_ms"] > 150.0

    stable = stats.stop_hook_side_channel(base, [118.0, 122.0, 116.0, 124.0])
    assert stable["status"] == "ok"
    assert stable["shifted"] is False
    assert stable["direction"] == "none"
    assert stable["may_confound_model_latency"] is False

    faster = stats.stop_hook_side_channel([300.0, 310.0, 295.0, 305.0], [100.0, 105.0, 95.0, 102.0])
    assert faster["status"] == "ok"
    assert faster["shifted"] is True
    assert faster["direction"] == "down"
    assert faster["may_confound_model_latency"] is False

    const_shift = stats.stop_hook_side_channel([100.0, 100.0, 100.0], [220.0, 220.0, 220.0])
    assert const_shift["shifted"] is True
    assert const_shift["may_confound_model_latency"] is True

    low = stats.stop_hook_side_channel([100.0, 110.0], [300.0, 310.0])
    assert low["status"] == "insufficient_data"
    assert low["shifted"] is False
    assert low["may_confound_model_latency"] is False


def test_pca_q_mewma_flags_shift_in_constant_baseline_feature() -> None:
    rng = random.Random(11)
    base = [[0.0, rng.gauss(0.0, 1.0), rng.gauss(0.0, 1.0)] for _ in range(40)]
    obs_shift = [[20.0, rng.gauss(0.0, 1.0), rng.gauss(0.0, 1.0)] for _ in range(10)]
    res = stats.pca_q_mewma_detect(base, obs_shift)
    assert res["status"] == "ok"
    assert res["triggered"] is True
    assert res["first_alert_index"] == 0
    assert res["dominant_feature_indices"][0] == 0
    assert res["constant_feature_shifts"] == [
        {"feature_index": 0, "baseline_value": 0.0, "departures": 10, "first_departure_index": 0}
    ]

    obs_single = [[0.0, rng.gauss(0.0, 0.3), rng.gauss(0.0, 0.3)] for _ in range(9)]
    obs_single.append([1.0, 0.0, 0.0])
    assert stats.pca_q_mewma_detect(base, obs_single)["constant_feature_shifts"] == []

    all_const = stats.pca_q_mewma_detect([[0.0, 2.0]] * 15, [[5.0, 2.0]] * 5)
    assert all_const["triggered"] is True
    assert all_const["dominant_feature_indices"] == [0]


def test_pca_q_mewma_reports_missing_observations() -> None:
    rng = random.Random(5)
    base = [[rng.gauss(0.0, 1.0), rng.gauss(0.0, 1.0)] for _ in range(20)]
    res = stats.pca_q_mewma_detect(base, [])
    assert res["status"] == "insufficient_observations"
    assert res["triggered"] is False


def test_pca_q_mewma_false_alerts_stay_rare_over_long_observation_horizons() -> None:
    triggered = 0
    for seed in range(8):
        rng = random.Random(1000 + seed)
        base = [[rng.gauss(0.0, 1.0) for _ in range(8)] for _ in range(400)]
        obs = [[rng.gauss(0.0, 1.0) for _ in range(8)] for _ in range(2000)]
        triggered += stats.pca_q_mewma_detect(base, obs)["triggered"]
    assert triggered <= 1
