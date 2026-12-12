from __future__ import annotations

import json
import sqlite3
from collections.abc import Sequence
from contextlib import closing
from pathlib import Path
from typing import Any

import pytest

from agent_introspection.diagnosis.bridges import (
    fetch_gh_pr_metadata,
    read_agent_rails_events,
    read_jev_guard_audit,
    read_session_jsonl_metadata,
)

CANARY_SECRETS_AND_TEXT: tuple[str, ...] = (
    "CANARY_RAW_USER_PROMPT_SECRET_DO_NOT_LEAK",
    "CANARY_ASSISTANT_PROSE_EXPLANATION",
    "CANARY_CODE_DIFF_LINE_42",
    "CANARY_PR_REVIEW_COMMENT_PROSE",
    "CANARY_PR_TITLE_PROSE",
    "CANARY_PR_BODY_PROSE",
    "CANARY_CHECK_OUTPUT_LOG",
    "CANARY_SHELL_COMMAND_PAYLOAD",
    "sk-canary1234567890abcdef",
    "ghp_CanarySecretToken1234567890",
    "AKIAIOSFODNN7CANARY1",
    "/Users/secretuser",
    "/home/secretuser",
)


def _assert_p5_clean(payload: dict[str, Any]) -> None:
    serialized = json.dumps(payload, sort_keys=True)
    for canary in CANARY_SECRETS_AND_TEXT:
        assert canary not in serialized, f"P5 privacy violation: leaked {canary!r}"


def test_read_agent_rails_events_jsonl_and_sqlite_p5_clean(tmp_path: Path) -> None:
    jsonl_path = tmp_path / "rails_audit.jsonl"
    jsonl_rows = [
        json.dumps({
            "ts": "2026-11-01T10:00:00Z",
            "repoDir": "/Users/secretuser/Projects/work/agent-introspection",
            "session_id": "sess-old",
            "rule_id": "rule.old",
            "decision": "allow",
            "hook_event": "PreToolUse",
            "latency_ms": 4.2,
            "prompt": "CANARY_RAW_USER_PROMPT_SECRET_DO_NOT_LEAK",
            "diff": "CANARY_CODE_DIFF_LINE_42",
        }),
        json.dumps({
            "timestamp": "2026-11-05T14:30:00Z",
            "workdir": "/Users/secretuser/Projects/work/agent-introspection-worktrees/feat-x",
            "sessionId": "sess-1",
            "ruleId": "rule.no_push",
            "decision": "DENY",
            "hookEvent": "PreToolUse",
            "duration_ms": 12.5,
            "message": "CANARY_ASSISTANT_PROSE_EXPLANATION",
            "command": "CANARY_SHELL_COMMAND_PAYLOAD sk-canary1234567890abcdef",
            "body": "CANARY_PR_BODY_PROSE",
        }),
        "{not valid json",
        json.dumps(["not-an-object"]),
    ]
    jsonl_path.write_text("\n".join(jsonl_rows) + "\n", encoding="utf-8")

    db_path = tmp_path / "rails_decisions.sqlite3"
    with closing(sqlite3.connect(db_path)) as conn:
        conn.execute(
            """
            CREATE TABLE decisions (
                id INTEGER PRIMARY KEY,
                created_at TEXT,
                repo_dir TEXT,
                session_id TEXT,
                rule_id TEXT,
                decision TEXT,
                hook_event TEXT,
                latency_ms REAL,
                raw_prompt TEXT,
                diff_body TEXT,
                command_text TEXT
            )
            """
        )
        conn.execute(
            """
            INSERT INTO decisions (
                created_at, repo_dir, session_id, rule_id, decision, hook_event,
                latency_ms, raw_prompt, diff_body, command_text
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                "2026-11-06T09:00:00Z",
                "/home/secretuser/Projects/work/raidar",
                "sess-2",
                "rule.force_ask",
                "force_ask",
                "PreToolUse",
                7.75,
                "CANARY_RAW_USER_PROMPT_SECRET_DO_NOT_LEAK",
                "CANARY_CODE_DIFF_LINE_42",
                "ghp_CanarySecretToken1234567890",
            ),
        )
        # Row with a secret accidentally placed in rule_id must be redacted
        conn.execute(
            """
            INSERT INTO decisions (
                created_at, repo_dir, session_id, rule_id, decision, hook_event,
                latency_ms, raw_prompt, diff_body, command_text
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                "2026-11-06T10:00:00Z",
                "/Users/secretuser/unknown/private",
                "sess-3",
                "sk-canary1234567890abcdef",
                "allow",
                "PostToolUse",
                1.5,
                "CANARY_RAW_USER_PROMPT_SECRET_DO_NOT_LEAK",
                "CANARY_CODE_DIFF_LINE_42",
                "AKIAIOSFODNN7CANARY1",
            ),
        )
        conn.commit()

    missing_path = tmp_path / "does_not_exist.jsonl"
    result = read_agent_rails_events(
        [jsonl_path, db_path, missing_path],
        since="2026-11-02T00:00:00Z",
    )

    _assert_p5_clean(result)
    assert result["bridge"] == "agent_rails"
    assert result["status"] == "partial"
    assert result["sources_requested"] == 3
    assert result["sources_found"] == 2
    assert result["sources_missing"] == 1
    assert result["malformed_rows"] == 2
    assert result["event_count"] == 3

    first, second, third = result["events"]
    assert first == {
        "ts": "2026-11-05T14:30:00Z",
        "project_bucket": "agent-introspection",
        "session_id": "sess-1",
        "rule_id": "rule.no_push",
        "decision": "deny",
        "hook_event": "PreToolUse",
        "latency_ms": 12.5,
    }
    assert second["project_bucket"] == "raidar"
    assert second["decision"] == "force_ask"
    assert third["project_bucket"] == "unattributed"
    assert third["rule_id"] == "[redacted]"
    assert result["summary"]["by_decision"] == {"allow": 1, "deny": 1, "force_ask": 1}


def test_read_agent_rails_events_missing_sources(tmp_path: Path) -> None:
    missing = tmp_path / "Users" / "secretuser" / "missing.jsonl"
    result = read_agent_rails_events([missing])
    _assert_p5_clean(result)
    assert result["status"] == "missing"
    assert result["event_count"] == 0
    assert result["events"] == []
    assert result["sources_missing"] == 1


def test_read_jev_guard_audit_correlates_labels_and_strips_state(tmp_path: Path) -> None:
    root = tmp_path / "jev-audit"
    policy_dir = root / "scope-guard"
    policy_dir.mkdir(parents=True)

    daily_file = policy_dir / "2026-11-10.jsonl"
    daily_file.write_text(
        "\n".join([
            json.dumps({
                "id": "ev-1",
                "ts": "2026-11-10T08:00:00Z",
                "decision": "BLOCK",
                "score": 0.91234,
                "shadow_mode": True,
                "latency_ms": 43.2,
                "input": {"prompt": "CANARY_RAW_USER_PROMPT_SECRET_DO_NOT_LEAK"},
                "state": "CANARY_ASSISTANT_PROSE_EXPLANATION",
                "text": "CANARY_CODE_DIFF_LINE_42",
                "token": "ghp_CanarySecretToken1234567890",
            }),
            json.dumps({
                "id": "ev-2",
                # Exercises date-stem fallback when ts is omitted
                "decision": "allow",
                "score": 0.12,
                "label": "clean",
                "shadow_mode": False,
                "duration_ms": 18.0,
                "prompt": "/Users/secretuser/secret.txt",
            }),
            "corrupted-line",
        ])
        + "\n",
        encoding="utf-8",
    )

    # Older file excluded by since
    old_file = policy_dir / "2026-10-01.jsonl"
    old_file.write_text(
        json.dumps({"ts": "2026-10-01T00:00:00Z", "decision": "allow", "score": 0.05}) + "\n",
        encoding="utf-8",
    )

    labels_file = root / "labels.jsonl"
    labels_file.write_text(
        json.dumps({
            "event_id": "ev-1",
            "ts": "2026-11-10T09:00:00Z",
            "policy": "scope-guard",
            "decision": "block",
            "human_label": "true_positive",
            "shadow_mode": True,
            "latency_ms": 0.0,
            "notes": "CANARY_PR_REVIEW_COMMENT_PROSE",
            "prompt": "CANARY_RAW_USER_PROMPT_SECRET_DO_NOT_LEAK",
        })
        + "\n",
        encoding="utf-8",
    )

    result = read_jev_guard_audit(root, since="2026-11-01T00:00:00Z")
    _assert_p5_clean(result)
    assert result["status"] == "ok"
    assert result["event_count"] == 2
    assert result["label_count"] == 1
    assert result["malformed_rows"] == 1

    by_decision = {e["decision"]: e for e in result["events"]}
    assert by_decision["block"] == {
        "ts": "2026-11-10T08:00:00Z",
        "policy": "scope-guard",
        "decision": "block",
        "score": 0.9123,
        "label": "true_positive",
        "shadow_mode": True,
        "latency_ms": 43.2,
    }
    assert by_decision["allow"]["ts"] == "2026-11-10T00:00:00Z"
    assert by_decision["allow"]["label"] == "clean"
    assert result["summary"]["shadow_count"] == 1
    assert result["summary"]["enforced_count"] == 1

    # Missing directory & empty directory
    missing_res = read_jev_guard_audit(tmp_path / "no-such-dir")
    assert missing_res["status"] == "missing"
    assert missing_res["event_count"] == 0

    empty_dir = tmp_path / "empty-jev"
    empty_dir.mkdir()
    empty_res = read_jev_guard_audit(empty_dir)
    assert empty_res["status"] == "empty"
    assert empty_res["event_count"] == 0


def test_read_session_jsonl_metadata_cc_and_omp_p5_clean(tmp_path: Path) -> None:
    cc_file = tmp_path / "cc_session.jsonl"
    cc_rows = [
        json.dumps({
            "sessionId": "cc-sess-1",
            "type": "user",
            "message": {"role": "user", "content": "CANARY_RAW_USER_PROMPT_SECRET_DO_NOT_LEAK"},
        }),
        json.dumps({
            "sessionId": "cc-sess-1",
            "type": "assistant",
            "message": {
                "role": "assistant",
                "content": [
                    {"type": "text", "text": "CANARY_ASSISTANT_PROSE_EXPLANATION"},
                    {
                        "type": "tool_use",
                        "name": "Edit",
                        "input": {
                            "file_path": "/Users/secretuser/Projects/work/app/service.py",
                            "old_string": "CANARY_CODE_DIFF_LINE_42",
                            "new_string": "sk-canary1234567890abcdef",
                        },
                    },
                    {
                        "type": "tool_use",
                        "name": "Edit",
                        "input": {
                            "file_path": "/Users/secretuser/Projects/work/app/service.py",
                            "old_string": "x",
                            "new_string": "y",
                        },
                    },
                    {
                        "type": "tool_use",
                        "name": "Write",
                        "input": {
                            "file_path": "/Users/secretuser/Projects/work/app/helper.py",
                            "content": "CANARY_CODE_DIFF_LINE_42",
                        },
                    },
                ],
            },
        }),
        json.dumps({
            "sessionId": "cc-sess-1",
            "type": "user",
            "message": {
                "role": "user",
                "content": [
                    {
                        "type": "tool_result",
                        "output_length": 512,
                        "content": "CANARY_CHECK_OUTPUT_LOG",
                    },
                    {
                        "type": "tool_result",
                        "content": "CANARY_CHECK_OUTPUT_LOG",  # 23 UTF-8 bytes
                    },
                ],
            },
        }),
        json.dumps({
            "sessionId": "cc-sess-1",
            "type": "user",
            "message": {
                "role": "user",
                "content": "[Request interrupted by user for tool use]",
            },
        }),
        json.dumps({
            "sessionId": "cc-sess-1",
            "type": "system",
            "interrupted": True,
        }),
        "bad-json-row",
    ]
    cc_file.write_text("\n".join(cc_rows) + "\n", encoding="utf-8")

    cc_res = read_session_jsonl_metadata([cc_file], harness="cc")
    _assert_p5_clean(cc_res)
    assert cc_res["harness"] == "claude-code"
    assert cc_res["status"] == "ok"
    assert cc_res["malformed_rows"] == 1
    assert cc_res["session_count"] == 1

    sess = cc_res["sessions"][0]
    assert sess["session_id"] == "cc-sess-1"
    assert sess["tool_output_bytes"] == {
        "count": 2,
        "total_bytes": 535,
        "min_bytes": 23,
        "p50_bytes": 23,
        "p95_bytes": 512,
        "max_bytes": 512,
    }
    assert sess["terminal_interrupt_count"] == 2
    churn = sess["uncommitted_edit_churn"]
    assert churn["total_edits"] == 3
    assert churn["repeated_edit_count"] == 1
    assert churn["distinct_files"] == 2
    assert churn["files"][0]["path_basename"] == "service.py"
    assert len(churn["files"][0]["path_hash"]) == 16
    assert churn["files"][0]["edit_count"] == 2
    assert churn["files"][0]["repeat_edits"] == 1

    omp_file = tmp_path / "omp_session.jsonl"
    omp_rows = [
        json.dumps({
            "type": "session",
            "version": 3,
            "id": "omp-sess-1",
            "timestamp": "2026-11-01T10:00:00.000Z",
            "cwd": "/home/secretuser/Projects/work/scout",
        }),
        json.dumps({
            "type": "message",
            "id": "a1",
            "parentId": None,
            "timestamp": "2026-11-01T10:00:01.000Z",
            "message": {
                "role": "assistant",
                "stopReason": "toolUse",
                "content": [
                    {
                        "type": "toolCall",
                        "id": "tc1",
                        "name": "edit",
                        "arguments": {
                            "path": "/home/secretuser/Projects/work/scout/main.go",
                            "patch": "CANARY_CODE_DIFF_LINE_42",
                        },
                    },
                    {
                        "type": "toolCall",
                        "id": "tc2",
                        "name": "edit",
                        "arguments": {"path": "/home/secretuser/Projects/work/scout/main.go"},
                    },
                ],
            },
        }),
        json.dumps({
            "type": "message",
            "id": "r1",
            "parentId": "a1",
            "timestamp": "2026-11-01T10:00:02.000Z",
            "message": {
                "role": "toolResult",
                "toolCallId": "tc1",
                "toolName": "edit",
                "content": [{"type": "text", "text": "CANARY_SHELL_COMMAND_PAYLOAD"}],
                "isError": False,
            },
        }),
        json.dumps({
            "type": "message",
            "id": "a2",
            "parentId": "r1",
            "timestamp": "2026-11-01T10:00:03.000Z",
            "message": {"role": "assistant", "stopReason": "aborted", "content": []},
        }),
    ]
    omp_file.write_text("\n".join(omp_rows) + "\n", encoding="utf-8")

    omp_res = read_session_jsonl_metadata([omp_file, tmp_path / "missing.jsonl"], harness="omp")
    _assert_p5_clean(omp_res)
    assert omp_res["harness"] == "oh-my-pi"
    assert omp_res["status"] == "partial"
    assert [s["session_id"] for s in omp_res["sessions"]] == ["omp-sess-1"]
    assert omp_res["aggregate"]["terminal_interrupt_count"] == 1
    assert omp_res["aggregate"]["repeated_edit_count"] == 1
    assert omp_res["aggregate"]["tool_output_bytes"]["total_bytes"] == len(
        "CANARY_SHELL_COMMAND_PAYLOAD"
    )


def test_read_session_jsonl_metadata_aggregates_only_rows_inside_the_extract_window(
    tmp_path: Path,
) -> None:
    def edit(ts: str | None, path: str) -> str:
        row: dict[str, Any] = {
            "sessionId": "cc-span",
            "type": "assistant",
            "message": {
                "role": "assistant",
                "content": [{"type": "tool_use", "name": "Edit", "input": {"file_path": path}}],
            },
        }
        if ts is not None:
            row["timestamp"] = ts
        return json.dumps(row)

    spanning = tmp_path / "spanning.jsonl"
    spanning.write_text(
        "\n".join([
            edit("2026-10-31T23:59:00Z", "/w/before.py"),
            edit("2026-11-01T10:00:00Z", "/w/inside.py"),
            json.dumps({
                "sessionId": "cc-span",
                "type": "user",
                "timestamp": "2026-11-02T10:00:00Z",
                "message": {"role": "user", "content": "[Request interrupted by user]"},
            }),
            edit(None, "/w/untimed.py"),
            edit("2026-11-03T00:00:01Z", "/w/after.py"),
        ])
        + "\n",
        encoding="utf-8",
    )
    outside = tmp_path / "outside.jsonl"
    outside.write_text(edit("2026-12-01T00:00:00Z", "/w/late.py") + "\n", encoding="utf-8")

    res = read_session_jsonl_metadata(
        [spanning, outside],
        harness="claude-code",
        since="2026-11-01T00:00:00Z",
        until="2026-11-03T00:00:00Z",
    )

    assert res["rows_outside_window"] == 3
    assert res["untimestamped_rows"] == 1
    assert res["session_count"] == 1
    sess = res["sessions"][0]
    assert sess["session_id"] == "cc-span"
    assert sess["terminal_interrupt_count"] == 1
    assert [f["path_basename"] for f in sess["uncommitted_edit_churn"]["files"]] == ["inside.py"]


def test_fetch_gh_pr_metadata_injected_runner_and_p5_clean() -> None:
    calls: list[list[str]] = []

    def fake_runner(cmd: Sequence[str]) -> str:
        calls.append(list(cmd))
        endpoint = cmd[2].removesuffix("?per_page=100&page=1")
        if endpoint.startswith("repos/acme/demo/pulls?"):
            return json.dumps([
                {
                    "number": 10,
                    "state": "closed",
                    "created_at": "2026-11-05T10:00:00Z",
                    "updated_at": "2026-11-05T12:00:00Z",
                    "closed_at": "2026-11-05T12:00:00Z",
                    "merged_at": "2026-11-05T12:00:00Z",
                    "title": "CANARY_PR_TITLE_PROSE",
                    "body": "CANARY_PR_BODY_PROSE sk-canary1234567890abcdef",
                    "head": {
                        "sha": "abc1234deadbeef",
                        "ref": "CANARY_RAW_USER_PROMPT_SECRET_DO_NOT_LEAK",
                    },
                },
                {
                    "number": 11,
                    "state": "closed",
                    "created_at": "2026-11-06T08:00:00Z",
                    "updated_at": "2026-11-06T09:00:00Z",
                    "closed_at": "2026-11-06T09:00:00Z",
                    "merged_at": None,
                    "review_comments": 4,
                    "title": "CANARY_PR_TITLE_PROSE",
                    "body": "CANARY_PR_BODY_PROSE",
                    "head": {"sha": "def5678cafebabe"},
                },
                {
                    # Excluded by since cutoff
                    "number": 5,
                    "state": "closed",
                    "created_at": "2026-10-01T08:00:00Z",
                    "updated_at": "2026-10-01T09:00:00Z",
                    "closed_at": "2026-10-01T09:00:00Z",
                    "merged_at": "2026-10-01T09:00:00Z",
                    "head": {"sha": "111222333444"},
                },
            ])
        if endpoint == "repos/acme/demo/pulls/10/reviews":
            return json.dumps([
                {
                    "submitted_at": "2026-11-05T10:30:00Z",
                    "state": "COMMENTED",
                    "body": "CANARY_PR_REVIEW_COMMENT_PROSE",
                },
                {
                    "submitted_at": "2026-11-05T11:00:00Z",
                    "state": "APPROVED",
                    "body": "CANARY_ASSISTANT_PROSE_EXPLANATION",
                },
            ])
        if endpoint == "repos/acme/demo/pulls/10/comments":
            return json.dumps([
                {"id": 1, "body": "CANARY_PR_REVIEW_COMMENT_PROSE"},
                {"id": 2, "body": "CANARY_CODE_DIFF_LINE_42"},
            ])
        if endpoint == "repos/acme/demo/commits/abc1234deadbeef/check-runs":
            return json.dumps({
                "check_runs": [
                    {
                        "name": "ci",
                        "conclusion": "success",
                        "output": {"text": "CANARY_CHECK_OUTPUT_LOG"},
                    },
                    {
                        "name": "lint",
                        "conclusion": "failure",
                        "output": {"summary": "ghp_CanarySecretToken1234567890"},
                    },
                ]
            })
        if endpoint == "repos/acme/demo/pulls/11/reviews":
            return json.dumps([
                {
                    "submitted_at": "2026-11-06T08:10:00Z",
                    "state": "CHANGES_REQUESTED",
                    "body": "CANARY_PR_REVIEW_COMMENT_PROSE",
                }
            ])
        if endpoint == "repos/acme/demo/commits/def5678cafebabe/check-runs":
            return json.dumps({"check_runs": [{"conclusion": "success"}, {"conclusion": None}]})
        raise AssertionError(f"Unexpected endpoint: {endpoint}")

    result = fetch_gh_pr_metadata(
        "acme/demo",
        since="2026-11-01T00:00:00Z",
        runner=fake_runner,
        limit=10,
    )
    _assert_p5_clean(result)
    assert result["status"] == "ok"
    assert result["pr_count"] == 2
    assert all(cmd[:2] == ["gh", "api"] for cmd in calls)

    pr10, pr11 = result["prs"]
    assert pr10 == {
        "number": 10,
        "state": "merged",
        "created_at": "2026-11-05T10:00:00Z",
        "closed_at": "2026-11-05T12:00:00Z",
        "merged_at": "2026-11-05T12:00:00Z",
        "review_count": 2,
        "review_comment_count": 2,
        "review_turnaround_seconds": 1800.0,
        "check_run_conclusions": {"failure": 1, "success": 1},
    }
    assert pr11["state"] == "closed"
    assert pr11["review_comment_count"] == 4
    assert pr11["review_turnaround_seconds"] == pytest.approx(600.0)
    assert pr11["check_run_conclusions"] == {"pending": 1, "success": 1}

    assert result["summary"] == {
        "by_state": {"closed": 1, "merged": 1},
        "total_review_comments": 6,
        "median_review_turnaround_seconds": 1200.0,
        "check_run_conclusions": {"failure": 1, "pending": 1, "success": 2},
    }


def test_fetch_gh_pr_metadata_reports_pr_outcomes_as_of_until_cutoff() -> None:
    def fake_runner(cmd: Sequence[str]) -> str:
        endpoint = cmd[2].removesuffix("?per_page=100&page=1")
        if endpoint.startswith("repos/acme/demo/pulls?"):
            return json.dumps([
                {
                    "number": 20,
                    "state": "closed",
                    "created_at": "2026-11-01T10:00:00Z",
                    "updated_at": "2026-11-10T10:00:00Z",
                    "closed_at": "2026-11-10T10:00:00Z",
                    "merged_at": "2026-11-10T10:00:00Z",
                    "review_comments": 2,
                    "head": {"sha": "aaaa1111bbbb"},
                },
                {
                    "number": 21,
                    "state": "closed",
                    "created_at": "2026-11-02T10:00:00Z",
                    "updated_at": "2026-11-04T10:00:00Z",
                    "closed_at": "2026-11-04T10:00:00Z",
                    "merged_at": None,
                    "review_comments": 7,
                    "head": {"sha": "cccc2222dddd"},
                },
            ])
        if endpoint == "repos/acme/demo/pulls/20/reviews":
            return json.dumps([
                {"submitted_at": "2026-11-02T10:00:00Z", "state": "COMMENTED"},
                {"submitted_at": "2026-11-09T10:00:00Z", "state": "APPROVED"},
            ])
        if endpoint == "repos/acme/demo/pulls/20/comments":
            return json.dumps([
                {"id": 1, "created_at": "2026-11-02T11:00:00Z"},
                {"id": 2, "created_at": "2026-11-09T11:00:00Z"},
            ])
        if endpoint == "repos/acme/demo/pulls/21/reviews":
            return json.dumps([])
        if endpoint == "repos/acme/demo/pulls/21/comments":
            return json.dumps([{"id": 3, "created_at": "2026-11-03T11:00:00Z"}])
        if endpoint == "repos/acme/demo/commits/cccc2222dddd/check-runs":
            return json.dumps({
                "check_runs": [
                    {
                        "conclusion": "success",
                        "started_at": "2026-11-03T10:00:00Z",
                        "completed_at": "2026-11-03T10:05:00Z",
                    },
                    {
                        "conclusion": "failure",
                        "started_at": "2026-11-04T10:00:00Z",
                        "completed_at": "2026-11-06T10:00:00Z",
                    },
                    {
                        "conclusion": "failure",
                        "started_at": "2026-11-07T10:00:00Z",
                        "completed_at": "2026-11-07T10:05:00Z",
                    },
                ]
            })
        raise AssertionError(f"Unexpected endpoint: {endpoint}")

    result = fetch_gh_pr_metadata(
        "acme/demo",
        since="2026-10-01T00:00:00Z",
        until="2026-11-05T00:00:00Z",
        runner=fake_runner,
    )
    assert result["status"] == "ok"
    pr20, pr21 = result["prs"]
    assert pr20 == {
        "number": 20,
        "state": "open",
        "created_at": "2026-11-01T10:00:00Z",
        "closed_at": None,
        "merged_at": None,
        "review_count": 1,
        "review_comment_count": 1,
        "review_turnaround_seconds": 86400.0,
        "check_run_conclusions": {},
    }
    assert pr21["state"] == "closed"
    assert pr21["review_comment_count"] == 1
    assert pr21["check_run_conclusions"] == {"pending": 1, "success": 1}
    assert result["summary"]["by_state"] == {"closed": 1, "open": 1}
    assert [(c["code"], c["pr_numbers"]) for c in result["caveats"]] == [
        ("gh_checks_unreconstructable_at_cutoff", [20])
    ]


def test_fetch_gh_pr_metadata_error_and_validation_paths() -> None:
    invalid = fetch_gh_pr_metadata("not a valid slug; rm -rf /")
    assert invalid["status"] == "invalid_repo"
    assert invalid["pr_count"] == 0

    def missing_gh(_cmd: Sequence[str]) -> str:
        raise FileNotFoundError("gh not installed")

    unavailable = fetch_gh_pr_metadata("acme/demo", runner=missing_gh)
    assert unavailable["status"] == "unavailable"
    assert unavailable["pr_count"] == 0

    def bad_json(_cmd: Sequence[str]) -> str:
        return "not-json"

    errored = fetch_gh_pr_metadata("acme/demo", runner=bad_json)
    assert errored["status"] == "error"
    assert errored["pr_count"] == 0

    def non_list(_cmd: Sequence[str]) -> str:
        return json.dumps({"message": "rate limited"})

    non_list_res = fetch_gh_pr_metadata("acme/demo", runner=non_list)
    assert non_list_res["status"] == "error"


def test_fetch_gh_pr_metadata_pages_nested_reviews_comments_and_check_runs() -> None:
    per_page = 100
    reviews = [{"submitted_at": "2026-11-02T10:00:00Z"}] * per_page + [
        {"submitted_at": "2026-11-01T10:30:00Z"}
    ]
    comments = [{"created_at": "2026-11-06T10:00:00Z"}] * per_page + [
        {"created_at": "2026-11-02T10:00:00Z"}
    ]
    passed = {
        "conclusion": "success",
        "started_at": "2026-11-02T10:00:00Z",
        "completed_at": "2026-11-02T10:05:00Z",
    }
    checks = [passed] * per_page + [{**passed, "conclusion": "failure"}]

    def page_of(items: list[dict[str, Any]], query: str) -> list[dict[str, Any]]:
        page = int(query.rsplit("page=", 1)[1])
        return items[(page - 1) * per_page : page * per_page]

    def fake_runner(cmd: Sequence[str]) -> str:
        path, _, query = cmd[2].partition("?")
        if path == "repos/acme/demo/pulls":
            return json.dumps([
                {
                    "number": 30,
                    "state": "open",
                    "created_at": "2026-11-01T10:00:00Z",
                    "updated_at": "2026-11-03T10:00:00Z",
                    "review_comments": 0,
                    "head": {"sha": "eeee3333ffff"},
                }
            ])
        if path == "repos/acme/demo/pulls/30/reviews":
            return json.dumps(page_of(reviews, query))
        if path == "repos/acme/demo/pulls/30/comments":
            return json.dumps(page_of(comments, query))
        if path == "repos/acme/demo/commits/eeee3333ffff/check-runs":
            return json.dumps({"total_count": len(checks), "check_runs": page_of(checks, query)})
        raise AssertionError(f"Unexpected endpoint: {cmd[2]}")

    result = fetch_gh_pr_metadata(
        "acme/demo",
        since="2026-10-01T00:00:00Z",
        until="2026-11-05T00:00:00Z",
        runner=fake_runner,
    )
    assert result["status"] == "ok"
    (pr,) = result["prs"]
    assert pr["review_count"] == per_page + 1
    assert pr["review_turnaround_seconds"] == pytest.approx(1800.0)
    assert pr["review_comment_count"] == 1
    assert pr["check_run_conclusions"] == {"failure": 1, "success": per_page}


def test_fetch_gh_pr_metadata_pages_past_prs_created_after_until() -> None:
    def pr(number: int, created: str) -> dict[str, Any]:
        return {
            "number": number,
            "state": "closed",
            "created_at": created,
            "updated_at": "2026-11-20T10:00:00Z",
            "closed_at": "2026-11-20T10:00:00Z",
            "merged_at": None,
            "review_comments": 0,
            "head": {"sha": f"sha{number}"},
        }

    first_page = [pr(n, "2026-11-15T10:00:00Z") for n in range(1000, 1100)]
    requested_pages: list[str] = []

    def fake_runner(cmd: Sequence[str]) -> str:
        endpoint = cmd[2].removesuffix("?per_page=100&page=1")
        if endpoint.startswith("repos/acme/demo/pulls?"):
            requested_pages.append(endpoint.rsplit("page=", 1)[1])
            if endpoint.endswith("&page=1"):
                return json.dumps(first_page)
            if endpoint.endswith("&page=2"):
                return json.dumps([pr(7, "2026-10-15T10:00:00Z")])
            return json.dumps([])
        if endpoint in ("repos/acme/demo/pulls/7/reviews", "repos/acme/demo/pulls/7/comments"):
            return json.dumps([])
        raise AssertionError(f"Unexpected endpoint: {endpoint}")

    result = fetch_gh_pr_metadata(
        "acme/demo",
        since="2026-10-01T00:00:00Z",
        until="2026-11-01T00:00:00Z",
        runner=fake_runner,
        limit=5,
    )
    assert result["status"] == "ok"
    assert [entry["number"] for entry in result["prs"]] == [7]
    assert requested_pages == ["1", "2"]


def test_bridges_edge_cases_and_directory_expansion(tmp_path: Path) -> None:
    # Directory scanning for agent-rails (including empty dir and unreadable/corrupt sqlite)
    rails_dir = tmp_path / "rails-dir"
    rails_dir.mkdir()
    (rails_dir / "a.jsonl").write_text(
        json.dumps({
            "ts": "2026-11-12T10:00:00Z",
            "repo": "scout",
            "session_id": "s-dir",
            "rule_id": "rule.ok",
            "decision": "allow",
            "hook_event": "Stop",
            "latency_ms": "3.5",
        })
        + "\n",
        encoding="utf-8",
    )
    corrupt_db = rails_dir / "bad.sqlite3"
    corrupt_db.write_bytes(b"not a sqlite file")
    empty_dir = tmp_path / "empty-dir"
    empty_dir.mkdir()

    rails_res = read_agent_rails_events([rails_dir, empty_dir])
    _assert_p5_clean(rails_res)
    assert rails_res["status"] == "partial"
    assert rails_res["event_count"] == 1
    assert rails_res["events"][0]["project_bucket"] == "scout"
    assert rails_res["events"][0]["latency_ms"] == pytest.approx(3.5)

    # Session JSONL with structured block content, direct user interrupt, and empty session
    sess_dir = tmp_path / "sessions"
    sess_dir.mkdir()
    (sess_dir / "s_structured.jsonl").write_text(
        "\n".join([
            json.dumps({
                "type": "tool_result",
                "content": [{"type": "text", "text": "12345"}, "67890"],
            }),
            json.dumps({
                "type": "tool_result",
                "content": {"text": "abc"},
            }),
            json.dumps({
                "type": "user",
                "content": [{"type": "text", "text": "[Request interrupted by user]"}],
            }),
            json.dumps(["ignored-non-mapping"]),
        ])
        + "\n",
        encoding="utf-8",
    )
    (sess_dir / "s_empty.jsonl").write_text("\n", encoding="utf-8")

    sess_res = read_session_jsonl_metadata([sess_dir], harness="claude-code")
    _assert_p5_clean(sess_res)
    assert sess_res["status"] == "ok"
    assert sess_res["session_count"] == 2
    by_id = {s["session_id"]: s for s in sess_res["sessions"]}
    assert by_id["s_structured"]["tool_output_bytes"]["total_bytes"] == 13
    assert by_id["s_structured"]["terminal_interrupt_count"] == 1
    assert by_id["s_empty"]["tool_output_bytes"]["count"] == 0

    # GitHub PR edge cases: limit=1, odd turnaround median, unknown check conclusion, no reviews
    def edge_runner(cmd: Sequence[str]) -> str:
        endpoint = cmd[2].removesuffix("?per_page=100&page=1")
        if endpoint.startswith("repos/acme/edge/pulls?"):
            return json.dumps([
                {
                    "number": 1,
                    "state": "open",
                    "created_at": "2026-11-10T00:00:00Z",
                    "review_comments": 0,
                    "head": {"sha": "1234567abcdef"},
                },
                {
                    "number": 2,
                    "state": "open",
                    "created_at": "2026-11-10T01:00:00Z",
                    "review_comments": 1,
                    "head": {"sha": "abcdef1234567"},
                },
            ])
        if endpoint == "repos/acme/edge/pulls/1/reviews":
            return json.dumps([{"submitted_at": "2026-11-10T00:05:00Z"}])
        if endpoint == "repos/acme/edge/commits/1234567abcdef/check-runs":
            return json.dumps([{"conclusion": "custom_unknown_state"}])
        raise AssertionError(f"Unexpected call: {endpoint}")

    gh_res = fetch_gh_pr_metadata("acme/edge", runner=edge_runner, limit=1)
    _assert_p5_clean(gh_res)
    assert gh_res["status"] == "ok"
    assert gh_res["pr_count"] == 1
    assert gh_res["prs"][0]["check_run_conclusions"] == {"other": 1}
    assert gh_res["summary"]["median_review_turnaround_seconds"] == pytest.approx(300.0)


def test_bridges_respect_until_upper_bound(tmp_path: Path) -> None:
    rails_jsonl = tmp_path / "rails.jsonl"
    rails_jsonl.write_text(
        "\n".join([
            json.dumps({
                "ts": "2026-11-01T10:00:00Z",
                "project_bucket": "demo",
                "rule_id": "r.in",
                "decision": "block",
            }),
            json.dumps({
                "ts": "2026-11-10T10:00:00Z",
                "project_bucket": "demo",
                "rule_id": "r.after",
                "decision": "deny",
            }),
        ])
        + "\n",
        encoding="utf-8",
    )
    rails_db = tmp_path / "rails.sqlite3"
    with closing(sqlite3.connect(rails_db)) as conn:
        conn.execute("CREATE TABLE decisions (ts TEXT, repo TEXT, rule_id TEXT, decision TEXT)")
        conn.executemany(
            "INSERT INTO decisions VALUES (?, ?, ?, ?)",
            [
                ("2026-11-03T10:00:00Z", "demo", "r.sqlite_in", "allow"),
                ("2026-11-12T10:00:00Z", "demo", "r.sqlite_after", "block"),
            ],
        )
        conn.commit()

    rails_res = read_agent_rails_events(
        [rails_jsonl, rails_db],
        since="2026-11-01T00:00:00Z",
        until="2026-11-05T23:59:59Z",
    )
    assert [ev["rule_id"] for ev in rails_res["events"]] == ["r.in", "r.sqlite_in"]

    jev_root = tmp_path / "jev"
    (jev_root / "guard").mkdir(parents=True)
    (jev_root / "guard" / "2026-11-02.jsonl").write_text(
        json.dumps({"id": "e1", "ts": "2026-11-02T12:00:00Z", "decision": "block"}) + "\n",
        encoding="utf-8",
    )
    (jev_root / "guard" / "2026-11-12.jsonl").write_text(
        json.dumps({"id": "e2", "ts": "2026-11-12T12:00:00Z", "decision": "allow"}) + "\n",
        encoding="utf-8",
    )
    jev_res = read_jev_guard_audit(
        jev_root,
        since="2026-11-01T00:00:00Z",
        until="2026-11-05T23:59:59Z",
    )
    assert jev_res["event_count"] == 1
    assert jev_res["events"][0]["ts"] == "2026-11-02T12:00:00Z"

    def pr_runner(cmd: Sequence[str]) -> str:
        endpoint = cmd[2].removesuffix("?per_page=100&page=1")
        if endpoint.startswith("repos/acme/demo/pulls?"):
            return json.dumps([
                {
                    "number": 1,
                    "state": "closed",
                    "created_at": "2026-11-02T10:00:00Z",
                    "updated_at": "2026-11-02T11:00:00Z",
                    "review_comments": 0,
                    "head": {"sha": "aaaa111"},
                },
                {
                    "number": 2,
                    "state": "open",
                    "created_at": "2026-11-10T10:00:00Z",
                    "updated_at": "2026-11-10T11:00:00Z",
                    "review_comments": 0,
                    "head": {"sha": "bbbb222"},
                },
            ])
        if endpoint.endswith(("/reviews", "/comments")):
            return json.dumps([])
        return json.dumps({"check_runs": []})

    gh_res = fetch_gh_pr_metadata(
        "acme/demo",
        since="2026-11-01T00:00:00Z",
        until="2026-11-05T23:59:59Z",
        runner=pr_runner,
    )
    assert [p["number"] for p in gh_res["prs"]] == [1]
