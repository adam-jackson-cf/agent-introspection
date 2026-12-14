from __future__ import annotations

import json
import os
import subprocess
from datetime import UTC, datetime, timedelta
from typing import Any

import pytest

from agent_introspection.diagnosis import (
    session as diag_session,
    summary as diag_summary,
    theme_runner,
)
from agent_introspection.facts import invariants as facts_invariants, store as facts
from tests.support.repo_paths import REPO_ROOT

pytestmark = [pytest.mark.boundary, pytest.mark.deferred]

CONTAINER_SETTING = "AGENT_INTROSPECTION_TEST_CLICKHOUSE"


def _clickhouse_runner() -> facts.SqlRunner:
    container = os.environ.get(CONTAINER_SETTING)
    if not container:
        pytest.fail(
            f"{CONTAINER_SETTING} names no ClickHouse container; run bash checks/run.sh install"
        )

    def run(sql: str) -> str:
        outputs: list[str] = []
        for statement in facts.split_statements(sql):
            result = subprocess.run(
                ["docker", "exec", "-i", container, "clickhouse-client"],
                input=statement,
                capture_output=True,
                text=True,
                timeout=120,
                check=False,
            )
            if result.returncode != 0:
                raise facts.FactsError(result.stderr.strip() or f"exit {result.returncode}")
            outputs.append(result.stdout)
        return "".join(outputs)

    return run


def _insert_json_rows(run: facts.SqlRunner, table: str, rows: list[dict[str, Any]]) -> None:
    payload = "\n".join(json.dumps(r) for r in rows)
    run(f"INSERT INTO introspection.{table} FORMAT JSONEachRow\n{payload}")


def _assert_orphan_task_outcomes(run: facts.SqlRunner, ts_now: str) -> None:
    _insert_json_rows(
        run,
        "logs",
        [
            {
                "harness": "codex_exec",
                "ts": ts_now,
                "log_id": "orphan-cx-log-1",
                "trace_id": "",
                "event_name": "codex.sse_event",
                "attrs_string": {
                    "event.kind": "response.completed",
                    "conversation.id": "sess-orphan-cx",
                    "model": "gpt-5.4",
                    "model_reasoning_effort": "high",
                },
                "attrs_number": {"output_token_count": 320, "reasoning_token_count": 40},
            },
            {
                "harness": "codex_exec",
                "ts": ts_now,
                "log_id": "child-cx-spawn-1",
                "trace_id": "",
                "event_name": "codex.agent_communication",
                "attrs_string": {
                    "kind": "spawn",
                    "sender_thread_id": "sess-parent-cx",
                    "receiver_thread_id": "sess-spawned-child-cx",
                },
            },
            {
                "harness": "codex_exec",
                "ts": ts_now,
                "log_id": "child-cx-sse-1",
                "trace_id": "",
                "event_name": "codex.sse_event",
                "attrs_string": {
                    "event.kind": "response.completed",
                    "conversation.id": "sess-spawned-child-cx",
                    "model": "gpt-5.4",
                },
                "attrs_number": {"output_token_count": 100},
            },
        ],
    )
    _insert_json_rows(
        run,
        "spans",
        [
            {
                "harness": "oh-my-pi",
                "ts": ts_now,
                "trace_id": "trace-orphan-omp",
                "span_id": "chat-orphan-omp-1",
                "parent_span_id": "missing-root-omp-1",
                "name": "chat claude-haiku-5-5",
                "duration_ns": 2_500_000_000,
                "attrs_string": {
                    "gen_ai.operation.name": "chat",
                    "gen_ai.conversation.id": "sess-orphan-omp",
                    "gen_ai.provider.name": "anthropic",
                    "gen_ai.request.model": "claude-haiku-5-5",
                },
                "attrs_number": {"gen_ai.usage.output_tokens": 250},
            }
        ],
    )
    query = (
        "SELECT harness, session_id, task_id, interrupted, model_steps "
        "FROM introspection.task_outcomes "
        "WHERE session_id IN ("
        "'sess-orphan-cx', 'sess-spawned-child-cx', 'sess-orphan-omp'"
        ") ORDER BY session_id FORMAT JSONEachRow"
    )
    orphan_rows = [json.loads(line) for line in run(query).splitlines() if line.strip()]
    assert len(orphan_rows) == 2, orphan_rows
    by_sess = {r["session_id"]: r for r in orphan_rows}
    assert by_sess["sess-orphan-cx"]["task_id"] == "orphan:sess-orphan-cx"
    assert by_sess["sess-orphan-omp"]["task_id"] == "missing-root-omp-1"
    assert by_sess["sess-orphan-omp"]["interrupted"] == 1
    assert "sess-spawned-child-cx" not in by_sess


def test_cli_summary_themes_and_session_reconcile_against_real_clickhouse() -> None:
    run = _clickhouse_runner()
    signoz_stub = (REPO_ROOT / "tests" / "sandbox" / "signoz-stub.sql").read_text(encoding="utf-8")
    now_utc = datetime.now(UTC).replace(microsecond=0)
    today = now_utc.date()

    run("DROP DATABASE IF EXISTS introspection SYNC")
    try:
        run(signoz_stub)
        harnesses = ("claude-code", "codex", "oh-my-pi", "antigravity-cli")
        for stmt in facts.install_statements(harnesses):
            run(stmt)
        run("SYSTEM STOP VIEWS")

        # Seed 14 recent days + 15th day (verifies exact N-day window, no N+1 off-by-one #149)
        rollup_rows: list[dict[str, Any]] = []
        for offset in range(15):
            day = (today - timedelta(days=offset)).isoformat()
            rollup_rows.append({
                "date": day,
                "project_bucket": "repo-parity",
                "bucket_class": "code_repo",
                "harness": "claude-code",
                "model": "claude-opus-4-6",
                "effort": "high",
                "service_tier": "standard",
                "is_clean_interactive": 1,
                "tasks": 2,
                "sessions": 1,
                "tool_calls": 25,
                "explicit_outcome_calls": 20,
                "failed_tool_calls": 2,
                "policy_blocked_calls": 5,
                "v2_followup_labelled_tasks": 2,
                "v2_assistant_correction_next_tasks": 1,
                "corrected_next_den": 2,
                "corrected_next_tasks": 1,
                "session_ids": [f"sess-parity-{offset}"],
            })
            # Non-clean codex_exec row that must be excluded from default code_generation
            rollup_rows.append({
                "date": day,
                "project_bucket": "repo-parity",
                "bucket_class": "code_repo",
                "harness": "codex_exec",
                "model": "gpt-5.4",
                "effort": "high",
                "service_tier": "standard",
                "is_clean_interactive": 0,
                "tasks": 5,
                "sessions": 1,
                "tool_calls": 50,
                "explicit_outcome_calls": 50,
                "failed_tool_calls": 10,
                "session_ids": [f"sess-exec-{offset}"],
            })
        _insert_json_rows(run, "daily_anchor_rollups", rollup_rows)

        ts_now = (now_utc - timedelta(hours=1)).strftime("%Y-%m-%d %H:%M:%S.000")
        _insert_json_rows(
            run,
            "task_diagnostics_recent",
            [
                {
                    "harness": "oh-my-pi",
                    "session_id": "sess-unassigned-pb",
                    "root_session_id": "sess-unassigned-pb",
                    "task_id": "t-1",
                    "is_subagent": 0,
                    "is_clean_interactive": 1,
                    "start_ts": ts_now,
                    "end_ts": ts_now,
                    "project_bucket": "repo-parity",
                    "bucket_class": "code_repo",
                    "model": "claude-opus-4-6",
                }
            ],
        )
        _insert_json_rows(
            run,
            "tool_calls_recent",
            [
                {
                    "harness": "oh-my-pi",
                    "session_id": "sess-unassigned-pb",
                    "root_session_id": "sess-unassigned-pb",
                    "task_id": "t-1",
                    "ts": ts_now,
                    "tool_name": "bash",
                    "tool_family": "shell",
                    "outcome": "policy_blocked",
                    "project_bucket": "repo-parity",
                    "bucket_class": "code_repo",
                },
                {
                    "harness": "oh-my-pi",
                    "session_id": "sess-unassigned-pb",
                    "root_session_id": "sess-unassigned-pb",
                    "task_id": "",
                    "ts": ts_now,
                    "tool_name": "bash",
                    "tool_family": "shell",
                    "outcome": "policy_blocked",
                    "project_bucket": "repo-parity",
                    "bucket_class": "code_repo",
                },
            ],
        )
        _insert_json_rows(
            run,
            "safety_events_recent",
            [
                {
                    "ts": ts_now,
                    "harness": "oh-my-pi",
                    "session_id": "sess-unassigned-pb",
                    "project_bucket": "repo-parity",
                    "bucket_class": "code_repo",
                    "event_family": "tool_refusal",
                    "kind": "policy_blocked",
                    "surface": "tool_call",
                    "exposure_tier": "compromise",
                    "rule_id": "PN",
                },
                {
                    "ts": ts_now,
                    "harness": "oh-my-pi",
                    "session_id": "sess-unassigned-pb",
                    "project_bucket": "repo-parity",
                    "bucket_class": "code_repo",
                    "event_family": "secret_exposure",
                    "kind": "prefixed_key",
                    "surface": "tool_output",
                    "exposure_tier": "test_fixture_warning",
                },
            ],
        )

        # 1) CLI summary honors exact 14 UTC days (28 clean tasks, NOT 30 from N+1 #149)
        #    and uses explicit_outcome_calls (28 / 280 = 10.0%, NOT 28 / 350 = 8.0% #4)
        res = diag_summary.summary(
            run,
            days=14,
            bucket_class="code_generation",
            window_mode="calendar",
            as_of=today,
        )
        overview = res["overview"]
        assert overview["tasks"] == 28
        assert overview["tool_failure_rate_pct"] == pytest.approx(10.0, abs=0.05)
        assert overview["assistant_correction_pct"] == pytest.approx(50.0, abs=0.05)

        # 2) Portfolio theme_health matches between diagnose summary and diagnose themes --portfolio
        portfolio = theme_runner.theme_packets(
            run,
            days=14,
            bucket_class="code_generation",
            portfolio=True,
            as_of=today,
        )
        sum_by_id = {row["theme_id"]: row for row in res["theme_health"]}
        thm_by_id = {row["theme_id"]: row for row in portfolio["portfolio_theme_health"]}
        for tid in ("TH-03", "TH-07", "TH-13"):
            assert sum_by_id[tid]["recent_den"] == thm_by_id[tid]["recent_den"]
            assert sum_by_id[tid]["recent_rate"] == thm_by_id[tid]["recent_rate"]

        # 3) diagnose session counts unassigned policy_blocked calls (#192) & tier=all (#191)
        sess = diag_session.session(
            run,
            harness="oh-my-pi",
            session_id="sess-unassigned-pb",
            safety_page=diag_session.SafetyPage(tier="all"),
        )
        assert sess["summary"]["policy_blocked_calls"] == 2
        assert sess["safety_events"]["matched_events"] == 2

        # 4) Live read-only facts invariants SQL executes cleanly against real ClickHouse DDL
        inv = facts_invariants.verify_invariants(run, days=14)
        assert inv["status"] == "pass", inv
        assert len(inv["checks"]) == 5

        # 5) Orphan codex_exec logs and unclosed oh-my-pi chat traces synthesize task_outcomes
        _assert_orphan_task_outcomes(run, ts_now)
    finally:
        run("DROP DATABASE IF EXISTS introspection SYNC")
