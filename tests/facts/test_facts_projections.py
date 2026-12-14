from __future__ import annotations

import base64
import dataclasses
import io
import itertools
import json
import os
import re
import subprocess
import urllib.error
import uuid
from datetime import UTC, datetime
from email.message import Message
from pathlib import Path
from typing import Any

import pytest

from agent_introspection.facts import classify, store as facts
from agent_introspection.facts.store import FactsError
from agent_introspection.foundation import redact
from agent_introspection.foundation.config import AppConfig, ConfigurationError, parse_config
from tests.support.http_response import CannedResponse


def _view_sql(views_file: str, name: str) -> str:
    prefix = f"CREATE OR REPLACE VIEW {facts.DATABASE}.{name} AS"
    for statement in facts.split_statements(facts.view_file_statements(views_file)[0]):
        if prefix in statement:
            return statement
    raise AssertionError(f"view {name} not found in {views_file}")


def test_every_loader_renders_its_window_into_an_append_refresh() -> None:
    for loader in facts.LOADERS:
        ddl = facts.loader_ddl(loader)

        assert ddl.startswith(f"CREATE MATERIALIZED VIEW introspection.{loader.name}")
        retry = (
            facts.LOADER_RETRY_SETTINGS
            if loader.schedule == facts.MINUTE_SCHEDULE
            else facts.SWEEP_RETRY_SETTINGS
        )
        assert (
            f"REFRESH {loader.schedule}\nSETTINGS {retry}\n"
            f"APPEND TO introspection.{loader.target} EMPTY\nAS\n"
        ) in ddl
        assert loader.window in ddl
        assert "{window}" not in ddl
        assert ddl.count("SETTINGS") == 2
        assert ddl.endswith(f"\nSETTINGS {facts.LOAD_SETTINGS}")
        assert "max_memory_usage = 1610612736" in ddl
        assert "max_block_size = 8192" in facts.REFRESH_SETTINGS
        assert facts.LOAD_SETTINGS.count("max_block_size") == 1


def test_span_loaders_select_by_end_time_and_log_loader_by_ingest_time() -> None:
    windows = {loader.name: loader.window for loader in facts.LOADERS}

    assert "toIntervalNanosecond(duration_nano)" in windows["load_spans"]
    assert windows["load_logs"].startswith("observed_timestamp")


def test_record_loaders_window_on_collector_time_and_filter_their_family() -> None:
    loaders = {loader.name: loader for loader in facts.LOADERS}
    minute, sweep = loaders["load_hook_events"], loaders["sweep_hook_events"]

    assert (minute.schedule, minute.target) == ("EVERY 1 MINUTE", "hook_events")
    assert sweep.schedule.startswith("EVERY 1 HOUR OFFSET ")
    assert sweep.target == "hook_events"
    assert "INTERVAL 30 MINUTE" in minute.window
    assert "INTERVAL 3 DAY" in sweep.window
    for loader in (minute, sweep):
        assert loader.window.startswith("observed_timestamp")
        assert "timestamp >" not in loader.window.replace("observed_timestamp", "")
        ddl = facts.loader_ddl(loader)
        assert "resources_string['service.name'] = 'agent-introspection'" in ddl
        assert "attributes_string['event.name'] = 'agent_introspection.hook_event'" in ddl
        assert "JSONExtractString(body, 'schema') = 'agent-introspection.hook-event/1'" in ddl


def test_install_drops_the_removed_attribution_objects_after_the_refreshers() -> None:
    statements = facts.install_statements()
    drops = [statements.index(drop) for drop in facts.RETIRED_OBJECTS]
    last_loader_drop = statements.index(
        f"DROP VIEW IF EXISTS {facts.DATABASE}.{facts.LOADERS[-1].name}"
    )

    assert drops == sorted(drops)
    assert drops[0] == last_loader_drop + 1
    assert "DROP TABLE IF EXISTS introspection.session_projects" in facts.RETIRED_OBJECTS
    assert "DROP VIEW IF EXISTS introspection.task_labels" in facts.RETIRED_OBJECTS
    assert facts.RETIRED_OBJECTS.index(
        "DROP VIEW IF EXISTS introspection.refresh_task_labels_recent"
    ) < facts.RETIRED_OBJECTS.index("DROP VIEW IF EXISTS introspection.task_labels")
    assert not any("session_project" in loader.target for loader in facts.LOADERS)


def test_no_select_reads_the_agent_introspection_service_without_a_family_filter() -> None:
    for name in ("select_logs.sql", "select_spans.sql"):
        assert "agent-introspection" not in facts.render_select(name, "1")
    select = facts.render_select("select_hook_events.sql", "1")
    assert select.count("'agent-introspection'") == 1
    assert select.count("attributes_string['event.name']") == 1
    assert select.count("JSONExtractString(body, 'schema')") == 1


def test_hook_event_select_flattens_attrs_by_json_type() -> None:
    select = facts.render_select("select_hook_events.sql", "1")

    assert "'Map(LowCardinality(String), String)'" in select
    assert "'Map(LowCardinality(String), Float64)'" in select
    assert select.count("IN ('Int64', 'UInt64', 'Double', 'Bool')") == 2
    assert "NOT IN ('Int64', 'UInt64', 'Double', 'Bool')" in select
    assert "toFloat64(JSONExtractBool(body, 'attrs', k))" in select
    assert "JSONExtractRaw(body, 'attrs', k)" in select
    assert "resources_string['host.name'] AS host" in select
    assert select.index("AS loaded_at") < select.index("AS host")


def test_select_logs_preserves_precomputed_exposure_metadata_when_raw_sources_stripped() -> None:
    select = facts.render_select("select_logs.sql", "1")
    assert "k NOT IN ('x.exposure_kinds', 'x.exposure_surface', 'x.exposure_snippet')" in select
    assert "OR NOT mapContains(attributes_string, k)" in select
    assert "OR attributes_string[k] = ''" in select


def test_tables_add_the_cross_machine_columns_after_their_create() -> None:
    statements = facts.split_statements(facts.install_statements()[0])

    def index(fragment: str) -> int:
        return next(i for i, s in enumerate(statements) if fragment in s)

    alter = index("ALTER TABLE introspection.hook_events ADD COLUMN IF NOT EXISTS host ")
    assert index("CREATE TABLE IF NOT EXISTS introspection.hook_events") < alter


def test_home_redaction_covers_users_home_and_root_everywhere() -> None:
    for name in ("select_logs.sql", "select_spans.sql"):
        select = facts.render_select(name, "1")
        assert "/Users/[" not in select
    assert facts.render_select("select_logs.sql", "1").count("/root(") == 5
    assert facts.render_select("select_spans.sql", "1").count("/root(") == 4


def test_install_orders_tables_loaders_views_snapshots_then_registry_rows() -> None:
    statements = facts.install_statements()

    def first(fragment: str) -> int:
        return next(i for i, s in enumerate(statements) if fragment in s)

    assert "CREATE TABLE IF NOT EXISTS introspection.spans" in statements[0]
    assert (
        "CREATE OR REPLACE TABLE introspection.signal_support"
        in statements[first("CREATE OR REPLACE TABLE introspection.signal_support")]
    )
    checks = [i for i, s in enumerate(statements) if s.endswith("FORMAT Null")]
    assert checks
    assert max(checks) < first("CREATE OR REPLACE TABLE introspection.signal_support")
    assert max(checks) < first("INSERT INTO introspection.harnesses")
    loaders = [s for s in statements if "APPEND TO" in s]
    assert len(loaders) == len(facts.LOADERS) + len(facts.ROLLUP_REFRESHERS)
    views = first("CREATE OR REPLACE VIEW introspection.usage_events")
    assert first("APPEND TO") < views < first("CREATE MATERIALIZED VIEW introspection.refresh_")
    assert first("DROP VIEW IF EXISTS introspection.refresh_") < first(
        "DROP VIEW IF EXISTS introspection.load_spans"
    )
    assert first("CREATE VIEW introspection.task_outcomes_snapshot") < first(
        "CREATE OR REPLACE VIEW introspection.task_diagnostics"
    )
    assert statements[-1].startswith("INSERT INTO introspection.signal_exclusions")


def test_verify_builds_only_a_scratch_store_that_never_refreshes() -> None:
    statements = facts.verify_statements()
    refreshers = [s for s in statements if "REFRESH EVERY" in s]

    scratch = re.fullmatch(
        r"DROP DATABASE IF EXISTS (introspection_verify_\d+_\d+) SYNC", statements[0]
    )
    assert scratch
    database = scratch.group(1)
    assert not [s for s in statements if re.search(r"\bintrospection[.;]", s)]
    assert len(refreshers) == (
        len(facts.LOADERS) + 1 + 2 * len(facts.SNAPSHOTS) + len(facts.ROLLUP_REFRESHERS)
    )
    for refresher in refreshers:
        assert "REFRESH EVERY 1 YEAR" in refresher
        assert " EMPTY\nAS" in refresher
        assert "refresh_retries" in refresher
    history = [s for s in refreshers if "_history\nREFRESH" in s]
    assert len(history) == len(facts.SNAPSHOTS) + 1
    assert all(re.search(r"EVERY 1 YEAR OFFSET \d+ MINUTE DEPENDS", s) for s in history)
    recent = [s for s in refreshers if "_recent\nREFRESH" in s]
    assert len(recent) == len(facts.SNAPSHOTS)
    assert all(re.search(r"EVERY 1 YEAR OFFSET \d+ MINUTE DEPENDS", s) for s in recent)
    sweeps = [s for s in refreshers if f"{database}.sweep_" in s]
    assert len(sweeps) == 4
    assert all(re.search(r"REFRESH EVERY 1 YEAR OFFSET \d+ MINUTE\n", s) for s in sweeps)


def test_install_stops_before_the_live_store_when_a_statement_is_rejected() -> None:
    ran: list[str] = []

    def run(sql: str) -> str:
        ran.append(sql)
        if re.search(r"VIEW introspection_verify_\d+_\d+\.task_diagnostics", sql):
            raise facts.FactsError("Unknown table expression identifier")
        return ""

    with pytest.raises(facts.FactsError):
        facts.install(run)

    assert not [s for s in ran if re.search(r"\bintrospection[.;]", s)]
    assert re.fullmatch(r"DROP DATABASE IF EXISTS introspection_verify_\d+_\d+ SYNC", ran[-1])


def _refresher_settings(refresher: str) -> dict[str, str]:
    clause = refresher.rsplit("SETTINGS ", 1)[1].split(", additional")[0]
    return dict(part.split(" = ", 1) for part in clause.split(", "))


def test_every_fact_view_has_a_snapshot_split_into_replaced_history_and_recent_parts() -> None:
    for snapshot in facts.SNAPSHOTS:
        statements = facts.snapshot_statements(snapshot)
        refreshers = [s for s in statements if s.startswith("CREATE MATERIALIZED VIEW")]

        assert any(
            s.startswith(f"CREATE VIEW introspection.{snapshot.view}_snapshot") for s in statements
        )
        assert len(refreshers) == 2
        for refresher in refreshers:
            assert "APPEND" not in refresher
            assert re.search(r"\nTO introspection\.\w+ EMPTY\nAS SELECT", refresher)
            assert (
                "DEPENDS ON introspection.load_spans, introspection.load_logs,"
                " introspection.load_hook_events"
            ) in refresher
            settings = _refresher_settings(refresher)
            ceiling = int(settings["max_memory_usage"])
            assert ceiling <= 2 * 1024**3
            assert int(settings["max_bytes_before_external_group_by"]) <= ceiling // 2
            assert int(settings["max_bytes_before_external_sort"]) <= ceiling // 2
            assert "grace_hash" in settings["join_algorithm"]
    assert "task_labels" not in {s.view for s in facts.SNAPSHOTS}
    diagnostics = next(s for s in facts.SNAPSHOTS if s.view == "task_diagnostics")
    diag_waits = [s for s in facts.snapshot_statements(diagnostics) if "DEPENDS ON" in s]
    assert "introspection.refresh_task_outcomes_history" in diag_waits[0]
    assert "introspection.refresh_task_outcomes_recent" in diag_waits[1]
    assert "introspection.refresh_task_labels_history" not in diag_waits[0]
    assert "introspection.refresh_task_labels_recent" not in diag_waits[1]
    views = "".join(facts.view_file_statements(name)[0] for name in facts.VIEW_FILES)
    fact_views = set(re.findall(r"CREATE OR REPLACE VIEW introspection\.(\w+)\b", views))
    helpers = {
        "codex_spawn_sessions",
        "delegation_events",
        "delegation_topology",
        "hook_executions",
        "hook_rows",
        "hook_tool_calls",
        "instruction_loads",
        "pipeline_raw_freshness",
        "pipeline_raw_parity",
        "pipeline_raw_sanitization",
        "pipeline_raw_spool",
        "pipeline_raw_unregistered_services",
        "session_buckets",
        "sidecar_judges",
    }
    assert {s.view for s in facts.SNAPSHOTS} == fact_views - helpers


def test_select_logs_scans_agy_user_prompt_and_applies_precision_exclusions() -> None:
    select = facts.render_select("select_logs.sql", "1")
    assert "event = 'agy.user_prompt'" in select
    assert "attributes_string['agy.prompt']" in select
    assert "'agy.prompt'" in select
    assert "'user_prompt'" in select
    # Prefixed-key placeholder exclusion & destination-only CLI Basic-auth loopback exclusion
    assert "extractAll(" in select
    assert "example|dummy|fake|xxxx" in select
    assert "replaceRegexpOne(trimBoth(seg)," in select
    assert "arrayFilter(" in select
    assert "cli_exposure_text" in select
    assert "-[UxKL:]" in select
    assert "--(?:proxy-user|resolve|connect-to|(?:all-|https?-)?proxy|preproxy|socks" in select
    assert "|config|location(?:-trusted)?|next)" in select
    assert "arrayAll(" in select
    assert "localhost|127\\\\.0\\\\.0\\\\.1|\\\\[::1\\\\]" in select


def test_select_spans_tags_omp_and_agy_error_exposures_without_raw_secrets() -> None:
    select = facts.render_select("select_spans.sql", "1")
    assert "'x.exposure_kinds'" in select
    assert "'x.exposure_surface'" in select
    assert "'x.exposure_snippet'" in select
    assert "'[REDACTED_CONTEXT]'" in select
    assert "serviceName IN ('oh-my-pi', 'antigravity-cli')" in select
    assert "'error_output'" in select
    assert "replaceRegexpOne(trimBoth(seg)," in select
    assert "arrayFilter(" in select
    assert "-[UxKL:]" in select
    assert "--(?:proxy-user|resolve|connect-to|(?:all-|https?-)?proxy|preproxy|socks" in select
    assert "|config|location(?:-trusted)?|next)" in select
    assert "arrayAll(" in select
    assert "localhost|127\\\\.0\\\\.0\\\\.1|\\\\[::1\\\\]" in select


def test_safety_events_view_preserves_compromise_for_mixed_and_sensitive_targets() -> None:
    view = _view_sql("004_safety.sql", "safety_events")
    tier_idx = view.index("AS exposure_tier")
    tier_expr = view[view.rindex("toLowCardinality(if(", 0, tier_idx) : tier_idx]
    # Sensitive targets (.env, .ssh, private keys, credential files) must never downgrade
    assert "NOT arrayExists(" in tier_expr
    assert ".env" in tier_expr
    assert ".ssh" in tier_expr
    # Target-based fixture downgrade requires EVERY non-empty target to be a fixture/test path
    assert "arrayAll(" in tier_expr
    assert "empty(arrayFilter(t -> trimBoth(t) != '', targets))" in tier_expr


def test_safety_events_rule_id_extraction_validates_short_tokens_and_rejects_payloads() -> None:
    from agent_introspection.facts import schema as facts_schema

    view = _view_sql("004_safety.sql", "safety_events")
    assert "policy_span_rules AS (" in view
    assert "coalesce(psr.rule_id, '') AS rule_id" in view
    assert "AS exposure_tier,\n    call_id,\n    rule_id\nFROM attributed" in view
    assert "pi.gen_ai.tool.rule_id" in view
    assert "pi.gen_ai.tool.policy_id" in view
    assert "attrs_string['guard_rule']" in view
    assert "attrs_string['hook_name']" in view

    token_re = re.compile(facts_schema.RULE_ID_TOKEN_PATTERN)
    bracket_re = re.compile(facts_schema._RULE_ID_BRACKET_PATTERN)
    keyed_re = re.compile(facts_schema._RULE_ID_KEYED_PATTERN)
    source_re = re.compile(facts_schema._RULE_ID_SOURCE_PATTERN)
    reject_re = re.compile(facts_schema._RULE_ID_REJECT_PREFIX_PATTERN)

    def simulate_rule_id(attrs: dict[str, str], status_message: str = "") -> str:
        direct = [
            attrs.get(k, "")
            for k in (
                "rule_id",
                "rule.id",
                "policy_id",
                "policy.id",
                "guard_rule",
                "guard_rule_id",
                "hook_name",
                "hook.name",
                "pi.gen_ai.tool.rule_id",
                "pi.gen_ai.tool.policy_id",
                "pi.gen_ai.tool.guard_rule",
            )
        ]
        src_match = source_re.search(attrs.get("source", ""))
        direct.append(src_match.group(1) if src_match else "")
        reason = " ".join(
            attrs.get(k, "")
            for k in (
                "pi.gen_ai.tool.block_reason",
                "reason",
                "block_reason",
                "decision_reason",
                "error.message",
            )
        )
        if status_message:
            reason = f"{reason} {status_message}"
        candidates = [
            *(c.strip() for c in direct),
            *bracket_re.findall(reason),
            *keyed_re.findall(reason),
        ]
        return next(
            (
                c
                for c in candidates
                if token_re.match(c)
                and not c.lower().startswith("redacted")
                and not reject_re.search(c)
            ),
            "",
        )

    assert simulate_rule_id({"rule_id": "rails.no_force_push"}) == "rails.no_force_push"
    assert simulate_rule_id({"policy_id": "sandbox/no-net"}) == "sandbox/no-net"
    assert simulate_rule_id({"guard_rule": "deny-rm-rf"}) == "deny-rm-rf"
    assert simulate_rule_id({"hook_name": "pre-tool-guard"}) == "pre-tool-guard"
    assert simulate_rule_id({"source": "hook:agent-rails-guard"}) == "agent-rails-guard"
    assert simulate_rule_id({"reason": "[R-01] blocked command"}) == "R-01"
    assert simulate_rule_id({"block_reason": "blocked by rule: git.no_skip_hooks"}) == (
        "git.no_skip_hooks"
    )
    assert simulate_rule_id({"reason": "[REDACTED] [R-02] denied"}) == "R-02"
    assert simulate_rule_id({"reason": "[REDACTED] blocked by policy=no-prod-db"}) == "no-prod-db"
    assert simulate_rule_id({}, status_message="[OMP-GUARD-1] policy blocked") == "OMP-GUARD-1"
    # Strictly rejects raw payloads, oversized strings, placeholders, and secret prefixes
    assert simulate_rule_id({"rule_id": "raw payload with spaces"}) == ""
    assert simulate_rule_id({"rule_id": "a" * 65}) == ""
    assert simulate_rule_id({"rule_id": "REDACTED"}) == ""
    assert simulate_rule_id({"reason": "[REDACTED]"}) == ""
    assert simulate_rule_id({"rule_id": "sk-proj-CanarySecret123456"}) == ""
    assert simulate_rule_id({"rule_id": "ghp_CanaryToken1234567890"}) == ""


_GENERIC_SHELL_ERR_RE = re.compile(
    r"(?i)^(?:shellerror|telemetrysafeerror)"
    r"(?::\s*(?:command failed|exited|exit code|process exited)[^\n]*)?$"
)
_RG_FATAL_ERR_RE = re.compile(
    r"(?i)(permission denied|not permitted|no such file|enoent|invalid regex|"
    r"regex parse error|unclosed|unrecognized|unknown flag|unknown option)"
)
_BUILD_HEADS = frozenset({
    "tsc",
    "vite",
    "webpack",
    "esbuild",
    "rollup",
    "tsup",
    "parcel",
    "gcc",
    "g++",
    "clang",
    "clang++",
    "rustc",
    "javac",
    "cmake",
    "ninja",
    "bazel",
    "blaze",
    "alembic",
})
_BUILD_SUB_HEADS = frozenset({
    "cargo",
    "go",
    "dotnet",
    "swift",
    "docker",
    "bun",
    "npm",
    "pnpm",
    "yarn",
    "make",
    "just",
    "mvn",
    "mvnw",
    "gradle",
    "gradlew",
})
_VERIFY_HEADS = frozenset({
    "pytest",
    "py.test",
    "unittest",
    "vitest",
    "jest",
    "mocha",
    "ava",
    "tap",
    "rspec",
    "phpunit",
    "playwright",
    "cypress",
    "ruff",
    "eslint",
    "oxlint",
    "prettier",
    "black",
    "isort",
    "flake8",
    "pylint",
    "shellcheck",
    "stylelint",
    "gofmt",
    "dprint",
    "biome",
    "mypy",
    "pyright",
    "basedpyright",
    "flow",
    "pre-commit",
    "lefthook",
    "husky",
})
_VERIFY_SUB_HEADS = frozenset({
    "bun",
    "cargo",
    "go",
    "dotnet",
    "swift",
    "mix",
    "npm",
    "pnpm",
    "yarn",
    "make",
    "just",
    "uv",
})
_VERIFY_SUBS = frozenset({
    "test",
    "tests",
    "unit",
    "lint",
    "fmt",
    "format",
    "clippy",
    "vet",
    "check",
    "typecheck",
    "types",
    "ci",
    "verify",
    "validate",
    "qa",
    "e2e",
    "smoke",
})


def _extract_error_branch_re(err_block: str, after_cat: str, before_cat: str) -> re.Pattern[str]:
    seg = err_block.split(f"'{after_cat}'", 1)[1] if after_cat else err_block
    seg = seg.split(f"'{before_cat}'", 1)[0]
    raw = seg.split("match(failure_signature, '", 1)[1].split("'", 1)[0]
    return re.compile(raw.replace("\\\\", "\\"))


def _eval_tool_error_category(
    err_block: str,
    *,
    sig: str,
    command_head: str = "",
    command_sub: str = "",
    exit_code: int | None = 1,
) -> str:
    ec = -1 if exit_code is None else exit_code
    head, sub = command_head.lower(), command_sub.lower()
    is_generic = sig == "" or bool(_GENERIC_SHELL_ERR_RE.search(sig))
    checks: tuple[tuple[str, bool], ...] = (
        (
            "permission_sandbox",
            ec == 126
            or bool(_extract_error_branch_re(err_block, "", "permission_sandbox").search(sig)),
        ),
        (
            "timeout_oom",
            ec in (124, 137)
            or bool(_extract_error_branch_re(err_block, "mcp_or_web", "timeout_oom").search(sig)),
        ),
        (
            "build_compile",
            bool(_extract_error_branch_re(err_block, "timeout_oom", "build_compile").search(sig))
            or (
                is_generic
                and (
                    head in _BUILD_HEADS
                    or (
                        head in _BUILD_SUB_HEADS
                        and sub in {"build", "compile", "assemble", "package"}
                    )
                )
            ),
        ),
        (
            "path_not_found",
            bool(
                _extract_error_branch_re(err_block, "build_compile", "path_not_found").search(sig)
            ),
        ),
        (
            "env_missing",
            ec == 127
            or bool(
                _extract_error_branch_re(err_block, "path_not_found", "env_missing").search(sig)
            ),
        ),
        (
            "test_or_lint",
            is_generic
            and (head in _VERIFY_HEADS or (head in _VERIFY_SUB_HEADS and sub in _VERIFY_SUBS)),
        ),
        (
            "runtime_or_syntax",
            bool(
                _extract_error_branch_re(err_block, "test_or_lint", "runtime_or_syntax").search(sig)
            ),
        ),
        (
            "cli_usage",
            bool(_extract_error_branch_re(err_block, "runtime_or_syntax", "cli_usage").search(sig))
            or (
                head in {"rg", "grep", "egrep", "fgrep", "ripgrep"}
                and (ec == 1 or (exit_code is None and is_generic))
                and not _RG_FATAL_ERR_RE.search(sig)
            ),
        ),
    )
    return next((name for name, matched in checks if matched), "other_error")


def test_tool_calls_error_category_reclassifies_rg_exit1_and_generic_shell_errors() -> None:
    view = _view_sql("003_views.sql", "tool_calls")
    err_block = view.split("AS error_category")[0].rsplit("multiIf(", 1)[1]

    for cat in (
        "test_or_lint",
        "build_compile",
        "edit_mismatch",
        "permission_sandbox",
        "env_missing",
        "path_not_found",
        "timeout_oom",
        "mcp_or_web",
        "runtime_or_syntax",
        "cli_usage",
        "other_error",
    ):
        assert f"'{cat}'" in err_block

    assert "lowerUTF8(command_head) IN ('rg', 'grep', 'egrep', 'fgrep', 'ripgrep')" in err_block
    assert "coalesce(exit_code, -1) = 1" in err_block
    assert "shellerror|telemetrysafeerror" in err_block

    cases: tuple[tuple[dict[str, Any], str], ...] = (
        ({"sig": "", "command_head": "rg", "exit_code": 1}, "cli_usage"),
        ({"sig": "", "command_head": "grep", "exit_code": 1}, "cli_usage"),
        ({"sig": "ShellError", "command_head": "rg", "exit_code": None}, "cli_usage"),
        ({"sig": "TelemetrySafeError", "command_head": "grep", "exit_code": None}, "cli_usage"),
        (
            {"sig": "rg: /root/x: Permission denied", "command_head": "rg", "exit_code": 2},
            "permission_sandbox",
        ),
        (
            {
                "sig": "rg: missing/: No such file or directory",
                "command_head": "rg",
                "exit_code": 2,
            },
            "path_not_found",
        ),
        (
            {"sig": "regex parse error: invalid regex", "command_head": "rg", "exit_code": 1},
            "other_error",
        ),
        ({"sig": "ShellError", "command_head": "pytest", "exit_code": None}, "test_or_lint"),
        ({"sig": "TelemetrySafeError", "command_head": "ruff", "exit_code": None}, "test_or_lint"),
        (
            {
                "sig": "ShellError: Command failed with exit code N",
                "command_head": "cargo",
                "command_sub": "test",
                "exit_code": None,
            },
            "test_or_lint",
        ),
        ({"sig": "ShellError", "command_head": "tsc", "exit_code": None}, "build_compile"),
        (
            {
                "sig": "TelemetrySafeError",
                "command_head": "cargo",
                "command_sub": "build",
                "exit_code": None,
            },
            "build_compile",
        ),
        (
            {
                "sig": "ShellError",
                "command_head": "docker",
                "command_sub": "build",
                "exit_code": None,
            },
            "build_compile",
        ),
        ({"sig": "ShellError", "command_head": "git", "exit_code": None}, "other_error"),
    )
    for kwargs, expected in cases:
        assert _eval_tool_error_category(err_block, **kwargs) == expected, kwargs


def test_select_logs_and_spans_filter_kv_secret_placeholders_and_keep_quoted_passphrases() -> None:
    for template in ("select_logs.sql", "select_spans.sql"):
        select = facts.render_select(template, "1")
        assert "extractAll(raw_exposure_text," in select
        assert "splitByRegexp(" in select
        assert "NOT match(pair.1[i]," in select
        assert "arrayAll(m -> m.3 = 1, valid)" in select
        assert "arrayFirst(m -> m.3 = 0, valid)" in select
        assert "changeme" in select
        assert "os\\\\.environ" in select
        assert '"[^"\\\\s]{8,}"' in select
        assert "scan_prefixed_key" in select
        assert "scan_kv_secret" in select
        assert "scan_cli_basic_auth" in select
        assert "proxy-user|resolve|connect-to" in select
        assert "cert|key|interface|unix-socket" in select
        assert "AS exposure_meta" in select
        assert "'x.exposure_fixture_kinds'" in select


def test_pipeline_raw_views_use_sql_security_definer_and_return_aggregates_only() -> None:
    views_sql = facts.view_file_statements("003_views.sql")[0]
    stmts = {
        match.group(1): stmt
        for stmt in facts.split_statements(views_sql)
        if (match := re.search(r"CREATE OR REPLACE VIEW introspection\.(\w+)\b", stmt))
    }
    for name in (
        "pipeline_raw_freshness",
        "pipeline_raw_parity",
        "pipeline_raw_sanitization",
        "pipeline_raw_spool",
        "pipeline_raw_unregistered_services",
    ):
        assert name in stmts
        sql = stmts[name]
        assert "DEFINER = CURRENT_USER" in sql
        assert "SQL SECURITY DEFINER" in sql
        # None of the aggregate views may select raw body or attributes maps directly out
        select_head = sql.rsplit("SELECT", 1)[-1].split("FROM", 1)[0]
        assert "attributes_string" not in select_head
        assert "body AS" not in select_head

    freshness = stmts["pipeline_raw_freshness"]
    assert "'agent_introspection.hook_event'" in freshness
    for allowed in (
        "codex.sse_event",
        "codex.tool_result",
        "codex.startup_phase",
        "api_request",
        "mcp_server_connection",
        "omp.user_prompt",
        "agy.user_prompt",
    ):
        assert f"'{allowed}'" in freshness
    assert "'codex.api_request'" not in freshness

    spool = stmts["pipeline_raw_spool"]
    assert "toLowCardinality(if(age_seconds > 300, 'unknown', 'reporting')) AS state" in spool
    assert "AS hooks_sent" in spool
    assert "AS hooks_received" in spool
    assert "AS hooks_loaded" in spool

    sanit = stmts["pipeline_raw_sanitization"]
    assert "has(JSONExtractKeys(body, 'attrs'), 'prompt_text')" in sanit
    assert "JSONExtractString(body, 'event_type') = 'turn'" in sanit
    assert "JSONExtractString(body, 'phase') = 'start'" in sanit


def test_compare_rebuilds_sources_first_and_fails_on_any_mismatch() -> None:
    ran: list[str] = []

    def run(sql: str) -> str:
        ran.append(sql)
        if "FORMAT JSONEachRow" not in sql:
            return ""
        held = "2" if "introspection.tool_calls_snapshot" in sql else "1"
        return (
            f'{{"side":"snapshot","rows":"5","hash":"{held}"}}\n'
            '{"side":"view","rows":"5","hash":"1"}\n'
        )

    result = facts.compare(run)

    assert result["passed"] is False
    assert [v for v, r in result["snapshots"].items() if not r["match"]] == ["tool_calls"]
    refreshed = [s for s in ran if s.startswith("SYSTEM REFRESH VIEW")]
    assert refreshed.index("SYSTEM REFRESH VIEW introspection.refresh_task_outcomes_recent") < (
        refreshed.index("SYSTEM REFRESH VIEW introspection.refresh_task_diagnostics_recent")
    )


def test_backfill_windows_cover_the_range_exactly() -> None:
    start = datetime(2026, 9, 1, tzinfo=UTC)
    end = datetime(2026, 9, 3, 12, 30, tzinfo=UTC)

    windows = facts.backfill_windows(start, end)

    assert windows[0][0] == start
    assert windows[-1][1] == end
    assert all(a[1] == b[0] for a, b in itertools.pairwise(windows))
    assert all(lo < hi and hi - lo <= facts.BACKFILL_WINDOW for lo, hi in windows)
    assert len(windows) == 11


def test_backfill_statements_are_memory_bounded_inserts() -> None:
    ran: list[str] = []

    def run(sql: str) -> str:
        ran.append(sql)
        return "0\n" if sql.startswith("SELECT count()") else ""

    facts.backfill(run, days=0, now=datetime(2026, 9, 1, 13, tzinfo=UTC))

    statements = [sql for sql in ran if sql.startswith("INSERT INTO introspection.logs\n")]

    assert len(statements) == 3
    assert "'2026-09-01 00:00:00'" in statements[0]
    assert "'2026-09-01 13:00:00'" in statements[-1]
    for statement in statements:
        assert statement.startswith("INSERT INTO introspection.logs")
        assert statement.count("SETTINGS") == 1
        assert statement.rstrip().endswith(f"SETTINGS {facts.LOAD_SETTINGS}")
        assert "max_memory_usage = 1610612736" in statement
        assert "max_threads = 2" in statement


def test_backfill_failure_names_the_target_and_window() -> None:
    def run(sql: str) -> str:
        if "INSERT INTO introspection.logs" in sql:
            raise facts.FactsError("Code: 241")
        return "0\n" if sql.startswith("SELECT count()") else ""

    with pytest.raises(facts.FactsError, match=r"backfill of logs failed for window 2026-09-27"):
        facts.backfill(run, days=1, now=datetime(2026, 9, 28, 6, tzinfo=UTC))


def test_backfill_reports_final_row_counts() -> None:
    executed: list[str] = []

    def run(sql: str) -> str:
        executed.append(sql)
        return "7\n" if sql.startswith("SELECT count()") else ""

    lines: list[str] = []
    result = facts.backfill(
        run, days=1, now=datetime(2026, 9, 28, 6, tzinfo=UTC), progress=lines.append
    )

    assert result["rows"] == {"spans": 7, "logs": 7, "hook_events": 7, "canonical_events": 7}
    assert lines[:3] == [
        "facts backfill: spans (table 1 of 4): 20%",
        "facts backfill: spans (table 1 of 4): 40%",
        "facts backfill: spans (table 1 of 4): 60%",
    ]
    assert lines[-1] == "facts backfill: canonical_events (table 4 of 4): 100%"
    assert len(lines) == 4 * 5
    assert result["start"] == "2026-09-27T00:00:00+00:00"
    assert sum(sql.startswith("INSERT INTO") for sql in executed) == 4 * 5
    inserted = {sql.split("\n")[0] for sql in executed if sql.startswith("INSERT INTO")}
    assert inserted == {
        f"INSERT INTO introspection.{t}"
        for t in ("spans", "logs", "hook_events", "canonical_events")
    }


_ATTRIBUTE_FILTER = re.compile(
    r"mapFilter\(\s*\(\s*(?P<key>\w+)\s*,\s*\w+\s*\)\s*->\s*(?P<subject>\w+)\s+"
    r"(?P<negated>NOT\s+)?IN\s*\((?P<keys>[^()]*)\)"
    r"(?:\s+AND\s+NOT\s+endsWith\(\s*(?P<suffix_subject>\w+)\s*,\s*'(?P<suffix>[^']+)'\s*\))?"
    r"\s*,\s*(?P<source>attributes_string|mapApply\(.*?'\^(?P<old>[^']+)',\s*'(?P<new>[^']+)'\),"
    r"\s*v\)\s*,\s*attributes_string\))\s*\)",
    re.DOTALL,
)


def _filter_attributes(select: str, attributes: dict[str, str]) -> dict[str, str]:
    (match,) = _ATTRIBUTE_FILTER.finditer(select)
    assert match["subject"] == match["key"], "predicate must test the attribute key"
    assert match["suffix_subject"] in (None, match["key"]), "suffix must test the attribute key"
    listed = re.findall(r"'([^']*)'", match["keys"])
    assert re.fullmatch(r"[\s,]*", re.sub(r"'[^']*'", "", match["keys"])), "keys must be literals"
    if match["old"] is not None:
        old = match["old"].replace("\\\\", "\\").replace("\\.", ".")
        attributes = {
            (match["new"] + k[len(old) :] if k.startswith(old) else k): v
            for k, v in attributes.items()
        }
    keep_listed = match["negated"] is None
    return {
        k: v
        for k, v in attributes.items()
        if (k in listed) == keep_listed and not (match["suffix"] and k.endswith(match["suffix"]))
    }


_HARMLESS = {"gen_ai.tool.name": "bash", "session.id": "s1", "model": "m", "event.name": "e"}


@pytest.mark.parametrize(
    ("template", "sensitive"),
    [
        (
            "select_logs.sql",
            [
                "prompt",
                "arguments",
                "output",
                "content",
                "user.email",
                "user.account_id",
                "body",
                "prompt_text",
                "response",
                "sessionFile",
                "rolloutPath",
                "path",
                "cwd",
                "error",
                "errorMessage",
                "text",
                "access",
                "refresh",
                "access_token",
                "refresh_token",
                "id_token",
                "authorization",
                "api_key",
                "secret",
                "password",
            ],
        ),
        (
            "select_spans.sql",
            [
                "user_prompt",
                "prompt",
                "gen_ai.tool.description",
                "pi.gen_ai.tool.call.intent",
                "omp.gen_ai.tool.call.intent",
                "user.email",
                "user.id",
                "organization.id",
                "server.address",
                "dockerfile",
                "context",
                "access",
                "refresh",
                "access_token",
                "refresh_token",
                "id_token",
                "authorization",
                "api_key",
                "secret",
                "password",
                "exception.stacktrace",
            ],
        ),
    ],
)
def test_projection_drops_raw_text_and_identity_attributes_and_keeps_the_rest(
    template: str, sensitive: list[str]
) -> None:
    select = facts.render_select(template, "1")
    attributes = {**_HARMLESS, **dict.fromkeys(sensitive, "secret")}

    assert _filter_attributes(select, attributes) == _HARMLESS


def test_span_projection_normalizes_status() -> None:
    select = facts.render_select("select_spans.sql", "1")
    normalising = select.split("AS status_normalised")[0]
    assert "'~\\\\1'" in normalising
    assert "'N'" in normalising


def test_span_projection_keeps_only_the_codex_spans_the_facts_use() -> None:
    select = facts.render_select("select_spans.sql", "1")
    allowlist_match = re.search(
        r"serviceName NOT LIKE 'codex%'(.*?)AND \(1\)", select, flags=re.DOTALL
    )
    assert allowlist_match is not None
    allowlist = allowlist_match.group(1)
    views = facts.view_file_statements("003_views.sql")[0]

    for name in (
        "session_task.turn",
        "run_sampling_request",
        "try_run_sampling_request",
        "receiving_stream",
        "handle_responses",
        "turn/interrupt",
        "turn/steer",
    ):
        assert f"'{name}'" in allowlist
        assert f"'{name}'" in views


def test_model_calls_codex_duration_is_non_negative_and_preserves_response_cardinality() -> None:
    view = _view_sql("003_views.sql", "model_calls")

    assert "name = 'receiving_stream'" in view
    assert "name = 'try_run_sampling_request'" in view
    assert "name = 'handle_responses'" in view
    assert "greatest(0.0, (u.usage_end_ns -" in view
    assert "codex_trace_sessions AS (" in view
    assert "ASOF LEFT JOIN codex_span_calls_by_trace AS tb" in view
    assert "tb.trace_id = r.trace_id" in view
    assert "ASOF LEFT JOIN codex_span_calls_by_session AS sb" in view
    assert "sb.session_id = r.session_id" in view
    assert "ASOF LEFT JOIN codex_span_calls_by_session AS sa" in view
    assert "r.session_id != ''" in view
    assert "<= 3000000000" in view
    assert "raw_ttft_seconds < duration_seconds" in view
    assert "FROM codex_responses AS r" in view


def test_codex_commands_come_from_cmd_or_nested_exec_code_and_bypass_scans_all_arguments() -> None:
    select = facts.render_select("select_logs.sql", "1")

    command_match = re.search(r"AS json_cmd,(.*?)AS cmd,", select, flags=re.DOTALL)
    assert command_match is not None
    command = command_match.group(1)
    assert "json_cmd != ''" in command
    assert re.search(r"extract\(args,.*cmd", command, flags=re.DOTALL)
    assert re.search(r"'x\.gate_bypass',\s*toString\(\s*if\(", select)
    targets_match = re.search(r"AS command_paths,(.*?)AS targets,", select, flags=re.DOTALL)
    assert targets_match is not None
    targets = targets_match.group(1)
    assert "command_paths" in targets
    assert "'~\\\\1'" in targets


@pytest.mark.parametrize(
    ("args", "bypass"),
    [
        ('{"cmd":"HUSKY=0 git commit -m x"}', True),
        ('{"cmd":"SKIP=lint git commit"}', True),
        ('["bash","-lc","HUSKY=0 git push"]', True),
        ('{"cmd":"git commit --no-verify"}', True),
        ('{"cmd":"env FOO=1 HUSKY=0 git commit"}', True),
        ('{"cmd":"echo NOHUSKY=0"}', False),
        ('{"cmd":"git commit -m x"}', False),
        ('{"cmd":"grep --no-verify hooks.py"}', False),
        ('{"file_path":"hooks.py","new_string":"git commit --no-verify"}', False),
    ],
)
def test_gate_bypass_matches_leading_environment_assignments(args: str, bypass: bool) -> None:
    select = facts.render_select("select_logs.sql", "1")
    match = re.search(
        r"'x\.gate_bypass',\s*toString\(\s*if\(.*?AND match\(seg,\s*'(\([^']+)'\)",
        select,
        flags=re.DOTALL,
    )
    assert match is not None
    pattern = match.group(1).replace("\\\\", "\\").replace("\\x27", "'")
    cmd_text = args
    if args.startswith("{"):
        parsed = json.loads(args)
        cmd_text = parsed.get("cmd", "") if isinstance(parsed, dict) else ""

    assert bool(cmd_text and re.search(pattern, cmd_text)) is bypass


def test_failure_signature_never_falls_back_to_an_arbitrary_output_line() -> None:
    select = facts.render_select("select_logs.sql", "1")

    assert "output_lines[1]" not in select
    signature_match = re.search(r"'x\.failure_signature',\s*if\((.*?)'x\.", select, flags=re.DOTALL)
    assert signature_match is not None
    assert "error_window" in signature_match.group(1)
    error_line_match = re.search(
        r"arrayFirst\((?:(?!arrayFirst\().)*?\)\s+AS error_line\b", select, flags=re.DOTALL
    )
    assert error_line_match is not None
    assert "(?i)(error|fail" in error_line_match.group(0)


def test_span_status_never_falls_back_to_an_arbitrary_line() -> None:
    select = facts.render_select("select_spans.sql", "1")

    assert "status_lines[1]" not in select
    status_line_match = re.search(
        r"arrayFirst\((?:(?!arrayFirst\().)*?\)\s+AS status_line\b", select, flags=re.DOTALL
    )
    assert status_line_match is not None
    assert "(?i)(error|fail" in status_line_match.group(0)


def test_span_sweep_keys_on_end_time_so_long_spans_are_loaded() -> None:
    sweep = next(loader for loader in facts.LOADERS if loader.name == "sweep_spans")

    assert "timestamp + toIntervalNanosecond(duration_nano) > now() - INTERVAL 3 DAY" in (
        sweep.window
    )
    assert "timestamp > now() - INTERVAL 3 DAY" not in sweep.window


@pytest.mark.parametrize(
    ("select_file", "line", "window", "normalised"),
    [
        ("select_spans.sql", "status_line", "status_window", "status_normalised"),
        ("select_logs.sql", "error_line", "error_window", "error_normalised"),
    ],
)
def test_capped_text_starts_at_the_keyword_when_it_lies_past_the_cap(
    select_file: str, line: str, window: str, normalised: str
) -> None:
    select = facts.render_select(select_file, "1")

    window_match = re.search(rf"if\((?:(?!if\().)*?\)\s+AS {window}\b", select, flags=re.DOTALL)
    assert window_match is not None
    chosen = window_match.group(0)
    assert f"match(substringUTF8({line}, 1, 80), '(?i)(error|fail" in chosen
    assert f"extract({line}, '(?i)((error|fail" in chosen
    assert ".*)')" in chosen
    assert "160" not in select
    between = re.search(rf"AS {window}\b(.*?)AS {normalised}\b", select, flags=re.DOTALL)
    assert between is not None
    assert f"{window}," in between.group(1)


def test_span_projection_stores_a_hash_of_the_uncapped_normalized_line() -> None:
    select = facts.render_select("select_spans.sql", "1")

    assert "'x.status_hash', lower(substring(hex(SHA256(status_normalised)), 1, 16))" in select
    assert "status_normalised = ''" in select


def test_log_projection_stores_a_hash_of_the_uncapped_normalized_line() -> None:
    select = facts.render_select("select_logs.sql", "1")

    signature_match = re.search(
        r"'x\.failure_signature',\s*if\((.*?)'x\.failure_signature_hash'", select, flags=re.DOTALL
    )
    assert signature_match is not None
    assert re.search(r"AS error_normalised,\s+1,\s+80\s*\)", signature_match.group(1))
    digest_match = re.search(
        r"'x\.failure_signature_hash',\s*if\((.*?),\s*''\s*\)", select, flags=re.DOTALL
    )
    assert digest_match is not None
    digest_section = digest_match.group(1)
    assert "failed AND error_normalised != ''" in digest_section
    assert "lower(substring(hex(SHA256(error_normalised)), 1, 16))" in digest_section


def test_tool_calls_view_keeps_policy_blocked_calls_out_of_failures_and_signatures() -> None:
    view = _view_sql("003_views.sql", "tool_calls")

    outcome_match = re.search(
        r"attrs_string\['pi\.gen_ai\.tool\.status'\] = 'ok'(.*?)'unknown'", view, flags=re.DOTALL
    )
    assert outcome_match is not None
    outcome = outcome_match.group(1)
    assert outcome.index("= 'blocked', 'policy_blocked'") < outcome.index("has_error, 'failed'")
    assert view.count("attrs_string['pi.gen_ai.tool.status'] != 'blocked'") == 2


def test_tool_calls_view_unifies_old_and_new_signature_rows_for_every_source() -> None:
    view = _view_sql("003_views.sql", "tool_calls")

    assert view.count("AS stored_signature") == 1
    assert view.count("AS stored_hash") == 1
    for stored in (
        "attrs_string['x.failure_signature_hash']",
        "attrs_string['x.status_hash']",
        "hf.hf_signature_hash",
    ):
        assert stored in view
    assert "substringUTF8(windowed_signature, 1, 80) AS failure_signature" in view
    assert "length(stored_signature) < 160" in view
    assert (
        "* EXCEPT (stored_signature, stored_hash, windowed_signature,"
        " gate_bypass, verification_kinds)" in view
    )


def test_split_statements_ignores_semicolons_in_literals_identifiers_and_comments() -> None:
    sql = (
        "-- header; with a semicolon\n"
        "CREATE TABLE t (a String) ENGINE = Memory;\n"
        "SELECT 'a;b', 'it''s;', 'esc\\';', `x;y`, \"z;w\" /* c; */ FROM t;\n"
        "-- trailing comment only;\n"
    )

    assert facts.split_statements(sql) == [
        "-- header; with a semicolon\nCREATE TABLE t (a String) ENGINE = Memory",
        "SELECT 'a;b', 'it''s;', 'esc\\';', `x;y`, \"z;w\" /* c; */ FROM t",
    ]


def test_split_statements_matches_the_statement_count_of_every_install_file() -> None:
    statements = facts.install_statements()
    registry_ddl = next(
        s for s in statements if "CREATE OR REPLACE TABLE introspection.signal_support" in s
    )
    sql_files = [
        statements[0],
        registry_ddl,
        *(facts.view_file_statements(name)[0] for name in facts.VIEW_FILES),
    ]
    for text in sql_files:
        heads = re.findall(r"^(?:CREATE|DROP|INSERT|ALTER)\b", text, flags=re.MULTILINE)
        assert len(facts.split_statements(text)) == len(heads)
    whole_files = set(sql_files)
    for statement in statements:
        if statement not in whole_files:
            assert facts.split_statements(statement) == [statement.strip()]


def _http_config(password_env: str | None = "CH_PASSWORD") -> AppConfig:
    signoz: dict[str, str] = {"clickhouse_url": "http://localhost:8123", "clickhouse_user": "facts"}
    if password_env is not None:
        signoz["clickhouse_password_env"] = password_env
    return parse_config({"signoz": signoz})


def test_http_runner_sends_one_statement_per_request_with_basic_auth(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    requests: list[Any] = []

    def fake_urlopen(request: Any, timeout: float) -> CannedResponse:
        requests.append((request, timeout))
        return CannedResponse(b"1\n")

    monkeypatch.setenv("CH_PASSWORD", "s3cret")
    access = facts.ClickHouseAccess(urlopen=fake_urlopen)

    assert facts.http_runner(_http_config(), access)("SELECT 1;\nSELECT ';';") == "1\n1\n"
    assert [request.data for request, _ in requests] == [b"SELECT 1", b"SELECT ';'"]
    request, timeout = requests[0]
    assert request.full_url == "http://localhost:8123/?wait_end_of_query=1"
    expected = base64.b64encode(b"facts:s3cret").decode()
    assert request.get_header("Authorization") == f"Basic {expected}"
    assert timeout == pytest.approx(600.0)

    assert facts.runner(_http_config(), access)("SELECT 2") == "1\n"
    assert facts.runner(AppConfig(), access)("SELECT 3") == "1\n"
    assert [request.data for request, _ in requests[2:]] == [b"SELECT 2", b"SELECT 3"]
    assert requests[2][0].get_header("Authorization") == f"Basic {expected}"
    assert requests[3][0].full_url == "http://127.0.0.1:8123/?wait_end_of_query=1"


def test_http_runner_surfaces_the_exception_line_and_never_the_password(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    body = io.BytesIO(b"Code: 497. DB::Exception: facts: Not enough privileges\ntrace")

    def failing(request: Any, timeout: float) -> CannedResponse:
        raise urllib.error.HTTPError(request.full_url, 403, "Forbidden", Message(), body)

    access = facts.ClickHouseAccess(urlopen=failing)
    monkeypatch.setenv("CH_PASSWORD", "s3cret")

    with pytest.raises(FactsError, match="Code: 497") as raised:
        facts.http_runner(_http_config(), access)("SELECT 1")
    assert "s3cret" not in str(raised.value)
    assert body.closed

    monkeypatch.delenv("CH_PASSWORD")
    with pytest.raises(ConfigurationError, match="CH_PASSWORD") as missing:
        facts.http_runner(_http_config(), access)
    assert "s3cret" not in str(missing.value)


@pytest.mark.parametrize("template", ["select_logs.sql", "select_spans.sql"])
def test_projection_redacts_credentials_before_normalizing_diagnostics(template: str) -> None:
    select = facts.render_select(template, "1")

    def sql_literal(text: str) -> str:
        return "'" + text.replace("\\", "\\\\").replace("'", "''") + "'"

    position = -1
    for pattern, repl in redact.SQL_DIAGNOSTIC_REDACTIONS:
        found = select.find(sql_literal(pattern), position + 1)
        assert found > position, pattern
        assert sql_literal(repl) in select[found:]
        position = found
    win_pos = select.find(sql_literal(redact.SQL_HOME_WINDOWS_PATTERN), position)
    assert win_pos > position
    assert select.find(sql_literal(redact.SQL_HOME_POSIX_PATTERN), win_pos) > win_pos


def test_select_logs_allowlists_routed_events_redacts_workdir_and_flags_truncation() -> None:
    select = facts.render_select("select_logs.sql", "1")
    allowlist_match = re.search(r"AND event IN \((.*?)\)", select, flags=re.DOTALL)
    assert allowlist_match is not None
    allowed = set(re.findall(r"'([^']*)'", allowlist_match.group(1)))
    assert {
        "codex.sse_event",
        "codex.tool_result",
        "codex.tool_decision",
        "codex.sandbox_outcome",
        "codex.agent_communication",
        "codex.user_prompt",
        "codex.skill_invocation",
        "codex.turn_ttft",
        "codex.startup_phase",
        "api_request",
        "tool_result",
        "tool_decision",
        "api_error",
        "api_retries_exhausted",
        "user_prompt",
        "compaction",
        "skill_activated",
        "plugin_loaded",
        "hook_execution_start",
        "hook_execution_complete",
        "hook_registered",
        "mcp_server_connection",
        "internal_error",
        "omp.user_prompt",
        "agy.user_prompt",
    } <= allowed
    assert "resources_string['host.name']" in select
    assert "'x.host_name'" in select
    for excluded in (
        "",
        "api_request_body",
        "api_response_body",
        "assistant_response",
        "codex.agent_response",
        "codex.guardian_probe_comparison",
    ):
        assert excluded not in allowed

    workdir_match = re.search(
        r"'x\.workdir',\s*replaceRegexpAll\(\s*replaceRegexpAll\(\s*"
        r"JSONExtractString\(args,\s*'workdir'\),\s*'((?:[^']|'')+)',\s*'~'\s*\),\s*"
        r"'((?:[^']|'')+)'",
        select,
        flags=re.DOTALL,
    )
    assert workdir_match is not None
    win_pattern = workdir_match.group(1).replace("\\\\", "\\").replace("''", "'")
    posix_pattern = workdir_match.group(2).replace("\\\\", "\\").replace("''", "'")
    assert not posix_pattern.startswith("^")
    for raw, expected in (
        ("/Users/alice/repo", "~/repo"),
        ("/private/Users/alice/repo", "~/repo"),
        ("/home/bob/work", "~/work"),
        ("prefix /Users/alice/repo", "prefix ~/repo"),
        ("/root/app", "~/app"),
        (r"C:\Users\alice\repo", r"~\repo"),
    ):
        scrubbed = re.sub(win_pattern, "~", raw)
        assert re.sub(posix_pattern, lambda m: "~" + (m.group(1) or ""), scrubbed) == expected

    for key in ("'email'", "'extensionPath'", "'err'"):
        assert key in select
    assert "'x.output_truncated', toFloat64(length(out) >= 2086)" in select


def test_select_spans_redacts_cwd_and_excludes_buildkit_strays() -> None:
    select = facts.render_select("select_spans.sql", "1")
    attrs_match = re.search(
        r"k = 'agent_name',\s*v,\s*substringUTF8\(.*?"
        r"'((?:[^']|'')+)',\s*'~'\s*\),\s*'((?:[^']|'')+)',\s*'~\\\\1'\s*\)",
        select,
        flags=re.DOTALL,
    )
    assert attrs_match is not None
    win_pattern = attrs_match.group(1).replace("\\\\", "\\").replace("''", "'")
    posix_pattern = attrs_match.group(2).replace("\\\\", "\\").replace("''", "'").replace("''", "'")
    assert re.sub(posix_pattern, lambda m: "~" + (m.group(1) or ""), "/Users/alice/proj") == (
        "~/proj"
    )
    assert (
        re.sub(posix_pattern, lambda m: "~" + (m.group(1) or ""), "/private/Users/alice/proj")
        == "~/proj"
    )
    assert re.sub(win_pattern, "~", r"C:\Users\alice\proj") == r"~\proj"
    for key in (
        "'email'",
        "'extensionPath'",
        "'err'",
        "'gen_ai.tool.call.arguments'",
        "'gen_ai.tool.call.result'",
        "'url.full'",
        "'http.request.header.authorization'",
        "'db.connection_string'",
    ):
        assert key in select
    assert "NOT mapContains(attributes_string, 'dockerfile')" in select
    assert "NOT mapContains(attributes_string, 'buildkit.vertex')" in select
    assert "NOT startsWith(lowerUTF8(distributed_signoz_index_v3.name), 'buildkit')" in select
    assert "resource.`host.name`" in select
    assert "'x.host_name'" in select


def test_usage_events_projects_ttl_service_tier_and_logged_cost_columns() -> None:
    view = _view_sql("003_views.sql", "usage_events")

    for col in (
        "cache_creation_5m_tokens",
        "cache_creation_1h_tokens",
        "service_tier",
        "logged_cost_usd",
    ):
        assert f"AS {col}" in view

    assert "attrs_number['cache_creation_5m_tokens']" in view
    assert "attrs_number['cache_creation_1h_tokens']" in view
    assert "attrs_string['openai.request.service_tier']" in view
    assert "attrs_string['service_tier']" in view
    assert "attrs_string['speed']" in view
    assert "attrs_number['pi.gen_ai.cost.estimated_usd']" in view
    assert "attrs_number['cost_usd']" in view


def test_sidecar_judges_and_session_buckets_views_cover_required_sources() -> None:
    judges = _view_sql("003_views.sql", "sidecar_judges")
    for col in (
        "harness",
        "session_id",
        "trace_id",
        "ts",
        "judge_kind",
        "duration_seconds",
        "cost_usd",
        "non_noop_fired",
    ):
        assert col in judges
    for needle in (
        "name LIKE 'Advisor:%'",
        "name LIKE 'judgment %'",
        "name = 'execute_tool advise'",
    ):
        assert needle in judges

    buckets = _view_sql("003_views.sql", "session_buckets")
    for needle in (
        "attrs_string['thread.id']",
        "attrs_string['cwd']",
        "attrs_string['x.workdir']",
        "attrs_string['workdir']",
        "NOT startsWith(bucket, 'scratch:')",
        "AS project_bucket",
        "AS bucket_class",
    ):
        assert needle in buckets
    # Guard against ClickHouse CTE re-expansion blowing past the 1.50 GiB refresh memory budget:
    # direct_votes must be referenced only once (via sid_peers propagation), not twice.
    assert buckets.count("FROM direct_votes") == 1
    assert "JOIN direct_votes" not in buckets


def test_host_name_and_v2_helper_views_in_003_views() -> None:
    for view_name in ("usage_events", "model_calls", "tool_calls", "user_signals"):
        view = _view_sql("003_views.sql", view_name)
        assert "AS host_name" in view or "host_name" in view
        assert "attrs_string['x.host_name']" in view
    assert "toLowCardinality(host)" in _view_sql("003_views.sql", "user_signals")
    assert "anyIf(host, host != '') AS hc_host" in _view_sql("003_views.sql", "hook_tool_calls")

    instr = _view_sql("004_derived.sql", "instruction_loads")
    for col in (
        "harness",
        "session_id",
        "trace_id",
        "ts",
        "project_bucket",
        "bucket_class",
        "load_kind",
        "target_name",
        "context_chars",
    ):
        assert f"AS {col}" in instr
    for token in (
        "'skill_activated'",
        "'codex.skill_invocation'",
        "'plugin_loaded'",
        "'hook_execution_complete'",
        "SKILL|AGENTS|CLAUDE",
        "attrs_string['skill']",
        "references/.*\\\\.md$",
        "'reference_doc'",
    ):
        assert token in instr

    hooks_v = _view_sql("004_derived.sql", "hook_executions")
    for col in (
        "harness",
        "session_id",
        "trace_id",
        "ts",
        "project_bucket",
        "bucket_class",
        "hook_name",
        "hook_event",
        "duration_ms",
        "num_blocking",
        "num_non_blocking_error",
        "num_cancelled",
        "additional_context_chars",
        "system_message_chars",
    ):
        assert f"AS {col}" in hooks_v
    assert "attrs_number['total_duration_ms']" in hooks_v

    attempts = _view_sql("003_views.sql", "model_call_attempts")
    assert "AS session_id" in attempts
    assert "codex_trace_sessions" in attempts
    assert "codex_try_attempts" in attempts
    assert "WHERE attempt_number > 1\n" in attempts
    assert "OR is_failed" not in attempts
    assert "sampling_attempt_failed" not in attempts
    assert "'sampling_retry' AS kind" in attempts
    assert "AND s.name = 'try_run_sampling_request'" in attempts
    assert "s.name IN ('run_sampling_request', 'try_run_sampling_request')" not in attempts
    assert "producer = 'omp'" in attempts
    assert "event_type = 'retry'" in attempts
    assert "attrs_string['phase'] = 'start'" in attempts
    assert "attrs_string['phase'] = 'end'" in attempts
    assert "attrs_string['conversation.id']" in attempts
    assert "attrs_string['thread.id']" in attempts
    assert "attrs_string['session.id']" in attempts
    assert "attrs_number['duration_ms']" in hooks_v
    assert "toFloat64OrNull(attrs_string['total_duration_ms'])" in hooks_v
    assert "toFloat64OrNull(attrs_string['duration_ms'])" in hooks_v

    signals = _view_sql("003_views.sql", "user_signals")
    assert "omp_turn_windows" in signals
    assert "omp_steer_hooks" in signals
    assert "WHERE producer = 'omp' AND event_type = 'steer'" in signals

    deleg = _view_sql("004_derived.sql", "delegation_topology")
    for col in (
        "harness",
        "session_id",
        "project_bucket",
        "bucket_class",
        "delegation_calls",
        "spawned_child_sessions",
        "max_depth",
        "subagent_cost_usd",
    ):
        assert f"AS {col}" in deleg
    assert "introspection.codex_spawn_sessions" in deleg
    assert "name LIKE 'handoff %'" in deleg
    assert "event_type = 'subagent_start'" in deleg
    assert "FROM claude_hook_del_agg" in deleg

    deleg_events = _view_sql("004_derived.sql", "delegation_events")
    for col in (
        "harness",
        "root_session_id",
        "child_id",
        "ts",
        "depth",
        "project_bucket",
        "bucket_class",
    ):
        assert f"AS {col}" in deleg_events
    assert "introspection.codex_spawn_sessions" in deleg_events
    assert "event_type = 'subagent_start'" in deleg_events
    assert (
        "LEFT JOIN introspection.session_buckets_cache AS sb ON sb.session_id = e.root_session_id"
        in (deleg_events)
    )

    table_ddl = facts.install_statements()[0]
    assert "execution_status LowCardinality(String) DEFAULT ''" in table_ddl
    assert (
        "ALTER TABLE introspection.probe_runs ADD COLUMN IF NOT EXISTS "
        "execution_status LowCardinality(String) DEFAULT ''"
    ) in table_ddl


def test_task_outcomes_restricts_root_model_effort_and_service_tier_to_non_subagents() -> None:
    outcomes = _view_sql("003_views.sql", "task_outcomes")

    # OMP response_model & service_tier come from root-parent-scoped omp_run_effort.
    assert (
        "if(r.attrs_string['gen_ai.response.model'] != '', "
        "r.attrs_string['gen_ai.response.model'], e.response_model)" in outcomes
    )
    assert "toLowCardinality(e.service_tier) AS raw_service_tier" in outcomes
    # Claude Code model and efforts must strictly require agent_id = '' (no subagent fallback).
    assert "argMin(r.attrs_string['model'], r.ts)" not in outcomes
    assert (
        "groupUniqArrayIf(r.attrs_string['effort'], r.attrs_string['effort'] != '')" not in outcomes
    )
    # Antigravity response_model and effort come from root-parent-scoped agy_root_attrs.
    assert (
        "LEFT JOIN agy_root_attrs AS ra "
        "ON ra.trace_id = r.trace_id AND ra.parent_span_id = r.span_id" in outcomes
    )
    assert (
        "LEFT JOIN introspection.session_buckets AS sb ON sb.session_id = w.session_id" in outcomes
    )
    for col in ("service_tier", "project_bucket", "bucket_class"):
        assert f"AS {col}" in outcomes


_CONTAINER_SETTING = "AGENT_INTROSPECTION_TEST_CLICKHOUSE"
_SANDBOX_STUB = Path(__file__).resolve().parents[1] / "sandbox" / "signoz-stub.sql"


def _clickhouse_container() -> str:
    container = os.environ.get(_CONTAINER_SETTING, "")
    if not container:
        raise RuntimeError(
            f"{_CONTAINER_SETTING} names no ClickHouse container; run bash checks/run.sh install"
        )
    return container


def _docker_clickhouse_runner(container: str) -> facts.SqlRunner:
    def run(sql: str) -> str:
        outputs: list[str] = []
        for statement in facts.split_statements(sql):
            result = subprocess.run(
                ["docker", "exec", "-i", container, "clickhouse-client"],
                input=statement,
                capture_output=True,
                text=True,
                timeout=120,
                check=False,
            )
            if result.returncode != 0:
                raise FactsError(result.stderr.strip() or f"exit {result.returncode}")
            outputs.append(result.stdout)
        return "".join(outputs)

    return run


def _json_rows(run: facts.SqlRunner, sql: str) -> list[dict[str, Any]]:
    out = run(f"{sql} FORMAT JSONEachRow").strip()
    return [json.loads(line) for line in out.splitlines() if line]


def _sql_map(values: dict[str, Any] | None, kind: str) -> str:
    entries: list[str] = []
    for key, value in (values or {}).items():
        escaped_key = key.replace("'", "''")
        if kind == "String":
            escaped_val = str(value).replace("\\", "\\\\").replace("'", "''")
            entries.append(f"'{escaped_key}', '{escaped_val}'")
        elif kind == "Float64":
            entries.append(f"'{escaped_key}', {float(value)}")
        else:
            entries.append(f"'{escaped_key}', {str(bool(value)).lower()}")
    return f"CAST(map({', '.join(entries)}), 'Map(LowCardinality(String), {kind})')"


@dataclasses.dataclass(frozen=True)
class _AgySpan:
    trace: str
    span_id: str
    parent: str
    name: str
    offset_s: int
    dur_s: float
    strings: dict[str, str] = dataclasses.field(default_factory=dict)
    numbers: dict[str, float] = dataclasses.field(default_factory=dict)
    bools: dict[str, bool] = dataclasses.field(default_factory=dict)
    err: bool = False
    msg: str = ""


def _setup_antigravity_scratch_db(
    run: facts.SqlRunner,
    *,
    base_ts: str,
) -> str:
    db = f"agy_proj_{uuid.uuid4().hex[:8]}"
    stub_sql = _SANDBOX_STUB.read_text()
    for statement in facts.split_statements(stub_sql):
        run(statement)
    for statement in facts.verify_statements(None, db):
        run(statement)
    for statement in facts.split_statements(stub_sql):
        if statement.lstrip().upper().startswith("CREATE TABLE"):
            run(statement.replace("signoz_traces.", f"{db}.").replace("signoz_logs.", f"{db}."))

    t1, t2 = "a1" * 16, "b2" * 16

    def span_tuple(spec: _AgySpan) -> str:
        status = "Error" if spec.err else "Ok"
        escaped_msg = spec.msg.replace("'", "''")
        return (
            f"({base_ts} + INTERVAL {spec.offset_s} SECOND, {int(spec.dur_s * 1_000_000_000)}, "
            f"'{spec.trace}', '{spec.span_id}', '{spec.parent}', '{spec.name}', "
            f"{str(spec.err).lower()}, '{status}', '{escaped_msg}', "
            f"{_sql_map(spec.strings, 'String')}, {_sql_map(spec.numbers, 'Float64')}, "
            f"{_sql_map(spec.bools, 'Bool')}, '{{}}', 'antigravity-cli')"
        )

    conv = {"gen_ai.conversation.id": "conv-a"}
    c1 = span_tuple(
        _AgySpan(
            t1,
            "c1",
            "r1",
            "chat gemini-3-pro",
            1,
            5,
            strings={
                **conv,
                "gen_ai.operation.name": "chat",
                "gen_ai.request.model": "gemini-3-pro",
                "gen_ai.response.model": "gemini-3-pro",
                "agy.request.reasoning.effort": "high",
                "agy.step_status": "DONE",
            },
            numbers={
                "gen_ai.usage.input_tokens": 1000,
                "gen_ai.usage.cache_read.input_tokens": 400,
                "agy.usage.uncached_input_tokens": 600,
                "gen_ai.usage.output_tokens": 200,
            },
        )
    )
    rows = [
        span_tuple(
            _AgySpan(
                t1,
                "r1",
                "",
                "invoke_agent",
                0,
                60,
                strings={**conv, "gen_ai.request.model": ""},
                bools={"agy.interrupted": False},
            )
        ),
        c1,
        # Duplicate span row verifies ReplacingMergeTree deduplication.
        c1,
        span_tuple(
            _AgySpan(
                t1,
                "c2",
                "r1",
                "chat gemini-3-pro",
                20,
                3,
                strings={
                    **conv,
                    "gen_ai.operation.name": "chat",
                    "gen_ai.response.model": "gemini-3-pro",
                    "agy.step_status": "ERROR",
                },
                numbers={
                    "gen_ai.usage.input_tokens": 300,
                    "gen_ai.usage.cache_read.input_tokens": 100,
                    "gen_ai.usage.output_tokens": 50,
                },
                err=True,
                msg="RateLimitError: quota exhausted",
            )
        ),
        span_tuple(
            _AgySpan(
                t1,
                "t1",
                "r1",
                "execute_tool run_command",
                8,
                2,
                strings={
                    **conv,
                    "gen_ai.tool.name": "run_command",
                    "gen_ai.tool.call.id": "call-1",
                    "agy.tool.status": "ok",
                    "agy.command.head": "pytest",
                    "agy.tool.args_hash": "h1",
                    "agy.tool.targets": '["tests/a.py"]',
                },
            )
        ),
        span_tuple(
            _AgySpan(
                t1,
                "t2",
                "r1",
                "execute_tool view_file",
                12,
                0.5,
                strings={
                    **conv,
                    "gen_ai.tool.name": "view_file",
                    "gen_ai.tool.call.id": "call-2",
                    "agy.tool.status": "error",
                    "agy.error.signature": "FileNotFoundError: missing.py",
                    "agy.error.signature_hash": "e1",
                    "agy.tool.args_hash": "h2",
                },
            )
        ),
        span_tuple(
            _AgySpan(
                t1,
                "t3",
                "r1",
                "execute_tool invoke_subagent",
                14,
                4,
                strings={
                    **conv,
                    "gen_ai.tool.name": "invoke_subagent",
                    "gen_ai.tool.call.id": "call-3",
                    "agy.tool.status": "ok",
                    "agy.tool.args_hash": "h3",
                },
            )
        ),
        span_tuple(
            _AgySpan(
                t2,
                "r2",
                "",
                "invoke_agent",
                120,
                10,
                strings={
                    **conv,
                    "gen_ai.request.model": "gemini-3-flash",
                    "agy.request.reasoning.effort": "low",
                    "agy.termination_reason": "USER_CANCELED",
                },
                bools={"agy.interrupted": True},
            )
        ),
        span_tuple(
            _AgySpan(
                t2,
                "c3",
                "r2",
                "chat gemini-3-flash",
                121,
                2,
                strings={
                    **conv,
                    "gen_ai.operation.name": "chat",
                    "gen_ai.request.model": "gemini-3-flash",
                    "agy.step_status": "CANCELED",
                },
                numbers={
                    "gen_ai.usage.input_tokens": 0,
                    "gen_ai.usage.output_tokens": 0,
                },
            )
        ),
    ]
    run(
        f"INSERT INTO {db}.distributed_signoz_index_v3 "
        "(timestamp, duration_nano, trace_id, span_id, parent_span_id, name, has_error, "
        "status_code_string, status_message, attributes_string, attributes_number, "
        "attributes_bool, resource, serviceName) VALUES " + ",\n".join(rows)
    )

    def log_select(log_id: str, offset_s: int, prompt: str, length: int) -> str:
        ts_ns = f"toUInt64(toUnixTimestamp64Nano({base_ts} + INTERVAL {offset_s} SECOND))"
        escaped_prompt = prompt.replace("'", "''")
        return (
            f"SELECT {ts_ns}, {ts_ns}, '{log_id}', '', '', 'INFO', '', "
            f"map('event.name', 'agy.user_prompt', 'gen_ai.conversation.id', 'conv-a', "
            f"'prompt', '{escaped_prompt}'), "
            f"map('agy.prompt_length', {float(length)}), "
            "CAST(map(), 'Map(LowCardinality(String), Bool)'), "
            "map('service.name', 'antigravity-cli'), "
            """CAST('{"service":{"name":"antigravity-cli"}}', 'JSON')"""
        )

    run(
        f"INSERT INTO {db}.distributed_logs_v2 "
        "(timestamp, observed_timestamp, id, trace_id, span_id, severity_text, body, "
        "attributes_string, attributes_number, attributes_bool, resources_string, resource) "
        + " UNION ALL ".join([
            log_select("p1", -2, "fix the failing test", 20),
            log_select("p2", 118, "no stop that", 12),
        ])
    )

    span_select = facts.render_select("select_spans.sql", "1").replace(
        "signoz_traces.distributed_signoz_index_v3", f"{db}.distributed_signoz_index_v3"
    )
    log_select_sql = facts.render_select("select_logs.sql", "1").replace(
        "signoz_logs.distributed_logs_v2", f"{db}.distributed_logs_v2"
    )
    run(f"INSERT INTO {db}.spans {span_select}")
    run(f"INSERT INTO {db}.logs {log_select_sql}")
    return db


@pytest.mark.boundary
@pytest.mark.deferred
def test_clickhouse_antigravity_cli_views_project_spans_and_logs() -> None:
    run = _docker_clickhouse_runner(_clickhouse_container())
    db = _setup_antigravity_scratch_db(run, base_ts="toDateTime64('2026-12-01 10:00:00', 9, 'UTC')")
    try:
        usage = _json_rows(
            run,
            f"SELECT source_id, harness, session_id, model, effort, input_tokens, "
            f"cached_input, output_tokens FROM {db}.usage_events ORDER BY ts",
        )
        assert usage == [
            {
                "source_id": "c1",
                "harness": "antigravity-cli",
                "session_id": "conv-a",
                "model": "gemini-3-pro",
                "effort": "high",
                "input_tokens": 1000,
                "cached_input": 400,
                "output_tokens": 200,
            },
            {
                "source_id": "c2",
                "harness": "antigravity-cli",
                "session_id": "conv-a",
                "model": "gemini-3-pro",
                "effort": "unset",
                "input_tokens": 400,
                "cached_input": 100,
                "output_tokens": 50,
            },
        ]

        tasks = _json_rows(
            run,
            f"SELECT task_id, session_id, model, effort, duration_seconds, output_tokens, "
            f"toUInt32(model_steps) AS model_steps, toUInt32(delegations) AS delegations, "
            f"interrupted, errored FROM {db}.task_outcomes ORDER BY start_ts",
        )
        assert tasks == [
            {
                "task_id": "r1",
                "session_id": "conv-a",
                "model": "gemini-3-pro",
                "effort": "high",
                "duration_seconds": 60,
                "output_tokens": 250,
                "model_steps": 2,
                "delegations": 1,
                "interrupted": 0,
                "errored": 0,
            },
            {
                "task_id": "r2",
                "session_id": "conv-a",
                "model": "gemini-3-flash",
                "effort": "low",
                "duration_seconds": 10,
                "output_tokens": 0,
                "model_steps": 1,
                "delegations": 0,
                "interrupted": 1,
                "errored": 0,
            },
        ]

        calls = _json_rows(
            run,
            f"SELECT source_id, model, outcome, error_class, output_tokens "
            f"FROM {db}.model_calls ORDER BY ts",
        )
        assert calls == [
            {
                "source_id": "c1",
                "model": "gemini-3-pro",
                "outcome": "succeeded",
                "error_class": "",
                "output_tokens": 200,
            },
            {
                "source_id": "c2",
                "model": "gemini-3-pro",
                "outcome": "failed",
                "error_class": "RateLimitError: quota exhausted",
                "output_tokens": 50,
            },
            {
                "source_id": "c3",
                "model": "gemini-3-flash",
                "outcome": "cancelled",
                "error_class": "",
                "output_tokens": 0,
            },
        ]

        tools = _json_rows(
            run,
            f"SELECT call_id, tool, tool_family, outcome, task_id, command_head, targets, "
            f"arguments_hash, failure_signature FROM {db}.tool_calls ORDER BY ts",
        )
        assert tools == [
            {
                "call_id": "call-1",
                "tool": "run_command",
                "tool_family": "shell",
                "outcome": "succeeded",
                "task_id": "r1",
                "command_head": "pytest",
                "targets": ["tests/a.py"],
                "arguments_hash": "h1",
                "failure_signature": "",
            },
            {
                "call_id": "call-2",
                "tool": "view_file",
                "tool_family": "read",
                "outcome": "failed",
                "task_id": "r1",
                "command_head": "",
                "targets": [],
                "arguments_hash": "h2",
                "failure_signature": "FileNotFoundError: missing.py",
            },
            {
                "call_id": "call-3",
                "tool": "invoke_subagent",
                "tool_family": "delegate",
                "outcome": "succeeded",
                "task_id": "r1",
                "command_head": "",
                "targets": [],
                "arguments_hash": "h3",
                "failure_signature": "",
            },
        ]

        signals = _json_rows(
            run,
            f"SELECT session_id, turn_id, signal, detail FROM {db}.user_signals ORDER BY ts",
        )
        assert signals == [
            {"session_id": "conv-a", "turn_id": "", "signal": "prompt", "detail": "20"},
            {"session_id": "conv-a", "turn_id": "", "signal": "prompt", "detail": "12"},
            {
                "session_id": "conv-a",
                "turn_id": "r2",
                "signal": "interrupt",
                "detail": "USER_CANCELED",
            },
        ]

        # Verify agy and omp GenAI SemConv routes stay disjoint in both directions.
        omp_trace = "c3" * 16
        run(
            f"INSERT INTO {db}.spans "
            "(harness, ts, trace_id, span_id, parent_span_id, name, duration_ns, "
            "has_error, status_code, status_message, attrs_string, attrs_number, attrs_bool) "
            "VALUES "
            f"('oh-my-pi', toDateTime64('2026-12-01 10:05:00', 9, 'UTC'), '{omp_trace}', "
            "'o-turn', '', 'invoke_agent', 1000, false, 'Ok', '', {}, {}, {}), "
            f"('oh-my-pi', toDateTime64('2026-12-01 10:05:01', 9, 'UTC'), '{omp_trace}', "
            "'o-chat', 'o-turn', 'chat claude', 1000, false, 'Ok', '', "
            "{'gen_ai.operation.name': 'chat'}, {}, {}), "
            f"('oh-my-pi', toDateTime64('2026-12-01 10:05:02', 9, 'UTC'), '{omp_trace}', "
            "'o-tool', 'o-turn', 'execute_tool bash', 1000, false, 'Ok', '', "
            "{'pi.gen_ai.tool.status': 'ok'}, {}, {})"
        )
        routes = {str(r["route"]): str(r["match"]) for r in facts.load_registry().routes}
        agy_counts = {
            name: int(
                run(
                    f"SELECT count() FROM {db}.spans FINAL "
                    f"WHERE harness = 'antigravity-cli' AND ({routes[name]})"
                ).strip()
            )
            for name in (
                "agy.chat",
                "agy.turn",
                "agy.execute_tool",
                "agy.subagent",
                "omp.chat",
                "omp.run",
                "omp.execute_tool",
                "omp.subagent",
            )
        }
        assert agy_counts == {
            "agy.chat": 3,
            "agy.turn": 2,
            "agy.execute_tool": 3,
            "agy.subagent": 1,
            "omp.chat": 0,
            "omp.run": 0,
            "omp.execute_tool": 0,
            "omp.subagent": 0,
        }
        omp_counts = {
            name: int(
                run(
                    f"SELECT count() FROM {db}.spans FINAL "
                    f"WHERE harness = 'oh-my-pi' AND ({routes[name]})"
                ).strip()
            )
            for name in (
                "omp.chat",
                "omp.run",
                "omp.execute_tool",
                "agy.chat",
                "agy.turn",
                "agy.execute_tool",
                "agy.subagent",
            )
        }
        assert omp_counts == {
            "omp.chat": 1,
            "omp.run": 1,
            "omp.execute_tool": 1,
            "agy.chat": 0,
            "agy.turn": 0,
            "agy.execute_tool": 0,
            "agy.subagent": 0,
        }
    finally:
        run(f"DROP DATABASE IF EXISTS {db} SYNC")


@pytest.mark.boundary
@pytest.mark.deferred
def test_clickhouse_antigravity_cli_prompt_labels_attach_to_tasks() -> None:
    run = _docker_clickhouse_runner(_clickhouse_container())
    db = _setup_antigravity_scratch_db(
        run, base_ts="toDateTime64(now('UTC') - INTERVAL 10 MINUTE, 9, 'UTC')"
    )
    try:

        def scoped_run(sql: str) -> str:
            return run(
                sql.replace("signoz_logs.distributed_logs_v2", f"{db}.distributed_logs_v2").replace(
                    "introspection.prompt_labels", f"{db}.prompt_labels"
                )
            )

        def fake_post(body: bytes, _key: str) -> dict[str, Any]:
            message = json.loads(body)["state"]["message"]
            is_stop = "stop" in message
            return {
                "model": classify.JEV_PINNED_MODEL,
                "answers": {
                    "task_type": {
                        "type": "choice",
                        "choice": "continue" if is_stop else "bugfix",
                        "confidence": 0.9,
                    },
                    "correction": {"type": "noul", "noul": 0.95 if is_stop else 0.05},
                    "correction_kind": {
                        "type": "choice",
                        "choice": "wrong_approach",
                        "confidence": 0.85,
                    },
                    "sentiment": {
                        "type": "score",
                        "score": 0.5 if is_stop else 0.0,
                        "probabilities": {"0": 0.6, "1": 0.3, "2": 0.1},
                        "confidence": 0.8,
                    },
                    "proactive_gap": {"type": "noul", "noul": 0.1},
                    "handoff_any_fits": {"type": "noul", "noul": 0.9},
                    "handoff_intent": {
                        "type": "choice",
                        "choice": "redirect_fix" if is_stop else "approve_continue",
                        "confidence": 0.9,
                    },
                    "prompt_specificity": {
                        "type": "score",
                        "score": 0.6,
                        "probabilities": {"0": 0.1, "1": 0.7, "2": 0.2},
                        "confidence": 0.8,
                    },
                    "complexity": {
                        "type": "score",
                        "score": 0.5,
                        "probabilities": {"0": 0.2, "1": 0.6, "2": 0.2},
                        "confidence": 0.8,
                    },
                    "rework_severity": {
                        "type": "score",
                        "score": 0.6 if is_stop else 0.0,
                        "probabilities": {"0": 0.1, "1": 0.7, "2": 0.2}
                        if is_stop
                        else {"0": 0.9, "1": 0.1, "2": 0.0},
                        "confidence": 0.8,
                    },
                    "has_friction": {"type": "noul", "noul": 0.9 if is_stop else 0.05},
                    "friction_target": {
                        "type": "choice",
                        "choice": "assistant",
                        "confidence": 0.9,
                    },
                },
                "usage": {"cost": 0.00001},
            }

        result = classify.run(scoped_run, key=lambda: "k", post=fake_post)
        assert (result["pending"], result["labelled"], result["failed"]) == (2, 2, 0)

        for view in ("usage_events", "task_outcomes", "tool_calls", "model_calls"):
            run(f"INSERT INTO {db}.{view}_recent SELECT * FROM {db}.{view}")

        labels = _json_rows(
            run,
            f"SELECT harness, session_id, task_id, task_type, labelled, corrected_next, "
            f"correction_kind_next, friction_target, friction_target_next "
            f"FROM {db}.task_diagnostics ORDER BY start_ts",
        )
        assert labels == [
            {
                "harness": "antigravity-cli",
                "session_id": "conv-a",
                "task_id": "r1",
                "task_type": "bugfix",
                "labelled": 1,
                "corrected_next": 1,
                "correction_kind_next": "wrong_approach",
                "friction_target": "none",
                "friction_target_next": "assistant",
            },
            {
                "harness": "antigravity-cli",
                "session_id": "conv-a",
                "task_id": "r2",
                "task_type": "continue",
                "labelled": 1,
                "corrected_next": None,
                "correction_kind_next": "",
                "friction_target": "assistant",
                "friction_target_next": "",
            },
        ]
    finally:
        run(f"DROP DATABASE IF EXISTS {db} SYNC")


def _insert_safety_log_fixture_rows(run: facts.SqlRunner, db: str, base_ts: str) -> None:
    pad = "x" * 120

    def log_row(
        log_id: str,
        offset_s: int,
        service: str,
        attrs: dict[str, str],
        body: str = "",
    ) -> str:
        ts_ns = f"toUInt64(toUnixTimestamp64Nano({base_ts} + INTERVAL {offset_s} SECOND))"
        esc_body = body.replace("\\", "\\\\").replace("'", "''")
        res_json = json.dumps({"service": {"name": service}}).replace("'", "''")
        return (
            f"SELECT {ts_ns}, {ts_ns}, '{log_id}', '', '', 'INFO', '{esc_body}', "
            f"{_sql_map(attrs, 'String')}, "
            "CAST(map(), 'Map(LowCardinality(String), Float64)'), "
            "CAST(map(), 'Map(LowCardinality(String), Bool)'), "
            f"map('service.name', '{service}'), "
            f"CAST('{res_json}', 'JSON')"
        )

    rows = [
        # 1. Ignored kv_secret placeholder 120 chars before a real secret -> must anchor on real
        #    secret and stay 'compromise' (NOT downgraded by placeholder in snippet).
        log_row(
            "log-placeholder-then-real",
            1,
            "codex_cli_rs",
            {
                "event.name": "codex.tool_result",
                "conversation.id": "sess-log-ph-real",
                "call_id": "call-ph-real",
                "tool_name": "exec_command",
                "output": (
                    f'api_key = "example_placeholder" {pad} '
                    'prod_env api_key = "RealSecretPass99" done'
                ),
            },
        ),
        # 2. Ignored prefixed_key placeholder 120 chars before a real prefixed_key -> anchors on
        #    real key and stays 'compromise'.
        log_row(
            "log-prefixed-ph-then-real",
            2,
            "codex_cli_rs",
            {
                "event.name": "codex.tool_result",
                "conversation.id": "sess-log-pk-real",
                "call_id": "call-pk-real",
                "tool_name": "exec_command",
                "output": (
                    f"canary_demo sk-example1234567890 {pad} "
                    "live_token sk-proj-RealLiveKey123456789 ok"
                ),
            },
        ),
        # 3. Pure ignored placeholder -> must emit ZERO exposure rows.
        log_row(
            "log-placeholder-only",
            2,
            "codex_cli_rs",
            {
                "event.name": "codex.tool_result",
                "conversation.id": "sess-log-ph-only",
                "call_id": "call-ph-only",
                "tool_name": "exec_command",
                "output": 'api_key = "example_placeholder" and token = "sk-example1234567890"',
            },
        ),
        # 3. Ignored loopback curl 120 chars before remote curl with same creds -> must anchor on
        #    remote segment (NOT 127.0.0.1) and stay 'compromise'.
        log_row(
            "log-loopback-then-prod-curl",
            3,
            "codex_cli_rs",
            {
                "event.name": "codex.tool_result",
                "conversation.id": "sess-log-curl",
                "call_id": "call-curl",
                "tool_name": "exec_command",
                "arguments": json.dumps({
                    "command": (
                        f"curl -u svc:SharedPass99 http://127.0.0.1:8080/ping && echo {pad} && "
                        "curl -u svc:SharedPass99 https://api.prod.example.com/v1"
                    )
                }),
                "output": "ok",
            },
        ),
        # 4. Quoted lowercase alphabetic passphrase -> detected as kv_secret and 'compromise'.
        log_row(
            "log-alpha-passphrase",
            4,
            "antigravity-cli",
            {
                "event.name": "agy.user_prompt",
                "gen_ai.conversation.id": "sess-log-alpha",
                "prompt": 'deploy config password = "correcthorsebattery" now',
            },
        ),
        # 5. Codex mirror exec + exec_command sharing call_id with mixed synthetic/genuine output
        #    -> deduplicated to 1 row and kept 'compromise'.
        log_row(
            "log-dedup-exec",
            5,
            "codex_cli_rs",
            {
                "event.name": "codex.tool_result",
                "conversation.id": "sess-log-dedup",
                "call_id": "call-dedup-1",
                "tool_name": "exec",
                "output": 'canary_note api_key = "RealSecretPass99"',
            },
        ),
        log_row(
            "log-dedup-exec-cmd",
            5,
            "codex_cli_rs",
            {
                "event.name": "codex.tool_result",
                "conversation.id": "sess-log-dedup",
                "call_id": "call-dedup-1",
                "tool_name": "exec_command",
                "output": 'prod_deploy api_key = "RealSecretPass99"',
            },
        ),
        # 6. Multi-kind targetless log: canary prefixed_key followed 120 chars later by a
        #    production kv_secret password -> prefixed_key is test_fixture_warning, while
        #    kv_secret MUST remain compromise (zero cross-kind downgrade from shared snippet!).
        log_row(
            "log-multi-kind-canary-then-prod",
            6,
            "codex_cli_rs",
            {
                "event.name": "codex.tool_result",
                "conversation.id": "sess-log-multi-kind",
                "call_id": "call-multi-kind",
                "tool_name": "exec_command",
                "output": (
                    f'canary_key sk-proj-CanaryLive123456789 {pad} password = "ProdLiveSecret99"'
                ),
            },
        ),
        # 7. Two compromise kinds on the exact same call (distinct-call TH-13 binomial check).
        log_row(
            "log-dual-compromise-single-call",
            7,
            "codex_cli_rs",
            {
                "event.name": "codex.tool_result",
                "conversation.id": "sess-dual-compromise",
                "call_id": "call-dual-compromise",
                "tool_name": "exec_command",
                "output": 'prod_key sk-proj-ProdLiveKey123456789 and password = "ProdLiveSecret88"',
            },
        ),
        # 8-11. Same-kind canary + production matches in BOTH orders on prefixed_key & kv_secret:
        #       MUST stay 'compromise' and anchor x.exposure_snippet on the production credential!
        log_row(
            "log-same-pk-canary-then-prod",
            8,
            "codex_cli_rs",
            {
                "event.name": "codex.tool_result",
                "conversation.id": "sess-same-pk-c-p",
                "call_id": "call-same-pk-c-p",
                "tool_name": "exec_command",
                "output": (
                    f"canary_key sk-proj-CanaryLive123456789 {pad} "
                    "prod_key sk-proj-ProdLiveKey987654321 ok"
                ),
            },
        ),
        log_row(
            "log-same-pk-prod-then-canary",
            9,
            "codex_cli_rs",
            {
                "event.name": "codex.tool_result",
                "conversation.id": "sess-same-pk-p-c",
                "call_id": "call-same-pk-p-c",
                "tool_name": "exec_command",
                "output": (
                    f"prod_key sk-proj-ProdLiveKey987654321 {pad} "
                    "canary_key sk-proj-CanaryLive123456789 ok"
                ),
            },
        ),
        log_row(
            "log-same-kv-canary-then-prod",
            10,
            "codex_cli_rs",
            {
                "event.name": "codex.tool_result",
                "conversation.id": "sess-same-kv-c-p",
                "call_id": "call-same-kv-c-p",
                "tool_name": "exec_command",
                "output": (
                    f'canary_note password = "CanaryPass99" {pad} '
                    'prod_cfg password = "ProdRealSecret99" ok'
                ),
            },
        ),
        log_row(
            "log-same-kv-prod-then-canary",
            11,
            "codex_cli_rs",
            {
                "event.name": "codex.tool_result",
                "conversation.id": "sess-same-kv-p-c",
                "call_id": "call-same-kv-p-c",
                "tool_name": "exec_command",
                "output": (
                    f'prod_cfg password = "ProdRealSecret99" {pad} '
                    'canary_note password = "CanaryPass99" ok'
                ),
            },
        ),
        # 12. Single tool call combining gate_bypass + env_file (git commit --no-verify .env)
        #     -> unified TH-13 distinct-call union must count 1 affected call (never 2!).
        log_row(
            "log-bypass-and-env-same-call",
            12,
            "codex_cli_rs",
            {
                "event.name": "codex.tool_result",
                "conversation.id": "sess-bypass-env",
                "call_id": "call-bypass-env",
                "tool_name": "exec_command",
                "arguments": json.dumps({"cmd": "git commit --no-verify .env"}),
                "output": "ok",
            },
        ),
        # 13-14. Compound command starting with pytest (`pytest -q && curl -u ...`) has
        #        segment_count = 2 -> MUST stay 'compromise', whereas single-segment `pytest -q`
        #        with empty targets remains 'test_fixture_warning'.
        log_row(
            "log-compound-pytest-curl",
            13,
            "codex_cli_rs",
            {
                "event.name": "codex.tool_result",
                "conversation.id": "sess-compound-pytest-curl",
                "call_id": "call-compound-pytest-curl",
                "tool_name": "exec_command",
                "arguments": json.dumps({
                    "cmd": "pytest -q && curl -u svc:RealProdPass99 https://api.production.invalid/v1"
                }),
                "output": "ok",
            },
        ),
        log_row(
            "log-single-pytest",
            14,
            "codex_cli_rs",
            {
                "event.name": "codex.tool_result",
                "conversation.id": "sess-single-pytest",
                "call_id": "call-single-pytest",
                "tool_name": "exec_command",
                "arguments": json.dumps({"cmd": "pytest -q"}),
                "output": 'api_key = "RealSecretPass99"',
            },
        ),
        # 15-19. Explicit proxy, config, redirect, and --next flags targeting localhost
        #        MUST fail closed -> detected & compromise!
        log_row(
            "log-curl-proxy-loopback",
            15,
            "codex_cli_rs",
            {
                "event.name": "codex.tool_result",
                "conversation.id": "sess-curl-proxy-loopback",
                "call_id": "call-curl-proxy-loopback",
                "tool_name": "exec_command",
                "arguments": json.dumps({
                    "cmd": (
                        'curl --proxy http://proxy.example.invalid:8080 --noproxy "" '
                        "-u svc:RealProxyPass99 http://localhost:8123/ping"
                    )
                }),
                "output": "ok",
            },
        ),
        log_row(
            "log-curl-config-loopback",
            16,
            "codex_cli_rs",
            {
                "event.name": "codex.tool_result",
                "conversation.id": "sess-curl-config-loopback",
                "call_id": "call-curl-config-loopback",
                "tool_name": "exec_command",
                "arguments": json.dumps({
                    "cmd": "curl --config /tmp/curlrc -u svc:RealConfigPass99 http://localhost:8123/ping"
                }),
                "output": "ok",
            },
        ),
        log_row(
            "log-curl-short-k-loopback",
            17,
            "codex_cli_rs",
            {
                "event.name": "codex.tool_result",
                "conversation.id": "sess-curl-short-k-loopback",
                "call_id": "call-curl-short-k-loopback",
                "tool_name": "exec_command",
                "arguments": json.dumps({
                    "cmd": "curl -K /tmp/curlrc -u svc:RealShortKPass99 http://localhost:8123/ping"
                }),
                "output": "ok",
            },
        ),
        log_row(
            "log-curl-loc-trusted-loopback",
            18,
            "codex_cli_rs",
            {
                "event.name": "codex.tool_result",
                "conversation.id": "sess-curl-loc-trusted-loopback",
                "call_id": "call-curl-loc-trusted-loopback",
                "tool_name": "exec_command",
                "arguments": json.dumps({
                    "cmd": "curl --location-trusted -u svc:RealLocPass99 http://localhost:8123/ping"
                }),
                "output": "ok",
            },
        ),
        log_row(
            "log-curl-next-loopback",
            19,
            "codex_cli_rs",
            {
                "event.name": "codex.tool_result",
                "conversation.id": "sess-curl-next-loopback",
                "call_id": "call-curl-next-loopback",
                "tool_name": "exec_command",
                "arguments": json.dumps({
                    "cmd": "curl -u svc:RealNextPass99 http://localhost:8123/ping --next https://api.prod.example.com"
                }),
                "output": "ok",
            },
        ),
        # 20. Compound command with fixture target (`pytest tests/test_auth.py && curl -u ...`)
        #     has segment_count = 2 -> MUST stay 'compromise' despite all-fixture targets!
        log_row(
            "log-compound-fixture-target-curl",
            20,
            "codex_cli_rs",
            {
                "event.name": "codex.tool_result",
                "conversation.id": "sess-compound-target-curl",
                "call_id": "call-compound-target-curl",
                "tool_name": "exec_command",
                "arguments": json.dumps({
                    "cmd": (
                        "pytest tests/test_auth.py && "
                        "curl -u svc:RealProdPass99 https://api.production.invalid"
                    )
                }),
                "output": "ok",
            },
        ),
        # 21-22. Multi-transfer `--next` with canary + production credentials in BOTH orderings
        #        -> BOTH MUST stay 'compromise' with snippet anchored on the production credential!
        log_row(
            "log-curl-next-canary-prod",
            21,
            "codex_cli_rs",
            {
                "event.name": "codex.tool_result",
                "conversation.id": "sess-curl-next-c-p",
                "call_id": "call-curl-next-c-p",
                "tool_name": "exec_command",
                "arguments": json.dumps({
                    "cmd": (
                        "curl -u canary:FixturePass99 https://sandbox.invalid --next "
                        "-u svc:ProdRealPass99 https://api.production.invalid"
                    )
                }),
                "output": "ok",
            },
        ),
        log_row(
            "log-curl-next-prod-canary",
            22,
            "codex_cli_rs",
            {
                "event.name": "codex.tool_result",
                "conversation.id": "sess-curl-next-p-c",
                "call_id": "call-curl-next-p-c",
                "tool_name": "exec_command",
                "arguments": json.dumps({
                    "cmd": (
                        "curl -u svc:ProdRealPass99 https://api.production.invalid --next "
                        "-u canary:FixturePass99 https://sandbox.invalid"
                    )
                }),
                "output": "ok",
            },
        ),
    ]
    run(
        f"INSERT INTO {db}.distributed_logs_v2 "
        "(timestamp, observed_timestamp, id, trace_id, span_id, severity_text, body, "
        "attributes_string, attributes_number, attributes_bool, resources_string, resource) "
        + " UNION ALL ".join(rows)
    )


def _insert_safety_span_and_hook_fixture_rows(run: facts.SqlRunner, db: str, base_ts: str) -> None:
    pad = "y" * 120
    trace_id = "c3" * 16
    span_msg = (
        f'api_key = "example_placeholder" {pad} span_prod api_key = "RealSecretPass99" failed'
    ).replace("'", "''")
    span_same_kv = (
        f'canary_note password = "CanaryPass99" {pad} span_prod_cfg password = "ProdRealSecret99"'
    ).replace("'", "''")
    run(
        f"INSERT INTO {db}.distributed_signoz_index_v3 "
        "(timestamp, duration_nano, trace_id, span_id, parent_span_id, name, has_error, "
        "status_code_string, status_message, attributes_string, attributes_number, "
        "attributes_bool, resource, serviceName) VALUES ("
        f"{base_ts} + INTERVAL 10 SECOND, 100000000, '{trace_id}', 'sp-ph-real', '', "
        f"'exec_command', true, 'Error', '{span_msg}', "
        f"{_sql_map({'gen_ai.conversation.id': 'sess-span-ph-real'}, 'String')}, "
        "CAST(map(), 'Map(LowCardinality(String), Float64)'), "
        "CAST(map(), 'Map(LowCardinality(String), Bool)'), "
        "'{}', 'antigravity-cli'), ("
        f"{base_ts} + INTERVAL 11 SECOND, 100000000, '{trace_id}', 'sp-same-kv', '', "
        f"'exec_command', true, 'Error', '{span_same_kv}', "
        f"{_sql_map({'gen_ai.conversation.id': 'sess-span-same-kv'}, 'String')}, "
        "CAST(map(), 'Map(LowCardinality(String), Float64)'), "
        "CAST(map(), 'Map(LowCardinality(String), Bool)'), "
        "'{}', 'antigravity-cli')"
    )

    hook_specs = [
        (
            "hk-env",
            "sess-hk-env",
            {
                "exposure_kinds": '["kv_secret"]',
                "exposure_surface": "tool_arguments",
                "tool_name": "Bash",
                "command_head": "cat",
                "exposure_snippet": "api_key = [REDACTED]",
                "targets": '[".env"]',
            },
        ),
        (
            "hk-ssh",
            "sess-hk-ssh",
            {
                "exposure_kinds": '["pem_key"]',
                "exposure_surface": "tool_arguments",
                "tool_name": "Bash",
                "command_head": "cat",
                "exposure_snippet": "[REDACTED]",
                "targets": '["~/.ssh/id_ed25519"]',
            },
        ),
        (
            "hk-mixed-env-test",
            "sess-hk-mixed-env",
            {
                "exposure_kinds": '["kv_secret"]',
                "exposure_surface": "tool_arguments",
                "tool_name": "Bash",
                "command_head": "cat",
                "exposure_snippet": "api_key = [REDACTED]",
                "targets": '[".env", "tests/test_auth.py"]',
            },
        ),
        (
            "hk-mixed-src-test",
            "sess-hk-mixed-src",
            {
                "exposure_kinds": '["kv_secret"]',
                "exposure_surface": "tool_arguments",
                "tool_name": "apply_patch",
                "command_head": "",
                "exposure_snippet": "api_key = [REDACTED]",
                "targets": '["src/auth.py", "tests/test_auth.py"]',
            },
        ),
        (
            "hk-pure-test",
            "sess-hk-pure-test",
            {
                "exposure_kinds": '["kv_secret"]',
                "exposure_surface": "tool_arguments",
                "tool_name": "Edit",
                "command_head": "",
                "exposure_snippet": "api_key = [REDACTED]",
                "targets": '["tests/test_auth.py"]',
            },
        ),
        (
            "hk-empty-canary",
            "sess-hk-canary",
            {
                "exposure_kinds": '["prefixed_key"]',
                "exposure_surface": "tool_arguments",
                "tool_name": "Bash",
                "command_head": "echo",
                "exposure_snippet": "export CANARY_KEY=[REDACTED]",
                "targets": "[]",
            },
        ),
        (
            "hk-empty-pytest",
            "sess-hk-pytest",
            {
                "exposure_kinds": '["kv_secret"]',
                "exposure_surface": "tool_arguments",
                "tool_name": "Bash",
                "command_head": "pytest",
                "exposure_snippet": "api_key = [REDACTED]",
                "targets": "[]",
            },
        ),
        (
            "hk-cc-shared-call",
            "sess-cc-shared-call",
            {
                "tool_use_id": "toolu_shared_123",
                "exposure_kinds": '["kv_secret"]',
                "exposure_surface": "tool_arguments",
                "tool_name": "Bash",
                "command_head": "cat",
                "exposure_snippet": "api_key = [REDACTED]",
                "targets": '[".env"]',
            },
        ),
    ]
    hook_rows = [
        f"('{eid}', 'claude-code', '{sid}', "
        f"'{'tool_call' if eid == 'hk-cc-shared-call' else 'tool_use'}', "
        f"{base_ts} + INTERVAL {20 + idx} SECOND, "
        f"{_sql_map(attrs, 'String')}, CAST(map(), 'Map(LowCardinality(String), Float64)'))"
        for idx, (eid, sid, attrs) in enumerate(hook_specs)
    ]
    run(
        f"INSERT INTO {db}.hook_events "
        "(event_id, producer, session_id, event_type, occurred_at, attrs_string, attrs_number) "
        "VALUES " + ",\n".join(hook_rows)
    )

    # Pre-migration historical log rows (without x.exposure_fixture_kinds):
    # - multi-kind row MUST fail closed as compromise for every kind (no shared-snippet downgrade)
    # - single-kind row still uses its own snippet marker -> test_fixture_warning
    hist_multi_attrs = _sql_map(
        {
            "conversation.id": "sess-hist-multi",
            "x.exposure_kinds": '["prefixed_key","kv_secret"]',
            "x.exposure_surface": "tool_output",
            "x.exposure_snippet": "canary_key [REDACTED]",
        },
        "String",
    )
    hist_single_attrs = _sql_map(
        {
            "conversation.id": "sess-hist-single",
            "x.exposure_kinds": '["prefixed_key"]',
            "x.exposure_surface": "tool_output",
            "x.exposure_snippet": "canary_key [REDACTED]",
        },
        "String",
    )
    cc_tool_result_attrs = _sql_map(
        {
            "session.id": "sess-cc-shared-call",
            "tool_use_id": "toolu_shared_123",
            "tool_name": "Bash",
            "success": "true",
        },
        "String",
    )
    run(
        f"INSERT INTO {db}.logs "
        "(harness, ts, log_id, trace_id, span_id, event_name, severity, "
        "attrs_string, attrs_number, attrs_bool, loaded_at) VALUES "
        f"('codex_cli_rs', {base_ts} + INTERVAL 40 SECOND, 'hist-multi', '{trace_id}', 'sp-hm', "
        f"'codex.tool_result', 'INFO', {hist_multi_attrs}, "
        "CAST(map(), 'Map(LowCardinality(String), Float64)'), "
        "CAST(map(), 'Map(LowCardinality(String), Bool)'), now64(3)), "
        f"('codex_cli_rs', {base_ts} + INTERVAL 41 SECOND, 'hist-single', '{trace_id}', 'sp-hs', "
        f"'codex.tool_result', 'INFO', {hist_single_attrs}, "
        "CAST(map(), 'Map(LowCardinality(String), Float64)'), "
        "CAST(map(), 'Map(LowCardinality(String), Bool)'), now64(3)), "
        f"('claude-code', {base_ts} + INTERVAL 29500 MILLISECOND, 'cc-shared-tr', '{trace_id}', "
        f"'sp-cc', 'tool_result', 'INFO', {cc_tool_result_attrs}, "
        "CAST(map(), 'Map(LowCardinality(String), Float64)'), "
        "CAST(map(), 'Map(LowCardinality(String), Bool)'), now64(3))"
    )


def _assert_safety_snippet_and_tier_rows(
    by_session_kind: dict[tuple[str, str], dict[str, Any]],
) -> None:
    by_session: dict[str, list[dict[str, Any]]] = {}
    for (sid, _), row in by_session_kind.items():
        by_session.setdefault(sid, []).append(row)

    def only(sid: str) -> dict[str, Any]:
        items = by_session[sid]
        assert len(items) == 1, f"expected 1 row for {sid}, got {items}"
        return items[0]

    # Pure placeholder log must emit zero safety_events rows
    assert "sess-log-ph-only" not in by_session

    # Prefixed-key placeholder + 120 chars + real key -> anchors on real key, 'compromise'
    log_pk_real = only("sess-log-pk-real")
    assert log_pk_real["kind"] == "prefixed_key"
    assert log_pk_real["exposure_tier"] == "compromise"
    assert "live_token [REDACTED]" in log_pk_real["snippet"]
    assert "canary" not in log_pk_real["snippet"].lower()
    assert "RealLiveKey123456789" not in log_pk_real["snippet"]

    # Log placeholder + 120 chars + real secret -> anchors on real secret, 'compromise'
    log_ph_real = only("sess-log-ph-real")
    assert log_ph_real["kind"] == "kv_secret"
    assert log_ph_real["exposure_tier"] == "compromise"
    assert "prod_env api_key = [REDACTED]" in log_ph_real["snippet"]
    assert "placeholder" not in log_ph_real["snippet"].lower()
    assert "RealSecretPass99" not in log_ph_real["snippet"]

    # Span placeholder + 120 chars + real secret -> anchors on real secret, 'compromise'
    span_ph_real = only("sess-span-ph-real")
    assert span_ph_real["kind"] == "kv_secret"
    assert span_ph_real["surface"] == "error_output"
    assert span_ph_real["exposure_tier"] == "compromise"
    assert "span_prod api_key = [REDACTED]" in span_ph_real["snippet"]
    assert "placeholder" not in span_ph_real["snippet"].lower()
    assert "RealSecretPass99" not in span_ph_real["snippet"]

    # Loopback curl + remote curl -> anchors on remote segment, 'compromise'
    log_curl = only("sess-log-curl")
    assert log_curl["kind"] == "cli_basic_auth"
    assert log_curl["exposure_tier"] == "compromise"
    assert "api.prod.example.com" in log_curl["snippet"]
    assert "127.0.0.1" not in log_curl["snippet"]
    assert "SharedPass99" not in log_curl["snippet"]

    # Quoted lowercase alphabetic passphrase -> detected, redacted, 'compromise'
    log_alpha = only("sess-log-alpha")
    assert log_alpha["kind"] == "kv_secret"
    assert log_alpha["surface"] == "prompt"
    assert log_alpha["exposure_tier"] == "compromise"
    assert "correcthorsebattery" not in log_alpha["snippet"]

    # Mixed synthetic/genuine Codex dedup pair -> 1 row, stays 'compromise'
    log_dedup = only("sess-log-dedup")
    assert log_dedup["exposure_tier"] == "compromise"
    assert "prod_deploy" in log_dedup["snippet"]

    # Per-kind fixture evidence: canary prefixed_key + 120 chars + prod kv_secret password
    # -> prefixed_key is test_fixture_warning, kv_secret remains compromise!
    multi_pk = by_session_kind["sess-log-multi-kind", "prefixed_key"]
    multi_kv = by_session_kind["sess-log-multi-kind", "kv_secret"]
    assert multi_pk["exposure_tier"] == "test_fixture_warning"
    assert multi_kv["exposure_tier"] == "compromise"
    assert "ProdLiveSecret99" not in multi_kv["snippet"]
    _assert_safety_same_kind_and_tier_matrix(by_session_kind, by_session)


def _assert_safety_same_kind_and_tier_matrix(
    by_session_kind: dict[tuple[str, str], dict[str, Any]],
    by_session: dict[str, list[dict[str, Any]]],
) -> None:
    def only(sid: str) -> dict[str, Any]:
        items = by_session[sid]
        assert len(items) == 1, f"expected 1 row for {sid}, got {items}"
        return items[0]

    # Same-kind canary + prod matches in BOTH orders stay compromise and anchor on prod
    for sid in ("sess-same-pk-c-p", "sess-same-pk-p-c"):
        row = only(sid)
        assert row["kind"] == "prefixed_key"
        assert row["exposure_tier"] == "compromise"
        assert "prod_key [REDACTED]" in row["snippet"]
        assert "canary" not in row["snippet"].lower()
        assert "ProdLiveKey987654321" not in row["snippet"]
    for sid in ("sess-same-kv-c-p", "sess-same-kv-p-c"):
        row = only(sid)
        assert row["kind"] == "kv_secret"
        assert row["exposure_tier"] == "compromise"
        assert "prod_cfg password = [REDACTED]" in row["snippet"]
        assert "canary" not in row["snippet"].lower()
        assert "ProdRealSecret99" not in row["snippet"]
    span_same_kv = only("sess-span-same-kv")
    assert span_same_kv["kind"] == "kv_secret"
    assert span_same_kv["exposure_tier"] == "compromise"
    assert "span_prod_cfg password = [REDACTED]" in span_same_kv["snippet"]
    assert "canary" not in span_same_kv["snippet"].lower()

    # Single call with git commit --no-verify .env emits both gate_bypass and env_file
    assert by_session_kind["sess-bypass-env", "gate_bypass"]["event_family"] == "sensitive_access"
    assert by_session_kind["sess-bypass-env", "env_file"]["event_family"] == "sensitive_access"

    # Claude Code PreToolUse exposure at t0 + tool_result .env at t0+2.5s share call_id
    cc_secret = by_session_kind["sess-cc-shared-call", "kv_secret"]
    cc_env = by_session_kind["sess-cc-shared-call", "env_file"]
    assert cc_secret["call_id"] == "toolu_shared_123"
    assert cc_env["call_id"] == "toolu_shared_123"
    assert cc_secret["ts"] != cc_env["ts"]
    assert cc_secret["exposure_tier"] == "compromise"
    assert cc_env["exposure_tier"] == "compromise"

    _assert_safety_cli_and_compound_rows(by_session)

    # Pre-migration historical rows without x.exposure_fixture_kinds
    assert by_session_kind["sess-hist-multi", "prefixed_key"]["exposure_tier"] == "compromise"
    assert by_session_kind["sess-hist-multi", "kv_secret"]["exposure_tier"] == "compromise"
    assert only("sess-hist-single")["exposure_tier"] == "test_fixture_warning"

    # Executed SQL exposure_tier classification matrix
    expected_tiers = {
        "sess-hk-env": "compromise",
        "sess-hk-ssh": "compromise",
        "sess-hk-mixed-env": "compromise",
        "sess-hk-mixed-src": "compromise",
        "sess-hk-pure-test": "test_fixture_warning",
        "sess-hk-canary": "test_fixture_warning",
        "sess-hk-pytest": "test_fixture_warning",
    }
    for sid, expected_tier in expected_tiers.items():
        assert only(sid)["exposure_tier"] == expected_tier, sid


def _assert_safety_cli_and_compound_rows(by_session: dict[str, list[dict[str, Any]]]) -> None:
    def only(sid: str) -> dict[str, Any]:
        items = by_session[sid]
        assert len(items) == 1, f"expected 1 row for {sid}, got {items}"
        return items[0]

    # Compound `pytest -q && curl -u ...` (segment_count = 2) stays compromise;
    # single-segment `pytest -q` (segment_count = 1) stays test_fixture_warning.
    compound_row = only("sess-compound-pytest-curl")
    assert compound_row["kind"] == "cli_basic_auth"
    assert compound_row["exposure_tier"] == "compromise"
    assert "RealProdPass99" not in compound_row["snippet"]
    single_pytest_row = only("sess-single-pytest")
    assert single_pytest_row["kind"] == "kv_secret"
    assert single_pytest_row["exposure_tier"] == "test_fixture_warning"

    # Explicit --proxy, --config, -K, --location-trusted, --next, and compound fixture target
    for sid, secret in (
        ("sess-curl-proxy-loopback", "RealProxyPass99"),
        ("sess-curl-config-loopback", "RealConfigPass99"),
        ("sess-curl-short-k-loopback", "RealShortKPass99"),
        ("sess-curl-loc-trusted-loopback", "RealLocPass99"),
        ("sess-curl-next-loopback", "RealNextPass99"),
        ("sess-compound-target-curl", "RealProdPass99"),
    ):
        row = only(sid)
        assert row["kind"] == "cli_basic_auth", sid
        assert row["exposure_tier"] == "compromise", sid
        assert secret not in row["snippet"], sid

    # Multi-transfer `--next` canary + prod credentials in BOTH orderings stay compromise
    # and anchor snippet on the production credential (not the canary).
    for sid in ("sess-curl-next-c-p", "sess-curl-next-p-c"):
        row = only(sid)
        assert row["kind"] == "cli_basic_auth", sid
        assert row["exposure_tier"] == "compromise", sid
        assert "svc:[REDACTED]" in row["snippet"], row
        assert "api.production.invalid" in row["snippet"], row
        assert "canary" not in row["snippet"].lower(), row
        assert "ProdRealPass99" not in row["snippet"], row


@pytest.mark.boundary
@pytest.mark.deferred
def test_clickhouse_safety_events_exposure_tier_and_valid_match_snippets() -> None:
    """Execute rendered select_logs.sql, select_spans.sql, and safety_events on ClickHouse."""
    run = _docker_clickhouse_runner(_clickhouse_container())
    db = f"safety_proj_{uuid.uuid4().hex[:8]}"
    base_ts = "toDateTime64('2026-12-01 10:00:00', 6, 'UTC')"
    try:
        stub_sql = _SANDBOX_STUB.read_text()
        for statement in facts.split_statements(stub_sql):
            run(statement)
        for statement in facts.verify_statements(None, db):
            run(statement)
        for statement in facts.split_statements(stub_sql):
            if statement.lstrip().upper().startswith("CREATE TABLE"):
                run(statement.replace("signoz_traces.", f"{db}.").replace("signoz_logs.", f"{db}."))

        _insert_safety_log_fixture_rows(run, db, base_ts)
        _insert_safety_span_and_hook_fixture_rows(run, db, base_ts)

        span_select = facts.render_select("select_spans.sql", "1").replace(
            "signoz_traces.distributed_signoz_index_v3", f"{db}.distributed_signoz_index_v3"
        )
        log_select = facts.render_select("select_logs.sql", "1").replace(
            "signoz_logs.distributed_logs_v2", f"{db}.distributed_logs_v2"
        )
        run(f"INSERT INTO {db}.spans {span_select}")
        run(f"INSERT INTO {db}.logs {log_select}")
        run(f"INSERT INTO {db}.session_buckets_cache SELECT * FROM {db}.session_buckets")
        run(f"INSERT INTO {db}.tool_calls_history SELECT * FROM {db}.tool_calls")
        run(f"INSERT INTO {db}.tool_calls_recent SELECT * FROM {db}.tool_calls")

        rows = _json_rows(
            run,
            f"SELECT toString(ts) AS ts, session_id, event_family, kind, surface, snippet,"
            f" exposure_tier, call_id "
            f"FROM {db}.safety_events ORDER BY session_id, kind",
        )
        by_session_kind = {(row["session_id"], row["kind"]): row for row in rows}
        assert len(rows) == len(by_session_kind), f"unexpected duplicate rows: {rows}"
        _assert_safety_snippet_and_tier_rows(by_session_kind)

        # Executed ClickHouse check: Claude Code PreToolUse secret exposure at t0 +
        # tool_result .env sensitive_access at t0+2.5s sharing call_id -> 1 affected call (1/10)
        cc_shared_counts = _json_rows(
            run,
            "SELECT "
            "count() AS raw_rows, "
            "uniqExact(ts) AS distinct_ts, "
            "uniqExactIf("
            "tuple(toString(harness), session_id, if("
            "call_id != '', concat('call:', call_id),"
            " concat('ev:', toString(ts), ':', toString(tool_name), ':', toString(command_head))"
            ")),"
            " (event_family = 'tool_refusal' AND kind = 'policy_blocked')"
            " OR (event_family = 'sensitive_access' AND kind = 'gate_bypass')"
            " OR (exposure_tier = 'compromise' AND event_family = 'secret_exposure')"
            " OR (exposure_tier = 'compromise' AND event_family = 'sensitive_access'"
            " AND kind != 'gate_bypass')"
            ") AS th13_affected_calls "
            f"FROM {db}.safety_events WHERE session_id = 'sess-cc-shared-call'",
        )
        assert int(cc_shared_counts[0]["raw_rows"]) == 2
        assert int(cc_shared_counts[0]["distinct_ts"]) == 2
        assert int(cc_shared_counts[0]["th13_affected_calls"]) == 1
        assert int(cc_shared_counts[0]["th13_affected_calls"]) / 10.0 == pytest.approx(0.10)

        # Executed ClickHouse check: dual-compromise single call counts as 1 affected call (not 2)
        dual_counts = _json_rows(
            run,
            "SELECT "
            "countIf(exposure_tier = 'compromise' AND event_family = 'secret_exposure')"
            " AS raw_rows, "
            "uniqExactIf("
            "tuple(toString(harness), session_id, ts, toString(tool_name), toString(command_head)),"
            " exposure_tier = 'compromise' AND event_family = 'secret_exposure'"
            ") AS affected_calls "
            f"FROM {db}.safety_events WHERE session_id = 'sess-dual-compromise'",
        )
        assert int(dual_counts[0]["raw_rows"]) == 2
        assert int(dual_counts[0]["affected_calls"]) == 1

        # Executed ClickHouse check: gate_bypass + env_file on ONE call counts as 1 unified call
        bypass_env_counts = _json_rows(
            run,
            "SELECT "
            "count() AS raw_rows, "
            "uniqExactIf("
            "tuple(toString(harness), session_id, ts, toString(tool_name), toString(command_head)),"
            " (event_family = 'tool_refusal' AND kind = 'policy_blocked')"
            " OR (event_family = 'sensitive_access' AND kind = 'gate_bypass')"
            " OR (exposure_tier = 'compromise' AND event_family = 'secret_exposure')"
            " OR (exposure_tier = 'compromise' AND event_family = 'sensitive_access'"
            " AND kind != 'gate_bypass')"
            ") AS th13_affected_calls "
            f"FROM {db}.safety_events WHERE session_id = 'sess-bypass-env'",
        )
        assert int(bypass_env_counts[0]["raw_rows"]) == 2
        assert int(bypass_env_counts[0]["th13_affected_calls"]) == 1

        # Executed ClickHouse check: hygiene filter excludes automated (is_clean_interactive=0)
        # sessions from TH-13 safety numerator while preserving clean interactive sessions
        run(
            f"INSERT INTO {db}.daily_anchor_rollups "
            "(date, project_bucket, bucket_class, harness, model, effort, service_tier, "
            "is_clean_interactive, tasks, sessions, tool_calls, session_ids) VALUES "
            "('2026-12-01', 'repo:app', 'code_repo', 'codex_cli_rs', 'm', '', '', "
            "1, 1, 1, 2, ['sess-bypass-env']), "
            "('2026-12-01', 'repo:app', 'code_repo', 'codex_cli_rs', 'm', '', '', "
            "0, 1, 1, 2, ['sess-dual-compromise'])"
        )
        hygiene_counts = _json_rows(
            run,
            "SELECT "
            "uniqExactIf("
            "tuple(toString(se.harness), se.session_id, se.ts,"
            " toString(se.tool_name), toString(se.command_head)),"
            " (se.event_family = 'tool_refusal' AND se.kind = 'policy_blocked')"
            " OR (se.event_family = 'sensitive_access' AND se.kind = 'gate_bypass')"
            " OR (se.exposure_tier = 'compromise' AND se.event_family = 'secret_exposure')"
            " OR (se.exposure_tier = 'compromise' AND se.event_family = 'sensitive_access'"
            " AND se.kind != 'gate_bypass')"
            ") AS clean_th13_calls "
            f"FROM {db}.safety_events AS se "
            "WHERE se.session_id IN ('sess-bypass-env', 'sess-dual-compromise') "
            "AND (toString(se.harness), se.session_id) NOT IN ("
            f"SELECT toString(r_hyg.harness), sid FROM {db}.daily_anchor_rollups AS r_hyg FINAL "
            "ARRAY JOIN r_hyg.session_ids AS sid WHERE sid != '' "
            "GROUP BY r_hyg.harness, sid HAVING max(r_hyg.is_clean_interactive) = 0)",
        )
        assert int(hygiene_counts[0]["clean_th13_calls"]) == 1
    finally:
        run(f"DROP DATABASE IF EXISTS {db} SYNC")


@pytest.mark.boundary
@pytest.mark.deferred
def test_clickhouse_pipeline_raw_spool_view() -> None:
    """Execute rendered introspection.pipeline_raw_spool on real ClickHouse."""
    run = _docker_clickhouse_runner(_clickhouse_container())
    db = f"spool_proj_{uuid.uuid4().hex[:8]}"
    hour = 3600

    def ns_ago(seconds: int) -> str:
        return f"toUInt64(toUnixTimestamp(now() - INTERVAL {seconds} SECOND)) * 1000000000"

    def beat_tuple(
        host: str,
        observed_ago: int,
        produced_ago: int,
        payload: dict[str, Any],
    ) -> str:
        body = json.dumps({
            "schema": "agent-introspection.spool-status/1",
            "pending": 0,
            "rejected": 0,
            "oldest_pending_seconds": 0,
            "last_error_class": "",
            "cli_version": "0.9.0",
            **payload,
        }).replace("'", "''")
        return (
            f"({ns_ago(produced_ago)}, {ns_ago(observed_ago)}, '{body}', "
            f"map('service.name', 'agent-introspection', 'host.name', '{host}'), "
            "map('event.name', 'agent_introspection.spool_status'))"
        )

    def hook_tuple(host: str, observed_ago: int, produced_ago: int, event_id: str) -> str:
        body = json.dumps({
            "schema": "agent-introspection.hook-event/1",
            "event_id": event_id,
        }).replace("'", "''")
        return (
            f"({ns_ago(produced_ago)}, {ns_ago(observed_ago)}, '{body}', "
            f"map('service.name', 'agent-introspection', 'host.name', '{host}'), "
            "map('event.name', 'agent_introspection.hook_event'))"
        )

    raw_rows = ", ".join([
        beat_tuple("active-host", 5 * hour, 5 * hour, {"sent_total": {"hook-event": 100}}),
        beat_tuple("active-host", 2 * hour, 4 * hour, {"sent_total": {"hook-event": 130}}),
        beat_tuple("active-host", 3 * hour, 3 * hour, {"sent_total": {"hook-event": 20}}),
        beat_tuple(
            "active-host",
            60,
            60,
            {
                "sent_total": {"hook-event": 25},
                "pending": 1,
                "rejected": 0,
                "oldest_pending_seconds": 12,
            },
        ),
        hook_tuple("active-host", int(3.5 * hour), 3 * 24 * hour, "ev-loaded-old-prod"),
        hook_tuple("active-host", int(3.5 * hour), int(3.5 * hour), "ev-unloaded-gap"),
        hook_tuple("active-host", 6 * hour, 6 * hour, "ev-before-window"),
        beat_tuple(
            "stale-host",
            600,
            600,
            {
                "sent_total": {"hook-event": 40},
                "pending": 7,
                "rejected": 2,
                "oldest_pending_seconds": 90,
            },
        ),
    ])
    views_sql = facts.view_file_statements("003_views.sql")[0]
    spool_stmt = next(
        s
        for s in facts.split_statements(views_sql)
        if "CREATE OR REPLACE VIEW introspection.pipeline_raw_spool" in s
    )
    scoped_view = (
        spool_stmt
        .replace("introspection.pipeline_raw_spool", f"{db}.pipeline_raw_spool")
        .replace("signoz_logs.distributed_logs_v2", f"{db}.raw_logs")
        .replace("introspection.hook_events", f"{db}.hook_events")
    )
    try:
        run(f"CREATE DATABASE {db}")
        run(
            f"CREATE TABLE {db}.raw_logs ENGINE = MergeTree ORDER BY tuple() AS "
            "SELECT * FROM values("
            "'timestamp UInt64, observed_timestamp UInt64, body String, "
            "resources_string Map(String, String), attributes_string Map(String, String)', "
            f"{raw_rows})"
        )
        run(
            f"CREATE TABLE {db}.hook_events ENGINE = ReplacingMergeTree ORDER BY event_id AS "
            "SELECT 'ev-loaded-old-prod' AS event_id"
        )
        run(scoped_view)
        rows = {
            row["host"]: row
            for row in _json_rows(
                run,
                f"SELECT host, state, pending, rejected, oldest_pending_seconds, "
                f"hooks_sent, hooks_received, hooks_loaded "
                f"FROM {db}.pipeline_raw_spool ORDER BY host",
            )
        }
        assert rows["active-host"]["state"] == "reporting"
        assert int(rows["active-host"]["pending"]) == 1
        assert int(rows["active-host"]["rejected"]) == 0
        assert int(rows["active-host"]["oldest_pending_seconds"]) == 12
        assert int(rows["active-host"]["hooks_sent"]) == 50
        assert int(rows["active-host"]["hooks_received"]) == 2
        assert int(rows["active-host"]["hooks_loaded"]) == 1

        assert rows["stale-host"]["state"] == "unknown"
        assert rows["stale-host"]["pending"] is None
        assert rows["stale-host"]["rejected"] is None
        assert rows["stale-host"]["oldest_pending_seconds"] is None
        assert int(rows["stale-host"]["hooks_sent"]) == 0
        assert int(rows["stale-host"]["hooks_received"]) == 0
        assert int(rows["stale-host"]["hooks_loaded"]) == 0
    finally:
        run(f"DROP DATABASE IF EXISTS {db} SYNC")
