from __future__ import annotations

import base64
import itertools
import json
import os
import re
import subprocess
import time
import tomllib
import urllib.error
import urllib.request
from collections.abc import Callable, Collection, Sequence
from dataclasses import dataclass, field
from datetime import UTC, date, datetime, timedelta
from functools import cache
from importlib.resources import files
from typing import Any, Final, cast

from agent_introspection import command_shape, project_buckets
from agent_introspection.config import (
    AppConfig,
    ConfigurationError,
    SigNozConfig,
    require_host,
)

DATABASE = "introspection"
INSERT_CHUNK_ROWS: Final = 300
INSERT_CHUNK_BYTES: Final = 192 * 1024
VERIFY_PREFIX = f"{DATABASE}_verify"
_VERIFY_STALE_SECONDS = 3600
_VERIFY_NAME = re.compile(rf"^{VERIFY_PREFIX}_(\d+)_\d+$")
_DATABASE_REFERENCE = re.compile(rf"\b{DATABASE}(?=[.;])")
_REFRESH_SCHEDULE = re.compile(
    r"REFRESH EVERY \d+ (?:MINUTE|HOUR|DAY)((?: OFFSET \d+ (?:MINUTE|HOUR))?)"
)
_QUERY_TIMEOUT_SECONDS = 600.0

type SqlRunner = Callable[[str], str]


class FactsError(RuntimeError):
    pass


class RefreshStillRunningError(FactsError):
    pass


class StatementTimeoutError(FactsError):
    pass


@dataclass(frozen=True)
class Loader:
    name: str
    target: str
    select_file: str
    schedule: str
    window: str


_RECORD_LOAD_WINDOW = (
    "observed_timestamp > toUInt64(toUnixTimestamp(now() - INTERVAL 30 MINUTE)) * 1000000000"
)
_RECORD_SWEEP_WINDOW = (
    "observed_timestamp > toUInt64(toUnixTimestamp(now() - INTERVAL 3 DAY)) * 1000000000"
)
_RECORD_BACKFILL_WINDOW = (
    "observed_timestamp >= toUInt64(toUnixTimestamp64Nano(toDateTime64('{start}', 9, 'UTC')))"
    " AND observed_timestamp < toUInt64(toUnixTimestamp64Nano(toDateTime64('{end}', 9, 'UTC')))"
)

MINUTE_SCHEDULE = "EVERY 1 MINUTE"


def sweep_schedule(minute: int) -> str:
    return f"EVERY 1 HOUR OFFSET {minute} MINUTE"


LOADERS = (
    Loader(
        name="load_spans",
        target="spans",
        select_file="select_spans.sql",
        schedule=MINUTE_SCHEDULE,
        window=(
            "timestamp > now() - INTERVAL 1 DAY"
            " AND timestamp + toIntervalNanosecond(duration_nano) > now() - INTERVAL 30 MINUTE"
        ),
    ),
    Loader(
        name="sweep_spans",
        target="spans",
        select_file="select_spans.sql",
        schedule=sweep_schedule(9),
        window=(
            "timestamp > now() - INTERVAL 90 DAY"
            " AND timestamp + toIntervalNanosecond(duration_nano) > now() - INTERVAL 3 DAY"
        ),
    ),
    Loader(
        name="sweep_logs",
        target="logs",
        select_file="select_logs.sql",
        schedule=sweep_schedule(19),
        window="timestamp > toUInt64(toUnixTimestamp(now() - INTERVAL 3 DAY)) * 1000000000",
    ),
    Loader(
        name="load_logs",
        target="logs",
        select_file="select_logs.sql",
        schedule=MINUTE_SCHEDULE,
        window=(
            "observed_timestamp"
            " > toUInt64(toUnixTimestamp(now() - INTERVAL 30 MINUTE)) * 1000000000"
            " AND timestamp > toUInt64(toUnixTimestamp(now() - INTERVAL 7 DAY)) * 1000000000"
        ),
    ),
    Loader(
        name="sweep_hook_events",
        target="hook_events",
        select_file="select_hook_events.sql",
        schedule=sweep_schedule(29),
        window=_RECORD_SWEEP_WINDOW,
    ),
    Loader(
        name="load_hook_events",
        target="hook_events",
        select_file="select_hook_events.sql",
        schedule=MINUTE_SCHEDULE,
        window=_RECORD_LOAD_WINDOW,
    ),
)

RETIRED_OBJECTS = (
    "DROP VIEW IF EXISTS introspection.sweep_session_projects",
    "DROP VIEW IF EXISTS introspection.load_session_projects",
    "DROP VIEW IF EXISTS introspection.session_project",
    "DROP TABLE IF EXISTS introspection.session_projects",
    "DROP VIEW IF EXISTS introspection.refresh_task_labels",
    "DROP VIEW IF EXISTS introspection.refresh_task_labels_history",
    "DROP VIEW IF EXISTS introspection.refresh_task_labels_recent",
    "DROP VIEW IF EXISTS introspection.task_labels_snapshot",
    "DROP TABLE IF EXISTS introspection.task_labels_history",
    "DROP TABLE IF EXISTS introspection.task_labels_recent",
    "DROP VIEW IF EXISTS introspection.task_labels",
    "DROP VIEW IF EXISTS introspection.daily_anchor_trends_calendar",
    "DROP VIEW IF EXISTS introspection.daily_anchor_trends_active",
)

_BACKFILL_WINDOWS = {
    "spans": (
        "timestamp >= toDateTime64('{start}', 9, 'UTC')"
        " AND timestamp < toDateTime64('{end}', 9, 'UTC')"
    ),
    "logs": (
        "timestamp >= toUInt64(toUnixTimestamp64Nano(toDateTime64('{start}', 9, 'UTC')))"
        " AND timestamp < toUInt64(toUnixTimestamp64Nano(toDateTime64('{end}', 9, 'UTC')))"
    ),
    "hook_events": _RECORD_BACKFILL_WINDOW,
}
_SELECT_FILES = {
    "spans": "select_spans.sql",
    "logs": "select_logs.sql",
    "hook_events": "select_hook_events.sql",
}


SNAPSHOT_DAYS = 90
_SNAPSHOT_BOUND = f"ts >= now64(9) - INTERVAL {SNAPSHOT_DAYS + 1} DAY"
SNAPSHOT_FILTERS = (
    f"additional_table_filters = {{'{DATABASE}.spans': '{_SNAPSHOT_BOUND}', "
    f"'{DATABASE}.logs': '{_SNAPSHOT_BOUND}'}}"
)
REFRESH_MAX_MEMORY = 1536 * 1024 * 1024
REFRESH_SPILL_BYTES = REFRESH_MAX_MEMORY // 2
REFRESH_SETTINGS = (
    "max_threads = 2, "
    f"max_memory_usage = {REFRESH_MAX_MEMORY}, "
    f"max_bytes_before_external_group_by = {REFRESH_SPILL_BYTES}, "
    f"max_bytes_before_external_sort = {REFRESH_SPILL_BYTES}, "
    "join_algorithm = 'grace_hash,hash', "
    "max_block_size = 8192"
)
BACKFILL_WINDOW = timedelta(hours=6)
LOAD_SETTINGS = f"{REFRESH_SETTINGS}, max_insert_threads = 1"
RECENT_PERIOD_MINUTES = 20
RECENT_OFFSET_MINUTES = {
    "usage_events": 1,
    "task_outcomes": 2,
    "task_diagnostics": 4,
    "tool_calls": 6,
    "user_signals": 7,
    "model_calls": 8,
    "model_call_attempts": 11,
}
HISTORY_FIRST_OFFSET_MINUTES = 35
HISTORY_OFFSET_STEP_MINUTES = 10
REFRESH_RETRY_BACKOFF_MS = RECENT_PERIOD_MINUTES * 60_000
HISTORY_RETRY_BACKOFF_MS = 80 * 60_000
SWEEP_RETRY_BACKOFF_MS = 60 * 60_000
LOADER_RETRY_INITIAL_BACKOFF_MS = 30_000
LOADER_RETRY_MAX_BACKOFF_MS = 60_000


def refresh_retry_settings(
    retries: int, initial_ms: int = REFRESH_RETRY_BACKOFF_MS, max_ms: int | None = None
) -> str:
    return (
        f"refresh_retries = {retries}, "
        f"refresh_retry_initial_backoff_ms = {initial_ms}, "
        f"refresh_retry_max_backoff_ms = {initial_ms if max_ms is None else max_ms}"
    )


LOADER_RETRY_SETTINGS = refresh_retry_settings(
    3, LOADER_RETRY_INITIAL_BACKOFF_MS, LOADER_RETRY_MAX_BACKOFF_MS
)
SWEEP_RETRY_SETTINGS = refresh_retry_settings(1, SWEEP_RETRY_BACKOFF_MS)
RECENT_RETRY_SETTINGS = refresh_retry_settings(2)
HISTORY_RETRY_SETTINGS = refresh_retry_settings(3, HISTORY_RETRY_BACKOFF_MS)
HISTORY_END_DAYS = 6
BOUNDARY_DAYS = 7
RECENT_START_DAYS = 8
RECENT_CONTEXT_DAYS = 1


def _days_before_today(days: int) -> str:
    return f"toStartOfDay(now64(9), 'UTC') - INTERVAL {days} DAY"


_RECENT_BOUND = f"ts >= {_days_before_today(RECENT_START_DAYS + RECENT_CONTEXT_DAYS)}".replace(
    "'", "\\'"
)
RECENT_FILTERS = (
    f"additional_table_filters = {{'{DATABASE}.spans': '{_RECENT_BOUND}', "
    f"'{DATABASE}.logs': '{_RECENT_BOUND}'}}"
)


@dataclass(frozen=True)
class Snapshot:
    view: str
    order_by: str
    time_column: str = "ts"
    views_file: str = "003_views.sql"
    reads: str | tuple[str, ...] = ""

    def upstream_views(self) -> tuple[str, ...]:
        if not self.reads:
            return ()
        return (self.reads,) if isinstance(self.reads, str) else self.reads


VIEW_FILES = ("003_views.sql", "005_diagnostics.sql")
SNAPSHOTS = (
    Snapshot("usage_events", "(harness, ts)"),
    Snapshot("task_outcomes", "(harness, start_ts)", "start_ts"),
    Snapshot("tool_calls", "(harness, ts)"),
    Snapshot("user_signals", "(harness, ts)"),
    Snapshot("model_calls", "(harness, ts)"),
    Snapshot("model_call_attempts", "(harness, ts)"),
    Snapshot(
        "task_diagnostics",
        "(harness, start_ts)",
        "start_ts",
        "005_diagnostics.sql",
        ("usage_events", "task_outcomes", "tool_calls", "model_calls"),
    ),
)
assert set(RECENT_OFFSET_MINUTES) == {s.view for s in SNAPSHOTS}, "one recent minute per snapshot"


@dataclass(frozen=True)
class RollupRefresher:
    name: str
    schedule: str
    retry_settings: str
    depends_on: tuple[str, ...]
    where_clause: str
    rollup_date_filter: str


def _rollup_cutoff_date(days: int) -> str:
    return f"toDate(now64(9) - INTERVAL {days} DAY, 'UTC')"


ROLLUP_TABLE = "daily_anchor_rollups"
ROLLUP_FILE = "006_rollups.sql"
ROLLUP_ARCHIVE_VIEWS: Final = ("usage_events", "task_outcomes", "tool_calls", "model_calls")
ROLLUP_ARCHIVE_SESSION_BUCKETS_TABLE: Final = "session_buckets_archive"
ROLLUP_ARCHIVE_SESSION_BUCKET_VIEWS: Final = ("task_outcomes", "tool_calls")
ROLLUP_ARCHIVE_DIAGNOSTICS_VIEW: Final = "task_diagnostics_archive"
_SESSION_BUCKETS_REF = re.compile(rf"\b{DATABASE}\.session_buckets\b")
ROLLUP_TODAY_REFRESHER = "refresh_daily_anchor_rollups_today"
ROLLUP_HISTORY_REFRESHER = "refresh_daily_anchor_rollups_history"
ROLLUP_HISTORY_DAYS = 89
ROLLUP_TODAY_DAYS = 2
ROLLUP_TODAY_OFFSET_MINUTES = 39
ROLLUP_HISTORY_OFFSET_MINUTES = HISTORY_FIRST_OFFSET_MINUTES + HISTORY_OFFSET_STEP_MINUTES * len(
    SNAPSHOTS
)
ROLLUP_REFRESHERS = (
    RollupRefresher(
        name=ROLLUP_HISTORY_REFRESHER,
        schedule=f"EVERY 1 DAY OFFSET {ROLLUP_HISTORY_OFFSET_MINUTES} MINUTE",
        retry_settings=HISTORY_RETRY_SETTINGS,
        depends_on=("refresh_task_diagnostics_history", "refresh_task_diagnostics_recent"),
        where_clause=(
            f"WHERE toDate(start_ts, 'UTC') >= {_rollup_cutoff_date(ROLLUP_HISTORY_DAYS)}"
        ),
        rollup_date_filter=f"date >= {_rollup_cutoff_date(ROLLUP_HISTORY_DAYS)}",
    ),
    RollupRefresher(
        name=ROLLUP_TODAY_REFRESHER,
        schedule=f"EVERY 1 HOUR OFFSET {ROLLUP_TODAY_OFFSET_MINUTES} MINUTE",
        retry_settings=SWEEP_RETRY_SETTINGS,
        depends_on=("refresh_task_diagnostics_recent",),
        where_clause=f"WHERE toDate(start_ts, 'UTC') >= {_rollup_cutoff_date(ROLLUP_TODAY_DAYS)}",
        rollup_date_filter=f"date >= {_rollup_cutoff_date(ROLLUP_TODAY_DAYS)}",
    ),
)

_ROLLUP_SELECT = """
WITH new_groups AS (
    SELECT
        toDate(start_ts, 'UTC') AS date,
        project_bucket,
        bucket_class,
        harness,
        model,
        effort,
        service_tier,
        is_clean_interactive,
        toUInt64(count()) AS tasks,
        toUInt64(uniqExact(session_id)) AS sessions,
        toUInt64(countIf(is_structural_clean = 1)) AS structural_clean_tasks,
        toUInt64(countIf(edited_source_code = 1)) AS edited_source_tasks,
        toUInt64(countIf(edited_source_code = 1 AND verified_after_last_edit = 1))
            AS verified_tasks,
        toUInt64(countIf(abandoned_red_verify = 1)) AS abandoned_red_verify_tasks,
        toUInt64(countIf(ended_on_failed_tool = 1)) AS ended_on_failed_tool_tasks,
        toUInt64(countIf(post_edit_vcs_diff = 1)) AS post_edit_vcs_diff_tasks,
        toUInt64(countIf(has_error_burst = 1)) AS error_burst_tasks,
        toUInt64(countIf(has_edit_ping_pong = 1)) AS edit_ping_pong_tasks,
        toUInt64(sum(tool_calls)) AS tool_calls,
        toUInt64(sum(failed_tool_calls)) AS failed_tool_calls,
        toUInt64(sum(verify_calls)) AS verify_calls,
        toUInt64(sum(zero_edit_verify_flakes)) AS zero_edit_verify_flakes,
        toUInt64(sum(duplicate_exact_rereads)) AS duplicate_exact_rereads,
        toUInt64(sum(compaction_count)) AS compaction_count,
        toUInt64(sum(inferred_compaction_count)) AS inferred_compaction_count,
        toUInt64(sum(sidecar_judge_calls)) AS sidecar_judge_calls,
        toFloat64(sum(sidecar_judge_seconds)) AS sidecar_judge_seconds,
        toFloat64(sum(sidecar_judge_cost_usd)) AS sidecar_judge_cost_usd,
        toFloat64(sum(d.cost_usd)) AS cost_usd,
        toFloat64(sum(subagent_cost_usd)) AS subagent_cost_usd,
        toFloat64(sum(failure_recovery_seconds)) AS failure_recovery_seconds,
        toFloat64(sum(failure_recovery_tokens)) AS failure_recovery_tokens,
        toFloat64(sum(cache_creation_5m_tokens)) AS cache_creation_5m_tokens,
        toFloat64(sum(cache_creation_1h_tokens)) AS cache_creation_1h_tokens,
        toUInt64(countIf(labelled = 1)) AS labelled_tasks,
        toUInt64(countIf(coalesce(corrected_next, 0) = 1)) AS corrected_next_tasks,
        toUInt64(countIf(corrected_next IS NOT NULL)) AS corrected_next_den,
        toUInt64(countIf(friction_target_next = 'assistant')) AS assistant_friction_next_tasks,
        toUInt64(countIf(friction_target_next = 'environment_or_tooling'))
            AS env_friction_next_tasks,
        toUInt64(countIf(coalesce(proactive_gap_next, 0.0) >= 0.5)) AS proactive_gap_next_tasks,
        toUInt64(countIf(proactive_gap_next IS NOT NULL)) AS proactive_gap_next_den,
        now64(3) AS refreshed_at,
        toUInt64(countIf(coalesce(errored, 0) = 1)) AS errored_tasks,
        toUInt64(countIf(coalesce(interrupted, 0) = 1)) AS interrupted_tasks,
        toUInt64(countIf(coalesce(steered, 0) = 1)) AS steered_tasks,
        toUInt64(countIf(sentiment_next = 'frustrated')) AS frustrated_next_tasks,
        toUInt64(countIf(correction_kind_next = 'ignored_instruction'))
            AS ignored_instruction_tasks,
        toUInt64(countIf(correction_kind_next = 'missed_context')) AS missed_context_tasks,
        toUInt64(sum(instruction_load_calls)) AS instruction_load_calls,
        toUInt64(countIf(cache_cliff = 1)) AS cache_cliff_tasks,
        toUInt64(sum(input_tokens)) AS input_tokens,
        toUInt64(sum(cached_input)) AS cached_input,
        toUInt64(sum(cache_creation_input)) AS cache_creation_input,
        toUInt64(countIf(is_subagent = 0 AND d.delegations > 0)) AS delegated_tasks,
        toUInt64(countIf(is_subagent = 0 AND d.delegations > 0 AND coalesce(errored, 0) = 1))
            AS delegated_errored_tasks,
        toUInt64(sum(d.delegations)) AS delegations,
        toFloat64(sumIf(d.cost_usd, coalesce(errored, 0) = 1)) AS errored_cost_usd,
        toFloat64(sumIf(d.cost_usd, is_structural_clean = 1)) AS structural_clean_cost_usd,
        toFloat64(sumIf(d.cost_usd, edited_source_code = 1 AND verified_after_last_edit = 1))
            AS verified_edit_cost_usd,
        toUInt64(sum(d.gate_bypasses)) AS gate_bypasses,
        toUInt64(countIf(d.gate_bypasses > 0)) AS gate_bypass_tasks,
        toUInt64(sum(policy_blocked_calls)) AS policy_blocked_calls,
        toUInt64(sum(env_errors)) AS env_failure_calls,
        toUInt64(countIf(env_errors > 0)) AS env_failure_tasks,
        toUInt64(sum(build_compile_errors)) AS build_compile_errors,
        toUInt64(sum(sidecar_judge_fired)) AS sidecar_judge_fired,
        toUInt64(countIf(v2_labelled = 1)) AS v2_labelled_tasks,
        toUInt64(countIf(unclassified_correction_next = 1)) AS unclassified_correction_tasks,
        toFloat64(sum(duration_seconds)) AS duration_seconds,
        toUInt64(sum(model_steps)) AS model_steps,
        toUInt64(sum(greatest(0.0, coalesce(reasoning_tokens, 0.0)))) AS reasoning_tokens,
        toUInt64(sum(runtime_errors)) AS runtime_errors
    FROM {source_view} AS d
    {where_clause}
        AND is_subagent = 0
    GROUP BY
        date,
        project_bucket,
        bucket_class,
        harness,
        model,
        effort,
        service_tier,
        is_clean_interactive
)
SELECT * FROM new_groups
UNION ALL
SELECT
    existing.date AS date,
    existing.project_bucket AS project_bucket,
    existing.bucket_class AS bucket_class,
    existing.harness AS harness,
    existing.model AS model,
    existing.effort AS effort,
    existing.service_tier AS service_tier,
    existing.is_clean_interactive AS is_clean_interactive,
    toUInt64(0) AS tasks,
    toUInt64(0) AS sessions,
    toUInt64(0) AS structural_clean_tasks,
    toUInt64(0) AS edited_source_tasks,
    toUInt64(0) AS verified_tasks,
    toUInt64(0) AS abandoned_red_verify_tasks,
    toUInt64(0) AS ended_on_failed_tool_tasks,
    toUInt64(0) AS post_edit_vcs_diff_tasks,
    toUInt64(0) AS error_burst_tasks,
    toUInt64(0) AS edit_ping_pong_tasks,
    toUInt64(0) AS tool_calls,
    toUInt64(0) AS failed_tool_calls,
    toUInt64(0) AS verify_calls,
    toUInt64(0) AS zero_edit_verify_flakes,
    toUInt64(0) AS duplicate_exact_rereads,
    toUInt64(0) AS compaction_count,
    toUInt64(0) AS inferred_compaction_count,
    toUInt64(0) AS sidecar_judge_calls,
    toFloat64(0) AS sidecar_judge_seconds,
    toFloat64(0) AS sidecar_judge_cost_usd,
    toFloat64(0) AS cost_usd,
    toFloat64(0) AS subagent_cost_usd,
    toFloat64(0) AS failure_recovery_seconds,
    toFloat64(0) AS failure_recovery_tokens,
    toFloat64(0) AS cache_creation_5m_tokens,
    toFloat64(0) AS cache_creation_1h_tokens,
    toUInt64(0) AS labelled_tasks,
    toUInt64(0) AS corrected_next_tasks,
    toUInt64(0) AS corrected_next_den,
    toUInt64(0) AS assistant_friction_next_tasks,
    toUInt64(0) AS env_friction_next_tasks,
    toUInt64(0) AS proactive_gap_next_tasks,
    toUInt64(0) AS proactive_gap_next_den,
    now64(3) AS refreshed_at,
    toUInt64(0) AS errored_tasks,
    toUInt64(0) AS interrupted_tasks,
    toUInt64(0) AS steered_tasks,
    toUInt64(0) AS frustrated_next_tasks,
    toUInt64(0) AS ignored_instruction_tasks,
    toUInt64(0) AS missed_context_tasks,
    toUInt64(0) AS instruction_load_calls,
    toUInt64(0) AS cache_cliff_tasks,
    toUInt64(0) AS input_tokens,
    toUInt64(0) AS cached_input,
    toUInt64(0) AS cache_creation_input,
    toUInt64(0) AS delegated_tasks,
    toUInt64(0) AS delegated_errored_tasks,
    toUInt64(0) AS delegations,
    toFloat64(0) AS errored_cost_usd,
    toFloat64(0) AS structural_clean_cost_usd,
    toFloat64(0) AS verified_edit_cost_usd,
    toUInt64(0) AS gate_bypasses,
    toUInt64(0) AS gate_bypass_tasks,
    toUInt64(0) AS policy_blocked_calls,
    toUInt64(0) AS env_failure_calls,
    toUInt64(0) AS env_failure_tasks,
    toUInt64(0) AS build_compile_errors,
    toUInt64(0) AS sidecar_judge_fired,
    toUInt64(0) AS v2_labelled_tasks,
    toUInt64(0) AS unclassified_correction_tasks,
    toFloat64(0) AS duration_seconds,
    toUInt64(0) AS model_steps,
    toUInt64(0) AS reasoning_tokens,
    toUInt64(0) AS runtime_errors
FROM (
    SELECT
        date,
        project_bucket,
        bucket_class,
        harness,
        model,
        effort,
        service_tier,
        is_clean_interactive
    FROM introspection.daily_anchor_rollups FINAL
    WHERE {rollup_date_filter} AND tasks > 0
) AS existing
LEFT ANTI JOIN new_groups
    ON existing.date = new_groups.date
    AND existing.project_bucket = new_groups.project_bucket
    AND existing.bucket_class = new_groups.bucket_class
    AND existing.harness = new_groups.harness
    AND existing.model = new_groups.model
    AND existing.effort = new_groups.effort
    AND existing.service_tier = new_groups.service_tier
    AND existing.is_clean_interactive = new_groups.is_clean_interactive
""".strip()


def history_schedule(snapshot: Snapshot) -> str:
    offset = HISTORY_FIRST_OFFSET_MINUTES + HISTORY_OFFSET_STEP_MINUTES * SNAPSHOTS.index(snapshot)
    return f"EVERY 1 DAY OFFSET {offset} MINUTE"


def recent_schedule(snapshot: Snapshot) -> str:
    offset = RECENT_OFFSET_MINUTES[snapshot.view]
    return f"EVERY {RECENT_PERIOD_MINUTES} MINUTE OFFSET {offset} MINUTE"


REGISTRY_FILE = "signal_support.toml"
_ALIGNMENTS = ("aligned", "differs", "not applicable", "not emitted")
REACHES = frozenset({"aligned", "differs", "not applicable"})
_ROUTELESS = frozenset({"not applicable", "not emitted"})
_HARNESS_GROUPS = {"codex": ("codex-app-server", "codex_cli_rs", "codex_exec")}
ENABLED_HARNESSES = f"(SELECT harness FROM {DATABASE}.harnesses WHERE enabled = 1)"


def enabled_filter(column: str = "harness") -> str:
    return f"{column} IN {ENABLED_HARNESSES}"


SOURCE_TABLES = {"spans": "spans", "logs": "logs", "hooks": "hook_rows"}
_SOURCES = tuple(SOURCE_TABLES)

type Row = dict[str, str | int]


class RegistryError(ValueError):
    pass


@dataclass(frozen=True)
class Registry:
    signals: list[Row]
    routes: list[Row]
    support: list[Row]
    strays: list[Row]
    excluded: list[Row]
    harnesses: dict[str, str] = field(default_factory=dict)
    views: dict[str, str] = field(default_factory=dict)
    requires: dict[str, tuple[str, ...]] = field(default_factory=dict)
    producers: dict[str, str] = field(default_factory=dict)


def _sql(name: str) -> str:
    return files("agent_introspection.facts_sql").joinpath(name).read_text()


def command_shape_sql() -> str:
    return command_shape.fill(_sql("command_shape.sql"), command_shape.sql_parts())


@cache
def registry_harnesses() -> tuple[str, ...]:
    harnesses = cast(dict[str, str], tomllib.loads(_sql(REGISTRY_FILE)).get("harnesses", {}))
    if not harnesses:
        raise RegistryError("registry needs [harnesses]")
    return tuple(harnesses)


def render_select(select_file: str, window: str) -> str:
    select = _sql(select_file)
    if "{" + "command_shape}" in select:
        select = command_shape.fill(select, {"command_shape": command_shape_sql().rstrip("\n")})
    services = ", ".join(map(sql_string, registry_harnesses()))
    return command_shape.fill(select, {"services": services, "window": window})


def loader_ddl(loader: Loader) -> str:
    retry = LOADER_RETRY_SETTINGS if loader.schedule == MINUTE_SCHEDULE else SWEEP_RETRY_SETTINGS
    return (
        f"CREATE MATERIALIZED VIEW {DATABASE}.{loader.name}\n"
        f"REFRESH {loader.schedule}\n"
        f"SETTINGS {retry}\n"
        f"APPEND TO {DATABASE}.{loader.target} EMPTY\n"
        f"AS\n{render_select(loader.select_file, loader.window).rstrip()}\n"
        f"SETTINGS {LOAD_SETTINGS}"
    )


def snapshot_refreshers(snapshot: Snapshot) -> tuple[str, str]:
    return (f"refresh_{snapshot.view}_history", f"refresh_{snapshot.view}_recent")


def snapshot_statements(snapshot: Snapshot) -> list[str]:
    base = f"{DATABASE}.{snapshot.view}"
    column = snapshot.time_column
    boundary = _days_before_today(BOUNDARY_DAYS)
    history, recent = (f"{base}_history", f"{base}_recent")

    def refresher(part: int, schedule: str, table: str, keep: str, filters: str) -> str:
        minute_loaders = (loader for loader in LOADERS if loader.schedule == MINUTE_SCHEDULE)
        waits = [f"{DATABASE}.{loader.name}" for loader in minute_loaders]
        for upstream_view in snapshot.upstream_views():
            upstream = next(s for s in SNAPSHOTS if s.view == upstream_view)
            waits.append(f"{DATABASE}.{snapshot_refreshers(upstream)[part]}")
        return (
            f"CREATE MATERIALIZED VIEW {DATABASE}.{snapshot_refreshers(snapshot)[part]}\n"
            f"REFRESH {schedule} DEPENDS ON {', '.join(waits)}\n"
            f"SETTINGS {(HISTORY_RETRY_SETTINGS, RECENT_RETRY_SETTINGS)[part]}\n"
            f"TO {table} EMPTY\nAS SELECT * FROM {base} WHERE {keep}\n"
            f"SETTINGS {REFRESH_SETTINGS}, {filters}"
        )

    return [
        f"DROP VIEW IF EXISTS {DATABASE}.refresh_{snapshot.view}",
        *(f"DROP VIEW IF EXISTS {DATABASE}.{name}" for name in snapshot_refreshers(snapshot)),
        f"DROP TABLE IF EXISTS {base}_snapshot",
        *(f"DROP TABLE IF EXISTS {table}" for table in (history, recent)),
        *(
            f"CREATE TABLE {table} ENGINE = MergeTree ORDER BY {snapshot.order_by}"
            f" EMPTY AS SELECT * FROM {base}"
            for table in (history, recent)
        ),
        f"CREATE VIEW {base}_snapshot AS\n"
        f"SELECT * FROM {history} WHERE {column} < {boundary}\n"
        f"UNION ALL\n"
        f"SELECT * FROM {recent} WHERE {column} >= {boundary}",
        refresher(
            0,
            history_schedule(snapshot),
            history,
            f"{column} < {_days_before_today(HISTORY_END_DAYS)}",
            SNAPSHOT_FILTERS,
        ),
        refresher(
            1,
            recent_schedule(snapshot),
            recent,
            f"{column} >= {_days_before_today(RECENT_START_DAYS)}",
            RECENT_FILTERS,
        ),
    ]


def _require(condition: bool, message: str) -> None:
    if not condition:
        raise RegistryError(message)


def _text(entry: dict[str, Any], key: str, where: str) -> str:
    value = entry.get(key)
    _require(isinstance(value, str) and value.strip() != "", f"{where}: {key} must be text")
    return cast(str, value)


def _parse_routes(
    entries: list[dict[str, Any]], harnesses: dict[str, str]
) -> tuple[list[Row], dict[str, list[str]]]:
    rows: list[Row] = []
    covered_by: dict[str, list[str]] = {}
    for entry in entries:
        route = _text(entry, "id", "route")
        _require(route not in covered_by, f"duplicate route {route}")
        source = _text(entry, "source", route)
        _require(source in _SOURCES, f"{route}: source must be one of {', '.join(_SOURCES)}")
        expect = entry.get("expect", "rows")
        _require(expect in ("rows", "events"), f"{route}: expect must be rows or events")
        covered = cast(list[str], entry.get("harnesses", []))
        _require(bool(covered) and set(covered) <= set(harnesses), f"{route}: unknown harness")
        covered_by[route] = covered
        rows.extend(
            {
                "route": route,
                "harness": harness,
                "harness_label": harnesses[harness],
                "source": source,
                "match": _text(entry, "match", route),
                "expect": expect,
                "description": _text(entry, "description", route),
            }
            for harness in covered
        )
    return rows, covered_by


def _parse_strays(
    entries: list[dict[str, Any]], harnesses: dict[str, str], producers: dict[str, str]
) -> list[Row]:
    rows: list[Row] = []
    for entry in entries:
        stray = _text(entry, "id", "stray")
        harness = _text(entry, "harness", stray)
        _require(harness in harnesses or harness in producers, f"{stray}: unknown harness")
        source = _text(entry, "source", stray)
        _require(source in _SOURCES, f"{stray}: source must be one of {', '.join(_SOURCES)}")
        rows.append({
            "stray": stray,
            "harness": harness,
            "source": source,
            "match": _text(entry, "match", stray),
            "reason": _text(entry, "reason", stray),
        })
    return rows


def _expand_support(declared: dict[str, dict[str, str]]) -> dict[str, dict[str, str]]:
    expanded: dict[str, dict[str, str]] = {}
    for key, value in declared.items():
        for harness in _HARNESS_GROUPS.get(key, (key,)):
            if key in _HARNESS_GROUPS and harness in declared:
                continue
            expanded[harness] = value
    return expanded


def _parse_support(
    signal: str,
    unit: str,
    declared: dict[str, dict[str, str]],
    harnesses: dict[str, str],
    covered_by: dict[str, list[str]],
) -> list[Row]:
    expanded = _expand_support(declared)
    _require(set(expanded) == set(harnesses), f"{signal}: support must cover every harness")
    rows: list[Row] = []
    for harness, label in harnesses.items():
        value = expanded[harness]
        alignment = value.get("alignment", "")
        _require(alignment in _ALIGNMENTS, f"{signal}/{harness}: unknown alignment")
        route = value.get("route", "")
        note = value.get("note", "")
        if alignment in _ROUTELESS:
            _require(route == "", f"{signal}/{harness}: {alignment} has no route")
        else:
            _require(harness in covered_by.get(route, []), f"{signal}/{harness}: bad route")
        _require(
            alignment == "aligned" or note != "", f"{signal}/{harness}: {alignment} needs a note"
        )
        rows.append({
            "signal": signal,
            "harness": harness,
            "harness_label": label,
            "route": route,
            "unit": unit,
            "alignment": alignment,
            "note": note,
        })
    _require(
        any(row["route"] != "" for row in rows),
        f"{signal}: no harness emits it; list it under [[excluded]]",
    )
    return rows


def _parse_excluded(
    entries: list[dict[str, Any]], harnesses: dict[str, str], views: dict[str, str]
) -> list[Row]:
    rows: list[Row] = []
    for entry in entries:
        signal = _text(entry, "id", "excluded")
        view = _text(entry, "view", signal)
        _require(view in views, f"{signal}: unknown view {view}")
        missing = cast(list[str], entry.get("missing", []))
        _require(set(missing) <= set(harnesses), f"{signal}: unknown harness")
        _require(
            set(missing) == set(harnesses),
            f"{signal}: [[excluded]] is for signals no harness produces; list it as a "
            "[[signal]] with `not emitted` for the harnesses that lack it",
        )
        rows.append({
            "signal": signal,
            "view": view,
            "title": _text(entry, "title", signal),
            "missing": ", ".join(harnesses[harness] for harness in missing),
            "reason": _text(entry, "reason", signal),
        })
    return rows


def parse_registry(document: dict[str, Any]) -> Registry:
    harnesses = cast(dict[str, str], document.get("harnesses", {}))
    views = cast(dict[str, str], document.get("views", {}))
    _require(bool(harnesses) and bool(views), "registry needs [harnesses] and [views]")
    routes, covered_by = _parse_routes(document.get("route", []), harnesses)
    signals: list[Row] = []
    support: list[Row] = []
    for order, entry in enumerate(document.get("signal", [])):
        signal = _text(entry, "id", "signal")
        _require(all(row["signal"] != signal for row in signals), f"duplicate signal {signal}")
        view = _text(entry, "view", signal)
        _require(view in views, f"{signal}: unknown view {view}")
        scope = entry.get("scope", "harness")
        _require(scope in ("harness", "system"), f"{signal}: scope must be harness or system")
        unit = _text(entry, "unit", signal)
        signals.append({
            "signal": signal,
            "view": view,
            "view_title": views[view],
            "view_order": list(views).index(view),
            "title": _text(entry, "title", signal),
            "question": _text(entry, "question", signal),
            "unit": unit,
            "formula": _text(entry, "formula", signal),
            "scope": scope,
            "sort": order,
        })
        declared = cast(dict[str, dict[str, str]], entry.get("support", {}))
        if scope == "system":
            _require(not declared, f"{signal}: system signals have no per-harness support")
        else:
            support.extend(_parse_support(signal, unit, declared, harnesses, covered_by))
    excluded = _parse_excluded(document.get("excluded", []), harnesses, views)
    listed = {row["signal"] for row in signals}
    _require(
        not listed & {row["signal"] for row in excluded},
        "a signal cannot be both listed and excluded",
    )
    return Registry(
        signals=signals,
        routes=routes,
        support=support,
        strays=_parse_strays(document.get("stray", []), harnesses, document.get("producers", {})),
        excluded=excluded,
        harnesses=dict(harnesses),
        views=dict(views),
        requires=_requirements(document),
        producers=dict(document.get("producers", {})),
    )


def _requirements(document: dict[str, Any]) -> dict[str, tuple[str, ...]]:
    from agent_introspection import capabilities

    return capabilities.requirements(document) if "capability" in document else {}


def load_registry() -> Registry:
    return parse_registry(tomllib.loads(_sql(REGISTRY_FILE)))


def enabled_harnesses(registry: Registry, enabled: Sequence[str] | None) -> tuple[str, ...]:
    if enabled is None:
        return tuple(registry.harnesses)
    unknown = [
        key for key in enabled if key not in registry.harnesses and key not in _HARNESS_GROUPS
    ]
    if unknown:
        raise ConfigurationError(
            f"harnesses.enabled: unknown harness {', '.join(unknown)}; known: "
            + ", ".join([*registry.harnesses, *_HARNESS_GROUPS])
        )
    chosen = {harness for key in enabled for harness in _HARNESS_GROUPS.get(key, (key,))}
    return tuple(harness for harness in registry.harnesses if harness in chosen)


def harness_rows(registry: Registry, enabled: Sequence[str]) -> list[Row]:
    return [
        {"harness": harness, "label": label, "enabled": int(harness in enabled)}
        for harness, label in registry.harnesses.items()
    ]


def hidden_signals(registry: Registry, enabled: Sequence[str]) -> list[Row]:
    hidden: list[Row] = []
    for signal in registry.signals:
        by_note: dict[str, list[str]] = {}
        for row in registry.support:
            if (
                row["signal"] == signal["signal"]
                and row["harness"] in enabled
                and row["alignment"] not in REACHES
            ):
                by_note.setdefault(str(row["note"]), []).append(str(row["harness_label"]))
        hidden.extend(
            {
                "signal": signal["signal"],
                "view": signal["view"],
                "title": signal["title"],
                "missing": ", ".join(labels),
                "note": note,
            }
            for note, labels in by_note.items()
        )
    return hidden


def sql_string(value: str) -> str:
    return "'" + value.replace("\\", "\\\\").replace("'", "\\'") + "'"


def insert_chunks(lines: Sequence[str]) -> list[list[str]]:
    chunks: list[list[str]] = []
    size = 0
    for line in lines:
        if (
            not chunks
            or len(chunks[-1]) >= INSERT_CHUNK_ROWS
            or size + len(line) > INSERT_CHUNK_BYTES
        ):
            chunks.append([])
            size = 0
        chunks[-1].append(line)
        size += len(line) + 1
    return chunks


def registry_statements(registry: Registry, enabled: Sequence[str]) -> list[str]:
    tables: dict[str, list[Row]] = {
        "harnesses": harness_rows(registry, enabled),
        "signals": registry.signals,
        "signal_routes": registry.routes,
        "signal_support": registry.support,
        "signal_strays": registry.strays,
        "signal_exclusions": registry.excluded,
    }
    return [
        f"INSERT INTO {DATABASE}.{table} SELECT * FROM format(JSONEachRow, "
        + sql_string("\n".join(json.dumps(row, ensure_ascii=False) for row in rows))
        + ")"
        for table, rows in tables.items()
        if rows
    ]


def route_check_statements(registry: Registry) -> list[str]:
    predicates = {(str(r["source"]), str(r["match"])) for r in [*registry.routes, *registry.strays]}
    return [
        f"SELECT countIf({match}) FROM {DATABASE}.{SOURCE_TABLES[source]} WHERE 0 FORMAT Null"
        for source, match in sorted(predicates)
    ]


def render_view_sql(views_file: str) -> str:
    return command_shape.fill(_sql(views_file), project_buckets.sql_parts())


def view_file_statements(views_file: str) -> list[str]:
    steps = [
        step
        for snapshot in SNAPSHOTS
        if snapshot.views_file == views_file
        for step in snapshot_statements(snapshot)
    ]
    return [render_view_sql(views_file), *steps]


def rollup_refresher_ddl(refresher: RollupRefresher) -> str:
    waits = ", ".join(f"{DATABASE}.{dep}" for dep in refresher.depends_on)
    select = _ROLLUP_SELECT.format(
        source_view=f"{DATABASE}.task_diagnostics_snapshot",
        where_clause=refresher.where_clause,
        rollup_date_filter=refresher.rollup_date_filter,
    )
    return (
        f"CREATE MATERIALIZED VIEW {DATABASE}.{refresher.name}\n"
        f"REFRESH {refresher.schedule} DEPENDS ON {waits}\n"
        f"SETTINGS {refresher.retry_settings}\n"
        f"APPEND TO {DATABASE}.{ROLLUP_TABLE} EMPTY\n"
        f"AS\n{select}\n"
        f"SETTINGS {REFRESH_SETTINGS}"
    )


def _rollup_archive_snapshots() -> tuple[Snapshot, ...]:
    by_view = {snapshot.view: snapshot for snapshot in SNAPSHOTS}
    return tuple(by_view[view] for view in ROLLUP_ARCHIVE_VIEWS)


def _rollup_raw_filters(start_day: date, end_day: date) -> str:
    pad_start = (
        datetime(start_day.year, start_day.month, start_day.day, tzinfo=UTC) - timedelta(days=1)
    ).strftime("%Y-%m-%d %H:%M:%S")
    pad_end = (
        datetime(end_day.year, end_day.month, end_day.day, tzinfo=UTC) + timedelta(days=2)
    ).strftime("%Y-%m-%d %H:%M:%S")
    ts_bound = (
        f"ts >= toDateTime64('{pad_start}', 9, 'UTC') AND ts < toDateTime64('{pad_end}', 9, 'UTC')"
    ).replace("'", "\\'")
    hook_bound = (
        f"occurred_at >= toDateTime64('{pad_start}', 6, 'UTC') "
        f"AND occurred_at < toDateTime64('{pad_end}', 6, 'UTC')"
    ).replace("'", "\\'")
    return (
        f"additional_table_filters = {{'{DATABASE}.spans': '{ts_bound}', "
        f"'{DATABASE}.logs': '{ts_bound}', "
        f"'{DATABASE}.hook_events': '{hook_bound}', "
        f"'{DATABASE}.prompt_labels': '{ts_bound}'}}"
    )


def rollup_archive_context_window(day: date) -> tuple[date, date]:
    return day - timedelta(days=SNAPSHOT_DAYS - 1), day


def rollup_archive_source_view_sql(view: str) -> str:
    if view not in ROLLUP_ARCHIVE_SESSION_BUCKET_VIEWS:
        raise ValueError(f"unsupported archive source view: {view}")
    header = f"CREATE OR REPLACE VIEW {DATABASE}.{view} AS"
    archive_header = f"CREATE OR REPLACE VIEW {DATABASE}.{view}_archive_src AS"
    for statement in split_statements(render_view_sql("003_views.sql")):
        if header in statement:
            if not _SESSION_BUCKETS_REF.search(statement):
                raise FactsError(f"003_views.sql view {view} missing {DATABASE}.session_buckets")
            replaced = statement.replace(header, archive_header, 1)
            return _SESSION_BUCKETS_REF.sub(
                f"{DATABASE}.{ROLLUP_ARCHIVE_SESSION_BUCKETS_TABLE}",
                replaced,
            )
    raise FactsError(f"003_views.sql missing expected {view} view header")


def _rollup_archive_source_view(view: str) -> str:
    if view in ROLLUP_ARCHIVE_SESSION_BUCKET_VIEWS:
        return f"{view}_archive_src"
    return view


def rollup_archive_diagnostics_view_sql() -> str:
    sql = render_view_sql("005_diagnostics.sql")
    header = f"CREATE OR REPLACE VIEW {DATABASE}.task_diagnostics AS"
    archive_header = f"CREATE OR REPLACE VIEW {DATABASE}.{ROLLUP_ARCHIVE_DIAGNOSTICS_VIEW} AS"
    if header not in sql:
        raise FactsError("005_diagnostics.sql missing expected task_diagnostics view header")
    sql = sql.replace(header, archive_header, 1)
    for view in ROLLUP_ARCHIVE_VIEWS:
        sql = sql.replace(f"{DATABASE}.{view}_snapshot", f"{DATABASE}.{view}_archive")
    # Exclude D+1 spillover tasks from `tasks` (and therefore session-hygiene and clone stats)
    # while keeping them in `task_windows` for midnight-crossing Codex child anti-joins.
    tasks_from = f"        FROM {DATABASE}.task_outcomes_archive\n    ),\n    task_windows AS ("
    if tasks_from not in sql:
        raise FactsError("005_diagnostics.sql missing expected tasks CTE before task_windows")
    hygiene_cutoff = "toDateTime64(addDays(toDate({hygiene_end:String}), 1), 9, 'UTC')"
    tasks_filtered = (
        f"        FROM {DATABASE}.task_outcomes_archive\n"
        f"        WHERE start_ts < {hygiene_cutoff}\n"
        "    ),\n"
        "    task_windows AS ("
    )
    sql = sql.replace(tasks_from, tasks_filtered, 1)
    return _SESSION_BUCKETS_REF.sub(f"{DATABASE}.{ROLLUP_ARCHIVE_SESSION_BUCKETS_TABLE}", sql)


def rollup_archive_setup_statements() -> list[str]:
    snapshots = _rollup_archive_snapshots()
    return [
        f"DROP VIEW IF EXISTS {DATABASE}.{ROLLUP_ARCHIVE_DIAGNOSTICS_VIEW}",
        *(
            f"DROP VIEW IF EXISTS {DATABASE}.{view}_archive_src"
            for view in ROLLUP_ARCHIVE_SESSION_BUCKET_VIEWS
        ),
        f"DROP TABLE IF EXISTS {DATABASE}.{ROLLUP_ARCHIVE_SESSION_BUCKETS_TABLE} SYNC",
        *(f"DROP TABLE IF EXISTS {DATABASE}.{s.view}_archive SYNC" for s in snapshots),
        (
            f"CREATE TABLE {DATABASE}.{ROLLUP_ARCHIVE_SESSION_BUCKETS_TABLE}"
            " ENGINE = MergeTree ORDER BY session_id"
            f" EMPTY AS SELECT * FROM {DATABASE}.session_buckets"
        ),
        *(
            f"CREATE TABLE {DATABASE}.{s.view}_archive ENGINE = MergeTree"
            f" PARTITION BY toYYYYMMDD({s.time_column}, 'UTC') ORDER BY {s.order_by}"
            f" EMPTY AS SELECT * FROM {DATABASE}.{s.view}"
            for s in snapshots
        ),
        *(rollup_archive_source_view_sql(view) for view in ROLLUP_ARCHIVE_SESSION_BUCKET_VIEWS),
        rollup_archive_diagnostics_view_sql(),
    ]


def rollup_archive_teardown_statements() -> list[str]:
    snapshots = _rollup_archive_snapshots()
    return [
        f"DROP VIEW IF EXISTS {DATABASE}.{ROLLUP_ARCHIVE_DIAGNOSTICS_VIEW}",
        *(
            f"DROP VIEW IF EXISTS {DATABASE}.{view}_archive_src"
            for view in ROLLUP_ARCHIVE_SESSION_BUCKET_VIEWS
        ),
        f"DROP TABLE IF EXISTS {DATABASE}.{ROLLUP_ARCHIVE_SESSION_BUCKETS_TABLE} SYNC",
        *(f"DROP TABLE IF EXISTS {DATABASE}.{s.view}_archive SYNC" for s in snapshots),
    ]


def _rollup_archive_load_day_statements(day: date) -> list[str]:
    day_start = f"{day.isoformat()} 00:00:00"
    day_end = f"{(day + timedelta(days=1)).isoformat()} 00:00:00"
    day_filters = _rollup_raw_filters(day, day)
    return [
        (
            f"INSERT INTO {DATABASE}.{snapshot.view}_archive\n"
            f"SELECT * FROM {DATABASE}.{_rollup_archive_source_view(snapshot.view)}\n"
            f"WHERE {snapshot.time_column} >= toDateTime64('{day_start}', 9, 'UTC')"
            f" AND {snapshot.time_column} < toDateTime64('{day_end}', 9, 'UTC')\n"
            f"SETTINGS {REFRESH_SETTINGS}, {day_filters}"
        )
        for snapshot in _rollup_archive_snapshots()
    ]


def _rollup_archive_drop_day_statements(day: date) -> list[str]:
    partition = day.strftime("%Y%m%d")
    return [
        f"ALTER TABLE {DATABASE}.{snapshot.view}_archive DROP PARTITION '{partition}'"
        for snapshot in _rollup_archive_snapshots()
    ]


def _rollup_archive_insert_day_statement(day: date, ctx_filters: str) -> str:
    day_str = day.isoformat()
    select = _ROLLUP_SELECT.format(
        source_view=f"{DATABASE}.{ROLLUP_ARCHIVE_DIAGNOSTICS_VIEW}(hygiene_end = '{day_str}')",
        where_clause=f"WHERE toDate(start_ts, 'UTC') = toDate('{day_str}')",
        rollup_date_filter=f"date = toDate('{day_str}')",
    )
    return (
        f"INSERT INTO {DATABASE}.{ROLLUP_TABLE}\n{select}\n"
        f"SETTINGS {REFRESH_SETTINGS}, {ctx_filters}"
    )


def rollup_archive_day_statements(
    day: date,
    context_dates: Sequence[date],
    loaded_days: Collection[date] = (),
) -> list[str]:
    ctx_start, ctx_end = rollup_archive_context_window(day)
    next_day = ctx_end + timedelta(days=1)
    ctx_filters = _rollup_raw_filters(ctx_start, ctx_end)
    loaded = set(loaded_days)
    context_set = set(context_dates)
    active_in_ctx = sorted(d for d in context_set if ctx_start <= d <= ctx_end)
    load_next_day = next_day in context_set
    statements = [
        stmt
        for old_day in sorted(d for d in loaded if d < ctx_start or d > ctx_end)
        for stmt in _rollup_archive_drop_day_statements(old_day)
    ]
    statements.append(f"TRUNCATE TABLE {DATABASE}.{ROLLUP_ARCHIVE_SESSION_BUCKETS_TABLE}")
    if active_in_ctx or load_next_day:
        statements.append(
            f"INSERT INTO {DATABASE}.{ROLLUP_ARCHIVE_SESSION_BUCKETS_TABLE}\n"
            f"SELECT * FROM {DATABASE}.session_buckets\n"
            f"SETTINGS {REFRESH_SETTINGS}, {ctx_filters}"
        )
    for load_day in (d for d in active_in_ctx if d not in loaded):
        statements.extend(_rollup_archive_load_day_statements(load_day))
    if load_next_day:
        statements.extend(_rollup_archive_load_day_statements(next_day))
    statements.append(_rollup_archive_insert_day_statement(day, ctx_filters))
    if load_next_day:
        statements.extend(_rollup_archive_drop_day_statements(next_day))
    return statements


def rollup_active_dates_statement(start_date: date, end_date: date) -> str:
    start_ts = f"{start_date.isoformat()} 00:00:00"
    end_excl = f"{(end_date + timedelta(days=1)).isoformat()} 00:00:00"
    return (
        "SELECT DISTINCT toString(d) AS day FROM ("
        f"SELECT toDate(ts, 'UTC') AS d FROM {DATABASE}.spans "
        f"WHERE ts >= toDateTime64('{start_ts}', 9, 'UTC') "
        f"AND ts < toDateTime64('{end_excl}', 9, 'UTC') "
        "UNION DISTINCT "
        f"SELECT toDate(ts, 'UTC') AS d FROM {DATABASE}.logs "
        f"WHERE ts >= toDateTime64('{start_ts}', 9, 'UTC') "
        f"AND ts < toDateTime64('{end_excl}', 9, 'UTC') "
        "UNION DISTINCT "
        f"SELECT date AS d FROM {DATABASE}.{ROLLUP_TABLE} FINAL "
        f"WHERE date >= toDate('{start_date.isoformat()}') "
        f"AND date <= toDate('{end_date.isoformat()}') AND tasks > 0"
        ") ORDER BY d "
        f"SETTINGS {REFRESH_SETTINGS} FORMAT JSONEachRow"
    )


def rollup_statements() -> list[str]:
    return [
        *(f"DROP VIEW IF EXISTS {DATABASE}.{refresher.name}" for refresher in ROLLUP_REFRESHERS),
        *split_statements(_sql(ROLLUP_FILE)),
        *(rollup_refresher_ddl(refresher) for refresher in ROLLUP_REFRESHERS),
    ]


def install_statements(enabled: Sequence[str] | None = None) -> list[str]:
    registry = load_registry()
    harnesses = enabled_harnesses(registry, enabled)
    return [
        _sql("001_tables.sql"),
        *(
            f"DROP VIEW IF EXISTS {DATABASE}.{refresher.name}"
            for refresher in reversed(ROLLUP_REFRESHERS)
        ),
        *(
            f"DROP VIEW IF EXISTS {DATABASE}.{name}"
            for snapshot in reversed(SNAPSHOTS)
            for name in (*snapshot_refreshers(snapshot), f"refresh_{snapshot.view}")
        ),
        *(f"DROP VIEW IF EXISTS {DATABASE}.{loader.name}" for loader in LOADERS),
        *RETIRED_OBJECTS,
        *(loader_ddl(loader) for loader in LOADERS),
        *(statement for views_file in VIEW_FILES for statement in view_file_statements(views_file)),
        *rollup_statements(),
        *route_check_statements(registry),
        _sql("002_registry.sql"),
        *registry_statements(registry, harnesses),
    ]


def backfill_windows(start: datetime, end: datetime) -> list[tuple[datetime, datetime]]:
    windows = []
    lower = start
    while lower < end:
        upper = min(lower + BACKFILL_WINDOW, end)
        windows.append((lower, upper))
        lower = upper
    return windows


def backfill_statement(target: str, lower: datetime, upper: datetime) -> str:
    window = _BACKFILL_WINDOWS[target].format(
        start=lower.strftime("%Y-%m-%d %H:%M:%S"), end=upper.strftime("%Y-%m-%d %H:%M:%S")
    )
    return (
        f"INSERT INTO {DATABASE}.{target}\n{render_select(_SELECT_FILES[target], window)}\n"
        f"SETTINGS {LOAD_SETTINGS}"
    )


_QUOTES = frozenset("'\"`")


def _skip_quoted(sql: str, start: int) -> int:
    quote = sql[start]
    index = start + 1
    while index < len(sql):
        char = sql[index]
        if char == "\\" or (char == quote and sql[index + 1 : index + 2] == quote):
            index += 2
        elif char == quote:
            return index + 1
        else:
            index += 1
    return index


def _skip_comment(sql: str, start: int) -> int:
    if sql.startswith("--", start):
        end = sql.find("\n", start)
        return len(sql) if end < 0 else end + 1
    if sql.startswith("/*", start):
        end = sql.find("*/", start + 2)
        return len(sql) if end < 0 else end + 2
    return start


def split_statements(sql: str) -> list[str]:
    statements: list[str] = []
    start = index = 0
    has_code = False
    while index < len(sql):
        char = sql[index]
        skipped = _skip_comment(sql, index)
        if skipped != index:
            index = skipped
            continue
        if char == ";":
            if has_code:
                statements.append(sql[start:index].strip())
            start, index, has_code = index + 1, index + 1, False
            continue
        has_code = has_code or not char.isspace()
        index = _skip_quoted(sql, index) if char in _QUOTES else index + 1
    if has_code:
        statements.append(sql[start:].strip())
    return statements


def _exception_line(text: str) -> str:
    lines = text.strip().splitlines()
    return next((line for line in lines if "DB::Exception" in line), lines[-1] if lines else "")


def _run_local_command(command: Sequence[str]) -> subprocess.CompletedProcess[str]:
    return subprocess.run(command, capture_output=True, text=True, timeout=15, check=False)


def _urlopen(request: urllib.request.Request, timeout: float) -> Any:
    return urllib.request.urlopen(request, timeout=timeout)


type LocalCommandRunner = Callable[[Sequence[str]], subprocess.CompletedProcess[str]]
type HttpOpener = Callable[[urllib.request.Request, float], Any]


@dataclass(frozen=True, slots=True)
class ClickHouseAccess:
    run_command: LocalCommandRunner = _run_local_command
    urlopen: HttpOpener = _urlopen


SYSTEM_CLICKHOUSE: Final = ClickHouseAccess()


def clickhouse_password(signoz: SigNozConfig, access: ClickHouseAccess = SYSTEM_CLICKHOUSE) -> str:
    if signoz.clickhouse_password_env is not None:
        value = os.environ.get(signoz.clickhouse_password_env)
        if not value:
            raise ConfigurationError(
                f"environment variable {signoz.clickhouse_password_env} "
                "(signoz.clickhouse_password_env) is not set"
            )
        return value
    if signoz.clickhouse_password_command is not None:
        try:
            result = access.run_command(signoz.clickhouse_password_command)
        except (OSError, subprocess.TimeoutExpired) as exc:
            raise ConfigurationError("signoz.clickhouse_password_command could not run") from exc
        password = result.stdout.strip()
        if result.returncode != 0 or not password:
            raise ConfigurationError(
                f"signoz.clickhouse_password_command printed no password (exit {result.returncode})"
            )
        return password
    return ""


def http_runner(config: AppConfig, access: ClickHouseAccess = SYSTEM_CLICKHOUSE) -> SqlRunner:
    signoz = config.signoz
    password = clickhouse_password(signoz, access)
    token = base64.b64encode(f"{signoz.clickhouse_user}:{password}".encode()).decode()
    url = f"{signoz.clickhouse_url}/?wait_end_of_query=1"

    def execute(statement: str) -> str:
        request = urllib.request.Request(
            url,
            data=statement.encode(),
            method="POST",
            headers={"Authorization": f"Basic {token}"},
        )
        try:
            with access.urlopen(request, _QUERY_TIMEOUT_SECONDS) as response:
                return cast(bytes, response.read()).decode()
        except urllib.error.HTTPError as exc:
            with exc:
                detail = exc.read().decode(errors="replace")
            raise FactsError(_exception_line(detail)) from None
        except TimeoutError as exc:
            raise StatementTimeoutError("ClickHouse statement timed out") from exc
        except urllib.error.URLError as exc:
            raise FactsError(f"ClickHouse HTTP request failed: {exc.reason}") from None

    def run(sql: str) -> str:
        return "".join(execute(statement) for statement in split_statements(sql))

    return run


def runner(config: AppConfig, access: ClickHouseAccess = SYSTEM_CLICKHOUSE) -> SqlRunner:
    require_host(config, "this command needs SigNoz's ClickHouse")
    return http_runner(config, access)


def scratch_database_name(now: float | None = None) -> str:
    return f"{VERIFY_PREFIX}_{int(time.time() if now is None else now)}_{os.getpid()}"


def verify_statements(
    enabled: Sequence[str] | None = None, database: str | None = None
) -> list[str]:
    database = database or scratch_database_name()

    def scratch(statement: str) -> str:
        statement = _DATABASE_REFERENCE.sub(database, statement)
        if not _REFRESH_SCHEDULE.search(statement):
            return statement
        return _REFRESH_SCHEDULE.sub(r"REFRESH EVERY 1 YEAR\1", statement)

    return [
        f"DROP DATABASE IF EXISTS {database} SYNC",
        *(scratch(statement) for statement in install_statements(enabled)),
    ]


def _legacy_scratch_is_idle(run: SqlRunner, now: float) -> bool:
    output = run(
        "SELECT toUnixTimestamp(max(metadata_modification_time)) AS modified "
        f"FROM system.tables WHERE database = '{VERIFY_PREFIX}' FORMAT JSONEachRow"
    )
    for line in output.splitlines():
        modified = json.loads(line).get("modified") if line.strip() else None
        if modified:
            return now - int(modified) > _VERIFY_STALE_SECONDS
    return True


def drop_stale_scratch_databases(run: SqlRunner, now: float) -> list[str]:
    output = run(
        f"SELECT name FROM system.databases WHERE name LIKE '{VERIFY_PREFIX}%' FORMAT JSONEachRow"
    )
    dropped = []
    for line in output.splitlines():
        if not line.strip():
            continue
        name = json.loads(line)["name"]
        match = _VERIFY_NAME.match(name)
        if (name == VERIFY_PREFIX and _legacy_scratch_is_idle(run, now)) or (
            match and now - int(match.group(1)) > _VERIFY_STALE_SECONDS
        ):
            run(f"DROP DATABASE IF EXISTS {name} SYNC")
            dropped.append(name)
    return dropped


def verify(
    run: SqlRunner,
    enabled: Sequence[str] | None = None,
    clock: Callable[[], float] = time.time,
) -> dict[str, Any]:
    database = scratch_database_name(clock())
    statements = verify_statements(enabled, database)
    drop_stale_scratch_databases(run, clock())
    try:
        for statement in statements:
            run(statement)
    finally:
        run(f"DROP DATABASE IF EXISTS {database} SYNC")
    return {"database": database, "statements": len(statements), "passed": True}


def compare_statement(snapshot: Snapshot) -> str:
    base = f"{DATABASE}.{snapshot.view}"
    column = snapshot.time_column
    window = (
        f"{column} >= now64(9) - INTERVAL {SNAPSHOT_DAYS} DAY"
        f" AND {column} < now64(9) - INTERVAL 15 MINUTE"
    )
    side = "count() AS rows, toString(sum(cityHash64(*))) AS hash"
    return (
        f"SELECT 'snapshot' AS side, {side} FROM {base}_snapshot WHERE {window}\n"
        f"UNION ALL\n"
        f"SELECT 'view' AS side, {side} FROM {base} WHERE {window}\n"
        f"SETTINGS max_threads = 2, {SNAPSHOT_FILTERS}\n"
        "FORMAT JSONEachRow"
    )


REFRESH_WAIT_BUDGET_SECONDS = 30 * 60
REFRESH_RETRY_PAUSE_SECONDS = 20


def refresh_view(
    run: SqlRunner,
    name: str,
    *,
    budget: float = REFRESH_WAIT_BUDGET_SECONDS,
    clock: Callable[[], float] = time.monotonic,
) -> None:
    target = f"{DATABASE}.{name}"
    deadline = clock() + budget
    try:
        run(f"SYSTEM REFRESH VIEW {target}")
        while True:
            try:
                run(f"SYSTEM WAIT VIEW {target}")
                return
            except StatementTimeoutError:
                if clock() >= deadline:
                    raise RefreshStillRunningError(
                        f"refresh of {name} failed: still running after {budget:.0f} s"
                    ) from None
    except RefreshStillRunningError:
        raise
    except FactsError as exc:
        raise FactsError(f"refresh of {name} failed: {exc}") from exc


def _snapshot_plan_deps(
    snapshot: Snapshot, part: int, by_view: dict[str, Snapshot]
) -> tuple[str, ...]:
    upstreams = snapshot.upstream_views()
    if len(upstreams) <= 1:
        return tuple(snapshot_refreshers(by_view[u])[part] for u in upstreams)
    deps: list[str] = []
    for upstream in upstreams:
        deps.extend(snapshot_refreshers(by_view[upstream]))
    return tuple(deps)


def refresh_plan() -> list[tuple[str, tuple[str, ...]]]:
    plan: list[tuple[str, tuple[str, ...]]] = [
        (loader.name, ()) for loader in LOADERS if loader.schedule == MINUTE_SCHEDULE
    ]
    by_view = {snapshot.view: snapshot for snapshot in SNAPSHOTS}
    # Primary snapshots run per-part; composite snapshots reading multiple *_snapshot views
    # (task_diagnostics) wait for both parts of all upstreams.
    primary = [s for s in SNAPSHOTS if len(s.upstream_views()) <= 1]
    composite = [s for s in SNAPSHOTS if len(s.upstream_views()) > 1]
    for part, snapshot in itertools.product((0, 1), primary):
        plan.append((
            snapshot_refreshers(snapshot)[part],
            _snapshot_plan_deps(snapshot, part, by_view),
        ))
    for part, snapshot in itertools.product((0, 1), composite):
        plan.append((
            snapshot_refreshers(snapshot)[part],
            _snapshot_plan_deps(snapshot, part, by_view),
        ))
    for refresher in ROLLUP_REFRESHERS:
        plan.append((refresher.name, refresher.depends_on))
    return plan


def refresh_known_names() -> list[str]:
    return [
        *(loader.name for loader in LOADERS),
        *(name for snapshot in SNAPSHOTS for name in snapshot_refreshers(snapshot)),
        *(refresher.name for refresher in ROLLUP_REFRESHERS),
    ]


def refresh_with_retry(
    run: SqlRunner, name: str, sleep: Callable[[float], None] = time.sleep
) -> None:
    try:
        refresh_view(run, name)
    except RefreshStillRunningError:
        raise
    except FactsError:
        sleep(REFRESH_RETRY_PAUSE_SECONDS)
        refresh_view(run, name)


def refresh_all(
    run: SqlRunner,
    plan: Sequence[tuple[str, str | tuple[str, ...]]],
    sleep: Callable[[float], None] = time.sleep,
) -> None:
    failures: dict[str, str] = {}
    for name, upstreams in plan:
        deps = (
            (upstreams,)
            if isinstance(upstreams, str) and upstreams
            else (upstreams if isinstance(upstreams, tuple) else ())
        )
        failed_dep = next((dep for dep in deps if dep in failures), "")
        if failed_dep:
            failures[name] = f"refresh of {name} skipped: {failed_dep} failed"
            continue
        try:
            refresh_with_retry(run, name, sleep)
        except FactsError as exc:
            failures[name] = str(exc)
    if failures:
        raise FactsError("; ".join(failures.values()))


def refresh_snapshots(run: SqlRunner, sleep: Callable[[float], None] = time.sleep) -> None:
    refresh_all(run, [step for step in refresh_plan() if step[0].startswith("refresh_")], sleep)


def refresh_named(
    run: SqlRunner, name: str, sleep: Callable[[float], None] = time.sleep
) -> dict[str, Any]:
    known = refresh_known_names()
    if name not in known:
        raise ValueError(f"unknown refresher {name}; known: {', '.join(known)}")
    refresh_with_retry(run, name, sleep)
    return {"refreshed": name}


def compare(run: SqlRunner) -> dict[str, Any]:
    refresh_snapshots(run)
    snapshots: dict[str, dict[str, Any]] = {}
    for snapshot in SNAPSHOTS:
        output = run(compare_statement(snapshot))
        rows = [json.loads(line) for line in output.splitlines() if line]
        sides = {row["side"]: row for row in rows}
        held, full = sides["snapshot"], sides["view"]
        snapshots[snapshot.view] = {
            "snapshot_rows": int(held["rows"]),
            "view_rows": int(full["rows"]),
            "match": held["rows"] == full["rows"] and held["hash"] == full["hash"],
        }
    return {
        "snapshots": snapshots,
        "passed": all(result["match"] for result in snapshots.values()),
    }


def install(
    run: SqlRunner,
    enabled: Sequence[str] | None = None,
    sleep: Callable[[float], None] = time.sleep,
) -> dict[str, Any]:
    verify(run, enabled)
    statements = install_statements(enabled)
    for statement in statements:
        run(statement)
    refresh_all(run, refresh_plan(), sleep)
    registry = load_registry()
    harnesses = enabled_harnesses(registry, enabled)
    return {
        "database": DATABASE,
        "loaders": [loader.name for loader in LOADERS],
        "snapshots": [f"{snapshot.view}_snapshot" for snapshot in SNAPSHOTS],
        "rollups": [ROLLUP_TABLE],
        "registry": {"signals": len(registry.signals), "support": len(registry.support)},
        "harnesses": {
            "enabled": list(harnesses),
            "hidden_signals": list(
                dict.fromkeys(row["signal"] for row in hidden_signals(registry, harnesses))
            ),
        },
    }


def _resolve_rollup_dates(
    days: int | None, start_date: date | None, end_date: date | None
) -> tuple[date, date]:
    if days is not None and days < 0:
        raise ValueError("days must be non-negative")
    resolved_end = end_date or datetime.now(UTC).date()
    if start_date is not None:
        resolved_start = start_date
    elif days is not None:
        resolved_start = resolved_end - timedelta(days=days)
    else:
        raise ValueError("specify days or start_date")
    if resolved_start > resolved_end:
        raise ValueError("start_date must not exceed end_date")
    return resolved_start, resolved_end


def _fetch_active_dates(run: SqlRunner, start_date: date, end_date: date) -> list[date]:
    output = run(rollup_active_dates_statement(start_date, end_date))
    return [
        date.fromisoformat(json.loads(line)["day"]) for line in output.splitlines() if line.strip()
    ]


def _run_rollup_archive_day(
    run: SqlRunner,
    day: date,
    context_dates: Sequence[date],
    loaded_days: set[date],
) -> None:
    ctx_start, ctx_end = rollup_archive_context_window(day)
    for statement in rollup_archive_day_statements(day, context_dates, loaded_days):
        try:
            run(statement)
        except FactsError as exc:
            raise FactsError(
                f"rollup backfill failed for {day.isoformat()} (rerun is idempotent): {exc}"
            ) from exc
    loaded_days.difference_update({d for d in loaded_days if d < ctx_start or d > ctx_end})
    loaded_days.update(d for d in context_dates if ctx_start <= d <= ctx_end)


def _teardown_rollup_archive(run: SqlRunner, *, suppress_errors: bool) -> None:
    for statement in rollup_archive_teardown_statements():
        try:
            run(statement)
        except FactsError:
            if not suppress_errors:
                raise


def backfill_daily_rollups(
    run: SqlRunner,
    *,
    days: int | None = None,
    start_date: date | None = None,
    end_date: date | None = None,
    progress: Callable[[str], None] | None = None,
) -> dict[str, Any]:
    resolved_start, resolved_end = _resolve_rollup_dates(days, start_date, end_date)
    horizon_dates = sorted(
        set(
            _fetch_active_dates(
                run,
                rollup_archive_context_window(resolved_start)[0],
                resolved_end + timedelta(days=1),
            )
        )
    )
    active_dates = [day for day in horizon_dates if resolved_start <= day <= resolved_end]
    if not active_dates:
        return {
            "start_date": resolved_start.isoformat(),
            "end_date": resolved_end.isoformat(),
            "days_processed": 0,
            "dates": [],
        }
    loaded_days: set[date] = set()
    failed = False
    try:
        for statement in rollup_archive_setup_statements():
            run(statement)
        for index, day in enumerate(active_dates, 1):
            _run_rollup_archive_day(run, day, horizon_dates, loaded_days)
            if progress is not None:
                progress(
                    f"facts rollup backfill: {day.isoformat()} (day {index}/{len(active_dates)})"
                )
    except FactsError:
        failed = True
        raise
    finally:
        _teardown_rollup_archive(run, suppress_errors=failed)
    return {
        "start_date": resolved_start.isoformat(),
        "end_date": resolved_end.isoformat(),
        "days_processed": len(active_dates),
        "dates": [day.isoformat() for day in active_dates],
    }


def backfill(
    run: SqlRunner,
    *,
    days: int,
    now: datetime | None = None,
    progress: Callable[[str], None] | None = None,
) -> dict[str, Any]:
    end = now or datetime.now(UTC)
    start = (end - timedelta(days=days)).replace(hour=0, minute=0, second=0, microsecond=0)
    windows = backfill_windows(start, end)
    counts = {}
    for table, target in enumerate(_SELECT_FILES, 1):
        reported = 0
        for done, (lower, upper) in enumerate(windows, 1):
            try:
                run(backfill_statement(target, lower, upper))
            except FactsError as exc:
                raise FactsError(
                    f"backfill of {target} failed for window {lower:%Y-%m-%d %H:%M:%S}"
                    f" to {upper:%Y-%m-%d %H:%M:%S} UTC (rerun is idempotent): {exc}"
                ) from exc
            if progress is not None and done * 10 // len(windows) > reported:
                reported = done * 10 // len(windows)
                progress(
                    f"facts backfill: {target} (table {table} of {len(_SELECT_FILES)}): "
                    f"{done * 100 // len(windows)}%"
                )
        counts[target] = int(run(f"SELECT count() FROM {DATABASE}.{target} FINAL").strip())
    archive_end = (end - timedelta(days=ROLLUP_HISTORY_DAYS + 1)).date()
    if start.date() <= archive_end:
        backfill_daily_rollups(
            run,
            start_date=start.date(),
            end_date=archive_end,
            progress=progress,
        )
    refresh_snapshots(run)
    return {"start": start.isoformat(), "end": end.isoformat(), "rows": counts}


def status(run: SqlRunner) -> dict[str, Any]:
    refreshes = run(
        "SELECT view, status, last_success_time, last_refresh_time, exception, "
        "written_rows FROM system.view_refreshes "
        f"WHERE database = '{DATABASE}' ORDER BY view FORMAT JSONEachRow"
    )
    freshness = run(
        "SELECT source, harness, count() AS rows, max(ts) AS latest FROM ("
        f"SELECT 'spans' AS source, harness, ts FROM {DATABASE}.spans FINAL "
        f"UNION ALL SELECT 'logs' AS source, harness, ts FROM {DATABASE}.logs FINAL"
        ") GROUP BY source, harness ORDER BY source, harness FORMAT JSONEachRow"
    )
    rollups_raw = run(
        "SELECT count() AS rows, uniqExact(date) AS active_days, "
        "if(count() > 0, toString(min(date)), '') AS min_date, "
        "if(count() > 0, toString(max(date)), '') AS max_date "
        f"FROM {DATABASE}.{ROLLUP_TABLE} FINAL WHERE tasks > 0 FORMAT JSONEachRow"
    )
    rollup_rows = [json.loads(line) for line in rollups_raw.splitlines() if line]
    return {
        "loaders": [json.loads(line) for line in refreshes.splitlines() if line],
        "freshness": [json.loads(line) for line in freshness.splitlines() if line],
        "rollups": rollup_rows[0] if rollup_rows else {},
    }
