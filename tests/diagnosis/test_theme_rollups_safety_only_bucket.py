"""Regression tests for safety-only buckets and sparse rollup dicts in theme_rollups."""

from __future__ import annotations

from datetime import date
from typing import Any

import pytest

from agent_introspection.diagnosis import theme_rollups

_EXPECTED_PORTFOLIO_THEMES = [meta[0] for meta in theme_rollups._PORTFOLIO_THEME_META]


def _rollup_row(day: str, bucket: str, **overrides: Any) -> dict[str, Any]:
    row: dict[str, Any] = {
        "date": day,
        "project_bucket": bucket,
        "tasks": 12,
        "abandoned_red_verify_tasks": 1,
        "ignored_instruction_tasks": 1,
        "corrected_next_tasks": 2,
        "corrected_next_den": 12,
        "assistant_correction_next_tasks": 1,
        "unclassified_correction_tasks": 1,
        "tool_calls": 20,
        "failed_tool_calls": 2,
        "explicit_outcome_calls": 20,
        "errored_tasks": 1,
        "cache_cliff_tasks": 1,
        "delegated_tasks": 12,
        "delegated_errored_tasks": 1,
        "input_tokens": 1000,
        "output_tokens": 500,
        "errored_tokens": 150,
        "cost_usd": 1.0,
        "errored_cost_usd": 0.1,
        "gate_bypasses": 0,
        "gate_bypass_tasks": 0,
        "policy_blocked_calls": 0,
        "env_failure_tasks": 1,
    }
    row.update(overrides)
    return row


@pytest.mark.parametrize("window_mode", ["calendar", "active_days"])
@pytest.mark.parametrize("th13_affected_calls", [0, 3])
def test_portfolio_health_with_safety_only_bucket(
    window_mode: str,
    th13_affected_calls: int,
) -> None:
    """A bucket present only in safety_daily_rows must not raise KeyError."""
    daily_rows = [
        _rollup_row("2026-11-10", "repo:main"),
        _rollup_row("2026-12-01", "repo:main"),
    ]
    safety_daily_rows = [
        {
            "date": "2026-12-01",
            "project_bucket": "repo:safety-only",
            "th13_affected_calls": th13_affected_calls,
            "compromise_affected_calls": th13_affected_calls,
            "compromise_secret_exposures": 0,
            "compromise_sensitive_access": th13_affected_calls,
        },
        {
            "date": "2026-12-01",
            "project_bucket": "repo:main",
            "th13_affected_calls": 1,
            "compromise_affected_calls": 1,
            "compromise_secret_exposures": 0,
            "compromise_sensitive_access": 1,
        },
    ]

    health = theme_rollups.compute_portfolio_theme_health(
        daily_rows,
        safety_daily_rows=safety_daily_rows,
        as_of=date(2026, 12, 2),
        window_mode=window_mode,
        min_pocket_den=1,
    )

    assert [entry["theme_id"] for entry in health] == _EXPECTED_PORTFOLIO_THEMES
    by_theme = {entry["theme_id"]: entry for entry in health}
    assert by_theme["TH-01"]["best_bucket"] == "repo:main"
    expected_recent_tasks = 24 if window_mode == "active_days" else 12
    assert by_theme["TH-01"]["recent_tasks"] == expected_recent_tasks
    assert by_theme["TH-13"]["best_bucket"] == "repo:main"
    expected_th13_best = 1.0 / 40.0 if window_mode == "active_days" else 1.0 / 20.0
    assert by_theme["TH-13"]["best_rate"] == pytest.approx(expected_th13_best, abs=1e-5)
    if th13_affected_calls > 0:
        assert by_theme["TH-13"]["worst_bucket"] == "repo:safety-only"
        assert by_theme["TH-13"]["worst_rate"] == pytest.approx(1.0, abs=1e-5)


def test_portfolio_health_with_mismatched_pocket_windows() -> None:
    """Buckets with rollup rows outside and safety rows inside the pocket (and vice versa) work."""
    daily_rows = [
        # Outside 14-day pocket (as_of=2026-12-02 -> pocket starts 2026-11-19)
        _rollup_row("2026-11-10", "repo:stale-rollup"),
        # Inside 14-day pocket
        _rollup_row("2026-12-01", "repo:fresh-rollup"),
    ]
    safety_daily_rows = [
        # Inside pocket for repo:stale-rollup (zero affected -> previously empty by_day!)
        {
            "date": "2026-12-01",
            "project_bucket": "repo:stale-rollup",
            "th13_affected_calls": 0,
            "compromise_affected_calls": 0,
        },
        # Outside pocket for repo:fresh-rollup
        {
            "date": "2026-11-10",
            "project_bucket": "repo:fresh-rollup",
            "th13_affected_calls": 2,
            "compromise_affected_calls": 2,
        },
    ]

    health = theme_rollups.compute_portfolio_theme_health(
        daily_rows,
        safety_daily_rows=safety_daily_rows,
        pocket_days=14,
        as_of=date(2026, 12, 2),
        min_pocket_den=1,
    )

    assert [entry["theme_id"] for entry in health] == _EXPECTED_PORTFOLIO_THEMES
    by_theme = {entry["theme_id"]: entry for entry in health}
    assert by_theme["TH-04"]["qualifying_projects"] == 1
    assert by_theme["TH-04"]["best_bucket"] == "repo:fresh-rollup"
    assert by_theme["TH-13"]["qualifying_projects"] == 1
    assert by_theme["TH-13"]["best_bucket"] == "repo:fresh-rollup"
    assert by_theme["TH-13"]["best_rate"] == pytest.approx(0.0, abs=1e-5)


def test_merge_bucket_days_initializes_all_rollup_keys_for_empty_or_zero_safety() -> None:
    """_merge_bucket_days always returns every rollup metric key defaulted to 0.0."""
    expected_keys = set(theme_rollups._empty_rollup_acc())

    empty_merged = theme_rollups._merge_bucket_days((), (), unified=False)
    zero_safety_merged = theme_rollups._merge_bucket_days(
        (),
        [{"date": "2026-12-01", "project_bucket": "repo:quiet", "th13_affected_calls": 0}],
        unified=True,
    )

    for merged in (empty_merged, zero_safety_merged):
        assert expected_keys <= set(merged)
        assert merged["tasks"] == pytest.approx(0.0)
        assert merged["_th13_num"] == pytest.approx(0.0)
        assert merged["_th13_den"] == pytest.approx(0.0)


def test_portfolio_theme_pair_empty_dict_returns_zero_tuple_for_all_themes() -> None:
    """_portfolio_theme_pair and helpers never raise KeyError on empty/partial mappings."""
    for theme_id in _EXPECTED_PORTFOLIO_THEMES:
        assert theme_rollups._portfolio_theme_pair({}, theme_id) == (0.0, 0.0, 0)

    assert theme_rollups._th07_portfolio_pair({}) == (0.0, 0.0, 0)
    assert theme_rollups._th09_portfolio_pair({}) == (0.0, 0.0, 0)
    assert theme_rollups._portfolio_theme_pair({"_th13_den": 4.0}, "TH-13") == (0.0, 4.0, 0)
