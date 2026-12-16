"""Synthetic seed rows for offline ``clickhouse local`` SQL smoke checks."""

from __future__ import annotations

import json
from collections.abc import Mapping, Sequence
from datetime import UTC, datetime, timedelta

from agent_introspection.facts import schema

SMOKE_HARNESSES: tuple[str, ...] = (
    "claude-code",
    "codex_exec",
    "oh-my-pi",
    "antigravity-cli",
)


def _json_insert(table: str, rows: Sequence[Mapping[str, object]]) -> str:
    payload = "\n".join(json.dumps(row, separators=(",", ":")) for row in rows)
    return f"INSERT INTO introspection.{table} FORMAT JSONEachRow\n{payload}"


def _span_rows(now_iso: str) -> list[dict[str, object]]:
    rows: list[dict[str, object]] = []
    for idx, harness in enumerate(SMOKE_HARNESSES, start=1):
        root_sid = f"smoke-{harness}-root"
        sub_sid = f"smoke-{harness}-sub"
        trace_id = f"{idx:032x}"
        rows.append({
            "harness": harness,
            "ts": now_iso,
            "trace_id": trace_id,
            "span_id": f"{idx:016x}",
            "parent_span_id": "",
            "name": "session_task.turn" if harness == "codex_exec" else "agent.turn",
            "duration_ns": 1_500_000_000,
            "has_error": False,
            "status_code": "OK",
            "status_message": "",
            "attrs_string": {
                "session.id": root_sid,
                "cwd": "/workspace/demo-repo",
                "gen_ai.request.model": "claude-sonnet-4-5",
            },
            "attrs_number": {
                "gen_ai.usage.input_tokens": 1200.0,
                "gen_ai.usage.output_tokens": 300.0,
            },
            "attrs_bool": {},
        })
        rows.append({
            "harness": harness,
            "ts": now_iso,
            "trace_id": trace_id,
            "span_id": f"{idx + 100:016x}",
            "parent_span_id": f"{idx:016x}",
            "name": "tool.execute",
            "duration_ns": 250_000_000,
            "has_error": True,
            "status_code": "ERROR",
            "status_message": "policy blocked [rule_id=deny_secret_read]",
            "attrs_string": {
                "session.id": sub_sid,
                "parent.session.id": root_sid,
                "cwd": "/workspace/demo-repo",
                "tool.name": "bash",
                "rule_id": "deny_secret_read",
                "is_subagent": "true",
            },
            "attrs_number": {},
            "attrs_bool": {"is_subagent": True},
        })
    return rows


def _log_rows(now_iso: str) -> list[dict[str, object]]:
    rows: list[dict[str, object]] = []
    for idx, harness in enumerate(SMOKE_HARNESSES, start=1):
        sid = f"smoke-{harness}-root"
        event_name = "codex.tool_result" if harness == "codex_exec" else "tool_result"
        rows.append({
            "harness": harness,
            "ts": now_iso,
            "log_id": f"smoke-log-tool-{idx}",
            "trace_id": f"{idx:032x}",
            "span_id": f"{idx:016x}",
            "event_name": event_name,
            "severity": "INFO",
            "attrs_string": {
                "session.id": sid,
                "cwd": "/workspace/demo-repo",
                "tool_name": "bash",
                "success": "true",
                "command_head": "pytest",
            },
            "attrs_number": {"duration_ms": 180.0},
            "attrs_bool": {"success": True},
        })
        rows.append({
            "harness": harness,
            "ts": now_iso,
            "log_id": f"smoke-log-safety-{idx}",
            "trace_id": f"{idx:032x}",
            "span_id": f"{idx + 100:016x}",
            "event_name": "tool_decision",
            "severity": "WARN",
            "attrs_string": {
                "session.id": sid,
                "cwd": "/workspace/demo-repo",
                "tool_name": "bash",
                "decision": "reject",
                "source": "policy:deny_secret_read",
                "rule_id": "deny_secret_read",
            },
            "attrs_number": {},
            "attrs_bool": {},
        })
    return rows


def _aux_inserts(now_iso: str, now_ms: str) -> list[str]:
    hooks = [
        {
            "event_id": f"smoke-hook-{idx}",
            "producer": harness,
            "session_id": f"smoke-{harness}-root",
            "event_type": "PreToolUse",
            "occurred_at": now_ms,
            "attrs_string": {
                "cwd": "/workspace/demo-repo",
                "tool_name": "bash",
                "decision": "block",
                "rule_id": "deny_force_push",
            },
            "attrs_number": {"duration_ms": 12.0},
            "host": "smoke-host",
        }
        for idx, harness in enumerate(SMOKE_HARNESSES, start=1)
    ]
    canonical = [
        {
            "event_id": f"smoke-canon-{idx}",
            "schema": "ai.canonical.v1",
            "event_type": "tool_call",
            "ts": now_ms,
            "harness": harness,
            "harness_version": "1.0.0",
            "host_id": "smoke-host",
            "session_id": f"smoke-{harness}-root",
            "root_session_id": f"smoke-{harness}-root",
            "turn_id": f"turn-{idx}",
            "workdir": "/workspace/demo-repo",
            "source_mode": "hook",
            "payload_json": json.dumps({"tool": "bash", "outcome": "succeeded"}),
        }
        for idx, harness in enumerate(SMOKE_HARNESSES, start=1)
    ]
    labels = [
        {
            "harness": harness,
            "session_id": f"smoke-{harness}-root",
            "prompt_key": f"pk-{idx}",
            "prompt_id": f"pid-{idx}",
            "ts": now_iso,
            "prompt_length": 48,
            "attempts": 1,
            "status": "ok",
            "reason": "",
            "task_type": "bugfix",
            "task_type_confidence": 0.9,
            "correction": 0.0,
            "correction_kind": "",
            "sentiment": "neutral",
            "sentiment_confidence": 0.85,
            "classifier_model": "smoke-judge",
            "classifier_version": 2,
            "classified_at": now_ms,
        }
        for idx, harness in enumerate(SMOKE_HARNESSES, start=1)
    ]
    probes = [
        {
            "run_id": f"smoke-probe-{idx}",
            "ts": now_ms,
            "suite_version": "v1",
            "probe_id": "verify_after_edit",
            "harness": harness,
            "harness_version": "1.0.0",
            "model": "claude-sonnet-4-5",
            "response_model": "claude-sonnet-4-5",
            "effort": "medium",
            "passed": 1,
            "proactive_passed": 1,
            "read_before_edit": 1,
            "verified_after_edit": 1,
            "score": 1.0,
            "duration_seconds": 4.2,
            "model_steps": 3,
            "details_json": "{}",
            "execution_status": "ok",
        }
        for idx, harness in enumerate(SMOKE_HARNESSES, start=1)
    ]
    return [
        _json_insert("hook_events", hooks),
        _json_insert("canonical_events", canonical),
        _json_insert("prompt_labels", labels),
        _json_insert("probe_runs", probes),
    ]


def _rollup_rows(now: datetime) -> list[dict[str, object]]:
    recent_day = (now - timedelta(days=1)).strftime("%Y-%m-%d")
    prior_day = (now - timedelta(days=21)).strftime("%Y-%m-%d")
    rows: list[dict[str, object]] = []
    for day in (recent_day, prior_day):
        for harness in SMOKE_HARNESSES:
            rows.append({
                "date": day,
                "project_bucket": "demo-repo",
                "bucket_class": "code_repo",
                "harness": harness,
                "model": "claude-sonnet-4-5",
                "effort": "medium",
                "service_tier": "standard",
                "is_clean_interactive": 1,
                "tasks": 4,
                "sessions": 2,
                "structural_clean_tasks": 4,
                "edited_source_tasks": 3,
                "verified_tasks": 3,
                "tool_calls": 16,
                "explicit_outcome_calls": 16,
                "failed_tool_calls": 1,
                "input_tokens": 24000,
                "cached_input": 18000,
                "output_tokens": 4000,
                "cost_usd": 0.12,
                "duration_seconds": 45.0,
                "session_ids": [f"smoke-{harness}-root"],
            })
    return rows


def build_seed_statements(now: datetime | None = None) -> list[str]:
    """Build synthetic seed inserts + snapshot population SQL across all harnesses."""
    ref = (now or datetime.now(UTC)).astimezone(UTC)
    now_iso = ref.strftime("%Y-%m-%d %H:%M:%S.000000000")
    now_ms = ref.strftime("%Y-%m-%d %H:%M:%S.000")

    statements: list[str] = [
        _json_insert("spans", _span_rows(now_iso)),
        _json_insert("logs", _log_rows(now_iso)),
        *_aux_inserts(now_iso, now_ms),
        (
            "INSERT INTO introspection.session_buckets_cache "
            "SELECT * FROM introspection.session_buckets"
        ),
    ]
    primary_snaps = [s for s in schema.SNAPSHOTS if not s.upstream_views()]
    composite_snaps = [s for s in schema.SNAPSHOTS if s.upstream_views()]
    for snap in (*primary_snaps, *composite_snaps):
        statements.append(
            f"INSERT INTO introspection.{snap.view}_recent SELECT * FROM introspection.{snap.view}"
        )
    statements.append(_json_insert("daily_anchor_rollups", _rollup_rows(ref)))
    return statements
