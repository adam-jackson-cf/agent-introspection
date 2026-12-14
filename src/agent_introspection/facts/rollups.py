from __future__ import annotations

import json
import re
from collections.abc import Callable, Collection, Sequence
from dataclasses import dataclass
from datetime import UTC, date, datetime, timedelta
from typing import Any, Final

from agent_introspection.facts.http import FactsError, SqlRunner, split_statements
from agent_introspection.facts.registry import DATABASE, _sql
from agent_introspection.facts.schema import (
    HISTORY_FIRST_OFFSET_MINUTES,
    HISTORY_OFFSET_STEP_MINUTES,
    HISTORY_RETRY_SETTINGS,
    REFRESH_SETTINGS,
    SNAPSHOT_DAYS,
    SNAPSHOTS,
    SWEEP_RETRY_SETTINGS,
    Snapshot,
    render_view_sql,
)
from agent_introspection.foundation import command_shape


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
ROLLUP_SELECT_FILE = "select_daily_rollups.sql"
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


def rollup_non_empty_predicate(alias: str = "") -> str:
    columns = ("tasks", "cost_usd", "input_tokens", "output_tokens")
    return "(" + " OR ".join(f"{alias}{column} > 0" for column in columns) + ")"


ROLLUP_NON_EMPTY_PREDICATE = rollup_non_empty_predicate()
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


def _render_rollup_select(
    *,
    source_view: str,
    where_clause: str,
    rollup_date_filter: str,
    tombstone_missing: bool = True,
) -> str:
    template = _sql(ROLLUP_SELECT_FILE).strip()
    if not tombstone_missing:
        marker = "\nUNION ALL\n"
        if marker not in template:
            raise FactsError(f"{ROLLUP_SELECT_FILE} missing expected tombstone UNION ALL")
        template = template.split(marker, 1)[0]
    return command_shape.fill(
        template,
        {
            "source_view": source_view,
            "where_clause": where_clause,
            "rollup_date_filter": rollup_date_filter,
            "non_empty_predicate": ROLLUP_NON_EMPTY_PREDICATE,
        },
    )


def rollup_refresher_ddl(refresher: RollupRefresher) -> str:
    waits = ", ".join(f"{DATABASE}.{dep}" for dep in refresher.depends_on)
    select = _render_rollup_select(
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


def _rollup_archive_insert_day_statement(
    day: date, ctx_filters: str, *, tombstone_missing: bool = True
) -> str:
    day_str = day.isoformat()
    select = _render_rollup_select(
        source_view=f"{DATABASE}.{ROLLUP_ARCHIVE_DIAGNOSTICS_VIEW}(hygiene_end = '{day_str}')",
        where_clause=f"WHERE toDate(start_ts, 'UTC') = toDate('{day_str}')",
        rollup_date_filter=f"date = toDate('{day_str}')",
        tombstone_missing=tombstone_missing,
    )
    return (
        f"INSERT INTO {DATABASE}.{ROLLUP_TABLE}\n{select}\n"
        f"SETTINGS {REFRESH_SETTINGS}, {ctx_filters}"
    )


def rollup_archive_day_statements(
    day: date,
    context_dates: Sequence[date],
    loaded_days: Collection[date] = (),
    *,
    tombstone_missing: bool = True,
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
    statements.append(
        _rollup_archive_insert_day_statement(day, ctx_filters, tombstone_missing=tombstone_missing)
    )
    if load_next_day:
        statements.extend(_rollup_archive_drop_day_statements(next_day))
    return statements


def rollup_active_dates_statement(
    start_date: date,
    end_date: date,
    *,
    include_rollup_dates: bool = True,
) -> str:
    start_ts = f"{start_date.isoformat()} 00:00:00"
    end_excl = f"{(end_date + timedelta(days=1)).isoformat()} 00:00:00"
    branches = [
        (
            f"SELECT toDate(ts, 'UTC') AS d FROM {DATABASE}.spans "
            f"WHERE ts >= toDateTime64('{start_ts}', 9, 'UTC') "
            f"AND ts < toDateTime64('{end_excl}', 9, 'UTC')"
        ),
        (
            f"SELECT toDate(ts, 'UTC') AS d FROM {DATABASE}.logs "
            f"WHERE ts >= toDateTime64('{start_ts}', 9, 'UTC') "
            f"AND ts < toDateTime64('{end_excl}', 9, 'UTC')"
        ),
    ]
    if include_rollup_dates:
        branches.append(
            f"SELECT date AS d FROM {DATABASE}.{ROLLUP_TABLE} FINAL "
            f"WHERE date >= toDate('{start_date.isoformat()}') "
            f"AND date <= toDate('{end_date.isoformat()}') AND {ROLLUP_NON_EMPTY_PREDICATE}"
        )
    return (
        f"SELECT DISTINCT toString(d) AS day FROM ({' UNION DISTINCT '.join(branches)}) ORDER BY d "
        f"SETTINGS {REFRESH_SETTINGS} FORMAT JSONEachRow"
    )


def rollup_statements() -> list[str]:
    return [
        *(f"DROP VIEW IF EXISTS {DATABASE}.{refresher.name}" for refresher in ROLLUP_REFRESHERS),
        *split_statements(_sql(ROLLUP_FILE)),
        *(rollup_refresher_ddl(refresher) for refresher in ROLLUP_REFRESHERS),
    ]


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


def _fetch_active_dates(
    run: SqlRunner,
    start_date: date,
    end_date: date,
    *,
    include_rollup_dates: bool = True,
) -> list[date]:
    output = run(
        rollup_active_dates_statement(
            start_date, end_date, include_rollup_dates=include_rollup_dates
        )
    )
    return [
        date.fromisoformat(json.loads(line)["day"]) for line in output.splitlines() if line.strip()
    ]


def _run_rollup_archive_day(
    run: SqlRunner,
    day: date,
    context_dates: Sequence[date],
    loaded_days: set[date],
    *,
    tombstone_missing: bool = True,
) -> None:
    ctx_start, ctx_end = rollup_archive_context_window(day)
    for statement in rollup_archive_day_statements(
        day, context_dates, loaded_days, tombstone_missing=tombstone_missing
    ):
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


def backfill_daily_rollups(  # ruff: ignore[too-many-parameters]
    run: SqlRunner,
    *,
    days: int | None = None,
    start_date: date | None = None,
    end_date: date | None = None,
    progress: Callable[[str], None] | None = None,
    include_rollup_dates: bool = True,
    tombstone_missing: bool = True,
) -> dict[str, Any]:
    resolved_start, resolved_end = _resolve_rollup_dates(days, start_date, end_date)
    horizon_dates = sorted(
        set(
            _fetch_active_dates(
                run,
                rollup_archive_context_window(resolved_start)[0],
                resolved_end + timedelta(days=1),
                include_rollup_dates=include_rollup_dates,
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
            _run_rollup_archive_day(
                run, day, horizon_dates, loaded_days, tombstone_missing=tombstone_missing
            )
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


_ROLLUP_ADDED_COLUMN = re.compile(
    rf"ALTER TABLE {DATABASE}\.{ROLLUP_TABLE} ADD COLUMN IF NOT EXISTS (\w+)"
)


def rollup_migrated_columns() -> frozenset[str]:
    return frozenset(_ROLLUP_ADDED_COLUMN.findall(_sql(ROLLUP_FILE)))


def existing_rollup_columns(run: SqlRunner) -> frozenset[str]:
    output = run(
        "SELECT name FROM system.columns "
        f"WHERE database = '{DATABASE}' AND table = '{ROLLUP_TABLE}' FORMAT JSONEachRow"
    )
    return frozenset(json.loads(line)["name"] for line in output.splitlines() if line.strip())


def backfill_migrated_rollup_history(
    run: SqlRunner,
    columns_before_install: Collection[str],
    *,
    today: date | None = None,
    progress: Callable[[str], None] | None = None,
) -> dict[str, Any] | None:
    if not columns_before_install or rollup_migrated_columns() <= set(columns_before_install):
        return None
    archive_end = (today or datetime.now(UTC).date()) - timedelta(days=ROLLUP_HISTORY_DAYS + 1)
    output = run(
        f"SELECT toString(min(date)) AS day FROM {DATABASE}.{ROLLUP_TABLE} FINAL "
        f"WHERE date <= toDate('{archive_end.isoformat()}') AND {ROLLUP_NON_EMPTY_PREDICATE} "
        "HAVING count() > 0 FORMAT JSONEachRow"
    )
    rows = [json.loads(line) for line in output.splitlines() if line.strip()]
    if not rows:
        return None
    return backfill_daily_rollups(
        run,
        start_date=date.fromisoformat(rows[0]["day"]),
        end_date=archive_end,
        progress=progress,
        include_rollup_dates=False,
        tombstone_missing=True,
    )
