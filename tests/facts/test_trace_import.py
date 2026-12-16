"""Deterministic T1 unit tests for local harness trace import."""

from __future__ import annotations

import json
import os
from datetime import UTC, datetime
from pathlib import Path

import pytest

from agent_introspection.facts import (
    store as facts,
    trace_import,
    trace_import_agy,
    trace_import_claude,
    trace_import_codex,
    trace_import_omp,
    trace_import_rows as rows,
    trace_import_sanitize as san,
)
from tests.support.trace_import_fixtures import (
    SAMPLE_EMAIL,
    SAMPLE_SECRET,
    make_agy_fixture,
    make_claude_fixture,
    make_codex_fixture,
    make_omp_fixture,
)

_FIXED_NOW = datetime(2026, 6, 15, 12, 0, 0, tzinfo=UTC)


def _assert_sanitized_session(parsed: rows.ParsedSession) -> None:
    for table_name, items, forbidden in (
        ("spans", parsed.spans, san.SPAN_FORBIDDEN_KEYS),
        ("logs", parsed.logs, san.LOG_FORBIDDEN_KEYS),
        ("hook_events", parsed.hook_events, san.HOOK_FORBIDDEN_KEYS),
    ):
        for row in items:
            attrs = row["attrs_string"]
            for key, val in attrs.items():
                assert key not in forbidden, f"{table_name} emitted forbidden key {key!r}"
                assert SAMPLE_SECRET not in val, f"{table_name}.{key} leaked secret"
                assert SAMPLE_EMAIL not in val, f"{table_name}.{key} leaked email"
                assert "/Users/alice" not in val, f"{table_name}.{key} leaked raw home path"
                if key not in ("x.targets", "targets"):
                    assert len(val.encode("utf-8")) <= 512, (
                        f"{table_name}.{key} exceeded 512 UTF-8 bytes"
                    )
            if table_name == "spans":
                assert len(row["status_message"].encode("utf-8")) <= 120
                assert "/Users/alice" not in row["status_message"]
                assert SAMPLE_SECRET not in row["status_message"]
            if "failure_signature" in attrs:
                assert len(attrs["failure_signature"]) <= 80


def test_parse_claude_dedups_streamed_messages_and_sanitizes(tmp_path: Path) -> None:
    path = make_claude_fixture(tmp_path)
    opts = rows.ParseOptions(host_name="devbox")
    parsed = trace_import_claude.parse_claude_file(path, opts)
    assert parsed is not None
    _assert_sanitized_session(parsed)

    assert parsed.session_id == "sess-claude-1"
    assert parsed.turns == 2
    assert parsed.model_calls == 2
    assert parsed.tool_calls == 1

    api_logs = [row for row in parsed.logs if row["event_name"] == "api_request"]
    assert len(api_logs) == 2
    first_api = api_logs[0]
    assert first_api["attrs_number"]["output_tokens"] == pytest.approx(95.0)
    assert first_api["attrs_number"]["cache_creation_5m_tokens"] == pytest.approx(300.0)
    assert first_api["attrs_string"]["effort"] == "high"
    assert first_api["attrs_string"]["speed"] == "standard"

    prompt_logs = [row for row in parsed.logs if row["event_name"] == "user_prompt"]
    assert all(row["attrs_string"]["x.prompt_redacted"] == "1" for row in prompt_logs)
    assert all(row["attrs_string"]["prompt_status"] == "REDACTED" for row in prompt_logs)

    hook_types = [row["event_type"] for row in parsed.hook_events]
    assert hook_types.count("turn_stop") == 1
    assert "tool_failure" in hook_types
    assert "subagent_start" in hook_types

    parsed_again = trace_import_claude.parse_claude_file(path, opts)
    assert parsed_again is not None
    assert [s["span_id"] for s in parsed.spans] == [s["span_id"] for s in parsed_again.spans]
    assert [lg["log_id"] for lg in parsed.logs] == [lg["log_id"] for lg in parsed_again.logs]
    assert [h["event_id"] for h in parsed.hook_events] == [
        h["event_id"] for h in parsed_again.hook_events
    ]


def test_parse_codex_prefers_token_usage_record_and_dedups_fallback(tmp_path: Path) -> None:
    opts = rows.ParseOptions(host_name="devbox")
    preferred = trace_import_codex.parse_codex_file(make_codex_fixture(tmp_path), opts)
    assert preferred is not None
    _assert_sanitized_session(preferred)
    assert preferred.harness == "codex_cli_rs"
    assert preferred.model_calls == 1
    sse_logs = [lg for lg in preferred.logs if lg["event_name"] == "codex.sse_event"]
    assert len(sse_logs) == 1
    assert sse_logs[0]["attrs_number"]["input_token_count"] == pytest.approx(1200.0)
    assert sse_logs[0]["attrs_number"]["cached_token_count"] == pytest.approx(900.0)
    assert sse_logs[0]["attrs_number"]["reasoning_token_count"] == pytest.approx(45.0)

    fallback = trace_import_codex.parse_codex_file(
        make_codex_fixture(tmp_path, with_token_record=False), opts
    )
    assert fallback is not None
    _assert_sanitized_session(fallback)
    fb_sse = [lg for lg in fallback.logs if lg["event_name"] == "codex.sse_event"]
    assert len(fb_sse) == 1
    assert fb_sse[0]["attrs_number"]["input_token_count"] == pytest.approx(1000.0)


def test_parse_omp_converts_total_input_and_ttft_seconds(tmp_path: Path) -> None:
    parsed = trace_import_omp.parse_omp_file(
        make_omp_fixture(tmp_path), rows.ParseOptions(host_name="devbox")
    )
    assert parsed is not None
    _assert_sanitized_session(parsed)
    chat_spans = [s for s in parsed.spans if s["name"] == "chat"]
    assert len(chat_spans) == 1
    nums = chat_spans[0]["attrs_number"]
    assert nums["gen_ai.usage.input_tokens"] == pytest.approx(3700.0)
    assert nums["gen_ai.usage.cache_read.input_tokens"] == pytest.approx(3000.0)
    assert nums["gen_ai.usage.cache_creation.input_tokens"] == pytest.approx(500.0)
    assert nums["gen_ai.response.time_to_first_chunk"] == pytest.approx(0.65)
    assert chat_spans[0]["attrs_string"]["pi.gen_ai.request.reasoning.effort"] == "high"
    assert any(h["event_type"] == "tool_failure" for h in parsed.hook_events)


def test_parse_agy_reads_parent_db_and_caps_tool_targets(tmp_path: Path) -> None:
    parsed = trace_import_agy.parse_agy_file(
        make_agy_fixture(tmp_path), rows.ParseOptions(host_name="devbox")
    )
    assert parsed is not None
    _assert_sanitized_session(parsed)
    planner = [s for s in parsed.spans if s["name"] == "chat"]
    assert len(planner) == 1
    assert planner[0]["attrs_number"]["gen_ai.usage.input_tokens"] == pytest.approx(4300.0)
    assert planner[0]["attrs_number"]["agy.usage.uncached_input_tokens"] == pytest.approx(300.0)
    assert planner[0]["attrs_string"]["agy.parent_conversation_id"] == "agy-parent-0"
    tool_spans = [s for s in parsed.spans if s["name"] == "execute_tool run_command"]
    assert len(tool_spans) == 1
    assert len(tool_spans[0]["attrs_string"]["agy.tool.targets"]) <= 512
    assert tool_spans[0]["has_error"] is True


def test_discover_sources_respects_overrides_no_defaults_and_window(tmp_path: Path) -> None:
    claude = make_claude_fixture(tmp_path)
    codex = make_codex_fixture(tmp_path)
    make_omp_fixture(tmp_path)
    make_agy_fixture(tmp_path)
    old_mtime = datetime(2025, 1, 1, tzinfo=UTC).timestamp()
    recent_mtime = datetime(2026, 6, 14, tzinfo=UTC).timestamp()
    os.utime(claude, (old_mtime, old_mtime))
    os.utime(codex, (recent_mtime, recent_mtime))

    report = trace_import.discover_sources(
        trace_import.ImportOptions(home_dir=tmp_path, env={}, days=30, now=_FIXED_NOW)
    )
    assert report["schema_version"] == trace_import.SCHEMA_VERSION
    by_h = {item["harness"]: item for item in report["harnesses"]}
    assert by_h["claude-code"]["total_files"] == 1
    assert by_h["claude-code"]["eligible_files"] == 0
    assert by_h["codex"]["eligible_files"] == 1
    assert by_h["oh-my-pi"]["eligible_files"] == 1
    assert by_h["antigravity-cli"]["eligible_files"] == 1

    custom = trace_import.discover_sources(
        trace_import.ImportOptions(
            sources=(trace_import.SourceOverride("claude-code", claude),),
            use_defaults=False,
            days=0,
            now=_FIXED_NOW,
        )
    )
    by_c = {item["harness"]: item for item in custom["harnesses"]}
    assert by_c["claude-code"]["eligible_files"] == 1
    assert by_c["claude-code"]["roots"][0]["origin"] == "agreed"
    assert by_c["codex"]["roots"] == []


def test_import_traces_dry_run_dedup_inserts_and_refresh(tmp_path: Path) -> None:
    make_claude_fixture(tmp_path)
    make_codex_fixture(tmp_path)
    make_omp_fixture(tmp_path)
    make_agy_fixture(tmp_path)

    queries: list[str] = []
    existing_sids: set[str] = set()

    def fake_run(sql: str) -> str:
        queries.append(sql)
        if "FROM system.tables" in sql:
            return "\n".join(json.dumps({"name": t}) for t in ("spans", "logs", "hook_events"))
        if "SELECT DISTINCT sid" in sql:
            return "\n".join(json.dumps({"sid": s}) for s in sorted(existing_sids))
        if "SELECT DISTINCT toString(d) AS day" in sql:
            return json.dumps({"day": "2026-06-10"})
        return ""

    dry = trace_import.import_traces(
        fake_run,
        trace_import.ImportOptions(
            home_dir=tmp_path,
            env={},
            days=30,
            host_name="devbox",
            dry_run=True,
            now=_FIXED_NOW,
        ),
    )
    assert dry["mode"] == "dry_run"
    assert dry["totals"]["sessions_imported"] == 4
    assert not any(q.startswith("INSERT INTO") for q in queries)
    assert not any(q.startswith("SYSTEM REFRESH VIEW") for q in queries)

    queries.clear()
    live = trace_import.import_traces(
        fake_run,
        trace_import.ImportOptions(
            home_dir=tmp_path, env={}, days=30, host_name="devbox", now=_FIXED_NOW
        ),
    )
    assert live["mode"] == "import"
    assert live["totals"]["sessions_imported"] == 4
    assert any(q.startswith("INSERT INTO introspection.spans") for q in queries)
    assert any(q.startswith("INSERT INTO introspection.logs") for q in queries)
    assert any(q.startswith("INSERT INTO introspection.hook_events") for q in queries)
    assert any(q.startswith("SYSTEM REFRESH VIEW introspection.refresh_") for q in queries)
    assert live["refresh"]["archive_rollups"] is None
    assert not any("SELECT DISTINCT toString(d) AS day" in q for q in queries)

    existing_sids.update({"sess-claude-1", "codex-sess-1", "omp-sess-1", "agy-child-1"})
    queries.clear()
    second = trace_import.import_traces(
        fake_run,
        trace_import.ImportOptions(
            home_dir=tmp_path, env={}, days=30, host_name="devbox", now=_FIXED_NOW
        ),
    )
    assert second["totals"]["sessions_imported"] == 0
    assert second["totals"]["sessions_skipped_existing"] == 4
    assert not any(q.startswith("INSERT INTO") for q in queries)

    queries.clear()
    archive_now = datetime(2026, 12, 15, 12, 0, 0, tzinfo=UTC)
    archived = trace_import.import_traces(
        fake_run,
        trace_import.ImportOptions(
            home_dir=tmp_path,
            env={},
            days=0,
            host_name="devbox",
            include_existing=True,
            now=archive_now,
        ),
    )
    assert archived["refresh"]["archive_rollups"]["days_processed"] == 1
    assert any("INSERT INTO introspection.daily_anchor_rollups" in q for q in queries)


def test_import_traces_errors_when_tables_missing(tmp_path: Path) -> None:
    def missing_tables(_sql: str) -> str:
        return json.dumps({"name": "spans"})

    with pytest.raises(facts.FactsError, match="introspection tables missing"):
        trace_import.import_traces(
            missing_tables, trace_import.ImportOptions(home_dir=tmp_path, env={}, days=30)
        )


def test_resolve_window_rejects_invalid_combinations() -> None:
    with pytest.raises(ValueError, match="either --days or --since"):
        trace_import.resolve_window(trace_import.ImportOptions(days=7, since="2026-06-01"))
    with pytest.raises(ValueError, match="--days must be >= 0"):
        trace_import.resolve_window(trace_import.ImportOptions(days=-1))
    with pytest.raises(ValueError, match="--since must not be later than --until"):
        trace_import.resolve_window(
            trace_import.ImportOptions(since="2026-06-10", until="2026-06-01")
        )


def test_real_world_regressions_utf8_bytes_home_anchor_omp_changes_and_codex_dur(
    tmp_path: Path,
) -> None:
    # Multi-byte Unicode box-drawing chars must stay within UTF-8 byte caps for ClickHouse length()
    box = "─" * 100
    assert len(san.sanitize_text(box, max_chars=120).encode("utf-8")) <= 120

    # Display paths preserve embedded /home/projects inside an Orca profile path
    orca_path = "/Users/alice/Library/Application Support/orca/claude-profiles/id1/home/projects"
    display = san.sanitize_display_path(orca_path, max_chars=240)
    assert display.endswith("/orca/claude-profiles/id1/home/projects")
    assert "/Users/alice" not in display

    # ClickHouse attrs scrub embedded /home/<seg> to match record-route.ts HOME_PATH parity
    assert "/home/" not in san.sanitize_text(orca_path, max_chars=240)
    scrubbed_map = san.sanitize_attr_map(
        {"targets": json.dumps([orca_path])},
        san.HOOK_FORBIDDEN_KEYS,
        unlimited_keys=frozenset(("targets",)),
    )
    assert "/home/" not in scrubbed_map["targets"]
    assert "/Users/alice" not in scrubbed_map["targets"]

    # Antigravity fast discovery finds brain transcripts without descending into steps/
    agy_brain = tmp_path / ".gemini" / "antigravity-cli" / "brain"
    real_t = agy_brain / "conv-1" / ".system_generated" / "logs" / "transcript.jsonl"
    real_t.parent.mkdir(parents=True, exist_ok=True)
    real_t.write_text("{}\n", encoding="utf-8")
    decoy_t = agy_brain / "conv-1" / ".system_generated" / "steps" / "1" / "transcript.jsonl"
    decoy_t.parent.mkdir(parents=True, exist_ok=True)
    decoy_t.write_text("{}\n", encoding="utf-8")
    agy_disc = trace_import.discover_sources(
        trace_import.ImportOptions(
            harnesses=("antigravity-cli",), home_dir=tmp_path, env={}, days=0, now=_FIXED_NOW
        )
    )
    assert agy_disc["totals"]["files"] == 1

    # omp changes.jsonl sidecars are excluded from discovery
    omp_dir = tmp_path / ".omp" / "agent" / "sessions" / "proj"
    omp_dir.mkdir(parents=True, exist_ok=True)
    (omp_dir / "changes.jsonl").write_text('{"type":"change"}\n', encoding="utf-8")
    disc = trace_import.discover_sources(
        trace_import.ImportOptions(
            harnesses=("oh-my-pi",), home_dir=tmp_path, env={}, days=0, now=_FIXED_NOW
        )
    )
    assert disc["totals"]["files"] == 0

    # Codex sampling span measures from tool output (09:00:06) to token_usage_record (09:00:08.500)
    parsed = trace_import_codex.parse_codex_file(
        make_codex_fixture(tmp_path), rows.ParseOptions(host_name="devbox")
    )
    assert parsed is not None
    sampling = [s for s in parsed.spans if s["name"] == "run_sampling_request"]
    assert len(sampling) == 1
    assert sampling[0]["duration_ns"] == 2_500_000_000


def test_parse_codex_reconciles_fallback_and_explicit_usage_per_turn(tmp_path: Path) -> None:
    trace = tmp_path / "codex-mixed.jsonl"
    records = [
        {
            "timestamp": "2026-06-10T09:00:00.000Z",
            "type": "session_meta",
            "payload": {"id": "codex-mixed-1", "cwd": "/tmp/repo", "originator": "codex_cli_rs"},
        },
        {
            "timestamp": "2026-06-10T09:00:01.000Z",
            "type": "turn_context",
            "payload": {"turn_id": "t-old", "model": "gpt-5.4"},
        },
        {
            "timestamp": "2026-06-10T09:00:03.000Z",
            "type": "event_msg",
            "payload": {
                "type": "token_count",
                "turn_id": "t-old",
                "info": {
                    "last_token_usage": {"input_tokens": 1000, "output_tokens": 120},
                    "total_token_usage": {
                        "input_tokens": 1000,
                        "output_tokens": 120,
                        "total_tokens": 1120,
                    },
                },
            },
        },
        {
            "timestamp": "2026-06-10T09:01:00.000Z",
            "type": "turn_context",
            "payload": {"turn_id": "t-new", "model": "gpt-5.4"},
        },
        {
            "timestamp": "2026-06-10T09:01:02.000Z",
            "type": "event_msg",
            "payload": {
                "type": "token_count",
                "turn_id": "t-new",
                "info": {
                    "last_token_usage": {"input_tokens": 999, "output_tokens": 99},
                    "total_token_usage": {
                        "input_tokens": 1999,
                        "output_tokens": 219,
                        "total_tokens": 2218,
                    },
                },
            },
        },
        {
            "timestamp": "2026-06-10T09:01:03.000Z",
            "type": "token_usage_record",
            "payload": {
                "turn_id": "t-new",
                "response_id": "resp-2",
                "usage": {"input_tokens": 1200, "output_tokens": 240},
            },
        },
    ]
    trace.write_text("\n".join(json.dumps(r) for r in records) + "\n", encoding="utf-8")
    parsed = trace_import_codex.parse_codex_file(trace, rows.ParseOptions(host_name="devbox"))
    assert parsed is not None
    assert parsed.turns == 2
    assert parsed.model_calls == 2
    sse_logs = [log for log in parsed.logs if log["event_name"] == "codex.sse_event"]
    assert [log["attrs_number"]["input_token_count"] for log in sse_logs] == [1000.0, 1200.0]
