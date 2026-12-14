from __future__ import annotations

import json
import re
from typing import Any

from agent_introspection.diagnosis import session as session_mod


def _jsonl(rows: list[dict[str, Any]]) -> str:
    return "\n".join(json.dumps(row) for row in rows)


def _sample_task(**overrides: Any) -> dict[str, Any]:
    base: dict[str, Any] = {
        "task_id": "task-1",
        "turn_index": 1,
        "start_ts": "2026-12-01 10:00:00",
        "end_ts": "2026-12-01 10:01:00",
        "model": "claude-opus-4-6",
        "effort": "high",
        "repo_key": "acme/core",
        "project_bucket": "acme-core",
        "bucket_class": "code_repo",
        "task_type": "feature",
        "duration_seconds": 60.0,
        "post_first_error_s": 0.0,
        "cost_usd": 0.12,
        "subagent_cost_usd": 0.0,
        "input_tokens": 12_000,
        "cached_input": 8_000,
        "cache_creation_input": 1_000,
        "output_tokens": 400,
        "reasoning_tokens": 150,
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
    base.update(overrides)
    return base


def test_session_scopes_tool_calls_and_usage_by_session_id_to_prevent_trace_bleed() -> None:
    seen_sql: list[str] = []

    def fake_run(sql: str) -> str:
        seen_sql.append(sql)
        if "FROM introspection.task_diagnostics_snapshot" in sql:
            return _jsonl([_sample_task(task_id="shared-trace-1")])
        if "FROM introspection.usage_events_snapshot" in sql:
            return _jsonl([
                {
                    "model": "claude-opus-4-6",
                    "effort": "high",
                    "operations": 1,
                    "input_tokens": 18_578,
                    "cached_input": 10_000,
                    "cache_creation_input": 0,
                    "output_tokens": 184,
                    "reasoning_tokens": 0,
                }
            ])
        if "FROM introspection.tool_calls_snapshot" in sql:
            return _jsonl([])
        return ""

    out = session_mod.session(fake_run, harness="claude-code", session_id="e09c7247-own")
    assert out["summary"]["input_tokens"] == 18_578
    assert out["summary"]["output_tokens"] == 184

    tool_sql = next(
        q
        for q in seen_sql
        if "FROM introspection.tool_calls_snapshot" in q and "usage_events_snapshot" not in q
    )
    assert "session_id = 'e09c7247-own'" in tool_sql
    assert "root_session_id = 'e09c7247-own'" in tool_sql
    assert "session_id = '' AND task_id IN ('shared-trace-1')" in tool_sql

    usage_sql = next(q for q in seen_sql if "FROM introspection.usage_events_snapshot" in q)
    assert "session_id = 'e09c7247-own'" in usage_sql
    assert "session_id = ''" in usage_sql
    assert "trace_id != ''" in usage_sql


def test_session_pre_horizon_uses_full_90d_boundary_no_89d_false_positive() -> None:
    seen_sql: list[str] = []

    def fake_run(sql: str) -> str:
        seen_sql.append(sql)
        if "FROM introspection.task_diagnostics_snapshot" in sql:
            return _jsonl([_sample_task(task_id="t-89d", start_ts="2026-09-14 09:57:02")])
        if "has_pre_horizon_data" in sql:
            return _jsonl([{"has_pre_horizon_data": 0}])
        return ""

    out = session_mod.session(fake_run, harness="oh-my-pi", session_id="sess-89-3d")
    pre_sql = next(q for q in seen_sql if "has_pre_horizon_data" in q)
    assert "INTERVAL 90 DAY" in pre_sql
    assert "INTERVAL 89 DAY" not in pre_sql
    assert out["source"] == "snapshot"
    assert out["predates_snapshot"] is False
    assert out["straddles_snapshot"] is False
    assert out["horizon_note"] is None


def test_session_aged_uses_bounded_live_views_and_keeps_safety_on_snapshot() -> None:
    aged_sql: list[str] = []

    def run_aged(sql: str) -> str:
        aged_sql.append(sql)
        if "has_pre_horizon_data" in sql:
            return _jsonl([{"has_pre_horizon_data": 1}])
        if "AS found" in sql and "min_ts" in sql:
            return _jsonl([
                {
                    "found": 1,
                    "min_ts": "2026-08-10 08:00:00.000000000",
                    "max_ts": "2026-08-10 12:00:00.000000000",
                }
            ])
        if re.search(r"FROM introspection\.usage_events\b", sql):
            return _jsonl([
                {
                    "model": "gpt-5.4",
                    "effort": "high",
                    "operations": 3,
                    "input_tokens": 50_000,
                    "cached_input": 30_000,
                    "cache_creation_input": 0,
                    "output_tokens": 2_000,
                    "reasoning_tokens": 800,
                }
            ])
        if re.search(r"FROM introspection\.tool_calls\b", sql):
            return _jsonl([
                {
                    "ts": "2026-08-10 09:10:00",
                    "task_id": "",
                    "tool": "exec_command",
                    "tool_family": "shell",
                    "action_kind": "verify",
                    "outcome": "succeeded",
                },
                {
                    "ts": "2026-08-10 09:11:00",
                    "task_id": "",
                    "tool": "exec_command",
                    "tool_family": "shell",
                    "action_kind": "mutate_edit",
                    "outcome": "policy_blocked",
                },
            ])
        if re.search(r"FROM introspection\.user_signals\b", sql):
            return _jsonl([{"signal": "interrupt", "n": 2}])
        return ""

    aged = session_mod.session(run_aged, harness="codex-app-server", session_id="aged-sess")
    assert aged["source"] == "live"
    assert aged["predates_snapshot"] is True
    assert aged["straddles_snapshot"] is False
    assert aged["task_count"] == 0
    assert aged["unassigned_tool_calls"]["count"] == 2
    assert aged["summary"]["policy_blocked_calls"] == 1
    assert aged["summary"]["input_tokens"] == 50_000
    assert aged["summary"]["output_tokens"] == 2_000
    assert aged["summary"]["reasoning_tokens"] == 800
    assert aged["summary"]["total_tokens"] == 52_000
    assert aged["summary"]["user_signals"] == 2
    assert aged["user_signals"] == {"total_signals": 2, "by_type": {"interrupt": 2}}
    assert aged["horizon_note"] is not None
    assert "90-day" in aged["horizon_note"]
    assert "task_diagnostics_snapshot" in aged["horizon_note"]
    assert "safety_events_snapshot" in aged["horizon_note"]

    live_tool_sql = next(
        q
        for q in aged_sql
        if re.search(r"FROM introspection\.tool_calls\b", q)
        and not re.search(r"FROM introspection\.usage_events\b", q)
    )
    assert "tc.ts >= toDateTime64('2026-08-10 08:00:00.000000000', 9, 'UTC')" in live_tool_sql
    assert "tc.ts <= toDateTime64('2026-08-10 12:00:00.000000000', 9, 'UTC')" in live_tool_sql
    assert not any(re.search(r"FROM introspection\.safety_events\b", q) for q in aged_sql)
    assert not any(re.search(r"FROM introspection\.task_diagnostics\b", q) for q in aged_sql)
    assert any("FROM introspection.safety_events_snapshot" in q for q in aged_sql)


def test_session_straddling_uses_bounded_live_views_and_discloses_safety_snapshot() -> None:
    straddle_sql: list[str] = []

    def run_straddling(sql: str) -> str:
        straddle_sql.append(sql)
        if "FROM introspection.task_diagnostics_snapshot" in sql:
            return _jsonl([_sample_task(task_id="recent-t1", start_ts="2026-09-14 01:00:00")])
        if "has_pre_horizon_data" in sql:
            return _jsonl([{"has_pre_horizon_data": 1}])
        if "AS found" in sql and "min_ts" in sql:
            return _jsonl([
                {
                    "found": 1,
                    "min_ts": "2026-09-13 20:00:00.000000000",
                    "max_ts": "2026-09-14 03:00:00.000000000",
                }
            ])
        if re.search(r"FROM introspection\.usage_events\b", sql):
            return ""
        if re.search(r"FROM introspection\.tool_calls\b", sql):
            return _jsonl([
                {
                    "ts": "2026-09-13 21:00:00",
                    "task_id": "pre-horizon-t0",
                    "tool": "Bash",
                    "action_kind": "explore_read",
                    "outcome": "succeeded",
                },
                {
                    "ts": "2026-09-14 01:00:10",
                    "task_id": "recent-t1",
                    "tool": "Bash",
                    "action_kind": "verify",
                    "outcome": "succeeded",
                },
            ])
        return ""

    straddling = session_mod.session(run_straddling, harness="oh-my-pi", session_id="straddle-sess")
    assert straddling["source"] == "live"
    assert straddling["predates_snapshot"] is False
    assert straddling["straddles_snapshot"] is True
    assert straddling["task_count"] == 1
    assert straddling["tasks"][0]["phases"] == "verify:ok(1)"
    assert straddling["unassigned_tool_calls"]["count"] == 1
    assert straddling["horizon_note"] is not None
    assert "straddles" in straddling["horizon_note"]
    assert "safety_events_snapshot" in straddling["horizon_note"]
    assert not any(re.search(r"FROM introspection\.safety_events\b", q) for q in straddle_sql)


def test_session_counts_unassigned_policy_blocked_calls_in_summary() -> None:
    calls = [
        {
            "ts": "2026-12-01 10:00:10",
            "task_id": "task-1",
            "tool": "Bash",
            "action_kind": "mutate_edit",
            "outcome": "policy_blocked",
            "command_head": "rm",
        },
        *[
            {
                "ts": f"2026-12-01 10:1{idx}:00",
                "task_id": "",
                "tool": "Bash",
                "action_kind": "mutate_edit",
                "outcome": "policy_blocked",
                "command_head": "rm",
            }
            for idx in range(7)
        ],
    ]

    def fake_run(sql: str) -> str:
        if "FROM introspection.task_diagnostics_snapshot" in sql:
            return _jsonl([_sample_task(task_id="task-1")])
        if "FROM introspection.usage_events_snapshot" in sql:
            return ""
        if "FROM introspection.tool_calls_snapshot" in sql:
            return _jsonl(calls)
        return ""

    out = session_mod.session(fake_run, harness="oh-my-pi", session_id="omp-blocked")
    assert len(out["tasks"][0]["policy_blocked_calls"]) == 1
    assert len(out["unassigned_tool_calls"]["policy_blocked_calls"]) == 7
    assert out["summary"]["policy_blocked_calls"] == 8


def test_session_safety_includes_rule_id_and_filters_junk_command_head() -> None:
    seen_sql: list[str] = []

    def fake_run(sql: str) -> str:
        seen_sql.append(sql)
        if "safety_events_snapshot" in sql and "GROUP BY" in sql:
            return _jsonl([
                {
                    "event_family": "policy_block",
                    "kind": "destructive_rm",
                    "exposure_tier": "compromise",
                    "n": 4,
                    "project_bucket": "acme-core",
                    "bucket_class": "code_repo",
                }
            ])
        if "FROM introspection.safety_events_snapshot" in sql:
            return _jsonl([
                {
                    "ts": "2026-12-01 10:00:01",
                    "event_family": "policy_block",
                    "kind": "destructive_rm",
                    "surface": "tool_call",
                    "tool_name": "Bash",
                    "command_head": "curl",
                    "detail": "blocked",
                    "snippet": "curl ...",
                    "targets": [],
                    "exposure_tier": "compromise",
                    "rule_id": "PN",
                },
                {
                    "ts": "2026-12-01 10:00:02",
                    "event_family": "policy_block",
                    "kind": "destructive_rm",
                    "surface": "tool_call",
                    "tool_name": "Bash",
                    "command_head": "_",
                    "detail": "blocked",
                    "snippet": "_",
                    "targets": [],
                    "exposure_tier": "compromise",
                    "rule_id": "",
                },
                {
                    "ts": "2026-12-01 10:00:03",
                    "event_family": "policy_block",
                    "kind": "destructive_rm",
                    "surface": "tool_call",
                    "tool_name": "Bash",
                    "command_head": "-d",
                    "detail": "blocked",
                    "snippet": "-d",
                    "targets": [],
                    "exposure_tier": "compromise",
                    "rule_id": "",
                },
                {
                    "ts": "2026-12-01 10:00:04",
                    "event_family": "policy_block",
                    "kind": "destructive_rm",
                    "surface": "tool_call",
                    "tool_name": "Bash",
                    "command_head": "GOROOT)",
                    "detail": "blocked",
                    "snippet": "GOROOT)",
                    "targets": [],
                    "exposure_tier": "compromise",
                    "rule_id": "",
                },
            ])
        return ""

    out = session_mod.session(fake_run, harness="oh-my-pi", session_id="omp-safety")
    events_sql = next(
        q for q in seen_sql if "FROM introspection.safety_events_snapshot" in q and "LIMIT" in q
    )
    assert "toString(rule_id) AS rule_id" in events_sql
    assert "NOT startsWith(toString(command_head), '-')" in events_sql
    assert "toString(command_head) != '_'" in events_sql
    assert "NOT endsWith(toString(command_head), ')')" in events_sql

    events = out["safety_events"]["events"]
    assert [e["rule_id"] for e in events] == ["PN", "", "", ""]
    assert [e["command_head"] for e in events] == ["curl", "", "", ""]


def test_session_reports_token_totals_usage_breakdown_reasoning_fallback_and_signals() -> None:
    seen_sql: list[str] = []

    def fake_run(sql: str) -> str:
        seen_sql.append(sql)
        if "FROM introspection.task_diagnostics_snapshot" in sql:
            return _jsonl([
                _sample_task(
                    task_id="t-1",
                    model="claude-opus-4-6",
                    effort="high",
                    input_tokens=10_000,
                    cached_input=6_000,
                    cache_creation_input=500,
                    output_tokens=400,
                    reasoning_tokens=320,
                ),
                _sample_task(
                    task_id="t-2",
                    start_ts="2026-12-01 10:05:00",
                    end_ts="2026-12-01 10:06:00",
                    model="claude-opus-4-6",
                    effort="high",
                    input_tokens=15_000,
                    cached_input=10_000,
                    cache_creation_input=200,
                    output_tokens=600,
                    reasoning_tokens=180,
                ),
            ])
        if "FROM introspection.usage_events_snapshot" in sql:
            return _jsonl([
                {
                    "model": "claude-opus-4-6",
                    "effort": "unset",
                    "operations": 5,
                    "input_tokens": 25_000,
                    "cached_input": 16_000,
                    "cache_creation_input": 700,
                    "output_tokens": 1_000,
                    "reasoning_tokens": 0,
                }
            ])
        if "FROM introspection.user_signals_snapshot" in sql:
            return _jsonl([
                {"signal": "steer", "n": 2},
                {"signal": "tool_decision", "n": 3},
            ])
        return ""

    out = session_mod.session(fake_run, harness="claude-code", session_id="sess-tokens")
    assert out["tasks"][0]["input_tokens"] == 10_000
    assert out["tasks"][0]["cached_input"] == 6_000
    assert out["tasks"][0]["cache_creation_input"] == 500
    assert out["tasks"][0]["output_tokens"] == 400
    assert out["tasks"][0]["reasoning_tokens"] == 320
    assert out["tasks"][0]["total_tokens"] == 10_400

    assert out["summary"]["input_tokens"] == 25_000
    assert out["summary"]["output_tokens"] == 1_000
    assert out["summary"]["cached_input"] == 16_000
    assert out["summary"]["cache_creation_input"] == 700
    assert out["summary"]["reasoning_tokens"] == 500
    assert out["summary"]["total_tokens"] == 26_000
    assert out["summary"]["user_signals"] == 5

    assert out["usage"] == [
        {
            "model": "claude-opus-4-6",
            "effort": "unset",
            "operations": 5,
            "input_tokens": 25_000,
            "cached_input": 16_000,
            "cache_creation_input": 700,
            "output_tokens": 1_000,
            "reasoning_tokens": 500,
            "total_tokens": 26_000,
        }
    ]
    assert out["user_signals"] == {
        "total_signals": 5,
        "by_type": {"steer": 2, "tool_decision": 3},
    }
    signals_sql = next(q for q in seen_sql if "FROM introspection.user_signals_snapshot" in q)
    assert "signal != 'prompt'" in signals_sql


def test_session_falls_back_to_task_token_totals_when_usage_events_empty() -> None:
    def fake_run(sql: str) -> str:
        if "FROM introspection.task_diagnostics_snapshot" in sql:
            return _jsonl([
                _sample_task(
                    task_id="t-1",
                    input_tokens=4_000,
                    cached_input=1_000,
                    cache_creation_input=250,
                    output_tokens=500,
                    reasoning_tokens=100,
                )
            ])
        return ""

    out = session_mod.session(fake_run, harness="claude-code", session_id="sess-task-only")
    assert out["usage"] == []
    assert out["summary"]["input_tokens"] == 4_000
    assert out["summary"]["output_tokens"] == 500
    assert out["summary"]["cached_input"] == 1_000
    assert out["summary"]["cache_creation_input"] == 250
    assert out["summary"]["reasoning_tokens"] == 100
    assert out["summary"]["total_tokens"] == 4_500
