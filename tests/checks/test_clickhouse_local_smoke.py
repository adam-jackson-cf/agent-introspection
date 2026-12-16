from __future__ import annotations

import re
from datetime import UTC, datetime
from pathlib import Path

import pytest

from checks import clickhouse_local_smoke as smoke


def test_ddl_assembly_includes_all_tables_views_snapshots_and_omits_refresh_mvs() -> None:
    statements = smoke.build_ddl_statements()
    joined = "\n".join(statements)

    assert len(statements) > 25
    assert "signoz_traces.distributed_signoz_index_v3" in joined
    assert "signoz_logs.distributed_logs_v2" in joined
    assert "CREATE TABLE IF NOT EXISTS introspection.spans" in joined
    assert "CREATE TABLE IF NOT EXISTS introspection.logs" in joined
    assert "CREATE TABLE IF NOT EXISTS introspection.hook_events" in joined
    assert "CREATE TABLE IF NOT EXISTS introspection.canonical_events" in joined
    assert "CREATE TABLE IF NOT EXISTS introspection.prompt_labels" in joined
    assert "CREATE TABLE IF NOT EXISTS introspection.probe_runs" in joined
    assert "CREATE OR REPLACE TABLE introspection.harnesses" in joined
    assert "CREATE TABLE introspection.session_buckets_cache" in joined
    assert "CREATE VIEW introspection.task_diagnostics_snapshot" in joined
    assert "CREATE VIEW introspection.safety_events_snapshot" in joined
    assert "CREATE TABLE IF NOT EXISTS introspection.daily_anchor_rollups" in joined

    for stmt in statements:
        assert "SQL SECURITY DEFINER" not in stmt
        assert "DEFINER = CURRENT_USER" not in stmt
        assert not re.match(
            r"^\s*CREATE\s+(?:OR\s+REPLACE\s+)?MATERIALIZED\s+VIEW\b[\s\S]*?\bREFRESH\b",
            stmt,
            re.IGNORECASE,
        )


def test_seed_statements_cover_all_harnesses_subagents_and_safety() -> None:
    fixed_now = datetime(2026, 12, 16, 12, 0, 0, tzinfo=UTC)
    seeds = smoke.build_seed_statements(now=fixed_now)
    joined = "\n".join(seeds)

    for harness in ("claude-code", "codex_exec", "oh-my-pi", "antigravity-cli"):
        assert harness in joined
    assert '"is_subagent":true' in joined
    assert "deny_secret_read" in joined
    assert "INSERT INTO introspection.session_buckets_cache" in joined
    assert "INSERT INTO introspection.daily_anchor_rollups" in joined

    usage_idx = next(i for i, s in enumerate(seeds) if "introspection.usage_events_recent" in s)
    diag_idx = next(i for i, s in enumerate(seeds) if "introspection.task_diagnostics_recent" in s)
    safety_idx = next(i for i, s in enumerate(seeds) if "introspection.safety_events_recent" in s)
    assert usage_idx < diag_idx
    assert usage_idx < safety_idx


def test_substitute_placeholders_handles_known_and_unknown_typed_params() -> None:
    fixed_now = datetime(2026, 12, 16, 12, 0, 0, tzinfo=UTC)
    template = (
        "SELECT * FROM introspection.tool_calls_snapshot "
        "WHERE ts >= {start:DateTime64(3, 'UTC')} AND ts < {end:DateTime64(3, 'UTC')} "
        "AND harness = {harness:String} AND session_id = {session:String} "
        "AND count_col >= {custom_int:Int64} AND ratio >= {custom_float:Float64} "
        "AND day >= {custom_date:Date} AND tag = {custom_str:String} "
        "LIMIT {limit:UInt32} OFFSET {offset:UInt32}"
    )
    rendered = smoke.substitute_placeholders(template, now=fixed_now)
    assert not re.search(r"\{[A-Za-z0-9_]+:[^}]+\}", rendered)
    assert "toDateTime64('2026-11-16 12:00:00.000', 3, 'UTC')" in rendered
    assert "toDateTime64('2026-12-17 12:00:00.000', 3, 'UTC')" in rendered
    assert "'claude-code'" in rendered
    assert "toUInt32(50)" in rendered
    assert "count_col >= 0" in rendered
    assert "ratio >= 0.0" in rendered
    assert "day >= today()" in rendered
    assert "tag = ''" in rendered


def test_collect_smoke_queries_extracts_views_dashboard_and_diagnosis() -> None:
    views = smoke.extract_view_names()
    assert "introspection.usage_events" in views
    assert "introspection.session_buckets" in views
    assert "introspection.instruction_loads" in views
    assert "introspection.safety_events" in views
    assert "introspection.task_diagnostics" in views

    diag = smoke.build_diagnosis_queries()
    assert "diagnosis:task_where:default" in diag
    assert "diagnosis:rollup_where:default" in diag
    assert "diagnosis:attribution_guard:all" in diag

    fake_dashboard = {
        "view:overview:calendar:kpi": (
            "SELECT 1 WHERE harness = {harness:String} FORMAT JSONEachRow"
        ),
        "view:overview:active:kpi": "SELECT 1 WHERE harness = {harness:String}",
    }
    collected = smoke.collect_smoke_queries(
        scope="all",
        include_dashboard=True,
        dashboard_extractor=lambda: fake_dashboard,
    )
    names = [name for name, _ in collected]
    assert "view:introspection.task_diagnostics" in names
    assert "diagnosis:attribution_guard:all" in names
    assert "view:overview:calendar:kpi" in names
    assert "view:overview:active:kpi" not in names
    for _, sql in collected:
        assert "FORMAT JSONEachRow" not in sql


def test_validate_queries_reports_invalid_sql_and_explain_only(tmp_path: Path) -> None:
    executed: list[str] = []

    def fake_exec(_db_dir: Path, sql: str) -> None:
        executed.append(sql)
        if "SELECT harness FROM introspection.session_buckets_cache" in sql:
            raise RuntimeError(
                "DB::Exception: Missing columns: 'harness' while processing query "
                "(UNKNOWN_IDENTIFIER)"
            )
        if "FAIL_EXEC" in sql and not sql.startswith("EXPLAIN "):
            raise RuntimeError("DB::Exception: Division by zero")

    queries = [
        ("bad:session_buckets_harness", "SELECT harness FROM introspection.session_buckets_cache"),
        ("bad:exec_only", "SELECT 1 AS FAIL_EXEC"),
        ("ok:simple", "SELECT 1"),
    ]
    failures = smoke.validate_queries(fake_exec, tmp_path, queries, explain_only=False)
    assert len(failures) == 2
    assert failures[0].name == "bad:session_buckets_harness"
    assert failures[0].stage == "explain"
    assert "UNKNOWN_IDENTIFIER" in failures[0].error
    assert "session_buckets_cache" in failures[0].sql_preview
    assert failures[1].name == "bad:exec_only"
    assert failures[1].stage == "execute"
    assert "Division by zero" in failures[1].error

    executed.clear()
    explain_only_failures = smoke.validate_queries(fake_exec, tmp_path, queries, explain_only=True)
    assert [f.name for f in explain_only_failures] == ["bad:session_buckets_harness"]
    assert all(sql.startswith("EXPLAIN ") for sql in executed)


def test_find_clickhouse_local_and_skip_vs_require_binary(
    capsys: pytest.CaptureFixture[str],
) -> None:
    assert smoke.find_clickhouse_local(
        lambda name: "/opt/homebrew/bin/clickhouse" if name == "clickhouse" else None
    ) == ["/opt/homebrew/bin/clickhouse", "local"]
    assert smoke.find_clickhouse_local(
        lambda name: "/usr/bin/clickhouse-local" if name == "clickhouse-local" else None
    ) == ["/usr/bin/clickhouse-local"]
    assert smoke.find_clickhouse_local(lambda _: None) is None

    skip_rc = smoke.main([], which=lambda _: None)
    assert skip_rc == 0
    assert "SKIP" in capsys.readouterr().out

    fail_rc = smoke.main(["--require-binary"], which=lambda _: None)
    assert fail_rc == 2
    assert "clickhouse local binary not found" in capsys.readouterr().err


def test_main_runs_ddl_seed_and_queries_with_fake_executor(
    tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    seen: list[str] = []

    def fake_exec(db_dir: Path, sql: str) -> None:
        assert db_dir == tmp_path
        seen.append(sql)

    rc = smoke.main(
        ["--only", "diagnosis", "--keep-dir", str(tmp_path)],
        executor=fake_exec,
    )
    assert rc == 0
    assert "checks.clickhouse_local_smoke: OK" in capsys.readouterr().out

    ddl_count = sum(1 for stmt in smoke.build_ddl_statements() if stmt.strip())
    seed_count = sum(1 for stmt in smoke.build_seed_statements() if stmt.strip())
    ddl_calls = seen[:ddl_count]
    seed_calls = seen[ddl_count : ddl_count + seed_count]
    query_calls = seen[ddl_count + seed_count :]

    assert any("CREATE DATABASE IF NOT EXISTS introspection" in sql for sql in ddl_calls)
    assert any(sql.startswith("INSERT INTO introspection.spans") for sql in seed_calls)

    json_seed_calls = [sql for sql in seed_calls if "FORMAT JSONEachRow" in sql]
    assert len(json_seed_calls) >= 4
    for sql in json_seed_calls:
        assert sql.count("FORMAT JSONEachRow") == 1
        assert not sql.rstrip().endswith(";")

    assert any(sql.startswith("EXPLAIN SELECT") for sql in query_calls)
    assert any(sql.endswith("FORMAT Null") for sql in query_calls)


def test_run_batch_skips_empty_statements_and_reports_failing_statement(tmp_path: Path) -> None:
    executed: list[str] = []

    def fake_exec(_db_dir: Path, sql: str) -> None:
        executed.append(sql)
        if "BAD_STMT" in sql:
            raise RuntimeError("DB::Exception: Cannot parse input")

    failure = smoke._run_batch(
        fake_exec,
        tmp_path,
        [
            "   ",
            'INSERT INTO introspection.spans FORMAT JSONEachRow\n{"harness":"claude-code"}',
            'INSERT INTO introspection.logs FORMAT JSONEachRow\n{"BAD_STMT":true}',
            "SELECT 1",
        ],
        "seed",
    )
    assert failure is not None
    assert failure.stage == "seed"
    assert failure.name == "seed[3]"
    assert "Cannot parse input" in failure.error
    assert "BAD_STMT" in failure.sql_preview
    assert len(executed) == 2
    assert executed[0].count("FORMAT JSONEachRow") == 1
    assert not executed[0].endswith(";")


@pytest.mark.boundary
def test_extract_dashboard_queries_real_bun_exporter() -> None:
    extracted = smoke.extract_dashboard_queries()
    assert len(extracted) >= 100
    expected_views = (
        "overview",
        "verification",
        "instruction",
        "tools",
        "models",
        "context",
        "friction",
        "cost",
        "safety",
        "pipeline",
    )
    for view_id in expected_views:
        assert any(k.startswith(f"view:{view_id}:") for k in extracted), f"missing view:{view_id}"
    assert any(k.startswith("session:") for k in extracted)
    assert any(k.startswith("facet:") for k in extracted)

    for name, raw_sql in extracted.items():
        rendered = smoke.substitute_placeholders(raw_sql)
        assert not re.search(r"\{[A-Za-z0-9_]+:[^}]+\}", rendered), (
            f"unsubstituted placeholder in {name}"
        )
