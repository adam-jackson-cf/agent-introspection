from __future__ import annotations

import argparse
import json
import os
import subprocess
from collections.abc import Callable
from pathlib import Path
from typing import Any

import pytest

from agent_introspection.cli.diagnose import add_diagnose_parser, diagnose_command
from agent_introspection.diagnosis import scope, study, summary as diagnose, themes
from agent_introspection.facts import classify, store as facts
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


def _shifted_mv_rows(model: str = "claude-opus-4-6") -> list[dict[str, Any]]:
    return [
        *[
            {
                "harness": "claude-code",
                "model": model,
                "effort": "high",
                "service_tier": "standard",
                "window": "baseline",
                "window_total": 15,
                "duration_seconds": 40.0 + (idx % 3) * 2.0,
                "model_steps": 5 + (idx % 2),
                "tool_calls": 10 + (idx % 4),
                "failed_tool_calls": idx % 2,
                "reasoning_per_step": 400.0 + (idx % 3) * 15.0,
                "min_cache_rate": 0.88 - (idx % 2) * 0.02,
                "peak_input_tokens": 35_000.0 + idx * 400.0,
                "cost_usd": 0.25 + (idx % 3) * 0.02,
            }
            for idx in range(15)
        ],
        *[
            {
                "harness": "claude-code",
                "model": model,
                "effort": "high",
                "service_tier": "standard",
                "window": "recent",
                "window_total": 8,
                "duration_seconds": 210.0 + idx * 5.0,
                "model_steps": 25 + idx,
                "tool_calls": 60 + idx,
                "failed_tool_calls": 16 + idx,
                "reasoning_per_step": 110.0,
                "min_cache_rate": 0.18,
                "peak_input_tokens": 170_000.0,
                "cost_usd": 2.60,
            }
            for idx in range(8)
        ],
    ]


def _summary_fixture_runner(seen_sql: list[str]) -> Callable[[str], str]:
    import datetime as dt

    origin = dt.datetime.now(dt.UTC).date() - dt.timedelta(days=39)
    daily_rows = [
        {
            "day": (origin + dt.timedelta(days=day_idx)).isoformat(),
            "project_bucket": "acme-core",
            "bucket_class": "code_repo",
            "tasks": 3,
            "tool_calls": 20,
            "failed_tool_calls": 8 if day_idx >= 26 else 1,
        }
        for day_idx in range(40)
    ]
    fixtures: tuple[tuple[str, list[dict[str, Any]]], ...] = (
        ("window_total", _shifted_mv_rows()),
        (
            "sum(r.structural_clean_tasks)",
            [
                {
                    "tasks": 120,
                    "sessions": 24,
                    "structural_clean_tasks": 115,
                    "clean_interactive_tasks": 110,
                    "labelled_tasks": 100,
                    "corrected_n": 24,
                    "corrected_den": 100,
                    "frustrated_n": 10,
                    "proactive_gap_n": 12,
                    "proactive_gap_den": 100,
                    "edited_source_tasks": 80,
                    "verified_tasks": 50,
                    "abandoned_red_verify_tasks": 4,
                    "ended_on_failed_tool_tasks": 6,
                    "tool_calls": 600,
                    "failed_tool_calls": 120,
                    "cache_cliff_tasks": 20,
                    "errored_tasks": 8,
                    "interrupted_tasks": 3,
                    "assistant_friction_tasks": 18,
                    "env_friction_tasks": 6,
                    "input_tokens": 900_000,
                    "output_tokens": 100_000,
                    "total_tokens": 1_000_000,
                    "subagent_tokens": 150_000,
                    "cost_usd": 42.5,
                    "subagent_cost_usd": 5.25,
                    "total_duration_s": 1000.0,
                    "failure_recovery_s": 220.0,
                }
            ],
        ),
        (
            "GROUP BY harness",
            [
                {
                    "harness": "claude-code",
                    "tasks": 120,
                    "sessions": 24,
                    "edited_source_tasks": 80,
                    "verified_tasks": 50,
                    "tool_calls": 600,
                    "failed_tool_calls": 120,
                    "corrected_n": 24,
                    "corrected_den": 100,
                    "total_tokens": 1_000_000,
                    "subagent_tokens": 150_000,
                    "cost_usd": 42.5,
                    "total_duration_s": 1000.0,
                    "failure_recovery_s": 220.0,
                }
            ],
        ),
        ("GROUP BY project_bucket, bucket_class, date", daily_rows),
        (
            "GROUP BY project_bucket, bucket_class",
            [
                {
                    "project_bucket": "acme-core",
                    "bucket_class": "code_repo",
                    "tasks": 120,
                    "sessions": 24,
                    "edited_source_tasks": 80,
                    "verified_tasks": 50,
                    "tool_calls": 600,
                    "failed_tool_calls": 120,
                    "corrected_n": 24,
                    "corrected_den": 100,
                    "frustrated_n": 10,
                    "total_tokens": 1_000_000,
                    "subagent_tokens": 150_000,
                    "cost_usd": 42.5,
                    "total_duration_s": 1000.0,
                    "failure_recovery_s": 220.0,
                }
            ],
        ),
        (
            "GROUP BY error_category",
            [{"error_category": "test_or_lint", "calls": 33, "tasks": 14, "sessions": 9}],
        ),
    )

    def run(sql: str) -> str:
        seen_sql.append(sql)
        for marker, rows in fixtures:
            if marker in sql:
                return _jsonl(rows)
        return ""

    return run


def test_summary_aggregates_rollups_ae19_trends_pca_alerts_and_gates_low_n() -> None:
    seen_sql: list[str] = []
    out = diagnose.summary(_summary_fixture_runner(seen_sql), days=180)
    assert out["window_days"] == 180
    assert out["overview"]["tasks"] == 120
    assert out["overview"]["labelled_share_pct"] == pytest.approx(83.33)
    assert out["overview"]["verified_edit_pct"] == pytest.approx(62.5)
    assert out["overview"]["unverified_edit_pct"] == pytest.approx(37.5)
    assert out["overview"]["tool_failure_rate_pct"] == pytest.approx(20.0)
    assert out["overview"]["failure_recovery_share_pct"] == pytest.approx(22.0)
    assert out["overview"]["total_tokens"] == 1_000_000
    assert out["overview"]["subagent_tokens"] == 150_000
    assert out["overview"]["input_tokens"] == 900_000
    assert out["overview"]["output_tokens"] == 100_000
    assert "archetypes" not in out
    assert "clean_completion_pct" not in out["overview"]
    assert out["harnesses"][0]["harness"] == "claude-code"
    assert out["harnesses"][0]["total_tokens"] == 1_000_000
    assert out["harnesses"][0]["subagent_tokens"] == 150_000
    assert out["top_buckets"][0]["project_bucket"] == "acme-core"
    assert out["top_buckets"][0]["total_tokens"] == 1_000_000
    assert out["top_buckets"][0]["subagent_tokens"] == 150_000
    assert out["top_buckets"][0]["trend_state"] == "worsening_emerging"
    assert out["bucket_trends"][0]["priority_route"] == "active_gap"
    assert out["top_error_categories"][0]["error_category"] == "test_or_lint"
    assert len(out["drift_alerts"]) == 1
    assert out["drift_alerts"][0]["detector"] == "pca_q_mewma"
    assert out["drift_alerts"][0]["model"] == "claude-opus-4-6"
    for phrase in (
        "Unverified source edits",
        "Tool failures affect",
        "Failure recovery consumes",
        "worsening_emerging",
        "PCA Q + MEWMA drift",
    ):
        assert any(phrase in h for h in out["highlights"])

    rollup_sqls = [q for q in seen_sql if "daily_anchor_rollups" in q and "BY r.harness" not in q]
    assert len(rollup_sqls) == 4
    assert all("is_clean_interactive = 1" in q for q in rollup_sqls)
    assert all("'eval_sandbox'" in q and "'unattributed'" in q for q in rollup_sqls)
    assert any("INTERVAL 179 DAY" in q for q in rollup_sqls)
    assert any("harnesses WHERE enabled = 1" in q for q in seen_sql)

    # Explicit --bucket / --bucket-class / --include-all-classes bypass default class exclusion.
    def _record_sql(target: list[str]) -> Callable[[str], str]:
        def _run(sql: str) -> str:
            target.append(sql)
            return ""

        return _run

    explicit_sql: list[str] = []
    diagnose.summary(_record_sql(explicit_sql), days=30, bucket="eval:bench")
    assert any("project_bucket = 'eval:bench'" in q for q in explicit_sql)
    assert all("bucket_class NOT IN" not in q for q in explicit_sql)

    all_classes_sql: list[str] = []
    diagnose.summary(_record_sql(all_classes_sql), days=30, include_all_classes=True)
    assert all("bucket_class NOT IN" not in q for q in all_classes_sql)

    def low_n_run(sql: str) -> str:
        if "sum(structural_clean_tasks)" in sql:
            return _jsonl([
                {
                    "tasks": 5,
                    "edited_source_tasks": 5,
                    "verified_tasks": 1,
                    "tool_calls": 10,
                    "failed_tool_calls": 5,
                    "total_duration_s": 100.0,
                    "failure_recovery_s": 50.0,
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
            "effort": "high",
            "window": "baseline",
            "calls": 200,
            "failed_calls": 2,
            "ttft_p50": 0.5,
            "output_rate": 60.0,
        },
        {
            "model": "m-step",
            "harness": "claude-code",
            "effort": "high",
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

    seen_sql: list[str] = []

    def run(sql: str) -> str:
        seen_sql.append(sql)
        if "AS task_type," in sql:
            return _jsonl(strata_rows)
        if "AS day," in sql and "model_calls_snapshot" in sql:
            return ""
        if "model_calls_snapshot" in sql:
            return _jsonl(call_rows)
        if "AS day," in sql and "task_diagnostics_snapshot" in sql:
            return _jsonl(daily_task_rows)
        return ""

    res = diagnose.drift(
        run,
        baseline_days=60,
        recent_days=14,
        bucket="acme-core",
        bucket_class="code_repo",
        by_effort=True,
    )
    assert res["primary_detector"] == "pca_q_mewma"
    assert res["filters"]["bucket"] == "acme-core"
    assert res["filters"]["bucket_class"] == "code_repo"
    task_sqls = [q for q in seen_sql if "task_diagnostics_snapshot" in q]
    assert len(task_sqls) == 5
    for query in task_sqls:
        assert "is_structural_clean = 1" in query
        assert "clean_completion" not in query
        assert "project_bucket = 'acme-core'" in query
        assert "bucket_class = 'code_repo'" in query
        assert "NOT IN ('', child_session_id)" not in query
    call_sqls = [q for q in seen_sql if "model_calls_snapshot" in q]
    assert len(call_sqls) == 2
    assert all("ASOF INNER JOIN scoped_tasks" in q and "t.effort AS effort" in q for q in call_sqls)
    mv_sql = next(q for q in task_sqls if "window_total" in q)
    assert "is_subagent = 0" in mv_sql
    assert "codex_spawn_sessions" not in mv_sql

    by_model = {m["model"]: m for m in res["models"]}
    assert by_model["m-step"]["status"] == "step_regression"
    assert by_model["m-step"]["effort"] == "high"
    assert by_model["m-step"]["metrics"]["operational"]["ttft_p50"]["delta"] == pytest.approx(0.4)
    assert "clean_rate" not in by_model["m-step"]["metrics"]["outcome_fidelity"]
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


def test_retired_friction_and_workflows_removed() -> None:
    assert not hasattr(diagnose, "friction")
    assert not hasattr(diagnose, "workflows")


def test_session_annotates_trajectory_and_compresses_phases() -> None:
    def run(sql: str) -> str:
        if "task_diagnostics_snapshot" in sql:
            assert "archetype" not in sql
            assert "clean_completion" not in sql
            return _jsonl([
                {
                    "task_id": "task-1",
                    "turn_index": 1,
                    "start_ts": "2026-11-10 09:00:00",
                    "model": "claude-sonnet-4",
                    "effort": "high",
                    "repo_key": "acme/core",
                    "project_bucket": "acme-core",
                    "bucket_class": "code_repo",
                    "task_type": "bugfix",
                    "duration_seconds": 120.5,
                    "post_first_error_s": 35.0,
                    "cost_usd": 0.425,
                    "subagent_cost_usd": 0.075,
                    "read_edit_ratio": 1.33,
                    "blind_edited_files": 1,
                    "edited_code": 1,
                    "verify_depth": "V_GREEN_UNIT",
                    "verified_after_last_edit": 1,
                    "cache_cliff": 1,
                    "behavioral_regime": "recovered_error",
                    "outcome_state": "accepted",
                    "is_structural_clean": 1,
                    "is_clean_interactive": 1,
                    "corrected_next": 0,
                    "correction_kind_next": "",
                    "friction_target_next": "none",
                    "proactive_gap_next": 0.125,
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
    assert task["project_bucket"] == "acme-core"
    assert task["bucket_class"] == "code_repo"
    assert task["behavioral_regime"] == "recovered_error"
    assert task["outcome_state"] == "accepted"
    assert task["is_structural_clean"] is True
    assert task["is_clean_interactive"] is True
    assert task["friction_target_next"] == "none"
    assert task["proactive_gap_next"] == pytest.approx(0.125)
    assert task["cost_usd"] == pytest.approx(0.425)
    assert task["subagent_cost_usd"] == pytest.approx(0.075)
    assert task["verify_depth"] == "V_GREEN_UNIT"
    assert "archetype" not in task
    assert "clean_completion" not in task
    assert task["read_edit_ratio"] == pytest.approx(1.33)
    assert task["blind_edited_files"] == 1
    assert task["cache_cliff"] is True
    assert task["post_first_error_s"] == pytest.approx(35.0)
    assert len(task["tool_errors"]) == 1
    assert task["tool_errors"][0]["error_category"] == "test_or_lint"
    assert out["summary"]["cache_cliff_tasks"] == 1
    assert out["summary"]["blind_edit_tasks"] == 1
    assert out["summary"]["total_cost_usd"] == pytest.approx(0.425)
    assert out["summary"]["total_subagent_cost_usd"] == pytest.approx(0.075)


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
                    "project_bucket": "acme-core",
                    "bucket_class": "code_repo",
                    "task_type": "feature",
                    "duration_seconds": 40.0,
                    "post_first_error_s": 0.0,
                    "cost_usd": 0.15,
                    "subagent_cost_usd": 0.03,
                    "read_edit_ratio": 1.0,
                    "blind_edited_files": 0,
                    "edited_code": 1,
                    "verify_depth": "V_GREEN_UNIT",
                    "verified_after_last_edit": 1,
                    "cache_cliff": 0,
                    "behavioral_regime": "verified_clean_edit",
                    "outcome_state": "clean_accepted",
                    "is_structural_clean": 1,
                    "is_clean_interactive": 1,
                    "corrected_next": 0,
                    "correction_kind_next": "",
                    "friction_target_next": "none",
                    "proactive_gap_next": 0.0,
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
    with pytest.raises(ValueError, match="unknown bucket_class"):
        diagnose.summary(run, bucket_class="bogus_class")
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

    for retired in (["diagnose", "friction"], ["diagnose", "workflows"]):
        with pytest.raises(SystemExit) as raised:
            parser.parse_args(retired)
        assert raised.value.code == 2

    invocations = [
        [
            "diagnose",
            "summary",
            "--days",
            "180",
            "--harness",
            "claude-code",
            "--bucket",
            "acme-app",
            "--bucket-class",
            "code_repo",
        ],
        [
            "diagnose",
            "drift",
            "--model",
            "claude-sonnet-4",
            "--harness",
            "claude-code",
            "--bucket",
            "acme-app",
            "--bucket-class",
            "code_repo",
            "--baseline-days",
            "45",
            "--recent-days",
            "7",
            "--by-effort",
        ],
        ["diagnose", "session", "claude-code", "sess-99"],
    ]

    for argv in invocations:
        args = parser.parse_args(argv)
        result = diagnose_command(args)
        assert isinstance(result, dict)
        json.dumps(result)

    assert any("sess-99" in q for q in seen)
    assert any("INTERVAL 180 DAY" in q for q in seen)
    assert any("INTERVAL 52 DAY" in q for q in seen)
    assert any("project_bucket = 'acme-app'" in q for q in seen)
    assert any("bucket_class = 'code_repo'" in q for q in seen)


def test_task_queries_exclude_evaluation_sessions_via_tool_call_workdirs() -> None:
    seen: list[str] = []

    def run(sql: str) -> str:
        seen.append(sql)
        return ""

    diagnose.drift(run, baseline_days=30, recent_days=7)
    task_queries = [q for q in seen if "task_diagnostics_snapshot" in q]
    assert task_queries
    for query in task_queries:
        assert "FROM introspection.tool_calls_snapshot" in query
        assert "HAVING min(match(workdir," in query
        assert "NOT match(repo_key," not in query


def _cli_parser(
    tmp_path: Path,
    fake_run: Callable[[str], str],
    *,
    config_text: str = "",
) -> argparse.ArgumentParser:
    cfg = config_file(tmp_path)
    if config_text:
        cfg.write_text(cfg.read_text(encoding="utf-8") + "\n" + config_text, encoding="utf-8")
    parser = argparse.ArgumentParser(prog="agent-introspection")
    parser.add_argument("--config", default=str(cfg))
    parser.set_defaults(machine=clickhouse_machine(fake_run))
    sub = parser.add_subparsers(dest="command", required=True)
    add_diagnose_parser(sub)
    return parser


def test_drift_includes_multivariate_pca_q_mewma_and_stop_hook_side_channel() -> None:
    mv_rows: list[dict[str, Any]] = []
    for idx in range(15):
        mv_rows.append({
            "harness": "claude-code",
            "model": "claude-opus-4-6",
            "effort": "high",
            "service_tier": "standard",
            "window": "baseline",
            "duration_seconds": 40.0 + (idx % 3) * 2.0,
            "model_steps": 5 + (idx % 2),
            "tool_calls": 10 + (idx % 4),
            "failed_tool_calls": idx % 2,
            "reasoning_per_step": 400.0 + (idx % 3) * 15.0,
            "min_cache_rate": 0.88 - (idx % 2) * 0.02,
            "peak_input_tokens": 35_000.0 + idx * 400.0,
            "cost_usd": 0.25 + (idx % 3) * 0.02,
        })
    for idx in range(8):
        mv_rows.append({
            "harness": "claude-code",
            "model": "claude-opus-4-6",
            "effort": "high",
            "service_tier": "standard",
            "window": "recent",
            "duration_seconds": 190.0 + idx * 5.0,
            "model_steps": 24 + idx,
            "tool_calls": 55 + idx,
            "failed_tool_calls": 14 + idx,
            "reasoning_per_step": 120.0,
            "min_cache_rate": 0.20,
            "peak_input_tokens": 160_000.0,
            "cost_usd": 2.40,
        })
    hook_rows = [
        *[{"window": "baseline", "latency_ms": 38.0 + (i % 4) * 2.0} for i in range(10)],
        *[{"window": "recent", "latency_ms": 310.0 + (i % 3) * 10.0} for i in range(8)],
    ]

    def run(sql: str) -> str:
        if "window_total" in sql and "is_structural_clean = 1" in sql:
            return _jsonl(mv_rows)
        if "hook_rows" in sql:
            return _jsonl(hook_rows)
        return ""

    res = diagnose.drift(run, baseline_days=60, recent_days=14)
    assert res["primary_detector"] == "pca_q_mewma"
    assert len(res["alerts"]) == 1
    assert res["alerts"][0]["model"] == "claude-opus-4-6"
    assert len(res["multivariate_drift"]) == 1
    stratum = res["multivariate_drift"][0]
    assert stratum["harness"] == "claude-code"
    assert stratum["model"] == "claude-opus-4-6"
    assert stratum["effort"] == "high"
    assert stratum["service_tier"] == "standard"
    assert stratum["baseline_n"] == 15
    assert stratum["observed_n"] == 8
    assert stratum["status"] == "ok"
    assert stratum["triggered"] is True
    assert stratum["dominant_features"]

    side = res["stop_hook_side_channel"]
    assert side["status"] == "ok"
    assert side["shifted"] is True
    assert side["direction"] == "up"
    assert side["may_confound_model_latency"] is True


def test_diagnose_scope_cli_and_p5_sanitization(tmp_path: Path) -> None:
    search_root = tmp_path / "workspace"
    (search_root / "acme-api").mkdir(parents=True)
    overrides = tmp_path / "projects.toml"
    overrides.write_text(
        '[projects."acme-api"]\nbucket_class = "code_repo"\ntier = "A_telemetry_only"\n',
        encoding="utf-8",
    )
    output_path = tmp_path / "out" / "manifest.json"

    def fake_run(sql: str) -> str:
        if "GROUP BY project_bucket" in sql:
            return _jsonl([
                {
                    "project_bucket": "acme-api",
                    "bucket_class": "code_repo",
                    "tasks": 42,
                    "source_edit_tasks": 18,
                    "verify_calls": 30,
                    "cost_usd": 12.5,
                    "harnesses": ["claude-code"],
                    "min_date": "2026-10-01",
                    "max_date": "2026-11-15",
                }
            ])
        return ""

    parser = _cli_parser(tmp_path, fake_run)
    args = parser.parse_args([
        "diagnose",
        "scope",
        "--search-root",
        str(search_root),
        "--overrides",
        str(overrides),
        "--days",
        "60",
        "--no-history",
        "--output",
        str(output_path),
    ])
    result = diagnose_command(args)
    assert result == {
        "output": str(output_path),
        "manifest_version": 1,
        "bucket_count": 1,
        "buckets": ["acme-api"],
    }
    assert output_path.exists()
    written = json.loads(output_path.read_text(encoding="utf-8"))
    assert written["manifest_version"] == 1
    assert len(written["buckets"]) == 1
    bucket = written["buckets"][0]
    assert bucket["project_bucket"] == "acme-api"
    assert bucket["tier"] == "A_telemetry_only"
    assert "/Users/" not in str(bucket["local_path"])


def test_diagnose_extract_with_bridges_and_clickhouse_fallback(tmp_path: Path) -> None:
    repo_dir = tmp_path / "demo-repo"
    repo_dir.mkdir()
    rails_log = tmp_path / "rails.jsonl"
    rails_log.write_text(
        json.dumps({
            "ts": "2026-11-02T10:00:00Z",
            "project_bucket": "demo-repo",
            "session_id": "s1",
            "rule_id": "no-force-push",
            "decision": "block",
            "hook_event": "PreToolUse",
            "latency_ms": 14.5,
        })
        + "\n",
        encoding="utf-8",
    )
    jev_dir = tmp_path / "jev_audit"
    (jev_dir / "bash_guard").mkdir(parents=True)
    (jev_dir / "bash_guard" / "2026-11-02.jsonl").write_text(
        json.dumps({
            "ts": "2026-11-02T11:00:00Z",
            "decision": "allow",
            "score": 0.12,
            "shadow_mode": True,
            "latency_ms": 22.0,
        })
        + "\n",
        encoding="utf-8",
    )
    sess_jsonl = tmp_path / "session.jsonl"
    sess_jsonl.write_text(
        json.dumps({
            "sessionId": "s1",
            "type": "tool_use",
            "name": "Edit",
            "input": {"file_path": "/Users/alice/demo-repo/app.py"},
        })
        + "\n",
        encoding="utf-8",
    )

    def fake_git_extract(*_a: Any, **_kw: Any) -> dict[str, Any]:
        return {
            "project_bucket": "demo-repo",
            "repo_path": str(repo_dir),
            "commit_count": 2,
            "cochange_edges": 1,
            "commits": [
                {
                    "project_bucket": "demo-repo",
                    "commit_sha": "aaa111",
                    "parent_sha": None,
                    "commit_ts": "2026-11-01T10:00:00Z",
                    "commit_kind": "regular",
                    "is_revert": False,
                    "is_fixup": False,
                    "session_id": "s1",
                    "commit_author_mode": "agent_matched",
                    "files_changed": 1,
                    "touched_files": ["app.py"],
                    "lines_added": 20,
                    "lines_removed": 2,
                    "comments_added": {
                        "doc_or_explanatory": 1,
                        "todo_fixme_hack": 0,
                        "suppression_bypass": 0,
                        "narration_boilerplate": 0,
                    },
                    "comments_removed": {},
                    "forgotten_siblings": [],
                },
                {
                    "project_bucket": "demo-repo",
                    "commit_sha": "bbb222",
                    "parent_sha": "aaa111",
                    "commit_ts": "2026-11-02T12:00:00Z",
                    "commit_kind": "fixup",
                    "is_revert": False,
                    "is_fixup": True,
                    "session_id": "s2",
                    "commit_author_mode": "unmatched_commit",
                    "files_changed": 1,
                    "touched_files": ["app.py"],
                    "lines_added": 5,
                    "lines_removed": 3,
                    "comments_added": {},
                    "comments_removed": {},
                    "forgotten_siblings": [],
                },
            ],
            "symbol_deltas": [
                {
                    "project_bucket": "demo-repo",
                    "commit_sha": "aaa111",
                    "commit_ts": "2026-11-01T10:00:00Z",
                    "file_path": "app.py",
                    "language": "python",
                    "is_test_file": False,
                    "qualified_name": "run",
                    "change_type": "created",
                    "after_sloc": 18,
                    "after_cognitive": 4,
                    "delta_sloc": 18,
                    "delta_cognitive": 4,
                    "session_id": "s1",
                    "commit_author_mode": "agent_matched",
                },
                {
                    "project_bucket": "demo-repo",
                    "commit_sha": "bbb222",
                    "commit_ts": "2026-11-02T12:00:00Z",
                    "file_path": "app.py",
                    "language": "python",
                    "is_test_file": False,
                    "qualified_name": "run",
                    "change_type": "modified",
                    "after_sloc": 20,
                    "after_cognitive": 7,
                    "delta_sloc": 2,
                    "delta_cognitive": 3,
                    "session_id": "s2",
                    "commit_author_mode": "unmatched_commit",
                },
            ],
            "test_deltas": [],
        }

    snap = scope.RepoBaselineSnapshot(
        project_bucket="demo-repo",
        commit_sha="bbb222",
        commit_ts="2026-11-02T12:00:00Z",
        languages={"python": 2},
        gates={"agents_md": True, "ci": True, "pre_commit": True},
        governance_files={"AGENTS.md": 512},
        total_governance_bytes=512,
    )
    cp = scope.GateChangepoint(
        commit_sha="aaa111",
        commit_ts="2026-11-01T10:00:00Z",
        subject="Add AGENTS.md from /Users/alice/demo",
        paths=("AGENTS.md",),
        categories=("agents_md",),
    )

    def fake_gh(cmd: Any) -> str:
        endpoint = cmd[-1]
        if "pulls?state=all" in endpoint:
            return json.dumps([
                {
                    "number": 7,
                    "state": "closed",
                    "created_at": "2026-11-01T10:00:00Z",
                    "updated_at": "2026-11-02T10:00:00Z",
                    "merged_at": "2026-11-02T10:00:00Z",
                    "review_comments": 2,
                    "head": {"sha": "bbb2222"},
                }
            ])
        if "/reviews" in endpoint:
            return json.dumps([{"submitted_at": "2026-11-01T11:00:00Z"}])
        return json.dumps({"check_runs": [{"conclusion": "success"}]})

    def failing_ch(_sql: str) -> str:
        raise facts.FactsError("connection refused")

    out = study.extract(
        repo_dir,
        bucket="demo-repo",
        since="2026-11-01",
        run=failing_ch,
        agent_rails_logs=(rails_log,),
        jev_audit_dir=jev_dir,
        session_jsonls=(sess_jsonl,),
        include_gh=True,
        gh_repo="acme/demo-repo",
        gh_runner=fake_gh,
        deps=study.ExtractDeps(
            git_extractor=fake_git_extract,
            ae18_extractor=lambda *_a, **_kw: ((snap,), (cp,)),
        ),
    )
    assert out["project_bucket"] == "demo-repo"
    assert "/Users/" not in out["repo_path"]
    assert "/Users/" not in out["ae18"]["changepoints"][0]["subject"]
    assert out["clickhouse_enriched"] is False
    assert out["caveats"][0]["code"] == "clickhouse_unavailable"
    assert out["fault_linkage"]["summary"]["total_entities"] == 2
    offline_7d = out["fault_linkage"]["summary"]["overall"]["windows"]["7d"]
    assert out["fault_linkage"]["summary"]["fault_evidence"] == "git_only"
    assert offline_7d["tool_failure_rate"] is None
    assert offline_7d["user_correction_rate"] is None
    assert offline_7d["any_fault_rate"] is None
    assert offline_7d["reverts_or_fixups"] == 1
    first_rec = out["fault_linkage"]["records"][0]
    assert first_rec["windows"]["7d"]["reverts_or_fixups"] == 1
    assert first_rec["complexity_ratchet_streak"] == 1
    assert set(out["bridges"]) == {"agent_rails", "jev_guard", "session_jsonl", "gh_pr"}
    assert out["bridges"]["gh_pr"]["pr_count"] == 1

    themed = study.theme_packets(
        lambda _sql: "", bucket="demo-repo", theme_ids=("TH-08",), extract_data=out
    )
    th08 = themed["packets"]["demo-repo"][0]
    fault_table = th08["deterministic_tables"]["fault_linkage_and_ratcheting"]
    assert fault_table["fault_evidence"] == "git_only"
    assert fault_table["fault_7d_rate"] is None
    assert fault_table["fault_30d_rate"] is None
    assert {"clickhouse_unavailable", "ae16_telemetry_unavailable"} <= {
        c["code"] for c in th08["data_caveats"]
    }


def test_diagnose_extract_stratifies_fault_linkage_by_matched_task_provenance(
    tmp_path: Path,
) -> None:
    repo_dir = tmp_path / "demo-repo"
    repo_dir.mkdir()

    def delta(sha: str, ts: str, session_id: str) -> dict[str, Any]:
        return {
            "project_bucket": "demo-repo",
            "commit_sha": sha,
            "commit_ts": ts,
            "file_path": f"{sha}.py",
            "is_test_file": False,
            "qualified_name": "run",
            "change_type": "created",
            "delta_sloc": 5,
            "delta_cognitive": 1,
            "session_id": session_id,
            "commit_author_mode": "agent_matched" if session_id else "unmatched_commit",
        }

    def fake_git_extract(*_a: Any, **_kw: Any) -> dict[str, Any]:
        return {
            "commit_count": 0,
            "cochange_edges": 0,
            "commits": [],
            "symbol_deltas": [
                delta("aaa111", "2026-11-01T10:00:00+01:00", "s1"),
                delta("bbb222", "2026-11-02T12:00:00Z", "s2"),
                delta("ccc333", "2026-11-02T12:00:00Z", ""),
            ],
            "test_deltas": [
                {
                    "file_path": "tests/test_a.py",
                    "change_type": "modified",
                    "before": {},
                    "after": {},
                },
                {
                    "file_path": "tests/test_b.py",
                    "change_type": "modified",
                    "before": None,
                    "after": {},
                },
                {
                    "file_path": "tests/test_c.py",
                    "change_type": "created",
                    "before": None,
                    "after": {},
                },
            ],
        }

    def task(session_id: str, start_ts: str, model: str, compactions: int) -> str:
        return json.dumps({
            "session_id": session_id,
            "start_ts": start_ts,
            "harness": "claude-code" if session_id == "s1" else "codex",
            "model": model,
            "effort": "high",
            "compactions": compactions,
        })

    def run(sql: str) -> str:
        if "task_diagnostics_snapshot" not in sql:
            return ""
        return "\n".join([
            task("s1", "2026-11-01T08:30:00Z", "opus", 0),
            task("s2", "2026-11-02T09:00:00Z", "sonnet", 1),
            task("s2", "2026-11-02T11:00:00Z", "gpt-5", 0),
            task("s2", "2026-11-02T13:00:00Z", "later-model", 0),
        ])

    out = study.extract(
        repo_dir,
        bucket="demo-repo",
        run=run,
        deps=study.ExtractDeps(
            git_extractor=fake_git_extract,
            ae18_extractor=lambda *_a, **_kw: ((), ()),
        ),
    )
    strata = {
        (s["harness"], s["model"], s["effort"], s["post_compaction"]): s["entity_count"]
        for s in out["fault_linkage"]["summary"]["by_stratum"]
    }
    assert strata == {
        ("claude-code", "opus", "high", False): 1,
        ("codex", "gpt-5", "high", True): 1,
        ("", "", "", False): 1,
    }
    assert [d["file_path"] for d in out["git"]["test_deltas"]] == [
        "tests/test_a.py",
        "tests/test_c.py",
    ]
    assert "unmeasured_test_revisions" in {c["code"] for c in out["caveats"]}


def _sample_theme_tasks(bucket: str, count: int = 24) -> list[dict[str, Any]]:
    rows: list[dict[str, Any]] = []
    for idx in range(count):
        day_num = 1 + (idx % 24)
        rows.append({
            "harness": "claude-code",
            "session_id": f"s-{idx}",
            "task_id": f"t-{idx}",
            "start_ts": f"2026-11-{day_num:02d} 10:00:00",
            "model": "claude-opus-4-6",
            "effort": "high",
            "service_tier": "standard",
            "project_bucket": bucket,
            "bucket_class": "code_repo",
            "task_type": "bugfix",
            "duration_seconds": 60.0,
            "cost_usd": 0.40,
            "subagent_cost_usd": 0.05 if idx % 3 == 0 else 0.0,
            "peak_input_tokens": 50_000.0,
            "min_cache_rate": 0.85,
            "cache_cliff": 1 if idx % 5 == 0 else 0,
            "cache_creation_5m_tokens": 1000.0,
            "cache_creation_1h_tokens": 2000.0,
            "delegations": 1 if idx % 3 == 0 else 0,
            "tool_calls": 10,
            "failed_tool_calls": 2 if idx < 12 else 0,
            "edit_mismatch_errors": 1 if idx % 6 == 0 else 0,
            "env_errors": 1 if idx % 8 == 0 else 0,
            "mcp_errors": 0,
            "verify_calls": 1,
            "verify_depth": "V_UNIT",
            "edited_code": 1,
            "edited_source_code": 1,
            "verified_after_last_edit": 1,
            "abandoned_red_verify": 1 if idx < 6 else 0,
            "gate_bypasses": 1 if idx % 10 == 0 else 0,
            "has_repeat": 0,
            "has_loop": 1 if idx == 0 else 0,
            "has_error_burst": 0,
            "error_burst_count": 0,
            "duplicate_exact_rereads": 1,
            "edit_ping_pong_count": 0,
            "has_edit_ping_pong": 0,
            "zero_edit_verify_flakes": 0,
            "post_edit_vcs_diff": 1,
            "ended_on_failed_tool": 0,
            "failure_recovery_seconds": 12.0 if idx < 6 else 0.0,
            "failure_recovery_tokens": 500.0 if idx < 6 else 0.0,
            "dominant_error_category": "test_or_lint" if idx < 6 else "",
            "interrupted": 0,
            "steered": 0,
            "errored": 1 if idx < 8 else 0,
            "labelled": 1,
            "corrected_next": 1 if idx < 6 else 0,
            "correction_kind_next": "ignored_instruction" if idx < 4 else "",
            "proactive_gap_next": 0.2,
            "handoff_intent_next": "continue_work",
            "prompt_specificity": 3,
            "rework_severity_next": 1 if idx < 6 else 0,
            "friction_target": "assistant" if idx < 6 else "none",
            "friction_target_next": "assistant" if idx < 6 else "none",
            "compaction_count": 1 if idx % 4 == 0 else 0,
            "inferred_compaction_count": 0,
            "sidecar_judge_calls": 0,
            "sidecar_judge_seconds": 0.0,
            "sidecar_judge_cost_usd": 0.0,
            "is_structural_clean": 1,
            "is_clean_interactive": 1,
            "behavioral_regime": "verified_clean_edit",
            "outcome_state": "clean_accepted",
        })
    return rows


def _sample_extract_payload() -> dict[str, Any]:
    return {
        "project_bucket": "acme-app",
        "ae18": {
            "latest_baseline": {
                "gates": {"agents_md": True, "pre_commit": True, "ci": True},
                "governance_files": {"AGENTS.md": 800, ".agents/skills/test/SKILL.md": 400},
                "total_governance_bytes": 1200,
            },
            "changepoints": [
                {
                    "commit_sha": "abc123def456",
                    "commit_ts": "2026-11-12T08:00:00Z",
                    "subject": "Enable pre-commit gate",
                    "categories": ["pre_commit"],
                }
            ],
        },
        "git": {
            "commits": [
                {
                    "commit_sha": "c1",
                    "comments_added": {
                        "doc_or_explanatory": 3,
                        "todo_fixme_hack": 1,
                        "suppression_bypass": 1,
                        "narration_boilerplate": 0,
                    },
                }
            ],
            "symbol_deltas": [
                {
                    "commit_sha": "c1",
                    "file_path": "src/app.py",
                    "language": "python",
                    "is_test_file": False,
                    "change_type": "modified",
                    "after_sloc": 45,
                    "after_cognitive": 9,
                    "delta_sloc": 10,
                    "delta_cognitive": 3,
                }
            ],
            "test_deltas": [
                {
                    "commit_sha": "c1",
                    "file_path": "tests/test_app.py",
                    "language": "python",
                    "delta_assertion_count": -2,
                    "delta_skip_xfail_count": 1,
                    "delta_mock_count": 1,
                    "after": {
                        "assertion_count": 2,
                        "mock_to_assertion_ratio": 0.5,
                        "in_test_control_flow": 3,
                        "sleep_wait_markers": 1,
                    },
                }
            ],
        },
        "fault_linkage": {
            "records": [
                {
                    "commit_ts": "2026-11-05T10:00:00Z",
                    "file_path": "src/app.py",
                    "qualified_name": "handle",
                    "complexity_ratchet_streak": 2,
                    "windows": {
                        "7d": {"reverts_or_fixups": 1},
                        "30d": {"reverts_or_fixups": 1},
                    },
                }
            ]
        },
        "bridges": {
            "agent_rails": {
                "events": [
                    {
                        "rule_id": "lint-gate",
                        "decision": "block",
                        "hook_event": "PreToolUse",
                        "latency_ms": 18.0,
                    }
                ]
            },
            "jev_guard": {
                "events": [{"policy": "bash_guard", "decision": "allow", "latency_ms": 12.0}]
            },
        },
    }


def _theme_fake_run(bucket: str = "acme-app") -> Callable[[str], str]:
    task_rows = _sample_theme_tasks(bucket, count=24)
    tool_rows = [
        {"project_bucket": bucket, "outcome": "succeeded", "error_category": ""},
        {"project_bucket": bucket, "outcome": "failed", "error_category": "env_missing"},
        {"project_bucket": bucket, "outcome": "failed", "error_category": "test_or_lint"},
    ]
    judge_rows = [
        {
            "project_bucket": bucket,
            "judge_name": "guard",
            "calls": 5,
            "seconds": 3.5,
            "cost_usd": 0.02,
            "fire_count": 1,
        }
    ]

    audit_rows = [
        {
            "project_bucket": bucket,
            "total_tasks": 24,
            "labelled_tasks": 24,
            "v2_labelled_tasks": 18,
            "question_version_tasks": 18,
            "friction_target_tasks": 12,
            "unattributed_tasks": 0,
        }
    ]

    def fake_run(sql: str) -> str:
        if "FROM introspection.sidecar_judges" in sql:
            return _jsonl(judge_rows)
        if "FROM introspection.prompt_labels" in sql:
            return _jsonl(audit_rows)
        if "FROM introspection.task_diagnostics_snapshot" in sql:
            return _jsonl(task_rows)
        if "FROM introspection.tool_calls_snapshot" in sql:
            return _jsonl(tool_rows)
        return ""

    return fake_run


def test_diagnose_themes_wires_all_12_themes_with_trends_gate_and_extract_enrichment(
    tmp_path: Path,
) -> None:
    extract_path = tmp_path / "extract.json"
    extract_path.write_text(json.dumps(_sample_extract_payload()), encoding="utf-8")
    out_path = tmp_path / "themes.json"

    parser = _cli_parser(tmp_path, _theme_fake_run("acme-app"))
    args = parser.parse_args([
        "diagnose",
        "themes",
        "--bucket",
        "acme-app",
        "--days",
        "90",
        "--recent-days",
        "10",
        "--prior-days",
        "14",
        "--window-mode",
        "active_days",
        "--extract-json",
        str(extract_path),
        "--run-jev",
        "--output",
        str(out_path),
    ])
    summary_out = diagnose_command(args)
    assert summary_out["output"] == str(out_path)
    assert summary_out["bucket_count"] == 1
    assert summary_out["buckets"] == ["acme-app"]
    assert summary_out["packet_count"] == len(themes.THEME_REGISTRY)
    assert summary_out["jev_enabled"] is False
    assert "packets" not in summary_out
    assert out_path.exists()

    result = json.loads(out_path.read_text(encoding="utf-8"))
    assert result["bucket_count"] == 1
    assert result["jev_enabled"] is False
    packets = {p["theme_id"]: p for p in result["packets"]["acme-app"]}
    assert set(packets) == set(themes.THEME_REGISTRY)

    for pkt in packets.values():
        assert "ae19_gate" in pkt
        assert "regime_markers" in pkt["ae19_gate"]
        assert any(c["code"] == "jev_unavailable" for c in pkt["data_caveats"])

    assert packets["TH-01"]["ae19_gate"]["active_days"] >= 14
    assert packets["TH-01"]["ae19_gate"]["total_tasks"] >= 20
    assert packets["TH-01"]["ae19_gate"]["regime_markers"][0]["date"] == "2026-11-12"
    assert (
        packets["TH-01"]["deterministic_tables"]["test_ast_quality"]["in_test_control_flow_count"]
        == 3
    )
    assert packets["TH-01"]["deterministic_tables"]["test_ast_quality"]["sleep_wait_markers"] == 1
    assert packets["TH-02"]["deterministic_tables"]["governance_footprint"]["has_agents_md"] is True
    assert packets["TH-02"]["deterministic_tables"]["governance_footprint"]["skills_count"] == 1
    assert (
        packets["TH-02"]["deterministic_tables"]["governance_footprint"]["pre_commit_present"]
        is True
    )
    assert packets["TH-08"]["deterministic_tables"]["ast_by_language"][0]["language"] == "python"
    assert packets["TH-08"]["deterministic_tables"]["comment_subtypes"]["suppression_bypass"] == 1
    assert (
        packets["TH-08"]["deterministic_tables"]["fault_linkage_and_ratcheting"]["fault_7d_count"]
        == 1
    )
    assert (
        packets["TH-08"]["deterministic_tables"]["fault_linkage_and_ratcheting"][
            "monotonic_complexity_ratchet_count"
        ]
        == 1
    )
    hook_sources = {
        row["hook_source"]
        for row in packets["TH-10"]["deterministic_tables"]["hook_trigger_and_latency"]
    }
    assert hook_sources == {"agent_rails:lint-gate", "jev_guard:bash_guard"}
    assert packets["TH-12"]["deterministic_tables"]["sidecar_judges"]["calls"] == 5
    th12_cov = packets["TH-12"]["deterministic_tables"]["labeler_v2_coverage"]
    assert th12_cov["v2_labelled_tasks"] == 18
    assert th12_cov["v2_coverage_rate"] == pytest.approx(0.75)
    assert th12_cov["question_version_coverage_rate"] == pytest.approx(0.75)
    assert th12_cov["friction_target_coverage_rate"] == pytest.approx(0.5)


def test_diagnose_themes_subset_jev_runner_and_validation() -> None:
    fake_run = _theme_fake_run("acme-app")
    jev_calls: list[str] = []

    def fake_jev_runner(action_id: str, items: Any) -> dict[str, Any]:
        jev_calls.append(action_id)
        return {"action_id": action_id, "evaluated": len(items), "results": []}

    subset = study.theme_packets(
        fake_run,
        bucket="acme-app",
        theme_ids=("TH-01", "TH-08"),
        extract_data=_sample_extract_payload(),
        jev_runner=fake_jev_runner,
    )
    assert subset["jev_enabled"] is True
    assert [p["theme_id"] for p in subset["packets"]["acme-app"]] == ["TH-01", "TH-08"]
    assert jev_calls == ["test_assertion_weakened"]
    assert subset["packets"]["acme-app"][0]["jev_slices"][0]["evaluated"] == 1

    with pytest.raises(ValueError, match="unknown theme_id"):
        study.theme_packets(fake_run, theme_ids=("TH-99",))
    with pytest.raises(ValueError, match="window_mode"):
        study.theme_packets(fake_run, window_mode="invalid")


def test_theme_packets_page_tasks_past_page_size_and_weight_aggregated_tool_calls() -> None:
    page_rows = 50_000
    task_rows = [
        {
            "harness": "claude-code",
            "session_id": f"s-{idx:05d}",
            "task_id": f"t-{idx:05d}",
            "start_ts": "2026-11-10 10:00:00",
            "project_bucket": "acme-app",
        }
        for idx in range(page_rows + 3)
    ]
    task_queries: list[str] = []

    def fake_run(sql: str) -> str:
        if "FROM introspection.sidecar_judges" in sql:
            return ""
        if "FROM introspection.task_diagnostics_snapshot" in sql and f"LIMIT {page_rows}\n" in sql:
            page = len(task_queries)
            task_queries.append(sql)
            return _jsonl(task_rows[page * page_rows : (page + 1) * page_rows])
        if "FROM introspection.tool_calls_snapshot" in sql:
            return _jsonl([
                {
                    "project_bucket": "acme-app",
                    "outcome": "failed",
                    "error_category": "x",
                    "calls": 7,
                },
                {
                    "project_bucket": "acme-app",
                    "outcome": "unknown",
                    "error_category": "",
                    "calls": 3,
                },
            ])
        return ""

    out = study.theme_packets(fake_run, theme_ids=("TH-03", "TH-07"))
    assert len(task_queries) == 2
    assert "(toString(start_ts), task_id, harness, session_id) >" not in task_queries[0]
    assert "('2026-11-10 10:00:00', 't-49999', 'claude-code', 's-49999')" in task_queries[1]
    by_id = {p["theme_id"]: p for p in out["packets"]["acme-app"]}
    assert by_id["TH-07"]["deterministic_tables"]["v2_label_rates"]["total_tasks"] == page_rows + 3
    th03 = by_id["TH-03"]["deterministic_tables"]
    assert th03["error_category_pareto"] == [{"error_category": "x", "count": 7, "share": 1.0}]
    assert th03["unknown_outcome_calls"] == 3


def test_diagnose_themes_cli_runs_jev_when_typesafe_configured(tmp_path: Path) -> None:
    extract_path = tmp_path / "extract.json"
    extract_path.write_text(
        json.dumps({
            "project_bucket": "acme-app",
            "jev_candidates": {
                "rule_mechanizable": [{"item_id": "rule-1", "rule_text": "Never run pip; use uv."}]
            },
        }),
        encoding="utf-8",
    )

    def fake_run(_sql: str) -> str:
        return ""

    called: list[tuple[str, str]] = []

    def fake_eval(action_id: str, items: Any, *, key: str) -> dict[str, Any]:
        called.append((action_id, key))
        return {"action_id": action_id, "evaluated": len(items), "results": []}

    fake_access = classify.TypeSafeAccess(
        run_key_command=lambda _cmd: subprocess.CompletedProcess(
            args=["echo"], returncode=0, stdout="ts-test-key\n", stderr=""
        )
    )
    parser = _cli_parser(
        tmp_path,
        fake_run,
        config_text='[labels]\ntypesafe_key_command = ["echo", "key"]\n',
    )
    parser.set_defaults(typesafe=fake_access, jev_evaluator=fake_eval)
    args = parser.parse_args([
        "diagnose",
        "themes",
        "--bucket",
        "acme-app",
        "--theme",
        "TH-02",
        "--extract-json",
        str(extract_path),
        "--run-jev",
    ])
    res = diagnose_command(args)
    assert res["jev_enabled"] is True
    assert called == [("rule_mechanizable", "ts-test-key")]


def test_diagnose_themes_cli_inherits_and_validates_historical_extract_window(
    tmp_path: Path,
) -> None:
    captured: list[str] = []

    def capture_run(sql: str) -> str:
        captured.append(sql)
        return ""

    parser = _cli_parser(tmp_path, capture_run)
    bounded = tmp_path / "bounded.json"
    bounded.write_text(
        json.dumps({
            "project_bucket": "acme-app",
            "window": {
                "since": "2026-09-01T00:00:00Z",
                "until": "2026-10-01T00:00:00Z",
                "max_commits": 200,
            },
        }),
        encoding="utf-8",
    )
    themed = diagnose_command(
        parser.parse_args([
            "diagnose",
            "themes",
            "--theme",
            "TH-12",
            "--extract-json",
            str(bounded),
        ])
    )
    assert themed["windows"]["as_of"] == "2026-10-01"
    assert (themed["filters"]["since"], themed["filters"]["until"]) == (
        "2026-09-01T00:00:00Z",
        "2026-10-01T00:00:00Z",
    )
    assert captured
    assert all("now() - INTERVAL" not in sql for sql in captured)
    assert any(
        "parseDateTime64BestEffort('2026-10-01T00:00:00Z', 6, 'UTC')" in sql for sql in captured
    )

    same = parser.parse_args([
        "diagnose",
        "themes",
        "--theme",
        "TH-12",
        "--extract-json",
        str(bounded),
        "--until",
        "2026-10-01T00:00:00+00:00",
    ])
    assert diagnose_command(same)["windows"]["as_of"] == "2026-10-01"
    conflicting = parser.parse_args([
        "diagnose",
        "themes",
        "--theme",
        "TH-12",
        "--extract-json",
        str(bounded),
        "--until",
        "2026-11-01T00:00:00Z",
    ])
    with pytest.raises(ValueError, match="does not match --extract-json window until"):
        diagnose_command(conflicting)

    captured.clear()
    open_ended = tmp_path / "open_ended.json"
    open_ended.write_text(
        json.dumps({
            "project_bucket": "acme-app",
            "window": {"since": None, "until": None, "max_commits": 200},
            "fault_linkage": {"observation_cutoff": "2026-10-15T08:00:00Z", "records": []},
        }),
        encoding="utf-8",
    )
    themed = diagnose_command(
        parser.parse_args([
            "diagnose",
            "themes",
            "--theme",
            "TH-12",
            "--days",
            "30",
            "--extract-json",
            str(open_ended),
        ])
    )
    assert themed["windows"]["as_of"] == "2026-10-15"
    assert all("now() - INTERVAL" not in sql for sql in captured)
    assert any(
        "toStartOfDay(parseDateTime64BestEffort('2026-10-15T08:00:00Z', 6, 'UTC'), 'UTC')"
        " - INTERVAL 29 DAY" in sql
        for sql in captured
    )


def test_diagnose_themes_cli_keeps_packets_when_jev_rejects_key(tmp_path: Path) -> None:
    extract_path = tmp_path / "extract.json"
    extract_path.write_text(
        json.dumps({
            "project_bucket": "acme-app",
            "jev_candidates": {
                "rule_mechanizable": [{"item_id": "rule-1", "rule_text": "Never run pip."}],
                "test_assertion_weakened": [{"item_id": "t-1", "diff_summary": "dropped assert"}],
            },
        }),
        encoding="utf-8",
    )
    calls: list[str] = []

    def rejecting_eval(action_id: str, _items: Any, *, key: str) -> dict[str, Any]:
        calls.append(action_id)
        raise classify.JevUnavailableError("TypeSafe AI refused the key or credit (HTTP 402)")

    fake_access = classify.TypeSafeAccess(
        run_key_command=lambda _cmd: subprocess.CompletedProcess(
            args=["echo"], returncode=0, stdout="ts-test-key\n", stderr=""
        )
    )
    parser = _cli_parser(
        tmp_path,
        lambda _sql: "",
        config_text='[labels]\ntypesafe_key_command = ["echo", "key"]\n',
    )
    parser.set_defaults(typesafe=fake_access, jev_evaluator=rejecting_eval)
    args = parser.parse_args([
        "diagnose",
        "themes",
        "--bucket",
        "acme-app",
        "--extract-json",
        str(extract_path),
        "--run-jev",
    ])
    res = diagnose_command(args)

    assert len(calls) == 1
    packets = res["packets"]["acme-app"]
    assert {p["theme_id"] for p in packets} == set(themes.THEME_REGISTRY)
    unavailable_slices = [s for p in packets for s in p["jev_slices"]]
    assert unavailable_slices
    assert all(s["status"] == "unavailable" for s in unavailable_slices)
    for packet in packets:
        jev_caveats = [c for c in packet["data_caveats"] if c["code"] == "jev_unavailable"]
        assert len(jev_caveats) == 1
        assert "HTTP 402" in jev_caveats[0]["message"]


def _coverage_commit(sha: str, ts: str) -> dict[str, Any]:
    return {
        "project_bucket": "coverage-repo",
        "commit_sha": sha,
        "parent_sha": None,
        "commit_ts": ts,
        "commit_kind": "regular",
        "is_revert": False,
        "is_fixup": False,
        "session_id": f"s-{sha}",
        "commit_author_mode": "agent_matched",
        "files_changed": 1,
        "touched_files": [f"{sha}.py"],
        "file_churn": {f"{sha}.py": 4},
        "lines_added": 4,
        "lines_removed": 0,
        "comments_added": {},
        "comments_removed": {},
        "forgotten_siblings": [],
    }


def _coverage_symbol(sha: str, ts: str) -> dict[str, Any]:
    return {
        "project_bucket": "coverage-repo",
        "commit_sha": sha,
        "commit_ts": ts,
        "file_path": f"{sha}.py",
        "language": "python",
        "is_test_file": False,
        "qualified_name": "run",
        "change_type": "created",
        "after_sloc": 4,
        "after_cognitive": 1,
        "delta_sloc": 4,
        "delta_cognitive": 1,
        "session_id": f"s-{sha}",
        "commit_author_mode": "agent_matched",
    }


def test_extract_withholds_fault_rates_for_commits_older_than_telemetry(tmp_path: Path) -> None:
    repo_dir = tmp_path / "coverage-repo"
    repo_dir.mkdir()
    commits = {"c_old": "2026-07-01T10:00:00Z", "c_new": "2026-10-01T10:00:00Z"}

    def fake_git_extract(*_a: Any, **_kw: Any) -> dict[str, Any]:
        return {
            "project_bucket": "coverage-repo",
            "repo_path": str(repo_dir),
            "commit_count": len(commits),
            "cochange_edges": 0,
            "commits": [_coverage_commit(sha, ts) for sha, ts in commits.items()],
            "symbol_deltas": [_coverage_symbol(sha, ts) for sha, ts in commits.items()],
            "test_deltas": [],
        }

    def fake_ch(sql: str) -> str:
        if "AS first_ts" in sql:
            return _jsonl([
                {
                    "row_count": 25,
                    "first_ts": "2026-07-01T00:00:00Z",
                    "last_ts": "2026-11-06T00:00:00Z",
                }
            ])
        return ""

    out = study.extract(
        repo_dir,
        bucket="coverage-repo",
        run=fake_ch,
        deps=study.ExtractDeps(
            git_extractor=fake_git_extract,
            ae18_extractor=lambda *_a, **_kw: ((), ()),
            now_fn=lambda: 1793923200.0,
        ),
    )
    assert out["clickhouse_enriched"] is True
    block = out["fault_linkage"]
    assert block["telemetry_coverage_start"] == "2026-08-08T00:00:00Z"
    assert block["telemetry_coverage_end"] == "2026-11-06T00:00:00Z"
    covered = {rec["commit_sha"]: rec["telemetry_covered"] for rec in block["records"]}
    assert covered == {"c_old": False, "c_new": True}
    summary = block["summary"]
    assert summary["fault_evidence"] == "telemetry_and_git"
    assert summary["total_entities"] == 1
    assert summary["telemetry_uncovered_entities"] == 1
    assert summary["telemetry_uncovered"]["total_entities"] == 1
    uncovered_7d = summary["telemetry_uncovered"]["overall"]["windows"]["7d"]
    assert uncovered_7d["tool_failure_rate"] is None
    assert uncovered_7d["revert_or_fixup_rate"] == pytest.approx(0.0)
    assert any(c["code"] == "telemetry_coverage_gap" for c in out["caveats"])
    assert not any(c["code"] == "telemetry_capture_stale" for c in out["caveats"])

    themed = study.theme_packets(
        lambda _sql: "",
        bucket="coverage-repo",
        theme_ids=("TH-08",),
        extract_data=out,
    )
    th08 = themed["packets"]["coverage-repo"][0]
    flt = th08["deterministic_tables"]["fault_linkage_and_ratcheting"]
    assert flt["fault_evidence"] == "telemetry_and_git"
    assert flt["telemetry_uncovered_entities"] == 1
    assert flt["eligible_7d_entities"] == 1
    assert flt["eligible_30d_entities"] == 1
    assert any(c["code"] == "ae16_outside_telemetry_coverage" for c in th08["data_caveats"])


@pytest.mark.parametrize(
    "capture_response",
    [
        "",
        _jsonl([{"row_count": 0, "first_ts": "", "last_ts": ""}]),
    ],
)
def test_extract_empty_telemetry_capture_reports_git_only_and_caveat(
    tmp_path: Path,
    capture_response: str,
) -> None:
    repo_dir = tmp_path / "empty-capture-repo"
    repo_dir.mkdir()
    commits = {"c_one": "2026-10-01T10:00:00Z", "c_two": "2026-10-15T10:00:00Z"}

    def fake_git_extract(*_a: Any, **_kw: Any) -> dict[str, Any]:
        return {
            "project_bucket": "coverage-repo",
            "repo_path": str(repo_dir),
            "commit_count": len(commits),
            "cochange_edges": 0,
            "commits": [_coverage_commit(sha, ts) for sha, ts in commits.items()],
            "symbol_deltas": [_coverage_symbol(sha, ts) for sha, ts in commits.items()],
            "test_deltas": [],
        }

    def fake_ch(sql: str) -> str:
        if "AS first_ts" in sql:
            return capture_response
        return ""

    out = study.extract(
        repo_dir,
        bucket="coverage-repo",
        run=fake_ch,
        deps=study.ExtractDeps(
            git_extractor=fake_git_extract,
            ae18_extractor=lambda *_a, **_kw: ((), ()),
            now_fn=lambda: 1793923200.0,
        ),
    )
    block = out["fault_linkage"]
    assert block["telemetry_coverage_start"] is None
    assert block["telemetry_coverage_end"] is None
    assert block["summary"]["fault_evidence"] == "git_only"
    assert block["summary"]["overall"]["windows"]["7d"]["tool_failure_rate"] is None
    assert all(rec["telemetry_covered"] is False for rec in block["records"])
    caveat_codes = {c["code"] for c in out["caveats"]}
    assert "telemetry_capture_empty" in caveat_codes
    assert "telemetry_coverage_gap" not in caveat_codes

    # Even with clickhouse_enriched=True, empty capture keeps TH-08 in git_only mode
    # instead of treating every record as outside telemetry coverage and dropping counts.
    themed = study.theme_packets(
        lambda _sql: "",
        bucket="coverage-repo",
        theme_ids=("TH-08",),
        extract_data=out,
    )
    th08 = themed["packets"]["coverage-repo"][0]
    flt = th08["deterministic_tables"]["fault_linkage_and_ratcheting"]
    assert flt["fault_evidence"] == "git_only"
    assert flt["eligible_7d_entities"] == 2
    assert flt["fault_7d_rate"] is None
    assert flt["telemetry_uncovered_entities"] == 0


def test_extract_late_starting_and_stale_capture_clamps_window_and_cutoff(tmp_path: Path) -> None:
    repo_dir = tmp_path / "stale-capture-repo"
    repo_dir.mkdir()
    commits = {
        "c_before_start": "2026-09-01T10:00:00Z",
        "c_covered": "2026-10-01T10:00:00Z",
        "c_after_end": "2026-10-25T10:00:00Z",
    }

    def fake_git_extract(*_a: Any, **_kw: Any) -> dict[str, Any]:
        return {
            "project_bucket": "coverage-repo",
            "repo_path": str(repo_dir),
            "commit_count": len(commits),
            "cochange_edges": 0,
            "commits": [_coverage_commit(sha, ts) for sha, ts in commits.items()],
            "symbol_deltas": [_coverage_symbol(sha, ts) for sha, ts in commits.items()],
            "test_deltas": [],
        }

    def fake_ch(sql: str) -> str:
        if "AS first_ts" in sql:
            return _jsonl([
                {
                    "row_count": 42,
                    "first_ts": "2026-09-15T00:00:00Z",
                    "last_ts": "2026-10-20T00:00:00Z",
                }
            ])
        return ""

    out = study.extract(
        repo_dir,
        bucket="coverage-repo",
        run=fake_ch,
        deps=study.ExtractDeps(
            git_extractor=fake_git_extract,
            ae18_extractor=lambda *_a, **_kw: ((), ()),
            now_fn=lambda: 1793923200.0,
        ),
    )
    block = out["fault_linkage"]
    assert block["observation_cutoff"] == "2026-11-06T00:00:00Z"
    assert block["telemetry_coverage_start"] == "2026-09-15T00:00:00Z"
    assert block["telemetry_coverage_end"] == "2026-10-20T00:00:00Z"
    covered = {rec["commit_sha"]: rec["telemetry_covered"] for rec in block["records"]}
    assert covered == {"c_before_start": False, "c_covered": True, "c_after_end": False}

    summary = block["summary"]
    assert summary["fault_evidence"] == "telemetry_and_git"
    assert summary["observation_cutoff"] == "2026-10-20T00:00:00Z"
    assert summary["total_entities"] == 1
    assert summary["telemetry_uncovered_entities"] == 2
    assert summary["overall"]["windows"]["7d"]["eligible_entities"] == 1
    assert summary["overall"]["windows"]["30d"]["eligible_entities"] == 0
    assert summary["overall"]["windows"]["30d"]["excluded_incomplete_window"] == 1

    caveat_codes = {c["code"] for c in out["caveats"]}
    assert {"telemetry_coverage_gap", "telemetry_capture_stale"} <= caveat_codes


def test_themes_excludes_fault_windows_beyond_stale_telemetry_capture(tmp_path: Path) -> None:
    repo_dir = tmp_path / "stale-themes-repo"
    repo_dir.mkdir()
    commit_ts = "2026-10-15T10:00:00Z"

    def fake_git_extract(*_a: Any, **_kw: Any) -> dict[str, Any]:
        return {
            "project_bucket": "coverage-repo",
            "repo_path": str(repo_dir),
            "commit_count": 1,
            "cochange_edges": 0,
            "commits": [_coverage_commit("c_oct15", commit_ts)],
            "symbol_deltas": [_coverage_symbol("c_oct15", commit_ts)],
            "test_deltas": [],
        }

    def fake_ch(sql: str) -> str:
        if "AS first_ts" in sql:
            return _jsonl([
                {
                    "row_count": 42,
                    "first_ts": "2026-09-15T00:00:00Z",
                    "last_ts": "2026-10-20T00:00:00Z",
                }
            ])
        return ""

    out = study.extract(
        repo_dir,
        bucket="coverage-repo",
        run=fake_ch,
        deps=study.ExtractDeps(
            git_extractor=fake_git_extract,
            ae18_extractor=lambda *_a, **_kw: ((), ()),
            now_fn=lambda: 1793923200.0,
        ),
    )
    assert out["fault_linkage"]["observation_cutoff"] == "2026-11-06T00:00:00Z"
    assert out["fault_linkage"]["summary"]["overall"]["windows"]["7d"]["eligible_entities"] == 0

    themed = study.theme_packets(
        lambda _sql: "", bucket="coverage-repo", theme_ids=("TH-08",), extract_data=out
    )
    fault_table = themed["packets"]["coverage-repo"][0]["deterministic_tables"][
        "fault_linkage_and_ratcheting"
    ]
    assert fault_table["observation_cutoff"] == "2026-10-20T00:00:00Z"
    assert fault_table["eligible_7d_entities"] == 0
    assert fault_table["excluded_7d_entities"] == 1
    assert fault_table["fault_7d_rate"] is None


@pytest.mark.boundary
def test_extract_from_main_checkout_links_failures_recorded_in_other_worktrees(
    tmp_path: Path,
) -> None:
    repo = tmp_path / "app"
    repo.mkdir()
    _run_git(repo, "init", "-q")
    _run_git(repo, "config", "user.email", "dev@example.com")
    _run_git(repo, "config", "user.name", "Dev")
    (repo / "src").mkdir()
    (repo / "src" / "a.py").write_text("def run() -> int:\n    return 1\n", encoding="utf-8")
    _run_git(repo, "add", "-A")
    _run_git(repo, "commit", "-qm", "feat: a", date_iso="2026-11-01T10:00:00Z")
    external = tmp_path / "worktrees" / "app" / "fix"
    _run_git(repo, "worktree", "add", "-q", "-b", "fix", str(external))
    _run_git(repo, "worktree", "add", "-q", "-b", "inner", ".worktrees/inner")

    def failure(ts: str, path: Path) -> dict[str, Any]:
        return {
            "session_id": "sess-wt",
            "ts": ts,
            "file_path": str(path),
            "action_kind": "verify",
            "error_category": "test_or_lint",
            "outcome": "failed",
        }

    def fake_ch(sql: str) -> str:
        if "AS first_ts" in sql:
            return _jsonl([
                {
                    "row_count": 10,
                    "first_ts": "2026-10-01T00:00:00Z",
                    "last_ts": "2026-11-06T00:00:00Z",
                }
            ])
        if "GROUP BY session_id" in sql:
            return ""
        return _jsonl([
            failure("2026-11-01T11:00:00Z", external.resolve() / "src" / "a.py"),
            failure(
                "2026-11-01T12:00:00Z", repo.resolve() / ".worktrees" / "inner" / "src" / "a.py"
            ),
        ])

    def fake_git_extract(*_a: Any, **_kw: Any) -> dict[str, Any]:
        return {
            "project_bucket": "coverage-repo",
            "repo_path": str(repo),
            "commit_count": 1,
            "cochange_edges": 0,
            "commits": [
                {**_coverage_commit("c1", "2026-11-01T10:00:00Z"), "touched_files": ["src/a.py"]}
            ],
            "symbol_deltas": [
                {**_coverage_symbol("c1", "2026-11-01T10:00:00Z"), "file_path": "src/a.py"}
            ],
            "test_deltas": [],
        }

    out = study.extract(
        repo,
        bucket="coverage-repo",
        until="2026-11-05T23:59:59Z",
        run=fake_ch,
        deps=study.ExtractDeps(
            git_extractor=fake_git_extract,
            ae18_extractor=lambda *_a, **_kw: ((), ()),
            home_dir=tmp_path / "home",
            now_fn=lambda: 1793923200.0,
        ),
    )
    (record,) = out["fault_linkage"]["records"]
    assert record["file_path"] == "src/a.py"
    assert record["windows"]["24h"]["verify_failures"] == 2


def _sanitized_git_env() -> dict[str, str]:
    return {k: v for k, v in os.environ.items() if not k.startswith("GIT_")}


def _run_git(repo: Path, *args: str, date_iso: str | None = None) -> None:
    env = _sanitized_git_env()
    if date_iso is not None:
        env["GIT_AUTHOR_DATE"] = date_iso
        env["GIT_COMMITTER_DATE"] = date_iso
    subprocess.run(
        ["git", *args],
        cwd=repo,
        env=env,
        check=True,
        capture_output=True,
        text=True,
        timeout=30,
    )


@pytest.mark.boundary
def test_diagnose_extract_and_themes_end_to_end_real_git_repo(tmp_path: Path) -> None:
    repo = tmp_path / "sample-service"
    repo.mkdir()
    _run_git(repo, "init", "-q")
    _run_git(repo, "config", "user.email", "dev@example.com")
    _run_git(repo, "config", "user.name", "Dev")

    (repo / "AGENTS.md").write_text(
        "# Guidelines\nRun pytest before committing.\n", encoding="utf-8"
    )
    (repo / ".pre-commit-config.yaml").write_text("repos: []\n", encoding="utf-8")
    (repo / "app.py").write_text(
        "def compute(x: int) -> int:\n    return x + 1\n", encoding="utf-8"
    )
    (repo / "test_app.py").write_text(
        "from app import compute\n\n"
        "def test_compute() -> None:\n"
        "    assert compute(1) == 2\n"
        "    assert compute(2) == 3\n",
        encoding="utf-8",
    )
    _run_git(repo, "add", "-A")
    _run_git(repo, "commit", "-qm", "feat: initial service", date_iso="2026-11-01T10:00:00Z")

    (repo / "app.py").write_text(
        "def compute(x: int) -> int:\n"
        "    # type: ignore\n"
        "    if x > 0:\n"
        "        if x > 10:\n"
        "            return x * 2\n"
        "    return x + 1\n",
        encoding="utf-8",
    )
    (repo / "test_app.py").write_text(
        "from app import compute\n\ndef test_compute() -> None:\n    assert compute(1) == 2\n",
        encoding="utf-8",
    )
    _run_git(repo, "add", "-A")
    _run_git(repo, "commit", "-qm", "fixup! adjust compute", date_iso="2026-11-03T10:00:00Z")

    extract_json = tmp_path / "extract.json"
    parser = _cli_parser(tmp_path, lambda _sql: "")
    extract_args = parser.parse_args([
        "diagnose",
        "extract",
        "--repo",
        str(repo),
        "--offline",
        "--output",
        str(extract_json),
    ])
    extracted_summary = diagnose_command(extract_args)
    assert extracted_summary["output"] == str(extract_json)
    assert extracted_summary["project_bucket"] == "sample-service"
    assert extracted_summary["clickhouse_enriched"] is False
    assert extracted_summary["commit_count"] == 2
    assert "git" not in extracted_summary
    assert extract_json.exists()
    extracted = json.loads(extract_json.read_text(encoding="utf-8"))
    assert extracted["project_bucket"] == "sample-service"
    assert extracted["clickhouse_enriched"] is False
    assert extracted["git"]["commit_count"] == 2
    assert extracted["ae18"]["latest_baseline"]["gates"]["agents_md"] is True
    assert extracted["ae18"]["latest_baseline"]["gates"]["pre_commit"] is True

    themes_args = parser.parse_args([
        "diagnose",
        "themes",
        "--bucket",
        "sample-service",
        "--extract-json",
        str(extract_json),
    ])
    themed = diagnose_command(themes_args)
    by_id = {p["theme_id"]: p for p in themed["packets"]["sample-service"]}
    assert set(by_id) == set(themes.THEME_REGISTRY)
    assert by_id["TH-02"]["deterministic_tables"]["governance_footprint"]["has_agents_md"] is True
    assert (
        by_id["TH-08"]["deterministic_tables"]["fault_linkage_and_ratcheting"]["fault_7d_count"]
        >= 1
    )
    assert by_id["TH-08"]["deterministic_tables"]["comment_subtypes"]["suppression_bypass"] >= 1


def test_extract_clickhouse_queries_expand_targets_array_and_per_file_churn(
    tmp_path: Path,
) -> None:
    repo_dir = tmp_path / "multi-file-repo"
    repo_dir.mkdir()
    captured_sql: list[str] = []

    def fake_ch(sql: str) -> str:
        captured_sql.append(sql)
        if "AS first_ts" in sql:
            return _jsonl([
                {
                    "row_count": 10,
                    "first_ts": "2026-10-01T00:00:00Z",
                    "last_ts": "2026-11-10T00:00:00Z",
                }
            ])
        if "GROUP BY session_id" in sql:
            return _jsonl([
                {
                    "session_id": "sess-1",
                    "start_ts": "2026-11-01T09:55:00Z",
                    "end_ts": "2026-11-01T10:05:00Z",
                    "edited_files": ["small.py", "big.py"],
                }
            ])
        return _jsonl([
            {
                "session_id": "sess-1",
                "ts": "2026-11-01T12:00:00Z",
                "file_path": "small.py",
                "action_kind": "verify",
                "error_category": "test_or_lint",
                "outcome": "failed",
            },
            {
                "session_id": "sess-1",
                "ts": "2026-11-01T12:30:00Z",
                "file_path": "big.py",
                "action_kind": "verify",
                "error_category": "",
                "outcome": "unknown",
            },
        ])

    def fake_git_extract(*_a: Any, **_kw: Any) -> dict[str, Any]:
        return {
            "project_bucket": "multi-file-repo",
            "repo_path": str(repo_dir),
            "commit_count": 2,
            "cochange_edges": 0,
            "commits": [
                {
                    "project_bucket": "multi-file-repo",
                    "commit_sha": "c1",
                    "parent_sha": None,
                    "commit_ts": "2026-11-01T10:00:00Z",
                    "commit_kind": "regular",
                    "is_revert": False,
                    "is_fixup": False,
                    "session_id": "sess-1",
                    "commit_author_mode": "agent_matched",
                    "files_changed": 2,
                    "touched_files": ["small.py", "big.py"],
                    "file_churn": {"small.py": 4, "big.py": 10},
                    "lines_added": 14,
                    "lines_removed": 0,
                    "comments_added": {},
                    "comments_removed": {},
                    "forgotten_siblings": [],
                },
                {
                    "project_bucket": "multi-file-repo",
                    "commit_sha": "c2",
                    "parent_sha": "c1",
                    "commit_ts": "2026-11-02T10:00:00Z",
                    "commit_kind": "fix",
                    "is_revert": False,
                    "is_fixup": False,
                    "session_id": "sess-2",
                    "commit_author_mode": "unmatched_commit",
                    "files_changed": 2,
                    "touched_files": ["small.py", "big.py"],
                    "file_churn": {"small.py": 2, "big.py": 120},
                    "lines_added": 102,
                    "lines_removed": 20,
                    "comments_added": {},
                    "comments_removed": {},
                    "forgotten_siblings": [],
                },
            ],
            "symbol_deltas": [
                {
                    "project_bucket": "multi-file-repo",
                    "commit_sha": "c1",
                    "commit_ts": "2026-11-01T10:00:00Z",
                    "file_path": "small.py",
                    "language": "python",
                    "is_test_file": False,
                    "qualified_name": "tiny_fn",
                    "change_type": "created",
                    "after_sloc": 4,
                    "after_cognitive": 1,
                    "delta_sloc": 4,
                    "delta_cognitive": 1,
                    "session_id": "sess-1",
                    "commit_author_mode": "agent_matched",
                },
                {
                    "project_bucket": "multi-file-repo",
                    "commit_sha": "c1",
                    "commit_ts": "2026-11-01T10:00:00Z",
                    "file_path": "big.py",
                    "language": "python",
                    "is_test_file": False,
                    "qualified_name": "large_fn",
                    "change_type": "created",
                    "after_sloc": 10,
                    "after_cognitive": 2,
                    "delta_sloc": 10,
                    "delta_cognitive": 2,
                    "session_id": "sess-1",
                    "commit_author_mode": "agent_matched",
                },
            ],
            "test_deltas": [],
        }

    out = study.extract(
        repo_dir,
        bucket="multi-file-repo",
        run=fake_ch,
        deps=study.ExtractDeps(
            git_extractor=fake_git_extract,
            ae18_extractor=lambda *_a, **_kw: ((), ()),
            now_fn=lambda: 1794268800.0,
        ),
    )
    assert len(captured_sql) == 4
    assert "LEFT ARRAY JOIN targets AS target" in captured_sql[0]
    assert "ARRAY JOIN targets AS target" in captured_sql[1]
    assert "FROM introspection.task_diagnostics_snapshot" in captured_sql[2]
    assert "min(ts)" in captured_sql[3]
    assert "max(ts)" in captured_sql[3]
    assert out["clickhouse_enriched"] is True
    assert out["session_windows_matched"] == 1

    records_by_file = {rec["file_path"]: rec for rec in out["fault_linkage"]["records"]}
    assert records_by_file["small.py"]["windows"]["24h"]["verify_failures"] == 1
    assert records_by_file["big.py"]["windows"]["24h"]["verify_failures"] == 0
    assert records_by_file["big.py"]["windows"]["24h"]["tool_failures"] == 0
    assert records_by_file["small.py"]["windows"]["7d"]["rework_churn_lines"] == 2
    assert records_by_file["big.py"]["windows"]["7d"]["rework_churn_lines"] == 120
    unknown_caveat = next(c for c in out["caveats"] if c["code"] == "unknown_tool_outcomes")
    assert unknown_caveat["message"].startswith("1 tool call target(s)")


def test_themes_handles_missing_provenance_and_fractional_th09_end_to_end() -> None:
    import datetime as dt

    origin = dt.date(2026, 9, 1)
    rows: list[dict[str, Any]] = []
    for day_idx in range(40):
        day = (origin + dt.timedelta(days=day_idx)).isoformat()
        for slot in range(2):
            errored = 1 if (day_idx >= 26 or slot == 0) else 0
            cost = (0.10 if slot == 0 else 0.30) if day_idx < 26 else 0.20
            rows.append({
                "harness": "claude-code",
                "session_id": f"s-{day_idx}",
                "task_id": f"t-{day_idx}-{slot}",
                "start_ts": f"{day} 10:0{slot}:00",
                "model": "claude-opus-4-6",
                "effort": "high",
                "service_tier": "standard",
                "project_bucket": "spend-app",
                "bucket_class": "code_repo",
                "task_type": "bugfix",
                "duration_seconds": 30.0,
                "cost_usd": cost,
                "errored": errored,
                "labelled": 1,
                "tool_calls": 4,
            })

    def fake_run(sql: str) -> str:
        if "FROM introspection.prompt_labels" in sql:
            raise facts.FactsError("prompt_labels unavailable")
        if "FROM introspection.task_diagnostics_snapshot" in sql:
            return _jsonl(rows)
        return ""

    res = study.theme_packets(
        fake_run,
        bucket="spend-app",
        theme_ids=("TH-09", "TH-12"),
        window_mode="active_days",
        recent_days=14,
        prior_days=42,
    )
    by_id = {p["theme_id"]: p for p in res["packets"]["spend-app"]}
    th09_gate = by_id["TH-09"]["ae19_gate"]
    assert th09_gate["trend_state"] == "worsening_emerging"
    assert th09_gate["rate_ratio"] == pytest.approx(4.0)
    assert th09_gate["wilson_overlap"] is False
    assert th09_gate["active_days"] == 40
    assert th09_gate["total_tasks"] == 80

    th12_cov = by_id["TH-12"]["deterministic_tables"]["labeler_v2_coverage"]
    assert th12_cov["labelled_tasks"] == 80
    assert th12_cov["v2_labelled_tasks"] is None
    assert th12_cov["v2_coverage_rate"] is None
    assert any(c["code"] == "missing_classifier_provenance" for c in by_id["TH-12"]["data_caveats"])


def test_themes_th11_counts_non_env_missing_failures_and_th06_collisions_unknown() -> None:
    import datetime as dt

    origin = dt.date(2026, 9, 1)
    rows: list[dict[str, Any]] = []
    env_failures: list[dict[str, Any]] = []
    for day_idx in range(40):
        day = (origin + dt.timedelta(days=day_idx)).isoformat()
        for slot in range(2):
            task_id = f"t-{day_idx}-{slot}"
            rows.append({
                "harness": "claude-code",
                "session_id": f"s-{day_idx}",
                "task_id": task_id,
                "start_ts": f"{day} 10:0{slot}:00",
                "project_bucket": "sandbox-app",
                "bucket_class": "code_repo",
                "tool_calls": 4,
                "env_errors": 0,
                "dominant_error_category": "permission_sandbox",
                "failure_recovery_seconds": 5.0,
            })
            if day_idx >= 26 or slot == 0:
                env_failures.append({
                    "harness": "claude-code",
                    "task_id": task_id,
                    "env_failure_calls": 2,
                })

    def fake_run(sql: str) -> str:
        if "AS env_failure_calls" in sql:
            return _jsonl(env_failures)
        if "FROM introspection.task_diagnostics_snapshot" in sql:
            return _jsonl(rows)
        return ""

    res = study.theme_packets(
        fake_run,
        bucket="sandbox-app",
        theme_ids=("TH-06", "TH-11"),
        window_mode="active_days",
        recent_days=14,
        prior_days=42,
    )
    by_id = {p["theme_id"]: p for p in res["packets"]["sandbox-app"]}
    th11 = by_id["TH-11"]
    assert th11["ae19_gate"]["trend_state"] == "worsening_emerging"
    impact = th11["deterministic_tables"]["env_friction_impact"]
    assert impact["tasks_with_env_errors"] == 54
    assert impact["total_env_errors"] == 108
    assert impact["env_friction_rate"] == pytest.approx(54 / 80, abs=1e-4)
    assert impact["recovery_seconds_lost"] == pytest.approx(270.0)

    th06 = by_id["TH-06"]
    assert th06["deterministic_tables"]["file_collisions_and_ping_pong"]["file_collisions"] is None
    assert any(c["code"] == "file_collisions_unavailable" for c in th06["data_caveats"])


def test_themes_calendar_windows_end_at_observation_date_for_inactive_projects() -> None:
    import datetime as dt

    origin = dt.date(2026, 10, 1)
    rows = [
        {
            "session_id": f"s-{day_idx}",
            "task_id": f"t-{day_idx}-{slot}",
            "start_ts": f"{(origin + dt.timedelta(days=day_idx)).isoformat()} 10:0{slot}:00",
            "project_bucket": "dormant-app",
            "bucket_class": "code_repo",
            "errored": 1 if slot == 0 else 0,
            "tool_calls": 4,
        }
        for day_idx in range(34)
        for slot in range(2)
    ]

    def fake_run(sql: str) -> str:
        if "FROM introspection.task_diagnostics_snapshot" in sql:
            return _jsonl(rows)
        return ""

    def th04_route(as_of: dt.date) -> tuple[str, str]:
        res = study.theme_packets(fake_run, bucket="dormant-app", theme_ids=("TH-04",), as_of=as_of)
        assert res["windows"]["as_of"] == as_of.isoformat()
        gate = res["packets"]["dormant-app"][0]["ae19_gate"]
        return str(gate["trend_state"]), str(gate["priority_route"])

    assert th04_route(dt.date(2026, 11, 3))[0] == "persistent_flat"
    assert th04_route(dt.date(2026, 12, 7)) == ("insufficient_history", "hold_low_n")


def test_extract_normalizes_telemetry_paths_and_scopes_bridges_with_until(tmp_path: Path) -> None:
    fake_home = tmp_path / "home"
    repo_dir = fake_home / "Projects" / "work" / "demo-repo"
    repo_dir.mkdir(parents=True)

    rails_log = tmp_path / "rails.jsonl"
    rails_log.write_text(
        "\n".join([
            json.dumps({
                "ts": "2026-11-02T10:00:00Z",
                "project_bucket": "demo-repo",
                "rule_id": "r.keep",
                "decision": "block",
                "hook_event": "PreToolUse",
                "latency_ms": 15.0,
            }),
            json.dumps({
                "ts": "2026-11-02T11:00:00Z",
                "project_bucket": "other-repo",
                "rule_id": "r.other_bucket",
                "decision": "block",
                "hook_event": "PreToolUse",
                "latency_ms": 99.0,
            }),
            json.dumps({
                "ts": "2026-11-10T10:00:00Z",
                "project_bucket": "demo-repo",
                "rule_id": "r.after_until",
                "decision": "deny",
                "hook_event": "PreToolUse",
                "latency_ms": 20.0,
            }),
        ])
        + "\n",
        encoding="utf-8",
    )
    jev_dir = tmp_path / "jev"
    (jev_dir / "guard").mkdir(parents=True)
    (jev_dir / "guard" / "2026-11-02.jsonl").write_text(
        json.dumps({
            "ts": "2026-11-02T12:00:00Z",
            "decision": "block",
            "latency_ms": 30.0,
        })
        + "\n",
        encoding="utf-8",
    )
    (jev_dir / "guard" / "2026-11-10.jsonl").write_text(
        json.dumps({
            "ts": "2026-11-10T12:00:00Z",
            "decision": "allow",
            "latency_ms": 40.0,
        })
        + "\n",
        encoding="utf-8",
    )

    def fake_ch(sql: str) -> str:
        if "AS first_ts" in sql:
            return _jsonl([
                {
                    "row_count": 10,
                    "first_ts": "2026-10-01T00:00:00Z",
                    "last_ts": "2026-11-06T00:00:00Z",
                }
            ])
        if "GROUP BY session_id" in sql:
            return _jsonl([
                {
                    "session_id": "sess-in",
                    "start_ts": "2026-11-01T09:55:00Z",
                    "end_ts": "2026-11-01T10:05:00Z",
                    "edited_files": [
                        str(repo_dir / "src" / "app.py"),
                        "~/Projects/work/demo-repo/src/../lib/util.py",
                        "~/Projects/work/other-repo/src/app.py",
                        "/etc/hosts",
                        "../escape.py",
                    ],
                },
                {
                    "session_id": "sess-outside",
                    "start_ts": "2026-11-01T09:55:00Z",
                    "end_ts": "2026-11-01T10:05:00Z",
                    "edited_files": ["~/Projects/work/demo-repo-extra/src/app.py"],
                },
            ])
        return _jsonl([
            {
                "session_id": "sess-in",
                "ts": "2026-11-01T12:00:00Z",
                "file_path": "~/Projects/work/demo-repo/src/app.py",
                "action_kind": "verify",
                "error_category": "test_or_lint",
                "outcome": "failed",
            },
            {
                "session_id": "sess-in",
                "ts": "2026-11-01T12:05:00Z",
                "file_path": str(repo_dir / "lib" / "util.py"),
                "action_kind": "mutate_edit",
                "error_category": "edit_mismatch",
                "outcome": "failed",
            },
            {
                "session_id": "sess-in",
                "ts": "2026-11-01T12:10:00Z",
                "file_path": "~/Projects/work/other-repo/src/app.py",
                "action_kind": "verify",
                "error_category": "test_or_lint",
                "outcome": "failed",
            },
        ])

    seen_windows: list[Any] = []

    def fake_git_extract(*_args: Any, **kwargs: Any) -> dict[str, Any]:
        seen_windows.extend(kwargs.get("session_windows", ()))
        return {
            "project_bucket": "demo-repo",
            "repo_path": str(repo_dir),
            "commit_count": 1,
            "cochange_edges": 0,
            "commits": [
                {
                    "project_bucket": "demo-repo",
                    "commit_sha": "c1",
                    "parent_sha": None,
                    "commit_ts": "2026-11-01T10:00:00Z",
                    "commit_kind": "regular",
                    "is_revert": False,
                    "is_fixup": False,
                    "session_id": "sess-in",
                    "commit_author_mode": "agent_matched",
                    "files_changed": 2,
                    "touched_files": ["src/app.py", "lib/util.py"],
                    "file_churn": {"src/app.py": 5, "lib/util.py": 3},
                    "lines_added": 8,
                    "lines_removed": 0,
                    "comments_added": {},
                    "comments_removed": {},
                    "forgotten_siblings": [],
                }
            ],
            "symbol_deltas": [
                {
                    "project_bucket": "demo-repo",
                    "commit_sha": "c1",
                    "commit_ts": "2026-11-01T10:00:00Z",
                    "file_path": "src/app.py",
                    "language": "python",
                    "is_test_file": False,
                    "qualified_name": "run",
                    "change_type": "created",
                    "after_sloc": 5,
                    "after_cognitive": 1,
                    "delta_sloc": 5,
                    "delta_cognitive": 1,
                    "session_id": "sess-in",
                    "commit_author_mode": "agent_matched",
                },
                {
                    "project_bucket": "demo-repo",
                    "commit_sha": "c1",
                    "commit_ts": "2026-11-01T10:00:00Z",
                    "file_path": "lib/util.py",
                    "language": "python",
                    "is_test_file": False,
                    "qualified_name": "helper",
                    "change_type": "created",
                    "after_sloc": 3,
                    "after_cognitive": 0,
                    "delta_sloc": 3,
                    "delta_cognitive": 0,
                    "session_id": "sess-in",
                    "commit_author_mode": "agent_matched",
                },
            ],
            "test_deltas": [],
        }

    out = study.extract(
        repo_dir,
        bucket="demo-repo",
        since="2026-11-01T00:00:00Z",
        until="2026-11-05T23:59:59Z",
        run=fake_ch,
        agent_rails_logs=(rails_log,),
        jev_audit_dir=jev_dir,
        deps=study.ExtractDeps(
            git_extractor=fake_git_extract,
            ae18_extractor=lambda *_a, **_kw: ((), ()),
            home_dir=fake_home,
            now_fn=lambda: 1793923200.0,
        ),
    )
    assert out["session_windows_matched"] == 1
    assert seen_windows[0]["edited_files"] == ["src/app.py", "lib/util.py"]

    rec_by_file = {r["file_path"]: r for r in out["fault_linkage"]["records"]}
    assert rec_by_file["src/app.py"]["windows"]["24h"]["verify_failures"] == 1
    assert rec_by_file["lib/util.py"]["windows"]["24h"]["tool_failures"] == 1

    rails_bridge = out["bridges"]["agent_rails"]
    assert rails_bridge["event_count"] == 1
    assert [ev["rule_id"] for ev in rails_bridge["events"]] == ["r.keep"]
    assert rails_bridge["summary"]["by_decision"] == {"block": 1}

    jev_bridge = out["bridges"]["jev_guard"]
    assert jev_bridge["project_bucket"] == "unattributed"
    assert jev_bridge["event_count"] == 1
    assert jev_bridge["events"][0]["project_bucket"] == "unattributed"

    # In theme_packets, scoped rails events attach to demo-repo and jev_guard goes to unattributed
    themed = study.theme_packets(
        lambda _sql: "",
        theme_ids=("TH-10",),
        extract_data=out,
    )
    assert set(themed["packets"]) == {"demo-repo", "unattributed"}
    demo_hooks = {
        row["hook_source"]
        for row in themed["packets"]["demo-repo"][0]["deterministic_tables"][
            "hook_trigger_and_latency"
        ]
    }
    unattr_hooks = {
        row["hook_source"]
        for row in themed["packets"]["unattributed"][0]["deterministic_tables"][
            "hook_trigger_and_latency"
        ]
    }
    assert demo_hooks == {"agent_rails:r.keep"}
    assert unattr_hooks == {"jev_guard:guard"}


def test_drift_stop_hook_sql_reads_latency_ms_and_excludes_automated_test_sessions() -> None:
    seen_sql: list[str] = []

    def run(sql: str) -> str:
        seen_sql.append(sql)
        if "hook_rows" in sql:
            return _jsonl([
                *[{"window": "baseline", "latency_ms": 20.0 + i} for i in range(5)],
                *[{"window": "recent", "latency_ms": 180.0 + i * 2.0} for i in range(5)],
            ])
        return ""

    res = diagnose.drift(run, harness="claude-code", baseline_days=30, recent_days=7)
    hook_sql = next(q for q in seen_sql if "hook_rows" in q)
    assert "event_type = 'turn_stop'" in hook_sql
    assert "attrs_number['latency_ms']" in hook_sql
    assert "NOT match(session_id," in hook_sql
    assert res["stop_hook_side_channel"]["status"] == "ok"
    assert res["stop_hook_side_channel"]["shifted"] is True
    assert res["stop_hook_side_channel"]["may_confound_model_latency"] is True


def test_theme_sidecar_judges_sql_joins_on_session_id_only_and_surfaces_failure_caveat() -> None:
    captured_sql: list[str] = []

    def failing_judges_run(sql: str) -> str:
        captured_sql.append(sql)
        if "FROM introspection.sidecar_judges" in sql:
            raise facts.FactsError("Unknown identifier 'sb.harness'")
        if "FROM introspection.task_diagnostics_snapshot" in sql:
            return _jsonl(_sample_theme_tasks("acme-app", count=4))
        return ""

    res = study.theme_packets(
        failing_judges_run,
        bucket="acme-app",
        theme_ids=("TH-01", "TH-12"),
    )
    judge_sql = next(q for q in captured_sql if "FROM introspection.sidecar_judges" in q)
    assert "ON sb.session_id = sj.session_id" in judge_sql
    assert "sb.harness" not in judge_sql

    by_id = {p["theme_id"]: p for p in res["packets"]["acme-app"]}
    th12_caveats = by_id["TH-12"]["data_caveats"]
    assert any(c["code"] == "sidecar_judges_unavailable" for c in th12_caveats)
    assert any(c["code"] == "sidecar_judges_unavailable" for c in by_id["TH-01"]["data_caveats"])


def test_extract_validates_until_iso_and_th08_excludes_incomplete_windows(tmp_path: Path) -> None:
    repo_dir = tmp_path / "cutoff-repo"
    repo_dir.mkdir()

    with pytest.raises(ValueError, match="ISO-8601"):
        study.extract(repo_dir, until="2 weeks ago")

    def fake_git_extract(*_a: Any, **_kw: Any) -> dict[str, Any]:
        return {
            "project_bucket": "cutoff-repo",
            "repo_path": str(repo_dir),
            "commit_count": 3,
            "cochange_edges": 0,
            "commits": [
                {
                    "project_bucket": "cutoff-repo",
                    "commit_sha": "c_old",
                    "parent_sha": None,
                    "commit_ts": "2026-10-01T10:00:00Z",
                    "commit_kind": "regular",
                    "is_revert": False,
                    "is_fixup": False,
                    "session_id": "s1",
                    "commit_author_mode": "agent_matched",
                    "files_changed": 1,
                    "touched_files": ["app.py"],
                    "file_churn": {"app.py": 10},
                    "lines_added": 10,
                    "lines_removed": 0,
                    "comments_added": {},
                    "comments_removed": {},
                    "forgotten_siblings": [],
                },
                {
                    "project_bucket": "cutoff-repo",
                    "commit_sha": "c_fix",
                    "parent_sha": "c_old",
                    "commit_ts": "2026-10-03T10:00:00Z",
                    "commit_kind": "fixup",
                    "is_revert": False,
                    "is_fixup": True,
                    "session_id": "s2",
                    "commit_author_mode": "agent_matched",
                    "files_changed": 1,
                    "touched_files": ["app.py"],
                    "file_churn": {"app.py": 4},
                    "lines_added": 2,
                    "lines_removed": 2,
                    "comments_added": {},
                    "comments_removed": {},
                    "forgotten_siblings": [],
                },
                {
                    "project_bucket": "cutoff-repo",
                    "commit_sha": "c_recent",
                    "parent_sha": "c_fix",
                    "commit_ts": "2026-11-04T10:00:00Z",
                    "commit_kind": "regular",
                    "is_revert": False,
                    "is_fixup": False,
                    "session_id": "s3",
                    "commit_author_mode": "agent_matched",
                    "files_changed": 1,
                    "touched_files": ["app.py"],
                    "file_churn": {"app.py": 5},
                    "lines_added": 5,
                    "lines_removed": 0,
                    "comments_added": {},
                    "comments_removed": {},
                    "forgotten_siblings": [],
                },
            ],
            "symbol_deltas": [
                {
                    "project_bucket": "cutoff-repo",
                    "commit_sha": "c_old",
                    "commit_ts": "2026-10-01T10:00:00Z",
                    "file_path": "app.py",
                    "language": "python",
                    "is_test_file": False,
                    "qualified_name": "run",
                    "change_type": "created",
                    "after_sloc": 10,
                    "after_cognitive": 2,
                    "delta_sloc": 10,
                    "delta_cognitive": 2,
                    "session_id": "s1",
                    "commit_author_mode": "agent_matched",
                },
                {
                    "project_bucket": "cutoff-repo",
                    "commit_sha": "c_recent",
                    "commit_ts": "2026-11-04T10:00:00Z",
                    "file_path": "app.py",
                    "language": "python",
                    "is_test_file": False,
                    "qualified_name": "run",
                    "change_type": "modified",
                    "after_sloc": 15,
                    "after_cognitive": 3,
                    "delta_sloc": 5,
                    "delta_cognitive": 1,
                    "session_id": "s3",
                    "commit_author_mode": "agent_matched",
                },
            ],
            "test_deltas": [],
        }

    deps = study.ExtractDeps(
        git_extractor=fake_git_extract,
        ae18_extractor=lambda *_a, **_kw: ((), ()),
        now_fn=lambda: 1793923200.0,  # 2026-11-06T00:00:00Z
    )
    out_with_until = study.extract(
        repo_dir,
        bucket="cutoff-repo",
        until="2026-11-05T12:00:00Z",
        deps=deps,
    )
    assert out_with_until["fault_linkage"]["observation_cutoff"] == "2026-11-05T12:00:00Z"
    assert out_with_until["fault_linkage"]["summary"]["observation_cutoff"] == (
        "2026-11-05T12:00:00Z"
    )
    summary_7d = out_with_until["fault_linkage"]["summary"]["overall"]["windows"]["7d"]
    assert summary_7d["eligible_entities"] == 1
    assert summary_7d["excluded_incomplete_window"] == 1
    assert summary_7d["any_fault_rate"] is None
    assert summary_7d["revert_or_fixup_rate"] == pytest.approx(1.0)

    out_default_cutoff = study.extract(repo_dir, bucket="cutoff-repo", deps=deps)
    assert out_default_cutoff["fault_linkage"]["observation_cutoff"] == "2026-11-06T00:00:00Z"

    themed = study.theme_packets(
        lambda _sql: "",
        bucket="cutoff-repo",
        theme_ids=("TH-08",),
        extract_data=out_with_until,
    )
    th08 = themed["packets"]["cutoff-repo"][0]
    flt = th08["deterministic_tables"]["fault_linkage_and_ratcheting"]
    assert flt["observation_cutoff"] == "2026-11-05T12:00:00Z"
    assert flt["eligible_7d_entities"] == 1
    assert flt["excluded_7d_commits"] == 1
    assert flt["fault_7d_count"] == 1
    assert flt["fault_evidence"] == "git_only"
    assert flt["fault_7d_rate"] is None
    assert flt["eligible_30d_entities"] == 1
    assert flt["excluded_30d_commits"] == 1
    assert any(c["code"] == "ae16_incomplete_windows" for c in th08["data_caveats"])


def test_extract_to_themes_preserves_per_test_zero_assertion_count_in_th01(tmp_path: Path) -> None:
    repo_dir = tmp_path / "tests-repo"
    repo_dir.mkdir()

    def fake_git_extract(*_a: Any, **_kw: Any) -> dict[str, Any]:
        return {
            "project_bucket": "tests-repo",
            "repo_path": str(repo_dir),
            "commit_count": 1,
            "cochange_edges": 0,
            "commits": [],
            "symbol_deltas": [],
            "test_deltas": [
                {
                    "commit_sha": "t1",
                    "file_path": "tests/test_alpha.py",
                    "language": "python",
                    "delta_assertion_count": 4,
                    "delta_skip_xfail_count": 0,
                    "delta_mock_count": 0,
                    "after": {
                        "test_count": 4,
                        "assertion_count": 4,
                        "zero_assertion_tests": 2,
                        "mock_to_assertion_ratio": 0.25,
                        "in_test_control_flow": 1,
                        "sleep_wait_markers": 0,
                    },
                },
                {
                    "commit_sha": "t1",
                    "file_path": "tests/test_beta.py",
                    "language": "python",
                    "delta_assertion_count": 1,
                    "delta_skip_xfail_count": 0,
                    "delta_mock_count": 0,
                    "after": {
                        "test_count": 2,
                        "assertion_count": 1,
                        "zero_assertion_tests": 1,
                        "mock_to_assertion_ratio": 0.0,
                        "in_test_control_flow": 0,
                        "sleep_wait_markers": 0,
                    },
                },
            ],
        }

    extracted = study.extract(
        repo_dir,
        bucket="tests-repo",
        until="2026-11-10T00:00:00Z",
        deps=study.ExtractDeps(
            git_extractor=fake_git_extract,
            ae18_extractor=lambda *_a, **_kw: ((), ()),
        ),
    )
    themed = study.theme_packets(
        lambda _sql: "",
        bucket="tests-repo",
        theme_ids=("TH-01",),
        extract_data=extracted,
    )
    th01 = themed["packets"]["tests-repo"][0]
    ast_quality = th01["deterministic_tables"]["test_ast_quality"]
    assert ast_quality["test_files_analyzed"] == 2
    assert ast_quality["zero_assertion_tests"] == 3


def test_drift_multivariate_reports_truncation_and_missing_recent_window() -> None:
    def row(window: str, idx: int, *, model: str, window_total: int) -> dict[str, Any]:
        return {
            "harness": "claude-code",
            "model": model,
            "effort": "high",
            "service_tier": "standard",
            "window": window,
            "window_total": window_total,
            "duration_seconds": 40.0 + (idx % 3) * 2.0,
            "model_steps": 5 + (idx % 2),
            "tool_calls": 10 + (idx % 4),
            "failed_tool_calls": idx % 2,
            "reasoning_per_step": 400.0 + (idx % 3) * 15.0,
            "min_cache_rate": 0.88 - (idx % 2) * 0.02,
            "peak_input_tokens": 35_000.0 + idx * 400.0,
            "cost_usd": 0.25 + (idx % 3) * 0.02,
        }

    mv_rows = [
        *(row("baseline", i, model="capped", window_total=80_000) for i in range(15)),
        *(row("recent", i, model="capped", window_total=6) for i in range(6)),
        *(row("baseline", i, model="stale", window_total=15) for i in range(15)),
    ]

    def run(sql: str) -> str:
        return _jsonl(mv_rows) if "window_total" in sql and "is_structural_clean = 1" in sql else ""

    by_model = {
        entry["model"]: entry
        for entry in diagnose.drift(run, baseline_days=60, recent_days=14)["multivariate_drift"]
    }
    capped = by_model["capped"]
    assert capped["baseline_total"] == 80_000
    assert capped["observed_total"] == 6
    assert capped["truncated"] is True
    assert capped["status"] == "ok"

    stale = by_model["stale"]
    assert stale["observed_n"] == 0
    assert stale["truncated"] is False
    assert stale["status"] == "insufficient_observations"
    assert stale["triggered"] is False


def test_extract_attributes_targetless_failures_and_user_corrections_to_edited_files(
    tmp_path: Path,
) -> None:
    repo_dir = tmp_path / "targetless-repo"
    repo_dir.mkdir()
    captured_sql: list[str] = []

    def fake_ch(sql: str) -> str:
        captured_sql.append(sql)
        if "AS first_ts" in sql:
            return _jsonl([
                {
                    "row_count": 10,
                    "first_ts": "2026-10-01T00:00:00Z",
                    "last_ts": "2026-11-10T00:00:00Z",
                }
            ])
        if "GROUP BY session_id" in sql:
            return _jsonl([
                {
                    "session_id": "sess-edit",
                    "start_ts": "2026-11-01T09:55:00Z",
                    "end_ts": "2026-11-01T10:30:00Z",
                    "edited_files": ["src/app.py", "src/util.py"],
                },
                {
                    "session_id": "sess-no-edits",
                    "start_ts": "2026-11-01T11:00:00Z",
                    "end_ts": "2026-11-01T11:05:00Z",
                    "edited_files": [],
                },
            ])
        if "FROM introspection.tool_calls_snapshot" in sql:
            return _jsonl([
                {
                    "session_id": "sess-edit",
                    "call_id": "call-1",
                    "ts": "2026-11-01T12:00:00Z",
                    "file_path": "",
                    "action_kind": "verify",
                    "error_category": "test_or_lint",
                    "outcome": "failed",
                },
                {
                    "session_id": "sess-edit",
                    "call_id": "call-1",
                    "ts": "2026-11-01T12:00:00Z",
                    "file_path": "",
                    "action_kind": "verify",
                    "error_category": "test_or_lint",
                    "outcome": "failed",
                },
                {
                    "session_id": "sess-edit",
                    "call_id": "call-2",
                    "ts": "2026-11-01T12:00:00Z",
                    "file_path": "",
                    "action_kind": "verify",
                    "error_category": "test_or_lint",
                    "outcome": "failed",
                },
                {
                    "session_id": "sess-no-edits",
                    "ts": "2026-11-01T12:15:00Z",
                    "file_path": "",
                    "action_kind": "verify",
                    "error_category": "test_or_lint",
                    "outcome": "failed",
                },
            ])
        if "FROM introspection.task_diagnostics_snapshot" in sql:
            return _jsonl([
                {
                    "session_id": "sess-edit",
                    "start_ts": "2026-11-01T11:30:00Z",
                    "end_ts": "2026-11-01T12:30:00Z",
                    "harness": "claude-code",
                    "model": "claude-opus-4-6",
                    "effort": "high",
                    "compactions": 0,
                    "corrected_next": 1,
                },
                {
                    "session_id": "sess-edit",
                    "start_ts": "2026-11-01T11:30:00Z",
                    "end_ts": "2026-11-01T12:30:00Z",
                    "harness": "claude-code",
                    "model": "claude-opus-4-6",
                    "effort": "high",
                    "compactions": 0,
                    "corrected_next": True,
                },
                {
                    "session_id": "sess-edit",
                    "start_ts": "2026-11-01T13:00:00Z",
                    "end_ts": "",
                    "harness": "claude-code",
                    "model": "claude-opus-4-6",
                    "effort": "high",
                    "compactions": 0,
                    "corrected_next": 1,
                },
                {
                    "session_id": "sess-edit",
                    "start_ts": "2026-11-01T14:00:00Z",
                    "end_ts": "2026-11-01T14:05:00Z",
                    "harness": "claude-code",
                    "model": "claude-opus-4-6",
                    "effort": "high",
                    "compactions": 0,
                    "corrected_next": 0,
                },
                {
                    "session_id": "sess-no-edits",
                    "start_ts": "2026-11-01T12:40:00Z",
                    "end_ts": "2026-11-01T12:45:00Z",
                    "harness": "claude-code",
                    "model": "claude-opus-4-6",
                    "effort": "high",
                    "compactions": 0,
                    "corrected_next": 1,
                },
            ])
        return ""

    def fake_git_extract(*_a: Any, **_kw: Any) -> dict[str, Any]:
        return {
            "project_bucket": "targetless-repo",
            "repo_path": str(repo_dir),
            "commit_count": 1,
            "cochange_edges": 0,
            "commits": [
                {
                    "project_bucket": "targetless-repo",
                    "commit_sha": "c1",
                    "parent_sha": None,
                    "commit_ts": "2026-11-01T10:00:00Z",
                    "commit_kind": "regular",
                    "is_revert": False,
                    "is_fixup": False,
                    "session_id": "sess-edit",
                    "commit_author_mode": "agent_matched",
                    "files_changed": 2,
                    "touched_files": ["src/app.py", "src/util.py"],
                    "file_churn": {"src/app.py": 5, "src/util.py": 3},
                    "lines_added": 8,
                    "lines_removed": 0,
                    "comments_added": {},
                    "comments_removed": {},
                    "forgotten_siblings": [],
                }
            ],
            "symbol_deltas": [
                {
                    "project_bucket": "targetless-repo",
                    "commit_sha": "c1",
                    "commit_ts": "2026-11-01T10:00:00Z",
                    "file_path": "src/app.py",
                    "language": "python",
                    "is_test_file": False,
                    "qualified_name": "run",
                    "change_type": "created",
                    "after_sloc": 5,
                    "after_cognitive": 1,
                    "delta_sloc": 5,
                    "delta_cognitive": 1,
                    "session_id": "sess-edit",
                    "commit_author_mode": "agent_matched",
                },
                {
                    "project_bucket": "targetless-repo",
                    "commit_sha": "c1",
                    "commit_ts": "2026-11-01T10:00:00Z",
                    "file_path": "src/util.py",
                    "language": "python",
                    "is_test_file": False,
                    "qualified_name": "helper",
                    "change_type": "created",
                    "after_sloc": 3,
                    "after_cognitive": 1,
                    "delta_sloc": 3,
                    "delta_cognitive": 1,
                    "session_id": "sess-edit",
                    "commit_author_mode": "agent_matched",
                },
            ],
            "test_deltas": [],
        }

    out = study.extract(
        repo_dir,
        bucket="targetless-repo",
        since="2026-11-01T00:00:00Z",
        until="2026-11-10T00:00:00Z",
        run=fake_ch,
        deps=study.ExtractDeps(
            git_extractor=fake_git_extract,
            ae18_extractor=lambda *_a, **_kw: ((), ()),
            now_fn=lambda: 1794268800.0,
        ),
    )
    failure_sql = captured_sql[1]
    assert "LEFT ARRAY JOIN targets AS target" in failure_sql
    assert "target != ''" not in failure_sql
    task_sql = captured_sql[2]
    assert "AS end_ts" in task_sql
    assert "corrected_next" in task_sql

    rec_by_file = {r["file_path"]: r for r in out["fault_linkage"]["records"]}
    for path in ("src/app.py", "src/util.py"):
        win24 = rec_by_file[path]["windows"]["24h"]
        assert win24["verify_failures"] == 2
        # Duplicate corrected task at 12:30Z deduplicates to 1 + fallback start_ts 13:00Z = 2.
        assert win24["user_corrections"] == 2

    caveat = next(c for c in out["caveats"] if c["code"] == "unattributed_targetless_failures")
    assert "1 targetless failed tool call(s)" in caveat["message"]


def test_theme_test_snapshots_use_latest_revision_and_drop_deleted_files() -> None:
    from agent_introspection.diagnosis import theme_runner

    def delta(path: str, ts: str, zero: int | None) -> dict[str, Any]:
        after = None if zero is None else {"test_count": 2, "zero_assertion_tests": zero}
        return {"file_path": path, "commit_ts": ts, "language": "python", "after": after}

    snapshots = theme_runner._ast_snapshots_from_extract({
        "git": {
            "test_deltas": [
                delta("tests/test_fixed.py", "2026-11-03T10:00:00Z", 0),
                delta("tests/test_gone.py", "2026-11-02T10:00:00Z", None),
                delta("tests/test_fixed.py", "2026-11-01T10:00:00Z", 2),
                delta("tests/test_gone.py", "2026-11-01T09:00:00Z", 1),
            ]
        }
    })
    assert [(s["file_path"], s["zero_assertion_tests"]) for s in snapshots] == [
        ("tests/test_fixed.py", 0)
    ]


def test_theme_sidecar_judges_sql_applies_harness_dates_bucket_and_hygiene_filters() -> None:
    from agent_introspection.diagnosis import theme_runner

    default_spec = theme_runner._ThemeFilterSpec(days=30, database="introspection")
    default_sql = theme_runner._theme_sidecar_judges_sql(default_spec, "")
    assert "sj.ts >= now() - INTERVAL 30 DAY" in default_sql
    assert "sj.harness IN (SELECT harness FROM introspection.harnesses WHERE enabled = 1)" in (
        default_sql
    )
    assert "NOT match(sj.session_id," in default_sql
    assert "(sj.harness, sj.session_id) NOT IN (" in default_sql
    assert "task_diagnostics_snapshot" not in default_sql

    codex_hygiene_spec = theme_runner._ThemeFilterSpec(
        days=90,
        database="custom_db",
        harness="codex",
        since="2026-10-01T00:00:00Z",
        until="2026-11-01T00:00:00Z",
        hygiene="structural_clean",
    )
    scoped_sql = theme_runner._theme_sidecar_judges_sql(codex_hygiene_spec, "acme-app")
    assert "sj.harness IN ('codex-app-server', 'codex_cli_rs', 'codex_exec')" in scoped_sql
    assert "sj.ts >= parseDateTime64BestEffort('2026-10-01T00:00:00Z', 6, 'UTC')" in scoped_sql
    assert "sj.ts <= parseDateTime64BestEffort('2026-11-01T00:00:00Z', 6, 'UTC')" in scoped_sql
    assert "= 'acme-app'" in scoped_sql
    assert "(sj.harness, sj.session_id) IN (SELECT DISTINCT harness, session_id" in scoped_sql
    assert "FROM custom_db.task_diagnostics_snapshot" in scoped_sql
    assert "is_structural_clean = 1" in scoped_sql
    assert "project_bucket = 'acme-app'" in scoped_sql

    single_harness_spec = theme_runner._ThemeFilterSpec(
        days=14,
        harness="oh-my-pi",
        hygiene="clean_only",
    )
    clean_sql = theme_runner._theme_sidecar_judges_sql(single_harness_spec, "")
    assert "sj.harness = 'oh-my-pi'" in clean_sql
    assert "is_clean_interactive = 1" in clean_sql

    captured: list[str] = []

    def capture_run(sql: str) -> str:
        captured.append(sql)
        return ""

    study.theme_packets(
        capture_run,
        bucket="acme-app",
        theme_ids=("TH-12",),
        harness="codex",
        hygiene="clean_only",
    )
    judge_sql = next(q for q in captured if "FROM introspection.sidecar_judges" in q)
    assert "sj.harness IN ('codex-app-server', 'codex_cli_rs', 'codex_exec')" in judge_sql
    assert "is_clean_interactive = 1" in judge_sql

    captured.clear()
    study.theme_packets(capture_run, bucket="acme-app", theme_ids=("TH-03",), hygiene="clean_only")
    tool_sqls = [q for q in captured if "FROM introspection.tool_calls_snapshot\nWHERE" in q]
    assert len(tool_sqls) == 2
    for tool_sql in tool_sqls:
        assert "(harness, task_id) IN (SELECT DISTINCT harness, task_id" in tool_sql
        assert "is_clean_interactive = 1" in tool_sql

    with pytest.raises(ValueError, match="unknown hygiene mode"):
        study.theme_packets(capture_run, theme_ids=("TH-12",), hygiene="bogus")


def test_extract_default_bucket_matches_telemetry_bucket_for_worktree(tmp_path: Path) -> None:
    repo_dir = tmp_path / "Projects" / "tools" / "agent-introspection-worktrees" / "feat-x"
    repo_dir.mkdir(parents=True)
    captured_sql: list[str] = []
    git_buckets: list[str] = []

    def fake_ch(sql: str) -> str:
        captured_sql.append(sql)
        return ""

    def fake_git_extract(repo_path: Path, project_bucket: str, **_kw: Any) -> dict[str, Any]:
        assert repo_path == repo_dir.resolve()
        git_buckets.append(project_bucket)
        return {
            "project_bucket": project_bucket,
            "commit_count": 0,
            "cochange_edges": 0,
            "commits": [],
            "symbol_deltas": [],
            "test_deltas": [],
        }

    out = study.extract(
        repo_dir,
        until="2026-11-10T00:00:00Z",
        run=fake_ch,
        deps=study.ExtractDeps(
            git_extractor=fake_git_extract,
            ae18_extractor=lambda *_a, **_kw: ((), ()),
            home_dir=tmp_path,
        ),
    )
    assert out["project_bucket"] == "agent-introspection"
    assert git_buckets == ["agent-introspection"]
    assert any("'agent-introspection'" in sql for sql in captured_sql)
    assert not any("'feat-x'" in sql for sql in captured_sql)


def test_theme_packets_exclude_spawned_codex_child_tasks_from_root_only_themes() -> None:
    task_rows = [
        {
            "harness": "codex-app-server",
            "session_id": session_id,
            "task_id": f"t-{session_id}",
            "start_ts": "2026-11-10 10:00:00",
            "project_bucket": "acme-app",
            "model": "gpt-5",
            "errored": errored,
            "is_subagent": is_subagent,
        }
        for session_id, errored, is_subagent in (("thread-root", 0, 0), ("thread-child", 1, 1))
    ]
    seen_sql: list[str] = []

    def fake_run(sql: str) -> str:
        seen_sql.append(sql)
        if "FROM introspection.task_diagnostics_snapshot" in sql and "LIMIT" in sql:
            return _jsonl([dict(row) for row in task_rows])
        return ""

    out = study.theme_packets(fake_run, theme_ids=("TH-04",))
    th04 = out["packets"]["acme-app"][0]["deterministic_tables"]
    assert th04["root_only_filter"] == {"root_tasks": 1, "excluded_subagent_rows": 1}
    assert th04["stratum_breakdown"][0]["tasks"] == 1
    assert th04["stratum_breakdown"][0]["errored_rate"] == pytest.approx(0.0)
    assert any("is_subagent" in q for q in seen_sql if "task_diagnostics_snapshot" in q)
    assert not any("FROM introspection.logs" in q for q in seen_sql)


def test_theme_packets_anchor_trend_windows_to_until_when_as_of_omitted() -> None:
    out = study.theme_packets(
        _theme_fake_run("acme-app"),
        theme_ids=("TH-01",),
        since="2026-10-01T00:00:00Z",
        until="2026-11-24T23:30:00-02:00",
    )
    assert out["windows"]["as_of"] == "2026-11-25"


def test_diagnose_themes_cli_forwards_harness_hygiene_as_of_and_repeatable_extract_json(
    tmp_path: Path,
) -> None:
    ext_a = tmp_path / "ext_a.json"
    ext_b = tmp_path / "ext_b.json"
    ext_a.write_text(
        json.dumps({
            "project_bucket": "repo-a",
            "window": {"since": "2026-10-01T00:00:00Z", "until": "2026-11-01T00:00:00Z"},
            "ae18": {"latest_baseline": {"gates": {"agents_md": True}}, "changepoints": []},
        }),
        encoding="utf-8",
    )
    ext_b.write_text(
        json.dumps({
            "project_bucket": "repo-b",
            "window": {"since": "2026-10-01T00:00:00Z", "until": "2026-11-01T00:00:00Z"},
            "ae18": {"latest_baseline": {"gates": {"agents_md": False}}, "changepoints": []},
        }),
        encoding="utf-8",
    )

    seen_sql: list[str] = []

    def capture_run(sql: str) -> str:
        seen_sql.append(sql)
        return ""

    parser = _cli_parser(tmp_path, capture_run)
    out_path = tmp_path / "themes-multi.json"
    args = parser.parse_args([
        "diagnose",
        "themes",
        "--harness",
        "codex",
        "--hygiene",
        "clean_interactive",
        "--as-of",
        "2026-11-01",
        "--extract-json",
        str(ext_a),
        "--extract-json",
        str(ext_b),
        "--theme",
        "TH-02",
        "--output",
        str(out_path),
    ])
    summary_out = diagnose_command(args)
    assert summary_out == {
        "output": str(out_path),
        "schema_version": themes.THEME_PACKET_SCHEMA_VERSION,
        "bucket_count": 2,
        "buckets": ["repo-a", "repo-b"],
        "packet_count": 2,
        "jev_enabled": False,
        "windows": {
            "recent_days": 14,
            "prior_days": 42,
            "window_mode": "calendar",
            "as_of": "2026-11-01",
        },
    }
    assert out_path.exists()
    written = json.loads(out_path.read_text(encoding="utf-8"))
    assert written["filters"]["harness"] == "codex"
    assert written["filters"]["hygiene"] == "clean_interactive"
    assert written["windows"]["as_of"] == "2026-11-01"
    assert sorted(written["packets"]) == ["repo-a", "repo-b"]
    assert (
        written["packets"]["repo-a"][0]["deterministic_tables"]["governance_footprint"][
            "has_agents_md"
        ]
        is True
    )
    assert (
        written["packets"]["repo-b"][0]["deterministic_tables"]["governance_footprint"][
            "has_agents_md"
        ]
        is False
    )
    assert any("is_clean_interactive = 1" in q for q in seen_sql)
    assert any("codex-app-server" in q for q in seen_sql)

    with pytest.raises(SystemExit) as raised:
        parser.parse_args(["diagnose", "themes", "--hygiene", "bogus"])
    assert raised.value.code == 2

    bad_as_of = parser.parse_args(["diagnose", "themes", "--as-of", "not-a-date"])
    with pytest.raises(ValueError, match="--as-of"):
        diagnose_command(bad_as_of)


def test_drift_promotes_triggered_pca_q_mewma_into_model_status() -> None:
    strata_rows = [
        _stratum("claude-opus-4-6", "claude-code", "baseline", tasks=30, corrected_n=3),
        _stratum("claude-opus-4-6", "claude-code", "recent", tasks=30, corrected_n=3),
    ]
    mv_rows = _shifted_mv_rows()

    def run(sql: str) -> str:
        if "window_total" in sql:
            return _jsonl(mv_rows)
        if "AS task_type," in sql:
            return _jsonl(strata_rows)
        return ""

    res = diagnose.drift(run, baseline_days=60, recent_days=14)
    assert len(res["alerts"]) == 1
    model_entry = res["models"][0]
    assert model_entry["status"] == "multivariate_drift"
    assert any(sig["detector"] == "pca_q_mewma" for sig in model_entry["triggered_signals"])


def test_diagnose_summary_and_drift_expand_codex_group_and_align_clean_cohort() -> None:
    seen_summary: list[str] = []

    def record_summary(sql: str) -> str:
        seen_summary.append(sql)
        return ""

    diagnose.summary(record_summary, days=30, harness="codex")
    codex_in = "harness IN ('codex-app-server', 'codex_cli_rs', 'codex_exec')"
    assert all(codex_in in q for q in seen_summary)
    seen_r = [q for q in seen_summary if "daily_anchor_rollups" in q and "BY r.harness" not in q]
    task_sqls = [q for q in seen_summary if "task_diagnostics_snapshot" in q]
    assert seen_r
    assert task_sqls
    assert all("is_clean_interactive = 1" in q for q in seen_r)
    assert all("is_clean_interactive = 1" in q for q in task_sqls)

    seen_drift: list[str] = []

    def record_drift(sql: str) -> str:
        seen_drift.append(sql)
        return ""

    diagnose.drift(record_drift, harness="codex")
    assert all(codex_in in q for q in seen_drift)
    drift_task_sqls = [q for q in seen_drift if "task_diagnostics_snapshot" in q]
    assert all("is_clean_interactive = 1" in q for q in drift_task_sqls)


def test_diagnose_themes_cli_normalizes_active_window_mode(tmp_path: Path) -> None:
    parser = _cli_parser(tmp_path, lambda _sql: "")
    args = parser.parse_args([
        "diagnose",
        "themes",
        "--bucket",
        "acme-app",
        "--theme",
        "TH-04",
        "--window-mode",
        "active",
    ])
    result = diagnose_command(args)
    assert result["windows"]["window_mode"] == "active_days"


def test_summary_defaults_as_of_to_today_so_stale_buckets_do_not_compare_old_windows() -> None:
    import datetime as dt

    # Bucket last active 30 days ago (well outside the recent 14-day window ending today).
    stale_end = dt.datetime.now(dt.UTC).date() - dt.timedelta(days=30)
    stale_start = stale_end - dt.timedelta(days=39)
    stale_daily = [
        {
            "day": (stale_start + dt.timedelta(days=idx)).isoformat(),
            "project_bucket": "stale-repo",
            "bucket_class": "code_repo",
            "tasks": 3,
            "tool_calls": 20,
            "failed_tool_calls": 8 if idx >= 26 else 1,
        }
        for idx in range(40)
    ]

    def run(sql: str) -> str:
        if "GROUP BY project_bucket, bucket_class, date" in sql:
            return _jsonl(stale_daily)
        return ""

    default_out = diagnose.summary(run, days=60)
    assert default_out["bucket_trends"][0]["trend_state"] == "insufficient_history"

    anchored_out = diagnose.summary(run, days=60, as_of=stale_end)
    assert anchored_out["bucket_trends"][0]["trend_state"] == "worsening_emerging"


def test_cli_bucket_class_categories_and_include_unattributed(tmp_path: Path) -> None:
    seen: list[str] = []

    def capture(sql: str) -> str:
        seen.append(sql)
        return ""

    parser = _cli_parser(tmp_path, capture)

    summary_args = parser.parse_args([
        "diagnose",
        "summary",
        "--bucket-class",
        "prose_generation",
        "--include-unattributed",
    ])
    summary_res = diagnose_command(summary_args)
    assert summary_res["filters"]["bucket_class"] == "prose_generation"
    assert summary_res["filters"]["include_unattributed"] is True
    assert any(
        "bucket_class IN ('docs_planning', 'personal_chat', 'system_memory', 'unattributed')" in q
        for q in seen
    )

    seen.clear()
    drift_args = parser.parse_args([
        "diagnose",
        "drift",
        "--bucket-class",
        "all",
    ])
    drift_res = diagnose_command(drift_args)
    assert drift_res["filters"]["bucket_class"] == "all"
    assert drift_res["filters"]["include_unattributed"] is False
    assert any("bucket_class IN (" in q and "'unattributed'" not in q for q in seen)

    seen.clear()
    themes_args = parser.parse_args([
        "diagnose",
        "themes",
        "--bucket-class",
        "sandbox_automation",
        "--days",
        "30",
        "--theme",
        "TH-04",
    ])
    themes_res = diagnose_command(themes_args)
    assert themes_res["filters"]["bucket_class"] == "sandbox_automation"
    assert any(
        "bucket_class IN ('eval_sandbox', 'scratch_tmp', 'automated_bot')" in q for q in seen
    )


def test_summary_deduplicates_sessions_via_session_ids_with_legacy_fallback() -> None:
    seen: list[str] = []

    def capture(sql: str) -> str:
        seen.append(sql)
        return ""

    diagnose.summary(capture, days=30)
    rollup_sqls = [q for q in seen if "daily_anchor_rollups" in q and "AS sessions" in q]
    assert len(rollup_sqls) == 3
    for query in rollup_sqls:
        assert "uniqExactArray(" in query
        assert "session_ids)" in query
        assert "sumIf(" in query
        assert "empty(" in query
        assert "sum(sessions)" not in query
        assert "sum(r.sessions)" not in query


def test_drift_scopes_model_calls_by_bucket_and_effort_without_pooling() -> None:
    strata_rows = [
        _stratum("m-one", "claude-code", "baseline", effort="high", tasks=40),
        _stratum("m-one", "claude-code", "recent", effort="high", tasks=30),
        _stratum("m-one", "claude-code", "baseline", effort="low", tasks=40),
        _stratum("m-one", "claude-code", "recent", effort="low", tasks=30),
    ]
    call_rows = [
        {
            "model": "m-one",
            "harness": "claude-code",
            "effort": "high",
            "window": "baseline",
            "calls": 100,
            "failed_calls": 1,
            "ttft_p50": 0.4,
            "output_rate": 60.0,
        },
        {
            "model": "m-one",
            "harness": "claude-code",
            "effort": "high",
            "window": "recent",
            "calls": 100,
            "failed_calls": 5,
            "ttft_p50": 1.2,
            "output_rate": 40.0,
        },
        {
            "model": "m-one",
            "harness": "claude-code",
            "effort": "low",
            "window": "baseline",
            "calls": 100,
            "failed_calls": 1,
            "ttft_p50": 0.3,
            "output_rate": 80.0,
        },
        {
            "model": "m-one",
            "harness": "claude-code",
            "effort": "low",
            "window": "recent",
            "calls": 100,
            "failed_calls": 1,
            "ttft_p50": 0.3,
            "output_rate": 80.0,
        },
    ]
    seen: list[str] = []

    def fake_run(sql: str) -> str:
        seen.append(sql)
        if "AS task_type," in sql:
            return _jsonl(strata_rows)
        if "model_calls_snapshot" in sql and "AS day," not in sql:
            return _jsonl(call_rows)
        return ""

    res = diagnose.drift(fake_run, bucket="repo-a", by_effort=True)
    call_sqls = [q for q in seen if "model_calls_snapshot" in q]
    assert len(call_sqls) == 2
    for query in call_sqls:
        assert "WITH scoped_tasks AS" in query
        assert "project_bucket = 'repo-a'" in query
        assert "is_structural_clean = 1" in query
        assert "ASOF INNER JOIN scoped_tasks AS t" in query
        assert "t.effort AS effort" in query

    by_effort = {entry["effort"]: entry for entry in res["models"]}
    assert by_effort["high"]["metrics"]["operational"]["ttft_p50"]["delta"] == pytest.approx(0.8)
    assert by_effort["low"]["metrics"]["operational"]["ttft_p50"]["delta"] == pytest.approx(0.0)


def test_session_attributes_empty_task_id_codex_calls_and_surfaces_unassigned() -> None:
    tasks = [
        {
            "task_id": "turn-1",
            "turn_index": 1,
            "start_ts": "2026-11-10 09:00:00",
            "end_ts": "2026-11-10 09:01:00",
            "model": "gpt-5.4",
            "effort": "high",
            "duration_seconds": 60.0,
            "cost_usd": 0.1,
            "edited_code": 1,
            "verified_after_last_edit": 1,
        },
        {
            "task_id": "turn-2",
            "turn_index": 2,
            "start_ts": "2026-11-10 09:05:00",
            "end_ts": "2026-11-10 09:06:00",
            "model": "gpt-5.4",
            "effort": "high",
            "duration_seconds": 60.0,
            "cost_usd": 0.2,
            "edited_code": 0,
        },
    ]
    calls: list[dict[str, Any]] = [
        # Before first task -> remains unassigned!
        {
            "ts": "2026-11-10 08:59:30",
            "task_id": "",
            "tool": "shell",
            "action_kind": "verify",
            "outcome": "failed",
            "command_head": "pytest",
            "error_category": "test_or_lint",
            "exit_code": 1,
        },
        # Empty task_id inside turn-1 [09:00:00, 09:01:00] -> attributed to turn-1
        {
            "ts": "2026-11-10 09:00:30",
            "task_id": "",
            "tool": "shell",
            "action_kind": "mutate_edit",
            "outcome": "succeeded",
        },
        # Empty task_id between turn-1 end and turn-2 start -> matches Dashboard window
        {
            "ts": "2026-11-10 09:02:00",
            "task_id": "",
            "tool": "shell",
            "action_kind": "verify",
            "outcome": "failed",
            "command_head": "ruff",
            "error_category": "test_or_lint",
            "exit_code": 1,
        },
        # Empty task_id during turn-2 -> attributed to turn-2
        {
            "ts": "2026-11-10 09:05:20",
            "task_id": "",
            "tool": "shell",
            "action_kind": "explore_read",
            "outcome": "succeeded",
        },
        # Empty task_id hours after final turn ended -> must stay unassigned (not attached!)
        {
            "ts": "2026-11-10 12:30:00",
            "task_id": "",
            "tool": "shell",
            "action_kind": "verify",
            "outcome": "failed",
            "command_head": "mypy",
            "error_category": "build_compile",
            "exit_code": 1,
        },
        # Empty task_id >60s after turn-1 ended (before turn-2) -> stays unassigned
        {
            "ts": "2026-11-10 09:03:30",
            "task_id": "",
            "tool": "shell",
            "action_kind": "explore_read",
            "outcome": "succeeded",
        },
    ]

    def fake_run(sql: str) -> str:
        if "task_diagnostics_snapshot" in sql:
            return _jsonl(tasks)
        if "tool_calls_snapshot" in sql:
            return _jsonl(calls)
        return ""

    out = diagnose.session(fake_run, harness="codex-app-server", session_id="codex-sess-1")
    assert out["tasks"][0]["phases"] == "edit(1) -> verify:fail(1)"
    assert len(out["tasks"][0]["tool_errors"]) == 1
    assert out["tasks"][0]["tool_errors"][0]["command_head"] == "ruff"
    assert out["tasks"][1]["phases"] == "explore(1)"
    assert out["summary"]["unassigned_tool_calls"] == 3
    assert out["summary"]["unassigned_tool_errors"] == 2
    assert out["unassigned_tool_calls"]["count"] == 3
    assert [e["command_head"] for e in out["unassigned_tool_calls"]["tool_errors"]] == [
        "pytest",
        "mypy",
    ]


def test_extract_canonicalizes_date_only_bounds_identically_for_git_and_telemetry(
    tmp_path: Path,
) -> None:
    repo_dir = tmp_path / "bounds-repo"
    repo_dir.mkdir()
    captured_git: dict[str, str | None] = {}
    captured_ae18: dict[str, str | None] = {}
    captured_sql: list[str] = []

    def fake_git(  # ruff: ignore[too-many-parameters]
        repo_path: Path,
        project_bucket: str,
        *,
        since: str | None = None,
        until: str | None = None,
        session_windows: Any = (),
        max_commits: int = 200,
    ) -> dict[str, Any]:
        del repo_path, session_windows, max_commits
        captured_git["since"] = since
        captured_git["until"] = until
        return {
            "project_bucket": project_bucket,
            "commit_count": 0,
            "cochange_edges": 0,
            "commits": [],
            "symbol_deltas": [],
            "test_deltas": [],
        }

    def fake_ae18(
        repo_path: Path,
        *,
        since: str | None = None,
        until: str | None = None,
        project_bucket: str = "",
    ) -> tuple[tuple[Any, ...], tuple[Any, ...]]:
        del repo_path, project_bucket
        captured_ae18["since"] = since
        captured_ae18["until"] = until
        return ((), ())

    def fake_ch(sql: str) -> str:
        captured_sql.append(sql)
        return ""

    out = study.extract(
        repo_dir,
        bucket="bounds-repo",
        since="2026-03-01",
        until="2026-03-31",
        run=fake_ch,
        deps=study.ExtractDeps(git_extractor=fake_git, ae18_extractor=fake_ae18, home_dir=tmp_path),
    )
    assert out["window"]["since"] == "2026-03-01T00:00:00Z"
    assert out["window"]["until"] == "2026-03-31T23:59:59Z"
    assert out["fault_linkage"]["observation_cutoff"] == "2026-03-31T23:59:59Z"
    assert captured_git == {"since": "2026-03-01T00:00:00Z", "until": "2026-03-31T23:59:59Z"}
    assert captured_ae18 == {"since": "2026-03-01T00:00:00Z", "until": "2026-03-31T23:59:59Z"}
    assert any("2026-03-01T00:00:00Z" in q and "2026-03-31T23:59:59Z" in q for q in captured_sql)

    with pytest.raises(ValueError, match="ISO-8601"):
        study.extract(repo_dir, since="yesterday")
    with pytest.raises(ValueError, match="less than or equal"):
        study.extract(repo_dir, since="2026-03-31", until="2026-03-01")


def test_git_extract_and_scope_pass_canonical_utc_bounds_to_git_log(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    from types import SimpleNamespace

    from agent_introspection.diagnosis import git_extract, scope_baseline

    git_calls: list[list[str]] = []

    def fake_run_git(_repo: Path, args: Any) -> Any:
        git_calls.append(list(args))
        return SimpleNamespace(returncode=0, stdout="", stderr="")

    monkeypatch.setattr(git_extract, "_run_git", fake_run_git)
    monkeypatch.setattr(scope_baseline, "_run_git", fake_run_git)

    git_extract._list_commit_headers(
        tmp_path, since="2026-03-01", until="2026-03-31", max_commits=50
    )
    assert "--since=2026-03-01T00:00:00Z" in git_calls[-1]
    assert "--until=2026-03-31T23:59:59Z" in git_calls[-1]

    git_calls.clear()
    scope_baseline.extract_ae18_timeline(tmp_path, since="2026-03-01", until="2026-03-31")
    assert any(
        "--since=2026-03-01T00:00:00Z" in call and "--until=2026-03-31T23:59:59Z" in call
        for call in git_calls
    )
    assert any("--until=2026-03-31T23:59:59Z" in call and "-1" in call for call in git_calls)


def test_summary_explicit_calls_assistant_correction_ghost_filter_horizon_and_theme_health() -> (
    None
):
    import datetime as dt

    as_of = dt.date(2026, 12, 10)
    daily_rows: list[dict[str, Any]] = []
    # Active bucket with 40 days inside the 56d window
    for offset in range(40):
        day = (as_of - dt.timedelta(days=39 - offset)).isoformat()
        recent = offset >= 26
        daily_rows.append({
            "day": day,
            "project_bucket": "repo-a",
            "bucket_class": "code_repo",
            "tasks": 2,
            "tool_calls": 20,
            "explicit_outcome_calls": 10,
            "failed_tool_calls": 4 if recent else 1,
            "errored_tasks": 1 if recent else 0,
            "corrected_next_tasks": 1,
            "corrected_next_den": 2,
            "v2_followup_labelled_tasks": 2,
            "v2_assistant_correction_next_tasks": 1 if recent else 0,
            "unclassified_correction_tasks": 0,
            "input_tokens": 1000,
            "output_tokens": 500,
            "errored_tokens": 500 if recent else 0,
            "cost_usd": 1.0,
            "errored_cost_usd": 0.5 if recent else 0.0,
            "env_failure_tasks": 0,
        })
        daily_rows.append({
            "day": day,
            "project_bucket": "repo-b",
            "bucket_class": "code_repo",
            "tasks": 2,
            "tool_calls": 20,
            "explicit_outcome_calls": 10,
            "failed_tool_calls": 0,
            "errored_tasks": 0,
            "corrected_next_tasks": 0,
            "corrected_next_den": 2,
            "v2_followup_labelled_tasks": 2,
            "v2_assistant_correction_next_tasks": 0,
            "unclassified_correction_tasks": 0,
            "input_tokens": 1000,
            "output_tokens": 500,
            "errored_tokens": 0,
            "cost_usd": 1.0,
            "errored_cost_usd": 0.0,
            "env_failure_tasks": 0,
        })
    # Ghost bucket older than 56d -> 0 tasks inside AE-19 window
    daily_rows.append({
        "day": (as_of - dt.timedelta(days=120)).isoformat(),
        "project_bucket": "ghost-old-repo",
        "bucket_class": "code_repo",
        "tasks": 5,
        "tool_calls": 10,
        "explicit_outcome_calls": 10,
        "failed_tool_calls": 2,
    })

    def run(sql: str) -> str:
        if "sum(r.structural_clean_tasks)" in sql:
            return _jsonl([
                {
                    "tasks": 100,
                    "sessions": 10,
                    "structural_clean_tasks": 95,
                    "clean_interactive_tasks": 90,
                    "labelled_tasks": 80,
                    "corrected_n": 20,
                    "corrected_den": 80,
                    "assistant_corrected_n": 10,
                    "assistant_corrected_den": 80,
                    "tool_calls": 500,
                    "explicit_outcome_calls": 400,
                    "failed_tool_calls": 40,
                    "interrupted_tasks": 2,
                    "interrupt_observed_tasks": 40,
                    "steered_tasks": 1,
                    "steer_observed_tasks": 20,
                    "input_tokens": 50000,
                    "output_tokens": 10000,
                    "total_tokens": 60000,
                    "cost_usd": 10.0,
                    "total_duration_s": 500.0,
                    "failure_recovery_s": 50.0,
                }
            ])
        if "GROUP BY harness" in sql:
            return _jsonl([
                {
                    "harness": "oh-my-pi",
                    "tasks": 100,
                    "sessions": 10,
                    "edited_source_tasks": 50,
                    "verified_tasks": 40,
                    "tool_calls": 500,
                    "explicit_outcome_calls": 400,
                    "failed_tool_calls": 40,
                    "corrected_n": 20,
                    "corrected_den": 80,
                    "assistant_corrected_n": 10,
                    "assistant_corrected_den": 80,
                }
            ])
        if "GROUP BY project_bucket, bucket_class, date" in sql:
            return _jsonl(daily_rows)
        if "GROUP BY project_bucket, bucket_class" in sql:
            return _jsonl([
                {
                    "project_bucket": "repo-a",
                    "bucket_class": "code_repo",
                    "tasks": 80,
                    "sessions": 8,
                    "tool_calls": 500,
                    "explicit_outcome_calls": 400,
                    "failed_tool_calls": 40,
                    "corrected_n": 20,
                    "corrected_den": 80,
                    "assistant_corrected_n": 10,
                    "assistant_corrected_den": 80,
                }
            ])
        if "GROUP BY error_category" in sql:
            return _jsonl([
                {"error_category": "test_or_lint", "calls": 12, "tasks": 5, "sessions": 3}
            ])
        return ""

    out_180 = diagnose.summary(run, days=180, as_of=as_of)
    # #4: explicit_outcome_calls denominator (40 / 400 = 10%, not 40 / 500 = 8%)
    assert out_180["overview"]["tool_failure_rate_pct"] == pytest.approx(10.0)
    assert out_180["harnesses"][0]["tool_failure_rate_pct"] == pytest.approx(10.0)
    assert out_180["top_buckets"][0]["tool_failure_rate_pct"] == pytest.approx(10.0)
    # #5: assistant_correction_pct alongside corrected_pct
    assert out_180["overview"]["corrected_pct"] == pytest.approx(25.0)
    assert out_180["overview"]["assistant_correction_pct"] == pytest.approx(12.5)
    assert out_180["harnesses"][0]["assistant_correction_pct"] == pytest.approx(12.5)
    assert out_180["top_buckets"][0]["assistant_correction_pct"] == pytest.approx(12.5)
    # #6: ghost bucket with 0 tasks in 56d window is excluded from bucket_trends
    trend_buckets = {b["project_bucket"] for b in out_180["bucket_trends"]}
    assert "ghost-old-repo" not in trend_buckets
    assert trend_buckets == {"repo-a", "repo-b"}
    repo_a_trend = next(b for b in out_180["bucket_trends"] if b["project_bucket"] == "repo-a")
    assert repo_a_trend["recent_failure_rate"] == pytest.approx(0.4)
    # #25: explicit horizon metadata on >90d top_error_categories
    assert out_180["top_error_categories_horizon"]["snapshot_horizon_days"] == 90
    assert out_180["top_error_categories_horizon"]["partial_horizon"] is True
    assert out_180["top_error_categories"][0]["snapshot_horizon_days"] == 90
    assert out_180["top_error_categories"][0]["partial_horizon"] is True
    # #8: portfolio-wide 12-theme health & pockets (TH-01..TH-13 excluding AST-only TH-08)
    by_theme = {t["theme_id"]: t for t in out_180["theme_health"]}
    assert len(by_theme) == 12
    assert "TH-13" in by_theme
    assert by_theme["TH-03"]["best_bucket"] == "repo-b"
    assert by_theme["TH-03"]["worst_bucket"] == "repo-a"
    assert by_theme["TH-04"]["best_bucket"] == "repo-b"
    assert by_theme["TH-04"]["worst_bucket"] == "repo-a"

    out_14 = diagnose.summary(run, days=14, as_of=as_of)
    assert out_14["top_error_categories_horizon"]["partial_horizon"] is False
    assert "partial_horizon" not in out_14["top_error_categories"][0]


def test_diagnose_filters_clean_interactive_scope_alignment() -> None:
    from agent_introspection.diagnosis.filters import _FilterSpec, _rollup_where

    for bclass in ("", "code_generation", "prose_generation"):
        where = _rollup_where(_FilterSpec(days=14, bucket_class=bclass))
        assert "is_clean_interactive = 1" in where
    assert "is_clean_interactive = 1" in _rollup_where(
        _FilterSpec(days=14, bucket="agent-introspection", bucket_class="code_generation")
    )
    for kwargs in (
        {"bucket": "unattributed", "bucket_class": "code_generation"},
        {"bucket_class": "sandbox_automation"},
        {"bucket_class": "code_generation", "include_all_classes": True},
    ):
        where = _rollup_where(_FilterSpec(days=14, **kwargs))
        assert "is_clean_interactive = 1" not in where
    unattr_rollup = _rollup_where(
        _FilterSpec(days=14, bucket_class="code_generation", include_unattributed=True)
    )
    assert "(is_clean_interactive = 1 OR bucket_class = 'unattributed')" in unattr_rollup


def test_session_discloses_predates_and_straddles_snapshot_horizon() -> None:
    def run_predates(sql: str) -> str:
        if "has_pre_horizon_data" in sql:
            return _jsonl([{"has_pre_horizon_data": 1}])
        return ""

    predates = diagnose.session(run_predates, harness="oh-my-pi", session_id="old-sess")
    assert predates["snapshot_horizon_days"] == 90
    assert predates["predates_snapshot"] is True
    assert predates["straddles_snapshot"] is False
    assert predates["horizon_note"] is not None
    assert "90-day" in predates["horizon_note"]

    def run_straddles(sql: str) -> str:
        if "task_diagnostics_snapshot" in sql:
            return _jsonl([{"task_id": "t-1", "turn_index": 1, "start_ts": "2026-11-04 10:00:00"}])
        if "has_pre_horizon_data" in sql:
            return _jsonl([{"has_pre_horizon_data": 1}])
        return ""

    straddles = diagnose.session(run_straddles, harness="oh-my-pi", session_id="straddle-sess")
    assert straddles["predates_snapshot"] is False
    assert straddles["straddles_snapshot"] is True
    assert straddles["horizon_note"] is not None
    assert "straddles" in straddles["horizon_note"]


def test_drift_sql_and_call_error_rate_align_with_models_definitions() -> None:
    from agent_introspection.diagnosis.drift_sql import (
        _drift_calls_sql,
        _drift_daily_calls_sql,
        _drift_daily_tasks_sql,
        _drift_task_strata_sql,
    )
    from agent_introspection.diagnosis.filters import _DriftSpec

    cfg = _DriftSpec(database="introspection", baseline_days=60, recent_days=14)
    assert "is_subagent = 0" in _drift_task_strata_sql(cfg)
    assert "is_subagent = 0" in _drift_daily_tasks_sql(cfg)
    calls_sql = _drift_calls_sql(cfg)
    assert "is_subagent = 0" in calls_sql
    assert "countIf(mc.outcome != 'cancelled') AS rated_calls" in calls_sql
    assert "mc.ttft_seconds IS NOT NULL AND mc.ttft_seconds > 0" in calls_sql
    assert "mc.duration_seconds >= 0.1" in calls_sql
    assert "mc.output_tokens >= 50" in calls_sql
    daily_calls_sql = _drift_daily_calls_sql(cfg)
    assert "mc.ttft_seconds IS NOT NULL AND mc.ttft_seconds > 0" in daily_calls_sql
    assert "mc.duration_seconds >= 0.1" in daily_calls_sql
    assert "mc.output_tokens >= 50" in daily_calls_sql

    # Verify call_error_rate divides failed_calls by rated_calls (excluding cancelled)
    def run_drift(sql: str) -> str:
        if "FROM introspection.task_diagnostics_snapshot" in sql and "GROUP BY model" in sql:
            return _jsonl([
                _stratum("claude-opus-4-6", "claude-code", "baseline", tasks=30),
                _stratum("claude-opus-4-6", "claude-code", "recent", tasks=30),
            ])
        if "AS rated_calls" in sql:
            return _jsonl([
                {
                    "model": "claude-opus-4-6",
                    "harness": "claude-code",
                    "effort": "",
                    "window": "baseline",
                    "calls": 100,
                    "rated_calls": 50,
                    "failed_calls": 5,
                    "ttft_p50": 1.2,
                    "output_rate": 40.0,
                },
                {
                    "model": "claude-opus-4-6",
                    "harness": "claude-code",
                    "effort": "",
                    "window": "recent",
                    "calls": 100,
                    "rated_calls": 50,
                    "failed_calls": 10,
                    "ttft_p50": 1.3,
                    "output_rate": 38.0,
                },
            ])
        return ""

    drift_out = diagnose.drift(run_drift, baseline_days=60, recent_days=14)
    err_rate = drift_out["models"][0]["metrics"]["operational"]["call_error_rate"]
    assert err_rate["baseline_rate"] == pytest.approx(10.0)
    assert err_rate["recent_rate"] == pytest.approx(20.0)
