from __future__ import annotations

import re
from typing import Any

import pytest

from agent_introspection import classify, error_clustering, facts, hooks, redact
from agent_introspection.analysis import jev_actions

SYNTHETIC_CASES: tuple[tuple[str, str, str, str], ...] = (
    (
        "json_quoted_password",
        'error {"password": "Sup3rSecretJsonVal99"}',
        "Sup3rSecretJsonVal99",
        "kv_secret",
    ),
    (
        "spaced_password",
        "error connect failed with password my_spaced_secret_99 on db",
        "my_spaced_secret_99",
        "kv_secret",
    ),
    (
        "uri_userinfo_password",
        "error connect postgres://admin:PgUriSecret99@db.internal:5432/app failed",
        "PgUriSecret99",
        "uri_password",
    ),
    (
        "basic_auth_header",
        "error Authorization: Basic dXNlcjpwYXNzMTIzNDU2Nzg5 failed",
        "dXNlcjpwYXNzMTIzNDU2Nzg5",
        "kv_secret",
    ),
    (
        "cli_basic_u",
        "error curl -u admin:CliBasicPass99 https://api.example.com failed",
        "CliBasicPass99",
        "cli_secret",
    ),
    (
        "cli_basic_quoted",
        'error curl --user "admin:QuotedBasicPass99" https://api.example.com failed',
        "QuotedBasicPass99",
        "cli_secret",
    ),
    (
        "aws_asia_key",
        "error token " + "ASIA" + "IOSFODNN7TESTKEY rejected",
        "ASIA" + "IOSFODNN7TESTKEY",
        "prefixed_secret",
    ),
    (
        "slack_xoxb_token",
        "error token " + "xoxb-" + "1234567890-testtokenvalue rejected",
        "xoxb-" + "1234567890-testtokenvalue",
        "prefixed_secret",
    ),
    (
        "incomplete_pem_block",
        "error " + "-----BEGIN RSA " + "PRIVATE KEY----- MIIEpAIBAAKCAQEATestKeyBody",
        "MIIEpAIBAAKCAQEATestKeyBody",
        "pem_private_key",
    ),
    (
        "opaque_mixed_token",
        "error rejected K9mP2qR7vX4nB8zW1cF6hJ3tL5yN0aD8",
        "K9mP2qR7vX4nB8zW1cF6hJ3tL5yN0aD8",
        "opaque_token",
    ),
    (
        "posix_home_path",
        "error reading /Users/alice/projects/app.toml failed",
        "/Users/alice",
        "home_path",
    ),
    (
        "private_posix_home_path",
        "error reading /private/Users/alice/projects/app.toml failed",
        "/private/Users/alice",
        "home_path",
    ),
    (
        "windows_home_path",
        r"error reading C:\Users\alice\projects\app.toml failed",
        r"C:\Users\alice",
        "home_path",
    ),
    (
        "email_address",
        "error contact alice.smith@example.com for access",
        "alice.smith@example.com",
        "email",
    ),
)


@pytest.mark.parametrize(("name", "sample", "forbidden", "expected_kind"), SYNTHETIC_CASES)
def test_all_python_redaction_boundaries_strip_synthetic_secrets(
    name: str, sample: str, forbidden: str, expected_kind: str
) -> None:
    outputs = {
        "redact_egress": redact.redact_egress(sample),
        "classify.redact": classify.redact(sample),
        "jev_actions.sanitize_text": jev_actions.sanitize_text(sample),
        "error_clustering": error_clustering._sanitize_untruncated(sample),
        "hooks.normalized_failure_line": hooks.normalized_failure_line(sample),
    }
    for boundary, result in outputs.items():
        assert forbidden not in result, f"{boundary} leaked {name}: {result!r}"
    assert expected_kind in redact.detect_secret_kinds(sample), name


def test_egress_redaction_preserves_safe_prose_urls_uuids_and_commit_shas() -> None:
    commit_sha = "a1b2c3d4e5f60718293a4b5c6d7e8f9012345678"
    trace_uuid = "550e8400-e29b-41d4-a716-446655440000"
    safe = (
        f"Check http://127.0.0.1:4175/api/view for commit {commit_sha}\n"
        f"and trace {trace_uuid} in src/agent_introspection/redact.py."
    )
    cleaned = redact.redact_egress(safe)
    assert cleaned == safe
    assert redact.detect_secret_kinds(safe) == ()


def test_cli_basic_auth_ignores_hyphenated_http_dirs_and_docker_uid_flags() -> None:
    assert "cli_basic_auth" not in redact.detect_exposure_kinds(
        "tmpdir=$(mktemp -d /tmp/scb-wave3-mocked-http-dir.XXXXXX) && rg -u foo:barbaz ."
    )
    assert "cli_basic_auth" not in redact.detect_exposure_kinds(
        "docker run --user 1000:1000 alpine id"
    )
    assert "cli_basic_auth" in redact.detect_exposure_kinds(
        "curl -s -u svcuser:supersecret https://api.example.com"
    )
    assert "cli_basic_auth" in redact.detect_exposure_kinds(
        "curl --user svcuser:supersecret https://api.example.com"
    )


def _canned_classify_response() -> dict[str, Any]:
    return {
        "model": classify.JEV_PINNED_MODEL,
        "answers": {
            "task_type": {"type": "choice", "choice": "bugfix", "confidence": 0.9},
            "correction": {"type": "noul", "noul": 0.1},
            "correction_kind": {
                "type": "choice",
                "choice": "incorrect_result",
                "confidence": 0.8,
            },
            "sentiment": {
                "type": "score",
                "score": 1.0,
                "probabilities": {"0": 0.1, "1": 0.8, "2": 0.1},
                "confidence": 0.8,
            },
            "proactive_gap": {"type": "noul", "noul": 0.1},
            "handoff_intent": {"type": "choice", "choice": "new_task", "confidence": 0.8},
            "handoff_any_fits": {"type": "noul", "noul": 0.9},
            "prompt_specificity": {
                "type": "score",
                "score": 1.0,
                "probabilities": {"0": 0.1, "1": 0.8, "2": 0.1},
            },
            "complexity": {
                "type": "score",
                "score": 1.0,
                "probabilities": {"0": 0.1, "1": 0.8, "2": 0.1},
            },
            "rework_severity": {
                "type": "score",
                "score": 0.0,
                "probabilities": {"0": 0.9, "1": 0.05, "2": 0.05},
            },
            "friction_target": {"type": "choice", "choice": "none", "confidence": 0.9},
        },
        "usage": {"input_tokens": 120},
    }


def test_classify_decide_serialized_egress_body_contains_zero_synthetic_secrets() -> None:
    captured: list[bytes] = []

    def fake_post(body: bytes, _key: str) -> dict[str, Any]:
        captured.append(body)
        return _canned_classify_response()

    combined = "\n".join(sample for _, sample, _, _ in SYNTHETIC_CASES)
    classify.decide("claude-code", combined, "fake-key", fake_post)

    assert len(captured) == 1
    wire = captured[0].decode("utf-8")
    for name, _, forbidden, _ in SYNTHETIC_CASES:
        assert forbidden not in wire, f"classify.decide leaked {name} on wire"
        assert forbidden.replace("\\", "\\\\") not in wire, f"classify.decide leaked {name} on wire"


def test_jev_actions_serialized_egress_body_contains_zero_synthetic_secrets() -> None:
    captured: list[bytes] = []

    def fake_post(body: bytes, _key: str) -> dict[str, Any]:
        captured.append(body)
        return {
            "model": classify.JEV_PINNED_MODEL,
            "answers": {"rule_mechanizable": {"type": "noul", "noul": 0.2}},
            "usage": {"input_tokens": 80},
        }

    combined = "\n".join(sample for _, sample, _, _ in SYNTHETIC_CASES)
    jev_actions.evaluate_jev_action(
        "rule_mechanizable",
        {"rule_text": combined},
        key="fake-key",
        post=fake_post,
    )

    assert len(captured) == 1
    wire = captured[0].decode("utf-8")
    for name, _, forbidden, _ in SYNTHETIC_CASES:
        assert forbidden not in wire, f"jev_actions leaked {name} on wire"
        assert forbidden.replace("\\", "\\\\") not in wire, f"jev_actions leaked {name} on wire"


@pytest.mark.parametrize("template", ["select_logs.sql", "select_spans.sql"])
def test_sql_projections_stay_aligned_with_shared_redaction_rules(template: str) -> None:
    sql = facts.render_select(template, "1")

    def sql_lit(text: str) -> str:
        return "'" + text.replace("\\", "\\\\").replace("'", "''") + "'"

    for pattern, repl in redact.SQL_DIAGNOSTIC_REDACTIONS:
        assert sql_lit(pattern) in sql
        assert sql_lit(repl) in sql
    assert sql_lit(redact.SQL_HOME_WINDOWS_PATTERN) in sql
    assert sql_lit(redact.SQL_HOME_POSIX_PATTERN) in sql
    for forbidden_key in ("'email'", "'extensionPath'", "'err'"):
        assert forbidden_key in sql


def test_detect_exposure_kinds_tags_secrets_and_emails_without_home_path_noise() -> None:
    sample = (
        "connect postgres://admin:PgUriSecret99@db.internal:5432/app "
        "with email alice.smith@example.com from /Users/alice/repo"
    )
    kinds = redact.detect_exposure_kinds(sample)
    assert "uri_password" in kinds
    assert "email" in kinds
    assert "home_path" not in kinds
    assert redact.detect_exposure_kinds("reading /Users/alice/projects/app.py") == ()
    assert redact.detect_exposure_kinds("rg -u foo:barbaz src/") == ()
    assert "cli_basic_auth" in redact.detect_exposure_kinds("curl -u admin:Pass1234 https://x.io")


def test_select_logs_exposure_patterns_match_shared_redact_registry() -> None:
    sql = facts.render_select("select_logs.sql", "1")

    def sql_lit(text: str) -> str:
        return "'" + text.replace("\\", "\\\\").replace("'", "''") + "'"

    for kind, pattern in redact.EXPOSURE_KIND_PATTERNS:
        assert f"'{kind}'" in sql
        assert sql_lit(pattern) in sql
    assert "'x.exposure_kinds'" in sql
    assert "'x.exposure_surface'" in sql


def test_hooks_stamp_metadata_only_exposure_tags_without_retaining_secrets() -> None:
    secret_val = "Sup3rSecretHookVal99"
    attrs = hooks.tool_call_attrs({
        "tool_use_id": "tu-1",
        "tool_name": "Bash",
        "tool_input": {"command": f"curl -u admin:{secret_val} https://api.example.com"},
        "cwd": "/Users/alice/repo",
    })
    assert "cli_basic_auth" in attrs["exposure_kinds"]
    assert attrs["exposure_surface"] == "tool_arguments"
    assert secret_val not in str(attrs)

    clean_attrs = hooks.tool_call_attrs({
        "tool_use_id": "tu-2",
        "tool_name": "Bash",
        "tool_input": {"command": "pytest tests/"},
        "cwd": "/Users/alice/repo",
    })
    assert "exposure_kinds" not in clean_attrs


@pytest.mark.parametrize("template", ["select_logs.sql", "select_spans.sql"])
def test_sql_email_scan_matches_python_git_and_noreply_exclusions(template: str) -> None:
    sql = facts.render_select(template, "1")

    def sql_lit(text: str) -> str:
        return "'" + text.replace("\\", "\\\\").replace("'", "''") + "'"

    assert sql_lit(redact.EMAIL_NOREPLY_EXCLUDE_PATTERN) in sql
    assert sql_lit(redact.EMAIL_GIT_HEADER_LINE_PATTERN) in sql
    assert sql_lit(redact.EMAIL_LINE_SPLIT_PATTERN) in sql

    email_re = re.compile(dict(redact.EXPOSURE_KIND_PATTERNS)["email"])
    split_re = re.compile(redact.EMAIL_LINE_SPLIT_PATTERN)
    git_re = re.compile(redact.EMAIL_GIT_HEADER_LINE_PATTERN)
    noreply_re = re.compile(redact.EMAIL_NOREPLY_EXCLUDE_PATTERN)

    def simulate_sql_email_scan(text: str) -> list[str]:
        filtered = "\n".join("" if git_re.search(line) else line for line in split_re.split(text))
        return [
            m.group(0) for m in email_re.finditer(filtered) if not noreply_re.search(m.group(0))
        ]

    samples: tuple[tuple[str, list[str]], ...] = (
        ("octocat@users.noreply.github.com", []),
        ("12345+octocat@sub.users.noreply.github.com", []),
        ("Author: Alice <alice@corp.com>\nSigned-off-by: Bob <bob@corp.com>", []),
        ("+Co-Authored-By: Claude <noreply@anthropic.com>", []),
        ("-Reviewed-by: Carol <carol@corp.com>", []),
        ("  Acked-by: Dave <dave@corp.com>", []),
        ("Commit: Eve <eve@corp.com>\nCommitter: Frank <frank@corp.com>", []),
        ("From: Grace <grace@corp.com>", []),
        ('{"cmd":"git commit -m \\"fix\\nCo-Authored-By: A <a@corp.com>\\""}', []),
        (
            "Author: Alice <alice@corp.com>\nPlease contact customer@acme.com",
            ["customer@acme.com"],
        ),
        (
            "123+bot@users.noreply.github.com and customer@acme.com",
            ["customer@acme.com"],
        ),
        ("Please email author: customer@acme.com", ["customer@acme.com"]),
    )
    for sample, expected_matches in samples:
        got_sql = simulate_sql_email_scan(sample)
        got_py = "email" in redact.detect_exposure_kinds(sample)
        assert got_sql == expected_matches, sample
        assert bool(got_sql) is got_py, f"Python/SQL parity mismatch on {sample!r}"
