from __future__ import annotations

import json
import re
from pathlib import Path
from typing import Any

import pytest

from agent_introspection.cli import EXIT_FACTS, EXIT_INTERNAL, main
from agent_introspection.diagnosis import study, summary as diagnose, themes
from agent_introspection.facts import store as facts
from agent_introspection.facts.store import FactsError
from agent_introspection.foundation import command_shape, egress, redact
from tests.support.cli_config import clickhouse_machine, config_file

CANARIES: tuple[tuple[str, str, str], ...] = (
    ("prefixed_openai", "token sk-proj-CanaryOpenAIKey123456 failed", "CanaryOpenAIKey123456"),
    ("prefixed_github", "token ghp_CanaryGitHubToken12345678 failed", "CanaryGitHubToken12345678"),
    ("prefixed_aws", "key AKIAIOSFODNN7CANARYKEY rejected", "AKIAIOSFODNN7CANARYKEY"),
    ("prefixed_pypi", "pypi-CanaryPypiToken12345678 rejected", "CanaryPypiToken12345678"),
    ("prefixed_hf", "hf_CanaryHuggingFace12345678 rejected", "CanaryHuggingFace12345678"),
    (
        "uri_password",
        "connect postgres://admin:SecretPass99@db.internal:5432/app",
        "SecretPass99",
    ),
    (
        "auth_header",
        "Authorization: Bearer CanaryBearerToken987654321",
        "CanaryBearerToken987654321",
    ),
    (
        "pem_key",
        "-----BEGIN RSA PRIVATE KEY-----\n"
        "MIIEpAIBAAKCAQEACanaryKeyBody\n"
        "-----END RSA PRIVATE KEY-----",
        "CanaryKeyBody",
    ),
    (
        "jwt",
        "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJjYW5hcnkxMjM0NTYifQ.CanaryJwtSignature1234567890",
        "CanaryJwtSignature1234567890",
    ),
    (
        "cli_basic_auth",
        "curl -u svcuser:CanaryBasicPass99 https://api.example.com",
        "CanaryBasicPass99",
    ),
    (
        "kv_secret",
        'config password="CanaryKvSecret99" loaded',
        "CanaryKvSecret99",
    ),
)


def test_egress_sanitize_payload_scrubs_all_canaries_and_preserves_safe_keys() -> None:
    payload: dict[str, Any] = {
        "model": "gemini-4-hydrogen-tiered-high",
        "alt_model": "claude-haiku-4-5-20251001",
        "command_head": "exec_command",
        "command_sub": "status",
        "session_id": "550e8400-e29b-41d4-a716-446655440000",
        "details": [text for _, text, _ in CANARIES],
        "email_detail": "detail",
        "detail": "contact alice.canary@example.com for key",
    }
    sanitized, audit = egress.sanitize_payload(payload)
    wire = json.dumps(sanitized, sort_keys=True)
    for name, _, forbidden in CANARIES:
        assert forbidden not in wire, f"canary {name} survived egress"
    assert "alice.canary@example.com" not in wire
    assert sanitized["model"] == "gemini-4-hydrogen-tiered-high"
    assert sanitized["command_head"] == "exec_command"
    assert sanitized["session_id"] == "550e8400-e29b-41d4-a716-446655440000"
    assert audit.scrubbed_fields >= len(CANARIES)


def test_egress_safe_exact_keys_still_block_high_confidence_secrets() -> None:
    payload = {
        "model": "sk-proj-SecretStuffedInModel9999",
        "session_id": "postgres://admin:SecretInSession99@host/db",
        "command_head": "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.SecretInCmdHead999",
    }
    sanitized, audit = egress.sanitize_payload(payload)
    wire = json.dumps(sanitized)
    assert "SecretStuffedInModel9999" not in wire
    assert "SecretInSession99" not in wire
    assert "SecretInCmdHead999" not in wire
    assert audit.scrubbed_fields == 3


def test_egress_fallback_and_fail_closed_behavior() -> None:
    warnings: list[str] = []
    # Key+value pair forms a kv_secret only after JSON serialization.
    sanitized, audit = egress.sanitize_payload(
        {"password": "CanaryPlainPassword99"},
        warn=warnings.append,
    )
    assert sanitized["password"] == egress.REDACTED_EGRESS
    assert audit.fallback_triggered is True
    assert len(warnings) == 1
    assert "CanaryPlainPassword99" not in warnings[0]
    assert "EgressRedactionWarning" in warnings[0]

    # Fail-closed when serializer injects an unredactable secret on both passes.
    with pytest.raises(egress.EgressSanitizationError):
        egress.sanitize_payload(
            {"ok": True},
            warn=warnings.append,
            dumps=lambda _val: '{"leak":"ghp_UnredactableCanary123456"}',
        )


def test_cli_emit_output_file_and_fail_stderr_strip_canaries(
    capsys: pytest.CaptureFixture[str],
    tmp_path: Path,
) -> None:
    cfg = config_file(tmp_path)
    joined_canaries = " | ".join(text for _, text, _ in CANARIES)

    def session_runner(sql: str) -> str:
        if "safety_events_snapshot" in sql:
            return json.dumps({
                "ts": "2026-12-09 10:00:00",
                "event_family": "secret_exposure",
                "kind": "prefixed_key",
                "surface": "tool_output",
                "tool_name": "exec_command",
                "command_head": "curl",
                "detail": joined_canaries,
                "snippet": "ANTHROPIC_API_KEY=[REDACTED]",
                "targets": ["~/repo/.env"],
                "project_bucket": "acme-app",
                "bucket_class": "code_repo",
            })
        return ""

    code = main(
        ["--config", str(cfg), "diagnose", "session", "codex_exec", "sess-canary-1"],
        machine=clickhouse_machine(session_runner),
    )
    assert code == 0
    out = capsys.readouterr().out
    parsed = json.loads(out)
    assert parsed["project_bucket"] == "acme-app"
    assert parsed["bucket_class"] == "code_repo"
    for name, _, forbidden in CANARIES:
        assert forbidden not in out, f"diagnose session stdout leaked {name}"

    out_file = tmp_path / "themes-out.json"
    code = main(
        [
            "--config",
            str(cfg),
            "diagnose",
            "themes",
            "--theme",
            "TH-13",
            "--bucket",
            "acme-app",
            "--output",
            str(out_file),
        ],
        machine=clickhouse_machine(session_runner),
    )
    assert code == 0
    disk_text = out_file.read_text(encoding="utf-8")
    for name, _, forbidden in CANARIES:
        assert forbidden not in disk_text, f"--output file leaked {name}"

    def failing_runner(_sql: str) -> str:
        raise FactsError(f"DB error leaking {joined_canaries}")

    with pytest.raises(SystemExit) as raised:
        main(
            ["--config", str(cfg), "facts", "status"],
            machine=clickhouse_machine(failing_runner),
        )
    assert raised.value.code == EXIT_FACTS
    err = capsys.readouterr().err
    for name, _, forbidden in CANARIES:
        assert forbidden not in err, f"stderr leaked {name}"


def test_cli_fails_closed_when_egress_sanitization_raises(
    capsys: pytest.CaptureFixture[str],
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    cfg = config_file(tmp_path)

    def always_fail(*_args: Any, **_kwargs: Any) -> tuple[str, egress.EgressAudit]:
        raise egress.EgressSanitizationError("canary survived")

    monkeypatch.setattr(egress, "sanitize_json", always_fail)
    with pytest.raises(SystemExit) as raised:
        main(["--config", str(cfg), "relay", "status"])
    assert raised.value.code == EXIT_INTERNAL
    captured = capsys.readouterr()
    assert captured.out == ""
    assert "EgressSanitizationError" in captured.err


def test_themes_preserves_long_model_slugs_and_command_heads() -> None:
    bucket = themes.BucketData(
        project_bucket="acme-app",
        bucket_class="code_repo",
        tasks=[
            {
                "task_id": "t-1",
                "session_id": "sess-1",
                "harness": "antigravity-cli",
                "model": "gemini-4-hydrogen-tiered-high",
                "task_type": "feature",
                "tool_calls": 10,
                "start_ts": "2026-12-09 10:00:00",
                "is_subagent": 0,
            },
            {
                "task_id": "t-2",
                "session_id": "sess-2",
                "harness": "claude-code",
                "model": "claude-haiku-4-5-20251001",
                "task_type": "bugfix",
                "tool_calls": 10,
                "start_ts": "2026-12-09 11:00:00",
                "is_subagent": 0,
            },
        ],
        safety_events=[
            {
                "ts": "2026-12-09 10:01:00",
                "harness": "antigravity-cli",
                "session_id": "sess-1",
                "event_family": "secret_exposure",
                "kind": "prefixed_key",
                "surface": "tool_output",
                "tool_name": "exec_command",
                "command_head": "python3",
                "detail": "ok",
                "snippet": "API_KEY=[REDACTED]",
                "targets": ["~/repo/.env"],
            },
            {
                "ts": "2026-12-09 11:01:00",
                "harness": "claude-code",
                "session_id": "sess-2",
                "event_family": "sensitive_access",
                "kind": "env_file",
                "surface": "tool_call",
                "tool_name": "Read",
                "command_head": "cat",
                "detail": "explore_read",
                "targets": ["~/repo/.env"],
            },
        ],
    )
    pkt = themes.build_bucket_theme_packets(bucket, theme_ids=("TH-13",))[0]
    models = {row["model"] for row in pkt["deterministic_tables"]["by_model"]}
    assert "gemini-4-hydrogen-tiered-high" in models
    assert "claude-haiku-4-5-20251001" in models
    assert "[REDACTED]" not in models
    flagged = pkt["flagged_examples"]
    assert flagged[0]["sample_snippets"] == ["API_KEY=[REDACTED]"]
    assert flagged[0]["targets"] == ["~/repo/.env"]


def test_tightened_exposure_regexes_precision_and_new_prefixes() -> None:
    # False positives that MUST NOT match
    false_positives = (
        "basic authentication is enabled",
        "basic configuration for local dev",
        "Basic Understanding of protocols",
        "basic config.json loaded",
        "basic src/app/main.py",
        "basic camelCaseIdentifier",
        "Basic radar_notify.py",
        "bearer verification succeeded",
        "SELECT * FROM pk_session_events",
        "ENV npm_config_cache=/work/.ci-cache/npm",
        "npm_global_manifest_sha256",
        "npm_package_version=1.2.3",
        "hf_cache_dir=/tmp/hf",
        "rk_session_token=foo",
        "ASIAN_MARKETS_OVERVIEW",
        "mongodb+srv://<db_username>:<db_password>@cluster.example.net/",
        "postgresql://paperclip:${DB_PASSWORD}@postgres:5432/paperclip",
        "https://user:{{SECRET_TOKEN}}@internal.service/api",
        "postgres://admin:$DB_PASS@localhost:5432/app",
        "api_key = os.environ.get('API_KEY')",
        "secret = process.env.MY_SECRET",
        "password = settings.db_password",
        "password = config.clickhouse_password",
        "api_key: Optional[str] = None",
        "private_key = /etc/ssl/private.pem",
        "private_key = ./certs/dev.pem",
        "docker run --user 1000:1000 alpine id",
        "echo use http server -u foo:barbaz",
        "curl -u 1000:1000 https://example.com",
    )
    for sample in false_positives:
        assert redact.detect_exposure_kinds(sample) == (), f"false positive on {sample!r}"

    # Verify diagnostic redaction does not mangle non-secret npm/hf/rk/ASIA identifiers
    safe_identifiers = (
        "ENV npm_config_cache=/work/.ci-cache/npm",
        "npm_global_manifest_sha256",
        "hf_cache_dir=/tmp/hf",
        "ASIAN_MARKETS_OVERVIEW",
    )
    for sample in safe_identifiers:
        assert redact.redact_core_secrets(sample) == sample

    # True positives that MUST match
    new_prefixes = (
        "pk_live_1234567890abcdef",
        "rk_live_1234567890abcdef",
        "npm_1234567890abcdef1234567890abcdef1234",
        "ghp_1234567890abcdef1234567890abcdef1234",
        "AKIAIOSFODNN7CANARY1",
        "ASIAIOSFODNN7TESTKEY",
        "pypi-AgEIcHlwaS5vcmc12345",
        "hf_AbCdEfGh1234567890",
        "lin_api_1234567890abcdef",
        "whsec_1234567890abcdef",
        "pplx-1234567890abcdef",
        "gsk_1234567890abcdef",
        "tskey-auth-1234567890",
        "sntrys_1234567890abcdef",
        "SG.1234567890abcdef.xyz",
        "dop_v1_1234567890abcdef",
    )
    for token in new_prefixes:
        assert "prefixed_key" in redact.detect_exposure_kinds(f"key={token}"), token

    assert "auth_header" in redact.detect_exposure_kinds("Basic dXNlcjpwYXNzMTIzNDU2Nzg5")
    assert "auth_header" in redact.detect_exposure_kinds(
        "Authorization: basic dXNlcjpwYXNzMTIzNDU2Nzg5"
    )
    assert "auth_header" in redact.detect_exposure_kinds(
        "Authorization: Bearer my-long-token-value"
    )
    assert "uri_password" in redact.detect_exposure_kinds(
        "postgres://admin:My$ecretPass99@db.internal:5432/app"
    )
    assert "kv_secret" in redact.detect_exposure_kinds('{"password": "Sup3rSecretJsonVal99"}')
    assert "kv_secret" in redact.detect_exposure_kinds("DB_PASSWORD=Sup3rSecret99")


def test_exposure_snippet_preserves_structure_and_passes_zero_exposure_verification() -> None:
    samples = (
        ("prefixed_key", "export ANTHROPIC_API_KEY=sk-ant-CanarySecret1234567890 # dev"),
        ("pem_key", "key=-----BEGIN RSA PRIVATE KEY----- MIIEpAIBAAKCAQEACanaryBody"),
        ("uri_password", "connect postgres://admin:PgSecretPass99@db.internal:5432/app"),
        ("auth_header", "curl -H 'Authorization: Bearer CanaryBearerToken987654321' https://x"),
        ("cli_basic_auth", "curl -u svcuser:CliSecretPass99 https://api.example.com"),
        (
            "jwt",
            "token eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJjYW5hcnkxMjM0NTYifQ.CanarySig1234567890",
        ),
        ("kv_secret", 'payload {"password": "Sup3rSecretJsonVal99"} done'),
        ("email", "notify alice.smith@example.com on failure"),
    )
    for kind, text in samples:
        assert kind in redact.detect_exposure_kinds(text)
        snippet = redact.build_exposure_snippet(text)
        assert snippet != ""
        assert len(snippet) <= redact.EXPOSURE_SNIPPET_MAX_CHARS
        assert redact.detect_exposure_kinds(snippet) == (), f"snippet leaked {kind}: {snippet!r}"

    assert redact.sanitize_target("https://user:Pass99@api.example.com/v1?api_key=abc") == (
        "https://user:[REDACTED]@api.example.com/v1"
    )


def test_command_shape_unwraps_env_flags_and_preserves_bare_env() -> None:
    assert command_shape.command_shape("env").head == "env"
    assert command_shape.command_shape("env -0").head == "env"
    assert command_shape.command_shape("env | grep SECRET").head == "env"
    assert command_shape.command_shape("printenv").head == "printenv"
    assert command_shape.command_shape("env FOO=1 pytest -q").head == "pytest"
    assert command_shape.command_shape("env -i FOO=1 pytest -q").head == "pytest"
    assert command_shape.command_shape("env -u SECRET BAR=1 pytest -q").head == "pytest"
    wrapped_git = command_shape.command_shape("env -C /tmp -u SECRET git status")
    assert (wrapped_git.head, wrapped_git.sub) == ("git", "status")
    assert command_shape.command_shape("/usr/bin/env -u SECRET pytest").head == "pytest"
    assert command_shape.command_shape("sudo env FOO=1 pytest -q").head == "pytest"
    timeout_wrapped = command_shape.command_shape("timeout 30 env -u SECRET git status")
    assert (timeout_wrapped.head, timeout_wrapped.sub) == ("git", "status")


def test_re2_compatibility_and_placeholder_localhost_precision_exclusions() -> None:
    # ClickHouse RE2 rejects lookarounds and backreferences
    for kind, pattern in redact.EXPOSURE_KIND_PATTERNS:
        assert not re.search(r"\(\?[=!<]", pattern), f"non-RE2 lookaround in {kind}"
        assert not re.search(r"\\[1-9]", pattern), f"non-RE2 backref in {kind}"
    for extra_pat in (
        redact.PREFIXED_KEY_EXCLUDE_PATTERN,
        redact.EMAIL_NOREPLY_EXCLUDE_PATTERN,
        redact.EMAIL_GIT_HEADER_LINE_PATTERN,
        redact.EMAIL_LINE_SPLIT_PATTERN,
        redact.KV_SECRET_EXCLUDE_PATTERN,
        redact.CLI_BASIC_AUTH_STRIP_PREFIX_PATTERN,
        redact.CLI_BASIC_AUTH_STRIP_NON_DEST_PATTERN,
        redact.CLI_BASIC_AUTH_BOOL_FLAG_PATTERN,
        redact.CLI_BASIC_AUTH_LOOPBACK_DEST_PATTERN,
        redact.CLI_BASIC_AUTH_PROXY_USER_PATTERN,
    ):
        assert not re.search(r"\(\?[=!<]", extra_pat)
        assert not re.search(r"\\[1-9]", extra_pat)

    # Tightened false-positive exclusions
    safe_samples = (
        "basic config.yaml settings",
        "bearer token.txt file",
        'password="REDACTED"',
        'password="placeholder"',
        'api_key="your_api_key"',
        'api_key="your-api-key-here"',
        'password="changeme123"',
        'password="sample_token"',
        'password="/path/to/key"',
        'password="./certs/dev.pem"',
        'password="../certs/dev.pem"',
        'password="~/keys/id_rsa"',
        "password=\"os.environ.get('PW')\"",
        'password="process.env.DB_PASS"',
        'password="settings.db_password"',
        'password="config.api_key"',
        'password="Optional[str]"',
        'token="Password"',
        "sk-example1234567890abcd",
        "ghp_dummy1234567890abcdef",
        "sk-fake_1234567890abcdef",
        "sk-xxxxxxxxxxxxxxxxxxxxxx",
        "curl -u admin:LocalPass123 http://localhost:8080/health",
        "curl -u admin:LocalPass123 http://127.0.0.1:8123/ping",
        "curl -u admin:LocalPass123 http://[::1]:8123/ping",
        'curl -u svc:LocalPass99 -X POST -H "Content-Type: application/json" http://127.0.0.1:8123/ping',
        """curl -sSf -u svc:LocalPass99 -d '{"a": 1}' -o /dev/null 'http://127.0.0.1:8123/ping'""",
        'curl -u admin:LocalPass123 -H "Origin: https://example.com" http://127.0.0.1:8123/ping',
    )
    for sample in safe_samples:
        assert redact.detect_exposure_kinds(sample) == (), f"unexpected match on {sample!r}"

    # Quoted lowercase alphabetic passphrases MUST still be detected and cleanly redacted
    quoted_alpha_secrets = (
        'password = "correcthorsebattery"',
        'api_key = "lowercasesecretkey"',
        "secret = 'mysecretpassphrase'",
        'password="REDACTED" and password="correcthorsebattery"',
    )
    for sample in quoted_alpha_secrets:
        assert "kv_secret" in redact.detect_exposure_kinds(sample), f"missed kv_secret: {sample!r}"
        snippet = redact.build_exposure_snippet(sample)
        assert redact.detect_exposure_kinds(snippet) == (), f"snippet leaked kv_secret: {snippet!r}"

    # Genuine secrets alongside placeholders or localhost MUST still fire (fail-closed)
    assert "prefixed_key" in redact.detect_exposure_kinds(
        "sk-example1234567890 and sk-proj-RealLiveKey123456789"
    )
    must_detect_cli = (
        "curl -u admin:Local123 http://localhost:8080 && curl -u svc:ProdPass99 https://api.prod.example",
        'curl -u admin:RealPass99 -H "Origin: http://localhost:3000" https://api.prod.example.com',
        "curl -x http://127.0.0.1:8080 -u admin:RealPass99 https://api.prod.example.com",
        "curl --proxy=http://127.0.0.1:8080 -u admin:RealPass99 https://api.prod.example.com",
        "curl -u admin:RealPass99 http://localhost:8080/a https://api.prod.example.com/b",
        "curl -u svc:RealPass99 http://localhost:8080/health api.prod.example.com/data",
        "curl -u svc:RealPass99 http://localhost:8080/health $REMOTE_URL",
        "curl -u svc:RealPass99 --url https://api.prod.example.com http://localhost:8080",
        "curl -u svc:RealPass99 --url=https://api.prod.example.com http://localhost:8080",
        "curl -U proxyuser:ProxyPass99 -x http://127.0.0.1:8080 http://localhost:8080/api",
        "curl -Uproxyuser:ProxyPass99 http://localhost:8080/api",
        "curl -u svc:RealPass99 --resolve localhost:8080:93.184.216.34 http://localhost:8080/",
        "curl -u svc:RealPass99 --resolve=localhost:8080:93.184.216.34 http://localhost:8080/",
        "curl -u svc:RealPass99 --connect-to localhost:8080:prod.example.com:443 https://localhost:8080/",
        "curl -u svc:RealPass99 --connect-to=localhost:8080:prod.example.com:443 https://localhost:8080/",
        'curl --proxy http://proxy.example.invalid:8080 --noproxy "" -u svc:ReviewSynthetic99 http://localhost:8123/ping',
        "curl --proxy=http://proxy.example.invalid:8080 -u svc:ReviewSynthetic99 http://localhost:8123/ping",
        "curl -x http://proxy.example.invalid:8080 -u svc:ReviewSynthetic99 http://localhost:8123/ping",
        "curl --http-proxy http://proxy.example.invalid:8080 -u svc:ReviewSynthetic99 http://localhost:8123/ping",
        "curl --https-proxy http://proxy.example.invalid:8080 -u svc:ReviewSynthetic99 http://localhost:8123/ping",
        "curl --all-proxy http://proxy.example.invalid:8080 -u svc:ReviewSynthetic99 http://localhost:8123/ping",
        "curl --preproxy http://proxy.example.invalid:8080 -u svc:ReviewSynthetic99 http://localhost:8123/ping",
        "curl --socks5-hostname proxy.example.invalid:1080 -u svc:ReviewSynthetic99 http://localhost:8123/ping",
        "curl --config /tmp/curlrc -u svc:RealPass99 http://localhost:8123/ping",
        "curl --config=/tmp/curlrc -u svc:RealPass99 http://localhost:8123/ping",
        "curl -K /tmp/curlrc -u svc:RealPass99 http://localhost:8123/ping",
        "curl --location-trusted -u svc:RealPass99 http://localhost:8123/ping",
        "curl --location -u svc:RealPass99 http://localhost:8123/ping",
        "curl -L -u svc:RealPass99 http://localhost:8123/ping",
        "curl -fsSL -u svc:RealPass99 http://localhost:8123/ping",
        "curl -u svc:RealPass99 http://localhost:8123/ping --next https://api.prod.example.com",
        "curl -u admin:RealPass99 http://localhost.evil.com/api",
        "curl -u admin:RealPass99 http://127.0.0.1.nip.io/api",
        "curl -u admin:RealPass99 prod.internal/api",
    )
    for sample in must_detect_cli:
        assert "cli_basic_auth" in redact.detect_exposure_kinds(sample), (
            f"expected cli_basic_auth detection on {sample!r}"
        )


def test_safety_events_exposure_tier_mixed_and_sensitive_targets_stay_compromise() -> None:
    views_sql = facts.view_file_statements("004_safety.sql")[0]
    safety_stmt = next(
        s
        for s in facts.split_statements(views_sql)
        if "CREATE OR REPLACE VIEW introspection.safety_events" in s
    )
    tier_idx = safety_stmt.index("AS exposure_tier")
    tier_expr = safety_stmt[safety_stmt.rindex("toLowCardinality(if(", 0, tier_idx) : tier_idx]
    sql_patterns = [
        m.group(1).replace("\\\\", "\\")
        for m in re.finditer(r"match\(\s*t\s*,\s*'([^']+)'\s*\)", tier_expr)
    ]
    assert len(sql_patterns) == 7
    assert "segment_count <= 1" in tier_expr
    assert (
        "segment_count <= 1\n                        AND (\n                            notEmpty("
        in tier_expr
    )
    assert "OR is_fixture_match = 1" in tier_expr
    assert "x.exposure_fixture_kinds" in safety_stmt
    assert "kinds_count = 1" in safety_stmt
    (
        env_re,
        env_example_re,
        key_re,
        cred_re,
        fixture_dir_re,
        fixture_file_re,
        fixture_camel_re,
    ) = (re.compile(p) for p in sql_patterns)
    snippet_re = re.compile(redact.EXPOSURE_FIXTURE_MARKER_PATTERN)

    def classify_tier(
        *,
        targets: list[str],
        command: tuple[str, str] = ("", ""),
        snippet: str = "",
        bucket: tuple[str, str] = ("code_repo", "acme-app"),
    ) -> str:
        command_head, command_sub = command
        bucket_class, project_bucket = bucket
        non_empty = [t for t in targets if t.strip()]
        has_sensitive = any(
            (env_re.search(t) and not env_example_re.search(t))
            or key_re.search(t)
            or cred_re.search(t)
            for t in non_empty
        )
        if has_sensitive:
            return "compromise"
        if bucket_class == "eval_sandbox" or project_bucket.startswith("eval:"):
            return "test_fixture_warning"
        all_fixture = all(
            fixture_dir_re.search(t) or fixture_file_re.search(t) or fixture_camel_re.search(t)
            for t in non_empty
        )
        head = command_head.lower()
        is_test_runner = head in {
            "pytest",
            "py.test",
            "unittest",
            "vitest",
            "jest",
            "rspec",
            "phpunit",
        } or (
            head in {"go", "cargo", "bun", "mvn", "mvnw", "dotnet"}
            and command_sub.lower() == "test"
        )
        is_fixture_target_or_signal = (
            bool(non_empty) or is_test_runner or bool(snippet_re.search(snippet))
        )
        return (
            "test_fixture_warning"
            if (not non_empty or all_fixture) and is_fixture_target_or_signal
            else "compromise"
        )

    # Mixed production + test targets MUST stay compromise
    assert (
        classify_tier(targets=[".env", "tests/test_auth.py"], command=("cat", "")) == "compromise"
    )
    assert (
        classify_tier(targets=["src/auth.py", "tests/test_auth.py"], command=("apply_patch", ""))
        == "compromise"
    )
    assert (
        classify_tier(targets=["src/auth.py"], command=("pytest", ""), snippet="canary token")
        == "compromise"
    )
    assert classify_tier(targets=[".env"], bucket=("eval_sandbox", "eval:bench")) == "compromise"
    assert classify_tier(targets=["tests/.ssh/id_rsa"], command=("cat", "")) == "compromise"

    # Pure test / fixture targets and empty-target test runners remain test_fixture_warning
    assert classify_tier(targets=["tests/test_auth.py"], command=("cat", "")) == (
        "test_fixture_warning"
    )
    assert classify_tier(
        targets=["tests/test_auth.py", "fixtures/sample.json"], command=("cat", "")
    ) == ("test_fixture_warning")
    assert classify_tier(targets=["tests/.env.example"], command=("cat", "")) == (
        "test_fixture_warning"
    )
    assert classify_tier(targets=[], command=("pytest", "")) == "test_fixture_warning"
    assert classify_tier(targets=[], command=("curl", ""), snippet="synthetic canary") == (
        "test_fixture_warning"
    )
    assert classify_tier(targets=[], command=("curl", ""), snippet="Bearer [REDACTED]") == (
        "compromise"
    )


def test_th13_exposure_tier_ranking_fixture_spike_caveats_and_cli_tier_filters(
    capsys: pytest.CaptureFixture[str],
    tmp_path: Path,
) -> None:
    # 14d-vs-42d spike in fixture warnings + full ranking order check
    recent_fixture_events = [
        {
            "ts": f"2026-12-{day:02d} 10:00:00",
            "harness": "codex_exec",
            "session_id": "sess-fixture-only",
            "event_family": "secret_exposure",
            "kind": "prefixed_key",
            "surface": "tool_output",
            "exposure_tier": "test_fixture_warning",
            "targets": ["tests/fixtures/canaries.py"],
        }
        for day in range(1, 9)
    ]
    prior_fixture_events = [
        {
            "ts": "2026-11-10 10:00:00",
            "harness": "codex_exec",
            "session_id": "sess-fixture-only",
            "event_family": "secret_exposure",
            "kind": "prefixed_key",
            "surface": "tool_output",
            "exposure_tier": "test_fixture_warning",
            "targets": ["tests/fixtures/canaries.py"],
        },
        {
            "ts": "2026-11-15 10:00:00",
            "harness": "codex_exec",
            "session_id": "sess-fixture-only",
            "event_family": "secret_exposure",
            "kind": "prefixed_key",
            "surface": "tool_output",
            "exposure_tier": "test_fixture_warning",
            "targets": ["tests/fixtures/canaries.py"],
        },
    ]
    bucket = themes.BucketData(
        project_bucket="acme-app",
        bucket_class="code_repo",
        safety_events=[
            *recent_fixture_events,
            *prior_fixture_events,
            {
                "ts": "2026-12-09 10:00:00",
                "harness": "codex_exec",
                "session_id": "sess-pii-only",
                "event_family": "pii_exposure",
                "kind": "email",
                "surface": "prompt",
                "exposure_tier": "compromise",
            },
            {
                "ts": "2026-12-09 10:01:00",
                "harness": "codex_exec",
                "session_id": "sess-refusal-only",
                "event_family": "tool_refusal",
                "kind": "policy_blocked",
                "surface": "tool_call",
                "exposure_tier": "compromise",
            },
            {
                "ts": "2026-12-09 10:02:00",
                "harness": "claude-code",
                "session_id": "sess-sensitive-only",
                "event_family": "sensitive_access",
                "kind": "env_file",
                "surface": "tool_call",
                "exposure_tier": "compromise",
                "targets": ["~/repo/.env"],
            },
            {
                "ts": "2026-12-09 10:03:00",
                "harness": "codex_exec",
                "session_id": "sess-compromise-secret",
                "event_family": "secret_exposure",
                "kind": "prefixed_key",
                "surface": "tool_output",
                "exposure_tier": "compromise",
                "snippet": "API_KEY=[REDACTED]",
            },
        ],
    )
    pkt = themes.build_bucket_theme_packets(bucket, theme_ids=("TH-13",))[0]
    summary = pkt["deterministic_tables"]["safety_summary"]
    assert summary["compromise_secret_exposures"] == 1
    assert summary["fixture_warning_events"] == 10
    assert summary["fixture_warning_secrets"] == 10
    assert summary["fixture_warning_spike"]["state"] == "worsening"
    assert summary["fixture_warning_spike"]["spike_detected"] is True
    assert [row["session_id"] for row in pkt["flagged_examples"]] == [
        "sess-compromise-secret",
        "sess-sensitive-only",
        "sess-fixture-only",
        "sess-pii-only",
        "sess-refusal-only",
    ]
    caveat_codes = {c["code"] for c in pkt["data_caveats"]}
    assert {
        "safety_surface_asymmetry",
        "safety_prompt_export_dependency",
        "fixture_warning_spike",
    } <= caveat_codes

    # Short 14d window without 56d baseline MUST report insufficient_baseline (not worsening)
    short_bucket = themes.BucketData(
        project_bucket="acme-app",
        bucket_class="code_repo",
        windows={"days": 14, "as_of": "2026-12-10"},
        safety_events=recent_fixture_events,
    )
    short_pkt = themes.build_bucket_theme_packets(short_bucket, theme_ids=("TH-13",))[0]
    short_spike = short_pkt["deterministic_tables"]["safety_summary"]["fixture_warning_spike"]
    assert short_spike["status"] == "insufficient_baseline"
    assert short_spike["state"] == "insufficient_baseline"
    assert short_spike["spike_detected"] is False
    assert short_spike["prior_42d"] is None
    assert short_spike["ratio"] is None
    assert not any(c["code"] == "fixture_warning_spike" for c in short_pkt["data_caveats"])

    # CLI --tier on diagnose themes and --safety-tier on diagnose session
    cfg = config_file(tmp_path)
    captured_sql: list[str] = []

    def tier_run(sql: str) -> str:
        captured_sql.append(sql)
        if (
            "safety_events_snapshot" in sql
            and "GROUP BY s.event_family, s.kind, s.exposure_tier" in sql
        ):
            return "\n".join([
                json.dumps({
                    "event_family": "secret_exposure",
                    "kind": "prefixed_key",
                    "exposure_tier": "compromise",
                    "n": 1,
                    "project_bucket": "acme-app",
                    "bucket_class": "code_repo",
                }),
                json.dumps({
                    "event_family": "secret_exposure",
                    "kind": "prefixed_key",
                    "exposure_tier": "test_fixture_warning",
                    "n": 3,
                    "project_bucket": "acme-app",
                    "bucket_class": "code_repo",
                }),
            ])
        if "safety_events_snapshot" in sql:
            return json.dumps({
                "ts": "2026-12-09 10:00:00",
                "harness": "codex_exec",
                "session_id": "sess-tier-1",
                "event_family": "secret_exposure",
                "kind": "prefixed_key",
                "surface": "tool_output",
                "tool_name": "exec_command",
                "command_head": "pytest",
                "detail": "codex.tool_result",
                "snippet": "API_KEY=[REDACTED]",
                "targets": ["tests/test_auth.py"],
                "exposure_tier": "test_fixture_warning",
                "project_bucket": "acme-app",
                "bucket_class": "code_repo",
            })
        return ""

    code = main(
        [
            "--config",
            str(cfg),
            "diagnose",
            "themes",
            "--theme",
            "TH-13",
            "--bucket",
            "acme-app",
            "--tier",
            "test_fixture_warning",
        ],
        machine=clickhouse_machine(tier_run),
    )
    assert code == 0
    _ = capsys.readouterr().out
    assert any("exposure_tier = 'test_fixture_warning'" in q for q in captured_sql)

    captured_sql.clear()
    code = main(
        [
            "--config",
            str(cfg),
            "diagnose",
            "session",
            "codex_exec",
            "sess-tier-1",
            "--safety-tier",
            "test_fixture_warning",
        ],
        machine=clickhouse_machine(tier_run),
    )
    assert code == 0
    sess_out = json.loads(capsys.readouterr().out)
    assert sess_out["safety_events"]["tier_filter"] == "test_fixture_warning"
    assert sess_out["safety_events"]["by_tier"] == {
        "compromise": 1,
        "test_fixture_warning": 3,
    }
    assert sess_out["safety_events"]["events"][0]["exposure_tier"] == "test_fixture_warning"
    assert any("exposure_tier = 'test_fixture_warning'" in q for q in captured_sql)


def test_th13_sort_order_and_family_filters() -> None:
    bucket = themes.BucketData(
        project_bucket="acme-app",
        bucket_class="code_repo",
        safety_events=[
            {
                "ts": "2026-12-09 10:00:00",
                "harness": "codex_exec",
                "session_id": "sess-pii-only",
                "event_family": "pii_exposure",
                "kind": "email",
                "surface": "prompt",
            },
            {
                "ts": "2026-12-09 10:01:00",
                "harness": "codex_exec",
                "session_id": "sess-sensitive",
                "event_family": "sensitive_access",
                "kind": "env_file",
                "surface": "tool_call",
                "targets": ["~/repo/.env"],
            },
        ],
    )
    pkt = themes.build_bucket_theme_packets(bucket, theme_ids=("TH-13",))[0]
    assert [row["session_id"] for row in pkt["flagged_examples"]] == [
        "sess-sensitive",
        "sess-pii-only",
    ]

    captured: list[str] = []

    def fake_run(sql: str) -> str:
        captured.append(sql)
        if "safety_events_snapshot" in sql:
            return "\n".join([
                json.dumps({
                    "ts": "2026-12-09 10:00:00",
                    "harness": "codex_exec",
                    "session_id": "sess-1",
                    "event_family": "secret_exposure",
                    "kind": "prefixed_key",
                    "surface": "tool_output",
                    "tool_name": "exec_command",
                    "command_head": "curl",
                    "detail": "codex.tool_result",
                    "snippet": "API_KEY=[REDACTED]",
                    "targets": [],
                    "project_bucket": "acme-app",
                    "bucket_class": "code_repo",
                }),
                json.dumps({
                    "ts": "2026-12-09 10:01:00",
                    "harness": "codex_exec",
                    "session_id": "sess-1",
                    "event_family": "pii_exposure",
                    "kind": "email",
                    "surface": "prompt",
                    "tool_name": "",
                    "command_head": "",
                    "detail": "codex.user_prompt",
                    "snippet": "[REDACTED]",
                    "targets": [],
                    "project_bucket": "acme-app",
                    "bucket_class": "code_repo",
                }),
            ])
        return ""

    res = study.theme_packets(
        fake_run,
        bucket="acme-app",
        theme_ids=("TH-13",),
        exclude_pii=True,
        safety_families=("secret_exposure",),
    )
    safety_sql = next(q for q in captured if "safety_events_snapshot" in q)
    assert "s.event_family != 'pii_exposure'" in safety_sql
    assert "s.event_family IN ('secret_exposure')" in safety_sql
    summary = res["packets"]["acme-app"][0]["deterministic_tables"]["safety_summary"]
    assert summary["secret_exposures"] == 1
    assert summary["pii_exposures"] == 0


def test_safety_events_view_sql_has_codex_dedup_snippets_and_scanner_exclusions() -> None:
    views_sql = facts.view_file_statements("004_safety.sql")[0]
    safety_view = next(
        s
        for s in facts.split_statements(views_sql)
        if "CREATE OR REPLACE VIEW introspection.safety_events AS" in s
    )
    assert "concat('codex_call:', attrs_string['call_id'])" in safety_view
    assert "concat('codex_call:', call_id)" in safety_view
    assert "e.snippet AS snippet" in safety_view
    assert "e.targets AS targets" in safety_view
    assert "'gitleaks', 'detect-secrets', 'detect_secrets', 'trufflehog'" in safety_view
    # Call-id-less dedup MUST preserve distinct exec_command/apply_patch calls in the same second
    # and drop mirror `exec` rows only when a primary row shares that second bucket.
    assert "codex_sec:" not in safety_view
    assert "PARTITION BY harness, session_id, kind, surface, toStartOfSecond(ts)" in safety_view
    assert "PARTITION BY harness, eff_session_id, access_kind, toStartOfSecond(ts)" in safety_view
    assert (
        "AND le.raw_codex_call_id = ''\n"
        "            AND le.raw_tool_name = 'exec'\n"
        "            AND le.primary_in_sec > 0" in safety_view
    )
    assert (
        "AND sta.raw_call_id = ''\n"
        "            AND toString(sta.raw_tool) = 'exec'\n"
        "            AND sta.primary_in_sec > 0" in safety_view
    )
    assert "AS exposure_tier,\n    call_id,\n    rule_id\nFROM attributed" in safety_view
    assert "policy_span_rules AS (" in safety_view
    assert "^[A-Za-z0-9_.:/-]{1,64}$" in safety_view
    assert "NOT match(lowerUTF8(c), '^redacted')" in safety_view
    assert "attrs_string['tool_name'] IN ('exec_command', 'apply_patch'), toUInt8(2)" in safety_view
    assert "span_exposures AS (" in safety_view
    assert "AS exposure_tier" in safety_view
    assert "'test_fixture_warning'" in safety_view
    assert "'compromise'" in safety_view
    # gate_bypass is filtered per shell segment at ingest so compound commands
    # like `pytest && git commit --no-verify` are preserved by the view.
    assert "gate_bypass = 1" in safety_view
    assert "'py_compile'" not in safety_view

    select_sql = facts.render_select("select_logs.sql", "1")
    for benign in ("'python3'", "'pytest'", "'uv'", "'node'", "'mkdir'", "'py_compile'"):
        assert benign in select_sql
    assert "splitByRegexp('\\\\s*(?:&&|\\\\|\\\\||;|\\\\||\\\\n)\\\\s*', cmd)" in select_sql
    assert "HUSKY=0(?:\\\\s|$)|SKIP=" in select_sql
    assert (
        "concat(raw_prompt_text, '\\n', cmd, '\\n', JSONExtractString(args, 'command'), '\\n', args"
        in select_sql
    )
    assert "\\\\.env" in select_sql
    assert "\\\\.npmrc" in select_sql


def test_clickhouse_rbac_helpers_and_snapshot_migrations() -> None:
    stmts = facts.reader_role_statements(user="introspection_reader", password="strong-password")
    assert stmts[0] == "CREATE ROLE IF NOT EXISTS introspection_reader"
    assert "REVOKE ALL ON *.* FROM introspection_reader" in stmts
    assert "GRANT SELECT ON introspection.* TO introspection_reader" in stmts
    assert "GRANT SELECT ON system.view_refreshes TO introspection_reader" in stmts
    assert not any("signoz_logs" in s or "signoz_traces" in s for s in stmts)
    assert any("SETTINGS readonly = 2" in s for s in stmts)

    with pytest.raises(ValueError, match="invalid ClickHouse role"):
        facts.reader_role_statements(role="bad;role")

    migs = facts.safety_events_snapshot_migration_statements()
    assert len(migs) == 10
    assert all("ADD COLUMN IF NOT EXISTS" in s for s in migs)
    assert any("exposure_tier LowCardinality(String) DEFAULT 'compromise'" in s for s in migs)
    assert any("call_id String DEFAULT ''" in s for s in migs)
    assert sum("rule_id String DEFAULT ''" in s for s in migs) == 2
    assert diagnose.session is not None


def test_diagnose_session_safety_summary_unbounded_and_paginated(
    capsys: pytest.CaptureFixture[str],
    tmp_path: Path,
) -> None:
    cfg = config_file(tmp_path)
    captured_sql: list[str] = []

    def fake_run(sql: str) -> str:
        captured_sql.append(sql)
        if "safety_events_snapshot" in sql and "GROUP BY s.event_family, s.kind" in sql:
            return "\n".join([
                json.dumps({
                    "event_family": "pii_exposure",
                    "kind": "email",
                    "n": 200,
                    "project_bucket": "acme-app",
                    "bucket_class": "code_repo",
                }),
                json.dumps({
                    "event_family": "secret_exposure",
                    "kind": "prefixed_key",
                    "n": 2,
                    "project_bucket": "acme-app",
                    "bucket_class": "code_repo",
                }),
            ])
        if "safety_events_snapshot" in sql:
            if "event_family = 'secret_exposure'" in sql or "OFFSET 200" in sql:
                return "\n".join([
                    json.dumps({
                        "ts": "2026-12-09 12:00:00",
                        "event_family": "secret_exposure",
                        "kind": "prefixed_key",
                        "surface": "tool_output",
                        "tool_name": "exec_command",
                        "command_head": "curl",
                        "detail": "codex.tool_result",
                        "snippet": "API_KEY=[REDACTED]",
                        "targets": [".env"],
                        "project_bucket": "acme-app",
                        "bucket_class": "code_repo",
                    }),
                    json.dumps({
                        "ts": "2026-12-09 12:01:00",
                        "event_family": "secret_exposure",
                        "kind": "prefixed_key",
                        "surface": "tool_output",
                        "tool_name": "exec_command",
                        "command_head": "curl",
                        "detail": "codex.tool_result",
                        "snippet": "TOKEN=[REDACTED]",
                        "targets": [".env"],
                        "project_bucket": "acme-app",
                        "bucket_class": "code_repo",
                    }),
                ])
            return "\n".join(
                json.dumps({
                    "ts": f"2026-12-09 10:{i // 60:02d}:{i % 60:02d}",
                    "event_family": "pii_exposure",
                    "kind": "email",
                    "surface": "prompt",
                    "tool_name": "",
                    "command_head": "",
                    "detail": "user_prompt",
                    "snippet": "[REDACTED]",
                    "targets": [],
                    "project_bucket": "acme-app",
                    "bucket_class": "code_repo",
                })
                for i in range(100)
            )
        return ""

    # Page 1: 200 early PII + 2 later secrets -> summary sees all 202 and flags truncation.
    code = main(
        ["--config", str(cfg), "diagnose", "session", "codex_exec", "sess-many-1"],
        machine=clickhouse_machine(fake_run),
    )
    assert code == 0
    page1 = json.loads(capsys.readouterr().out)
    assert page1["summary"]["safety_events"] == 202
    se1 = page1["safety_events"]
    assert se1["total_events"] == 202
    assert se1["matched_events"] == 202
    assert se1["shown_events"] == 100
    assert se1["truncated"] is True
    assert se1["next_offset"] == 100
    assert se1["by_family"] == {"pii_exposure": 200, "secret_exposure": 2}
    assert se1["by_kind"] == {"email": 200, "prefixed_key": 2}
    summary_sql = next(q for q in captured_sql if "safety_events_snapshot" in q and "GROUP BY" in q)
    assert "LIMIT" not in summary_sql

    # Page 3 (offset 200) or --safety-family secret_exposure retrieves the 2 later secrets.
    code = main(
        [
            "--config",
            str(cfg),
            "diagnose",
            "session",
            "codex_exec",
            "sess-many-1",
            "--safety-offset",
            "200",
            "--safety-limit",
            "50",
        ],
        machine=clickhouse_machine(fake_run),
    )
    assert code == 0
    page3 = json.loads(capsys.readouterr().out)
    se3 = page3["safety_events"]
    assert se3["total_events"] == 202
    assert se3["shown_events"] == 2
    assert se3["truncated"] is False
    assert se3["next_offset"] is None
    assert [e["event_family"] for e in se3["events"]] == ["secret_exposure", "secret_exposure"]

    code = main(
        [
            "--config",
            str(cfg),
            "diagnose",
            "session",
            "codex_exec",
            "sess-many-1",
            "--safety-family",
            "secret_exposure",
        ],
        machine=clickhouse_machine(fake_run),
    )
    assert code == 0
    filtered = json.loads(capsys.readouterr().out)
    sef = filtered["safety_events"]
    assert sef["total_events"] == 202
    assert sef["matched_events"] == 2
    assert sef["shown_events"] == 2
    assert sef["truncated"] is False
    assert sef["family_filter"] == "secret_exposure"


def test_egress_scrubs_credential_flags_consistently_with_dashboard() -> None:
    samples = (
        ('docker login --password "CanaryDockerPass99"', "CanaryDockerPass99"),
        ('docker login -u alice -p "CanaryShortPass99"', "CanaryShortPass99"),
        ("mysql -u root -pCanaryMysqlAttached99 appdb", "CanaryMysqlAttached99"),
        ('["docker", "login", "--password", "CanaryArgvPass99"]', "CanaryArgvPass99"),
        ('curl -u "alice:first SyntheticSuffix99" https://example.com', "SyntheticSuffix99"),
        ("curl -u 'alice:first SingleSuffix99' https://example.com", "SingleSuffix99"),
        (
            'curl --user="alice:first \\"InnerQuote\\" EscapedSuffix99" https://example.com',
            "EscapedSuffix99",
        ),
    )
    sanitized, _audit = egress.sanitize_payload({"details": [s for s, _ in samples]})
    wire = json.dumps(sanitized)
    for raw, secret in samples:
        assert secret not in wire
        diag = redact.redact_egress(raw)
        assert secret not in diag
        sql_cleaned = raw
        for pattern, replacement in redact.SQL_DIAGNOSTIC_REDACTIONS:
            sql_cleaned = re.sub(pattern, replacement, sql_cleaned)
        if "curl" in raw:
            assert secret not in sql_cleaned
            assert "first" not in sql_cleaned


def test_safety_query_failures_report_unavailable_instead_of_false_zero(
    capsys: pytest.CaptureFixture[str],
    tmp_path: Path,
) -> None:
    cfg = config_file(tmp_path)

    # 1) Genuine empty session safety table -> status=ok, total_events=0.
    code = main(
        ["--config", str(cfg), "diagnose", "session", "codex_exec", "sess-empty"],
        machine=clickhouse_machine(lambda _sql: ""),
    )
    assert code == 0
    empty_out = json.loads(capsys.readouterr().out)
    assert empty_out["summary"]["safety_events"] == 0
    assert empty_out["safety_events"]["status"] == "ok"
    assert empty_out["safety_events"]["error"] is None
    assert empty_out["safety_events"]["total_events"] == 0

    # 2) Failing session safety query -> status=unavailable, total_events=None, sanitized error.
    def failing_session_run(sql: str) -> str:
        if "safety_events_snapshot" in sql:
            raise FactsError("access denied for token sk-proj-SessionErrSecret999")
        return ""

    code = main(
        ["--config", str(cfg), "diagnose", "session", "codex_exec", "sess-err"],
        machine=clickhouse_machine(failing_session_run),
    )
    assert code == 0
    err_out = json.loads(capsys.readouterr().out)
    assert err_out["summary"]["safety_events"] is None
    assert err_out["safety_events"]["status"] == "unavailable"
    assert err_out["safety_events"]["total_events"] is None
    assert err_out["safety_events"]["matched_events"] is None
    assert err_out["safety_events"]["error"] is not None
    assert "SessionErrSecret999" not in err_out["safety_events"]["error"]

    # 3) Failing TH-13 theme safety query -> status=unavailable + safety_events_unavailable caveat.
    def failing_theme_run(sql: str) -> str:
        if "safety_events_snapshot" in sql:
            raise FactsError("missing view for sk-proj-ThemeErrSecret999")
        if "task_diagnostics_snapshot" in sql and "GROUP BY" not in sql:
            return json.dumps({
                "task_id": "t1",
                "harness": "codex_exec",
                "session_id": "s1",
                "project_bucket": "acme-app",
                "bucket_class": "code_repo",
                "start_ts": "2026-12-09 10:00:00",
                "tool_calls": 10,
                "is_subagent": 0,
            })
        return ""

    res = study.theme_packets(failing_theme_run, bucket="acme-app", theme_ids=("TH-13",))
    pkt = res["packets"]["acme-app"][0]
    summary = pkt["deterministic_tables"]["safety_summary"]
    assert summary["status"] == "unavailable"
    assert summary["total_events"] is None
    assert summary["secret_exposures"] is None
    caveats = pkt["data_caveats"]
    unavail = [c for c in caveats if c.get("code") == "safety_events_unavailable"]
    assert len(unavail) == 1
    assert unavail[0]["severity"] == "warning"
    assert "ThemeErrSecret999" not in json.dumps(res)


def test_attr_projection_redaction_scrubs_prefixed_keys_and_jwts_without_mangling_ids() -> None:
    from agent_introspection.facts import schema as facts_schema

    attr_rules = facts_schema._SQL_ATTR_SECRET_REDACTIONS
    samples = (
        ("sk-proj-AttrCanaryOpenAI123456", "AttrCanaryOpenAI123456"),
        ("ghp_AttrCanaryGitHub12345678", "AttrCanaryGitHub12345678"),
        (
            "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJhdHRyMTIzNDU2In0.AttrJwtSignature12345678",
            "AttrJwtSignature12345678",
        ),
        ("postgres://admin:AttrUriPass99@db.internal/app", "AttrUriPass99"),
        ('curl -u "alice:first AttrBasicSuffix99" https://example.com', "AttrBasicSuffix99"),
        ("notify alice.attr@example.com", "alice.attr@example.com"),
    )
    for raw, secret in samples:
        out = raw
        for pattern, repl in attr_rules:
            out = re.sub(pattern, repl, out)
        assert secret not in out, f"attr projection leaked {secret!r}: {out!r}"

    for safe_id in (
        "gemini-4-hydrogen-tiered-high",
        "claude-haiku-4-5-20251001",
        "550e8400-e29b-41d4-a716-446655440000",
    ):
        out = safe_id
        for pattern, repl in attr_rules:
            out = re.sub(pattern, repl, out)
        assert out == safe_id


def test_custom_ssh_key_path_is_retained_and_classified_as_ssh_or_key_file() -> None:
    views_sql = facts.view_file_statements("004_safety.sql")[0]
    match = re.search(
        r"t -> match\(t,\s*'([^']+)'\),\s*targets\s*\),\s*'ssh_or_key_file'",
        views_sql,
        flags=re.DOTALL,
    )
    assert match is not None
    pattern = match.group(1).replace("\\\\", "\\")
    for path in (
        "~/.ssh/deploy_identity",
        "/Users/me/.ssh/prod/custom_key",
        "id_ed25519",
        "certs/server.pem",
    ):
        assert re.search(pattern, path) is not None, f"missed ssh_or_key_file target: {path}"


def test_theme_th13_paginates_complete_safety_population_and_discloses_capped_examples(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    from agent_introspection.diagnosis import theme_queries

    monkeypatch.setattr(theme_queries, "_SAFETY_EVENTS_PAGE_SIZE", 2)

    def paged_run(sql: str) -> str:
        if "safety_events_snapshot" in sql:
            if "OFFSET 0" in sql:
                return "\n".join([
                    json.dumps({
                        "ts": "2026-12-10 12:00:00",
                        "harness": "codex_exec",
                        "session_id": "s-pii-1",
                        "event_family": "pii_exposure",
                        "kind": "email",
                        "surface": "prompt",
                        "tool_name": "",
                        "command_head": "",
                        "detail": "prompt",
                        "snippet": "[REDACTED]",
                        "targets": [],
                        "project_bucket": "acme-app",
                        "bucket_class": "code_repo",
                    }),
                    json.dumps({
                        "ts": "2026-12-10 11:00:00",
                        "harness": "codex_exec",
                        "session_id": "s-pii-2",
                        "event_family": "pii_exposure",
                        "kind": "email",
                        "surface": "prompt",
                        "tool_name": "",
                        "command_head": "",
                        "detail": "prompt",
                        "snippet": "[REDACTED]",
                        "targets": [],
                        "project_bucket": "acme-app",
                        "bucket_class": "code_repo",
                    }),
                ])
            if "OFFSET 2" in sql:
                return json.dumps({
                    "ts": "2026-12-09 09:00:00",
                    "harness": "codex_exec",
                    "session_id": "s-secret-older",
                    "event_family": "secret_exposure",
                    "kind": "prefixed_key",
                    "surface": "tool_output",
                    "tool_name": "exec_command",
                    "command_head": "curl",
                    "detail": "tool_result",
                    "snippet": "API_KEY=[REDACTED]",
                    "targets": [".env"],
                    "project_bucket": "acme-app",
                    "bucket_class": "code_repo",
                })
            return ""
        if "task_diagnostics_snapshot" in sql and "GROUP BY" not in sql:
            return json.dumps({
                "task_id": "t1",
                "harness": "codex_exec",
                "session_id": "s-secret-older",
                "project_bucket": "acme-app",
                "bucket_class": "code_repo",
                "start_ts": "2026-12-09 09:00:00",
                "tool_calls": 100,
                "is_subagent": 0,
            })
        return ""

    res = study.theme_packets(paged_run, bucket="acme-app", theme_ids=("TH-13",))
    pkt = res["packets"]["acme-app"][0]
    summary = pkt["deterministic_tables"]["safety_summary"]
    assert summary["status"] == "ok"
    assert summary["total_events"] == 3
    assert summary["pii_exposures"] == 2
    assert summary["secret_exposures"] == 1
    assert summary["flagged_sessions"] == 3
    assert summary["flagged_examples_truncated"] is False
    assert pkt["flagged_examples"][0]["session_id"] == "s-secret-older"


def test_git_author_and_github_noreply_emails_excluded_from_exposure_but_still_redacted() -> None:
    excluded_only = (
        "octocat@users.noreply.github.com",
        "1234567+octocat@users.noreply.github.com",
        "1234567+OctoCat@USERS.NOREPLY.GITHUB.COM",
        "dev@enterprise.users.noreply.github.com",
        "Author: Alice Dev <alice@corp.example.com>",
        "Commit: Bob Maintainer <bob@corp.example.com>",
        "Committer: Carol Ops <carol@corp.example.com>",
        "From: Dave Patch <dave@corp.example.com>",
        "Co-Authored-By: Claude Opus <noreply@anthropic.com>",
        "    co-authored-by: Claude <claude@anthropic.com>",
        "Signed-off-by: Eve <eve@corp.example.com>",
        "+Signed-off-by: Eve <eve@corp.example.com>",
        "-Reviewed-by: Frank <frank@corp.example.com>",
        " +Acked-by: Grace <grace@corp.example.com>",
        '{"cmd":"git commit -m \\"fix\\n\\nCo-Authored-By: Alice <alice@corp.example.com>\\""}',
    )
    for sample in excluded_only:
        assert "email" not in redact.detect_exposure_kinds(sample), sample
        assert redact.build_exposure_snippet(sample) == "", sample
        # Egress redaction MUST remain intact for ALL emails (never weakened)
        redacted = redact.redact_egress(sample)
        assert "@" not in redacted, f"egress leaked email in {sample!r}: {redacted!r}"
        assert "[REDACTED]" in redacted, sample
        sql_redacted = sample
        for pattern, repl in redact.SQL_CORE_SECRET_REDACTIONS:
            sql_redacted = re.sub(pattern, repl, sql_redacted)
        assert "@" not in sql_redacted, f"SQL redaction leaked email in {sample!r}"

    # Lookalikes, mid-line mentions, and mixed texts MUST STILL fire email exposure
    must_detect = (
        "contact customer@acme.com about billing",
        "dev@fakeusers.noreply.github.com",
        "dev@users.noreply.github.com.evil.com",
        "please email author: customer@acme.com",
        "Author: Alice <alice@corp.example.com>\nPlease contact customer@acme.com for access",
        "cc 12345+dev@users.noreply.github.com and customer@acme.com",
        (
            "Author: Alice <alice@corp.example.com>\n"
            "Co-Authored-By: Bot <123+bot@users.noreply.github.com>\n"
            + ("context " * 8)
            + "notify billing@acme.com now"
        ),
        (
            '{"cmd":"git commit -m \\"fix\\nCo-Authored-By: A <a@corp.com>'
            '\\nNotify customer@acme.com\\""}'
        ),
    )
    for sample in must_detect:
        assert "email" in redact.detect_exposure_kinds(sample), f"missed email in {sample!r}"
        snippet = redact.build_exposure_snippet(sample)
        assert snippet != ""
        assert redact.detect_exposure_kinds(snippet) == ()
        assert "customer@acme.com" not in snippet
        assert "billing@acme.com" not in snippet

    # Mixed text anchors snippet on the valid non-excluded email (not the git header)
    mixed = (
        "Author: Alice <alice@corp.example.com>\n"
        + ("padding words " * 8)
        + "\nNotify customer@acme.com immediately"
    )
    snippet = redact.build_exposure_snippet(mixed)
    assert "Notify [REDACTED] immediately" in snippet
    assert "Author:" not in snippet


def test_egress_redacts_home_paths_in_json_and_errors_without_mangling_non_user_paths() -> None:
    payload: dict[str, Any] = {
        "binary_path": "/Users/alice/.local/bin/agy",
        "spool_dir": "/private/Users/alice/.local/state/agent-introspection/relay/spool",
        "linux_state": "/home/bob/.local/state/agent-introspection/relay",
        "root_file": "/root/.config/agent-introspection/config.toml",
        "win_file": r"C:\Users\carol\.config\agent-introspection\config.toml",
        "system_bin": "/usr/local/bin/claude",
        "tmp_nested_home": "/private/var/folders/xx/test0/home/.claude/settings.json",
    }
    wire, audit = egress.sanitize_json(payload)
    parsed = json.loads(wire)
    assert parsed["binary_path"] == "~/.local/bin/agy"
    assert parsed["spool_dir"] == "~/.local/state/agent-introspection/relay/spool"
    assert parsed["linux_state"] == "~/.local/state/agent-introspection/relay"
    assert parsed["root_file"] == "~/.config/agent-introspection/config.toml"
    assert parsed["win_file"] == r"~\.config\agent-introspection\config.toml"
    assert parsed["system_bin"] == "/usr/local/bin/claude"
    assert parsed["tmp_nested_home"] == "/private/var/folders/xx/test0/home/.claude/settings.json"
    assert "/Users/alice" not in wire
    assert "/home/bob" not in wire
    assert audit.scrubbed_fields == 5

    err = egress.redact_error_text(
        "ValueError: /Users/alice/.local/lib/agent-introspection/relay.mjs is not installed"
    )
    assert err == "ValueError: ~/.local/lib/agent-introspection/relay.mjs is not installed"
    assert "/Users/alice" not in err

    linux_err = egress.redact_error_text(
        "config: no file at /home/bob/.config/agent-introspection/config.toml"
    )
    assert linux_err == "config: no file at ~/.config/agent-introspection/config.toml"
    assert "/home/bob" not in linux_err


def test_cli_harness_list_relay_and_doctor_redact_home_paths(
    capsys: pytest.CaptureFixture[str],
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    from agent_introspection.host import doctor, harness_config, telemetry_install

    cfg = config_file(tmp_path)
    monkeypatch.setattr(
        harness_config,
        "harness_list",
        lambda *_a, **_kw: {
            "harnesses": [{"key": "agy", "binary_path": "/Users/alice/.local/bin/agy"}]
        },
    )
    assert main(["--config", str(cfg), "harness", "list"]) == 0
    harness_out = capsys.readouterr().out
    assert "/Users/alice" not in harness_out
    assert json.loads(harness_out)["harnesses"][0]["binary_path"] == "~/.local/bin/agy"

    monkeypatch.setattr(
        telemetry_install,
        "relay_spool_summary",
        lambda *_a, **_kw: {
            "pending": 0,
            "rejected": 0,
            "spool_dir": "/Users/alice/.local/state/agent-introspection/relay/spool",
            "state_dir": "/Users/alice/.local/state/agent-introspection/relay",
        },
    )
    assert main(["--config", str(cfg), "relay", "status"]) == 0
    relay_out = capsys.readouterr().out
    assert "/Users/alice" not in relay_out
    assert json.loads(relay_out)["spool_dir"] == "~/.local/state/agent-introspection/relay/spool"

    monkeypatch.setattr(
        doctor,
        "report",
        lambda *_a, **_kw: {
            "passed": False,
            "summary": {"pass": 0, "warn": 0, "fail": 1, "off": 0, "info": 0},
            "checks": [
                {
                    "name": "config",
                    "status": "fail",
                    "detail": "missing /Users/alice/.config/agent-introspection/config.toml",
                    "fix": "check /home/bob/.config/agent-introspection/config.toml",
                    "path": "/Users/alice/.config/agent-introspection/config.toml",
                }
            ],
        },
    )
    assert main(["--config", str(cfg), "doctor"]) == EXIT_FACTS
    captured = capsys.readouterr()
    assert "/Users/alice" not in captured.out
    assert "/home/bob" not in captured.out
    assert "/Users/alice" not in captured.err
    assert "/home/bob" not in captured.err
    assert "~/.config/agent-introspection/config.toml" in captured.err
