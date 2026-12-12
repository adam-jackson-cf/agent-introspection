from __future__ import annotations

import hashlib
import json
import math
import random
from typing import Any

import pytest

from agent_introspection.facts.error_clustering import (
    ErrorRecord,
    normalize_signature,
    summarize_error_clusters,
)


def _clusters(records: list[ErrorRecord], **kwargs: Any) -> list[dict[str, Any]]:
    summary = summarize_error_clusters(records, max_clusters=max(len(records), 1), **kwargs)
    clusters: list[dict[str, Any]] = summary["clusters"]
    return clusters


def _exemplar(raw: str) -> str:
    clusters = _clusters([ErrorRecord(signature=raw)], min_cluster_count=1)
    return clusters[0]["exemplar"] if clusters else ""


def _sample_groundhog_records() -> list[ErrorRecord]:
    return [
        # Family 1: EADDRINUSE across different ports, hosts, and PIDs
        ErrorRecord(
            signature="Error: listen EADDRINUSE: address already in use 127.0.0.1:8080 (pid 41234)",
            count=4,
            command_head="bun",
            harness="codex",
            project_bucket="agent-introspection",
        ),
        ErrorRecord(
            signature="Error: listen EADDRINUSE: address already in use 0.0.0.0:3000 (pid 99102)",
            count=3,
            command_head="bun",
            harness="claude-code",
            project_bucket="raidar",
        ),
        ErrorRecord(
            signature="Error: listen EADDRINUSE: address already in use :::5173 (pid 10203)",
            count=2,
            command_head="vite",
            harness="omp",
            project_bucket="agent-introspection",
        ),
        # Family 2: ModuleNotFoundError across different files and line numbers
        ErrorRecord(
            signature=(
                "ModuleNotFoundError: No module named 'pydantic_settings' "
                "at /Users/alice/Projects/app/src/config.py:42:8"
            ),
            count=3,
            command_head="pytest",
            harness="claude-code",
            project_bucket="scout",
        ),
        ErrorRecord(
            signature=(
                "ModuleNotFoundError: No module named 'pydantic_settings' "
                "at /Users/bob/Projects/app/src/loader.py:199:12"
            ),
            count=2,
            command_head="pytest",
            harness="codex",
            project_bucket="scout",
        ),
        ErrorRecord(
            signature=(
                "ModuleNotFoundError: No module named 'pydantic_settings' "
                "at /home/charlie/Projects/app/src/runner.py:7:1"
            ),
            count=2,
            command_head="uv",
            harness="omp",
            project_bucket="factory-x-loops",
        ),
        # Family 3: sqlite3 database locked across different temp paths and UUIDs
        ErrorRecord(
            signature=(
                "sqlite3.OperationalError: database is locked "
                "(/tmp/pytest-of-alice/test_8812/550e8400-e29b-41d4-a716-446655440000.db)"
            ),
            count=5,
            command_head="pytest",
            harness="codex",
            project_bucket="agent-introspection",
        ),
        ErrorRecord(
            signature=(
                "sqlite3.OperationalError: database is locked "
                "(/var/folders/x9/abcdef123456/T/123e4567-e89b-12d3-a456-426614174000.db)"
            ),
            count=3,
            command_head="pytest",
            harness="claude-code",
            project_bucket="agent-introspection",
        ),
        # Singleton noise
        ErrorRecord(
            signature="SyntaxError: unexpected EOF while parsing json manifest",
            count=1,
            command_head="python",
            harness="codex",
            project_bucket="scout",
        ),
    ]


def test_normalize_signature_replaces_volatile_fields_and_is_idempotent() -> None:
    raw = (
        "2026-12-06T20:36:46.123Z Failed job 550e8400-e29b-41d4-a716-446655440000 "
        "commit 3f9a1b2c4d5e6f708192a3b4c5d6e7f890123456 at /Users/alice/app/main.py:123:45 "
        "line 42, col 10 on 127.0.0.1:8080 from /var/folders/ab/cdef1234/T/work.sock "
        "pid 48291 after 500ms (0x7fff5fbff8c0)"
    )
    normalized = normalize_signature(raw)

    assert "<TS>" in normalized
    assert "<UUID>" in normalized
    assert "<HEX>" in normalized
    assert "<LINE>" in normalized
    assert "<PORT>" in normalized
    assert "<TMP>" in normalized
    assert "<NUM>" in normalized
    assert "~/" in normalized
    assert "alice" not in normalized
    assert "550e8400" not in normalized
    assert "3f9a1b2c" not in normalized
    assert "127.0.0.1" not in normalized
    assert "48291" not in normalized
    assert normalize_signature(normalized) == normalized


def test_normalize_signature_preserves_domain_identifiers() -> None:
    normalized = normalize_signature(
        "sqlite3.OperationalError: error TS2304 in utf8 codec at app.ts(12, 34) port=5432"
    )
    assert "sqlite3.operationalerror" in normalized
    assert "ts2304" in normalized
    assert "utf8" in normalized
    assert "(<LINE>)" in normalized
    assert "port=<PORT>" in normalized


def test_p5_sanitization_redacts_secrets_emails_and_home_paths() -> None:
    cases = [
        (
            "Auth failed for /Users/alice/repo/app.py with Bearer sk-proj-9999abcdef1234567890",
            ("alice", "sk-proj-9999"),
            ("~/", "[REDACTED]"),
        ),
        (
            "Git push rejected for bob.dev@example.com using ghp_1234567890abcdef1234567890abcd",
            ("bob.dev", "example.com", "ghp_123456"),
            ("[REDACTED]",),
        ),
        (
            "AWS error AKIAIOSFODNN7EXAMPLE in /home/charlie/work/deploy.sh",
            ("AKIAIOSFODNN7EXAMPLE", "charlie"),
            ("~/", "[REDACTED]"),
        ),
        (
            "JWT eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.abc123def456ghi789 failed",
            ("eyJhbGci", "abc123def456"),
            ("[REDACTED]",),
        ),
        (
            "Token QWxhZGRpbjpvcGVuIHNlc2FtZTEyMzQ1Njc4OTA= rejected",
            ("QWxhZGRpbjp",),
            ("[REDACTED]",),
        ),
        (
            "Digest 9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08 mismatch",
            ("9f86d081884c7d65",),
            ("[REDACTED]",),
        ),
        (
            "api_key=supersecret987654321 password='my_secret_value' /private/Users/dana/x.py",
            ("supersecret987654321", "my_secret_value", "dana"),
            ("~/", "[REDACTED]"),
        ),
        (
            "Login failed: password=hunter2.secret123 token=abc;def456.",
            ("hunter2", "secret123", "abc", "def456"),
            ("password=[REDACTED]", "token=[REDACTED]."),
        ),
        (
            r"Access denied C:\Users\erin\proj\cfg.toml",
            ("erin",),
            ("~\\",),
        ),
    ]
    for raw, forbidden, required in cases:
        exemplar = _exemplar(raw)
        normalized = normalize_signature(raw)
        assert len(exemplar) <= 80
        for secret in forbidden:
            assert secret not in exemplar
            assert secret.lower() not in normalized
        for expected in required:
            assert expected in exemplar
        assert _exemplar(exemplar) == exemplar

    clusters = _clusters(
        [
            ErrorRecord(
                signature="Login failed: password=hunter2.secret123 token=abc;def456",
                count=2,
            ),
            ErrorRecord(
                signature="Login failed: password=hunter2.secret123 token=abc;def456",
                count=1,
            ),
        ],
        min_cluster_count=2,
    )
    assert len(clusters) == 1
    leaked = ("hunter2", "secret123", "abc", "def456")
    for token in leaked:
        assert token not in clusters[0]["exemplar"]
        assert token not in clusters[0]["normalized_pattern"]
        assert token not in clusters[0]["top_terms"]
        assert all(token not in sample for sample in clusters[0]["sample_signatures"])


def test_p5_redacts_compound_credential_fields_and_uri_passwords() -> None:
    cases = [
        (
            "OAuth exchange failed client_secret=super_client_val_991",
            ("super_client_val_991",),
            "client_secret=[REDACTED]",
        ),
        (
            "Session renewal failed refresh_token=opaque_refresh_val_772",
            ("opaque_refresh_val_772",),
            "refresh_token=[REDACTED]",
        ),
        (
            "Connect failed postgresql://svcuser:pg_s3cr3t_pass@db.internal:5432/appdb",
            ("pg_s3cr3t_pass",),
            "postgresql://svcuser:[REDACTED]@db.internal:5432/appdb",
        ),
        (
            "Webhook error https://botuser:p%40ss_w0rd%21@hooks.example.com/v1/ingest",
            ("p%40ss_w0rd%21", "p%40ss"),
            "https://botuser:[REDACTED]@hooks.example.com/v1/ingest",
        ),
        (
            "Cache timeout redis://:redis_pw_8841@cache.internal:6379/0",
            ("redis_pw_8841",),
            "redis://:[REDACTED]@cache.internal:6379/0",
        ),
        (
            (
                "error: database connection rejected for "
                "postgresql://service_account:huntersecret@db/app"
            )[:80],
            ("huntersec", "hunter"),
            "postgresql://service_account:[REDACTED]",
        ),
        (
            ("error: database connection rejected for postgresql://svcuser:123456789012345@db/app")[
                :80
            ],
            ("123456789", "123456"),
            "postgresql://svcuser:[REDACTED]",
        ),
        (
            "Connect failed postgresql://svcuser:98765",
            ("98765",),
            "postgresql://svcuser:[REDACTED]",
        ),
        (
            "Cache timeout redis://:54321",
            ("54321",),
            "redis://:[REDACTED]",
        ),
    ]

    records: list[ErrorRecord] = []
    all_secrets: list[str] = []
    for raw, secrets, expected_fragment in cases:
        exemplar = _exemplar(raw)
        assert expected_fragment in exemplar
        assert _exemplar(exemplar) == exemplar
        records.append(ErrorRecord(signature=raw, count=2, harness="codex", project_bucket="app"))
        all_secrets.extend(secrets)

    summary_json = json.dumps(_clusters(records, min_cluster_count=2))
    summary_lower = summary_json.lower()
    for secret in all_secrets:
        assert secret not in summary_json
        assert secret.lower() not in summary_lower

    # Ensure exception names and normal words are not over-redacted
    assert _exemplar("AuthenticationError: invalid signature") == (
        "AuthenticationError: invalid signature"
    )
    assert _exemplar("TokenError: expired session") == "TokenError: expired session"
    assert _exemplar("Connect refused https://db.internal:5432") == (
        "Connect refused https://db.internal:5432"
    )
    assert _exemplar("author: alice_dev failed") == "author: alice_dev failed"


def test_p5_redacts_unterminated_and_escaped_quoted_secrets_and_spaced_windows_homes() -> None:
    cases = [
        (
            "Auth rejected: password='hunter2_unterminated",
            ("hunter2", "unterminated"),
            "password=[REDACTED]",
        ),
        (
            'Config error: client_secret="unclosed_dbl_secret_99',
            ("unclosed_dbl_secret_99",),
            "client_secret=[REDACTED]",
        ),
        (
            'Auth failed: password="foo\\"bar_secret" while retrying',
            ("foo", "bar_secret"),
            "password=[REDACTED] while retrying",
        ),
        (
            "Token rejected: refresh_token='baz\\'qux_tok' on login",
            ("baz", "qux_tok"),
            "refresh_token=[REDACTED] on login",
        ),
        (
            r"FileNotFoundError: C:\Users\John Smith\app\file.py missing",
            ("John", "Smith"),
            r"~\app\file.py missing",
        ),
        (
            "FileNotFoundError: C:/Users/Jane Doe/app/file.py missing",
            ("Jane", "Doe"),
            "~/app/file.py missing",
        ),
        (
            r"OSError: C:\\Users\\alice_dev\\app\\file.py missing",
            ("alice_dev",),
            r"~\\app\\file.py missing",
        ),
        (
            "Auth failed: --password alpha,beta_secret while connecting",
            ("alpha", "beta_secret"),
            "--password [REDACTED] while connecting",
        ),
        (
            "Config error: password=gamma,delta_tok, retrying",
            ("gamma", "delta_tok"),
            "password=[REDACTED], retrying",
        ),
        (
            r"Payload rejected: {\"password\":\"hunter2_esc_json\"}",
            ("hunter2_esc_json",),
            r"\"password\":[REDACTED]}",
        ),
        (
            "Token rejected: abcd1234-AbCdEfGhIjKlMnOpQrStUvWx while authenticating",
            ("abcd1234", "AbCdEfGhIjKlMnOpQrStUvWx"),
            "[REDACTED] while authenticating",
        ),
        (
            "CLI failed: --password 'foo'\"'\"'bar_shlex' while logging in",
            ("foo", "bar_shlex"),
            "--password [REDACTED] while logging in",
        ),
        (
            r"CLI failed: --password esc\ space\ secret_val next",
            ("esc", "space", "secret_val"),
            "--password [REDACTED] next",
        ),
        (
            "FileNotFoundError: /Users/Jane Doe/repo/app.py missing",
            ("Jane", "Doe"),
            "~/repo/app.py missing",
        ),
        (
            r"FileNotFoundError: C:\Users\O'Brien\repo\app.py missing",
            ("O'Brien", "Brien"),
            r"~\repo\app.py missing",
        ),
        (
            "FileNotFoundError: /home/smith,john/repo/app.py missing",
            ("smith", "john"),
            "~/repo/app.py missing",
        ),
        (
            "Key load error: -----BEGIN RSA PRIVATE KEY-----\n"
            "MIIEpAIBAAKCAQEAsecretKeyBody123\n-----END RSA PRIVATE KEY----- failed",
            ("MIIEpAIBAAKCAQEA", "secretKeyBody123"),
            "Key load error: [REDACTED] failed",
        ),
        (
            "Truncated key: -----BEGIN PRIVATE KEY----- MIIEvgIBADANBgkqhkiG9w0BAQEFAASCBKgw",
            ("MIIEvgIBADANBgkq", "BAQEFAASCBKgw"),
            "Truncated key: [REDACTED]",
        ),
        (
            r"Nested JSON: {\"password\":\"foo\\\"bar_twice_secret\"} failed",
            ("foo", "bar_twice_secret"),
            r"\"password\":[REDACTED]} failed",
        ),
        (
            r"Nested slash: {\"password\":\"baz\\\\qux_slash_secret\"} failed",
            ("baz", "qux_slash_secret"),
            r"\"password\":[REDACTED]} failed",
        ),
        (
            "docker login --password -hunter2_dash failed",
            ("hunter2_dash",),
            "--password [REDACTED] failed",
        ),
        (
            "cli --token --hunter3secret_dash failed",
            ("hunter3secret_dash",),
            "--token [REDACTED] failed",
        ),
        (
            "CalledProcessError: Command ['docker', 'login', '--password', 'hunter2_argv'] failed",
            ("hunter2_argv",),
            "'--password', [REDACTED]]",
        ),
        (
            'CalledProcessError: Command [b"cli", b"--token", b"foo\'bar_argv"] failed',
            ("foo", "bar_argv"),
            'b"--token", b[REDACTED]]',
        ),
        (
            "docker login -u alice -p docker_short_pw99 registry.example.com failed",
            ("docker_short_pw99",),
            "-p [REDACTED] registry.example.com",
        ),
        (
            "curl -u bob:curl_basic_pw88 https://api.example.com/v1 failed",
            ("curl_basic_pw88",),
            "-u bob:[REDACTED] https://api.example.com/v1",
        ),
        (
            "mysql -u root -phunter2_attached failed",
            ("hunter2_attached",),
            "-p[REDACTED] failed",
        ),
        (
            "CalledProcessError: Command ['docker', 'login', '-p', 'hunter2_docker_argv'] failed",
            ("hunter2_docker_argv",),
            "'-p', [REDACTED]]",
        ),
        (
            "Command ['/usr/bin/mysql', '-u', 'root', '-phunter2_mysql_argv'] failed",
            ("hunter2_mysql_argv",),
            "'-p[REDACTED]']",
        ),
        (
            "CalledProcessError: Command [b'redis-cli', b'-a', b'hunter2_redis_argv'] failed",
            ("hunter2_redis_argv",),
            "b'-a', b[REDACTED]]",
        ),
        (
            'curl --user "carol:curl_quoted_pw77" https://api.example.com/v1 failed',
            ("curl_quoted_pw77",),
            '--user "carol:[REDACTED]"',
        ),
        (
            "curl -ualice:curl_attached_pw66 https://api.example.com/v1 failed",
            ("curl_attached_pw66",),
            "-ualice:[REDACTED] https://api.example.com/v1",
        ),
        (
            'curl -u"alice:curl_att_dbl_pw55" https://api.example.com/v1 failed',
            ("curl_att_dbl_pw55",),
            '-u"alice:[REDACTED]"',
        ),
        (
            "curl -u'alice:curl_att_sgl_pw44' https://api.example.com/v1 failed",
            ("curl_att_sgl_pw44",),
            "-u'alice:[REDACTED]'",
        ),
        (
            "Command ['curl', '-ualice:curl_argv_pw33', 'https://api.example.com'] failed",
            ("curl_argv_pw33",),
            "'-ualice:[REDACTED]'",
        ),
        (
            "Command ['curl', '-u', b'alice:curl_bytes_pw22'] failed",
            ("curl_bytes_pw22",),
            "'-u', b'alice:[REDACTED]'",
        ),
        (
            "Command ['curl', '--user=alice:curl_eq_argv_pw11'] failed",
            ("curl_eq_argv_pw11",),
            "'--user=alice:[REDACTED]'",
        ),
        (
            "curl -Uproxyuser:proxy_att_pw99 https://api.example.com failed",
            ("proxy_att_pw99",),
            "-Uproxyuser:[REDACTED]",
        ),
        (
            "curl --proxy-user 'proxyuser:proxy_q_pw88' https://api.example.com failed",
            ("proxy_q_pw88",),
            "--proxy-user 'proxyuser:[REDACTED]'",
        ),
        (
            "curl -u 'alice:foo'\"'\"'bar_shlex_pw' https://api.example.com failed",
            ("foo", "bar_shlex_pw"),
            "-u 'alice:[REDACTED]'",
        ),
        (
            r"JSON cmd: [\"curl\", \"-ualice:json_att_pw77\"] failed",
            ("json_att_pw77",),
            r"\"-ualice:[REDACTED]\"",
        ),
        (
            "docker login -u alice -pdock_att_pw66 registry.example.com failed",
            ("dock_att_pw66",),
            "-p[REDACTED] registry.example.com",
        ),
        (
            "curl '-ualice:foo'\"'\"'bar_wrap_shlex' https://api.example.com failed",
            ("foo", "bar_wrap_shlex"),
            "'-ualice:[REDACTED]'",
        ),
        (
            "curl -u:empty_user_pw55 https://api.example.com failed",
            ("empty_user_pw55",),
            "-u:[REDACTED] https://api.example.com",
        ),
        (
            'curl -ualice:"spaced pass pw44" https://api.example.com failed',
            ("spaced", "pw44"),
            "-ualice:[REDACTED] https://api.example.com",
        ),
        (
            "Command ['docker', 'login', '-pdock_argv_att_pw33'] failed",
            ("dock_argv_att_pw33",),
            "'-p[REDACTED]'",
        ),
        (
            r"Error command: [\"docker\", \"login\", \"--password\", \"hunter_esc_pw1\"]",
            ("hunter_esc_pw1",),
            r"\"--password\", [REDACTED]]",
        ),
        (
            r"Error command: [\"cli\", \"--token\", \"foo\\\"bar_esc_tok2\"] failed",
            ("foo", "bar_esc_tok2"),
            r"\"--token\", [REDACTED]]",
        ),
        (
            r"Error command: [\"docker\", \"login\", \"-p\", \"hunter_esc_dock3\"]",
            ("hunter_esc_dock3",),
            r"\"-p\", [REDACTED]]",
        ),
        (
            r"Error command: [\"/usr/bin/mysql\", \"-u\", \"root\", \"-phunter_esc_my4\"]",
            ("hunter_esc_my4",),
            r"\"-p[REDACTED]\"",
        ),
        (
            r"Error command: [\"redis-cli\", \"-a\", \"hunter_esc_redis5\"]",
            ("hunter_esc_redis5",),
            r"\"-a\", [REDACTED]]",
        ),
        (
            r"Error command: [\"docker\", \"login\", \"--password\", \"hunter_esc_trunc6",
            ("hunter_esc_trunc6",),
            r"\"--password\", [REDACTED]",
        ),
        (
            "docker --context prod login -u alice -p hunter_ctx_pw7 registry.example.com",
            ("hunter_ctx_pw7",),
            "-p [REDACTED] registry.example.com",
        ),
        (
            "podman --remote --url=ssh://h login -u alice -phunter_ctx_att8",
            ("hunter_ctx_att8",),
            "-p[REDACTED]",
        ),
        (
            "docker -H tcp://build:2376 --tlsverify login --username alice -p hunter_ctx_tr9",
            ("hunter_ctx_tr9",),
            "-p [REDACTED]",
        ),
        (
            "Command ['docker', '--context', 'prod', 'login', '-p', 'hunter_ctx_argv10'] failed",
            ("hunter_ctx_argv10",),
            "'-p', [REDACTED]]",
        ),
        (
            r"Error: [\"podman\", \"--remote\", \"login\", \"-phunter_ctx_esc11\"]",
            ("hunter_ctx_esc11",),
            r"\"-p[REDACTED]\"",
        ),
    ]

    records: list[ErrorRecord] = []
    all_secrets: list[str] = []
    for raw, secrets, expected_fragment in cases:
        exemplar = _exemplar(raw)
        assert expected_fragment in exemplar
        assert _exemplar(exemplar) == exemplar
        records.append(ErrorRecord(signature=raw, count=2, harness="codex", project_bucket="app"))
        all_secrets.extend(secrets)

    summary_json = json.dumps(_clusters(records, min_cluster_count=2))
    summary_lower = summary_json.lower()
    for secret in all_secrets:
        assert secret not in summary_json
        assert secret.lower() not in summary_lower

    # Without a trailing path separator, Windows home redaction stops at whitespace
    assert (
        _exemplar(r"Home C:\Users\alice failed reading src/foo.py")
        == "Home ~ failed reading src/foo.py"
    )


def test_exemplar_length_cap_and_blank_signatures() -> None:
    long_sig = "RuntimeError: " + ("very_long_error_segment_" * 10)
    capped = _exemplar(long_sig)
    assert len(capped) == 80
    assert capped.endswith("...")
    assert _exemplar("   \t\n  ") == ""


def test_groundhog_day_families_cluster_cleanly_and_stay_separated() -> None:
    records = _sample_groundhog_records()
    clusters = _clusters(records, similarity_threshold=0.55, min_cluster_count=2)

    assert len(clusters) == 3
    counts = [cluster["total_count"] for cluster in clusters]
    assert counts == [9, 8, 7]

    def find(keyword: str) -> dict[str, Any]:
        return next(c for c in clusters if keyword in c["normalized_pattern"])

    eaddr = find("eaddrinuse")
    assert eaddr["total_count"] == 9
    assert eaddr["unique_signatures"] == 3
    assert eaddr["harnesses"] == ["claude-code", "codex", "omp"]
    assert eaddr["project_buckets"] == ["agent-introspection", "raidar"]
    assert "eaddrinuse" in eaddr["top_terms"]
    pattern_digest = hashlib.sha256(eaddr["normalized_pattern"].encode("utf-8")).hexdigest()
    assert eaddr["cluster_id"] == f"err_{pattern_digest[:12]}"
    assert len(eaddr["exemplar"]) <= 80
    assert all(len(sig) <= 80 for sig in eaddr["sample_signatures"])

    sqlite_cluster = find("sqlite3")
    assert sqlite_cluster["total_count"] == 8
    assert sqlite_cluster["unique_signatures"] == 2
    assert "sqlite3" in sqlite_cluster["top_terms"] or "locked" in sqlite_cluster["top_terms"]

    module_cluster = find("modulenotfounderror")
    module_norms = {
        normalize_signature(r.signature) for r in records if "ModuleNotFoundError" in r.signature
    }
    assert len(module_norms) == 3  # distinct normalized patterns merged via TF-IDF + MinHash LSH
    assert module_cluster["total_count"] == 7
    assert module_cluster["unique_signatures"] == 3
    assert "modulenotfounderror" in module_cluster["top_terms"]
    assert all(
        "alice" not in sig and "bob" not in sig for sig in module_cluster["sample_signatures"]
    )
    assert "alice" not in module_cluster["exemplar"]


def test_permutation_invariance_across_shuffles() -> None:
    base = _sample_groundhog_records()
    expected_summary = summarize_error_clusters(base)

    permutations: list[list[ErrorRecord]] = [list(reversed(base))]
    for seed in (7, 42, 1337, 9001):
        shuffled = list(base)
        random.Random(seed).shuffle(shuffled)
        permutations.append(shuffled)

    for permuted in permutations:
        assert summarize_error_clusters(permuted) == expected_summary


def test_summarize_error_clusters_json_serializable_and_coverage_math() -> None:
    records = _sample_groundhog_records()
    summary = summarize_error_clusters(records, min_cluster_count=2, max_clusters=2)

    encoded = json.dumps(summary)
    decoded = json.loads(encoded)
    assert decoded == summary

    assert summary["total_events"] == 25
    assert summary["clustered_events"] == 24
    assert summary["singleton_events"] == 1
    assert summary["coverage_ratio"] == pytest.approx(24 / 25, abs=1e-4)
    assert len(summary["clusters"]) == 2
    assert summary["clusters"][0]["total_count"] == 9
    assert summary["clusters"][1]["total_count"] == 8


def test_scale_and_speed_over_350_synthetic_records() -> None:
    records: list[ErrorRecord] = []
    # 5 recurring Groundhog Day families x 60 variants = 300 records
    for idx in range(60):
        records.append(
            ErrorRecord(
                signature=(
                    f"EADDRINUSE: address already in use 127.0.0.1:{3000 + idx} (pid {20000 + idx})"
                ),
                count=2,
                harness="codex" if idx % 2 == 0 else "claude-code",
                project_bucket="agent-introspection",
            )
        )
        records.append(
            ErrorRecord(
                signature=(
                    "ModuleNotFoundError: No module named 'telemetry_bridge' "
                    f"at /Users/alice/repo/src/mod_{idx % 10}.py:{10 + idx}:4"
                ),
                count=1,
                harness="claude-code",
                project_bucket="raidar",
            )
        )
        records.append(
            ErrorRecord(
                signature=(
                    "sqlite3.OperationalError: database is locked "
                    f"at /tmp/pytest-run-{idx}/cache_{idx:04x}abcd.sqlite"
                ),
                count=1,
                harness="omp",
                project_bucket="scout",
            )
        )
        records.append(
            ErrorRecord(
                signature=(
                    "PermissionError: operation not permitted writing "
                    f"/var/folders/aa/{idx:08x}/T/lockfile.pid at 2026-12-06T12:{idx % 60:02d}:00Z"
                ),
                count=1,
                harness="codex",
                project_bucket="factory-x-loops",
            )
        )
        records.append(
            ErrorRecord(
                signature=(
                    "ConnectionRefusedError: failed dialing clickhouse on "
                    f"localhost:{8120 + (idx % 20)} attempt {idx}"
                ),
                count=1,
                harness="codex",
                project_bucket="agent-introspection",
            )
        )
    # 60 genuinely distinct singleton noise records -> 360 total records
    vocab_a = (
        "zlib",
        "parquet",
        "protobuf",
        "kerberos",
        "bzip",
        "avro",
        "msgpack",
        "grpc",
        "cbor",
        "toml",
    )
    vocab_b = ("checksum", "handshake", "framing", "codec", "header", "trailer")
    for idx in range(60):
        word_a = vocab_a[idx % len(vocab_a)]
        word_b = vocab_b[idx // len(vocab_a)]
        # Distinct synthetic tokens so unrelated singletons do not cluster together
        tag = hashlib.sha256(f"singleton-{idx}".encode()).hexdigest()[:12]
        # Replace digits with letters so normalize_signature preserves distinct token identity
        alpha_tag = "".join(chr(ord("g") + (int(ch, 16) % 16)) for ch in tag)
        records.append(
            ErrorRecord(
                signature=f"{word_a}_{alpha_tag}: {word_b}_{alpha_tag[::-1]} fault",
                count=1,
                harness="omp",
                project_bucket="misc",
            )
        )

    assert len(records) == 360

    clusters = _clusters(records, similarity_threshold=0.55, min_cluster_count=2)

    assert len(clusters) == 5
    # 60*2 + 60*1 + 60*1 + 60*1 + 60*1 = 360 clustered events across the 5 recurring families
    assert sum(cluster["total_count"] for cluster in clusters) == 360
    assert all(len(cluster["exemplar"]) <= 80 for cluster in clusters)


def test_edge_cases_empty_whitespace_singletons_and_duplicates() -> None:
    empty_summary = summarize_error_clusters([])
    assert empty_summary == {
        "total_events": 0,
        "clustered_events": 0,
        "singleton_events": 0,
        "below_threshold_events": 0,
        "below_threshold_clusters": 0,
        "coverage_ratio": 0.0,
        "clusters": [],
    }

    blank_records = [
        ErrorRecord(signature="   \n\t "),
        ErrorRecord(signature="valid error", count=0),
    ]
    assert _clusters(blank_records, min_cluster_count=1) == []

    # Duplicate records aggregate counts cleanly
    duplicates = [
        ErrorRecord(signature="TimeoutError: request timed out", count=2, harness="codex"),
        ErrorRecord(signature="TimeoutError: request timed out", count=3, harness="omp"),
        ErrorRecord(signature="KeyError: missing field foo", count=1, harness="codex"),
    ]
    filtered = _clusters(duplicates, min_cluster_count=2)
    assert len(filtered) == 1
    assert filtered[0]["total_count"] == 5
    assert filtered[0]["unique_signatures"] == 1
    assert filtered[0]["harnesses"] == ["codex", "omp"]

    with_singletons = _clusters(duplicates, min_cluster_count=1)
    assert len(with_singletons) == 2

    # Placeholder-only signatures still cluster without error
    numeric_only = [
        ErrorRecord(signature="12345", count=1),
        ErrorRecord(signature="98765", count=2),
    ]
    numeric_clusters = _clusters(numeric_only, min_cluster_count=2)
    assert len(numeric_clusters) == 1
    assert numeric_clusters[0]["total_count"] == 3
    assert numeric_clusters[0]["normalized_pattern"] == "<NUM>"


def test_validation_rejects_invalid_parameters() -> None:
    sample = [ErrorRecord(signature="ValueError: bad input", count=2)]

    for bad_threshold in (0.0, -0.5, 1.01, math.nan, math.inf, -math.inf):
        with pytest.raises(ValueError, match="similarity_threshold"):
            summarize_error_clusters(sample, similarity_threshold=bad_threshold)

    with pytest.raises(ValueError, match="min_cluster_count"):
        summarize_error_clusters(sample, min_cluster_count=0)

    with pytest.raises(ValueError, match="max_clusters"):
        summarize_error_clusters(sample, max_clusters=0)

    with pytest.raises(ValueError, match="count"):
        summarize_error_clusters([ErrorRecord(signature="boom", count=-1)])


def test_p5_redacts_space_separated_credential_flag_values() -> None:
    cases = [
        ("docker login --password hunter2 --username alice failed", "hunter2"),
        ("cli auth --token 'tok_secret_val' failed", "tok_secret_val"),
        ('curl --api-key "my\\"escapedkey" https://api.example.test', "escapedkey"),
        ("psql --db-password pgpass999 --host localhost failed", "pgpass999"),
    ]
    for raw, secret in cases:
        summary = summarize_error_clusters(
            [ErrorRecord(signature=raw, count=2, harness="codex", project_bucket="repo")],
            min_cluster_count=1,
        )
        serialized = json.dumps(summary)
        assert secret not in serialized
        assert "[REDACTED]" in _exemplar(raw)

    # A boolean flag followed by another flag must not swallow the next flag name
    next_flag = _exemplar("cmd --password-stdin --username alice failed")
    assert "--username" in next_flag
    assert "alice" in next_flag


def test_facts_cluster_errors_cli_command() -> None:
    import argparse

    from agent_introspection.cli.facts import _cluster_errors

    seen_sql: list[str] = []

    def fake_run(sql: str) -> str:
        seen_sql.append(sql)
        rows = [
            {
                "failure_signature": "docker login -u alice -p secretpw123 failed",
                "command_head": "docker",
                "error_category": "other_error",
                "harness": "codex",
                "project_bucket": "app",
                "n": 3,
            },
            {
                "failure_signature": "docker login -u bob -p secretpw456 failed",
                "command_head": "docker",
                "error_category": "other_error",
                "harness": "codex",
                "project_bucket": "app",
                "n": 2,
            },
        ]
        return "\n".join(json.dumps(r) for r in rows)

    args = argparse.Namespace(
        days=14, min_count=2, max_clusters=10, threshold=0.55, all_categories=False
    )
    summary = _cluster_errors(args, fake_run)
    assert summary["total_events"] == 5
    assert len(summary["clusters"]) == 1
    serialized = json.dumps(summary)
    assert "secretpw123" not in serialized
    assert "secretpw456" not in serialized
    assert "INTERVAL 14 DAY" in seen_sql[0]
    assert "error_category = 'other_error'" in seen_sql[0]


def test_facts_cluster_errors_cli_redacts_json_escaped_argv_secrets() -> None:
    import argparse

    from agent_introspection.cli.facts import _cluster_errors

    signature = r"Error command: [\"docker\", \"login\", \"--password\", \"hunter_secret\"]"

    def fake_run(_sql: str) -> str:
        row = {
            "failure_signature": signature,
            "command_head": "docker",
            "error_category": "other_error",
            "harness": "codex",
            "project_bucket": "app",
            "n": 3,
        }
        return json.dumps(row)

    args = argparse.Namespace(
        days=14, min_count=1, max_clusters=10, threshold=0.55, all_categories=False
    )
    summary = _cluster_errors(args, fake_run)
    assert len(summary["clusters"]) == 1
    serialized = json.dumps(summary)
    assert "hunter_secret" not in serialized


def test_min_count_separates_true_singletons_from_below_threshold_recurring_clusters() -> None:
    records = [
        ErrorRecord(signature="EADDRINUSE: address already in use 127.0.0.1:4173", count=6),
        ErrorRecord(signature="sqlite3.OperationalError: database is locked", count=3),
        ErrorRecord(signature="ModuleNotFoundError: No module named 'foo_bar_baz'", count=2),
        ErrorRecord(signature="UniqueSyntaxError: unexpected token alpha", count=1),
        ErrorRecord(signature="DistinctKeyError: missing gamma", count=1),
    ]
    summary = summarize_error_clusters(records, min_cluster_count=5)
    assert summary["total_events"] == 13
    assert summary["clustered_events"] == 6
    assert summary["below_threshold_events"] == 5
    assert summary["below_threshold_clusters"] == 2
    assert summary["singleton_events"] == 2
    assert (
        summary["clustered_events"]
        + summary["below_threshold_events"]
        + summary["singleton_events"]
        == summary["total_events"]
    )
    assert len(summary["clusters"]) == 1
