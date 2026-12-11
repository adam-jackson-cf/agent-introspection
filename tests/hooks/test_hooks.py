from __future__ import annotations

import hashlib
import json
import re
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

import pytest

from agent_introspection import command_shape, facts, hooks
from agent_introspection.cli import main

NOW = datetime(2026, 9, 30, 12, 0, 0, 123456, tzinfo=UTC)
PROMPT = "please fix the flaky login test, my token=supersecret123 is in .env"
SESSION = "sess-1"


def context(tmp_path: Path) -> hooks.Context:
    return hooks.Context(state_dir=tmp_path / "state", now=lambda: NOW)


def tool_call(tool_name: str, tool_input: dict[str, Any], cwd: str = "/Users/me/p") -> hooks.Attrs:
    envelope = {
        "session_id": SESSION,
        "tool_use_id": "tu-1",
        "tool_name": tool_name,
        "tool_input": tool_input,
        "cwd": cwd,
    }
    (item,) = hooks.normalize("claude-code", "PreToolUse", envelope, context(Path("/nonexistent")))
    assert item["event_type"] == "tool_call"
    return dict(item["attrs"])


def test_log_projection_renders_the_shared_command_shape_rules() -> None:
    select = facts.render_select("select_logs.sql", "1")

    assert not re.search(r"\{[a-z_]+\}", select)
    for head in command_shape.SUBCOMMAND_HEADS:
        assert f"'{head}'" in select
    assert "AS verification_kinds" in select


@pytest.mark.parametrize(
    ("command", "head", "sub"),
    [
        ("git commit -m wip", "git", "commit"),
        ("FOO=1 BAR=x /usr/local/bin/uv run pytest", "pytest", ""),
        ("cd app && npm run test:unit", "npm", "test:unit"),
        ("./scripts/run.sh --fast", "run.sh", ""),
        ("ls -la", "ls", ""),
        ("npm Install", "npm", ""),
        ("echo word", "echo", ""),
        ("for f in a b", "for", ""),
        ("", "", ""),
    ],
)
def test_command_head_and_sub_skip_env_assignments(command: str, head: str, sub: str) -> None:
    attrs = tool_call("Bash", {"command": command})
    assert (attrs["command_head"], attrs["command_sub"]) == (head, sub)


def test_codex_cmd_argument_is_a_command_too() -> None:
    attrs = tool_call("exec_command", {"cmd": "HUSKY=0 git push", "workdir": "/Users/me/repo"})
    assert (attrs["command_head"], attrs["command_sub"]) == ("git", "push")
    assert attrs["gate_bypass"] == 1
    assert attrs["workdir"] == "~/repo"


def test_targets_from_edit_write_path_patch_and_command_arguments() -> None:
    assert tool_call("Edit", {"file_path": "/Users/me/p/src/a.py", "old_string": "x"})[
        "targets"
    ] == ["~/p/src/a.py"]
    assert tool_call("read", {"path": "notes.md"})["targets"] == ["notes.md"]
    patch = "*** Begin Patch\n*** Update File: src/b.ts\n@@\n*** Add File: /Users/me/c.md\n"
    assert tool_call("apply_patch", {"input": patch})["targets"] == ["src/b.ts", "~/c.md"]
    command = "cat '/Users/me/x.txt' src/lib 1.2 -v README.md, plain"
    assert tool_call("Bash", {"command": command})["targets"] == ["~/x.txt", "src/lib", "README.md"]
    sensitive_cmd = "cat .env .env.production .npmrc id_rsa server.pem"
    assert tool_call("Bash", {"command": sensitive_cmd})["targets"] == [
        ".env",
        ".env.production",
        ".npmrc",
        "id_rsa",
        "server.pem",
    ]


def test_targets_are_distinct_and_capped() -> None:
    files = " ".join(f"f{index}.py" for index in range(30))
    targets = tool_call("Bash", {"command": f"ruff check a.py a.py {files}"})["targets"]
    assert targets[:2] == ["a.py", "f0.py"]
    assert len(targets) == hooks.MAX_TARGETS


@pytest.mark.parametrize(
    ("command", "bypass"),
    [
        ("git commit --no-verify -m x", 1),
        ("HUSKY=0 git commit", 1),
        ("env SKIP=ruff git commit", 1),
        ("git commit --no-gpg-sign", 1),
        ("git commit -m 'MYSKIP=1'", 0),
        ("git commit -m ok", 0),
        ("grep -n '--no-verify' src/hooks.py", 0),
        ("cat hooks.py | sed 's/--no-verify//'", 0),
        ("bun test --no-verify", 0),
        ("pytest && git commit --no-verify -m fix", 1),
        ("uv run pytest && HUSKY=0 git push", 1),
        ("HUSKY=0 npm run release", 1),
        ("SKIP=ruff uv run pre-commit run --all-files", 1),
        ("env FOO=1 SKIP=lint pytest", 1),
        ("grep -n 'HUSKY=0' src/hooks.py", 0),
        ("grep --no-verify hooks.py; cat .env", 0),
    ],
)
def test_gate_bypass_variants(command: str, bypass: int) -> None:
    assert tool_call("Bash", {"command": command})["gate_bypass"] == bypass


def test_tool_call_detects_double_quoted_shell_credentials() -> None:
    attrs = tool_call(
        "Bash",
        {"command": 'curl -u "admin:SyntheticPass99" https://example.invalid'},
    )
    assert "cli_basic_auth" in attrs["exposure_kinds"]
    assert attrs["exposure_surface"] == "tool_arguments"
    assert "SyntheticPass99" not in attrs["exposure_snippet"]
    assert "[REDACTED]" in attrs["exposure_snippet"]


def test_gate_bypass_ignores_non_shell_tool_arguments() -> None:
    attrs = tool_call("Edit", {"file_path": "hooks.py", "new_string": "git commit --no-verify"})
    assert attrs["gate_bypass"] == 0


def test_arguments_hash_is_canonical_and_workdir_falls_back_to_cwd() -> None:
    first = tool_call("Bash", {"command": "ls", "description": "list"})
    second = tool_call("Bash", {"description": "list", "command": "ls"})
    assert first["arguments_hash"] == second["arguments_hash"]
    assert len(first["arguments_hash"]) == 16
    assert first["arguments_length"] == len('{"command":"ls","description":"list"}')
    assert first["workdir"] == "~/p"


@pytest.mark.parametrize(
    ("output", "signature"),
    [
        (
            "Traceback (most recent call last):\n"
            '  File "/Users/me/p/a.py", line 3, in <module>\n'
            "    import foo\n"
            "ModuleNotFoundError: No module named 'foo'\n",
            "ModuleNotFoundError: No module named 'foo'",
        ),
        (
            "node:internal/modules/run_main:123\n"
            "    triggerUncaughtException(\n"
            "    ^\n\n"
            "Error [ERR_MODULE_NOT_FOUND]: Cannot find package 'zod' imported from "
            "/Users/me/p/x.mjs\n"
            "    at packageResolve (node:internal/modules/esm/resolve:854:9)\n"
            "Node.js v22.3.0\n",
            "Error [ERR_MODULE_NOT_FOUND]: Cannot find package 'zod' imported from ~/p/x.mjs",
        ),
        (
            "Script failed\nPermission denied: /Users/me/secret/dir\n",
            "Permission denied: ~/secret/dir",
        ),
        (
            "============ test session starts ============\n"
            "=================== FAILURES ===================\n"
            "____ test_login ____\n"
            "E       assert 1 == 2\n"
            "tests/test_login.py:42: AssertionError\n"
            "FAILED tests/test_login.py::test_login - assert 1 == 2\n",
            "tests/test_login.py:N: AssertionError",
        ),
        ("Exit code 1\nTraceback (most recent call last):\n", "Traceback (most recent call last):"),
        ("Exit code 2\nsome plain output\n", ""),
        ("build error 0xdeadbeef00 at step 12\n", "build error NxN at step N"),
        ("x" * 200 + " error: boom", "error: boom"),
    ],
)
def test_failure_signature_prefers_the_most_specific_line(output: str, signature: str) -> None:
    assert hooks.failure_signature(output) == signature


def test_tool_failure_record(tmp_path: Path) -> None:
    envelope = {
        "session_id": SESSION,
        "tool_use_id": "tu-9",
        "tool_name": "Bash",
        "tool_input": {"command": "pytest"},
        "error": "Exit code 1\nValueError: bad 42",
        "is_interrupt": True,
    }
    (item,) = hooks.normalize("claude-code", "PostToolUseFailure", envelope, context(tmp_path))
    assert item["attrs"] == {
        "tool_use_id": "tu-9",
        "tool_name": "Bash",
        "failure_signature": "ValueError: bad N",
        "failure_signature_hash": hashlib.sha256(b"ValueError: bad N").hexdigest()[:16],
        "interrupted": 1,
    }


def test_failure_signature_is_capped_at_80_characters() -> None:
    assert hooks.SIGNATURE_CHARS == 80
    signature = hooks.failure_signature("ValueError: " + "x" * 200)
    assert signature == ("ValueError: " + "x" * 200)[:80]
    assert len(signature) == 80


def test_signature_hash_distinguishes_lines_sharing_the_capped_prefix(tmp_path: Path) -> None:
    prefix = "ValueError: " + "x" * 80
    attrs = []
    for suffix in (" alpha", " beta"):
        envelope = {"session_id": SESSION, "tool_use_id": "tu", "error": prefix + suffix}
        (item,) = hooks.normalize("claude-code", "PostToolUseFailure", envelope, context(tmp_path))
        attrs.append(item["attrs"])
    a, b = attrs

    assert a["failure_signature"] == b["failure_signature"]
    assert a["failure_signature_hash"] != b["failure_signature_hash"]
    assert re.fullmatch(r"[0-9a-f]{16}", a["failure_signature_hash"])


def test_signature_hash_covers_the_redacted_line_not_the_raw_text() -> None:
    one = hooks.normalized_failure_line("Error: login failed password=hunterONE at /Users/me/a 12")
    two = hooks.normalized_failure_line("Error: login failed password=hunterTWO at /Users/you/a 99")

    assert one == two == "Error: login failed password=[REDACTED] at ~/a N"
    assert hooks.signature_hash(one) == hooks.signature_hash(two)
    assert hooks.signature_hash(one) == hashlib.sha256(one.encode()).hexdigest()[:16]
    assert hooks.signature_hash("") == ""


def test_prompt_is_measured_never_stored(tmp_path: Path) -> None:
    envelope = {"session_id": SESSION, "prompt_id": "p-1", "prompt": PROMPT, "cwd": "/x"}

    (submitted,) = hooks.normalize("claude-code", "UserPromptSubmit", envelope, context(tmp_path))

    assert submitted["event_type"] == "prompt_submitted"
    assert submitted["occurred_at"] == "2026-09-30T12:00:00.123456Z"
    assert submitted["attrs"] == {"prompt_id": "p-1", "prompt_length": len(PROMPT), "turn_open": 0}
    assert "flaky" not in json.dumps(submitted)


def test_turn_open_tracks_prompt_and_stop(tmp_path: Path) -> None:
    ctx = context(tmp_path)
    envelope = {"session_id": SESSION, "prompt_id": "p-1", "prompt": "go"}
    first = hooks.normalize("claude-code", "UserPromptSubmit", envelope, ctx)[0]
    second = hooks.normalize(
        "claude-code", "UserPromptSubmit", envelope | {"prompt_id": "p-2"}, ctx
    )[0]
    assert (first["attrs"]["turn_open"], second["attrs"]["turn_open"]) == (0, 1)
    hooks.normalize(
        "claude-code", "StopFailure", {"session_id": SESSION, "error": "rate_limit"}, ctx
    )
    third = hooks.normalize("claude-code", "UserPromptSubmit", envelope, ctx)[0]
    assert third["attrs"]["turn_open"] == 0
    assert hooks.turn_open(ctx, "claude-code", SESSION) == 1
    markers = list((tmp_path / "state").iterdir())
    assert all("go" not in path.read_text() for path in markers)


def transcript(tmp_path: Path) -> Path:
    def assistant(message_id: str, model: str, thinking: int) -> dict[str, Any]:
        usage = {"output_tokens": 9, "output_tokens_details": {"thinking_tokens": thinking}}
        return {
            "type": "assistant",
            "message": {"id": message_id, "model": model, "usage": usage, "content": []},
        }

    lines = [
        {"type": "user", "promptId": "p-0", "message": {"role": "user", "content": "old"}},
        assistant("m0", "claude-old", 500),
        {"type": "user", "promptId": "p-1", "message": {"role": "user", "content": "new"}},
        assistant("m1", "claude-opus-5-5", 100),
        assistant("m1", "claude-opus-5-5", 120),
        {
            "type": "user",
            "promptId": "p-1",
            "toolUseResult": {},
            "message": {"role": "user", "content": [{"type": "tool_result"}]},
        },
        {**assistant("side", "claude-haiku", 999), "isSidechain": True},
        assistant("m2", "<synthetic>", 0),
        assistant("m3", "claude-opus-5-5", 30),
    ]
    path = tmp_path / "t.jsonl"
    path.write_text("\n".join(json.dumps(line) for line in lines) + "\nnot json\n")
    return path


def test_stop_sums_thinking_tokens_of_the_turn(tmp_path: Path) -> None:
    envelope = {
        "session_id": SESSION,
        "prompt_id": "p-1",
        "transcript_path": str(transcript(tmp_path)),
    }
    (item,) = hooks.normalize("claude-code", "Stop", envelope, context(tmp_path))
    assert item["event_type"] == "turn_stop"
    assert item["attrs"] == {
        "prompt_id": "p-1",
        "reasoning_tokens": 150.0,
        "response_model": "claude-opus-5-5",
        "stop_reason": "",
        "assistant_text_chars": 0,
        "thinking_chars": 0,
        "ends_with_question": 0,
        "assistant_messages": 2,
    }


def test_stop_without_a_known_prompt_id_uses_the_last_typed_prompt(tmp_path: Path) -> None:
    usage = hooks.transcript_usage(transcript(tmp_path), "missing")
    assert usage == (150.0, "claude-opus-5-5")


def test_usage_stops_at_the_next_typed_prompt(tmp_path: Path) -> None:
    path = transcript(tmp_path)
    later = [
        {"type": "user", "promptId": "p-2", "message": {"role": "user", "content": "next"}},
        {
            "type": "assistant",
            "message": {
                "id": "m9",
                "model": "claude-later",
                "usage": {"output_tokens_details": {"thinking_tokens": 700}},
            },
        },
    ]
    with path.open("a") as handle:
        handle.write("".join(json.dumps(line) + "\n" for line in later))

    assert hooks.transcript_usage(path, "p-1") == (150.0, "claude-opus-5-5")


def test_stop_with_a_missing_transcript_still_emits_turn_stop(tmp_path: Path) -> None:
    envelope = {
        "session_id": SESSION,
        "prompt_id": "p-1",
        "transcript_path": str(tmp_path / "gone.jsonl"),
    }
    (item,) = hooks.normalize("claude-code", "Stop", envelope, context(tmp_path))
    assert item["event_type"] == "turn_stop"
    assert item["attrs"] == {
        "prompt_id": "p-1",
        "reasoning_tokens": 0.0,
        "response_model": "",
        "stop_reason": "",
        "assistant_text_chars": 0,
        "thinking_chars": 0,
        "ends_with_question": 0,
        "assistant_messages": 0,
    }


def test_stop_extracts_structural_turn_metrics_with_zero_raw_text(tmp_path: Path) -> None:
    thought_a = "secret internal thought about hunter2"
    thought_b = "checking callers"
    reply_a = "I updated auth.py."
    reply_b = "**Should I run pytest now?**  \n"
    lines = [
        {"type": "user", "promptId": "p-1", "message": {"role": "user", "content": "fix auth"}},
        {
            "type": "assistant",
            "message": {
                "id": "m1",
                "model": "claude-opus-5-5",
                "stop_reason": "tool_use",
                "usage": {"output_tokens_details": {"thinking_tokens": 40}},
                "content": [
                    {"type": "thinking", "thinking": thought_a},
                    {"type": "text", "text": reply_a},
                ],
            },
        },
        {
            "type": "assistant",
            "message": {
                "id": "m1",
                "model": "claude-opus-5-5",
                "stop_reason": None,
                "usage": {"output_tokens_details": {"thinking_tokens": 60}},
                "content": [{"type": "thinking", "text": thought_b}],
            },
        },
        {
            "type": "assistant",
            "isSidechain": True,
            "message": {
                "id": "side",
                "model": "claude-haiku",
                "stop_reason": "max_tokens",
                "content": [{"type": "text", "text": "ignored sidechain text."}],
            },
        },
        {
            "type": "assistant",
            "message": {
                "id": "m-syn",
                "model": "<synthetic>",
                "stop_reason": "refusal",
                "content": [{"type": "text", "text": "synthetic message."}],
            },
        },
        {
            "type": "assistant",
            "message": {
                "id": "m2",
                "model": "claude-opus-5-5",
                "stop_reason": "end_turn",
                "usage": {"output_tokens_details": {"thinking_tokens": 15}},
                "content": [
                    {"type": "text", "text": reply_b},
                    {"type": "text", "text": "   "},
                ],
            },
        },
    ]
    path = tmp_path / "structural.jsonl"
    path.write_text("\n".join(json.dumps(line) for line in lines) + "\n")

    (item,) = hooks.normalize(
        "claude-code",
        "Stop",
        {"session_id": SESSION, "prompt_id": "p-1", "transcript_path": str(path)},
        context(tmp_path),
    )

    assert item["attrs"] == {
        "prompt_id": "p-1",
        "reasoning_tokens": 75.0,
        "response_model": "claude-opus-5-5",
        "stop_reason": "end_turn",
        "assistant_text_chars": len(reply_a) + len(reply_b) + 3,
        "thinking_chars": len(thought_a) + len(thought_b),
        "ends_with_question": 1,
        "assistant_messages": 2,
    }
    serialized = json.dumps(item)
    for raw in ("hunter2", "secret internal", "auth.py", "pytest", "synthetic"):
        assert raw not in serialized


def test_stop_sanitizes_bad_stop_reason_and_handles_plain_string_content(tmp_path: Path) -> None:
    lines = [
        {"type": "user", "promptId": "p-2", "message": {"role": "user", "content": "hi"}},
        {
            "type": "assistant",
            "message": {
                "id": "m1",
                "model": "claude-opus-5-5",
                "stop_reason": "free text secret reason",
                "content": "All done with secret-token.",
            },
        },
    ]
    path = tmp_path / "plain.jsonl"
    path.write_text("\n".join(json.dumps(line) for line in lines) + "\n")

    (item,) = hooks.normalize(
        "claude-code",
        "Stop",
        {"session_id": SESSION, "prompt_id": "p-2", "transcript_path": str(path)},
        context(tmp_path),
    )
    assert item["attrs"]["stop_reason"] == ""
    assert item["attrs"]["assistant_text_chars"] == len("All done with secret-token.")
    assert item["attrs"]["ends_with_question"] == 0
    assert item["attrs"]["assistant_messages"] == 1
    assert "secret" not in json.dumps(item)


def test_stop_records_latency_ms_when_present_in_payload_or_timing(tmp_path: Path) -> None:
    ctx = context(tmp_path)
    (direct,) = hooks.normalize(
        "claude-code",
        "Stop",
        {"session_id": SESSION, "prompt_id": "p-1", "latency_ms": 42.5},
        ctx,
    )
    assert direct["attrs"]["latency_ms"] == pytest.approx(42.5)

    (dur,) = hooks.normalize(
        "claude-code",
        "Stop",
        {"session_id": SESSION, "prompt_id": "p-2", "duration_ms": 120},
        ctx,
    )
    assert dur["attrs"]["latency_ms"] == pytest.approx(120.0)

    (nested,) = hooks.normalize(
        "claude-code",
        "Stop",
        {"session_id": SESSION, "prompt_id": "p-3", "timing": {"elapsed_ms": 88.1256}},
        ctx,
    )
    assert nested["attrs"]["latency_ms"] == pytest.approx(88.126)

    (span,) = hooks.normalize(
        "claude-code",
        "Stop",
        {
            "session_id": SESSION,
            "prompt_id": "p-4",
            "timing": {"start_ms": 1000.0, "end_ms": 1175.5},
        },
        ctx,
    )
    assert span["attrs"]["latency_ms"] == pytest.approx(175.5)

    for bad in (-1.0, True, "50", float("nan"), float("inf")):
        (ignored,) = hooks.normalize(
            "claude-code",
            "Stop",
            {"session_id": SESSION, "prompt_id": "p-bad", "latency_ms": bad},
            ctx,
        )
        assert "latency_ms" not in ignored["attrs"]


def test_precompact_and_omp_session_compact_emit_sanitized_compaction(tmp_path: Path) -> None:
    ctx = context(tmp_path)
    (auto,) = hooks.normalize(
        "claude-code", "PreCompact", {"session_id": SESSION, "trigger": "auto"}, ctx
    )
    assert auto["event_type"] == "compaction"
    assert auto["attrs"] == {"trigger": "auto"}

    (manual,) = hooks.normalize(
        "claude-code", "PreCompact", {"session_id": SESSION, "trigger": "manual"}, ctx
    )
    assert manual["attrs"] == {"trigger": "manual"}

    (empty,) = hooks.normalize("claude-code", "PreCompact", {"session_id": SESSION}, ctx)
    assert empty["attrs"] == {"trigger": ""}

    (raw,) = hooks.normalize(
        "claude-code",
        "PreCompact",
        {"session_id": SESSION, "trigger": "secret prompt text hunter2"},
        ctx,
    )
    assert raw["attrs"] == {"trigger": "unknown"}
    assert "hunter2" not in json.dumps(raw)
    assert "secret" not in json.dumps(raw)

    (omp_compact,) = hooks.normalize(
        "omp", "session_compact", {"session_id": SESSION, "trigger": "extension"}, ctx
    )
    assert omp_compact["event_type"] == "compaction"
    assert omp_compact["attrs"] == {"trigger": "extension"}


@pytest.mark.parametrize(
    "output",
    [
        "Error: auth failed password=hunterTWO token=ghp_abcDEF123",
        "Error: API key sk-secretvalue was rejected",
        "Error: Authorization: Bearer abcdef123456789 denied",
        "Error: AKIAIOSFODNN7EXAMPLE not permitted; api_key: zzzsecret",
    ],
)
def test_failure_signature_never_keeps_credentials(output: str) -> None:
    signature = hooks.failure_signature(output)
    for secret in ("hunterTWO", "ghp_", "sk-secretvalue", "abcdef", "AKIA", "zzzsecret"):
        assert secret not in signature
    assert "[REDACTED]" in signature


@pytest.mark.parametrize(
    ("output", "secret"),
    [
        ('Error: login failed token="quoted s3cretvalue"', "s3cretvalue"),
        ("Error: login failed password='pw with spaces'", "spaces"),
        ('Error: bad request {"api_key": "zzzsecret99"}', "zzzsecret99"),
        ("Error: API key abcd1234efgh5678ijkl was rejected", "abcd1234"),
        ("Error: upstream returned zXy9Wv8Ut7Sr6Qp5On4Mm3 denied", "zXy9Wv8"),
        ("Error: login failed credential=hunterpw", "hunterpw"),
        ("Error: API key abXYcd1 was rejected", "abXYcd"),
        ("Error: private_key: 'BEGINxyz' invalid", "BEGINxyz"),
    ],
)
def test_failure_signature_redacts_quoted_spaced_and_unprefixed_credentials(
    output: str, secret: str
) -> None:
    signature = hooks.failure_signature(output)
    assert secret not in signature
    assert "[REDACTED]" in signature


@pytest.mark.parametrize(
    ("output", "expected"),
    [
        ("Error: token expired for request", "Error: token expired for request"),
        (
            "ValueError: password authentication failed",
            "ValueError: password authentication failed",
        ),
        (
            "FileNotFoundError: /Users/me/project/src/agent_introspection/hooks.py missing",
            "FileNotFoundError: ~/project/src/agent_introspection/hooks.py missing",
        ),
        (
            "Error: AbstractSingletonProxyFactoryBean unavailable",
            "Error: AbstractSingletonProxyFactoryBean unavailable",
        ),
        ("Error: invalid secret length", "Error: invalid secret length"),
        ("Error: password incorrect for user", "Error: password incorrect for user"),
    ],
)
def test_failure_signature_keeps_ordinary_diagnostics(output: str, expected: str) -> None:
    signature = hooks.failure_signature(output)
    assert "[REDACTED]" not in signature
    assert signature == expected


@pytest.mark.parametrize(
    ("output", "leaked", "expected_marker"),
    [
        (
            "AssertionError: assert 'private customer prompt text' == 'expected result'",
            "private customer",
            "'...'",
        ),
        (
            'AssertionError: "alice@example.com" != "bob@example.com"',
            "alice@example.com",
            '"..."',
        ),
        (
            "AssertionError: 'alice' != 'bob'",
            "alice",
            "'...'",
        ),
        (
            "ValueError: invalid payload 'SuperSecretCustomerRecord'",
            "SuperSecretCustomerRecord",
            "'...'",
        ),
        (
            "Error: rejected token eyJhbGciOiJIUzI1NiJ9.eyJ1c2VyIjoiYWxpY2UifQ.sig9876543",
            "eyJhbGci",
            "<token>",
        ),
        (
            "Error: bad blob SGVsbG8gd29ybGRzZWNyZXQ= in response",
            "SGVsbG8g",
            "<token>",
        ),
        (
            "Error: opaque id aB3dE6fG9hI2jK5l failed validation",
            "aB3dE6fG9hI2jK5l",
            "<token>",
        ),
        (
            "Error: can't read 'SuperSecretCustomerData' from store",
            "SuperSecretCustomerData",
            "can't read '...'",
        ),
        (
            "Error: isn't matching 'alice@example.com' in payload",
            "alice@example.com",
            "isn't matching '...'",
        ),
        (
            "ValueError: invalid payload `SuperSecretCustomerData`",
            "SuperSecretCustomerData",
            "`...`",
        ),
        (
            "AssertionError: `alice` != `bob`",
            "alice",
            "`...` != `...`",
        ),
    ],
)
def test_failure_signature_scrubs_quoted_literals_in_assertions_and_opaque_tokens(
    output: str, leaked: str, expected_marker: str
) -> None:
    signature = hooks.failure_signature(output)
    assert leaked not in signature
    assert expected_marker in signature


def test_failure_signature_keeps_trivial_backtick_identifier_outside_assertions() -> None:
    assert hooks.failure_signature("Error: missing key `status`") == "Error: missing key `status`"


def test_claude_failure_and_subagent_events(tmp_path: Path) -> None:
    ctx = context(tmp_path)
    (failure,) = hooks.normalize(
        "claude-code",
        "StopFailure",
        {"session_id": SESSION, "prompt_id": "p", "error": "rate_limit", "error_details": "x y"},
        ctx,
    )
    assert failure["attrs"] == {"prompt_id": "p", "error_class": "rate_limit"}
    (weird,) = hooks.normalize(
        "claude-code", "StopFailure", {"session_id": SESSION, "error": "free text here"}, ctx
    )
    assert weird["attrs"]["error_class"] == "unknown"
    (agent,) = hooks.normalize(
        "claude-code",
        "SubagentStart",
        {"session_id": SESSION, "agent_id": "a1", "agent_type": "Explore", "prompt_id": "p"},
        ctx,
    )
    assert agent["attrs"] == {"agent_id": "a1", "agent_type": "Explore", "prompt_id": "p"}


def test_omp_events(tmp_path: Path) -> None:
    ctx = context(tmp_path)
    base = {"session_id": SESSION, "cwd": "/Users/me/p"}
    (call,) = hooks.normalize(
        "omp",
        "tool_call",
        base | {"tool_use_id": "c1", "tool_name": "bash", "tool_input": {"command": "git status"}},
        ctx,
    )
    assert (call["attrs"]["command_head"], call["attrs"]["command_sub"]) == ("git", "status")
    (approval,) = hooks.normalize(
        "omp",
        "tool_approval_resolved",
        base | {"tool_use_id": "c1", "tool_name": "bash", "approved": False},
        ctx,
    )
    assert approval["attrs"] == {"tool_use_id": "c1", "tool_name": "bash", "approved": 0}
    (start,) = hooks.normalize("omp", "auto_retry_start", base | {"attempt": 2}, ctx)
    (end,) = hooks.normalize("omp", "auto_retry_end", base | {"attempt": 2, "success": True}, ctx)
    assert start["attrs"] == {"attempt": 2, "phase": "start"}
    assert end["attrs"] == {"attempt": 2, "phase": "end", "success": 1}
    (steer,) = hooks.normalize("omp", "input", base | {"text": PROMPT, "idle": False}, ctx)
    assert steer["attrs"] == {"prompt_length": len(PROMPT)}
    assert PROMPT not in json.dumps(steer)
    assert hooks.normalize("omp", "input", base | {"text": PROMPT, "idle": True}, ctx) == []
    failure = base | {
        "tool_use_id": "c1",
        "tool_name": "bash",
        "error": "ModuleNotFoundError: No module named 'x' at /Users/me/p/a.py",
        "exit_code": 1,
    }
    (result,) = hooks.normalize("omp", "tool_result", failure, ctx)
    assert result["event_type"] == "tool_failure"
    assert result["attrs"]["failure_signature"].startswith("ModuleNotFoundError")
    assert result["attrs"]["exit_code"] == 1
    assert "/Users/me" not in json.dumps(result)


def test_unknown_producer_event_and_missing_session_are_rejected(tmp_path: Path) -> None:
    with pytest.raises(ValueError, match="producer"):
        hooks.normalize("gemini", "Stop", {"session_id": SESSION}, context(tmp_path))
    with pytest.raises(ValueError, match="producer"):
        hooks.normalize("codex", "UserPromptSubmit", {"session_id": SESSION}, context(tmp_path))
    with pytest.raises(ValueError, match="unsupported"):
        hooks.normalize("claude-code", "Notification", {"session_id": SESSION}, context(tmp_path))
    with pytest.raises(ValueError, match="session_id"):
        hooks.normalize("claude-code", "PreToolUse", {}, context(tmp_path))


def test_no_raw_argument_or_output_text_in_records(tmp_path: Path) -> None:
    secret = "printf '%s' \"Hunter2 password value\" > /tmp/leak"
    ctx = context(tmp_path)
    records = hooks.normalize(
        "claude-code",
        "PreToolUse",
        {"session_id": SESSION, "tool_name": "Bash", "tool_input": {"command": secret}},
        ctx,
    ) + hooks.normalize(
        "claude-code",
        "PostToolUseFailure",
        {"session_id": SESSION, "tool_name": "Bash", "error": "hunter2-password-value leaked"},
        ctx,
    )
    serialized = json.dumps(records)
    assert "Hunter2" not in serialized
    assert "hunter2" not in serialized
    assert secret not in serialized
    attrs = records[0]["attrs"]
    assert (attrs["command_head"], attrs["verification_kinds"], attrs["gate_run"]) == (
        "printf",
        [],
        0,
    )


def test_write_is_atomic_and_main_never_fails(tmp_path: Path) -> None:
    envelope = {"session_id": SESSION, "tool_name": "Bash", "tool_input": {"command": "ls"}}
    missing = tmp_path / "missing.toml"
    assert hooks.main("claude-code", "PreToolUse", missing, lambda: json.dumps(envelope)) == 0
    (written,) = hooks.inbox_dir().iterdir()
    assert json.loads(written.read_text())["schema"] == hooks.SCHEMA
    assert written.name == json.loads(written.read_text())["event_id"] + ".json"

    truncated = '{"prompt": "' + PROMPT + '"'
    assert hooks.main("claude-code", "UserPromptSubmit", missing, lambda: truncated) == 0
    log = hooks.log_file().read_text()
    assert "claude-code UserPromptSubmit JSONDecodeError" in log
    assert PROMPT not in log


def test_main_lets_a_normalizer_defect_raise(tmp_path: Path) -> None:
    def defect() -> str:
        raise TypeError("normalizer defect")

    with pytest.raises(TypeError):
        hooks.main("claude-code", "PreToolUse", tmp_path / "missing.toml", defect)
    assert not hooks.log_file().exists()


def test_home_directories_redact_on_every_platform() -> None:
    assert hooks.redact_home("/Users/me/a /home/adam-ai/b /root/c") == "~/a ~/b ~/c"
    assert hooks.redact_home("--dir=/root") == "--dir=~"
    assert hooks.redact_home("/rootfs/x") == "/rootfs/x"
    signature = hooks.failure_signature("FileNotFoundError: /home/adam-ai/p/x.py and /root/y")
    assert "adam-ai" not in signature
    assert "/root" not in signature
    assert signature.startswith("FileNotFoundError: ~/p/x.py and ~")


def test_every_home_path_in_one_argument_is_redacted() -> None:
    value = "~/.omp/**/x;/Users/someone/.claude/**/x;/Users/someone/.agents/**/x"
    assert hooks.redact_home(value) == "~/.omp/**/x;~/.claude/**/x;~/.agents/**/x"


def test_the_hook_command_help_names_exactly_the_producers_it_accepts(
    capsys: pytest.CaptureFixture[str],
) -> None:
    with pytest.raises(SystemExit):
        main(["hook", "--help"])

    lines = capsys.readouterr().out.splitlines()
    producer = next(line.split(None, 1)[1] for line in lines if line.startswith("  producer "))
    assert producer == " or ".join(hooks.PRODUCERS)
