"""Golden fixture builders for foundation (redact, egress, stats, trends, buckets, config)."""

from __future__ import annotations

import datetime as dt
import tomllib
from dataclasses import asdict
from typing import Any

from agent_introspection.diagnosis import trends
from agent_introspection.facts import project_buckets
from agent_introspection.foundation import command_shape, config, egress, redact, stats

_REDACT_INPUTS: tuple[tuple[str, tuple[str, ...]], ...] = (
    ("clean_text", ("All 42 tests passed in 1.2s",)),
    ("home_mac", ("Read /Users/alice/Projects/app/main.py failed",)),
    ("home_linux", ("Opened /home/bob/work/repo/config.toml",)),
    ("email_private", ("Contact alice@private-corp.example for access",)),
    ("email_noreply", ("Author: 12345+dev@users.noreply.github.com",)),
    ("email_git_header", ("Author: Dev Name <dev@private-corp.example>\nCommit: ok",)),
    ("prefixed_openai", ("Failed using ", "sk-proj-", "CanaryOpenAIKey12345678")),
    ("prefixed_github", ("Token ", "ghp_", "CanaryGitHubToken1234567890")),
    ("prefixed_aws", ("Key ", "AKIA", "IOSFODNN7CANARY99")),
    ("uri_password", ("postgres://admin:", "PgSecretPass99", "@db.internal:5432/app")),
    ("auth_bearer", ("Authorization: Bearer ", "CanaryBearerToken987654321")),
    ("cli_basic_remote", ("curl -u admin:", "RemoteBasicPass99", " https://api.example.com")),
    ("cli_basic_loopback", ("curl -u admin:", "LocalPass99", " http://127.0.0.1:8123")),
    ("kv_secret", ('{"password": "', "JsonSecretVal99", '"}')),
    ("jwt_token", ("eyJhbGciOiJIUzI1NiJ9.", "eyJzdWIiOiIxMjM0NSJ9.", "CanarySig1234567890")),
    ("pem_block", ("-----BEGIN RSA ", "PRIVATE KEY----- MIIEpAIBAAKCAQEACanaryBody")),
)


def build_redact_egress_corpus() -> dict[str, Any]:
    text_cases: list[dict[str, Any]] = []
    for name, parts in _REDACT_INPUTS:
        raw = "".join(parts)
        text_cases.append({
            "name": name,
            "parts": list(parts),
            "redact_core_secrets_with_emails": redact.redact_core_secrets(raw, include_emails=True),
            "redact_core_secrets_no_emails": redact.redact_core_secrets(raw, include_emails=False),
            "redact_home_paths": redact.redact_home_paths(raw),
            "redact_egress": redact.redact_egress(raw),
            "detect_secret_kinds": list(redact.detect_secret_kinds(raw)),
            "detect_exposure_kinds": list(redact.detect_exposure_kinds(raw)),
            "exposure_snippet": redact.build_exposure_snippet(raw),
            "redact_error_text": egress.redact_error_text(raw),
        })

    payload_cases: list[dict[str, Any]] = []
    sample_payloads: tuple[tuple[str, dict[str, Any], dict[str, Any]], ...] = (
        (
            "safe_keys_and_free_text",
            {
                "session_id": "sess-001",
                "project_bucket": "repo:demo",
                "detail": "Contact dev@private-corp.example at /Users/alice/repo/a.py",
                "command_head": "pytest",
            },
            {
                "session_id": "sess-001",
                "project_bucket": "repo:demo",
                "detail": "Contact dev@private-corp.example at /Users/alice/repo/a.py",
                "command_head": "pytest",
            },
        ),
        (
            "secret_in_nested_list",
            {
                "items": [
                    {"error": "".join(("Token ", "ghp_", "CanaryNestedToken12345678"))},
                    {"session_id": "clean-id-123"},
                ]
            },
            {
                "items": [
                    {"error_parts": ["Token ", "ghp_", "CanaryNestedToken12345678"]},
                    {"session_id": "clean-id-123"},
                ]
            },
        ),
        (
            "secret_in_safe_key",
            {
                "session_id": "".join(("sk-proj-", "CanarySafeKeyLeak12345678")),
                "model": "claude-opus-4-6",
            },
            {
                "session_id_parts": ["sk-proj-", "CanarySafeKeyLeak12345678"],
                "model": "claude-opus-4-6",
            },
        ),
    )
    for name, payload, serialized_input in sample_payloads:
        sanitized, audit = egress.sanitize_payload(payload)
        payload_cases.append({
            "name": name,
            "input": serialized_input,
            "sanitized": sanitized,
            "scrubbed_fields": audit.scrubbed_fields,
            "detected_kinds": list(audit.detected_kinds),
        })

    return {
        "schema_version": 1,
        "text_cases": text_cases,
        "payload_cases": payload_cases,
    }


def _daily_series(
    start: str, specs: list[tuple[int, int]], *, step_days: int = 1
) -> list[dict[str, Any]]:
    origin = dt.date.fromisoformat(start)
    return [
        {
            "date": (origin + dt.timedelta(days=idx * step_days)).isoformat(),
            "tasks": den,
            "numerator": num,
            "denominator": den,
        }
        for idx, (num, den) in enumerate(specs)
    ]


def _build_trend_cases() -> list[dict[str, Any]]:
    specs_map: dict[str, tuple[list[dict[str, Any]], dict[str, Any]]] = {
        "improving_resolved_calendar": (
            _daily_series("2026-08-01", [(20, 100)] * 42 + [(2, 100)] * 14),
            {"window_mode": "calendar"},
        ),
        "improving_partial_calendar": (
            _daily_series("2026-08-01", [(30, 100)] * 42 + [(15, 100)] * 14),
            {"window_mode": "calendar"},
        ),
        "worsening_emerging_calendar": (
            _daily_series("2026-08-01", [(10, 100)] * 42 + [(30, 100)] * 14),
            {"window_mode": "calendar"},
        ),
        "persistent_flat_calendar": (
            _daily_series("2026-08-01", [(20, 100)] * 56),
            {"window_mode": "calendar"},
        ),
        "episodic_spike_calendar": (
            _daily_series(
                "2026-08-01",
                [(5, 100)] * 42 + [(5, 100)] * 12 + [(80, 100)] * 2,
            ),
            {"window_mode": "calendar"},
        ),
        "insufficient_history_low_n": (
            _daily_series("2026-09-01", [(1, 2)] * 5),
            {"window_mode": "calendar"},
        ),
        "active_days_sparse": (
            _daily_series("2026-06-01", [(25, 100)] * 16 + [(5, 100)] * 14, step_days=2),
            {"window_mode": "active_days"},
        ),
        "continuous_token_share_worsening": (
            [
                {
                    "date": (dt.date(2026, 8, 1) + dt.timedelta(days=i)).isoformat(),
                    "tasks": 30,
                    "numerator": 100_000.0 if i < 42 else 350_000.0,
                    "denominator": 1_000_000.0,
                }
                for i in range(56)
            ],
            {"metric_kind": "rate", "weight_kind": "continuous", "window_mode": "calendar"},
        ),
    }
    cases: list[dict[str, Any]] = []
    for name, (points, kwargs) in specs_map.items():
        result = trends.classify_trend(points, **kwargs)
        cases.append({"name": name, "points": points, "options": kwargs, "expected": result})
    return cases


def _build_drift_primitives() -> dict[str, Any]:
    cusum_series = [(f"2026-09-{i + 1:02d}", 0.1 if i < 5 else 0.5) for i in range(12)]
    base_rows = [[float(i % 5 + 1), float((i * 3) % 7 + 2), float(i % 3 + 1)] for i in range(20)]
    obs_rows = [[15.0, 22.0, 9.0] for _ in range(8)]
    return {
        "cusum": {
            "series": [list(item) for item in cusum_series],
            "baseline_mean": 0.1,
            "baseline_std": 0.05,
            "expected": stats.cusum_detect(cusum_series, baseline_mean=0.1, baseline_std=0.05),
        },
        "ewma": {
            "series": [list(item) for item in cusum_series],
            "baseline_mean": 0.1,
            "baseline_std": 0.05,
            "expected": stats.ewma_detect(cusum_series, baseline_mean=0.1, baseline_std=0.05),
        },
        "pca_q_mewma": {
            "baseline_rows": base_rows,
            "observed_rows": obs_rows,
            "expected": stats.pca_q_mewma_detect(base_rows, obs_rows),
        },
        "stop_hook_side_channel": {
            "baseline_ms": [120.0, 125.0, 118.0, 122.0, 121.0],
            "observed_ms": [240.0, 260.0, 250.0, 255.0],
            "expected": stats.stop_hook_side_channel(
                [120.0, 125.0, 118.0, 122.0, 121.0],
                [240.0, 260.0, 250.0, 255.0],
            ),
        },
    }


def build_stats_trends_corpus() -> dict[str, Any]:
    wilson_inputs = [(0, 0), (0, 20), (20, 20), (84, 700), (210, 2100), (13, 37)]
    mk_inputs = [
        [1.0, 2.0, 3.0, 4.0, 5.0],
        [5.0, 4.0, 3.0, 2.0, 1.0],
        [1.0, 1.0, 2.0, 2.0, 3.0],
        [2.0, 2.0, 2.0, 2.0],
        [3.0],
    ]
    ts_inputs = [
        ([0.0, 1.0, 2.0, 3.0, 4.0], [2.0, 4.5, 7.0, 9.5, 12.0]),
        ([0.0, 1.0, 2.0, 3.0, 4.0], [2.0, 4.5, 999.0, 9.5, 12.0]),
        ([1.0], [2.0]),
    ]
    wr_inputs = [
        [(1.5, 10.0), (2.5, 10.0), (3.0, 15.0)],
        [(1.0, 10.0)],
    ]
    strata = [
        {"task_type": "bugfix", "recent_n": 10, "recent_den": 50, "base_n": 20, "base_den": 100},
        {"task_type": "feature", "recent_n": 2, "recent_den": 40, "base_n": 10, "base_den": 80},
        {"task_type": "tiny", "recent_n": 1, "recent_den": 2, "base_n": 1, "base_den": 2},
    ]
    return {
        "schema_version": 1,
        "wilson_interval": [
            {"successes": s, "total": t, "expected": list(stats.wilson_interval(s, t))}
            for s, t in wilson_inputs
        ],
        "rate_comparison": {
            "args": {"recent_n": 40, "recent_den": 100, "base_n": 15, "base_den": 100},
            "expected": stats.rate_comparison(40, 100, 15, 100),
        },
        "mix_adjusted_rate": {
            "strata": strata,
            "expected": stats.mix_adjusted_rate(strata),
        },
        "weighted_ratio_interval": [
            {
                "pairs": [list(p) for p in pairs],
                "expected": list(trends.weighted_ratio_interval(pairs)),
            }
            for pairs in wr_inputs
        ],
        "mann_kendall": [
            {"values": vals, "expected": trends.mann_kendall_test(vals)} for vals in mk_inputs
        ],
        "theil_sen_slope": [
            {"xs": xs, "ys": ys, "expected": trends.theil_sen_slope(xs, ys)} for xs, ys in ts_inputs
        ],
        "classify_trend": _build_trend_cases(),
        "drift_primitives": _build_drift_primitives(),
    }


def build_command_shape_buckets_corpus() -> dict[str, Any]:
    commands = [
        "pytest tests/unit",
        "git add . && git commit --no-verify -m wip",
        "HUSKY=0 git push origin main",
        "cd /tmp/app && bun run --cwd dashboard check && bun test",
        "uv run ruff check src/ && uv run mypy src/",
        "gh pr checks 42",
        "env FOO=1 exec git -C /repo status",
    ]
    shape_cases = []
    for cmd in commands:
        shaped = command_shape.command_shape(cmd)
        shape_cases.append({
            "command": cmd,
            "shape": asdict(shaped),
            "substantive": command_shape.is_substantive_verification(shaped),
        })

    paths = [
        "/Users/alice/Projects/work/agent-introspection/src/a.py",
        "/Users/alice/Projects/personal/notes/plan.md",
        "/tmp/scratch-test/foo.py",
        "~/.config/agent-introspection/config.toml",
        "/var/folders/xx/abc/T/pytest-of-alice/test_0/file.py",
        "relative/path.py",
    ]
    norm_cases = [
        {
            "raw": p,
            "expected": list(res) if (res := project_buckets.normalize_path(p)) else None,
        }
        for p in paths
    ]
    bucket_classes = [
        {
            "bucket": b,
            "bucket_class": project_buckets.bucket_class_for(b),
            "activity_category": project_buckets.activity_category_for(
                project_buckets.bucket_class_for(b)
            ),
        }
        for b in (
            "repo:agent-introspection",
            "config:dotfiles",
            "docs:architecture",
            "eval:bench-1",
            "scratch:tmp",
            "bot:ci-runner",
            "chat:personal",
            "memory:system",
            "unattributed",
        )
    ]
    filter_cases = [
        {
            "bucket_class": bc,
            "include_unattributed": inc,
            "expected": list(
                project_buckets.expand_bucket_class_filter(bc, include_unattributed=inc)
            ),
        }
        for bc in (
            "",
            "all",
            "code_generation",
            "prose_generation",
            "sandbox_automation",
            "code_repo",
            "unattributed",
        )
        for inc in (False, True)
    ]
    return {
        "schema_version": 1,
        "command_shapes": shape_cases,
        "normalize_path": norm_cases,
        "bucket_classes": bucket_classes,
        "expand_bucket_class_filter": filter_cases,
    }


def build_config_toml_corpus() -> dict[str, Any]:
    valid_tomls: tuple[tuple[str, str], ...] = (
        ("empty_defaults", ""),
        (
            "custom_local_signoz",
            "\n".join([
                "[signoz]",
                'clickhouse_url = "http://127.0.0.1:8123"',
                'clickhouse_user = "introspection_reader"',
                'clickhouse_password_env = "CH_PASS"',
                "",
                "[dashboard]",
                "port = 4180",
                "",
                "[harnesses]",
                'enabled = ["claude-code", "oh-my-pi"]',
            ]),
        ),
        (
            "remote_allowed",
            "\n".join([
                "[signoz]",
                'clickhouse_url = "https://ch.internal.example:8443"',
                "allow_remote_clickhouse = true",
            ]),
        ),
    )
    valid_cases: list[dict[str, Any]] = []
    for name, text in valid_tomls:
        raw = tomllib.loads(text)
        parsed = config.parse_config(raw)
        valid_cases.append({
            "name": name,
            "toml": text,
            "expected": {
                "clickhouse_url": parsed.signoz.clickhouse_url,
                "clickhouse_user": parsed.signoz.clickhouse_user,
                "clickhouse_password_env": parsed.signoz.clickhouse_password_env,
                "allow_remote_clickhouse": parsed.signoz.allow_remote_clickhouse,
                "dashboard_port": parsed.dashboard.port,
                "enabled_harnesses": list(parsed.harnesses_enabled),
            },
        })

    invalid_tomls: tuple[tuple[str, str], ...] = (
        ("remote_disallowed", '[signoz]\nclickhouse_url = "https://ch.example.com:8443"\n'),
        ("invalid_scheme", '[signoz]\nclickhouse_url = "ftp://127.0.0.1:8123"\n'),
        ("bad_port", "[dashboard]\nport = 70000\n"),
    )
    invalid_cases: list[dict[str, Any]] = []
    for name, text in invalid_tomls:
        raw = tomllib.loads(text)
        err_type = ""
        try:
            config.parse_config(raw)
        except config.ConfigurationError as exc:
            err_type = type(exc).__name__
        invalid_cases.append({"name": name, "toml": text, "error_type": err_type})

    host_cases = [
        {"host": h, "is_local": config.is_local_host(h)}
        for h in (
            "127.0.0.1",
            "localhost",
            "app.localhost",
            "ch.orb.local",
            "::1",
            "10.0.0.5",
            "example.com",
        )
    ]
    return {
        "schema_version": 1,
        "valid_cases": valid_cases,
        "invalid_cases": invalid_cases,
        "local_hosts": host_cases,
    }
