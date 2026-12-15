from __future__ import annotations

import json
from collections.abc import Sequence
from typing import Any

import pytest

from agent_introspection.diagnosis import attribution_guard, drift, study, summary
from agent_introspection.facts import store as facts


def _jsonl(rows: Sequence[dict[str, Any]]) -> str:
    return "\n".join(json.dumps(row) for row in rows)


def _attr_runner(rows: Sequence[dict[str, Any]], seen: list[str] | None = None) -> facts.SqlRunner:
    def _run(sql: str) -> str:
        if seen is not None:
            seen.append(sql)
        if "AS unattributed_tasks" in sql:
            return _jsonl(rows)
        return ""

    return _run


def test_oh_my_pi_100pct_unattributed_triggers_caveat_in_summary_themes_and_drift() -> None:
    rows = [
        {"harness": "oh-my-pi", "tasks": 180, "unattributed_tasks": 180},
        {"harness": "claude-code", "tasks": 220, "unattributed_tasks": 0},
    ]

    summary_out = summary.summary(_attr_runner(rows), days=30)
    themes_out = study.theme_packets(_attr_runner(rows), theme_ids=("TH-04",), days=30)
    drift_out = drift.drift(_attr_runner(rows), baseline_days=60, recent_days=14)

    for label, payload in (
        ("summary", summary_out),
        ("themes", themes_out),
        ("drift", drift_out),
    ):
        caveats = payload.get("data_caveats")
        assert caveats, f"{label} should surface attribution data_caveats"
        by_code = {c["code"]: c for c in caveats}
        assert "harness_attribution_drop" in by_code
        drop = by_code["harness_attribution_drop"]
        assert drop["severity"] == "warning"
        assert "agent-introspection doctor" in drop["message"]
        assert "workdir" in drop["message"]
        assert "--include-unattributed" in drop["message"]
        assert drop["affected_harnesses"] == [
            {
                "harness": "oh-my-pi",
                "unattributed_tasks": 180,
                "total_tasks": 180,
                "unattributed_share_pct": 100.0,
            }
        ]
        assert "high_unattributed_share" in by_code
        overall = by_code["high_unattributed_share"]
        assert overall["unattributed_tasks"] == 180
        assert overall["total_tasks"] == 400
        assert overall["unattributed_share_pct"] == pytest.approx(45.0)


@pytest.mark.parametrize(
    "kwargs",
    [
        {"include_unattributed": True},
        {"include_all_classes": True},
        {"bucket": "unattributed"},
    ],
)
def test_attribution_caveat_skipped_when_unattributed_already_in_scope(
    kwargs: dict[str, Any],
) -> None:
    def _must_not_query(_sql: str) -> str:
        raise AssertionError("attribution guard must not query when unattributed is already shown")

    assert (
        attribution_guard.attribution_completeness_caveats(
            _must_not_query,
            database=facts.DATABASE,
            days=30,
            **kwargs,
        )
        == []
    )


def test_entrypoints_skip_attribution_caveat_with_include_unattributed_or_unattributed_bucket() -> (
    None
):
    rows = [{"harness": "oh-my-pi", "tasks": 180, "unattributed_tasks": 180}]

    assert "data_caveats" not in summary.summary(_attr_runner(rows), include_unattributed=True)
    assert "data_caveats" not in summary.summary(_attr_runner(rows), include_all_classes=True)
    assert "data_caveats" not in summary.summary(_attr_runner(rows), bucket="unattributed")
    assert "data_caveats" not in summary.summary(_attr_runner(rows), bucket_class="unattributed")

    assert "data_caveats" not in drift.drift(_attr_runner(rows), include_unattributed=True)
    assert "data_caveats" not in drift.drift(_attr_runner(rows), include_all_classes=True)
    assert "data_caveats" not in drift.drift(_attr_runner(rows), bucket="unattributed")

    themes_unattr = study.theme_packets(
        _attr_runner(rows), theme_ids=("TH-04",), days=30, include_unattributed=True
    )
    assert "data_caveats" not in themes_unattr


def test_low_volume_unattributed_noise_does_not_trigger_caveat() -> None:
    tiny_rows = [
        {"harness": "oh-my-pi", "tasks": 3, "unattributed_tasks": 3},
        {"harness": "claude-code", "tasks": 120, "unattributed_tasks": 2},
    ]
    assert (
        attribution_guard.attribution_completeness_caveats(
            _attr_runner(tiny_rows), database=facts.DATABASE, days=30
        )
        == []
    )

    just_below_rows = [
        {"harness": "oh-my-pi", "tasks": 9, "unattributed_tasks": 9},
        {"harness": "codex", "tasks": 9, "unattributed_tasks": 9},
    ]
    assert (
        attribution_guard.attribution_completeness_caveats(
            _attr_runner(just_below_rows), database=facts.DATABASE, days=30
        )
        == []
    )


def test_overall_unattributed_share_triggers_without_single_harness_drop() -> None:
    rows = [
        {"harness": "claude-code", "tasks": 100, "unattributed_tasks": 30},
        {"harness": "codex-app-server", "tasks": 100, "unattributed_tasks": 30},
    ]
    caveats = attribution_guard.attribution_completeness_caveats(
        _attr_runner(rows), database=facts.DATABASE, days=30
    )
    assert [c["code"] for c in caveats] == ["high_unattributed_share"]
    caveat = caveats[0]
    assert caveat["severity"] == "warning"
    assert caveat["unattributed_tasks"] == 60
    assert caveat["total_tasks"] == 200
    assert caveat["unattributed_share_pct"] == pytest.approx(30.0)
    assert "agent-introspection doctor" in caveat["message"]
    assert "--include-unattributed" in caveat["message"]


@pytest.mark.parametrize(
    "exc",
    [
        facts.FactsError("clickhouse unreachable"),
        OSError("connection reset"),
        RuntimeError("runner failed"),
        ValueError("bad value"),
    ],
)
def test_query_errors_and_empty_or_malformed_responses_return_empty_cleanly(
    exc: Exception,
) -> None:
    def _failing(_sql: str) -> str:
        raise exc

    assert (
        attribution_guard.attribution_completeness_caveats(
            _failing, database=facts.DATABASE, days=30
        )
        == []
    )
    assert (
        attribution_guard.attribution_completeness_caveats(
            lambda _sql: "", database=facts.DATABASE, days=30
        )
        == []
    )
    assert (
        attribution_guard.attribution_completeness_caveats(
            lambda _sql: "not-json", database=facts.DATABASE, days=30
        )
        == []
    )
    assert "data_caveats" not in summary.summary(lambda _sql: "", days=30)
    assert "data_caveats" not in drift.drift(lambda _sql: "", baseline_days=60, recent_days=14)


def test_window_clamping_and_harness_filter_in_sql() -> None:
    seen: list[str] = []
    attribution_guard.attribution_completeness_caveats(
        _attr_runner([], seen), database=facts.DATABASE, days=90, harness="codex"
    )
    assert len(seen) == 1
    sql = seen[0]
    assert "FROM introspection.daily_anchor_rollups AS r FINAL" in sql
    assert "INTERVAL 29 DAY" in sql
    assert "r.harness IN ('codex-app-server', 'codex_cli_rs', 'codex_exec')" in sql
    assert "r.harness != ''" in sql
    assert "GROUP BY r.harness" in sql
