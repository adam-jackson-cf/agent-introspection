from __future__ import annotations

import json
import os
import re
import subprocess
from dataclasses import dataclass
from datetime import UTC, date, datetime, timedelta
from typing import Any

import pytest

from agent_introspection import facts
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
)

TREND_STATES = (
    "insufficient_history",
    "improving_resolved",
    "improving_partial",
    "persistent_flat",
    "worsening_emerging",
    "episodic_spike",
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

    create_table = next(s for s in _rollup_sql_statements() if "CREATE TABLE IF NOT EXISTS" in s)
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
    assert "INTERVAL 2 DAY" in today_ddl
    assert "additional_table_filters" not in today_ddl

    history_ddl = by_name[facts.ROLLUP_HISTORY_REFRESHER]
    assert f"REFRESH EVERY 1 DAY OFFSET {facts.ROLLUP_HISTORY_OFFSET_MINUTES} MINUTE" in history_ddl
    assert (
        "DEPENDS ON introspection.refresh_task_diagnostics_history, "
        "introspection.refresh_task_diagnostics_recent"
    ) in history_ddl
    assert f"SETTINGS {facts.HISTORY_RETRY_SETTINGS}" in history_ddl
    assert "APPEND TO introspection.daily_anchor_rollups EMPTY" in history_ddl
    assert "WHERE " not in history_ddl
    assert "additional_table_filters" not in history_ddl

    for ddl in refreshers:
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
        if "daily_anchor_rollups FINAL FORMAT JSONEachRow" in sql:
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
    assert f"SYSTEM REFRESH VIEW introspection.{facts.ROLLUP_HISTORY_REFRESHER}" in ran
    assert f"SYSTEM WAIT VIEW introspection.{facts.ROLLUP_HISTORY_REFRESHER}" in ran

    installed = facts.install(run, sleep=lambda _s: None)
    assert installed["rollups"] == [facts.ROLLUP_TABLE]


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


def test_trend_views_declare_calendar_and_active_windows_and_six_states() -> None:
    statements = _rollup_sql_statements()
    cal_head = "CREATE OR REPLACE VIEW introspection.daily_anchor_trends_calendar"
    act_head = "CREATE OR REPLACE VIEW introspection.daily_anchor_trends_active"
    calendar = next(s for s in statements if cal_head in s)
    active = next(s for s in statements if act_head in s)

    assert "INTERVAL 13 DAY" in calendar
    assert "INTERVAL 55 DAY" in calendar
    assert "row_number() OVER" in active
    assert "active_day_rank <= 14" in active
    assert "active_day_rank <= 56" in active

    for view_sql in (calendar, active):
        assert "FROM introspection.daily_anchor_rollups FINAL" in view_sql
        assert "tasks < 20" in view_sql
        assert "active_days < 14" in view_sql
        for state in TREND_STATES:
            assert f"'{state}'" in view_sql, f"missing trend_state {state}"
        for col in (
            "active_days",
            "tasks",
            "recent_failure_rate",
            "prior_failure_rate",
            "recent_verify_rate",
            "prior_verify_rate",
            "recent_correction_rate",
            "prior_correction_rate",
            "recent_cost_per_task",
            "prior_cost_per_task",
            "rate_ratio",
            "trend_state",
        ):
            assert col in view_sql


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


def _rollup_row(day: date, bucket: str, spec: _DaySpec) -> dict[str, Any]:
    return {
        "date": day.isoformat(),
        "project_bucket": bucket,
        "bucket_class": "code_repo",
        "harness": "claude-code",
        "model": "claude-opus-4-6",
        "effort": "high",
        "service_tier": "standard",
        "is_clean_interactive": 1,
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


def _build_trend_fixture_rows(today: date) -> list[dict[str, Any]]:
    schedules: tuple[tuple[str, range, _DaySpec], ...] = (
        ("bucket-insufficient", range(8), _DaySpec(tasks=2, failed_tool_calls=5)),
        ("bucket-resolved", range(14, 34), _DaySpec(failed_tool_calls=15)),
        ("bucket-resolved", range(14), _DaySpec(failed_tool_calls=0)),
        ("bucket-partial", range(14, 34), _DaySpec(failed_tool_calls=20)),
        ("bucket-partial", range(14), _DaySpec(failed_tool_calls=10)),
        ("bucket-flat", range(14, 34), _DaySpec(failed_tool_calls=10)),
        ("bucket-flat", range(14), _DaySpec(failed_tool_calls=10)),
        ("bucket-worsening", range(14, 34), _DaySpec(failed_tool_calls=4)),
        ("bucket-worsening", range(14), _DaySpec(failed_tool_calls=12)),
        ("bucket-spike", range(14, 34), _DaySpec(failed_tool_calls=4)),
        ("bucket-spike", range(1, 14), _DaySpec(failed_tool_calls=4)),
        ("bucket-spike", range(1), _DaySpec(failed_tool_calls=60)),
        ("bucket-idle-gap", range(40, 60), _DaySpec(failed_tool_calls=15)),
        ("bucket-idle-gap", range(20, 34), _DaySpec(failed_tool_calls=1)),
        ("bucket-archive-150d", range(150, 151), _DaySpec(tasks=5, cost_usd=4.5)),
    )
    return [
        _rollup_row(today - timedelta(days=offset), bucket, spec)
        for bucket, offsets, spec in schedules
        for offset in offsets
    ]


def _query_json_rows(run: facts.SqlRunner, sql: str) -> list[dict[str, Any]]:
    lines = run(f"{sql} FORMAT JSONEachRow").splitlines()
    return [json.loads(line) for line in lines if line.strip()]


def _seed_live_claude_task(run: facts.SqlRunner) -> None:
    ts_str = (datetime.now(UTC).replace(microsecond=0) - timedelta(hours=1)).strftime(
        "%Y-%m-%d %H:%M:%S"
    )
    run(
        "INSERT INTO introspection.spans "
        "(harness, ts, trace_id, span_id, parent_span_id, name, duration_ns, has_error, "
        "status_code, status_message, attrs_string, attrs_number, attrs_bool) VALUES "
        f"('claude-code', toDateTime64('{ts_str}', 9, 'UTC'), 'tr-roll-1', 'sp-int-1', '', "
        "'claude_code.interaction', 5000000000, false, 'OK', '', "
        "map('session.id', 'sess-roll-1', 'model', 'claude-opus-4-6', 'effort', 'high'), "
        "map(), map()), "
        f"('claude-code', toDateTime64('{ts_str}', 9, 'UTC'), 'tr-roll-1', 'sp-llm-1', "
        "'sp-int-1', 'claude_code.llm_request', 2000000000, false, 'OK', '', "
        "map('session.id', 'sess-roll-1', 'model', 'claude-opus-4-6', 'effort', 'high', "
        "'speed', 'fast'), map('ttft_ms', 200.0), map('success', true))"
    )
    run(
        "INSERT INTO introspection.logs "
        "(harness, ts, log_id, trace_id, span_id, event_name, severity, "
        "attrs_string, attrs_number, attrs_bool) VALUES "
        f"('claude-code', toDateTime64('{ts_str}', 9, 'UTC'), 'lg-roll-1', 'tr-roll-1', "
        "'sp-llm-1', 'api_request', 'INFO', "
        "map('session.id', 'sess-roll-1', 'model', 'claude-opus-4-6', 'effort', 'high', "
        "'speed', 'fast'), "
        "map('input_tokens', 1000.0, 'cache_read_tokens', 500.0, "
        "'cache_creation_tokens', 300.0, 'cache_creation_5m_tokens', 100.0, "
        "'cache_creation_1h_tokens', 200.0, 'output_tokens', 250.0, 'cost_usd', 0.75), map())"
    )


def _assert_trend_views(run: facts.SqlRunner) -> None:
    expected_shared = {
        "bucket-insufficient": "insufficient_history",
        "bucket-resolved": "improving_resolved",
        "bucket-partial": "improving_partial",
        "bucket-flat": "persistent_flat",
        "bucket-worsening": "worsening_emerging",
        "bucket-spike": "episodic_spike",
    }
    cal = {
        row["project_bucket"]: row
        for row in _query_json_rows(run, "SELECT * FROM introspection.daily_anchor_trends_calendar")
    }
    act = {
        row["project_bucket"]: row
        for row in _query_json_rows(run, "SELECT * FROM introspection.daily_anchor_trends_active")
    }
    for bucket, state in expected_shared.items():
        assert cal[bucket]["trend_state"] == state
        assert act[bucket]["trend_state"] == state
    assert float(cal["bucket-partial"]["rate_ratio"]) == pytest.approx(0.5)
    assert float(cal["bucket-partial"]["recent_verify_rate"]) == pytest.approx(1.0)
    assert float(cal["bucket-partial"]["recent_cost_per_task"]) == pytest.approx(0.5)

    assert cal["bucket-idle-gap"]["trend_state"] == "insufficient_history"
    assert act["bucket-idle-gap"]["trend_state"] == "improving_resolved"
    assert int(act["bucket-idle-gap"]["recent_active_days"]) == 14
    assert int(act["bucket-idle-gap"]["prior_active_days"]) == 20


@pytest.mark.boundary
@pytest.mark.deferred
def test_clickhouse_daily_rollups_retention_and_ae19_trend_views() -> None:
    run = _docker_clickhouse_runner(_clickhouse_container())
    signoz_stub = (REPO_ROOT / "tests" / "sandbox" / "signoz-stub.sql").read_text(encoding="utf-8")
    today = datetime.now(UTC).date()

    run("DROP DATABASE IF EXISTS introspection SYNC")
    try:
        run(signoz_stub)
        facts.install(run, ("claude-code", "codex", "oh-my-pi"))
        _seed_live_claude_task(run)
        facts.refresh_snapshots(run)

        live_rollups = _query_json_rows(
            run,
            "SELECT harness, model, effort, service_tier, tasks, sessions, "
            "cost_usd, cache_creation_5m_tokens, cache_creation_1h_tokens "
            "FROM introspection.daily_anchor_rollups FINAL",
        )
        assert len(live_rollups) == 1
        assert (int(live_rollups[0]["tasks"]), int(live_rollups[0]["sessions"])) == (1, 1)
        assert live_rollups[0]["service_tier"] == "fast"
        assert float(live_rollups[0]["cost_usd"]) == pytest.approx(0.75)
        assert float(live_rollups[0]["cache_creation_5m_tokens"]) == pytest.approx(100.0)
        assert float(live_rollups[0]["cache_creation_1h_tokens"]) == pytest.approx(200.0)

        fixture_rows = _build_trend_fixture_rows(today)
        payload = "\n".join(json.dumps(row) for row in fixture_rows)
        run(
            "INSERT INTO introspection.daily_anchor_rollups "
            f"SELECT *, now64(3) FROM format(JSONEachRow, {facts.sql_string(payload)})"
        )

        # Re-install must NEVER drop >90d historical rollups
        facts.install(run, ("claude-code", "codex", "oh-my-pi"))
        archived = _query_json_rows(
            run,
            "SELECT project_bucket, tasks, cost_usd FROM introspection.daily_anchor_rollups FINAL "
            "WHERE project_bucket = 'bucket-archive-150d'",
        )
        assert len(archived) == 1
        assert int(archived[0]["tasks"]) == 5
        assert float(archived[0]["cost_usd"]) == pytest.approx(4.5)

        st = facts.status(run)
        loader_views = {row["view"] for row in st["loaders"]}
        assert facts.ROLLUP_TODAY_REFRESHER in loader_views
        assert facts.ROLLUP_HISTORY_REFRESHER in loader_views
        assert int(st["rollups"]["rows"]) >= len(fixture_rows)
        assert st["rollups"]["min_date"] == (today - timedelta(days=150)).isoformat()

        _assert_trend_views(run)
    finally:
        run("DROP DATABASE IF EXISTS introspection SYNC")
