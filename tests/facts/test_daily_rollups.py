from __future__ import annotations

import json
import os
import re
import subprocess
from dataclasses import dataclass
from datetime import UTC, date, datetime, timedelta
from typing import Any

import pytest

from agent_introspection.diagnosis import theme_queries, theme_rollups
from agent_introspection.facts import rollups as facts_rollups, store as facts
from tests.support.repo_paths import REPO_ROOT

CONTAINER_SETTING = "AGENT_INTROSPECTION_TEST_CLICKHOUSE"

REQUIRED_ROLLUP_COLUMNS = (
    "date",
    "project_bucket",
    "bucket_class",
    "harness",
    "model",
    "effort",
    "service_tier",
    "is_clean_interactive",
    "tasks",
    "sessions",
    "structural_clean_tasks",
    "edited_source_tasks",
    "verified_tasks",
    "abandoned_red_verify_tasks",
    "ended_on_failed_tool_tasks",
    "post_edit_vcs_diff_tasks",
    "error_burst_tasks",
    "edit_ping_pong_tasks",
    "tool_calls",
    "failed_tool_calls",
    "verify_calls",
    "zero_edit_verify_flakes",
    "duplicate_exact_rereads",
    "compaction_count",
    "inferred_compaction_count",
    "sidecar_judge_calls",
    "sidecar_judge_seconds",
    "sidecar_judge_cost_usd",
    "cost_usd",
    "subagent_cost_usd",
    "failure_recovery_seconds",
    "failure_recovery_tokens",
    "cache_creation_5m_tokens",
    "cache_creation_1h_tokens",
    "labelled_tasks",
    "corrected_next_tasks",
    "corrected_next_den",
    "assistant_friction_next_tasks",
    "env_friction_next_tasks",
    "proactive_gap_next_tasks",
    "proactive_gap_next_den",
    "refreshed_at",
    "errored_tasks",
    "interrupted_tasks",
    "steered_tasks",
    "frustrated_next_tasks",
    "ignored_instruction_tasks",
    "missed_context_tasks",
    "instruction_load_calls",
    "cache_cliff_tasks",
    "input_tokens",
    "cached_input",
    "cache_creation_input",
    "delegated_tasks",
    "delegated_errored_tasks",
    "delegations",
    "errored_cost_usd",
    "structural_clean_cost_usd",
    "verified_edit_cost_usd",
    "gate_bypasses",
    "gate_bypass_tasks",
    "policy_blocked_calls",
    "env_failure_calls",
    "env_failure_tasks",
    "build_compile_errors",
    "sidecar_judge_fired",
    "v2_labelled_tasks",
    "unclassified_correction_tasks",
    "duration_seconds",
    "model_steps",
    "reasoning_tokens",
    "runtime_errors",
    "assistant_correction_next_tasks",
    "output_tokens",
    "subagent_tokens",
    "errored_tokens",
    "structural_clean_tokens",
    "verified_edit_tokens",
    "explicit_outcome_calls",
    "steer_observed_tasks",
    "interrupt_observed_tasks",
    "cache_write_observed_tasks",
    "v2_followup_labelled_tasks",
    "v2_followup_corrected_tasks",
    "v2_assistant_correction_next_tasks",
    "session_ids",
)

V2_ADDED_ROLLUP_COLUMNS: tuple[tuple[str, str], ...] = (
    ("errored_tasks", "UInt64"),
    ("interrupted_tasks", "UInt64"),
    ("steered_tasks", "UInt64"),
    ("frustrated_next_tasks", "UInt64"),
    ("ignored_instruction_tasks", "UInt64"),
    ("missed_context_tasks", "UInt64"),
    ("instruction_load_calls", "UInt64"),
    ("cache_cliff_tasks", "UInt64"),
    ("input_tokens", "UInt64"),
    ("cached_input", "UInt64"),
    ("cache_creation_input", "UInt64"),
    ("delegated_tasks", "UInt64"),
    ("delegated_errored_tasks", "UInt64"),
    ("delegations", "UInt64"),
    ("errored_cost_usd", "Float64"),
    ("structural_clean_cost_usd", "Float64"),
    ("verified_edit_cost_usd", "Float64"),
    ("gate_bypasses", "UInt64"),
    ("gate_bypass_tasks", "UInt64"),
    ("policy_blocked_calls", "UInt64"),
    ("env_failure_calls", "UInt64"),
    ("env_failure_tasks", "UInt64"),
    ("build_compile_errors", "UInt64"),
    ("sidecar_judge_fired", "UInt64"),
    ("v2_labelled_tasks", "UInt64"),
    ("unclassified_correction_tasks", "UInt64"),
    ("duration_seconds", "Float64"),
    ("model_steps", "UInt64"),
    ("reasoning_tokens", "UInt64"),
    ("runtime_errors", "UInt64"),
    ("assistant_correction_next_tasks", "UInt64"),
    ("output_tokens", "UInt64"),
    ("subagent_tokens", "UInt64"),
    ("errored_tokens", "UInt64"),
    ("structural_clean_tokens", "UInt64"),
    ("verified_edit_tokens", "UInt64"),
    ("explicit_outcome_calls", "UInt64"),
    ("steer_observed_tasks", "UInt64"),
    ("interrupt_observed_tasks", "UInt64"),
    ("cache_write_observed_tasks", "UInt64"),
    ("v2_followup_labelled_tasks", "UInt64"),
    ("v2_followup_corrected_tasks", "UInt64"),
    ("v2_assistant_correction_next_tasks", "UInt64"),
    ("session_ids", "Array(String)"),
)


def _rollup_sql_statements() -> list[str]:
    return facts.rollup_statements()


def _refresher_settings(ddl: str) -> dict[str, str]:
    clause = ddl.rsplit("SETTINGS ", 1)[1]
    return dict(part.split(" = ", 1) for part in clause.split(", "))


def test_daily_rollups_table_is_non_destructive_and_declares_all_columns() -> None:
    install = facts.install_statements()
    protected = ("spans", "logs", "hook_events", "prompt_labels", "daily_anchor_rollups")
    for statement in install:
        for table in protected:
            assert not re.search(
                rf"DROP\s+TABLE\s+(?:IF\s+EXISTS\s+)?introspection\.{table}\b",
                statement,
                re.IGNORECASE,
            )
            assert not re.search(
                rf"CREATE\s+OR\s+REPLACE\s+TABLE\s+introspection\.{table}\b",
                statement,
                re.IGNORECASE,
            )

    rollup_stmts = _rollup_sql_statements()
    create_idx = next(i for i, s in enumerate(rollup_stmts) if "CREATE TABLE IF NOT EXISTS" in s)
    create_table = rollup_stmts[create_idx]
    assert "introspection.daily_anchor_rollups" in create_table
    assert "ENGINE = ReplacingMergeTree(refreshed_at)" in create_table
    assert "PARTITION BY toYYYYMM(date)" in create_table
    for key_col in (
        "date",
        "project_bucket",
        "bucket_class",
        "harness",
        "model",
        "effort",
        "service_tier",
        "is_clean_interactive",
    ):
        assert re.search(rf"ORDER BY \([^)]*\b{key_col}\b", create_table, re.DOTALL)
    for column in REQUIRED_ROLLUP_COLUMNS:
        assert re.search(rf"\b{column}\b", create_table), f"missing column {column}"
    for col, col_type in V2_ADDED_ROLLUP_COLUMNS:
        default_val = "[]" if col_type.startswith("Array(") else "0"
        alter = (
            "ALTER TABLE introspection.daily_anchor_rollups "
            f"ADD COLUMN IF NOT EXISTS {col} {col_type} DEFAULT {default_val}"
        )
        alter_idx = next((i for i, s in enumerate(rollup_stmts) if alter in s), -1)
        assert alter_idx > create_idx, f"missing in-place ALTER TABLE for {col}"


def test_rollup_refreshers_respect_schedule_memory_cap_and_append_semantics() -> None:
    statements = _rollup_sql_statements()
    refreshers = [s for s in statements if s.startswith("CREATE MATERIALIZED VIEW")]
    assert len(refreshers) == 2
    by_name = {
        re.search(r"introspection\.(\w+)", ddl).group(1): ddl  # type: ignore[union-attr]
        for ddl in refreshers
    }
    assert set(by_name) == {facts.ROLLUP_HISTORY_REFRESHER, facts.ROLLUP_TODAY_REFRESHER}

    today_ddl = by_name[facts.ROLLUP_TODAY_REFRESHER]
    assert "REFRESH EVERY 1 HOUR OFFSET 39 MINUTE" in today_ddl
    assert "DEPENDS ON introspection.refresh_task_diagnostics_recent" in today_ddl
    assert f"SETTINGS {facts.SWEEP_RETRY_SETTINGS}" in today_ddl
    assert "APPEND TO introspection.daily_anchor_rollups EMPTY" in today_ddl
    assert "WHERE toDate(start_ts, 'UTC') >= toDate(now64(9) - INTERVAL 2 DAY, 'UTC')" in today_ddl
    assert (
        "WHERE date >= toDate(now64(9) - INTERVAL 2 DAY, 'UTC') "
        f"AND {facts.ROLLUP_NON_EMPTY_PREDICATE}"
    ) in today_ddl
    assert "additional_table_filters" not in today_ddl

    history_ddl = by_name[facts.ROLLUP_HISTORY_REFRESHER]
    assert f"REFRESH EVERY 1 DAY OFFSET {facts.ROLLUP_HISTORY_OFFSET_MINUTES} MINUTE" in history_ddl
    assert (
        "DEPENDS ON introspection.refresh_task_diagnostics_history, "
        "introspection.refresh_task_diagnostics_recent"
    ) in history_ddl
    assert f"SETTINGS {facts.HISTORY_RETRY_SETTINGS}" in history_ddl
    assert "APPEND TO introspection.daily_anchor_rollups EMPTY" in history_ddl
    assert (
        f"WHERE toDate(start_ts, 'UTC') >= "
        f"toDate(now64(9) - INTERVAL {facts.ROLLUP_HISTORY_DAYS} DAY, 'UTC')"
    ) in history_ddl
    assert (
        f"WHERE date >= toDate(now64(9) - INTERVAL {facts.ROLLUP_HISTORY_DAYS} DAY, 'UTC') "
        f"AND {facts.ROLLUP_NON_EMPTY_PREDICATE}"
    ) in history_ddl
    assert "additional_table_filters" not in history_ddl

    for ddl in refreshers:
        assert "WITH new_groups AS (" in ddl
        where_section = ddl.split("FROM introspection.task_diagnostics_snapshot AS d", 1)[1].split(
            "GROUP BY", 1
        )[0]
        assert "is_subagent = 0" not in where_section
        assert "toUInt64(countIf(is_subagent = 0)) AS tasks" in ddl
        assert "toUInt64(uniqExactIf(session_id, is_subagent = 0)) AS sessions" in ddl
        assert "toFloat64(sum(d.cost_usd)) AS cost_usd" in ddl
        assert (
            "toFloat64(sum(if(is_subagent = 1, d.cost_usd, subagent_cost_usd))) "
            "AS subagent_cost_usd"
        ) in ddl
        assert "toUInt64(sumIf(runtime_errors, is_subagent = 0)) AS runtime_errors" in ddl
        assert "AS assistant_correction_next_tasks" in ddl
        assert "friction_target_next NOT IN ('environment_or_tooling', 'external_or_user')" in ddl
        assert (
            "toUInt64(sum(greatest(0.0, toFloat64(coalesce(d.output_tokens, 0))))) AS output_tokens"
            in ddl
        )
        assert "AS subagent_tokens" in ddl
        assert "AS errored_tokens" in ddl
        assert "AS structural_clean_tokens" in ddl
        assert "AS verified_edit_tokens" in ddl
        assert "LEFT ANTI JOIN new_groups" in ddl
        settings = _refresher_settings(ddl)
        ceiling = int(settings["max_memory_usage"])
        assert ceiling == facts.REFRESH_MAX_MEMORY
        assert ceiling <= 1536 * 1024 * 1024
        assert int(settings["max_bytes_before_external_group_by"]) <= ceiling // 2
        assert int(settings["max_bytes_before_external_sort"]) <= ceiling // 2
        assert "grace_hash" in settings["join_algorithm"]

    verify = facts.verify_statements(database="introspection_verify_42_1")
    verified_rollups = [
        s for s in verify if "refresh_daily_anchor_rollups_" in s and "REFRESH EVERY" in s
    ]
    assert len(verified_rollups) == 2
    assert all("REFRESH EVERY 1 YEAR OFFSET " in s for s in verified_rollups)
    assert all("introspection." not in s for s in verified_rollups)


def test_rollup_anti_join_zeros_vanished_groups_only_within_refresher_window() -> None:
    assert facts.ROLLUP_HISTORY_DAYS < facts.SNAPSHOT_DAYS
    assert facts.ROLLUP_HISTORY_DAYS == 89
    key_columns = (
        "date",
        "project_bucket",
        "bucket_class",
        "harness",
        "model",
        "effort",
        "service_tier",
        "is_clean_interactive",
    )
    by_name = {refresher.name: refresher for refresher in facts.ROLLUP_REFRESHERS}
    expected_days = {
        facts.ROLLUP_HISTORY_REFRESHER: facts.ROLLUP_HISTORY_DAYS,
        facts.ROLLUP_TODAY_REFRESHER: facts.ROLLUP_TODAY_DAYS,
    }
    for name, days in expected_days.items():
        ddl = facts.rollup_refresher_ddl(by_name[name])
        cutoff = f"toDate(now64(9) - INTERVAL {days} DAY, 'UTC')"
        assert f"WHERE toDate(start_ts, 'UTC') >= {cutoff}" in ddl
        assert f"FROM introspection.daily_anchor_rollups FINAL\n    WHERE date >= {cutoff}" in ddl
        assert f"AND {facts.ROLLUP_NON_EMPTY_PREDICATE}" in ddl
        for col in key_columns:
            assert f"existing.{col} = new_groups.{col}" in ddl
        tombstone_branch = ddl.split("UNION ALL", 1)[1]
        assert "toUInt64(0) AS tasks" in tombstone_branch
        for col in REQUIRED_ROLLUP_COLUMNS:
            assert re.search(rf"\bAS {col}\b", tombstone_branch), f"missing {col} in tombstone"


def test_rollup_select_matches_verified_numerator_to_edited_source_denominator() -> None:
    for refresher in facts.ROLLUP_REFRESHERS:
        ddl = facts.rollup_refresher_ddl(refresher)
        assert (
            "toUInt64(countIf(is_subagent = 0 AND edited_source_code = 1)) AS edited_source_tasks"
            in ddl
        )
        assert re.search(
            r"toUInt64\(countIf\(\s*"
            r"is_subagent = 0 AND edited_source_code = 1 AND verified_after_last_edit = 1"
            r"\s*\)\)\s+AS verified_tasks",
            ddl,
        )
        assert re.search(
            r"toUInt64\(countIf\(is_subagent = 0 AND edited_source_code = 1 "
            r"AND post_edit_vcs_diff = 1\)\)\s+AS post_edit_vcs_diff_tasks",
            ddl,
        )
        assert "countIf(verified_after_last_edit = 1)" not in ddl
        assert "countIf(post_edit_vcs_diff = 1)" not in ddl


def test_rollup_refreshers_are_wired_into_plan_named_status_and_backfill() -> None:
    known = facts.refresh_known_names()
    assert facts.ROLLUP_HISTORY_REFRESHER in known
    assert facts.ROLLUP_TODAY_REFRESHER in known

    plan = dict(facts.refresh_plan())
    assert plan[facts.ROLLUP_HISTORY_REFRESHER] == (
        "refresh_task_diagnostics_history",
        "refresh_task_diagnostics_recent",
    )
    assert plan[facts.ROLLUP_TODAY_REFRESHER] == ("refresh_task_diagnostics_recent",)

    ran: list[str] = []
    rollup_summary = json.dumps({
        "rows": 42,
        "active_days": 18,
        "min_date": "2026-09-01",
        "max_date": "2026-12-06",
    })

    def run(sql: str) -> str:
        ran.append(sql)
        if "daily_anchor_rollups FINAL WHERE tasks > 0 FORMAT JSONEachRow" in sql:
            return f"{rollup_summary}\n"
        if sql.startswith("SELECT count()"):
            return "3\n"
        return ""

    assert facts.refresh_named(run, facts.ROLLUP_TODAY_REFRESHER, lambda _s: None) == {
        "refreshed": facts.ROLLUP_TODAY_REFRESHER
    }
    assert f"SYSTEM REFRESH VIEW introspection.{facts.ROLLUP_TODAY_REFRESHER}" in ran

    st = facts.status(run)
    assert st["rollups"] == {
        "rows": 42,
        "active_days": 18,
        "min_date": "2026-09-01",
        "max_date": "2026-12-06",
    }

    ran.clear()
    facts.backfill(run, days=0, now=datetime(2026, 10, 1, 6, tzinfo=UTC))
    diag_hist = "SYSTEM REFRESH VIEW introspection.refresh_task_diagnostics_history"
    diag_recent = "SYSTEM REFRESH VIEW introspection.refresh_task_diagnostics_recent"
    hist_rollup = f"SYSTEM REFRESH VIEW introspection.{facts.ROLLUP_HISTORY_REFRESHER}"
    today_rollup = f"SYSTEM REFRESH VIEW introspection.{facts.ROLLUP_TODAY_REFRESHER}"
    assert diag_hist in ran
    assert diag_recent in ran
    assert hist_rollup in ran
    assert today_rollup in ran
    assert ran.index(diag_hist) < ran.index(hist_rollup)
    assert ran.index(diag_recent) < ran.index(today_rollup)
    assert f"SYSTEM WAIT VIEW introspection.{facts.ROLLUP_HISTORY_REFRESHER}" in ran
    assert f"SYSTEM WAIT VIEW introspection.{facts.ROLLUP_TODAY_REFRESHER}" in ran

    installed = facts.install(run, sleep=lambda _s: None)
    assert installed["rollups"] == [facts.ROLLUP_TABLE]


def test_rollup_archive_sql_replaces_snapshots_and_bounds_memory() -> None:
    archive_view = facts.rollup_archive_diagnostics_view_sql()
    assert "CREATE OR REPLACE VIEW introspection.task_diagnostics_archive AS" in archive_view
    assert "_snapshot" not in archive_view
    assert not re.search(r"\bintrospection\.session_buckets\b", archive_view)
    for view in facts.ROLLUP_ARCHIVE_VIEWS:
        assert f"introspection.{view}_archive" in archive_view
    hygiene_cutoff = "toDateTime64(addDays(toDate({hygiene_end:String}), 1), 9, 'UTC')"
    hygiene_filter = (
        "        FROM introspection.task_outcomes_archive\n"
        f"        WHERE start_ts < {hygiene_cutoff}\n"
        "    ),\n"
        "    task_windows AS ("
    )
    assert hygiene_filter in archive_view
    assert archive_view.count("{hygiene_end:String}") == 1
    task_windows_section = archive_view.split("task_windows AS (", 1)[1].split("task_trace_map", 1)[
        0
    ]
    assert "FROM introspection.task_outcomes_archive" in task_windows_section
    assert "hygiene_end" not in task_windows_section

    # Every archive view that references session_buckets must have an _archive_src view
    views_sql = facts.split_statements(facts.render_view_sql("003_views.sql"))
    sb_views = {
        view
        for view in facts.ROLLUP_ARCHIVE_VIEWS
        for stmt in views_sql
        if f"CREATE OR REPLACE VIEW introspection.{view} AS" in stmt
        and re.search(r"\bintrospection\.session_buckets\b", stmt)
    }
    assert sb_views == set(facts.ROLLUP_ARCHIVE_SESSION_BUCKET_VIEWS)
    for view in facts.ROLLUP_ARCHIVE_SESSION_BUCKET_VIEWS:
        src_sql = facts.rollup_archive_source_view_sql(view)
        assert f"CREATE OR REPLACE VIEW introspection.{view}_archive_src AS" in src_sql
        assert f"introspection.{facts.ROLLUP_ARCHIVE_SESSION_BUCKETS_TABLE}" in src_sql
        assert not re.search(r"\bintrospection\.session_buckets\b", src_sql)
    with pytest.raises(ValueError, match="unsupported archive source view"):
        facts.rollup_archive_source_view_sql("usage_events")

    setup = facts.rollup_archive_setup_statements()
    teardown = facts.rollup_archive_teardown_statements()
    sb_create = (
        f"CREATE TABLE introspection.{facts.ROLLUP_ARCHIVE_SESSION_BUCKETS_TABLE} "
        "ENGINE = MergeTree ORDER BY session_id "
        "EMPTY AS SELECT * FROM introspection.session_buckets"
    )
    assert sb_create in setup
    sb_create_idx = setup.index(sb_create)
    for view in facts.ROLLUP_ARCHIVE_SESSION_BUCKET_VIEWS:
        src_idx = next(
            i
            for i, stmt in enumerate(setup)
            if f"CREATE OR REPLACE VIEW introspection.{view}_archive_src AS" in stmt
        )
        assert sb_create_idx < src_idx
        assert f"DROP VIEW IF EXISTS introspection.{view}_archive_src" in teardown
    assert (
        f"DROP TABLE IF EXISTS introspection.{facts.ROLLUP_ARCHIVE_SESSION_BUCKETS_TABLE} SYNC"
        in teardown
    )

    for snapshot in facts.SNAPSHOTS:
        if snapshot.view in facts.ROLLUP_ARCHIVE_VIEWS:
            assert (
                f"CREATE TABLE introspection.{snapshot.view}_archive ENGINE = MergeTree"
                f" PARTITION BY toYYYYMMDD({snapshot.time_column}, 'UTC')"
                f" ORDER BY {snapshot.order_by}"
                f" EMPTY AS SELECT * FROM introspection.{snapshot.view}"
            ) in setup

    protected = ("spans", "logs", "hook_events", "prompt_labels", "daily_anchor_rollups")
    lifecycle = [*setup, *teardown]
    for statement in lifecycle:
        for table in protected:
            assert not re.search(
                rf"(?:DROP|TRUNCATE)\s+TABLE\s+(?:IF\s+EXISTS\s+)?introspection\.{table}\b",
                statement,
                re.IGNORECASE,
            )

    base = date(2026, 5, 1)
    assert facts.rollup_archive_context_window(base) == (
        base - timedelta(days=facts.SNAPSHOT_DAYS - 1),
        base,
    )
    assert not hasattr(facts, "rollup_archive_chunks")
    assert not hasattr(facts, "ROLLUP_ARCHIVE_CHUNK_DAYS")


def _expected_archive_selects(views: tuple[str, ...] | list[str]) -> list[str]:
    return [
        f"SELECT * FROM introspection.{view}_archive_src"
        if view in facts.ROLLUP_ARCHIVE_SESSION_BUCKET_VIEWS
        else f"SELECT * FROM introspection.{view}"
        for view in views
    ]


def _assert_raw_table_filters(settings: str, start_day: date, end_day: date) -> None:
    pad_start = f"{(start_day - timedelta(days=1)).isoformat()} 00:00:00"
    pad_end = f"{(end_day + timedelta(days=2)).isoformat()} 00:00:00"
    ts_bound = (
        f"ts >= toDateTime64(\\'{pad_start}\\', 9, \\'UTC\\') "
        f"AND ts < toDateTime64(\\'{pad_end}\\', 9, \\'UTC\\')"
    )
    hook_bound = (
        f"occurred_at >= toDateTime64(\\'{pad_start}\\', 6, \\'UTC\\') "
        f"AND occurred_at < toDateTime64(\\'{pad_end}\\', 6, \\'UTC\\')"
    )
    assert f"'introspection.spans': '{ts_bound}'" in settings
    assert f"'introspection.logs': '{ts_bound}'" in settings
    assert f"'introspection.hook_events': '{hook_bound}'" in settings
    assert f"'introspection.prompt_labels': '{ts_bound}'" in settings


def _assert_ctx_memory_settings(statement: str, ctx_start: date, ctx_end: date) -> None:
    settings = statement.rsplit("SETTINGS ", 1)[1]
    assert f"max_memory_usage = {facts.REFRESH_MAX_MEMORY}" in settings
    _assert_raw_table_filters(settings, ctx_start, ctx_end)


def _assert_drop_partitions(statements: list[str], day: date) -> None:
    partition = day.strftime("%Y%m%d")
    assert statements == [
        f"ALTER TABLE introspection.{view}_archive DROP PARTITION '{partition}'"
        for view in facts.ROLLUP_ARCHIVE_VIEWS
    ]


def _assert_day1_archive_statements(
    day1_sql: list[str],
    ctx_start: date,
    ctx_end: date,
    day2: date,
) -> None:
    n_views = len(facts.ROLLUP_ARCHIVE_VIEWS)
    assert [s for s in day1_sql if s.startswith("TRUNCATE TABLE ")] == [
        f"TRUNCATE TABLE introspection.{facts.ROLLUP_ARCHIVE_SESSION_BUCKETS_TABLE}"
    ]
    inserts = [s for s in day1_sql if s.startswith("INSERT INTO ")]
    # 1 session_buckets + (3 context days + 1 spillover day) * 4 views + 1 rollup insert
    assert len(inserts) == 1 + 4 * n_views + 1
    assert inserts[0].startswith(
        f"INSERT INTO introspection.{facts.ROLLUP_ARCHIVE_SESSION_BUCKETS_TABLE}\n"
        "SELECT * FROM introspection.session_buckets\n"
    )
    _assert_ctx_memory_settings(inserts[0], ctx_start, ctx_end)

    day_and_spill_inserts = inserts[1:-1]
    for statement in day_and_spill_inserts:
        settings_clause = statement.rsplit("SETTINGS ", 1)[1]
        assert f"max_memory_usage = {facts.REFRESH_MAX_MEMORY}" in settings_clause
        assert "max_threads = 2" in settings_clause
        assert "additional_table_filters = {'introspection.spans':" in settings_clause
        assert "'introspection.logs':" in settings_clause
        assert "'introspection.hook_events': 'occurred_at >=" in settings_clause
        assert "'introspection.prompt_labels': 'ts >=" in settings_clause
    assert [
        s.splitlines()[1] for s in day_and_spill_inserts[:n_views]
    ] == _expected_archive_selects(facts.ROLLUP_ARCHIVE_VIEWS)
    mid_inserts = day_and_spill_inserts[n_views : 2 * n_views]
    for marker in (
        "2026-06-15 00:00:00",
        "2026-06-16 00:00:00",
        "2026-06-14 00:00:00",
        "2026-06-17 00:00:00",
    ):
        assert marker in mid_inserts[0]

    spill_inserts = day_and_spill_inserts[-n_views:]
    assert [s.splitlines()[0] for s in spill_inserts] == [
        f"INSERT INTO introspection.{view}_archive" for view in facts.ROLLUP_ARCHIVE_VIEWS
    ]
    for statement in spill_inserts:
        assert "2026-07-02 00:00:00" in statement
        assert "2026-07-03 00:00:00" in statement

    rollup_insert = inserts[-1]
    assert rollup_insert.startswith("INSERT INTO introspection.daily_anchor_rollups\n")
    assert (
        "FROM introspection.task_diagnostics_archive(hygiene_end = '2026-07-01')" in rollup_insert
    )
    assert "WHERE toDate(start_ts, 'UTC') = toDate('2026-07-01')" in rollup_insert
    assert "toUInt64(countIf(is_subagent = 0)) AS tasks" in rollup_insert
    assert (
        f"WHERE date = toDate('2026-07-01') AND {facts.ROLLUP_NON_EMPTY_PREDICATE}" in rollup_insert
    )
    _assert_ctx_memory_settings(rollup_insert, ctx_start, ctx_end)

    # Spillover partition for day2 is dropped immediately after day1's rollup insert
    _assert_drop_partitions(day1_sql[-n_views:], day2)
    assert len([s for s in day1_sql if s.startswith("ALTER TABLE ")]) == n_views


def test_rollup_archive_day_statements_slide_partitioned_90d_window() -> None:
    day1 = date(2026, 7, 1)
    day2 = date(2026, 7, 2)
    day3 = date(2026, 7, 3)
    ctx_start, ctx_end = facts.rollup_archive_context_window(day1)
    assert ctx_start == day1 - timedelta(days=facts.SNAPSHOT_DAYS - 1)
    assert ctx_end == day1

    mid_day = date(2026, 6, 15)
    all_ctx_days = [ctx_start, mid_day, day1, day2, day3]
    day1_sql = facts.rollup_archive_day_statements(day1, all_ctx_days)
    _assert_day1_archive_statements(day1_sql, ctx_start, ctx_end, day2)

    # Advancing to day2 evicts ONLY expired ctx_start, reuses mid_day & day1, loads day2 + day3
    n_views = len(facts.ROLLUP_ARCHIVE_VIEWS)
    day2_sql = facts.rollup_archive_day_statements(day2, all_ctx_days, {ctx_start, mid_day, day1})
    _assert_drop_partitions(day2_sql[:n_views], ctx_start)
    _assert_drop_partitions(day2_sql[-n_views:], day3)
    day2_inserts = [s for s in day2_sql if s.startswith("INSERT INTO ")]
    # 1 session_buckets + (day2 + day3 spillover) * 4 views + 1 rollup insert
    assert len(day2_inserts) == 1 + 2 * n_views + 1
    assert all("2026-06-15 00:00:00" not in s.split("SETTINGS ", 1)[0] for s in day2_inserts[1:-1])
    assert all("2026-07-01 00:00:00" not in s.split("SETTINGS ", 1)[0] for s in day2_inserts[1:-1])
    assert all(">= toDateTime64('2026-07-02 00:00:00'" in s for s in day2_inserts[1 : 1 + n_views])
    assert all(">= toDateTime64('2026-07-03 00:00:00'" in s for s in day2_inserts[1 + n_views : -1])
    assert (
        "FROM introspection.task_diagnostics_archive(hygiene_end = '2026-07-02')"
        in day2_inserts[-1]
    )
    assert "WHERE toDate(start_ts, 'UTC') = toDate('2026-07-02')" in day2_inserts[-1]

    # Stale-only day with no raw context dates still truncates session_buckets and tombstones
    tombstone_only = facts.rollup_archive_day_statements(day1, [])
    assert [s for s in tombstone_only if s.startswith("TRUNCATE TABLE ")] == [
        f"TRUNCATE TABLE introspection.{facts.ROLLUP_ARCHIVE_SESSION_BUCKETS_TABLE}"
    ]
    assert not any(s.startswith("ALTER TABLE ") for s in tombstone_only)
    assert len([s for s in tombstone_only if s.startswith("INSERT INTO ")]) == 1


def test_backfill_daily_rollups_lifecycle_cleanup_and_validation() -> None:
    old_day = date(2026, 7, 10)
    ran: list[str] = []
    notes: list[str] = []

    def run_empty(sql: str) -> str:
        ran.append(sql)
        return ""

    empty_res = facts.backfill_daily_rollups(run_empty, start_date=old_day, end_date=old_day)
    assert empty_res == {
        "start_date": "2026-07-10",
        "end_date": "2026-07-10",
        "days_processed": 0,
        "dates": [],
    }
    assert len(ran) == 1

    ran.clear()

    def run_active(sql: str) -> str:
        ran.append(sql)
        if "SELECT DISTINCT toString(d) AS day" in sql:
            return '{"day": "2026-07-10"}\n{"day": "2026-09-01"}\n'
        return ""

    active_res = facts.backfill_daily_rollups(
        run_active,
        days=150,
        end_date=date(2026, 12, 7),
        progress=notes.append,
    )
    assert active_res == {
        "start_date": "2026-07-10",
        "end_date": "2026-12-07",
        "days_processed": 2,
        "dates": ["2026-07-10", "2026-09-01"],
    }
    assert notes == [
        "facts rollup backfill: 2026-07-10 (day 1/2)",
        "facts rollup backfill: 2026-09-01 (day 2/2)",
    ]
    assert sum("SELECT DISTINCT toString(d) AS day" in s for s in ran) == 1
    teardown = facts.rollup_archive_teardown_statements()
    assert ran[-len(teardown) :] == teardown

    # Cleanup runs even when a chunk statement raises FactsError
    failed_ran: list[str] = []

    def run_failing(sql: str) -> str:
        failed_ran.append(sql)
        if "SELECT DISTINCT toString(d) AS day" in sql:
            return '{"day": "2026-07-10"}\n'
        if sql.startswith("INSERT INTO introspection.daily_anchor_rollups"):
            raise facts.FactsError("oom boom")
        return ""

    with pytest.raises(facts.FactsError, match="rollup backfill failed for 2026-07-10"):
        facts.backfill_daily_rollups(run_failing, start_date=old_day, end_date=old_day)
    assert failed_ran[-len(teardown) :] == teardown

    with pytest.raises(ValueError, match="non-negative"):
        facts.backfill_daily_rollups(run_empty, days=-1)
    with pytest.raises(ValueError, match="specify days or start_date"):
        facts.backfill_daily_rollups(run_empty)
    with pytest.raises(ValueError, match="must not exceed"):
        facts.backfill_daily_rollups(run_empty, start_date=date(2026, 7, 11), end_date=old_day)


def test_install_migration_rebuilds_rollups_older_than_history_refresher() -> None:
    today = date(2026, 12, 8)
    archive_end = today - timedelta(days=facts.ROLLUP_HISTORY_DAYS + 1)
    ran: list[str] = []

    def run(sql: str) -> str:
        ran.append(sql)
        if "SELECT toString(min(date)) AS day" in sql:
            return '{"day": "2026-03-02"}\n'
        if "SELECT DISTINCT toString(d) AS day" in sql:
            return '{"day": "2026-03-02"}\n'
        return ""

    added = facts_rollups.rollup_migrated_columns()
    assert {"output_tokens", "subagent_tokens"} <= added
    current = {"date", "tasks", *added}

    assert facts.backfill_migrated_rollup_history(run, (), today=today) is None
    assert facts.backfill_migrated_rollup_history(run, current, today=today) is None
    assert ran == []

    result = facts.backfill_migrated_rollup_history(run, current - {"output_tokens"}, today=today)
    assert result is not None
    assert result["start_date"] == "2026-03-02"
    assert result["end_date"] == archive_end.isoformat()
    assert result["dates"] == ["2026-03-02"]
    assert any(s.startswith("INSERT INTO introspection.daily_anchor_rollups") for s in ran)
    active_sql = next(s for s in ran if "SELECT DISTINCT toString(d) AS day" in s)
    assert "daily_anchor_rollups" not in active_sql
    rollup_inserts = [
        s for s in ran if s.startswith("INSERT INTO introspection.daily_anchor_rollups")
    ]
    assert rollup_inserts
    # Rebuilt raw-backed archive dates MUST tombstone stale pre-reattribution keys
    assert all("LEFT ANTI JOIN new_groups" in s for s in rollup_inserts)


def test_install_migration_preserves_rollup_only_archive_days_without_raw_facts() -> None:
    today = date(2026, 12, 8)
    ran: list[str] = []

    def run_rollup_only(sql: str) -> str:
        ran.append(sql)
        if "SELECT toString(min(date)) AS day" in sql:
            return '{"day": "2026-03-02"}\n'
        if "SELECT DISTINCT toString(d) AS day" in sql:
            # No raw spans or logs remain for 2026-03-02; history survives only in rollups.
            return ""
        return ""

    added = facts_rollups.rollup_migrated_columns()
    current = {"date", "tasks", *added}
    result = facts.backfill_migrated_rollup_history(
        run_rollup_only, current - {"session_ids"}, today=today
    )
    assert result is not None
    assert result["days_processed"] == 0
    assert result["dates"] == []
    active_sql = next(s for s in ran if "SELECT DISTINCT toString(d) AS day" in s)
    assert "FROM introspection.spans" in active_sql
    assert "FROM introspection.logs" in active_sql
    assert "daily_anchor_rollups" not in active_sql
    assert not any(s.startswith("INSERT INTO introspection.daily_anchor_rollups") for s in ran)


def test_backfill_past_history_window_runs_archive_rollup_backfill() -> None:
    ran: list[str] = []

    def run(sql: str) -> str:
        ran.append(sql)
        if sql.startswith("SELECT count()"):
            return "1\n"
        if "SELECT DISTINCT toString(d) AS day" in sql:
            return '{"day": "2026-07-10"}\n'
        return ""

    facts.backfill(run, days=150, now=datetime(2026, 12, 7, 6, tzinfo=UTC))

    assert any("SELECT DISTINCT toString(d) AS day" in s for s in ran)
    assert any("FROM introspection.task_diagnostics_archive" in s for s in ran)
    archive_inserts = [
        s for s in ran if s.startswith("INSERT INTO introspection.daily_anchor_rollups")
    ]
    assert archive_inserts
    assert all("LEFT ANTI JOIN new_groups" in s for s in archive_inserts)
    assert "SYSTEM REFRESH VIEW introspection.refresh_task_diagnostics_history" in ran
    assert "SYSTEM REFRESH VIEW introspection.refresh_task_diagnostics_recent" in ran
    assert f"SYSTEM REFRESH VIEW introspection.{facts.ROLLUP_HISTORY_REFRESHER}" in ran
    assert f"SYSTEM REFRESH VIEW introspection.{facts.ROLLUP_TODAY_REFRESHER}" in ran


def test_rollup_refreshers_skip_when_task_diagnostics_fails() -> None:
    def failing(sql: str) -> str:
        if sql == "SYSTEM WAIT VIEW introspection.refresh_task_diagnostics_recent":
            raise facts.FactsError("diagnostics boom")
        return ""

    with pytest.raises(facts.FactsError) as raised:
        facts.refresh_snapshots(failing, sleep=lambda _s: None)

    message = str(raised.value)
    assert (
        f"refresh of {facts.ROLLUP_HISTORY_REFRESHER} skipped: "
        "refresh_task_diagnostics_recent failed"
    ) in message
    assert (
        f"refresh of {facts.ROLLUP_TODAY_REFRESHER} skipped: refresh_task_diagnostics_recent failed"
    ) in message


def test_retired_trend_views_removed_from_rollups_and_dropped_on_install() -> None:
    statements = _rollup_sql_statements()
    for view in ("daily_anchor_trends_calendar", "daily_anchor_trends_active"):
        assert not any(view in stmt for stmt in statements), f"retired view {view} still in rollups"
        drop_stmt = f"DROP VIEW IF EXISTS introspection.{view}"
        assert drop_stmt in facts.RETIRED_OBJECTS
        assert drop_stmt in facts.install_statements()


def _clickhouse_container() -> str:
    container = os.environ.get(CONTAINER_SETTING)
    if not container:
        pytest.fail(
            f"{CONTAINER_SETTING} names no ClickHouse container; run "
            "bash checks/run.sh install, which starts one"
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
                raise facts.FactsError(result.stderr.strip() or f"exit {result.returncode}")
            outputs.append(result.stdout)
        return "".join(outputs)

    return run


@dataclass(frozen=True)
class _DaySpec:
    tasks: int = 2
    tool_calls: int = 100
    failed_tool_calls: int = 5
    cost_usd: float = 1.0


def _rollup_row(
    day: date, bucket: str, spec: _DaySpec, *, is_clean_interactive: int = 1
) -> dict[str, Any]:
    return {
        "date": day.isoformat(),
        "project_bucket": bucket,
        "bucket_class": "code_repo",
        "harness": "claude-code",
        "model": "claude-opus-4-6",
        "effort": "high",
        "service_tier": "standard",
        "is_clean_interactive": is_clean_interactive,
        "tasks": spec.tasks,
        "sessions": 1,
        "structural_clean_tasks": spec.tasks,
        "edited_source_tasks": spec.tasks,
        "verified_tasks": spec.tasks,
        "abandoned_red_verify_tasks": 0,
        "ended_on_failed_tool_tasks": 0,
        "post_edit_vcs_diff_tasks": 1,
        "error_burst_tasks": 0,
        "edit_ping_pong_tasks": 0,
        "tool_calls": spec.tool_calls,
        "failed_tool_calls": spec.failed_tool_calls,
        "verify_calls": 2,
        "zero_edit_verify_flakes": 0,
        "duplicate_exact_rereads": 0,
        "compaction_count": 0,
        "inferred_compaction_count": 0,
        "sidecar_judge_calls": 0,
        "sidecar_judge_seconds": 0.0,
        "sidecar_judge_cost_usd": 0.0,
        "cost_usd": spec.cost_usd,
        "subagent_cost_usd": 0.0,
        "failure_recovery_seconds": 0.0,
        "failure_recovery_tokens": 0.0,
        "cache_creation_5m_tokens": 100.0,
        "cache_creation_1h_tokens": 200.0,
        "labelled_tasks": spec.tasks,
        "corrected_next_tasks": 1 if spec.failed_tool_calls >= 10 else 0,
        "corrected_next_den": spec.tasks,
        "assistant_friction_next_tasks": 1 if spec.failed_tool_calls >= 10 else 0,
        "env_friction_next_tasks": 0,
        "proactive_gap_next_tasks": 0,
        "proactive_gap_next_den": spec.tasks,
    }


def _query_json_rows(run: facts.SqlRunner, sql: str) -> list[dict[str, Any]]:
    lines = run(f"{sql} FORMAT JSONEachRow").splitlines()
    return [json.loads(line) for line in lines if line.strip()]


def _insert_rollup_rows(run: facts.SqlRunner, rows: list[dict[str, Any]]) -> None:
    cols = ", ".join(rows[0].keys())
    for chunk in facts.insert_chunks([json.dumps(row) for row in rows]):
        payload = "\n".join(chunk)
        run(
            f"INSERT INTO introspection.daily_anchor_rollups ({cols}) "
            f"SELECT {cols} FROM format(JSONEachRow, {facts.sql_string(payload)})"
        )


def _seed_live_claude_tasks(run: facts.SqlRunner, task_ts: datetime) -> None:
    ts_str = task_ts.strftime("%Y-%m-%d %H:%M:%S")
    docs_ts = (task_ts + timedelta(minutes=2)).strftime("%Y-%m-%d %H:%M:%S")
    edit_ts = (task_ts + timedelta(minutes=2, seconds=2)).strftime("%Y-%m-%d %H:%M:%S")
    verify_ts = (task_ts + timedelta(minutes=2, seconds=4)).strftime("%Y-%m-%d %H:%M:%S")
    old_ts = (task_ts - timedelta(days=90)).strftime("%Y-%m-%d %H:%M:%S")
    run(
        "INSERT INTO introspection.spans "
        "(harness, ts, trace_id, span_id, parent_span_id, name, duration_ns, has_error, "
        "status_code, status_message, attrs_string, attrs_number, attrs_bool) VALUES "
        f"('claude-code', toDateTime64('{ts_str}', 9, 'UTC'), 'tr-roll-1', 'sp-int-1', '', "
        "'claude_code.interaction', 5000000000, false, 'OK', '', "
        "map('session.id', 'sess-roll-1', 'model', 'claude-opus-4-6', 'effort', 'high', "
        "'cwd', '/Users/test/Projects/work/app-repo'), "
        "map(), map()), "
        f"('claude-code', toDateTime64('{ts_str}', 9, 'UTC'), 'tr-roll-1', 'sp-llm-1', "
        "'sp-int-1', 'claude_code.llm_request', 200000000, false, 'OK', '', "
        "map('session.id', 'sess-roll-1', 'model', 'claude-opus-4-6', 'effort', 'high', "
        "'speed', 'standard'), map('ttft_ms', 200.0), map('success', true)), "
        f"('claude-code', toDateTime64('{docs_ts}', 9, 'UTC'), 'tr-roll-docs', 'sp-docs-int', '', "
        "'claude_code.interaction', 6000000000, false, 'OK', '', "
        "map('session.id', 'sess-roll-docs', 'model', 'claude-opus-4-6', 'effort', 'high'), "
        "map(), map()), "
        f"('claude-code', toDateTime64('{docs_ts}', 9, 'UTC'), 'tr-roll-docs', 'sp-docs-llm', "
        "'sp-docs-int', 'claude_code.llm_request', 1000000000, false, 'OK', '', "
        "map('session.id', 'sess-roll-docs', 'model', 'claude-opus-4-6', 'effort', 'high', "
        "'speed', 'fast'), map('ttft_ms', 150.0), map('success', true)), "
        f"('claude-code', toDateTime64('{old_ts}', 9, 'UTC'), 'tr-roll-90d', 'sp-90d-int', '', "
        "'claude_code.interaction', 5000000000, false, 'OK', '', "
        "map('session.id', 'sess-roll-90d', 'model', 'claude-opus-4-6', 'effort', 'high'), "
        "map(), map()), "
        f"('claude-code', toDateTime64('{old_ts}', 9, 'UTC'), 'tr-roll-90d', 'sp-90d-llm', "
        "'sp-90d-int', 'claude_code.llm_request', 1000000000, false, 'OK', '', "
        "map('session.id', 'sess-roll-90d', 'model', 'claude-opus-4-6', 'effort', 'high', "
        "'speed', 'standard'), map('ttft_ms', 150.0), map('success', true))"
    )
    run(
        "INSERT INTO introspection.logs "
        "(harness, ts, log_id, trace_id, span_id, event_name, severity, "
        "attrs_string, attrs_number, attrs_bool) VALUES "
        f"('claude-code', toDateTime64('{ts_str}', 9, 'UTC'), 'lg-roll-1', 'tr-roll-1', "
        "'sp-llm-1', 'api_request', 'INFO', "
        "map('session.id', 'sess-roll-1', 'model', 'claude-opus-4-6', 'effort', 'high', "
        "'speed', 'standard'), "
        "map('input_tokens', 1000.0, 'cache_read_tokens', 500.0, "
        "'cache_creation_tokens', 300.0, 'cache_creation_5m_tokens', 100.0, "
        "'cache_creation_1h_tokens', 200.0, 'output_tokens', 250.0, 'cost_usd', 0.75), map()), "
        f"('claude-code', toDateTime64('{docs_ts}', 9, 'UTC'), 'lg-docs-api', 'tr-roll-docs', "
        "'sp-docs-llm', 'api_request', 'INFO', "
        "map('session.id', 'sess-roll-docs', 'model', 'claude-opus-4-6', 'effort', 'high', "
        "'speed', 'fast'), "
        "map('input_tokens', 800.0, 'output_tokens', 120.0, 'cost_usd', 0.25), map()), "
        f"('claude-code', toDateTime64('{edit_ts}', 9, 'UTC'), 'lg-docs-edit', 'tr-roll-docs', "
        "'sp-docs-int', 'tool_result', 'INFO', "
        "map('session.id', 'sess-roll-docs', 'tool_use_id', 'tu-docs-edit', "
        "'tool_name', 'Edit', 'success', 'true'), map('duration_ms', 120.0), map()), "
        f"('claude-code', toDateTime64('{verify_ts}', 9, 'UTC'), 'lg-docs-verify', 'tr-roll-docs', "
        "'sp-docs-int', 'tool_result', 'INFO', "
        "map('session.id', 'sess-roll-docs', 'tool_use_id', 'tu-docs-verify', "
        "'tool_name', 'Bash', 'success', 'true'), map('duration_ms', 450.0), map()), "
        f"('claude-code', toDateTime64('{old_ts}', 9, 'UTC'), 'lg-90d-api', 'tr-roll-90d', "
        "'sp-90d-llm', 'api_request', 'INFO', "
        "map('session.id', 'sess-roll-90d', 'model', 'claude-opus-4-6', 'effort', 'high', "
        "'speed', 'standard'), "
        "map('input_tokens', 500.0, 'output_tokens', 50.0, 'cost_usd', 9.99), map())"
    )
    run(
        "INSERT INTO introspection.hook_events "
        "(event_id, producer, session_id, event_type, occurred_at, attrs_string, attrs_number) "
        "VALUES "
        f"('hk-docs-edit', 'claude-code', 'sess-roll-docs', 'tool_call', "
        f"toDateTime64('{edit_ts}', 6, 'UTC'), "
        "map('tool_use_id', 'tu-docs-edit', 'command_head', '', 'command_sub', '', "
        "'targets', '[\"README.md\"]', 'arguments_hash', 'h-edit', "
        "'workdir', '/Users/test/Projects/docs-repo', 'verification_kinds', '[]'), "
        "map('gate_bypass', 0.0, 'gate_run', 0.0, 'arguments_length', 42.0, 'segments', 1.0)), "
        f"('hk-docs-verify', 'claude-code', 'sess-roll-docs', 'tool_call', "
        f"toDateTime64('{verify_ts}', 6, 'UTC'), "
        "map('tool_use_id', 'tu-docs-verify', 'command_head', 'pytest', 'command_sub', '', "
        "'targets', '[]', 'arguments_hash', 'h-verify', "
        "'workdir', '/Users/test/Projects/docs-repo', 'verification_kinds', '[\"test\"]'), "
        "map('gate_bypass', 0.0, 'gate_run', 0.0, 'arguments_length', 12.0, 'segments', 1.0))"
    )


def _mutate_task_dimensions(run: facts.SqlRunner, task_ts: datetime) -> None:
    ts_str = task_ts.strftime("%Y-%m-%d %H:%M:%S")
    run(
        "INSERT INTO introspection.spans "
        "(harness, ts, trace_id, span_id, parent_span_id, name, duration_ns, has_error, "
        "status_code, status_message, attrs_string, attrs_number, attrs_bool, loaded_at) VALUES "
        f"('claude-code', toDateTime64('{ts_str}', 9, 'UTC'), 'tr-roll-1', 'sp-int-1', '', "
        "'claude_code.interaction', 500000000, false, 'OK', '', "
        "map('session.id', 'sess-roll-1', 'model', 'claude-opus-4-6', 'effort', 'high', "
        "'cwd', '/Users/test/Projects/work/app-repo'), "
        "map(), map(), now64(3) + INTERVAL 5 SECOND), "
        f"('claude-code', toDateTime64('{ts_str}', 9, 'UTC'), 'tr-roll-1', 'sp-llm-1', "
        "'sp-int-1', 'claude_code.llm_request', 200000000, false, 'OK', '', "
        "map('session.id', 'sess-roll-1', 'model', 'claude-opus-4-6', 'effort', 'high', "
        "'speed', 'fast'), map('ttft_ms', 200.0), map('success', true), "
        "now64(3) + INTERVAL 5 SECOND)"
    )
    run(
        "INSERT INTO introspection.logs "
        "(harness, ts, log_id, trace_id, span_id, event_name, severity, "
        "attrs_string, attrs_number, attrs_bool, loaded_at) VALUES "
        f"('claude-code', toDateTime64('{ts_str}', 9, 'UTC'), 'lg-roll-1', 'tr-roll-1', "
        "'sp-llm-1', 'api_request', 'INFO', "
        "map('session.id', 'sess-roll-1', 'model', 'claude-opus-4-6', 'effort', 'high', "
        "'speed', 'fast'), "
        "map('input_tokens', 1000.0, 'cache_read_tokens', 500.0, "
        "'cache_creation_tokens', 300.0, 'cache_creation_5m_tokens', 100.0, "
        "'cache_creation_1h_tokens', 200.0, 'output_tokens', 0.0, 'cost_usd', 0.75), map(), "
        "now64(3) + INTERVAL 5 SECOND)"
    )


def _refresh_recent_and_today_rollup(run: facts.SqlRunner) -> None:
    for view in (
        "refresh_usage_events_recent",
        "refresh_task_outcomes_recent",
        "refresh_tool_calls_recent",
        "refresh_model_calls_recent",
        "refresh_task_diagnostics_recent",
        facts.ROLLUP_TODAY_REFRESHER,
    ):
        facts.refresh_named(run, view, lambda _s: None)


def _seed_same_day_codex_subagent_and_runtime_error(
    run: facts.SqlRunner, task_ts: datetime
) -> None:
    parent_ts = (task_ts + timedelta(minutes=5)).strftime("%Y-%m-%d %H:%M:%S")
    spawn_ts = (task_ts + timedelta(minutes=5, seconds=5)).strftime("%Y-%m-%d %H:%M:%S")
    child_ts = (task_ts + timedelta(minutes=5, seconds=6)).strftime("%Y-%m-%d %H:%M:%S")
    tool_ts = (task_ts + timedelta(minutes=5, seconds=8)).strftime("%Y-%m-%d %H:%M:%S")
    run(
        "INSERT INTO introspection.spans "
        "(harness, ts, trace_id, span_id, parent_span_id, name, duration_ns, has_error, "
        "status_code, status_message, attrs_string, attrs_number, attrs_bool) VALUES "
        f"('codex-app-server', toDateTime64('{parent_ts}', 9, 'UTC'), 'tr-sub-p', 'sp-sub-p', '', "
        "'session_task.turn', 30000000000, false, 'OK', '', "
        "map('thread.id', 'sess-sub-parent', 'turn.id', 'turn-sub-p', 'model', 'gpt-5.4', "
        "'codex.turn.reasoning_effort', 'medium'), "
        "map('codex.turn.token_usage.output_tokens', 400.0), map()), "
        f"('codex-app-server', toDateTime64('{parent_ts}', 9, 'UTC'), 'tr-sub-p', "
        "'sp-sub-cwd', '', 'session_task.run', 1000000000, false, 'OK', '', "
        "map('thread.id', 'sess-sub-parent', 'cwd', '/Users/test/Projects/work/subagent-repo'), "
        "map(), map()), "
        f"('codex-app-server', toDateTime64('{child_ts}', 9, 'UTC'), 'tr-sub-c', 'sp-sub-c', '', "
        "'session_task.turn', 10000000000, false, 'OK', '', "
        "map('thread.id', 'sess-sub-child', 'turn.id', 'turn-sub-c', 'model', 'gpt-5.4', "
        "'codex.turn.reasoning_effort', 'medium'), "
        "map('codex.turn.token_usage.output_tokens', 200.0), map())"
    )
    run(
        "INSERT INTO introspection.logs "
        "(harness, ts, log_id, trace_id, span_id, event_name, severity, "
        "attrs_string, attrs_number, attrs_bool) VALUES "
        f"('codex-app-server', toDateTime64('{parent_ts}', 9, 'UTC'), 'lg-sub-p-use', 'tr-sub-p', "
        "'sp-sub-p', 'codex.sse_event', 'INFO', "
        "map('conversation.id', 'sess-sub-parent', 'model', 'gpt-5.4', "
        "'model_reasoning_effort', 'medium', 'service_tier', 'standard', "
        "'event.kind', 'response.completed'), "
        "map('input_token_count', 2000.0, 'cached_token_count', 0.0, "
        "'output_token_count', 400.0), map()), "
        f"('codex-app-server', toDateTime64('{spawn_ts}', 9, 'UTC'), 'lg-sub-spawn', 'tr-sub-c', "
        "'', 'codex.agent_communication', 'INFO', "
        "map('kind', 'spawn', 'sender_thread_id', 'sess-sub-parent', "
        "'receiver_thread_id', 'sess-sub-child'), map(), map()), "
        f"('codex-app-server', toDateTime64('{child_ts}', 9, 'UTC'), 'lg-sub-c-err', 'tr-sub-c', "
        "'sp-sub-c', 'codex.sse_event', 'ERROR', "
        "map('conversation.id', 'sess-sub-child', 'model', 'gpt-5.4', "
        "'model_reasoning_effort', 'medium', 'service_tier', 'standard', "
        "'event.kind', 'response.completed', 'error.message', 'upstream timeout'), "
        "map('input_token_count', 1000.0, 'cached_token_count', 0.0, "
        "'output_token_count', 200.0), map()), "
        f"('codex-app-server', toDateTime64('{tool_ts}', 9, 'UTC'), 'lg-sub-tool-rt', 'tr-sub-p', "
        "'sp-sub-p', 'codex.tool_result', 'INFO', "
        "map('conversation.id', 'sess-sub-parent', 'call_id', 'call-rt-1', "
        "'tool_name', 'exec_command', 'success', 'false', 'x.command_head', 'python', "
        "'x.workdir', '~/Projects/work/subagent-repo', "
        "'x.failure_signature', 'Traceback: KeyError: missing'), "
        "map('duration_ms', 100.0, 'x.exit_code', 1.0), map())"
    )


def _assert_retired_trend_views_dropped(run: facts.SqlRunner) -> None:
    remaining = _query_json_rows(
        run,
        "SELECT name FROM system.tables "
        "WHERE database = 'introspection' "
        "AND name IN ('daily_anchor_trends_calendar', 'daily_anchor_trends_active')",
    )
    assert remaining == []


def _assert_tasks_and_cost(
    actual: tuple[int, float], expected_tasks: int, expected_cost: float
) -> None:
    assert actual[0] == expected_tasks
    assert actual[1] == pytest.approx(expected_cost)


def _assert_docs_verification_and_dimension_replacement(
    run: facts.SqlRunner, task_ts: datetime
) -> None:
    docs_diag = _query_json_rows(
        run,
        "SELECT edited_source_code, verified_after_last_edit "
        "FROM introspection.task_diagnostics_snapshot WHERE session_id = 'sess-roll-docs'",
    )
    assert len(docs_diag) == 1
    assert (
        int(docs_diag[0]["edited_source_code"]),
        int(docs_diag[0]["verified_after_last_edit"]),
    ) == (
        0,
        1,
    )

    live_rollups = _query_json_rows(
        run,
        "SELECT project_bucket, service_tier, is_clean_interactive, tasks, sessions, "
        "edited_source_tasks, verified_tasks, cost_usd, "
        "cache_creation_5m_tokens, cache_creation_1h_tokens "
        "FROM introspection.daily_anchor_rollups FINAL WHERE tasks > 0 "
        "ORDER BY service_tier, is_clean_interactive",
    )
    assert len(live_rollups) == 2
    docs_row = next(r for r in live_rollups if r["service_tier"] == "fast")
    assert (int(docs_row["edited_source_tasks"]), int(docs_row["verified_tasks"])) == (0, 0)
    std_row = next(r for r in live_rollups if r["service_tier"] == "standard")
    assert (int(std_row["tasks"]), int(std_row["sessions"])) == (1, 1)
    assert int(std_row["is_clean_interactive"]) == 1
    assert float(std_row["cost_usd"]) == pytest.approx(0.75)
    assert float(std_row["cache_creation_5m_tokens"]) == pytest.approx(100.0)
    assert float(std_row["cache_creation_1h_tokens"]) == pytest.approx(200.0)

    # Flip service_tier (standard -> fast) AND is_clean_interactive (1 -> 0)
    _mutate_task_dimensions(run, task_ts)
    _refresh_recent_and_today_rollup(run)

    after_rows = _query_json_rows(
        run,
        "SELECT service_tier, is_clean_interactive, tasks, cost_usd "
        "FROM introspection.daily_anchor_rollups FINAL "
        f"WHERE date = '{task_ts.date().isoformat()}' "
        "ORDER BY service_tier, is_clean_interactive",
    )
    by_dim = {
        (row["service_tier"], int(row["is_clean_interactive"])): (
            int(row["tasks"]),
            float(row["cost_usd"]),
        )
        for row in after_rows
    }
    _assert_tasks_and_cost(by_dim["standard", 1], 0, 0.0)
    _assert_tasks_and_cost(by_dim["fast", 0], 1, 0.75)
    _assert_tasks_and_cost(by_dim["fast", 1], 1, 0.25)
    assert sum(tasks for tasks, _ in by_dim.values()) == 2
    assert sum(cost for _, cost in by_dim.values()) == pytest.approx(1.0)


@pytest.mark.boundary
@pytest.mark.deferred
def test_clickhouse_daily_rollups_retention_and_ae19_trend_views() -> None:
    run = _docker_clickhouse_runner(_clickhouse_container())
    signoz_stub = (REPO_ROOT / "tests" / "sandbox" / "signoz-stub.sql").read_text(encoding="utf-8")
    now_utc = datetime.now(UTC).replace(microsecond=0)
    today = now_utc.date()
    task_ts = now_utc - timedelta(hours=1)
    if task_ts.date() != today:
        task_ts = datetime(today.year, today.month, today.day, 0, 5, tzinfo=UTC)

    run("DROP DATABASE IF EXISTS introspection SYNC")
    try:
        run(signoz_stub)
        facts.install(run, ("claude-code", "codex", "oh-my-pi"))
        _seed_live_claude_tasks(run, task_ts)
        facts.refresh_snapshots(run)

        _assert_docs_verification_and_dimension_replacement(run, task_ts)

        # Archived dates older than 89d (90d and 150d) must survive history refresh + re-install;
        # stale unbacked date within 89d (5d) must be zeroed and excluded from active days.
        archive_and_stale = [
            _rollup_row(
                today - timedelta(days=150), "bucket-archive-150d", _DaySpec(tasks=5, cost_usd=4.5)
            ),
            _rollup_row(
                today - timedelta(days=90), "bucket-archive-90d", _DaySpec(tasks=3, cost_usd=2.25)
            ),
            _rollup_row(
                today - timedelta(days=5), "bucket-vanished-day", _DaySpec(tasks=2, cost_usd=1.0)
            ),
        ]
        _insert_rollup_rows(run, archive_and_stale)
        facts.refresh_named(run, facts.ROLLUP_HISTORY_REFRESHER, lambda _s: None)

        preserved = {
            row["project_bucket"]: (int(row["tasks"]), float(row["cost_usd"]))
            for row in _query_json_rows(
                run,
                "SELECT project_bucket, tasks, cost_usd "
                "FROM introspection.daily_anchor_rollups FINAL "
                "WHERE project_bucket IN "
                "('bucket-archive-150d', 'bucket-archive-90d', 'bucket-vanished-day')",
            )
        }
        _assert_tasks_and_cost(preserved["bucket-archive-150d"], 5, 4.5)
        _assert_tasks_and_cost(preserved["bucket-archive-90d"], 3, 2.25)
        _assert_tasks_and_cost(preserved["bucket-vanished-day"], 0, 0.0)

        # Re-install must NEVER drop or overwrite >89d archived rollups, and MUST drop retired views
        run(
            "CREATE OR REPLACE VIEW introspection.daily_anchor_trends_calendar AS SELECT 1 AS dummy"
        )
        run("CREATE OR REPLACE VIEW introspection.daily_anchor_trends_active AS SELECT 1 AS dummy")
        facts.install(run, ("claude-code", "codex", "oh-my-pi"))
        _assert_retired_trend_views_dropped(run)
        after_reinstall = {
            row["project_bucket"]: (int(row["tasks"]), float(row["cost_usd"]))
            for row in _query_json_rows(
                run,
                "SELECT project_bucket, tasks, cost_usd "
                "FROM introspection.daily_anchor_rollups FINAL "
                "WHERE project_bucket IN ('bucket-archive-150d', 'bucket-archive-90d')",
            )
        }
        _assert_tasks_and_cost(after_reinstall["bucket-archive-150d"], 5, 4.5)
        _assert_tasks_and_cost(after_reinstall["bucket-archive-90d"], 3, 2.25)

        # Codex child-thread subagents (is_subagent = 1) must NOT be counted in rollups,
        # while parent runtime_errors must roll up cleanly.
        _seed_same_day_codex_subagent_and_runtime_error(run, task_ts)
        _refresh_recent_and_today_rollup(run)
        codex_rollups = _query_json_rows(
            run,
            "SELECT tasks, errored_tasks, runtime_errors "
            "FROM introspection.daily_anchor_rollups FINAL "
            "WHERE harness = 'codex-app-server' AND tasks > 0",
        )
        assert len(codex_rollups) == 1
        assert int(codex_rollups[0]["tasks"]) == 1
        assert int(codex_rollups[0]["errored_tasks"]) == 0
        assert int(codex_rollups[0]["runtime_errors"]) == 1

        st = facts.status(run)
        loader_views = {row["view"] for row in st["loaders"]}
        assert facts.ROLLUP_TODAY_REFRESHER in loader_views
        assert facts.ROLLUP_HISTORY_REFRESHER in loader_views
        assert st["rollups"]["min_date"] == (today - timedelta(days=150)).isoformat()
    finally:
        run("DROP DATABASE IF EXISTS introspection SYNC")


def _seed_150d_archive_claude_task(run: facts.SqlRunner, old_ts: datetime) -> None:
    ts_str = old_ts.strftime("%Y-%m-%d %H:%M:%S")
    edit_ts = (old_ts + timedelta(seconds=2)).strftime("%Y-%m-%d %H:%M:%S")
    verify_ts = (old_ts + timedelta(seconds=4)).strftime("%Y-%m-%d %H:%M:%S")
    run(
        "INSERT INTO introspection.spans "
        "(harness, ts, trace_id, span_id, parent_span_id, name, duration_ns, has_error, "
        "status_code, status_message, attrs_string, attrs_number, attrs_bool) VALUES "
        f"('claude-code', toDateTime64('{ts_str}', 9, 'UTC'), 'tr-arch-150d', 'sp-arch-int', '', "
        "'claude_code.interaction', 8000000000, false, 'OK', '', "
        "map('session.id', 'sess-arch-150d', 'model', 'claude-opus-4-6', 'effort', 'high'), "
        "map(), map()), "
        f"('claude-code', toDateTime64('{ts_str}', 9, 'UTC'), 'tr-arch-150d', 'sp-arch-llm', "
        "'sp-arch-int', 'claude_code.llm_request', 1200000000, false, 'OK', '', "
        "map('session.id', 'sess-arch-150d', 'model', 'claude-opus-4-6', 'effort', 'high', "
        "'speed', 'standard'), map('ttft_ms', 180.0), map('success', true))"
    )
    run(
        "INSERT INTO introspection.logs "
        "(harness, ts, log_id, trace_id, span_id, event_name, severity, "
        "attrs_string, attrs_number, attrs_bool) VALUES "
        f"('claude-code', toDateTime64('{ts_str}', 9, 'UTC'), 'lg-arch-api', 'tr-arch-150d', "
        "'sp-arch-llm', 'api_request', 'INFO', "
        "map('session.id', 'sess-arch-150d', 'model', 'claude-opus-4-6', 'effort', 'high', "
        "'speed', 'standard'), "
        "map('input_tokens', 2000.0, 'cache_read_tokens', 800.0, "
        "'cache_creation_tokens', 400.0, 'cache_creation_5m_tokens', 150.0, "
        "'cache_creation_1h_tokens', 250.0, 'output_tokens', 350.0, 'cost_usd', 3.25), map()), "
        f"('claude-code', toDateTime64('{edit_ts}', 9, 'UTC'), 'lg-arch-edit', 'tr-arch-150d', "
        "'sp-arch-int', 'tool_result', 'INFO', "
        "map('session.id', 'sess-arch-150d', 'tool_use_id', 'tu-arch-edit', "
        "'tool_name', 'Edit', 'success', 'true'), map('duration_ms', 90.0), map()), "
        f"('claude-code', toDateTime64('{verify_ts}', 9, 'UTC'), 'lg-arch-verify', 'tr-arch-150d', "
        "'sp-arch-int', 'tool_result', 'INFO', "
        "map('session.id', 'sess-arch-150d', 'tool_use_id', 'tu-arch-verify', "
        "'tool_name', 'Bash', 'success', 'true'), map('duration_ms', 350.0), map())"
    )
    run(
        "INSERT INTO introspection.hook_events "
        "(event_id, producer, session_id, event_type, occurred_at, attrs_string, attrs_number) "
        "VALUES "
        f"('hk-arch-edit', 'claude-code', 'sess-arch-150d', 'tool_call', "
        f"toDateTime64('{edit_ts}', 6, 'UTC'), "
        "map('tool_use_id', 'tu-arch-edit', 'command_head', '', 'command_sub', '', "
        "'targets', '[\"src/app.py\"]', 'arguments_hash', 'h-arch-edit', "
        "'workdir', '/Users/test/Projects/archive-repo', 'verification_kinds', '[]'), "
        "map('gate_bypass', 0.0, 'gate_run', 0.0, 'arguments_length', 42.0, 'segments', 1.0)), "
        f"('hk-arch-verify', 'claude-code', 'sess-arch-150d', 'tool_call', "
        f"toDateTime64('{verify_ts}', 6, 'UTC'), "
        "map('tool_use_id', 'tu-arch-verify', 'command_head', 'pytest', 'command_sub', '', "
        "'targets', '[]', 'arguments_hash', 'h-arch-verify', "
        "'workdir', '/Users/test/Projects/archive-repo', 'verification_kinds', '[\"test\"]'), "
        "map('gate_bypass', 0.0, 'gate_run', 0.0, 'arguments_length', 12.0, 'segments', 1.0))"
    )


@pytest.mark.boundary
@pytest.mark.deferred
def test_clickhouse_backfill_daily_rollups_past_90d_snapshot_horizon() -> None:
    run = _docker_clickhouse_runner(_clickhouse_container())
    signoz_stub = (REPO_ROOT / "tests" / "sandbox" / "signoz-stub.sql").read_text(encoding="utf-8")
    now_utc = datetime.now(UTC).replace(microsecond=0)
    old_day = (now_utc - timedelta(days=150)).date()
    old_ts = datetime(old_day.year, old_day.month, old_day.day, 12, 0, tzinfo=UTC)

    run("DROP DATABASE IF EXISTS introspection SYNC")
    try:
        run(signoz_stub)
        facts.install(run, ("claude-code", "codex", "oh-my-pi"))
        _seed_150d_archive_claude_task(run, old_ts)
        facts.refresh_snapshots(run)

        # Prove the 90d snapshot horizon excludes the 150-day-old task
        snap_rows = _query_json_rows(
            run,
            "SELECT task_id FROM introspection.task_diagnostics_snapshot "
            "WHERE session_id = 'sess-arch-150d'",
        )
        assert snap_rows == []
        pre_rollups = _query_json_rows(
            run,
            "SELECT tasks FROM introspection.daily_anchor_rollups FINAL "
            f"WHERE date = '{old_day.isoformat()}' AND tasks > 0",
        )
        assert pre_rollups == []

        result = facts.backfill_daily_rollups(run, days=155, end_date=now_utc.date())
        assert result["days_processed"] == 1
        assert result["dates"] == [old_day.isoformat()]

        rows = _query_json_rows(
            run,
            "SELECT project_bucket, bucket_class, harness, model, effort, service_tier, "
            "is_clean_interactive, tasks, sessions, edited_source_tasks, verified_tasks, "
            "tool_calls, verify_calls, cost_usd, cache_creation_5m_tokens, "
            "cache_creation_1h_tokens "
            "FROM introspection.daily_anchor_rollups FINAL "
            f"WHERE date = '{old_day.isoformat()}' AND tasks > 0",
        )
        assert len(rows) == 1
        row = rows[0]
        assert row["project_bucket"] == "archive-repo"
        assert row["bucket_class"] == "code_repo"
        assert row["harness"] == "claude-code"
        assert row["model"] == "claude-opus-4-6"
        assert row["effort"] == "high"
        assert row["service_tier"] == "standard"
        assert int(row["is_clean_interactive"]) == 1
        assert (int(row["tasks"]), int(row["sessions"])) == (1, 1)
        assert (int(row["edited_source_tasks"]), int(row["verified_tasks"])) == (1, 1)
        assert (int(row["tool_calls"]), int(row["verify_calls"])) == (2, 1)
        assert float(row["cost_usd"]) == pytest.approx(3.25)
        assert float(row["cache_creation_5m_tokens"]) == pytest.approx(150.0)
        assert float(row["cache_creation_1h_tokens"]) == pytest.approx(250.0)

        theme_rows, theme_caveats = theme_rollups._theme_rollup_rows(
            run,
            theme_queries._ThemeFilterSpec(days=155, bucket_class="code_repo"),
            "",
        )
        assert theme_caveats == []
        assert [(r["date"], r["harness"], int(r["tasks"])) for r in theme_rows["archive-repo"]] == [
            (old_day.isoformat(), "claude-code", 1)
        ]

        # Verify scratch archive tables and views are cleaned up
        leftover = _query_json_rows(
            run,
            "SELECT name FROM system.tables "
            "WHERE database = 'introspection' "
            "AND (name LIKE '%\\_archive' OR name LIKE '%\\_archive\\_src')",
        )
        assert leftover == []

        # History refresher (89d window) must preserve the 150-day-old backfilled row
        facts.refresh_named(run, facts.ROLLUP_HISTORY_REFRESHER, lambda _s: None)
        after_refresh = _query_json_rows(
            run,
            "SELECT tasks, cost_usd FROM introspection.daily_anchor_rollups FINAL "
            f"WHERE date = '{old_day.isoformat()}' AND tasks > 0",
        )
        assert len(after_refresh) == 1
        _assert_tasks_and_cost(
            (int(after_refresh[0]["tasks"]), float(after_refresh[0]["cost_usd"])), 1, 3.25
        )
    finally:
        run("DROP DATABASE IF EXISTS introspection SYNC")


_ROLLUP_PARITY_COLUMNS = tuple(c for c in REQUIRED_ROLLUP_COLUMNS if c != "refreshed_at")
_ROLLUP_FLOAT_COLUMNS = frozenset({
    "sidecar_judge_seconds",
    "sidecar_judge_cost_usd",
    "cost_usd",
    "subagent_cost_usd",
    "failure_recovery_seconds",
    "failure_recovery_tokens",
    "cache_creation_5m_tokens",
    "cache_creation_1h_tokens",
    "errored_cost_usd",
    "structural_clean_cost_usd",
    "verified_edit_cost_usd",
    "duration_seconds",
})


def _seed_hygiene_parity_clean_task(run: facts.SqlRunner, target_day: date) -> None:
    ts = datetime(target_day.year, target_day.month, target_day.day, 12, 15, tzinfo=UTC)
    ts_str = ts.strftime("%Y-%m-%d %H:%M:%S")
    edit_str = (ts + timedelta(seconds=2)).strftime("%Y-%m-%d %H:%M:%S")
    verify_str = (ts + timedelta(seconds=4)).strftime("%Y-%m-%d %H:%M:%S")
    run(
        "INSERT INTO introspection.spans "
        "(harness, ts, trace_id, span_id, parent_span_id, name, duration_ns, has_error, "
        "status_code, status_message, attrs_string, attrs_number, attrs_bool) VALUES "
        f"('claude-code', toDateTime64('{ts_str}', 9, 'UTC'), 'tr-par-clean', 'sp-par-clean-int', "
        "'', 'claude_code.interaction', 10000000000, false, 'OK', '', "
        "map('session.id', 'sess-par-clean', 'model', 'claude-opus-4-6', 'effort', 'high', "
        "'cwd', '/Users/test/Projects/work/clean-repo'), map(), map()), "
        f"('claude-code', toDateTime64('{ts_str}', 9, 'UTC'), 'tr-par-clean', 'sp-par-clean-llm', "
        "'sp-par-clean-int', 'claude_code.llm_request', 1000000000, false, 'OK', '', "
        "map('session.id', 'sess-par-clean', 'model', 'claude-opus-4-6', 'effort', 'high', "
        "'speed', 'standard'), map('ttft_ms', 120.0, 'output_tokens', 300.0), map('success', true))"
    )
    run(
        "INSERT INTO introspection.logs "
        "(harness, ts, log_id, trace_id, span_id, event_name, severity, "
        "attrs_string, attrs_number, attrs_bool) VALUES "
        f"('claude-code', toDateTime64('{ts_str}', 9, 'UTC'), 'lg-par-clean-api', 'tr-par-clean', "
        "'sp-par-clean-llm', 'api_request', 'INFO', "
        "map('session.id', 'sess-par-clean', 'model', 'claude-opus-4-6', 'effort', 'high', "
        "'speed', 'standard'), "
        "map('input_tokens', 1500.0, 'cache_read_tokens', 600.0, 'cache_creation_tokens', 300.0, "
        "'cache_creation_5m_tokens', 100.0, 'cache_creation_1h_tokens', 200.0, "
        "'output_tokens', 300.0, 'cost_usd', 1.50), map()), "
        f"('claude-code', toDateTime64('{edit_str}', 9, 'UTC'), 'lg-par-clean-edit', "
        "'tr-par-clean', 'sp-par-clean-int', 'tool_result', 'INFO', "
        "map('session.id', 'sess-par-clean', 'tool_use_id', 'tu-par-clean-edit', "
        "'tool_name', 'Edit', 'success', 'true'), map('duration_ms', 80.0), map()), "
        f"('claude-code', toDateTime64('{verify_str}', 9, 'UTC'), 'lg-par-clean-ver', "
        "'tr-par-clean', 'sp-par-clean-int', 'tool_result', 'INFO', "
        "map('session.id', 'sess-par-clean', 'tool_use_id', 'tu-par-clean-ver', "
        "'tool_name', 'Bash', 'success', 'true'), map('duration_ms', 300.0), map())"
    )
    run(
        "INSERT INTO introspection.hook_events "
        "(event_id, producer, session_id, event_type, occurred_at, attrs_string, attrs_number) "
        "VALUES "
        f"('hk-par-clean-edit', 'claude-code', 'sess-par-clean', 'tool_call', "
        f"toDateTime64('{edit_str}', 6, 'UTC'), "
        "map('tool_use_id', 'tu-par-clean-edit', 'command_head', '', 'command_sub', '', "
        "'targets', '[\"src/app.py\"]', 'arguments_hash', 'h-par-edit', "
        "'workdir', '/Users/test/Projects/work/clean-repo', 'verification_kinds', '[]'), "
        "map('gate_bypass', 0.0, 'gate_run', 0.0, 'arguments_length', 42.0, 'segments', 1.0)), "
        f"('hk-par-clean-ver', 'claude-code', 'sess-par-clean', 'tool_call', "
        f"toDateTime64('{verify_str}', 6, 'UTC'), "
        "map('tool_use_id', 'tu-par-clean-ver', 'command_head', 'pytest', 'command_sub', '', "
        "'targets', '[]', 'arguments_hash', 'h-par-ver', "
        "'workdir', '/Users/test/Projects/work/clean-repo', 'verification_kinds', '[\"test\"]'), "
        "map('gate_bypass', 0.0, 'gate_run', 0.0, 'arguments_length', 12.0, 'segments', 1.0))"
    )


def _seed_hygiene_parity_bot_and_clones(run: facts.SqlRunner, target_day: date) -> None:
    span_rows: list[str] = []
    log_rows: list[str] = []
    # (b) 12 active-day low-density bot session (2 days apart across 23 days)
    for idx in range(12):
        day = target_day - timedelta(days=idx * 2)
        ts_str = f"{day.isoformat()} 12:20:00"
        span_rows.append(
            f"('claude-code', toDateTime64('{ts_str}', 9, 'UTC'), 'tr-par-bot-{idx}', "
            f"'sp-par-bot-int-{idx}', '', 'claude_code.interaction', 10000000000, false, 'OK', '', "
            "map('session.id', 'sess-par-bot-12d', 'model', 'claude-opus-4-6', 'effort', 'low', "
            "'cwd', '/Users/test/Projects/work/bot-repo'), map(), map())"
        )
        span_rows.append(
            f"('claude-code', toDateTime64('{ts_str}', 9, 'UTC'), 'tr-par-bot-{idx}', "
            f"'sp-par-bot-llm-{idx}', 'sp-par-bot-int-{idx}', 'claude_code.llm_request', "
            "900000000, false, 'OK', '', "
            "map('session.id', 'sess-par-bot-12d', 'model', 'claude-opus-4-6', 'effort', 'low', "
            "'speed', 'standard'), map('ttft_ms', 110.0, 'output_tokens', 400.0), "
            "map('success', true))"
        )
        log_rows.append(
            f"('claude-code', toDateTime64('{ts_str}', 9, 'UTC'), 'lg-par-bot-{idx}', "
            f"'tr-par-bot-{idx}', 'sp-par-bot-llm-{idx}', 'api_request', 'INFO', "
            "map('session.id', 'sess-par-bot-12d', 'model', 'claude-opus-4-6', 'effort', 'low', "
            "'speed', 'standard'), "
            "map('input_tokens', 1000.0, 'output_tokens', 400.0, 'cost_usd', 0.50), map())"
        )

    # (c) Corpus-wide clone across 3 distinct sessions on different days (out_tok=50000, steps=5)
    for idx, offset in enumerate((40, 20, 0), 1):
        day = target_day - timedelta(days=offset)
        ts_str = f"{day.isoformat()} 12:25:00"
        sid = f"sess-par-clone-{idx}"
        tid = f"tr-par-clone-{idx}"
        span_rows.append(
            f"('claude-code', toDateTime64('{ts_str}', 9, 'UTC'), '{tid}', "
            f"'sp-par-clone-int-{idx}', '', 'claude_code.interaction', 12000000000, false, 'OK', "
            f"'', map('session.id', '{sid}', 'model', 'claude-opus-4-6', 'effort', 'medium', "
            "'cwd', '/Users/test/Projects/work/clone-repo'), map(), map())"
        )
        for step in range(5):
            step_ts = f"{day.isoformat()} 12:25:0{step}"
            span_rows.append(
                f"('claude-code', toDateTime64('{step_ts}', 9, 'UTC'), '{tid}', "
                f"'sp-par-clone-llm-{idx}-{step}', 'sp-par-clone-int-{idx}', "
                "'claude_code.llm_request', 800000000, false, 'OK', '', "
                f"map('session.id', '{sid}', 'model', 'claude-opus-4-6', 'effort', 'medium', "
                "'speed', 'standard'), map('ttft_ms', 100.0, 'output_tokens', 10000.0), "
                "map('success', true))"
            )
        log_rows.append(
            f"('claude-code', toDateTime64('{ts_str}', 9, 'UTC'), 'lg-par-clone-{idx}', "
            f"'{tid}', 'sp-par-clone-llm-{idx}-0', 'api_request', 'INFO', "
            f"map('session.id', '{sid}', 'model', 'claude-opus-4-6', 'effort', 'medium', "
            "'speed', 'standard'), "
            "map('input_tokens', 2000.0, 'output_tokens', 50000.0, 'cost_usd', 2.00), map())"
        )

    run(
        "INSERT INTO introspection.spans "
        "(harness, ts, trace_id, span_id, parent_span_id, name, duration_ns, has_error, "
        "status_code, status_message, attrs_string, attrs_number, attrs_bool) VALUES "
        + ", ".join(span_rows)
    )
    run(
        "INSERT INTO introspection.logs "
        "(harness, ts, log_id, trace_id, span_id, event_name, severity, "
        "attrs_string, attrs_number, attrs_bool) VALUES " + ", ".join(log_rows)
    )


def _fetch_parity_rollups(
    run: facts.SqlRunner, start_day: date, end_day: date
) -> list[dict[str, Any]]:
    cols = ", ".join(_ROLLUP_PARITY_COLUMNS)
    return _query_json_rows(
        run,
        f"SELECT {cols} FROM introspection.daily_anchor_rollups FINAL "
        f"WHERE date >= '{start_day.isoformat()}' AND date <= '{end_day.isoformat()}' "
        "AND tasks > 0 "
        "ORDER BY date, project_bucket, bucket_class, harness, model, effort, "
        "service_tier, is_clean_interactive",
    )


def _assert_rollup_rows_equal(actual: list[dict[str, Any]], expected: list[dict[str, Any]]) -> None:
    assert len(actual) == len(expected)
    for got, want in zip(actual, expected, strict=True):
        assert set(got) == set(_ROLLUP_PARITY_COLUMNS)
        for col in _ROLLUP_PARITY_COLUMNS:
            if col in _ROLLUP_FLOAT_COLUMNS:
                assert float(got[col]) == pytest.approx(float(want[col])), f"mismatch on {col}"
            else:
                assert got[col] == want[col], f"mismatch on {col}: {got[col]!r} != {want[col]!r}"


def _seed_hygiene_parity_midnight_task(run: facts.SqlRunner, target_day: date) -> None:
    start_ts = datetime(target_day.year, target_day.month, target_day.day, 23, 59, 50, tzinfo=UTC)
    llm_ts = start_ts + timedelta(seconds=12)
    edit_ts = start_ts + timedelta(seconds=14)
    verify_ts = start_ts + timedelta(seconds=16)
    start_str = start_ts.strftime("%Y-%m-%d %H:%M:%S")
    llm_str = llm_ts.strftime("%Y-%m-%d %H:%M:%S")
    edit_str = edit_ts.strftime("%Y-%m-%d %H:%M:%S")
    verify_str = verify_ts.strftime("%Y-%m-%d %H:%M:%S")
    run(
        "INSERT INTO introspection.spans "
        "(harness, ts, trace_id, span_id, parent_span_id, name, duration_ns, has_error, "
        "status_code, status_message, attrs_string, attrs_number, attrs_bool) VALUES "
        f"('claude-code', toDateTime64('{start_str}', 9, 'UTC'), 'tr-par-mid', 'sp-par-mid-int', "
        "'', 'claude_code.interaction', 25000000000, false, 'OK', '', "
        "map('session.id', 'sess-par-mid', 'model', 'claude-opus-4-6', 'effort', 'high', "
        "'cwd', '/Users/test/Projects/work/midnight-repo'), map(), map()), "
        f"('claude-code', toDateTime64('{llm_str}', 9, 'UTC'), 'tr-par-mid', 'sp-par-mid-llm', "
        "'sp-par-mid-int', 'claude_code.llm_request', 1000000000, false, 'OK', '', "
        "map('session.id', 'sess-par-mid', 'model', 'claude-opus-4-6', 'effort', 'high', "
        "'speed', 'standard'), map('ttft_ms', 120.0, 'output_tokens', 250.0), map('success', true))"
    )
    run(
        "INSERT INTO introspection.logs "
        "(harness, ts, log_id, trace_id, span_id, event_name, severity, "
        "attrs_string, attrs_number, attrs_bool) VALUES "
        f"('claude-code', toDateTime64('{llm_str}', 9, 'UTC'), 'lg-par-mid-api', 'tr-par-mid', "
        "'sp-par-mid-llm', 'api_request', 'INFO', "
        "map('session.id', 'sess-par-mid', 'model', 'claude-opus-4-6', 'effort', 'high', "
        "'speed', 'standard'), "
        "map('input_tokens', 1200.0, 'output_tokens', 250.0, 'cost_usd', 1.25), map()), "
        f"('claude-code', toDateTime64('{edit_str}', 9, 'UTC'), 'lg-par-mid-edit', "
        "'tr-par-mid', 'sp-par-mid-int', 'tool_result', 'INFO', "
        "map('session.id', 'sess-par-mid', 'tool_use_id', 'tu-par-mid-edit', "
        "'tool_name', 'Edit', 'success', 'true'), map('duration_ms', 80.0), map()), "
        f"('claude-code', toDateTime64('{verify_str}', 9, 'UTC'), 'lg-par-mid-ver', "
        "'tr-par-mid', 'sp-par-mid-int', 'tool_result', 'INFO', "
        "map('session.id', 'sess-par-mid', 'tool_use_id', 'tu-par-mid-ver', "
        "'tool_name', 'Bash', 'success', 'true'), map('duration_ms', 300.0), map())"
    )
    run(
        "INSERT INTO introspection.hook_events "
        "(event_id, producer, session_id, event_type, occurred_at, attrs_string, attrs_number) "
        "VALUES "
        f"('hk-par-mid-edit', 'claude-code', 'sess-par-mid', 'tool_call', "
        f"toDateTime64('{edit_str}', 6, 'UTC'), "
        "map('tool_use_id', 'tu-par-mid-edit', 'command_head', '', 'command_sub', '', "
        "'targets', '[\"src/midnight.py\"]', 'arguments_hash', 'h-par-mid-edit', "
        "'workdir', '/Users/test/Projects/work/midnight-repo', 'verification_kinds', '[]'), "
        "map('gate_bypass', 0.0, 'gate_run', 0.0, 'arguments_length', 42.0, 'segments', 1.0)), "
        f"('hk-par-mid-ver', 'claude-code', 'sess-par-mid', 'tool_call', "
        f"toDateTime64('{verify_str}', 6, 'UTC'), "
        "map('tool_use_id', 'tu-par-mid-ver', 'command_head', 'pytest', 'command_sub', '', "
        "'targets', '[]', 'arguments_hash', 'h-par-mid-ver', "
        "'workdir', '/Users/test/Projects/work/midnight-repo', "
        "'verification_kinds', '[\"test\"]'), "
        "map('gate_bypass', 0.0, 'gate_run', 0.0, 'arguments_length', 12.0, 'segments', 1.0))"
    )


def _seed_hygiene_parity_multiday_cwd_session(run: facts.SqlRunner, target_day: date) -> None:
    earlier_day = target_day - timedelta(days=10)
    day1_str = f"{earlier_day.isoformat()} 12:30:00"
    day2_ts = datetime(target_day.year, target_day.month, target_day.day, 12, 30, tzinfo=UTC)
    day2_str = day2_ts.strftime("%Y-%m-%d %H:%M:%S")
    edit_str = (day2_ts + timedelta(seconds=2)).strftime("%Y-%m-%d %H:%M:%S")
    verify_str = (day2_ts + timedelta(seconds=4)).strftime("%Y-%m-%d %H:%M:%S")
    run(
        "INSERT INTO introspection.spans "
        "(harness, ts, trace_id, span_id, parent_span_id, name, duration_ns, has_error, "
        "status_code, status_message, attrs_string, attrs_number, attrs_bool) VALUES "
        f"('claude-code', toDateTime64('{day1_str}', 9, 'UTC'), 'tr-par-md-1', 'sp-par-md-int-1', "
        "'', 'claude_code.interaction', 8000000000, false, 'OK', '', "
        "map('session.id', 'sess-par-multiday', 'model', 'claude-opus-4-6', 'effort', 'high', "
        "'cwd', '/Users/test/Projects/work/multiday-cwd-repo'), map(), map()), "
        f"('claude-code', toDateTime64('{day1_str}', 9, 'UTC'), 'tr-par-md-1', 'sp-par-md-llm-1', "
        "'sp-par-md-int-1', 'claude_code.llm_request', 900000000, false, 'OK', '', "
        "map('session.id', 'sess-par-multiday', 'model', 'claude-opus-4-6', 'effort', 'high', "
        "'speed', 'standard'), map('ttft_ms', 110.0, 'output_tokens', 200.0), "
        "map('success', true)), "
        f"('claude-code', toDateTime64('{day2_str}', 9, 'UTC'), 'tr-par-md-2', 'sp-par-md-int-2', "
        "'', 'claude_code.interaction', 9000000000, false, 'OK', '', "
        "map('session.id', 'sess-par-multiday', 'model', 'claude-opus-4-6', 'effort', 'high'), "
        "map(), map()), "
        f"('claude-code', toDateTime64('{day2_str}', 9, 'UTC'), 'tr-par-md-2', 'sp-par-md-llm-2', "
        "'sp-par-md-int-2', 'claude_code.llm_request', 900000000, false, 'OK', '', "
        "map('session.id', 'sess-par-multiday', 'model', 'claude-opus-4-6', 'effort', 'high', "
        "'speed', 'standard'), map('ttft_ms', 115.0, 'output_tokens', 220.0), map('success', true))"
    )
    run(
        "INSERT INTO introspection.logs "
        "(harness, ts, log_id, trace_id, span_id, event_name, severity, "
        "attrs_string, attrs_number, attrs_bool) VALUES "
        f"('claude-code', toDateTime64('{day1_str}', 9, 'UTC'), 'lg-par-md-api-1', 'tr-par-md-1', "
        "'sp-par-md-llm-1', 'api_request', 'INFO', "
        "map('session.id', 'sess-par-multiday', 'model', 'claude-opus-4-6', 'effort', 'high', "
        "'speed', 'standard'), "
        "map('input_tokens', 1000.0, 'output_tokens', 200.0, 'cost_usd', 0.60), map()), "
        f"('claude-code', toDateTime64('{day2_str}', 9, 'UTC'), 'lg-par-md-api-2', 'tr-par-md-2', "
        "'sp-par-md-llm-2', 'api_request', 'INFO', "
        "map('session.id', 'sess-par-multiday', 'model', 'claude-opus-4-6', 'effort', 'high', "
        "'speed', 'standard'), "
        "map('input_tokens', 1100.0, 'output_tokens', 220.0, 'cost_usd', 0.90), map()), "
        f"('claude-code', toDateTime64('{edit_str}', 9, 'UTC'), 'lg-par-md-edit', 'tr-par-md-2', "
        "'sp-par-md-int-2', 'tool_result', 'INFO', "
        "map('session.id', 'sess-par-multiday', 'tool_use_id', 'tu-par-md-edit', "
        "'tool_name', 'Edit', 'success', 'true'), map('duration_ms', 70.0), map()), "
        f"('claude-code', toDateTime64('{verify_str}', 9, 'UTC'), 'lg-par-md-ver', 'tr-par-md-2', "
        "'sp-par-md-int-2', 'tool_result', 'INFO', "
        "map('session.id', 'sess-par-multiday', 'tool_use_id', 'tu-par-md-ver', "
        "'tool_name', 'Bash', 'success', 'true'), map('duration_ms', 250.0), map())"
    )
    run(
        "INSERT INTO introspection.hook_events "
        "(event_id, producer, session_id, event_type, occurred_at, attrs_string, attrs_number) "
        "VALUES "
        f"('hk-par-md-edit', 'claude-code', 'sess-par-multiday', 'tool_call', "
        f"toDateTime64('{edit_str}', 6, 'UTC'), "
        "map('tool_use_id', 'tu-par-md-edit', 'command_head', '', 'command_sub', '', "
        "'targets', '[\"src/multiday.py\"]', 'arguments_hash', 'h-par-md-edit', "
        "'workdir', '', 'verification_kinds', '[]'), "
        "map('gate_bypass', 0.0, 'gate_run', 0.0, 'arguments_length', 40.0, 'segments', 1.0)), "
        f"('hk-par-md-ver', 'claude-code', 'sess-par-multiday', 'tool_call', "
        f"toDateTime64('{verify_str}', 6, 'UTC'), "
        "map('tool_use_id', 'tu-par-md-ver', 'command_head', 'pytest', 'command_sub', '', "
        "'targets', '[]', 'arguments_hash', 'h-par-md-ver', "
        "'workdir', '', 'verification_kinds', '[\"test\"]'), "
        "map('gate_bypass', 0.0, 'gate_run', 0.0, 'arguments_length', 12.0, 'segments', 1.0))"
    )


def _seed_hygiene_parity_codex_midnight_child(run: facts.SqlRunner, target_day: date) -> None:
    parent_start = datetime(
        target_day.year, target_day.month, target_day.day, 23, 59, 0, tzinfo=UTC
    )
    parent_usage = parent_start + timedelta(seconds=5)
    spawn_ts = parent_start + timedelta(seconds=65)
    child_start = parent_start + timedelta(seconds=66)
    child_usage = parent_start + timedelta(seconds=70)
    run(
        "INSERT INTO introspection.spans "
        "(harness, ts, trace_id, span_id, parent_span_id, name, duration_ns, has_error, "
        "status_code, status_message, attrs_string, attrs_number, attrs_bool) VALUES "
        f"('codex-app-server', toDateTime64('{parent_start:%Y-%m-%d %H:%M:%S}', 9, 'UTC'), "
        "'tr-par-cx-parent', 'sp-par-cx-parent', '', 'session_task.turn', 120000000000, "
        "false, 'OK', '', map('thread.id', 'sess-par-cx-parent', 'turn.id', 'cx-turn-p', "
        "'model', 'gpt-5.4', 'codex.turn.reasoning_effort', 'medium'), "
        "map('codex.turn.token_usage.output_tokens', 1000.0), map()), "
        f"('codex-app-server', toDateTime64('{parent_start:%Y-%m-%d %H:%M:%S}', 9, 'UTC'), "
        "'tr-par-cx-parent', 'sp-par-cx-cwd', '', 'session_task.run', 1000000000, false, 'OK', "
        "'', map('thread.id', 'sess-par-cx-parent', "
        "'cwd', '/Users/test/Projects/work/codex-mid-repo'), map(), map()), "
        f"('codex-app-server', toDateTime64('{child_start:%Y-%m-%d %H:%M:%S}', 9, 'UTC'), "
        "'tr-par-cx-child', 'sp-par-cx-child', '', 'session_task.turn', 30000000000, "
        "false, 'OK', '', map('thread.id', 'sess-par-cx-child', 'turn.id', 'cx-turn-c', "
        "'model', 'gpt-5.4', 'codex.turn.reasoning_effort', 'medium'), "
        "map('codex.turn.token_usage.output_tokens', 3000.0), map())"
    )
    run(
        "INSERT INTO introspection.logs "
        "(harness, ts, log_id, trace_id, span_id, event_name, severity, "
        "attrs_string, attrs_number, attrs_bool) VALUES "
        f"('codex-app-server', toDateTime64('{parent_usage:%Y-%m-%d %H:%M:%S}', 9, 'UTC'), "
        "'lg-par-cx-p-use', 'tr-par-cx-parent', 'sp-par-cx-parent', 'codex.sse_event', 'INFO', "
        "map('conversation.id', 'sess-par-cx-parent', 'model', 'gpt-5.4', "
        "'model_reasoning_effort', 'medium', 'service_tier', 'standard', "
        "'event.kind', 'response.completed'), "
        "map('input_token_count', 40000.0, 'cached_token_count', 0.0, "
        "'output_token_count', 1000.0), map()), "
        f"('codex-app-server', toDateTime64('{spawn_ts:%Y-%m-%d %H:%M:%S}', 9, 'UTC'), "
        "'lg-par-cx-spawn', 'tr-par-cx-child', '', 'codex.agent_communication', 'INFO', "
        "map('kind', 'spawn', 'sender_thread_id', 'sess-par-cx-parent', "
        "'receiver_thread_id', 'sess-par-cx-child'), map(), map()), "
        f"('codex-app-server', toDateTime64('{child_usage:%Y-%m-%d %H:%M:%S}', 9, 'UTC'), "
        "'lg-par-cx-c-use', 'tr-par-cx-child', 'sp-par-cx-child', 'codex.sse_event', 'INFO', "
        "map('conversation.id', 'sess-par-cx-child', 'model', 'gpt-5.4', "
        "'model_reasoning_effort', 'medium', 'service_tier', 'standard', "
        "'event.kind', 'response.completed'), "
        "map('input_token_count', 300000.0, 'cached_token_count', 0.0, "
        "'output_token_count', 3000.0), map())"
    )


@pytest.mark.boundary
@pytest.mark.deferred
def test_clickhouse_backfill_daily_rollups_matches_live_hygiene_parity() -> None:
    run = _docker_clickhouse_runner(_clickhouse_container())
    signoz_stub = (REPO_ROOT / "tests" / "sandbox" / "signoz-stub.sql").read_text(encoding="utf-8")
    target_day = (datetime.now(UTC) - timedelta(days=10)).date()
    window_start = target_day - timedelta(days=40)

    run("DROP DATABASE IF EXISTS introspection SYNC")
    try:
        run(signoz_stub)
        facts.install(run, ("claude-code", "codex", "oh-my-pi"))
        _seed_hygiene_parity_clean_task(run, target_day)
        _seed_hygiene_parity_midnight_task(run, target_day)
        _seed_hygiene_parity_multiday_cwd_session(run, target_day)
        _seed_hygiene_parity_codex_midnight_child(run, target_day)
        _seed_hygiene_parity_bot_and_clones(run, target_day)
        facts.refresh_snapshots(run)

        live_rows = _fetch_parity_rollups(run, window_start, target_day)
        live_target = {
            row["project_bucket"]: row for row in live_rows if row["date"] == target_day.isoformat()
        }
        assert set(live_target) == {
            "clean-repo",
            "midnight-repo",
            "multiday-cwd-repo",
            "codex-mid-repo",
            "bot-repo",
            "clone-repo",
        }
        assert float(live_target["codex-mid-repo"]["cost_usd"]) == pytest.approx(0.11)
        assert float(live_target["codex-mid-repo"]["subagent_cost_usd"]) == pytest.approx(0.0)
        assert int(live_target["clean-repo"]["is_clean_interactive"]) == 1
        assert int(live_target["clean-repo"]["structural_clean_tasks"]) == 1
        assert (
            int(live_target["clean-repo"]["edited_source_tasks"]),
            int(live_target["clean-repo"]["verified_tasks"]),
        ) == (1, 1)
        assert float(live_target["midnight-repo"]["cost_usd"]) == pytest.approx(1.25)
        assert (
            int(live_target["midnight-repo"]["tool_calls"]),
            int(live_target["midnight-repo"]["verify_calls"]),
            int(live_target["midnight-repo"]["edited_source_tasks"]),
            int(live_target["midnight-repo"]["verified_tasks"]),
        ) == (2, 1, 1, 1)
        assert live_target["multiday-cwd-repo"]["bucket_class"] == "code_repo"
        assert float(live_target["multiday-cwd-repo"]["cost_usd"]) == pytest.approx(0.90)
        assert (
            int(live_target["multiday-cwd-repo"]["tool_calls"]),
            int(live_target["multiday-cwd-repo"]["verify_calls"]),
            int(live_target["multiday-cwd-repo"]["edited_source_tasks"]),
            int(live_target["multiday-cwd-repo"]["verified_tasks"]),
        ) == (2, 1, 1, 1)
        # Both cross-day hygiene rules must exclude their tasks in live rollups
        assert int(live_target["bot-repo"]["is_clean_interactive"]) == 0
        assert int(live_target["bot-repo"]["structural_clean_tasks"]) == 0
        assert int(live_target["clone-repo"]["is_clean_interactive"]) == 0
        assert int(live_target["clone-repo"]["structural_clean_tasks"]) == 0

        # Clear rollups and plant stale rows to verify both exact parity and tombstoning
        run("TRUNCATE TABLE introspection.daily_anchor_rollups")
        empty_day = target_day - timedelta(days=25)
        _insert_rollup_rows(
            run,
            [
                _rollup_row(target_day, "stale-on-active-day", _DaySpec(tasks=2, cost_usd=1.0)),
                _rollup_row(empty_day, "stale-on-empty-day", _DaySpec(tasks=3, cost_usd=2.0)),
            ],
        )

        facts.backfill_daily_rollups(run, start_date=window_start, end_date=target_day)
        single_day_live = [row for row in live_rows if row["date"] == target_day.isoformat()]
        archive_target = _fetch_parity_rollups(run, target_day, target_day)
        _assert_rollup_rows_equal(archive_target, single_day_live)

        tombstones = {
            row["project_bucket"]: int(row["tasks"])
            for row in _query_json_rows(
                run,
                "SELECT project_bucket, tasks FROM introspection.daily_anchor_rollups FINAL "
                "WHERE project_bucket IN ('stale-on-active-day', 'stale-on-empty-day')",
            )
        }
        assert tombstones == {"stale-on-active-day": 0, "stale-on-empty-day": 0}

        # Single-day archive backfill must ALSO load the full 90-day context window
        run("TRUNCATE TABLE introspection.daily_anchor_rollups")
        facts.backfill_daily_rollups(run, start_date=target_day, end_date=target_day)
        single_day_archive = _fetch_parity_rollups(run, target_day, target_day)
        _assert_rollup_rows_equal(single_day_archive, single_day_live)

        leftover = _query_json_rows(
            run,
            "SELECT name FROM system.tables "
            "WHERE database = 'introspection' "
            "AND (name LIKE '%\\_archive' OR name LIKE '%\\_archive\\_src')",
        )
        assert leftover == []
    finally:
        run("DROP DATABASE IF EXISTS introspection SYNC")


def _seed_chunk_start_lookback_reread_and_filler(
    run: facts.SqlRunner, target_day: date, chunk_end: date
) -> None:
    prior_day = target_day - timedelta(days=60)
    prior_ts = f"{prior_day.isoformat()} 12:00:00"
    prior_read_ts = f"{prior_day.isoformat()} 12:00:02"
    target_ts = f"{target_day.isoformat()} 12:00:00"
    target_read_ts = f"{target_day.isoformat()} 12:00:02"
    filler_ts = f"{chunk_end.isoformat()} 12:00:00"
    run(
        "INSERT INTO introspection.spans "
        "(harness, ts, trace_id, span_id, parent_span_id, name, duration_ns, has_error, "
        "status_code, status_message, attrs_string, attrs_number, attrs_bool) VALUES "
        f"('claude-code', toDateTime64('{prior_ts}', 9, 'UTC'), 'tr-ctx-1', 'sp-ctx-int-1', '', "
        "'claude_code.interaction', 8000000000, false, 'OK', '', "
        "map('session.id', 'sess-ctx-reread', 'model', 'claude-opus-4-6', 'effort', 'high', "
        "'cwd', '/Users/test/Projects/work/ctx-reread-repo'), map(), map()), "
        f"('claude-code', toDateTime64('{prior_ts}', 9, 'UTC'), 'tr-ctx-1', 'sp-ctx-llm-1', "
        "'sp-ctx-int-1', 'claude_code.llm_request', 900000000, false, 'OK', '', "
        "map('session.id', 'sess-ctx-reread', 'model', 'claude-opus-4-6', 'effort', 'high', "
        "'speed', 'standard'), map('ttft_ms', 100.0, 'output_tokens', 200.0), "
        "map('success', true)), "
        f"('claude-code', toDateTime64('{target_ts}', 9, 'UTC'), 'tr-ctx-2', 'sp-ctx-int-2', '', "
        "'claude_code.interaction', 8000000000, false, 'OK', '', "
        "map('session.id', 'sess-ctx-reread', 'model', 'claude-opus-4-6', 'effort', 'high', "
        "'cwd', '/Users/test/Projects/work/ctx-reread-repo'), map(), map()), "
        f"('claude-code', toDateTime64('{target_ts}', 9, 'UTC'), 'tr-ctx-2', 'sp-ctx-llm-2', "
        "'sp-ctx-int-2', 'claude_code.llm_request', 900000000, false, 'OK', '', "
        "map('session.id', 'sess-ctx-reread', 'model', 'claude-opus-4-6', 'effort', 'high', "
        "'speed', 'standard'), map('ttft_ms', 100.0, 'output_tokens', 200.0), "
        "map('success', true)), "
        f"('claude-code', toDateTime64('{filler_ts}', 9, 'UTC'), 'tr-ctx-fill', "
        "'sp-ctx-fill-int', '', 'claude_code.interaction', 5000000000, false, 'OK', '', "
        "map('session.id', 'sess-ctx-filler', 'model', 'claude-opus-4-6', 'effort', 'high', "
        "'cwd', '/Users/test/Projects/work/ctx-filler-repo'), map(), map()), "
        f"('claude-code', toDateTime64('{filler_ts}', 9, 'UTC'), 'tr-ctx-fill', "
        "'sp-ctx-fill-llm', 'sp-ctx-fill-int', 'claude_code.llm_request', 800000000, false, 'OK', "
        "'', map('session.id', 'sess-ctx-filler', 'model', 'claude-opus-4-6', 'effort', 'high', "
        "'speed', 'standard'), map('ttft_ms', 100.0, 'output_tokens', 200.0), map('success', true))"
    )
    run(
        "INSERT INTO introspection.logs "
        "(harness, ts, log_id, trace_id, span_id, event_name, severity, "
        "attrs_string, attrs_number, attrs_bool) VALUES "
        f"('claude-code', toDateTime64('{prior_ts}', 9, 'UTC'), 'lg-ctx-api-1', 'tr-ctx-1', "
        "'sp-ctx-llm-1', 'api_request', 'INFO', "
        "map('session.id', 'sess-ctx-reread', 'model', 'claude-opus-4-6', 'effort', 'high', "
        "'speed', 'standard'), "
        "map('input_tokens', 1000.0, 'output_tokens', 200.0, 'cost_usd', 0.50), map()), "
        f"('claude-code', toDateTime64('{prior_read_ts}', 9, 'UTC'), 'lg-ctx-read-1', 'tr-ctx-1', "
        "'sp-ctx-int-1', 'tool_result', 'INFO', "
        "map('session.id', 'sess-ctx-reread', 'tool_use_id', 'tu-ctx-read-1', "
        "'tool_name', 'Read', 'success', 'true'), map('duration_ms', 40.0), map()), "
        f"('claude-code', toDateTime64('{target_ts}', 9, 'UTC'), 'lg-ctx-api-2', 'tr-ctx-2', "
        "'sp-ctx-llm-2', 'api_request', 'INFO', "
        "map('session.id', 'sess-ctx-reread', 'model', 'claude-opus-4-6', 'effort', 'high', "
        "'speed', 'standard'), "
        "map('input_tokens', 1000.0, 'output_tokens', 200.0, 'cost_usd', 0.50), map()), "
        f"('claude-code', toDateTime64('{target_read_ts}', 9, 'UTC'), 'lg-ctx-read-2', "
        "'tr-ctx-2', 'sp-ctx-int-2', 'tool_result', 'INFO', "
        "map('session.id', 'sess-ctx-reread', 'tool_use_id', 'tu-ctx-read-2', "
        "'tool_name', 'Read', 'success', 'true'), map('duration_ms', 40.0), map()), "
        f"('claude-code', toDateTime64('{filler_ts}', 9, 'UTC'), 'lg-ctx-fill-api', 'tr-ctx-fill', "
        "'sp-ctx-fill-llm', 'api_request', 'INFO', "
        "map('session.id', 'sess-ctx-filler', 'model', 'claude-opus-4-6', 'effort', 'high', "
        "'speed', 'standard'), "
        "map('input_tokens', 500.0, 'output_tokens', 200.0, 'cost_usd', 0.25), map())"
    )
    run(
        "INSERT INTO introspection.hook_events "
        "(event_id, producer, session_id, event_type, occurred_at, attrs_string, attrs_number) "
        "VALUES "
        f"('hk-ctx-read-1', 'claude-code', 'sess-ctx-reread', 'tool_call', "
        f"toDateTime64('{prior_read_ts}', 6, 'UTC'), "
        "map('tool_use_id', 'tu-ctx-read-1', 'command_head', '', 'command_sub', '', "
        "'targets', '[\"src/app.py\"]', 'arguments_hash', 'h-ctx-read', "
        "'workdir', '/Users/test/Projects/work/ctx-reread-repo', 'verification_kinds', '[]'), "
        "map('gate_bypass', 0.0, 'gate_run', 0.0, 'arguments_length', 24.0, 'segments', 1.0)), "
        f"('hk-ctx-read-2', 'claude-code', 'sess-ctx-reread', 'tool_call', "
        f"toDateTime64('{target_read_ts}', 6, 'UTC'), "
        "map('tool_use_id', 'tu-ctx-read-2', 'command_head', '', 'command_sub', '', "
        "'targets', '[\"src/app.py\"]', 'arguments_hash', 'h-ctx-read', "
        "'workdir', '/Users/test/Projects/work/ctx-reread-repo', 'verification_kinds', '[]'), "
        "map('gate_bypass', 0.0, 'gate_run', 0.0, 'arguments_length', 24.0, 'segments', 1.0))"
    )


def _seed_straddling_clone_sessions(
    run: facts.SqlRunner,
    target_day: date,
    offsets: tuple[int, ...] = (-40, 0, 10),
    *,
    repo: str = "straddle-clone-repo",
    prefix: str = "inv-clone",
) -> None:
    span_rows: list[str] = []
    log_rows: list[str] = []
    for idx, offset in enumerate(offsets, 1):
        day = target_day + timedelta(days=offset)
        ts_str = f"{day.isoformat()} 12:30:00"
        sid = f"sess-{prefix}-{idx}"
        tid = f"tr-{prefix}-{idx}"
        span_rows.append(
            f"('claude-code', toDateTime64('{ts_str}', 9, 'UTC'), '{tid}', "
            f"'sp-{prefix}-int-{idx}', '', 'claude_code.interaction', 12000000000, false, 'OK', "
            f"'', map('session.id', '{sid}', 'model', 'claude-opus-4-6', 'effort', 'medium', "
            f"'cwd', '/Users/test/Projects/work/{repo}'), map(), map())"
        )
        for step in range(5):
            step_ts = f"{day.isoformat()} 12:30:0{step}"
            span_rows.append(
                f"('claude-code', toDateTime64('{step_ts}', 9, 'UTC'), '{tid}', "
                f"'sp-{prefix}-llm-{idx}-{step}', 'sp-{prefix}-int-{idx}', "
                "'claude_code.llm_request', 800000000, false, 'OK', '', "
                f"map('session.id', '{sid}', 'model', 'claude-opus-4-6', 'effort', 'medium', "
                "'speed', 'standard'), map('ttft_ms', 100.0, 'output_tokens', 10000.0), "
                "map('success', true))"
            )
        log_rows.append(
            f"('claude-code', toDateTime64('{ts_str}', 9, 'UTC'), 'lg-{prefix}-{idx}', "
            f"'{tid}', 'sp-{prefix}-llm-{idx}-0', 'api_request', 'INFO', "
            f"map('session.id', '{sid}', 'model', 'claude-opus-4-6', 'effort', 'medium', "
            "'speed', 'standard'), "
            "map('input_tokens', 2000.0, 'output_tokens', 50000.0, 'cost_usd', 2.00), map())"
        )
    run(
        "INSERT INTO introspection.spans "
        "(harness, ts, trace_id, span_id, parent_span_id, name, duration_ns, has_error, "
        "status_code, status_message, attrs_string, attrs_number, attrs_bool) VALUES "
        + ", ".join(span_rows)
    )
    run(
        "INSERT INTO introspection.logs "
        "(harness, ts, log_id, trace_id, span_id, event_name, severity, "
        "attrs_string, attrs_number, attrs_bool) VALUES " + ", ".join(log_rows)
    )


@pytest.mark.boundary
@pytest.mark.deferred
def test_clickhouse_backfill_daily_rollups_overlapping_ranges_are_invariant() -> None:
    run = _docker_clickhouse_runner(_clickhouse_container())
    signoz_stub = (REPO_ROOT / "tests" / "sandbox" / "signoz-stub.sql").read_text(encoding="utf-8")
    target_day = (datetime.now(UTC) - timedelta(days=60)).date()
    clone_third_day = target_day + timedelta(days=10)
    wide_end = target_day + timedelta(days=44)

    run("DROP DATABASE IF EXISTS introspection SYNC")
    try:
        run(signoz_stub)
        facts.install(run, ("claude-code", "codex", "oh-my-pi"))
        _seed_chunk_start_lookback_reread_and_filler(run, target_day, wide_end)
        _seed_straddling_clone_sessions(run, target_day)

        notes: list[str] = []
        facts.backfill_daily_rollups(
            run,
            start_date=target_day,
            end_date=wide_end,
            progress=notes.append,
        )
        assert notes == [
            f"facts rollup backfill: {target_day.isoformat()} (day 1/3)",
            f"facts rollup backfill: {clone_third_day.isoformat()} (day 2/3)",
            f"facts rollup backfill: {wide_end.isoformat()} (day 3/3)",
        ]

        wide_rows = _fetch_parity_rollups(run, target_day, target_day)
        by_bucket = {row["project_bucket"]: row for row in wide_rows}
        assert set(by_bucket) == {"ctx-reread-repo", "straddle-clone-repo"}
        assert int(by_bucket["ctx-reread-repo"]["tasks"]) == 1
        assert int(by_bucket["ctx-reread-repo"]["duplicate_exact_rereads"]) == 1
        # Only 2 clone sessions exist in [T - 89d, T]; T + 10d must NOT leak backward into T
        assert int(by_bucket["straddle-clone-repo"]["is_clean_interactive"]) == 1
        assert int(by_bucket["straddle-clone-repo"]["structural_clean_tasks"]) == 1

        # On T + 10d, all 3 clone sessions are in [T + 10d - 89d, T + 10d]
        third_day_rows = _fetch_parity_rollups(run, clone_third_day, clone_third_day)
        assert len(third_day_rows) == 1
        assert third_day_rows[0]["project_bucket"] == "straddle-clone-repo"
        assert int(third_day_rows[0]["is_clean_interactive"]) == 0
        assert int(third_day_rows[0]["structural_clean_tasks"]) == 0

        # Single-day backfill [T, T] must produce 100% identical rows for day T
        run("TRUNCATE TABLE introspection.daily_anchor_rollups")
        facts.backfill_daily_rollups(run, start_date=target_day, end_date=target_day)
        single_rows = _fetch_parity_rollups(run, target_day, target_day)
        _assert_rollup_rows_equal(wide_rows, single_rows)

        # Mid-range sliding backfill [T - 40d, T + 10d] must ALSO produce identical rows for T
        run("TRUNCATE TABLE introspection.daily_anchor_rollups")
        facts.backfill_daily_rollups(
            run,
            start_date=target_day - timedelta(days=40),
            end_date=clone_third_day,
        )
        mid_rows = _fetch_parity_rollups(run, target_day, target_day)
        _assert_rollup_rows_equal(mid_rows, single_rows)
    finally:
        run("DROP DATABASE IF EXISTS introspection SYNC")


@pytest.mark.boundary
@pytest.mark.deferred
def test_clickhouse_backfill_daily_rollups_next_day_spillover_skips_hygiene() -> None:
    run = _docker_clickhouse_runner(_clickhouse_container())
    signoz_stub = (REPO_ROOT / "tests" / "sandbox" / "signoz-stub.sql").read_text(encoding="utf-8")
    target_day = (datetime.now(UTC) - timedelta(days=120)).date()
    next_day = target_day + timedelta(days=1)

    run("DROP DATABASE IF EXISTS introspection SYNC")
    try:
        run(signoz_stub)
        facts.install(run, ("claude-code", "codex", "oh-my-pi"))
        _seed_straddling_clone_sessions(
            run,
            target_day,
            offsets=(-40, 0, 1),
            repo="next-day-clone-repo",
            prefix="spill-clone",
        )

        facts.backfill_daily_rollups(run, start_date=target_day, end_date=next_day)

        # On D, D + 1d spillover is loaded into task_outcomes_archive for midnight attribution,
        # but must be excluded from hygiene_clones so D only sees 2 matching sessions (D-40, D).
        day_rows = _fetch_parity_rollups(run, target_day, target_day)
        assert len(day_rows) == 1
        assert day_rows[0]["project_bucket"] == "next-day-clone-repo"
        assert int(day_rows[0]["tasks"]) == 1
        assert int(day_rows[0]["is_clean_interactive"]) == 1
        assert int(day_rows[0]["structural_clean_tasks"]) == 1

        # On D + 1d, all 3 matching sessions (D-40, D, D+1) are <= hygiene_end -> clone.
        next_rows = _fetch_parity_rollups(run, next_day, next_day)
        assert len(next_rows) == 1
        assert next_rows[0]["project_bucket"] == "next-day-clone-repo"
        assert int(next_rows[0]["tasks"]) == 1
        assert int(next_rows[0]["is_clean_interactive"]) == 0
        assert int(next_rows[0]["structural_clean_tasks"]) == 0

        # Single-day backfill [D, D] with D + 1d spillover present must stay identical and clean.
        run("TRUNCATE TABLE introspection.daily_anchor_rollups")
        facts.backfill_daily_rollups(run, start_date=target_day, end_date=target_day)
        single_day_rows = _fetch_parity_rollups(run, target_day, target_day)
        _assert_rollup_rows_equal(single_day_rows, day_rows)
    finally:
        run("DROP DATABASE IF EXISTS introspection SYNC")


def _seed_resumed_session_with_future_hooks(run: facts.SqlRunner, target_day: date) -> None:
    ts_str = f"{target_day.isoformat()} 12:00:00"
    future_day = target_day + timedelta(days=30)
    run(
        "INSERT INTO introspection.spans "
        "(harness, ts, trace_id, span_id, parent_span_id, name, duration_ns, has_error, "
        "status_code, status_message, attrs_string, attrs_number, attrs_bool) VALUES "
        f"('claude-code', toDateTime64('{ts_str}', 9, 'UTC'), 'tr-fh-1', 'sp-fh-int', '', "
        "'claude_code.interaction', 8000000000, false, 'OK', '', "
        "map('session.id', 'sess-future-hooks', 'model', 'claude-opus-4-6', 'effort', 'high', "
        "'cwd', '/Users/test/Projects/work/alpha'), map(), map()), "
        f"('claude-code', toDateTime64('{ts_str}', 9, 'UTC'), 'tr-fh-1', 'sp-fh-llm', "
        "'sp-fh-int', 'claude_code.llm_request', 900000000, false, 'OK', '', "
        "map('session.id', 'sess-future-hooks', 'model', 'claude-opus-4-6', 'effort', 'high', "
        "'speed', 'standard'), map('ttft_ms', 120.0, 'output_tokens', 250.0), map('success', true))"
    )
    run(
        "INSERT INTO introspection.logs "
        "(harness, ts, log_id, trace_id, span_id, event_name, severity, "
        "attrs_string, attrs_number, attrs_bool) VALUES "
        f"('claude-code', toDateTime64('{ts_str}', 9, 'UTC'), 'lg-fh-api', 'tr-fh-1', "
        "'sp-fh-llm', 'api_request', 'INFO', "
        "map('session.id', 'sess-future-hooks', 'model', 'claude-opus-4-6', 'effort', 'high', "
        "'speed', 'standard'), "
        "map('input_tokens', 1000.0, 'output_tokens', 250.0, 'cost_usd', 0.80), map())"
    )
    hook_rows = [
        f"('hk-future-beta-{idx}', 'claude-code', 'sess-future-hooks', 'tool_call', "
        f"toDateTime64('{future_day.isoformat()} 12:00:0{idx}', 6, 'UTC'), "
        f"map('tool_use_id', 'tu-future-beta-{idx}', 'command_head', 'pytest', 'command_sub', '', "
        f"'targets', '[]', 'arguments_hash', 'h-beta-{idx}', "
        "'workdir', '/Users/test/Projects/work/beta', 'verification_kinds', '[\"test\"]'), "
        "map('gate_bypass', 0.0, 'gate_run', 0.0, 'arguments_length', 12.0, 'segments', 1.0))"
        for idx in range(8)
    ]
    run(
        "INSERT INTO introspection.hook_events "
        "(event_id, producer, session_id, event_type, occurred_at, attrs_string, attrs_number) "
        "VALUES " + ", ".join(hook_rows)
    )


@pytest.mark.boundary
@pytest.mark.deferred
def test_clickhouse_backfill_daily_rollups_ignores_hooks_beyond_archive_context() -> None:
    run = _docker_clickhouse_runner(_clickhouse_container())
    signoz_stub = (REPO_ROOT / "tests" / "sandbox" / "signoz-stub.sql").read_text(encoding="utf-8")
    target_day = date(2026, 7, 1)

    run("DROP DATABASE IF EXISTS introspection SYNC")
    try:
        run(signoz_stub)
        facts.install(run, ("claude-code", "codex", "oh-my-pi"))
        _seed_resumed_session_with_future_hooks(run, target_day)

        unfiltered = _query_json_rows(
            run,
            "SELECT project_bucket FROM introspection.session_buckets "
            "WHERE session_id = 'sess-future-hooks'",
        )
        assert unfiltered == [{"project_bucket": "beta"}]

        result = facts.backfill_daily_rollups(run, start_date=target_day, end_date=target_day)
        assert result["dates"] == [target_day.isoformat()]

        day_rows = _fetch_parity_rollups(run, target_day, target_day)
        assert len(day_rows) == 1
        assert day_rows[0]["project_bucket"] == "alpha"
        assert day_rows[0]["bucket_class"] == "code_repo"
        assert int(day_rows[0]["tasks"]) == 1
        assert float(day_rows[0]["cost_usd"]) == pytest.approx(0.80)
    finally:
        run("DROP DATABASE IF EXISTS introspection SYNC")
