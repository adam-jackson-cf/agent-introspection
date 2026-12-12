from __future__ import annotations

import json
from datetime import UTC, datetime, timedelta

import pytest

from agent_introspection.diagnosis.fault_linkage import (
    EntityChange,
    FaultLinkageRecord,
    GitFollowupCommit,
    TelemetryFailureEvent,
    format_timestamp_utc,
    link_faults,
    parse_timestamp_utc,
    summarize_fault_linkage,
)

BASE_DT = datetime(2026, 11, 1, 12, 0, 0, tzinfo=UTC)


def _ts(delta: timedelta = timedelta()) -> str:
    return format_timestamp_utc((BASE_DT + delta).timestamp())


def test_window_boundaries_and_zero_backward_leakage() -> None:
    entity = EntityChange(
        project_bucket="agent-introspection",
        commit_sha="c000",
        commit_ts=_ts(),
        file_path="./src/app.py",
        qualified_name="app.run",
        change_type="created",
        cognitive_delta=3,
        sloc_delta=25,
        session_id="s0",
        harness="claude-code",
        model="claude-sonnet-4-6",
        effort="high",
        post_compaction=False,
        commit_author_mode="agent_matched",
    )

    events = [
        # Strictly excluded: before commit_ts and exactly equal to commit_ts
        TelemetryFailureEvent(
            "agent-introspection", "src/app.py", _ts(timedelta(seconds=-1)), "tool_failure", "s_pre"
        ),
        TelemetryFailureEvent(
            "agent-introspection", "src/app.py", _ts(timedelta(seconds=0)), "tool_failure", "s_eq"
        ),
        # Included in 24h, 7d, 30d: +1s and exact +24h
        TelemetryFailureEvent(
            "agent-introspection", "src/app.py", _ts(timedelta(seconds=1)), "AE-01", "s1"
        ),
        TelemetryFailureEvent(
            "agent-introspection", "src/app.py", _ts(timedelta(hours=24)), "user_correction", "s1"
        ),
        # Excluded from 24h, included in 7d and 30d: +24h+1s and exact +7d
        TelemetryFailureEvent(
            "agent-introspection",
            "src/app.py",
            _ts(timedelta(hours=24, seconds=1)),
            "verify_failure",
            "s2",
        ),
        TelemetryFailureEvent(
            "agent-introspection", "src/app.py", _ts(timedelta(days=7)), "build_error", "s3"
        ),
        # Excluded from 7d, included in 30d: +7d+1s and exact +30d
        TelemetryFailureEvent(
            "agent-introspection",
            "src/app.py",
            _ts(timedelta(days=7, seconds=1)),
            "AE-04",
            "s4",
        ),
        TelemetryFailureEvent(
            "agent-introspection", "src/app.py", _ts(timedelta(days=30)), "AE-05", "s5"
        ),
        # Excluded from all windows: +30d+1s
        TelemetryFailureEvent(
            "agent-introspection",
            "src/app.py",
            _ts(timedelta(days=30, seconds=1)),
            "tool_failure",
            "s6",
        ),
        # Unrelated bucket and unrelated file must never leak
        TelemetryFailureEvent(
            "other-repo", "src/app.py", _ts(timedelta(hours=2)), "tool_failure", "s_other_bucket"
        ),
        TelemetryFailureEvent(
            "agent-introspection",
            "src/other.py",
            _ts(timedelta(hours=2)),
            "tool_failure",
            "s_other_file",
        ),
        # Symbol-scoped event targeting a different symbol in same file must not match
        TelemetryFailureEvent(
            "agent-introspection",
            "src/app.py",
            _ts(timedelta(hours=3)),
            "build_error",
            "s_other_sym",
            qualified_name="app.other_fn",
        ),
        # Symbol-scoped event targeting app.run MUST match
        TelemetryFailureEvent(
            "agent-introspection",
            "src/app.py",
            _ts(timedelta(hours=4)),
            "build_error",
            "s_sym",
            qualified_name="app.run",
        ),
    ]

    commits = [
        # Pre-commit and exact-timestamp commits excluded
        GitFollowupCommit(
            "agent-introspection",
            "c_pre",
            _ts(timedelta(seconds=-10)),
            "src/app.py",
            is_revert_or_fixup=True,
            churn_lines=50,
            session_id="s_pre",
        ),
        GitFollowupCommit(
            "agent-introspection",
            "c_eq",
            _ts(timedelta(seconds=0)),
            "src/app.py",
            is_revert_or_fixup=True,
            churn_lines=50,
            session_id="s_eq",
        ),
        # 24h fixup commit
        GitFollowupCommit(
            "agent-introspection",
            "c1",
            _ts(timedelta(hours=12)),
            "src/app.py",
            is_revert_or_fixup=True,
            churn_lines=14,
            session_id="s1",
        ),
        # 7d follow-up non-revert commit
        GitFollowupCommit(
            "agent-introspection",
            "c2",
            _ts(timedelta(days=3)),
            "src/app.py",
            is_revert_or_fixup=False,
            churn_lines=20,
            session_id="s2",
        ),
        # 30d revert commit
        GitFollowupCommit(
            "agent-introspection",
            "c3",
            _ts(timedelta(days=20)),
            "src/app.py",
            is_revert_or_fixup=True,
            churn_lines=30,
            session_id="s5",
        ),
        # Beyond 30d excluded
        GitFollowupCommit(
            "agent-introspection",
            "c4",
            _ts(timedelta(days=30, seconds=1)),
            "src/app.py",
            is_revert_or_fixup=True,
            churn_lines=100,
            session_id="s9",
        ),
    ]

    records = link_faults([entity], events, commits)
    assert len(records) == 1
    rec = records[0]

    assert rec.file_path == "src/app.py"
    assert rec.window_24h.tool_failures == 1
    assert rec.window_24h.user_corrections == 1
    assert rec.window_24h.verify_failures == 0
    assert rec.window_24h.build_errors == 1
    assert rec.window_24h.reverts_or_fixups == 1
    assert rec.window_24h.followup_commits == 1
    assert rec.window_24h.rework_churn_lines == 14
    assert rec.window_24h.distinct_sessions_to_stabilize == 2  # s1, s_sym

    assert rec.window_7d.tool_failures == 1
    assert rec.window_7d.user_corrections == 1
    assert rec.window_7d.verify_failures == 1
    assert rec.window_7d.build_errors == 2
    assert rec.window_7d.reverts_or_fixups == 1
    assert rec.window_7d.followup_commits == 2
    assert rec.window_7d.rework_churn_lines == 34
    assert rec.window_7d.distinct_sessions_to_stabilize == 4  # s1, s_sym, s2, s3

    assert rec.window_30d.tool_failures == 1
    assert rec.window_30d.user_corrections == 1
    assert rec.window_30d.verify_failures == 2
    assert rec.window_30d.build_errors == 3
    assert rec.window_30d.reverts_or_fixups == 2
    assert rec.window_30d.followup_commits == 3
    assert rec.window_30d.rework_churn_lines == 64
    assert rec.window_30d.distinct_sessions_to_stabilize == 6  # s1, s_sym, s2, s3, s4, s5

    payload = rec.to_dict()
    encoded = json.dumps(payload)
    assert '"windows"' in encoded
    assert payload["windows"]["24h"]["reverts_or_fixups"] == 1
    assert payload["windows"]["30d"]["rework_churn_lines"] == 64


def test_symbol_named_followup_commits_only_count_against_their_symbol() -> None:
    entities = [
        EntityChange("repo", "c0", _ts(), "src/billing.py", "billing.charge"),
        EntityChange("repo", "c0", _ts(), "src/billing.py", "billing.refund"),
        EntityChange(
            "repo", "c_refund", _ts(timedelta(hours=2)), "src/billing.py", "billing.refund"
        ),
    ]
    commits = [
        GitFollowupCommit(
            "repo",
            "c_refund",
            _ts(timedelta(hours=2)),
            "src/billing.py",
            is_revert_or_fixup=True,
            churn_lines=10,
            session_id="s_refund",
            qualified_name="billing.refund",
        ),
        GitFollowupCommit(
            "repo",
            "c_file",
            _ts(timedelta(hours=3)),
            "src/billing.py",
            churn_lines=5,
            session_id="s_file",
        ),
    ]

    by_symbol = {
        rec.qualified_name: rec
        for rec in link_faults(entities, (), commits)
        if rec.commit_sha == "c0"
    }

    charge = by_symbol["billing.charge"].window_24h
    assert charge.followup_commits == 1
    assert charge.reverts_or_fixups == 0
    assert charge.rework_churn_lines == 5
    assert charge.distinct_sessions_to_stabilize == 1
    refund = by_symbol["billing.refund"].window_24h
    assert refund.followup_commits == 2
    assert refund.reverts_or_fixups == 1
    assert refund.rework_churn_lines == 15
    assert refund.distinct_sessions_to_stabilize == 2


def test_complexity_ratchet_streak_and_refactor_reset() -> None:
    changes = [
        # Monotonic 3-step chain on fn_ratchet: +2 -> +3 -> +4, plus one beyond 30d (+9)
        EntityChange(
            "repo",
            "r0",
            _ts(timedelta(days=0)),
            "src/core.py",
            "core.fn_ratchet",
            cognitive_delta=2,
            sloc_delta=10,
            session_id="s1",
        ),
        EntityChange(
            "repo",
            "r1",
            _ts(timedelta(days=2)),
            "src/core.py",
            "core.fn_ratchet",
            cognitive_delta=3,
            sloc_delta=8,
            session_id="s2",
        ),
        EntityChange(
            "repo",
            "r2",
            _ts(timedelta(days=5)),
            "src/core.py",
            "core.fn_ratchet",
            cognitive_delta=4,
            sloc_delta=12,
            session_id="s3",
        ),
        EntityChange(
            "repo",
            "r3",
            _ts(timedelta(days=31)),
            "src/core.py",
            "core.fn_ratchet",
            cognitive_delta=9,
            sloc_delta=20,
            session_id="s4",
        ),
        # Broken chain on fn_refactored: +2 -> +3 -> -6 -> +2
        EntityChange(
            "repo",
            "b0",
            _ts(timedelta(days=0)),
            "src/core.py",
            "core.fn_refactored",
            cognitive_delta=2,
            sloc_delta=6,
            session_id="s1",
        ),
        EntityChange(
            "repo",
            "b1",
            _ts(timedelta(days=1)),
            "src/core.py",
            "core.fn_refactored",
            cognitive_delta=3,
            sloc_delta=7,
            session_id="s2",
        ),
        EntityChange(
            "repo",
            "b2",
            _ts(timedelta(days=4)),
            "src/core.py",
            "core.fn_refactored",
            cognitive_delta=-6,
            sloc_delta=-10,
            session_id="s3",
        ),
        EntityChange(
            "repo",
            "b3",
            _ts(timedelta(days=6)),
            "src/core.py",
            "core.fn_refactored",
            cognitive_delta=2,
            sloc_delta=5,
            session_id="s4",
        ),
    ]

    records = link_faults(changes)
    by_sha = {rec.commit_sha: rec for rec in records}

    # r0 sees r1 (+3) and r2 (+4) inside 30d; r3 is at +31d so excluded
    assert by_sha["r0"].complexity_ratchet_streak == 2
    assert by_sha["r0"].net_complexity_delta_30d == 7
    # r1 sees r2 (+4) and r3 (+9, which is +29d after r1!) inside its 30d window
    assert by_sha["r1"].complexity_ratchet_streak == 2
    assert by_sha["r1"].net_complexity_delta_30d == 13
    # r2 sees r3 (+9, +26d after r2)
    assert by_sha["r2"].complexity_ratchet_streak == 1
    assert by_sha["r2"].net_complexity_delta_30d == 9
    # r3 has no subsequent commits
    assert by_sha["r3"].complexity_ratchet_streak == 0
    assert by_sha["r3"].net_complexity_delta_30d == 0

    # b0 sees b1 (+3), then b2 (-6) breaks the ratchet streak before b3 (+2)
    assert by_sha["b0"].complexity_ratchet_streak == 1
    assert by_sha["b0"].net_complexity_delta_30d == -1
    # b1's very next commit b2 (-6) refactors down -> streak 0
    assert by_sha["b1"].complexity_ratchet_streak == 0
    assert by_sha["b1"].net_complexity_delta_30d == -4
    # b2 followed by b3 (+2)
    assert by_sha["b2"].complexity_ratchet_streak == 1
    assert by_sha["b2"].net_complexity_delta_30d == 2


def test_test_maintenance_drag_and_commit_deduplication() -> None:
    entities = [
        # Production symbol modified in c0 (session s1)
        EntityChange(
            "repo",
            "c0",
            _ts(timedelta(days=0)),
            "src/billing.py",
            "billing.charge",
            is_test_file=False,
            sloc_delta=15,
            session_id="s1",
        ),
        # Same-session follow-up test rewrite in c1 (+2h)
        EntityChange(
            "repo",
            "c1",
            _ts(timedelta(hours=2)),
            "tests/test_billing.py",
            "test_charge",
            is_test_file=True,
            sloc_delta=10,
            session_id="s1",
        ),
        # Follow-up commit c2 (+3d, session s2) modifies prod file + another test file
        EntityChange(
            "repo",
            "c2",
            _ts(timedelta(days=3)),
            "src/billing.py",
            "billing.charge",
            is_test_file=False,
            sloc_delta=5,
            gross_churn_lines=12,
            session_id="s2",
        ),
        EntityChange(
            "repo",
            "c2",
            _ts(timedelta(days=3)),
            "tests/test_billing_edge.py",
            "test_edge",
            is_test_file=True,
            sloc_delta=8,
            session_id="s2",
        ),
        # Unrelated session s9 modifies an unrelated test file -> must NOT count
        EntityChange(
            "repo",
            "c_unrel",
            _ts(timedelta(days=2)),
            "tests/test_unrelated.py",
            "test_x",
            is_test_file=True,
            sloc_delta=4,
            session_id="s9",
        ),
        # Follow-up commit c3 (+12d, session s3) touches prod file and rewrites a 3rd test file
        EntityChange(
            "repo",
            "c3",
            _ts(timedelta(days=12)),
            "src/billing.py",
            "billing.charge",
            is_test_file=False,
            sloc_delta=4,
            session_id="s3",
        ),
    ]
    # Also pass c2 and c3 as GitFollowupCommit (deduplication test + touched_test_files)
    commits = [
        GitFollowupCommit(
            "repo",
            "c2",
            _ts(timedelta(days=3)),
            "src/billing.py",
            is_revert_or_fixup=True,
            churn_lines=18,
            session_id="s2",
            touched_test_files=("tests/test_billing_edge.py",),
        ),
        GitFollowupCommit(
            "repo",
            "c3",
            _ts(timedelta(days=12)),
            "src/billing.py",
            is_revert_or_fixup=False,
            churn_lines=0,
            session_id="s3",
            touched_test_files=("tests/test_billing_integration.py",),
        ),
    ]

    records = link_faults(entities, followup_commits=commits)
    prod_c0 = records[0]
    test_c1 = records[1]

    # c2 appears in both entities and commits, must NOT be double-counted!
    assert prod_c0.window_7d.followup_commits == 1
    assert prod_c0.window_7d.reverts_or_fixups == 1
    assert prod_c0.window_7d.rework_churn_lines == 18  # commit churn_lines overrides entity churn
    assert prod_c0.window_30d.followup_commits == 2
    assert prod_c0.window_30d.rework_churn_lines == 22  # 18 (c2) + 4 (c3 entity abs(sloc_delta))

    # 7d drag: test_billing.py (same session s1) + test_billing_edge.py (co-edited in c2)
    assert prod_c0.test_maintenance_drag_7d == 2
    # 30d drag adds test_billing_integration.py from c3
    assert prod_c0.test_maintenance_drag_30d == 3
    # Test file entity itself always has 0 test maintenance drag
    assert test_c1.test_maintenance_drag_7d == 0
    assert test_c1.test_maintenance_drag_30d == 0


def test_mapping_coercion_and_provenance_stratification() -> None:
    raw_entities = [
        {
            "project_bucket": "scout",
            "commit_sha": "a1",
            "commit_ts": _ts(timedelta(days=0)),
            "file_path": "pkg/a.py",
            "qualified_name": "a.fn1",
            "change_type": "created",
            "cognitive_delta": 3,
            "sloc_delta": 20,
            "session_id": "s1",
            "harness": "claude-code",
            "model": "claude-opus-4-6",
            "effort": "high",
            "post_compaction": True,
            "commit_author_mode": "agent_matched",
        },
        {
            "project_bucket": "scout",
            "commit_sha": "a2",
            "commit_ts": _ts(timedelta(days=2)),
            "file_path": "pkg/a.py",
            "qualified_name": "a.fn1",
            "change_type": "modified",
            "cognitive_delta": 4,
            "sloc_delta": 10,
            "session_id": "s2",
            "harness": "claude-code",
            "model": "claude-opus-4-6",
            "effort": "high",
            "post_compaction": False,
            "commit_author_mode": "agent_matched",
        },
        {
            "project_bucket": "scout",
            "commit_sha": "b1",
            "commit_ts": _ts(timedelta(days=0)),
            "file_path": "pkg/b.py",
            "qualified_name": "b.fn1",
            "change_type": "created",
            "cognitive_delta": 1,
            "sloc_delta": 8,
            "session_id": "s3",
            "harness": "codex-app-server",
            "model": "gpt-5.4",
            "effort": "medium",
            "post_compaction": False,
            "commit_author_mode": "agent_matched",
        },
    ]
    raw_events = [
        {
            "project_bucket": "scout",
            "file_path": "pkg/a.py",
            "ts": _ts(timedelta(hours=5)),
            "event_kind": "verify_failure",
            "session_id": "s2",
        },
    ]
    raw_commits = [
        {
            "project_bucket": "scout",
            "commit_sha": "a_fix",
            "commit_ts": _ts(timedelta(hours=6)),
            "file_path": "pkg/a.py",
            "commit_kind": "fixup",
            "churn_lines": 9,
            "session_id": "s2",
        }
    ]

    records = link_faults(raw_entities, raw_events, raw_commits)
    assert all(isinstance(r, FaultLinkageRecord) for r in records)
    assert records[0].to_dict()["post_compaction"] is True

    summary = summarize_fault_linkage(records)
    assert summary["total_entities"] == 3
    assert len(summary["by_stratum"]) == 3

    post_comp_stratum = next(s for s in summary["by_stratum"] if s["post_compaction"] is True)
    assert post_comp_stratum["change_type"] == "created"
    assert post_comp_stratum["model"] == "claude-opus-4-6"
    assert post_comp_stratum["effort"] == "high"
    assert post_comp_stratum["harness"] == "claude-code"
    assert post_comp_stratum["windows"]["24h"]["any_fault_rate"] == pytest.approx(1.0)
    assert post_comp_stratum["windows"]["24h"]["revert_or_fixup_rate"] == pytest.approx(1.0)
    assert post_comp_stratum["ratchet_rate"] == pytest.approx(1.0)

    clean_stratum = next(s for s in summary["by_stratum"] if s["harness"] == "codex-app-server")
    assert clean_stratum["windows"]["30d"]["any_fault_rate"] == pytest.approx(0.0)
    assert clean_stratum["ratchet_rate"] == pytest.approx(0.0)

    empty_summary = summarize_fault_linkage([])
    assert empty_summary["total_entities"] == 0
    assert empty_summary["overall"]["windows"]["24h"]["any_fault_rate"] == pytest.approx(0.0)
    assert empty_summary["by_stratum"] == []


def test_timestamp_and_error_validation() -> None:
    epoch = parse_timestamp_utc(BASE_DT)
    assert parse_timestamp_utc(epoch) == epoch
    assert parse_timestamp_utc("2026-11-01T12:00:00") == epoch

    with pytest.raises(ValueError, match="Empty timestamp"):
        parse_timestamp_utc("   ")

    with pytest.raises(TypeError, match="Unsupported timestamp"):
        parse_timestamp_utc(None)  # type: ignore[arg-type]

    with pytest.raises(ValueError, match="Unsupported telemetry failure"):
        TelemetryFailureEvent.from_mapping({
            "project_bucket": "repo",
            "file_path": "a.py",
            "ts": _ts(),
            "event_kind": "unknown_kind",
        })

    rec = link_faults([
        EntityChange("repo", "c0", _ts(), "a.py", "a.f"),
    ])[0]
    assert rec.window_for("24h") == rec.window_24h
    assert rec.window_for("7d") == rec.window_7d
    assert rec.window_for("30d") == rec.window_30d
    with pytest.raises(ValueError, match="Unknown window"):
        rec.window_for("90d")


def test_summarize_fault_linkage_excludes_incomplete_windows_at_observation_cutoff() -> None:
    records = link_faults(
        [
            EntityChange("repo", "c_old", _ts(timedelta(days=0)), "a.py", "a.f"),
            EntityChange("repo", "c_mid", _ts(timedelta(days=25)), "a.py", "a.f"),
            EntityChange("repo", "c_new", _ts(timedelta(days=34)), "a.py", "a.f"),
        ],
        telemetry_events=[
            TelemetryFailureEvent("repo", "a.py", _ts(timedelta(days=2)), "verify_failure"),
            TelemetryFailureEvent("repo", "a.py", _ts(timedelta(days=27)), "verify_failure"),
        ],
    )
    cutoff = _ts(timedelta(days=35))
    summary = summarize_fault_linkage(records, observation_cutoff=cutoff)
    assert summary["observation_cutoff"] == cutoff
    overall_w = summary["overall"]["windows"]
    # c_old (day 0) and c_mid (day 25) have complete 7d windows by day 35; c_new (day 34) does not
    assert overall_w["7d"]["eligible_entities"] == 2
    assert overall_w["7d"]["excluded_incomplete_window"] == 1
    assert overall_w["7d"]["entities_with_any_fault"] == 2
    assert overall_w["7d"]["any_fault_rate"] == pytest.approx(1.0)
    # Only c_old (day 0) has a complete 30d window by day 35
    assert overall_w["30d"]["eligible_entities"] == 1
    assert overall_w["30d"]["excluded_incomplete_window"] == 2
    assert overall_w["30d"]["entities_with_any_fault"] == 1
    assert overall_w["30d"]["any_fault_rate"] == pytest.approx(1.0)
