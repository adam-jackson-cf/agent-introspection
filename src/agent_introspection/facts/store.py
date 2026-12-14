from __future__ import annotations

import itertools
import json
import os
import re
import time
from collections.abc import Callable, Sequence
from datetime import UTC, datetime, timedelta
from typing import Any

from agent_introspection.facts.http import (
    INSERT_CHUNK_BYTES as INSERT_CHUNK_BYTES,
    INSERT_CHUNK_ROWS as INSERT_CHUNK_ROWS,
    SYSTEM_CLICKHOUSE as SYSTEM_CLICKHOUSE,
    ClickHouseAccess as ClickHouseAccess,
    FactsError as FactsError,
    HttpOpener as HttpOpener,
    LocalCommandRunner as LocalCommandRunner,
    RefreshStillRunningError as RefreshStillRunningError,
    SqlRunner as SqlRunner,
    StatementTimeoutError as StatementTimeoutError,
    _run_local_command as _run_local_command,
    clickhouse_password as clickhouse_password,
    http_runner as http_runner,
    insert_chunks as insert_chunks,
    runner as runner,
    split_statements as split_statements,
    sql_string as sql_string,
)
from agent_introspection.facts.registry import (
    DATABASE as DATABASE,
    ENABLED_HARNESSES as ENABLED_HARNESSES,
    REACHES as REACHES,
    REGISTRY_FILE as REGISTRY_FILE,
    SERVICE_ALIASES as SERVICE_ALIASES,
    SOURCE_TABLES as SOURCE_TABLES,
    Registry as Registry,
    RegistryError as RegistryError,
    Row as Row,
    _sql as _sql,
    canonical_service_name as canonical_service_name,
    canonical_service_sql as canonical_service_sql,
    enabled_filter as enabled_filter,
    enabled_harnesses as enabled_harnesses,
    harness_rows as harness_rows,
    hidden_signals as hidden_signals,
    load_registry as load_registry,
    parse_registry as parse_registry,
    registry_harnesses as registry_harnesses,
    registry_statements as registry_statements,
    route_check_statements as route_check_statements,
    service_names_with_aliases as service_names_with_aliases,
)
from agent_introspection.facts.rollups import (
    ROLLUP_ARCHIVE_DIAGNOSTICS_VIEW as ROLLUP_ARCHIVE_DIAGNOSTICS_VIEW,
    ROLLUP_ARCHIVE_SESSION_BUCKET_VIEWS as ROLLUP_ARCHIVE_SESSION_BUCKET_VIEWS,
    ROLLUP_ARCHIVE_SESSION_BUCKETS_TABLE as ROLLUP_ARCHIVE_SESSION_BUCKETS_TABLE,
    ROLLUP_ARCHIVE_VIEWS as ROLLUP_ARCHIVE_VIEWS,
    ROLLUP_FILE as ROLLUP_FILE,
    ROLLUP_HISTORY_DAYS as ROLLUP_HISTORY_DAYS,
    ROLLUP_HISTORY_OFFSET_MINUTES as ROLLUP_HISTORY_OFFSET_MINUTES,
    ROLLUP_HISTORY_REFRESHER as ROLLUP_HISTORY_REFRESHER,
    ROLLUP_NON_EMPTY_PREDICATE as ROLLUP_NON_EMPTY_PREDICATE,
    ROLLUP_REFRESHERS as ROLLUP_REFRESHERS,
    ROLLUP_TABLE as ROLLUP_TABLE,
    ROLLUP_TODAY_DAYS as ROLLUP_TODAY_DAYS,
    ROLLUP_TODAY_OFFSET_MINUTES as ROLLUP_TODAY_OFFSET_MINUTES,
    ROLLUP_TODAY_REFRESHER as ROLLUP_TODAY_REFRESHER,
    RollupRefresher as RollupRefresher,
    backfill_daily_rollups as backfill_daily_rollups,
    backfill_migrated_rollup_history as backfill_migrated_rollup_history,
    existing_rollup_columns as existing_rollup_columns,
    rollup_active_dates_statement as rollup_active_dates_statement,
    rollup_archive_context_window as rollup_archive_context_window,
    rollup_archive_day_statements as rollup_archive_day_statements,
    rollup_archive_diagnostics_view_sql as rollup_archive_diagnostics_view_sql,
    rollup_archive_setup_statements as rollup_archive_setup_statements,
    rollup_archive_source_view_sql as rollup_archive_source_view_sql,
    rollup_archive_teardown_statements as rollup_archive_teardown_statements,
    rollup_non_empty_predicate as rollup_non_empty_predicate,
    rollup_refresher_ddl as rollup_refresher_ddl,
    rollup_statements as rollup_statements,
)
from agent_introspection.facts.schema import (
    _BACKFILL_WINDOWS,
    _SELECT_FILES,
    BACKFILL_WINDOW as BACKFILL_WINDOW,
    BOUNDARY_DAYS as BOUNDARY_DAYS,
    HISTORY_END_DAYS as HISTORY_END_DAYS,
    HISTORY_FIRST_OFFSET_MINUTES as HISTORY_FIRST_OFFSET_MINUTES,
    HISTORY_OFFSET_STEP_MINUTES as HISTORY_OFFSET_STEP_MINUTES,
    HISTORY_RETRY_BACKOFF_MS as HISTORY_RETRY_BACKOFF_MS,
    HISTORY_RETRY_SETTINGS as HISTORY_RETRY_SETTINGS,
    LOAD_SETTINGS as LOAD_SETTINGS,
    LOADER_RETRY_INITIAL_BACKOFF_MS as LOADER_RETRY_INITIAL_BACKOFF_MS,
    LOADER_RETRY_MAX_BACKOFF_MS as LOADER_RETRY_MAX_BACKOFF_MS,
    LOADER_RETRY_SETTINGS as LOADER_RETRY_SETTINGS,
    LOADERS as LOADERS,
    MINUTE_SCHEDULE as MINUTE_SCHEDULE,
    READER_ROLE as READER_ROLE,
    READER_USER as READER_USER,
    RECENT_CONTEXT_DAYS as RECENT_CONTEXT_DAYS,
    RECENT_FILTERS as RECENT_FILTERS,
    RECENT_OFFSET_MINUTES as RECENT_OFFSET_MINUTES,
    RECENT_PERIOD_MINUTES as RECENT_PERIOD_MINUTES,
    RECENT_RETRY_SETTINGS as RECENT_RETRY_SETTINGS,
    RECENT_START_DAYS as RECENT_START_DAYS,
    REFRESH_MAX_MEMORY as REFRESH_MAX_MEMORY,
    REFRESH_RETRY_BACKOFF_MS as REFRESH_RETRY_BACKOFF_MS,
    REFRESH_SETTINGS as REFRESH_SETTINGS,
    REFRESH_SPILL_BYTES as REFRESH_SPILL_BYTES,
    RETIRED_OBJECTS as RETIRED_OBJECTS,
    SNAPSHOT_DAYS as SNAPSHOT_DAYS,
    SNAPSHOT_FILTERS as SNAPSHOT_FILTERS,
    SNAPSHOTS as SNAPSHOTS,
    SWEEP_RETRY_BACKOFF_MS as SWEEP_RETRY_BACKOFF_MS,
    SWEEP_RETRY_SETTINGS as SWEEP_RETRY_SETTINGS,
    VIEW_FILES as VIEW_FILES,
    Loader as Loader,
    Snapshot as Snapshot,
    backfill_statement as backfill_statement,
    backfill_windows as backfill_windows,
    command_shape_sql as command_shape_sql,
    compare_statement as compare_statement,
    history_schedule as history_schedule,
    loader_ddl as loader_ddl,
    reader_role_statements as reader_role_statements,
    recent_schedule as recent_schedule,
    refresh_retry_settings as refresh_retry_settings,
    render_select as render_select,
    render_view_sql as render_view_sql,
    safety_events_snapshot_migration_statements as safety_events_snapshot_migration_statements,
    snapshot_refreshers as snapshot_refreshers,
    snapshot_statements as snapshot_statements,
    sweep_schedule as sweep_schedule,
    view_file_statements as view_file_statements,
)

VERIFY_PREFIX = f"{DATABASE}_verify"
_VERIFY_STALE_SECONDS = 3600
_VERIFY_NAME = re.compile(rf"^{VERIFY_PREFIX}_(\d+)_\d+$")
_DATABASE_REFERENCE = re.compile(rf"\b{DATABASE}(?=[.;])")
_REFRESH_SCHEDULE = re.compile(
    r"REFRESH EVERY \d+ (?:MINUTE|HOUR|DAY)((?: OFFSET \d+ (?:MINUTE|HOUR))?)"
)
REFRESH_WAIT_BUDGET_SECONDS = 30 * 60
REFRESH_RETRY_PAUSE_SECONDS = 20
SESSION_BUCKETS_REFRESHER = "refresh_session_buckets"


def session_buckets_cache_statements() -> list[str]:
    waits = ", ".join(
        f"{DATABASE}.{loader.name}" for loader in LOADERS if loader.schedule == MINUTE_SCHEDULE
    )
    return [
        f"DROP VIEW IF EXISTS {DATABASE}.{SESSION_BUCKETS_REFRESHER}",
        f"DROP TABLE IF EXISTS {DATABASE}.session_buckets_cache",
        f"CREATE TABLE {DATABASE}.session_buckets_cache ENGINE = MergeTree ORDER BY session_id "
        f"EMPTY AS SELECT * FROM {DATABASE}.session_buckets",
        f"CREATE MATERIALIZED VIEW {DATABASE}.{SESSION_BUCKETS_REFRESHER}\n"
        f"REFRESH EVERY {RECENT_PERIOD_MINUTES} MINUTE OFFSET 0 MINUTE DEPENDS ON {waits}\n"
        f"SETTINGS {RECENT_RETRY_SETTINGS}\n"
        f"TO {DATABASE}.session_buckets_cache EMPTY\n"
        f"AS SELECT * FROM {DATABASE}.session_buckets\n"
        f"SETTINGS {REFRESH_SETTINGS}",
    ]


def install_statements(enabled: Sequence[str] | None = None) -> list[str]:
    registry = load_registry()
    harnesses = enabled_harnesses(registry, enabled)
    primary_views, *dependent_views = VIEW_FILES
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
        f"DROP VIEW IF EXISTS {DATABASE}.{SESSION_BUCKETS_REFRESHER}",
        *(f"DROP VIEW IF EXISTS {DATABASE}.{loader.name}" for loader in LOADERS),
        *RETIRED_OBJECTS,
        *(loader_ddl(loader) for loader in LOADERS),
        *view_file_statements(primary_views),
        *session_buckets_cache_statements(),
        *(
            statement
            for views_file in dependent_views
            for statement in view_file_statements(views_file)
        ),
        *rollup_statements(),
        *route_check_statements(registry),
        _sql("002_registry.sql"),
        *registry_statements(registry, harnesses),
    ]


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
    minute_loaders = tuple(loader.name for loader in LOADERS if loader.schedule == MINUTE_SCHEDULE)
    plan: list[tuple[str, tuple[str, ...]]] = [(name, ()) for name in minute_loaders]
    plan.append((SESSION_BUCKETS_REFRESHER, minute_loaders))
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
        SESSION_BUCKETS_REFRESHER,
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
    columns_before_install = existing_rollup_columns(run)
    statements = install_statements(enabled)
    for statement in statements:
        run(statement)
    refresh_all(run, refresh_plan(), sleep)
    try:
        rollup_migration = backfill_migrated_rollup_history(run, columns_before_install)
    except FactsError as exc:
        raise FactsError(
            "rollup columns were added but rebuilding rollups older than "
            f"{ROLLUP_HISTORY_DAYS} days failed; finish it with "
            "`agent-introspection facts backfill --days <days of retained history>`: "
            f"{exc}"
        ) from exc
    registry = load_registry()
    harnesses = enabled_harnesses(registry, enabled)
    return {
        "database": DATABASE,
        "loaders": [loader.name for loader in LOADERS],
        "snapshots": [f"{snapshot.view}_snapshot" for snapshot in SNAPSHOTS],
        "rollups": [ROLLUP_TABLE],
        "rollup_migration": rollup_migration,
        "registry": {"signals": len(registry.signals), "support": len(registry.support)},
        "harnesses": {
            "enabled": list(harnesses),
            "hidden_signals": list(
                dict.fromkeys(row["signal"] for row in hidden_signals(registry, harnesses))
            ),
        },
    }


_BACKFILL_TIME_COLUMNS: dict[str, tuple[str, int]] = {
    "spans": ("ts", 9),
    "logs": ("ts", 9),
}


def _backfill_count_statement(target: str, start_sql: str, end_sql: str) -> str:
    if target in ("hook_events", "canonical_events"):
        window = _BACKFILL_WINDOWS[target].format(start=start_sql, end=end_sql)
        source = render_select(_SELECT_FILES[target], window).rstrip()
        return (
            f"SELECT count() FROM {DATABASE}.{target} FINAL "
            f"WHERE event_id IN (SELECT DISTINCT event_id FROM ({source})) "
            f"SETTINGS {REFRESH_SETTINGS}"
        )
    time_col, precision = _BACKFILL_TIME_COLUMNS[target]
    return (
        f"SELECT count() FROM {DATABASE}.{target} FINAL "
        f"WHERE {time_col} >= toDateTime64('{start_sql}', {precision}, 'UTC') "
        f"AND {time_col} < toDateTime64('{end_sql}', {precision}, 'UTC')"
    )


def backfill(
    run: SqlRunner,
    *,
    days: int,
    now: datetime | None = None,
    progress: Callable[[str], None] | None = None,
) -> dict[str, Any]:
    end = now or datetime.now(UTC)
    start = (end - timedelta(days=days)).replace(hour=0, minute=0, second=0, microsecond=0)
    start_sql = start.astimezone(UTC).strftime("%Y-%m-%d %H:%M:%S")
    end_sql = end.astimezone(UTC).strftime("%Y-%m-%d %H:%M:%S")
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
        counts[target] = int(run(_backfill_count_statement(target, start_sql, end_sql)).strip())
    archive_end = (end - timedelta(days=ROLLUP_HISTORY_DAYS + 1)).date()
    if start.date() <= archive_end:
        backfill_daily_rollups(
            run,
            start_date=start.date(),
            end_date=archive_end,
            progress=progress,
            include_rollup_dates=False,
            tombstone_missing=True,
        )
    refresh_snapshots(run)
    return {"start": start.isoformat(), "end": end.isoformat(), "rows": counts}


_FRESHNESS_SOURCES: tuple[tuple[str, str, str, str], ...] = (
    ("spans", "spans", "harness", "ts"),
    ("logs", "logs", "harness", "ts"),
    ("hook_events", "hook_events", "producer", "occurred_at"),
    ("canonical_events", "canonical_events", "harness", "ts"),
    ("prompt_labels", "prompt_labels", "harness", "ts"),
)


def _freshness_branch_sql(source: str, table: str, key_col: str, ts_col: str) -> str:
    return (
        f"SELECT '{source}' AS source, toString({key_col}) AS harness, "
        f"count() AS rows, toString(max({ts_col})) AS latest "
        f"FROM {DATABASE}.{table} FINAL GROUP BY {key_col}"
    )


def _is_missing_table_error(exc: FactsError) -> bool:
    text = str(exc)
    return "UNKNOWN_TABLE" in text or "Code: 60" in text


def _query_freshness_per_table(run: SqlRunner) -> list[dict[str, Any]]:
    rows: list[dict[str, Any]] = []
    for spec in _FRESHNESS_SOURCES:
        try:
            part = run(f"{_freshness_branch_sql(*spec)} ORDER BY harness FORMAT JSONEachRow")
        except FactsError as exc:
            if _is_missing_table_error(exc):
                continue
            raise
        rows.extend(json.loads(line) for line in part.splitlines() if line)
    rows.sort(key=lambda row: (str(row.get("source", "")), str(row.get("harness", ""))))
    return rows


def _query_freshness(run: SqlRunner) -> list[dict[str, Any]]:
    branches = [_freshness_branch_sql(*spec) for spec in _FRESHNESS_SOURCES]
    combined = (
        "SELECT source, harness, rows, latest FROM ("
        + " UNION ALL ".join(branches)
        + ") ORDER BY source, harness FORMAT JSONEachRow"
    )
    try:
        raw = run(combined)
    except FactsError as exc:
        if not _is_missing_table_error(exc):
            raise
        return _query_freshness_per_table(run)
    return [json.loads(line) for line in raw.splitlines() if line]


def status(run: SqlRunner) -> dict[str, Any]:
    refreshes = run(
        "SELECT view, status, last_success_time, last_success_duration_ms, "
        "last_refresh_time, next_refresh_time, exception, written_rows "
        "FROM system.view_refreshes "
        f"WHERE database = '{DATABASE}' ORDER BY view FORMAT JSONEachRow"
    )
    freshness_rows = _query_freshness(run)
    rollups_raw = run(
        "SELECT count() AS rows, uniqExact(date) AS active_days, "
        "if(count() > 0, toString(min(date)), '') AS min_date, "
        "if(count() > 0, toString(max(date)), '') AS max_date "
        f"FROM {DATABASE}.{ROLLUP_TABLE} FINAL WHERE tasks > 0 FORMAT JSONEachRow"
    )
    rollups_by_harness_raw = run(
        "SELECT toString(harness) AS harness, count() AS rows, uniqExact(date) AS active_days, "
        "if(count() > 0, toString(min(date)), '') AS min_date, "
        "if(count() > 0, toString(max(date)), '') AS max_date "
        f"FROM {DATABASE}.{ROLLUP_TABLE} FINAL WHERE tasks > 0 "
        "GROUP BY harness ORDER BY harness FORMAT JSONEachRow"
    )
    rollup_rows = [json.loads(line) for line in rollups_raw.splitlines() if line]
    return {
        "loaders": [json.loads(line) for line in refreshes.splitlines() if line],
        "freshness": freshness_rows,
        "rollups": rollup_rows[0] if rollup_rows else {},
        "rollups_by_harness": [
            json.loads(line) for line in rollups_by_harness_raw.splitlines() if line
        ],
    }
