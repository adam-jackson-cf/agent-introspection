from __future__ import annotations

from dataclasses import dataclass
from datetime import datetime, timedelta

from agent_introspection import command_shape, project_buckets
from agent_introspection.facts_http import sql_string
from agent_introspection.facts_registry import (
    DATABASE,
    _sql,
    canonical_service_sql,
    registry_harnesses,
)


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
    "safety_events": 13,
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
    Snapshot(
        "safety_events",
        "(harness, ts)",
        "ts",
        "003_views.sql",
        ("tool_calls", "user_signals"),
    ),
)
assert set(RECENT_OFFSET_MINUTES) == {s.view for s in SNAPSHOTS}, "one recent minute per snapshot"


def history_schedule(snapshot: Snapshot) -> str:
    offset = HISTORY_FIRST_OFFSET_MINUTES + HISTORY_OFFSET_STEP_MINUTES * SNAPSHOTS.index(snapshot)
    return f"EVERY 1 DAY OFFSET {offset} MINUTE"


def recent_schedule(snapshot: Snapshot) -> str:
    offset = RECENT_OFFSET_MINUTES[snapshot.view]
    return f"EVERY {RECENT_PERIOD_MINUTES} MINUTE OFFSET {offset} MINUTE"


def command_shape_sql() -> str:
    return command_shape.fill(_sql("command_shape.sql"), command_shape.sql_parts())


def render_select(select_file: str, window: str) -> str:
    select = _sql(select_file)
    if "{" + "command_shape}" in select:
        select = command_shape.fill(select, {"command_shape": command_shape_sql().rstrip("\n")})
    services = ", ".join(map(sql_string, registry_harnesses()))
    values = {
        "services": services,
        "window": window,
        "canonical_log_service": canonical_service_sql("resource.`service.name`::String"),
    }
    return command_shape.fill(select, values)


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


def render_view_sql(views_file: str) -> str:
    values = {
        **project_buckets.sql_parts(),
        "canonical_prompt_harness": canonical_service_sql("harness"),
    }
    return command_shape.fill(_sql(views_file), values)


def view_file_statements(views_file: str) -> list[str]:
    steps = [
        step
        for snapshot in SNAPSHOTS
        if snapshot.views_file == views_file
        for step in snapshot_statements(snapshot)
    ]
    return [render_view_sql(views_file), *steps]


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
