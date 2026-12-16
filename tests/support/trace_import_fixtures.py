"""Small synthetic local-trace fixtures for T1 trace-import tests."""

from __future__ import annotations

import json
import sqlite3
from pathlib import Path
from typing import Any

SAMPLE_SECRET = "sk-ant-api03-SECRETTOKEN1234567890ABCDEFGH"
SAMPLE_EMAIL = "person@private-corp.example"
SAMPLE_HOME_PATH = "/Users/alice/Projects/secret-repo"


def _write_jsonl(path: Path, records: list[dict[str, Any]]) -> Path:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text("\n".join(json.dumps(r) for r in records) + "\n", encoding="utf-8")
    return path


def make_claude_fixture(tmp_path: Path) -> Path:
    return _write_jsonl(
        tmp_path / ".claude" / "projects" / "demo" / "sess-claude-1.jsonl",
        [
            {
                "type": "user",
                "sessionId": "sess-claude-1",
                "cwd": SAMPLE_HOME_PATH,
                "version": "2.1.100",
                "timestamp": "2026-06-10T10:00:00.000Z",
                "promptId": "p-1",
                "message": {
                    "role": "user",
                    "content": f"Fix auth with {SAMPLE_SECRET} for {SAMPLE_EMAIL}",
                },
            },
            {
                "type": "assistant",
                "sessionId": "sess-claude-1",
                "timestamp": "2026-06-10T10:00:02.000Z",
                "effort": "high",
                "message": {
                    "id": "msg_01",
                    "model": "claude-opus-4-6",
                    "stop_reason": None,
                    "usage": {
                        "input_tokens": 120,
                        "cache_read_input_tokens": 5000,
                        "cache_creation_input_tokens": 400,
                        "output_tokens": 10,
                    },
                    "content": [{"type": "thinking", "thinking": "checking"}],
                },
            },
            {
                "type": "assistant",
                "sessionId": "sess-claude-1",
                "timestamp": "2026-06-10T10:00:05.000Z",
                "message": {
                    "id": "msg_01",
                    "model": "claude-opus-4-6",
                    "stop_reason": "tool_use",
                    "usage": {
                        "input_tokens": 120,
                        "cache_read_input_tokens": 5000,
                        "cache_creation_input_tokens": 400,
                        "cache_creation": {
                            "ephemeral_5m_input_tokens": 300,
                            "ephemeral_1h_input_tokens": 100,
                        },
                        "output_tokens": 95,
                        "output_tokens_details": {"thinking_tokens": 40},
                        "speed": "standard",
                    },
                    "content": [
                        {
                            "type": "tool_use",
                            "id": "toolu_1",
                            "name": "Bash",
                            "input": {"command": f"pytest {SAMPLE_HOME_PATH}/tests/test_a.py"},
                        },
                        {
                            "type": "tool_use",
                            "id": "toolu_sub",
                            "name": "Agent",
                            "input": {"subagent_type": "research", "prompt": "inspect"},
                        },
                    ],
                },
            },
            {
                "type": "user",
                "sessionId": "sess-claude-1",
                "timestamp": "2026-06-10T10:00:07.000Z",
                "toolUseResult": {
                    "stderr": f"AssertionError in {SAMPLE_HOME_PATH}/a.py ({SAMPLE_SECRET})"
                },
                "permissionDecision": {"decision": "allow", "source": "config"},
                "message": {
                    "role": "user",
                    "content": [
                        {
                            "type": "tool_result",
                            "tool_use_id": "toolu_1",
                            "is_error": True,
                            "content": "Exit code: 1\nAssertionError: boom",
                        }
                    ],
                },
            },
            {
                "type": "assistant",
                "sessionId": "sess-claude-1",
                "timestamp": "2026-06-10T10:00:08.000Z",
                "message": {"id": "msg_syn", "model": "<synthetic>", "usage": {"output_tokens": 1}},
            },
            {
                "type": "user",
                "sessionId": "sess-claude-1",
                "timestamp": "2026-06-10T10:01:00.000Z",
                "message": {"role": "user", "content": "Second prompt"},
            },
            {
                "type": "assistant",
                "sessionId": "sess-claude-1",
                "timestamp": "2026-06-10T10:01:02.000Z",
                "message": {
                    "id": "msg_02",
                    "model": "claude-opus-4-6",
                    "usage": {"input_tokens": 50, "output_tokens": 20},
                    "content": [{"type": "text", "text": "partial"}],
                },
            },
            {
                "type": "user",
                "sessionId": "sess-claude-1",
                "timestamp": "2026-06-10T10:01:03.000Z",
                "message": {"role": "user", "content": "[Request interrupted by user]"},
            },
        ],
    )


def make_codex_fixture(tmp_path: Path, *, with_token_record: bool = True) -> Path:
    records: list[dict[str, Any]] = [
        {
            "timestamp": "2026-06-11T09:00:00.000Z",
            "type": "session_meta",
            "payload": {
                "id": "codex-sess-1" if with_token_record else "codex-sess-fallback",
                "cwd": SAMPLE_HOME_PATH,
                "cli_version": "0.118.0",
                "originator": "codex_cli_rs",
            },
        },
        {
            "timestamp": "2026-06-11T09:00:01.000Z",
            "type": "turn_context",
            "payload": {
                "turn_id": "t-1",
                "cwd": SAMPLE_HOME_PATH,
                "model": "gpt-5.4",
                "effort": "high",
            },
        },
        {
            "timestamp": "2026-06-11T09:00:02.000Z",
            "type": "event_msg",
            "payload": {"type": "user_message", "message": f"Run tests with {SAMPLE_SECRET}"},
        },
        {
            "timestamp": "2026-06-11T09:00:04.000Z",
            "type": "response_item",
            "payload": {
                "type": "function_call",
                "call_id": "call_1",
                "name": "exec_command",
                "arguments": json.dumps({"cmd": f"uv run pytest {SAMPLE_HOME_PATH}"}),
            },
        },
        {
            "timestamp": "2026-06-11T09:00:06.000Z",
            "type": "response_item",
            "payload": {
                "type": "function_call_output",
                "call_id": "call_1",
                "output": f"Process exited with code 2\nError: missing {SAMPLE_EMAIL}",
            },
        },
        {
            "timestamp": "2026-06-11T09:00:07.000Z",
            "type": "event_msg",
            "payload": {
                "type": "token_count",
                "info": {
                    "last_token_usage": {
                        "input_tokens": 1000,
                        "cached_input_tokens": 800,
                        "output_tokens": 150,
                        "reasoning_output_tokens": 30,
                    },
                    "total_token_usage": {"total_tokens": 1150},
                },
            },
        },
        {
            "timestamp": "2026-06-11T09:00:08.000Z",
            "type": "event_msg",
            "payload": {
                "type": "token_count",
                "info": {
                    "last_token_usage": {
                        "input_tokens": 1000,
                        "cached_input_tokens": 800,
                        "output_tokens": 150,
                    },
                    "total_token_usage": {"total_tokens": 1150},
                },
            },
        },
    ]
    if with_token_record:
        records.append({
            "timestamp": "2026-06-11T09:00:08.500Z",
            "type": "token_usage_record",
            "payload": {
                "turn_id": "t-1",
                "model": "gpt-5.4",
                "usage": {
                    "input_tokens": 1200,
                    "cached_input_tokens": 900,
                    "output_tokens": 180,
                    "reasoning_output_tokens": 45,
                },
            },
        })
    records.append({
        "timestamp": "2026-06-11T09:00:09.000Z",
        "type": "event_msg",
        "payload": {"type": "task_complete", "turn_id": "t-1"},
    })
    fname = "rollout-1.jsonl" if with_token_record else "rollout-fallback.jsonl"
    return _write_jsonl(tmp_path / ".codex" / "sessions" / "2026" / "06" / fname, records)


def make_omp_fixture(tmp_path: Path) -> Path:
    return _write_jsonl(
        tmp_path / ".omp" / "agent" / "sessions" / "proj" / "omp-sess-1.jsonl",
        [
            {
                "type": "session",
                "id": "omp-sess-1",
                "timestamp": "2026-06-12T08:00:00.000Z",
                "cwd": SAMPLE_HOME_PATH,
                "version": "1.2.3",
            },
            {
                "type": "thinking_level_change",
                "timestamp": "2026-06-12T08:00:00.500Z",
                "thinkingLevel": "medium",
            },
            {
                "type": "message",
                "id": "m1",
                "timestamp": "2026-06-12T08:00:01.000Z",
                "message": {
                    "role": "user",
                    "content": f"Check {SAMPLE_SECRET} at {SAMPLE_HOME_PATH}",
                },
            },
            {
                "type": "message",
                "id": "m2",
                "timestamp": "2026-06-12T08:00:02.000Z",
                "message": {
                    "role": "assistant",
                    "model": "claude-sonnet-4-6",
                    "provider": "anthropic",
                    "stopReason": "toolUse",
                    "duration": 2500,
                    "ttft": 650,
                    "requestControls": {"effort": {"topLevel": "high"}},
                    "usage": {
                        "input": 200,
                        "cacheRead": 3000,
                        "cacheWrite": 500,
                        "output": 140,
                        "reasoning": 25,
                        "cost": {"total": 0.042},
                    },
                    "content": [
                        {
                            "type": "toolCall",
                            "id": "tc_1",
                            "name": "bash",
                            "arguments": {"command": f"ruff check {SAMPLE_HOME_PATH}/src"},
                        }
                    ],
                },
            },
            {
                "type": "message",
                "id": "m3",
                "timestamp": "2026-06-12T08:00:05.000Z",
                "message": {
                    "role": "toolResult",
                    "toolCallId": "tc_1",
                    "toolName": "bash",
                    "isError": True,
                    "content": (
                        f"Exit code: 1\nError in {SAMPLE_HOME_PATH}/src/a.py ({SAMPLE_EMAIL})"
                    ),
                },
            },
        ],
    )


def make_agy_fixture(tmp_path: Path) -> Path:
    root = tmp_path / ".gemini" / "antigravity-cli"
    root.mkdir(parents=True, exist_ok=True)
    db = sqlite3.connect(root / "conversation_summaries.db")
    db.execute("CREATE TABLE conversation_parents (conversation_id TEXT, parent_id TEXT)")
    db.execute("INSERT INTO conversation_parents VALUES ('agy-child-1', 'agy-parent-0')")
    db.commit()
    db.close()

    many_targets = " ".join(f"{SAMPLE_HOME_PATH}/src/mod_{i:03d}.py" for i in range(40))
    return _write_jsonl(
        root / "brain" / "agy-child-1" / ".system_generated" / "logs" / "transcript.jsonl",
        [
            {
                "step_index": 0,
                "type": "SYSTEM_MESSAGE",
                "created_at": "2026-06-13T11:00:00.000Z",
                "content": f"Command Working Directory: {SAMPLE_HOME_PATH}\nRules loaded.",
            },
            {
                "step_index": 1,
                "type": "USER_INPUT",
                "created_at": "2026-06-13T11:00:01.000Z",
                "content": f"Audit {SAMPLE_SECRET} and {SAMPLE_EMAIL}",
            },
            {
                "step_index": 2,
                "type": "PLANNER_RESPONSE",
                "created_at": "2026-06-13T11:00:04.000Z",
                "status": "DONE",
                "model": "gemini-3.1-pro-high",
                "input_tokens": 300,
                "cache_read_tokens": 4000,
                "output_tokens": 220,
                "thinking": "checking",
                "tool_calls": [
                    {
                        "id": "agy_tc_1",
                        "name": "run_command",
                        "args": {"CommandLine": f"git status && ls {many_targets}"},
                    }
                ],
            },
            {
                "step_index": 3,
                "type": "GENERIC",
                "created_at": "2026-06-13T11:00:06.000Z",
                "status": "ERROR",
                "exit_code": 127,
                "content": f"Command exited with code 127\nfatal: not found {SAMPLE_SECRET}",
            },
        ],
    )
