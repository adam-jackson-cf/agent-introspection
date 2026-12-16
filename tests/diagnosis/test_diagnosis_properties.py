"""Hypothesis property-based tests for diagnosis filters, portfolio health, buckets, and stats."""

from __future__ import annotations

import datetime as dt
import math
from typing import Any

from hypothesis import Phase, given, settings, strategies as st

from agent_introspection.diagnosis import filters, theme_rollups, trends
from agent_introspection.facts import project_buckets
from agent_introspection.foundation import stats

_T1_PHASES = tuple(phase for phase in Phase if phase is not Phase.explain)
_SETTINGS = settings(
    max_examples=80,
    deadline=None,
    derandomize=True,
    database=None,
    phases=_T1_PHASES,
)

_INTERACTIVE_SCOPES = frozenset({"", "code_generation", "prose_generation"})
_BUCKET_CLASS_CHOICES = ("", *project_buckets.BUCKET_CLASS_FILTER_CHOICES)
_HARNESS_CHOICES = ("", "claude-code", "codex", "codex-app-server", "oh-my-pi", "antigravity-cli")
_BUCKET_CHOICES = ("", "unattributed", "agent-introspection", "docs:planning", "eval:bench", "o'b")
_MODEL_CHOICES = ("", "claude-opus-4-6", "gpt-5.4", "gemini-2.5-pro")


def _filter_spec_strategy() -> st.SearchStrategy[filters._FilterSpec]:
    return st.builds(
        filters._FilterSpec,
        days=st.integers(min_value=1, max_value=365),
        harness=st.sampled_from(_HARNESS_CHOICES),
        bucket=st.sampled_from(_BUCKET_CHOICES),
        bucket_class=st.sampled_from(_BUCKET_CLASS_CHOICES),
        include_unattributed=st.booleans(),
        include_all_classes=st.booleans(),
        model=st.sampled_from(_MODEL_CHOICES),
    )


@_SETTINGS
@given(
    spec=_filter_spec_strategy(),
    structural_clean=st.booleans(),
    alias=st.sampled_from(["", "r."]),
)
def test_filter_matrix_hygiene_and_rollup_invariants(
    spec: filters._FilterSpec,
    structural_clean: bool,
    alias: str,
) -> None:
    task_where = filters._task_where(spec, alias=alias, structural_clean=structural_clean)
    rollup_where = filters._rollup_where(spec, alias=alias)
    tool_where = filters._tool_where(spec, alias=alias)
    hygiene = filters._default_hygiene(
        bucket=spec.bucket,
        bucket_class=spec.bucket_class,
        include_unattributed=spec.include_unattributed,
        include_all_classes=spec.include_all_classes,
    )

    # daily_anchor_rollups has no is_structural_clean column; _rollup_where must never emit it.
    assert "is_structural_clean" not in rollup_where
    # _task_where must never duplicate is_structural_clean = 1.
    assert task_where.count(f"{alias}is_structural_clean = 1") <= 1
    assert tool_where

    is_interactive_scope = not spec.include_all_classes and spec.bucket_class in _INTERACTIVE_SCOPES
    if is_interactive_scope:
        assert hygiene in ("clean_interactive", "structural_clean")
        has_clean = f"{alias}is_clean_interactive = 1" in task_where
        has_structural = f"{alias}is_structural_clean = 1" in task_where
        assert has_clean or has_structural
        if spec.bucket != "unattributed" and not spec.include_unattributed:
            assert f"{alias}is_clean_interactive = 1" in rollup_where
    else:
        assert hygiene == ""
        assert f"{alias}is_clean_interactive = 1" not in rollup_where


def _assert_all_numbers_finite(obj: Any) -> None:
    if isinstance(obj, float):
        assert math.isfinite(obj), f"non-finite float: {obj!r}"
    elif isinstance(obj, dict):
        for val in obj.values():
            _assert_all_numbers_finite(val)
    elif isinstance(obj, list | tuple):
        for item in obj:
            _assert_all_numbers_finite(item)


_DAY_OFFSETS = st.integers(min_value=0, max_value=59)
_BUCKET_NAMES = st.sampled_from(["alpha", "beta", "gamma", "unattributed", "safety-only"])


@st.composite
def _sparse_rollup_row(draw: st.DrawFn, anchor: dt.date) -> dict[str, Any]:
    day = (anchor - dt.timedelta(days=draw(_DAY_OFFSETS))).isoformat()
    tasks = draw(st.integers(min_value=0, max_value=40))
    row: dict[str, Any] = {
        "date": day,
        "project_bucket": draw(_BUCKET_NAMES),
        "tasks": tasks,
    }
    if draw(st.booleans()):
        row["abandoned_red_verify_tasks"] = draw(st.integers(min_value=0, max_value=tasks))
    if draw(st.booleans()):
        corr_den = draw(st.integers(min_value=0, max_value=tasks))
        corr_n = draw(st.integers(min_value=0, max_value=corr_den))
        row["corrected_next_den"] = corr_den
        row["corrected_next_tasks"] = corr_n
        row["assistant_correction_next_tasks"] = draw(st.integers(min_value=0, max_value=corr_n))
        row["ignored_instruction_tasks"] = draw(st.integers(min_value=0, max_value=corr_den))
        row["unclassified_correction_tasks"] = draw(st.integers(min_value=0, max_value=corr_n))
    if draw(st.booleans()):
        tools = draw(st.integers(min_value=0, max_value=100))
        explicit = draw(st.integers(min_value=0, max_value=tools))
        row["tool_calls"] = tools
        row["explicit_outcome_calls"] = explicit
        row["failed_tool_calls"] = draw(st.integers(min_value=0, max_value=explicit))
        row["policy_blocked_calls"] = draw(st.integers(min_value=0, max_value=tools))
        row["gate_bypasses"] = draw(st.integers(min_value=0, max_value=tools))
    if draw(st.booleans()):
        row["errored_tasks"] = draw(st.integers(min_value=0, max_value=tasks))
        row["cache_cliff_tasks"] = draw(st.integers(min_value=0, max_value=tasks))
        row["gate_bypass_tasks"] = draw(st.integers(min_value=0, max_value=tasks))
        row["env_failure_tasks"] = draw(st.integers(min_value=0, max_value=tasks))
        deleg = draw(st.integers(min_value=0, max_value=tasks))
        row["delegated_tasks"] = deleg
        row["delegated_errored_tasks"] = draw(st.integers(min_value=0, max_value=deleg))
    if draw(st.booleans()):
        inp = draw(st.integers(min_value=0, max_value=10_000))
        out = draw(st.integers(min_value=0, max_value=5_000))
        row["input_tokens"] = inp
        row["output_tokens"] = out
        row["errored_tokens"] = draw(st.integers(min_value=0, max_value=inp + out))
        cost = draw(st.floats(min_value=0.0, max_value=50.0, allow_nan=False, allow_infinity=False))
        row["cost_usd"] = cost
        row["errored_cost_usd"] = draw(
            st.floats(min_value=0.0, max_value=cost, allow_nan=False, allow_infinity=False)
        )
    return row


@st.composite
def _sparse_safety_row(draw: st.DrawFn, anchor: dt.date) -> dict[str, Any]:
    day = (anchor - dt.timedelta(days=draw(_DAY_OFFSETS))).isoformat()
    row: dict[str, Any] = {
        "date": day,
        "project_bucket": draw(st.sampled_from(["alpha", "safety-only", "orphan-safety"])),
    }
    if draw(st.booleans()):
        row["compromise_affected_calls"] = draw(st.integers(min_value=0, max_value=30))
    else:
        row["th13_affected_calls"] = draw(st.integers(min_value=0, max_value=30))
    return row


_ANCHOR = dt.date(2026, 6, 15)


@_SETTINGS
@given(
    daily_rows=st.lists(_sparse_rollup_row(_ANCHOR), min_size=0, max_size=25),
    safety_rows=st.lists(_sparse_safety_row(_ANCHOR), min_size=0, max_size=15),
    window_mode=st.sampled_from(["calendar", "active_days"]),
    safety_available=st.booleans(),
    min_pocket_den=st.integers(min_value=1, max_value=10),
)
def test_portfolio_theme_health_sparse_and_safety_only_invariants(
    daily_rows: list[dict[str, Any]],
    safety_rows: list[dict[str, Any]],
    window_mode: str,
    safety_available: bool,
    min_pocket_den: int,
) -> None:
    entries = theme_rollups.compute_portfolio_theme_health(
        daily_rows,
        safety_daily_rows=safety_rows,
        safety_daily_available=safety_available,
        window_mode=window_mode,
        as_of=_ANCHOR,
        min_pocket_den=min_pocket_den,
    )
    assert len(entries) == len(theme_rollups._PORTFOLIO_THEME_META)
    _assert_all_numbers_finite(entries)

    for entry in entries:
        for rate_key in ("recent_rate", "prior_rate", "best_rate", "worst_rate"):
            val = entry[rate_key]
            if val is not None:
                assert 0.0 <= val <= 1.0, f"{entry['theme_id']} {rate_key}={val}"
        best = entry["best_rate"]
        worst = entry["worst_rate"]
        if best is not None and worst is not None:
            assert best <= worst
            assert entry["spread_pp"] is not None
            assert entry["spread_pp"] >= 0.0


@_SETTINGS
@given(raw_path=st.text(min_size=0, max_size=120))
def test_project_buckets_normalize_path_is_deterministic_and_valid(raw_path: str) -> None:
    res1 = project_buckets.normalize_path(raw_path)
    res2 = project_buckets.normalize_path(raw_path)
    assert res1 == res2
    if res1 is not None:
        bucket, bucket_class = res1
        assert isinstance(bucket, str)
        assert bucket != ""
        assert bucket_class in project_buckets.BUCKET_CLASSES


@_SETTINGS
@given(
    choice=st.sampled_from(_BUCKET_CLASS_CHOICES),
    include_unattributed=st.booleans(),
)
def test_expand_bucket_class_filter_invariants(
    choice: str,
    include_unattributed: bool,
) -> None:
    expanded = project_buckets.expand_bucket_class_filter(
        choice, include_unattributed=include_unattributed
    )
    assert len(expanded) == len(set(expanded))
    assert set(expanded).issubset(project_buckets.BUCKET_CLASSES)
    if not choice:
        assert expanded == ()
    else:
        assert len(expanded) >= 1
        if include_unattributed:
            assert "unattributed" in expanded


_MIXED_FLOATS = st.one_of(
    st.floats(min_value=-1e6, max_value=1e6, allow_nan=False, allow_infinity=False),
    st.just(float("nan")),
    st.just(float("inf")),
    st.just(float("-inf")),
)


@_SETTINGS
@given(
    values=st.lists(_MIXED_FLOATS, min_size=0, max_size=30),
    successes=st.integers(min_value=-5, max_value=120),
    total=st.integers(min_value=-5, max_value=100),
)
def test_trends_and_stats_helpers_bounded_and_finite(
    values: list[float],
    successes: int,
    total: int,
) -> None:
    mk = trends.mann_kendall_test(values)
    _assert_all_numbers_finite(mk)
    assert -1.0 <= mk["tau"] <= 1.0
    assert 0.0 <= mk["p_value"] <= 1.0

    xs = [float(i) for i in range(len(values))]
    slope = trends.theil_sen_slope(xs, values)
    assert math.isfinite(slope)
    assert slope == trends.theil_sen_slope(xs, values)

    lo, hi = stats.wilson_interval(successes, total)
    if total <= 0:
        assert (lo, hi) == (None, None)
    else:
        assert lo is not None
        assert hi is not None
        assert 0.0 <= lo <= hi <= 100.0

    pairs = [(abs(v), abs(v) + 1.0) for v in values if math.isfinite(v)]
    r_lo, r_hi = trends.weighted_ratio_interval(pairs)
    if r_lo is not None and r_hi is not None:
        assert 0.0 <= r_lo <= r_hi <= 1.0

    mean, std = stats.baseline_stats(values)
    assert math.isfinite(mean)
    assert math.isfinite(std)
    assert std >= 0.0
    series = [(f"2026-06-{idx + 1:02d}", v) for idx, v in enumerate(values[:28])]
    cusum = stats.cusum_detect(series, baseline_mean=mean, baseline_std=std)
    ewma = stats.ewma_detect(series, baseline_mean=mean, baseline_std=std)
    _assert_all_numbers_finite(cusum)
    _assert_all_numbers_finite(ewma)
