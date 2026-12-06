from __future__ import annotations

import argparse
import json
from pathlib import Path
from typing import Any

import pytest

from agent_introspection import diagnose
from agent_introspection.cli.diagnose import add_diagnose_parser, diagnose_command
from tests.support.cli_config import clickhouse_machine, config_file


def _jsonl(rows: list[dict[str, Any]]) -> str:
    return "\n".join(json.dumps(r) for r in rows)


def _stratum(model: str, harness: str, window: str, **overrides: Any) -> dict[str, Any]:
    tasks = int(overrides.get("tasks", 40))
    corrected_n = int(overrides.get("corrected_n", 4))
    edited_den = int(overrides.get("edited_den", tasks))
    verified_n = int(overrides.get("verified_n", max(0, edited_den - 4)))
    row: dict[str, Any] = {
        "model": model,
        "harness": harness,
        "effort": str(overrides.get("effort", "")),
        "task_type": str(overrides.get("task_type", "bugfix")),
        "window": window,
        "tasks": tasks,
        "clean_n": tasks - corrected_n,
        "clean_den": tasks,
        "corrected_n": corrected_n,
        "corrected_den": tasks,
        "frustrated_n": corrected_n // 2,
        "frustrated_den": tasks,
        "loop_n": 1,
        "cache_cliff_n": 2,
        "min_cache_rate_p50": 0.85,
        "reasoning_per_step_p50": float(overrides.get("reasoning_p50", 500.0)),
        "reasoning_share_p50": 0.4,
        "model_steps_p50": 6.0,
        "read_edit_ratio_p50": float(overrides.get("read_edit_p50", 2.0)),
        "reads_before_edit_p50": 3.0,
        "blind_edit_n": 2,
        "edited_den": edited_den,
        "verified_after_edit_n": verified_n,
        "green_at_stop_n": verified_n,
        "green_at_stop_den": edited_den,
        "continue_tax_n": 2,
        "continue_tax_den": tasks,
        "ask_user_n": 1,
        "incomplete_correction_n": 1,
        "proactive_gap_n": 2,
        "proactive_gap_den": tasks,
    }
    return row


def test_summary_aggregates_kpis_highlights_and_gates_low_n() -> None:
    seen_sql: list[str] = []

    def run(sql: str) -> str:
        seen_sql.append(sql)
        if "AS unverified_corr_n" in sql:
            return _jsonl([
                {
                    "tasks": 120,
                    "labelled_tasks": 100,
                    "clean_n": 80,
                    "clean_den": 100,
                    "corrected_n": 24,
                    "corrected_den": 100,
                    "frustrated_n": 10,
                    "frustrated_den": 100,
                    "proactive_gap_n": 12,
                    "edited_den": 80,
                    "unverified_edit_n": 30,
                    "blind_edit_n": 25,
                    "cache_cliff_n": 20,
                    "total_duration_s": 1000.0,
                    "wasted_post_error_s": 220.0,
                    "unverified_corr_n": 18,
                    "unverified_corr_den": 30,
                    "verified_corr_n": 5,
                    "verified_corr_den": 50,
                    "blind_corr_n": 15,
                    "blind_corr_den": 25,
                    "nonblind_corr_n": 6,
                    "nonblind_corr_den": 55,
                    "high_ctx_ignored_n": 12,
                    "high_ctx_den": 30,
                    "low_ctx_ignored_n": 4,
                    "low_ctx_den": 70,
                    "cliff_corr_n": 12,
                    "cliff_corr_den": 20,
                    "nocliff_corr_n": 12,
                    "nocliff_corr_den": 80,
                }
            ])
        if "GROUP BY archetype" in sql:
            return _jsonl([
                {
                    "archetype": "clean_delivery",
                    "tasks": 80,
                    "duration_s": 500.0,
                    "wasted_post_error_s": 20.0,
                },
                {
                    "archetype": "error_spiral",
                    "tasks": 40,
                    "duration_s": 500.0,
                    "wasted_post_error_s": 200.0,
                },
            ])
        if "GROUP BY error_category" in sql:
            return _jsonl([
                {"error_category": "test_failure", "calls": 33, "tasks": 14, "sessions": 9}
            ])
        if "GROUP BY repo_key" in sql:
            return _jsonl([
                {
                    "repo_key": "acme/core",
                    "tasks": 60,
                    "corrected_n": 15,
                    "corrected_den": 50,
                    "frustrated_n": 5,
                    "frustrated_den": 50,
                    "wasted_post_error_s": 140.0,
                    "total_duration_s": 600.0,
                }
            ])
        return ""

    out = diagnose.summary(run, days=30, harness="", repo="acme/core")
    assert out["overview"]["tasks"] == 120
    assert out["overview"]["labelled_share_pct"] == pytest.approx(83.33)
    assert out["overview"]["unverified_edit_pct"] == pytest.approx(37.5)
    assert out["overview"]["wasted_post_error_share_pct"] == pytest.approx(22.0)
    assert out["archetypes"][0]["share_pct"] == pytest.approx(66.67)
    assert out["top_error_categories"][0]["error_category"] == "test_failure"
    assert out["top_repos"][0]["repo_key"] == "acme/core"
    assert any("Unverified edits correlate" in h for h in out["highlights"])
    assert any("Blind edits correlate" in h for h in out["highlights"])
    assert any("Cache cliffs correlate" in h for h in out["highlights"])
    assert any("Context >= 100k tokens" in h for h in out["highlights"])
    assert any("Post-error recovery consumes" in h for h in out["highlights"])
    assert any("harnesses WHERE enabled = 1" in q for q in seen_sql)

    def low_n_run(sql: str) -> str:
        if "AS unverified_corr_n" in sql:
            return _jsonl([
                {
                    "tasks": 5,
                    "total_duration_s": 100.0,
                    "wasted_post_error_s": 50.0,
                    "unverified_corr_n": 4,
                    "unverified_corr_den": 5,
                    "verified_corr_n": 0,
                    "verified_corr_den": 5,
                }
            ])
        return ""

    low_out = diagnose.summary(low_n_run, days=7, database="custom_db")
    assert low_out["highlights"] == []


def test_drift_classifies_all_five_statuses_and_supports_by_effort() -> None:
    strata_rows = [
        _stratum("m-step", "claude-code", "baseline", effort="high", tasks=50, corrected_n=5),
        _stratum("m-step", "claude-code", "recent", effort="high", tasks=30, corrected_n=12),
        _stratum(
            "m-ewma", "codex-app-server", "baseline", effort="medium", tasks=50, reasoning_p50=1000
        ),
        _stratum(
            "m-ewma", "codex-app-server", "recent", effort="medium", tasks=30, reasoning_p50=800
        ),
        _stratum("m-watch", "oh-my-pi", "baseline", effort="high", tasks=60, corrected_n=3),
        _stratum("m-watch", "oh-my-pi", "recent", effort="high", tasks=40, corrected_n=18),
        _stratum("m-stable", "claude-code", "baseline", effort="low", tasks=50, corrected_n=5),
        _stratum("m-stable", "claude-code", "recent", effort="low", tasks=30, corrected_n=3),
        _stratum("m-low", "claude-code", "baseline", effort="low", tasks=5, corrected_n=1),
        _stratum("m-low", "claude-code", "recent", effort="low", tasks=4, corrected_n=3),
    ]
    call_rows = [
        {
            "model": "m-step",
            "harness": "claude-code",
            "window": "baseline",
            "calls": 200,
            "failed_calls": 2,
            "ttft_p50": 0.5,
            "output_rate": 60.0,
        },
        {
            "model": "m-step",
            "harness": "claude-code",
            "window": "recent",
            "calls": 100,
            "failed_calls": 4,
            "ttft_p50": 0.9,
            "output_rate": 45.0,
        },
    ]
    daily_task_rows: list[dict[str, Any]] = []
    for day in range(1, 11):
        d = f"2026-10-{day:02d}"
        daily_task_rows.append({
            "day": d,
            "model": "m-step",
            "harness": "claude-code",
            "effort": "high",
            "window": "baseline",
            "corrected_rate": 10.0 + (day % 2) * 2.0,
            "reasoning_per_step_p50": 500.0,
            "read_edit_ratio_p50": 2.0,
            "verified_after_edit_rate": 90.0,
        })
        daily_task_rows.append({
            "day": d,
            "model": "m-ewma",
            "harness": "codex-app-server",
            "effort": "medium",
            "window": "baseline",
            "corrected_rate": 10.0,
            "reasoning_per_step_p50": 1000.0 + (10.0 if day % 2 else -10.0),
            "read_edit_ratio_p50": 2.0,
            "verified_after_edit_rate": 90.0,
        })
    for day in range(1, 6):
        d = f"2026-11-{day:02d}"
        daily_task_rows.append({
            "day": d,
            "model": "m-step",
            "harness": "claude-code",
            "effort": "high",
            "window": "recent",
            "corrected_rate": 40.0,
            "reasoning_per_step_p50": 500.0,
            "read_edit_ratio_p50": 2.0,
            "verified_after_edit_rate": 90.0,
        })
    daily_task_rows.append({
        "day": "2026-11-01",
        "model": "m-ewma",
        "harness": "codex-app-server",
        "effort": "medium",
        "window": "recent",
        "corrected_rate": 10.0,
        "reasoning_per_step_p50": 965.0,
        "read_edit_ratio_p50": 2.0,
        "verified_after_edit_rate": 90.0,
    })

    def run(sql: str) -> str:
        if "AS task_type," in sql:
            return _jsonl(strata_rows)
        if "AS day," in sql and "task_diagnostics_snapshot" in sql:
            return _jsonl(daily_task_rows)
        if "AS day," in sql and "model_calls_snapshot" in sql:
            return ""
        if "model_calls_snapshot" in sql:
            return _jsonl(call_rows)
        return ""

    res = diagnose.drift(run, baseline_days=60, recent_days=14, by_effort=True)
    by_model = {m["model"]: m for m in res["models"]}
    assert by_model["m-step"]["status"] == "step_regression"
    assert by_model["m-step"]["effort"] == "high"
    assert by_model["m-step"]["metrics"]["operational"]["ttft_p50"]["delta"] == pytest.approx(0.4)
    assert by_model["m-ewma"]["status"] == "gradual_erosion"
    assert by_model["m-watch"]["status"] == "watch"
    assert by_model["m-stable"]["status"] == "stable"
    assert by_model["m-low"]["status"] == "insufficient_data"
    assert set(by_model["m-step"]["metrics"]) == {
        "operational",
        "thinking_depth",
        "epistemic_thoroughness",
        "proactiveness",
        "outcome_fidelity",
    }


def test_friction_builds_lift_tables_correction_kinds_chains_and_burn() -> None:
    def run(sql: str) -> str:
        if "GROUP BY archetype" in sql:
            return _jsonl([
                {
                    "archetype": "blind_edit_fail",
                    "tasks": 25,
                    "total_duration_s": 500.0,
                    "wasted_post_error_s": 180.0,
                    "corr_n": 10,
                    "corr_den": 25,
                }
            ])
        if "'context_bucket'" in sql:
            return _jsonl([
                {
                    "dimension": "overall",
                    "bucket": "all",
                    "tasks": 100,
                    "corr_n": 20,
                    "corr_den": 100,
                    "frust_n": 10,
                    "frust_den": 100,
                },
                {
                    "dimension": "overall",
                    "bucket": "edited",
                    "tasks": 50,
                    "corr_n": 15,
                    "corr_den": 50,
                    "frust_n": 5,
                    "frust_den": 50,
                },
                {
                    "dimension": "context_bucket",
                    "bucket": ">=150k",
                    "tasks": 20,
                    "corr_n": 10,
                    "corr_den": 20,
                    "frust_n": 4,
                    "frust_den": 20,
                },
                {
                    "dimension": "discipline",
                    "bucket": "verified_after_last_edit:no",
                    "tasks": 20,
                    "corr_n": 12,
                    "corr_den": 20,
                    "frust_n": 4,
                    "frust_den": 20,
                },
                {
                    "dimension": "discipline",
                    "bucket": "cache_cliff:yes",
                    "tasks": 15,
                    "corr_n": 6,
                    "corr_den": 15,
                    "frust_n": 3,
                    "frust_den": 15,
                },
            ])
        if "GROUP BY correction_kind" in sql:
            return _jsonl([
                {"correction_kind": "missed_context", "tasks": 8, "wasted_post_error_s": 90.0},
                {"correction_kind": "passive_punt", "tasks": 4, "wasted_post_error_s": 30.0},
                {"correction_kind": "hallucinated_claim", "tasks": 4, "wasted_post_error_s": 40.0},
            ])
        if "HAVING max_chain_len >= 2" in sql:
            return _jsonl([
                {
                    "harness": "claude-code",
                    "session_id": "sess-chain-1",
                    "repo_key": "acme/core",
                    "model": "claude-sonnet-4",
                    "max_chain_len": 3,
                    "corrected_tasks": 3,
                    "tasks": 5,
                    "wasted_post_error_s": 210.0,
                }
            ])
        if "ORDER BY post_first_error_s DESC" in sql:
            return _jsonl([
                {
                    "harness": "claude-code",
                    "session_id": "sess-burn-1",
                    "task_id": "t-1",
                    "start_ts": "2026-11-10 10:00:00",
                    "model": "claude-sonnet-4",
                    "effort": "high",
                    "repo_key": "acme/core",
                    "archetype": "error_spiral",
                    "duration_seconds": 300.0,
                    "post_first_error_s": 240.0,
                    "reasoning_per_step": 900.0,
                    "corrected_next": 1,
                    "correction_kind_next": "missed_context",
                }
            ])
        return ""

    out = diagnose.friction(run, days=30, harness="claude-code", repo="acme/core", model="claude")
    assert out["archetypes"][0]["archetype"] == "blind_edit_fail"
    ctx_lift = out["root_cause_lifts"]["context_bucket"][0]
    assert ctx_lift["corrected_next"]["relative_lift"] == pytest.approx(2.5)
    disc = {r["bucket"]: r for r in out["root_cause_lifts"]["discipline"]}
    assert disc["verified_after_last_edit:no"]["corrected_next"]["overall_rate"] == pytest.approx(
        30.0
    )
    assert disc["verified_after_last_edit:no"]["corrected_next"]["relative_lift"] == pytest.approx(
        2.0
    )
    assert disc["cache_cliff:yes"]["corrected_next"]["overall_rate"] == pytest.approx(20.0)
    assert disc["cache_cliff:yes"]["corrected_next"]["relative_lift"] == pytest.approx(2.0)
    assert [k["correction_kind"] for k in out["correction_kinds"]] == [
        "missed_context",
        "passive_punt",
        "hallucinated_claim",
    ]
    assert out["correction_chains"][0]["max_chain_len"] == 3
    assert out["top_wasted_burn_tasks"][0]["session_id"] == "sess-burn-1"


def test_workflows_effort_payoff_time_split_scorecards_ngrams_and_repos() -> None:
    fixtures: list[tuple[str, list[dict[str, Any]]]] = [
        (
            "GROUP BY model, task_type, effort",
            [
                {
                    "model": "m1",
                    "task_type": "bugfix",
                    "effort": "low",
                    "tasks": 40,
                    "reasoning_per_step_p50": 100.0,
                    "duration_p50": 30.0,
                    "corr_n": 20,
                    "corr_den": 40,
                    "clean_n": 20,
                    "clean_den": 40,
                },
                {
                    "model": "m1",
                    "task_type": "bugfix",
                    "effort": "high",
                    "tasks": 40,
                    "reasoning_per_step_p50": 600.0,
                    "duration_p50": 60.0,
                    "corr_n": 4,
                    "corr_den": 40,
                    "clean_n": 36,
                    "clean_den": 40,
                },
                {
                    "model": "m1",
                    "task_type": "docs",
                    "effort": "low",
                    "tasks": 30,
                    "reasoning_per_step_p50": 80.0,
                    "duration_p50": 20.0,
                    "corr_n": 3,
                    "corr_den": 30,
                    "clean_n": 27,
                    "clean_den": 30,
                },
                {
                    "model": "m1",
                    "task_type": "docs",
                    "effort": "xhigh",
                    "tasks": 30,
                    "reasoning_per_step_p50": 500.0,
                    "duration_p50": 50.0,
                    "corr_n": 3,
                    "corr_den": 30,
                    "clean_n": 27,
                    "clean_den": 30,
                },
                {
                    "model": "m1",
                    "task_type": "ops",
                    "effort": "medium",
                    "tasks": 25,
                    "reasoning_per_step_p50": 120.0,
                    "duration_p50": 40.0,
                    "corr_n": 5,
                    "corr_den": 25,
                    "clean_n": 20,
                    "clean_den": 25,
                },
                {
                    "model": "m1",
                    "task_type": "ops",
                    "effort": "high",
                    "tasks": 25,
                    "reasoning_per_step_p50": 220.0,
                    "duration_p50": 45.0,
                    "corr_n": 4,
                    "corr_den": 25,
                    "clean_n": 21,
                    "clean_den": 25,
                },
            ],
        ),
        (
            "total_model_time_s",
            [
                {
                    "tasks": 100,
                    "total_model_time_s": 500.0,
                    "total_tool_time_s": 300.0,
                    "total_wait_time_s": 200.0,
                    "median_model_time_s": 5.0,
                    "median_tool_time_s": 3.0,
                    "median_wait_time_s": 2.0,
                }
            ],
        ),
        (
            "GROUP BY tool",
            [
                {
                    "tool": "Bash",
                    "calls": 100,
                    "failed_calls": 12,
                    "duration_p50_ms": 450.0,
                    "duration_p95_ms": 3200.0,
                    "dominant_error_category": "test_failure",
                }
            ],
        ),
        (
            "GROUP BY mcp_server_name",
            [
                {
                    "mcp_server_name": "github",
                    "calls": 20,
                    "failed_calls": 1,
                    "duration_p50_ms": 200.0,
                    "duration_p95_ms": 900.0,
                    "dominant_error_category": "auth_error",
                }
            ],
        ),
        (
            "tool NOT IN (",
            [
                {
                    "harness": "claude-code",
                    "session_id": "s1",
                    "task_id": "t1",
                    "day": "2026-11-01",
                    "action_kind": "explore_read",
                    "command_head": "",
                    "command_sub": "",
                },
                {
                    "harness": "claude-code",
                    "session_id": "s1",
                    "task_id": "t1",
                    "day": "2026-11-01",
                    "action_kind": "mutate_edit",
                    "command_head": "",
                    "command_sub": "",
                },
                {
                    "harness": "claude-code",
                    "session_id": "s1",
                    "task_id": "t1",
                    "day": "2026-11-01",
                    "action_kind": "verify",
                    "command_head": "pytest",
                    "command_sub": "tests",
                },
                {
                    "harness": "claude-code",
                    "session_id": "s2",
                    "task_id": "t2",
                    "day": "2026-11-02",
                    "action_kind": "explore_read",
                    "command_head": "",
                    "command_sub": "",
                },
                {
                    "harness": "claude-code",
                    "session_id": "s2",
                    "task_id": "t2",
                    "day": "2026-11-02",
                    "action_kind": "mutate_edit",
                    "command_head": "",
                    "command_sub": "",
                },
                {
                    "harness": "claude-code",
                    "session_id": "s2",
                    "task_id": "t2",
                    "day": "2026-11-02",
                    "action_kind": "verify",
                    "command_head": "pytest",
                    "command_sub": "tests",
                },
            ],
        ),
        (
            "GROUP BY repo_key",
            [
                {
                    "repo_key": "acme/core",
                    "tasks": 40,
                    "tool_calls": 200,
                    "tool_failures": 20,
                    "verified_n": 25,
                    "edited_den": 30,
                    "blind_edit_n": 3,
                    "corr_n": 6,
                    "corr_den": 30,
                    "wasted_post_error_s": 80.0,
                    "total_duration_s": 800.0,
                }
            ],
        ),
    ]

    def run(sql: str) -> str:
        for marker, rows in fixtures:
            if marker in sql:
                return _jsonl(rows)
        return ""

    out = diagnose.workflows(run, days=30)
    recs = {r["task_type"]: r["recommendation"] for r in out["effort_payoff"]["recommendations"]}
    assert recs == {
        "bugfix": "prefer_high_effort",
        "docs": "prefer_lower_effort",
        "ops": "no_clear_difference",
    }
    assert out["time_split"]["model_share_pct"] == pytest.approx(50.0)
    assert out["time_split"]["tool_share_pct"] == pytest.approx(30.0)
    assert out["time_split"]["wait_share_pct"] == pytest.approx(20.0)
    assert out["tool_scorecard"][0]["failure_rate_pct"] == pytest.approx(12.0)
    assert out["mcp_scorecard"][0]["mcp_server_name"] == "github"
    assert out["ngrams"]["trigrams"][0]["sequence"] == [
        "explore_read",
        "mutate_edit",
        "verify:pytest tests",
    ]
    assert out["ngrams"]["trigrams"][0]["sessions"] == 2
    assert out["ngrams"]["trigrams"][0]["days"] == 2
    assert out["repo_scorecard"][0]["tool_failure_rate_pct"] == pytest.approx(10.0)


def test_session_annotates_trajectory_and_compresses_phases() -> None:
    def run(sql: str) -> str:
        if "task_diagnostics_snapshot" in sql:
            return _jsonl([
                {
                    "task_id": "task-1",
                    "turn_index": 1,
                    "start_ts": "2026-11-10 09:00:00",
                    "model": "claude-sonnet-4",
                    "effort": "high",
                    "repo_key": "acme/core",
                    "task_type": "bugfix",
                    "duration_seconds": 120.5,
                    "post_first_error_s": 35.0,
                    "read_edit_ratio": 1.33,
                    "blind_edited_files": 1,
                    "edited_code": 1,
                    "verified_after_last_edit": 1,
                    "cache_cliff": 1,
                    "archetype": "recovered_after_error",
                    "clean_completion": 1,
                    "corrected_next": 0,
                    "correction_kind_next": "",
                    "sentiment_next": "neutral",
                }
            ])
        if "tool_calls_snapshot" in sql:
            calls: list[dict[str, Any]] = [
                *[{"task_id": "task-1", "action_kind": "explore_read", "outcome": "succeeded"}] * 2,
                *[{"task_id": "task-1", "action_kind": "explore_search", "outcome": "succeeded"}]
                * 2,
                *[{"task_id": "task-1", "action_kind": "mutate_edit", "outcome": "succeeded"}] * 2,
                {
                    "task_id": "task-1",
                    "tool": "Bash",
                    "action_kind": "verify",
                    "outcome": "failed",
                    "command_head": "pytest",
                    "command_sub": "tests",
                    "error_category": "test_or_lint",
                    "failure_class": "AssertionError",
                    "exit_code": 1,
                    "duration_ms": 1400.0,
                },
                {"task_id": "task-1", "action_kind": "mutate_edit", "outcome": "succeeded"},
                {"task_id": "task-1", "action_kind": "verify", "outcome": "succeeded"},
            ]
            return _jsonl(calls)
        return ""

    out = diagnose.session(run, harness="claude-code", session_id="sess-42")
    assert out["task_count"] == 1
    task = out["tasks"][0]
    assert task["phases"] == "explore(4) -> edit(2) -> verify:fail(1) -> edit(1) -> verify:ok(1)"
    assert task["read_edit_ratio"] == pytest.approx(1.33)
    assert task["blind_edited_files"] == 1
    assert task["cache_cliff"] is True
    assert task["post_first_error_s"] == pytest.approx(35.0)
    assert task["archetype"] == "recovered_after_error"
    assert len(task["tool_errors"]) == 1
    assert task["tool_errors"][0]["error_category"] == "test_or_lint"
    assert out["summary"]["cache_cliff_tasks"] == 1
    assert out["summary"]["blind_edit_tasks"] == 1


def test_session_query_includes_omp_subagent_calls_via_root_session_and_task_id() -> None:
    seen_sql: list[str] = []

    def run(sql: str) -> str:
        seen_sql.append(sql)
        if "task_diagnostics_snapshot" in sql:
            return _jsonl([
                {
                    "task_id": "omp-root-task-1",
                    "turn_index": 1,
                    "start_ts": "2026-12-01 10:00:00",
                    "model": "claude-opus-4-6",
                    "effort": "high",
                    "repo_key": "acme/core",
                    "task_type": "feature",
                    "duration_seconds": 40.0,
                    "post_first_error_s": 0.0,
                    "read_edit_ratio": 1.0,
                    "blind_edited_files": 0,
                    "edited_code": 1,
                    "verified_after_last_edit": 1,
                    "cache_cliff": 0,
                    "archetype": "clean_autonomous",
                    "clean_completion": 1,
                    "corrected_next": 0,
                    "correction_kind_next": "",
                    "sentiment_next": "neutral",
                }
            ])
        if "tool_calls_snapshot" in sql:
            return _jsonl([
                {"task_id": "omp-root-task-1", "action_kind": "mutate_edit", "outcome": "succeeded"}
            ])
        return ""

    out = diagnose.session(run, harness="oh-my-pi", session_id="omp-root-sess")
    tool_sql = next(q for q in seen_sql if "tool_calls_snapshot" in q)
    assert "root_session_id = 'omp-root-sess'" in tool_sql
    assert "session_id = 'omp-root-sess'" in tool_sql
    assert "task_id IN ('omp-root-task-1')" in tool_sql
    assert out["tasks"][0]["phases"] == "edit(1)"


def test_diagnose_validation_and_sql_escaping() -> None:
    captured: list[str] = []

    def run(sql: str) -> str:
        captured.append(sql)
        return ""

    diagnose.session(run, harness="claude'code", session_id="s'1; DROP TABLE x")
    assert "claude\\'code" in captured[0]
    assert "s\\'1; DROP TABLE x" in captured[0]

    with pytest.raises(ValueError, match="invalid database identifier"):
        diagnose.summary(run, database="bad;db")
    with pytest.raises(ValueError, match="days must be >= 1"):
        diagnose.summary(run, days=0)
    with pytest.raises(ValueError, match="baseline_days"):
        diagnose.drift(run, baseline_days=0)
    with pytest.raises(ValueError, match="harness and session_id"):
        diagnose.session(run, harness="", session_id="s1")


def test_cli_diagnose_parser_and_command_dispatch_all_subcommands(tmp_path: Path) -> None:
    seen: list[str] = []

    def fake_run(sql: str) -> str:
        seen.append(sql)
        return ""

    parser = argparse.ArgumentParser(prog="agent-introspection")
    parser.add_argument("--config", default=str(config_file(tmp_path)))
    parser.set_defaults(machine=clickhouse_machine(fake_run))
    sub = parser.add_subparsers(dest="command", required=True)
    add_diagnose_parser(sub)

    invocations = [
        ["diagnose", "summary", "--days", "14", "--harness", "claude-code", "--repo", "acme/app"],
        [
            "diagnose",
            "drift",
            "--model",
            "claude-sonnet-4",
            "--harness",
            "claude-code",
            "--baseline-days",
            "45",
            "--recent-days",
            "7",
            "--by-effort",
        ],
        [
            "diagnose",
            "friction",
            "--days",
            "21",
            "--harness",
            "claude-code",
            "--repo",
            "acme/app",
            "--model",
            "claude-sonnet-4",
        ],
        ["diagnose", "workflows", "--days", "14", "--harness", "claude-code", "--repo", "acme/app"],
        ["diagnose", "session", "claude-code", "sess-99"],
    ]

    for argv in invocations:
        args = parser.parse_args(argv)
        result = diagnose_command(args)
        assert isinstance(result, dict)
        json.dumps(result)

    assert any("sess-99" in q for q in seen)
    assert any("INTERVAL 21 DAY" in q for q in seen)
    assert any("INTERVAL 52 DAY" in q for q in seen)


def test_task_queries_exclude_evaluation_sessions_via_tool_call_workdirs() -> None:
    seen: list[str] = []

    def run(sql: str) -> str:
        seen.append(sql)
        return ""

    diagnose.summary(run, days=14)
    task_queries = [q for q in seen if "task_diagnostics_snapshot" in q]
    assert task_queries
    for query in task_queries:
        assert "FROM introspection.tool_calls_snapshot" in query
        assert "HAVING min(match(workdir," in query
        assert "NOT match(repo_key," not in query
