from __future__ import annotations

import datetime as dt
import json
import math
from typing import Any

import pytest

from agent_introspection.diagnosis import trends


def _make_daily_series(
    start: str,
    rates: list[float],
    *,
    tasks_per_day: int = 10,
    step_days: int = 1,
) -> list[dict[str, Any]]:
    origin = dt.date.fromisoformat(start)
    rows: list[dict[str, Any]] = []
    for idx, rate in enumerate(rates):
        day = (origin + dt.timedelta(days=idx * step_days)).isoformat()
        rows.append({
            "date": day,
            "tasks": tasks_per_day,
            "numerator": round(rate * tasks_per_day),
            "denominator": tasks_per_day,
        })
    return rows


def test_mann_kendall_exact_increasing_decreasing_ties_and_short() -> None:
    inc = trends.mann_kendall_test([1.0, 2.0, 3.0, 4.0, 5.0])
    assert inc["s_stat"] == pytest.approx(10.0)
    assert inc["tau"] == pytest.approx(1.0)
    # Var(S) = 5*4*15/18 = 50/3, Z = 9 / sqrt(50/3)
    expected_z = 9.0 / math.sqrt(50.0 / 3.0)
    assert inc["z_score"] == pytest.approx(expected_z, abs=1e-5)
    assert inc["p_value"] < 0.05

    dec = trends.mann_kendall_test([5.0, 4.0, 3.0, 2.0, 1.0])
    assert dec["s_stat"] == pytest.approx(-10.0)
    assert dec["tau"] == pytest.approx(-1.0)
    assert dec["z_score"] == pytest.approx(-expected_z, abs=1e-5)

    tied = trends.mann_kendall_test([1.0, 1.0, 2.0, 2.0, 3.0])
    assert tied["s_stat"] == pytest.approx(8.0)
    assert tied["tau"] == pytest.approx(0.8)
    assert tied["z_score"] > 0.0

    flat = trends.mann_kendall_test([2.0, 2.0, 2.0, 2.0])
    assert flat == {"s_stat": 0.0, "z_score": 0.0, "p_value": 1.0, "tau": 0.0}

    short = trends.mann_kendall_test([3.0, float("nan")])
    assert short == {"s_stat": 0.0, "z_score": 0.0, "p_value": 1.0, "tau": 0.0}


def test_theil_sen_slope_exact_outlier_robust_and_validation() -> None:
    xs = [0.0, 1.0, 2.0, 3.0, 4.0, 5.0]
    ys = [2.0, 4.5, 7.0, 9.5, 12.0, 14.5]
    assert trends.theil_sen_slope(xs, ys) == pytest.approx(2.5)

    # Single extreme outlier should not corrupt median pairwise slope.
    ys_outlier = [2.0, 4.5, 7.0, 999.0, 12.0, 14.5]
    assert trends.theil_sen_slope(xs, ys_outlier) == pytest.approx(2.5)

    assert trends.theil_sen_slope([1.0, 1.0], [2.0, 5.0]) == pytest.approx(0.0)
    assert trends.theil_sen_slope([1.0], [2.0]) == pytest.approx(0.0)

    with pytest.raises(ValueError, match="identical length"):
        trends.theil_sen_slope([1.0, 2.0], [1.0])


def test_select_active_day_windows_skips_idle_days_and_sorts() -> None:
    points = [
        {"date": "2026-10-05", "tasks": 5},
        {"date": "2026-10-01", "tasks": 4},
        {"date": "2026-10-02", "tasks": 0},
        {"date": "2026-10-03", "tasks": 6},
        {"date": "2026-10-04", "tasks": 0},
        {"date": "2026-10-06", "tasks": 7},
    ]
    recent, prior = trends.select_active_day_windows(points, recent_days=2, prior_days=2)
    assert [p["date"] for p in recent] == ["2026-10-05", "2026-10-06"]
    assert [p["date"] for p in prior] == ["2026-10-01", "2026-10-03"]

    with pytest.raises(ValueError, match="recent_days"):
        trends.select_active_day_windows(points, recent_days=0, prior_days=2)


def test_align_regime_markers_filters_and_normalizes_window() -> None:
    markers = [
        {
            "date": "2026-09-20",
            "kind": "model_shift",
            "label": "out of window early",
        },
        {
            "ts": "2026-10-13T14:22:00Z",
            "category": "prompt_labels_version",
            "description": "Jev v2 backfill",
            "from_value": "v1",
            "to_value": "v2",
        },
        {
            "date": "2026-10-05",
            "kind": "gate_commit",
            "label": "Add pre-commit hook",
            "commit_sha": "abc1234",
        },
        {
            "date": "2026-11-20",
            "kind": "hook_change",
            "label": "out of window late",
        },
    ]
    aligned = trends.align_regime_markers(markers, start_date="2026-10-01", end_date="2026-10-31")
    assert len(aligned) == 2
    assert aligned[0]["date"] == "2026-10-05"
    assert aligned[0]["kind"] == "gate_commit"
    assert aligned[0]["commit_sha"] == "abc1234"
    assert aligned[1]["date"] == "2026-10-13"
    assert aligned[1]["kind"] == "prompt_labels_version"
    assert aligned[1]["label"] == "Jev v2 backfill"

    assert (
        trends.align_regime_markers(markers, start_date="2026-10-31", end_date="2026-10-01") == []
    )


def test_classify_trend_improving_and_flat_states() -> None:
    markers = [
        {"date": "2026-10-25", "kind": "gate_commit", "label": "Added checks/run.sh"},
        {"date": "2026-11-02", "kind": "model_shift", "label": "Upgraded root model"},
    ]
    expected_keys = {
        "trend_state",
        "priority_route",
        "window_mode",
        "recent_rate",
        "prior_rate",
        "rate_ratio",
        "wilson_overlap",
        "slope",
        "mk_p_value",
        "active_days",
        "total_tasks",
        "regime_markers",
    }

    # 1. improving_resolved -> replicate_lever (gradual decline to near-zero)
    gradual_rates = [max(0.0, 0.45 - 0.015 * i) for i in range(30)] + [0.02] * 14
    resolved_pts = _make_daily_series("2026-10-01", gradual_rates, tasks_per_day=20)
    resolved = trends.classify_trend(resolved_pts, regime_markers=markers)
    assert set(resolved) == expected_keys
    assert resolved["trend_state"] == "improving_resolved"
    assert resolved["priority_route"] == "replicate_lever"
    assert resolved["wilson_overlap"] is False
    assert resolved["slope"] < 0.0
    assert resolved["mk_p_value"] < 0.05
    assert len(resolved["regime_markers"]) == 2
    json.dumps(resolved)

    # 2. improving_partial -> monitor_rollout
    partial_pts = _make_daily_series("2026-10-01", [0.40] * 30 + [0.20] * 14, tasks_per_day=20)
    partial = trends.classify_trend(partial_pts)
    assert partial["trend_state"] == "improving_partial"
    assert partial["priority_route"] == "monitor_rollout"
    assert partial["rate_ratio"] == pytest.approx(0.5)

    # 3. persistent_flat -> active_gap
    flat_rates = [0.25 if idx % 2 == 0 else 0.20 for idx in range(44)]
    flat_pts = _make_daily_series("2026-10-01", flat_rates, tasks_per_day=20)
    flat = trends.classify_trend(flat_pts)
    assert flat["trend_state"] == "persistent_flat"
    assert flat["priority_route"] == "active_gap"
    assert flat["wilson_overlap"] is True


def test_classify_trend_worsening_spike_and_insufficient_states() -> None:
    # 4. worsening_emerging -> active_gap
    worse_pts = _make_daily_series("2026-10-01", [0.05] * 30 + [0.35] * 14, tasks_per_day=20)
    worse = trends.classify_trend(worse_pts)
    assert worse["trend_state"] == "worsening_emerging"
    assert worse["priority_route"] == "active_gap"
    assert worse["wilson_overlap"] is False
    assert worse["rate_ratio"] == pytest.approx(7.0)

    # 5. episodic_spike -> incident_guard
    spike_rates = [0.05] * 20 + [0.65, 0.70] + [0.05] * 22
    spike_pts = _make_daily_series("2026-10-01", spike_rates, tasks_per_day=20)
    spike = trends.classify_trend(spike_pts)
    assert spike["trend_state"] == "episodic_spike"
    assert spike["priority_route"] == "incident_guard"

    # 6. insufficient_history -> hold_low_n (both active_days < 14 and total_tasks < 20)
    few_days = _make_daily_series("2026-10-01", [0.20] * 10, tasks_per_day=10)
    low_days = trends.classify_trend(few_days)
    assert low_days["trend_state"] == "insufficient_history"
    assert low_days["priority_route"] == "hold_low_n"

    few_tasks = _make_daily_series("2026-10-01", [0.20] * 18, tasks_per_day=1)
    low_tasks = trends.classify_trend(few_tasks)
    assert low_tasks["trend_state"] == "insufficient_history"
    assert low_tasks["priority_route"] == "hold_low_n"


def test_classify_trend_higher_is_better_metrics() -> None:
    # Verification rate improving 40% -> 95% => improving_resolved
    res_pts = _make_daily_series("2026-10-01", [0.40] * 30 + [0.95] * 14, tasks_per_day=20)
    res = trends.classify_trend(res_pts, lower_is_better=False)
    assert res["trend_state"] == "improving_resolved"
    assert res["priority_route"] == "replicate_lever"

    # Cache hit rate improving 40% -> 70% => improving_partial
    part_pts = _make_daily_series("2026-10-01", [0.40] * 30 + [0.70] * 14, tasks_per_day=20)
    part = trends.classify_trend(part_pts, lower_is_better=False)
    assert part["trend_state"] == "improving_partial"
    assert part["priority_route"] == "monitor_rollout"

    # Verify rate dropping 85% -> 55% => worsening_emerging
    worse_pts = _make_daily_series("2026-10-01", [0.85] * 30 + [0.55] * 14, tasks_per_day=20)
    worse = trends.classify_trend(worse_pts, lower_is_better=False)
    assert worse["trend_state"] == "worsening_emerging"
    assert worse["priority_route"] == "active_gap"

    # Brief 2-day cache cliff dip (90% -> 20% -> 90%) => episodic_spike
    dip_rates = [0.90] * 35 + [0.20, 0.20] + [0.90] * 7
    dip_pts = _make_daily_series("2026-10-01", dip_rates, tasks_per_day=20)
    dip = trends.classify_trend(dip_pts, lower_is_better=False)
    assert dip["trend_state"] == "episodic_spike"
    assert dip["priority_route"] == "incident_guard"


def test_classify_trend_active_days_vs_calendar_with_idle_gaps() -> None:
    # 20 active prior days at 35% failure, then a 14-day idle break, then 14 active days at 5%.
    # With calendar mode (recent=14, prior=42) + 10 trailing idle days, calendar recent window
    # shrinks to 4 active days while active_days mode keeps full 14 vs 20 active days.
    origin = dt.date(2026, 9, 1)
    points: list[dict[str, Any]] = []
    # Active days 0..19 (prior)
    for idx in range(20):
        day = (origin + dt.timedelta(days=idx)).isoformat()
        points.append({"date": day, "tasks": 10, "rate": 0.35})
    # Idle gap days 20..33
    for idx in range(20, 34):
        day = (origin + dt.timedelta(days=idx)).isoformat()
        points.append({"date": day, "tasks": 0, "rate": 0.0})
    # Active days 34..47 (recent 14 active days)
    for idx in range(34, 48):
        day = (origin + dt.timedelta(days=idx)).isoformat()
        points.append({"date": day, "tasks": 10, "rate": 0.05})
    # Trailing 14 idle days (vacation)
    for idx in range(48, 62):
        day = (origin + dt.timedelta(days=idx)).isoformat()
        points.append({"date": day, "tasks": 0, "rate": 0.0})

    cal = trends.classify_trend(points, window_mode="calendar", recent_days=14, prior_days=42)
    assert cal["trend_state"] == "insufficient_history"
    assert cal["window_mode"] == "calendar"

    active = trends.classify_trend(points, window_mode="active_days", recent_days=14, prior_days=42)
    assert active["trend_state"] == "improving_resolved"
    assert active["priority_route"] == "replicate_lever"
    assert active["window_mode"] == "active_days"
    assert active["active_days"] == 34
    assert active["total_tasks"] == 340


def test_classify_trend_continuous_metric_and_validation() -> None:
    origin = dt.date(2026, 10, 1)
    worse_latency = [
        {
            "date": (origin + dt.timedelta(days=i)).isoformat(),
            "tasks": 5,
            "value": 100.0 if i < 20 else 180.0,
        }
        for i in range(34)
    ]
    res = trends.classify_trend(worse_latency, metric_kind="median", lower_is_better=True)
    assert res["trend_state"] == "worsening_emerging"
    assert res["wilson_overlap"] is None
    assert res["recent_rate"] == pytest.approx(180.0)
    assert res["prior_rate"] == pytest.approx(100.0)

    improved_latency = [
        {
            "date": (origin + dt.timedelta(days=i)).isoformat(),
            "tasks": 5,
            "value": 200.0 if i < 20 else 80.0,
        }
        for i in range(34)
    ]
    imp = trends.classify_trend(improved_latency, metric_kind="median", lower_is_better=True)
    assert imp["trend_state"] == "improving_resolved"

    spike_latency = [
        {
            "date": (origin + dt.timedelta(days=i)).isoformat(),
            "tasks": 5,
            "value": 900.0 if i in (15, 16) else 100.0,
        }
        for i in range(34)
    ]
    spk = trends.classify_trend(spike_latency, metric_kind="median", lower_is_better=True)
    assert spk["trend_state"] == "episodic_spike"

    empty = trends.classify_trend([])
    assert empty["trend_state"] == "insufficient_history"
    assert empty["priority_route"] == "hold_low_n"
    assert empty["active_days"] == 0
    assert empty["total_tasks"] == 0
    assert empty["regime_markers"] == []

    higher_better_cont = [
        {
            "date": (origin + dt.timedelta(days=i)).isoformat(),
            "tasks": 5,
            "value": 50.0 if i < 20 else 70.0,
        }
        for i in range(34)
    ]
    partial_cont = trends.classify_trend(
        higher_better_cont, metric_kind="median", lower_is_better=False
    )
    assert partial_cont["trend_state"] == "improving_partial"
    assert partial_cont["priority_route"] == "monitor_rollout"

    with pytest.raises(ValueError, match="window_mode"):
        trends.classify_trend(worse_latency, window_mode="rolling")
    with pytest.raises(ValueError, match="weight_kind"):
        trends.classify_trend(worse_latency, weight_kind="bogus")
    with pytest.raises(ValueError, match="recent_days"):
        trends.classify_trend(worse_latency, recent_days=0)


def test_classify_trend_preserves_fractional_usd_spend_shares() -> None:
    origin = dt.date(2026, 9, 1)
    # 40 active days, 80 tasks (2/day), $0.40 daily spend; errored spend rises $0.10 -> $0.40.
    step_points = [
        {
            "date": (origin + dt.timedelta(days=idx)).isoformat(),
            "tasks": 2,
            "numerator": 0.10 if idx < 26 else 0.40,
            "denominator": 0.40,
        }
        for idx in range(40)
    ]
    step_res = trends.classify_trend(step_points, window_mode="active_days")
    assert step_res["trend_state"] == "worsening_emerging"
    assert step_res["priority_route"] == "active_gap"
    assert step_res["prior_rate"] == pytest.approx(0.25)
    assert step_res["recent_rate"] == pytest.approx(1.0)
    assert step_res["rate_ratio"] == pytest.approx(4.0)
    assert step_res["wilson_overlap"] is False
    assert step_res["mk_p_value"] < 0.05
    assert step_res["active_days"] == 40
    assert step_res["total_tasks"] == 80

    # Smooth monotonic ramp from $0.10 -> $0.40 over 40 days ($0.40/day).
    ramp_points = [
        {
            "date": (origin + dt.timedelta(days=idx)).isoformat(),
            "tasks": 2,
            "numerator": 0.10 + (0.30 * idx / 39.0),
            "denominator": 0.40,
        }
        for idx in range(40)
    ]
    ramp_res = trends.classify_trend(
        ramp_points, weight_kind="continuous", window_mode="active_days"
    )
    assert ramp_res["trend_state"] == "worsening_emerging"
    assert ramp_res["recent_rate"] is not None
    assert ramp_res["prior_rate"] is not None
    assert ramp_res["recent_rate"] > ramp_res["prior_rate"]
    assert ramp_res["slope"] > 0.0
    assert ramp_res["mk_p_value"] < 0.05
    assert ramp_res["wilson_overlap"] is False

    # Noisy flat fractional spend stays persistent_flat with overlapping continuous CIs.
    flat_points = [
        {
            "date": (origin + dt.timedelta(days=idx)).isoformat(),
            "tasks": 2,
            "numerator": 0.08 if idx % 2 == 0 else 0.12,
            "denominator": 0.40,
        }
        for idx in range(40)
    ]
    flat_res = trends.classify_trend(
        flat_points, weight_kind="continuous", window_mode="active_days"
    )
    assert flat_res["trend_state"] == "persistent_flat"
    assert flat_res["prior_rate"] == pytest.approx(0.25)
    assert flat_res["recent_rate"] == pytest.approx(0.25)
    assert flat_res["wilson_overlap"] is True

    # Ratio CI is scale-invariant in currency units (dollars vs cents).
    ci_usd = trends.weighted_ratio_interval([(0.10, 0.40), (0.20, 0.40), (0.15, 0.80)])
    ci_cents = trends.weighted_ratio_interval([(10.0, 40.0), (20.0, 40.0), (15.0, 80.0)])
    assert ci_usd[0] is not None
    assert ci_usd[1] is not None
    assert ci_usd[0] == pytest.approx(ci_cents[0])
    assert ci_usd[1] == pytest.approx(ci_cents[1])
    assert trends.weighted_ratio_interval([(0.10, 0.40)]) == (None, None)


def test_canonical_trend_states_and_priority_routes_contract() -> None:
    assert tuple(trends.PRIORITY_ROUTES) == trends.TREND_STATES
    assert set(trends.PRIORITY_ROUTES.values()) == {
        "replicate_lever",
        "monitor_rollout",
        "active_gap",
        "incident_guard",
        "hold_low_n",
    }
    assert trends.NOT_APPLICABLE_ROUTE == "not_applicable"
    assert set(trends.VALID_PRIORITY_ROUTES) == {
        "replicate_lever",
        "monitor_rollout",
        "active_gap",
        "incident_guard",
        "hold_low_n",
        "not_applicable",
    }
    assert trends.MIN_TREND_TASKS == 20
    assert trends.MIN_TREND_ACTIVE_DAYS == 14
    assert trends.DEFAULT_RECENT_DAYS == 14
    assert trends.DEFAULT_PRIOR_DAYS == 42


def test_prior_window_historical_spike_does_not_override_resolved_recent_window() -> None:
    # 30 prior days with a 3-day 80% spike (overall prior rate = 8%), then 14 recent days at 0%.
    # A prior-only spike must not override improving_resolved when recent rate is 0%.
    resolved_after_spike = [0.0] * 10 + [0.80, 0.80, 0.80] + [0.0] * 17 + [0.0] * 14
    pts = _make_daily_series("2026-10-01", resolved_after_spike, tasks_per_day=20)
    res = trends.classify_trend(pts)
    assert res["trend_state"] == "improving_resolved"
    assert res["priority_route"] == "replicate_lever"

    # Near-zero recent rate (1%) after a prior spike also resolves instead of episodic_spike.
    near_zero_after_spike = [0.0] * 10 + [0.90, 0.90, 0.90] + [0.0] * 17 + [0.01] * 14
    pts_nz = _make_daily_series("2026-10-01", near_zero_after_spike, tasks_per_day=20)
    res_nz = trends.classify_trend(pts_nz)
    assert res_nz["trend_state"] == "improving_resolved"

    # A spike inside the RECENT 14-day window still triggers episodic_spike.
    recent_spike = [0.0] * 30 + [0.0] * 6 + [0.75, 0.80] + [0.0] * 6
    pts_recent = _make_daily_series("2026-10-01", recent_spike, tasks_per_day=20)
    res_recent = trends.classify_trend(pts_recent)
    assert res_recent["trend_state"] == "episodic_spike"
    assert res_recent["priority_route"] == "incident_guard"


def test_active_days_window_respects_as_of_cutoff_without_future_leakage() -> None:
    # 30 calm days (0.05) from Oct 1..Oct 30, followed by 14 bad days (0.80) from Oct 31..Nov 13.
    rates = [0.05] * 30 + [0.80] * 14
    pts = _make_daily_series("2026-10-01", rates, tasks_per_day=20)

    # Retrospective evaluation as_of=2026-10-30 MUST NOT see Oct 31..Nov 13.
    recent_win, prior_win = trends.select_active_day_windows(
        pts, recent_days=14, prior_days=42, as_of=dt.date(2026, 10, 30)
    )
    assert max(str(p["date"]) for p in recent_win) == "2026-10-30"
    assert len(recent_win) == 14
    assert len(prior_win) == 16

    retro = trends.classify_trend(
        pts,
        window_mode="active_days",
        recent_days=14,
        prior_days=42,
        as_of=dt.date(2026, 10, 30),
    )
    assert retro["trend_state"] == "persistent_flat"
    assert retro["recent_rate"] == pytest.approx(0.05)
    assert retro["active_days"] == 30

    # Without as_of, the post-Oct-30 regression IS detected.
    current = trends.classify_trend(pts, window_mode="active_days", recent_days=14, prior_days=42)
    assert current["trend_state"] == "worsening_emerging"
    assert current["recent_rate"] == pytest.approx(0.80)
