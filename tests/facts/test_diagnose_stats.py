from __future__ import annotations

import math
from typing import Any

import pytest

from agent_introspection import diagnose_stats as stats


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
