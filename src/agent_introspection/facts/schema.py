from __future__ import annotations

import re
from dataclasses import dataclass
from datetime import datetime, timedelta
from functools import cache

from agent_introspection.facts import project_buckets
from agent_introspection.facts.http import sql_string
from agent_introspection.facts.registry import (
    DATABASE,
    _sql,
    canonical_service_sql,
    registry_harnesses,
)
from agent_introspection.foundation import command_shape, redact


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
    Loader(
        name="sweep_canonical_events",
        target="canonical_events",
        select_file="select_canonical_events.sql",
        schedule=sweep_schedule(39),
        window=_RECORD_SWEEP_WINDOW,
    ),
    Loader(
        name="load_canonical_events",
        target="canonical_events",
        select_file="select_canonical_events.sql",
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
    "canonical_events": _RECORD_BACKFILL_WINDOW,
}
_SELECT_FILES = {
    "spans": "select_spans.sql",
    "logs": "select_logs.sql",
    "hook_events": "select_hook_events.sql",
    "canonical_events": "select_canonical_events.sql",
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


VIEW_FILES = ("003_views.sql", "004_derived.sql", "004_safety.sql", "005_diagnostics.sql")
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
        "004_safety.sql",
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


def _sql_lit(text: str) -> str:
    return "'" + text.replace("\\", "\\\\").replace("'", "''") + "'"


def _sql_replace_chain(expr: str, pairs: tuple[tuple[str, str], ...]) -> str:
    out = expr
    for pattern, repl in pairs:
        out = f"replaceRegexpAll({out}, {_sql_lit(pattern)}, {_sql_lit(repl)})"
    return out


_SQL_HOME_REDACTIONS: tuple[tuple[str, str], ...] = (
    (redact.SQL_HOME_WINDOWS_PATTERN, "~"),
    (redact.SQL_HOME_POSIX_PATTERN, r"~\1"),
)
# Core secret redactions for surviving attrs_string values (includes prefixed
# keys, JWTs, emails, PEM, URI/basic-auth, and KV secrets while excluding only
# generic 20+ char opaque-token ⟦...⟧ scrubbing so IDs and model slugs stay intact).
_SQL_ATTR_SECRET_REDACTIONS: tuple[tuple[str, str], ...] = (
    *redact.SQL_CORE_SECRET_REDACTIONS,
    (redact.SQL_HOME_WINDOWS_PATTERN, "~"),
    (r"(?:/private)?/(?:Users|home)/[^/\s;:,\"']+|/root($|[/\s;:,\"'])", r"~\1"),
)


def _sql_kind_scan(text_expr: str, pattern_lit: str, exclude_lit: str | None = None) -> str:
    """Build a ClickHouse RE2 expression scanning ALL valid matches of one exposure kind.

    Returns a 6-tuple:
        (has_any, all_fixture, genuine_tok, genuine_win, any_tok, any_win)
    """
    fixture_lit = _sql_lit(redact.EXPOSURE_FIXTURE_MARKER_PATTERN)
    guard = f"NOT match(pair.1[i], {exclude_lit})" if exclude_lit else "1"
    return (
        "arrayMap(\n"
        "    pair -> arrayMap(\n"
        "        valid -> tuple(\n"
        "            toUInt8(notEmpty(valid)),\n"
        "            toUInt8(notEmpty(valid) AND arrayAll(m -> m.3 = 1, valid)),\n"
        "            arrayFirst(m -> m.3 = 0, valid).1,\n"
        "            arrayFirst(m -> m.3 = 0, valid).2,\n"
        "            if(notEmpty(valid), valid[1].1, ''),\n"
        "            if(notEmpty(valid), valid[1].2, '')\n"
        "        ),\n"
        "        [\n"
        "            arrayFilter(\n"
        "                m -> m.1 != '',\n"
        "                arrayMap(\n"
        "                    i -> if(\n"
        f"                        {guard},\n"
        "                        tuple(\n"
        "                            pair.1[i],\n"
        "                            trimBoth(replaceRegexpAll(\n"
        "                                concat(rightUTF8(pair.2[i], 40), pair.1[i],"
        " leftUTF8(pair.2[i + 1], 32)),\n"
        "                                '[\\\\x00-\\\\x1f\\\\x7f\\\\s]+',\n"
        "                                ' '\n"
        "                            )),\n"
        "                            toUInt8(match(\n"
        "                                concat(rightUTF8(pair.2[i], 24), pair.1[i],"
        " leftUTF8(pair.2[i + 1], 24)),\n"
        f"                                {fixture_lit}\n"
        "                            ))\n"
        "                        ),\n"
        "                        tuple('', '', toUInt8(0))\n"
        "                    ),\n"
        "                    arrayEnumerate(pair.1)\n"
        "                )\n"
        "            )\n"
        "        ]\n"
        "    )[1],\n"
        f"    [tuple(extractAll({text_expr}, {pattern_lit}),"
        f" splitByRegexp({pattern_lit}, {text_expr}))]\n"
        ")[1]"
    )


def _sql_cli_basic_auth_scan(text_expr: str) -> str:
    """Scan ALL credentials across ALL non-loopback cli_basic_auth segments into a 6-tuple."""
    pat = _sql_lit(dict(redact.EXPOSURE_KIND_PATTERNS)["cli_basic_auth"])
    cred_pat = _sql_lit(redact.CLI_BASIC_AUTH_CRED_PATTERN)
    fixture_lit = _sql_lit(redact.EXPOSURE_FIXTURE_MARKER_PATTERN)
    proxy_lit = _sql_lit(redact.CLI_BASIC_AUTH_PROXY_USER_PATTERN)
    loopback_lit = _sql_lit(redact.CLI_BASIC_AUTH_LOOPBACK_DEST_PATTERN)
    bool_flag_lit = _sql_lit(redact.CLI_BASIC_AUTH_BOOL_FLAG_PATTERN)
    strip_prefix_lit = _sql_lit(redact.CLI_BASIC_AUTH_STRIP_PREFIX_PATTERN)
    strip_non_dest_lit = _sql_lit(redact.CLI_BASIC_AUTH_STRIP_NON_DEST_PATTERN)
    return (
        "arrayMap(\n"
        "    valid -> tuple(\n"
        "        toUInt8(notEmpty(valid)),\n"
        "        toUInt8(notEmpty(valid) AND arrayAll(m -> m.3 = 1, valid)),\n"
        "        arrayFirst(m -> m.3 = 0, valid).1,\n"
        "        arrayFirst(m -> m.3 = 0, valid).2,\n"
        "        if(notEmpty(valid), valid[1].1, ''),\n"
        "        if(notEmpty(valid), valid[1].2, '')\n"
        "    ),\n"
        "    [\n"
        "        arrayFilter(\n"
        "            m -> m.1 != '',\n"
        "            arrayFlatten(\n"
        "                arrayMap(\n"
        "                    pair -> if(\n"
        f"                        match(trimBoth(pair.1), {pat})\n"
        "                        AND NOT (\n"
        f"                            NOT match(pair.1, {proxy_lit})\n"
        "                            AND notEmpty(pair.2)\n"
        "                            AND arrayAll(\n"
        f"                                tok -> match(trimBoth(tok, '\"'''), {loopback_lit}),\n"
        "                                pair.2\n"
        "                            )\n"
        "                        ),\n"
        "                        arrayMap(\n"
        "                            cp -> arrayMap(\n"
        "                                i -> tuple(\n"
        "                                    trimBoth(cp.1[i]),\n"
        "                                    trimBoth(replaceRegexpAll(\n"
        "                                        concat(rightUTF8(cp.2[i], 40), cp.1[i],"
        " leftUTF8(cp.2[i + 1], 32)),\n"
        "                                        '[\\\\x00-\\\\x1f\\\\x7f\\\\s]+',\n"
        "                                        ' '\n"
        "                                    )),\n"
        "                                    toUInt8(match(\n"
        "                                        concat(rightUTF8(cp.2[i], 24), cp.1[i],"
        " leftUTF8(cp.2[i + 1], 24)),\n"
        f"                                        {fixture_lit}\n"
        "                                    ))\n"
        "                                ),\n"
        "                                arrayEnumerate(cp.1)\n"
        "                            ),\n"
        f"                            [tuple(extractAll(trimBoth(pair.1), {cred_pat}),"
        f" splitByRegexp({cred_pat}, trimBoth(pair.1)))]\n"
        "                        )[1],\n"
        "                        CAST([], 'Array(Tuple(String, String, UInt8))')\n"
        "                    ),\n"
        "                    arrayMap(\n"
        "                        seg -> tuple(\n"
        "                            seg,\n"
        "                            arrayFilter(\n"
        f"                                tok -> tok != '' AND NOT match(tok, {bool_flag_lit}),\n"
        "                                splitByRegexp(\n"
        "                                    '\\\\s+',\n"
        "                                    trimBoth(\n"
        "                                        replaceRegexpAll(\n"
        f"                                            replaceRegexpOne(trimBoth(seg),"
        f" {strip_prefix_lit}, ' '),\n"
        f"                                            {strip_non_dest_lit},\n"
        "                                            ' '\n"
        "                                        )\n"
        "                                    )\n"
        "                                )\n"
        "                            )\n"
        "                        ),\n"
        f"                        splitByRegexp('[;&|\\\\n]', {text_expr})\n"
        "                    )\n"
        "                )\n"
        "            )\n"
        "        )\n"
        "    ]\n"
        ")[1]"
    )


def _sql_email_scan(text_expr: str, pattern_lit: str) -> str:
    """Scan non-git-header, non-GitHub-noreply emails into a 6-tuple."""
    line_split_lit = _sql_lit(redact.EMAIL_LINE_SPLIT_PATTERN)
    git_header_lit = _sql_lit(redact.EMAIL_GIT_HEADER_LINE_PATTERN)
    noreply_lit = _sql_lit(redact.EMAIL_NOREPLY_EXCLUDE_PATTERN)
    filtered_text = (
        "arrayStringConcat(\n"
        "    arrayMap(\n"
        f"        line -> if(match(line, {git_header_lit}), '', line),\n"
        f"        splitByRegexp({line_split_lit}, {text_expr})\n"
        "    ),\n"
        "    '\\n'\n"
        ")"
    )
    return (
        "arrayMap(\n"
        f"    email_text -> {_sql_kind_scan('email_text', pattern_lit, noreply_lit)},\n"
        f"    [{filtered_text}]\n"
        ")[1]"
    )


def _redact_sql_parts() -> dict[str, str]:
    combined_exposure = "|".join(pattern for _, pattern in redact.EXPOSURE_KIND_PATTERNS)
    kind_patterns = {k: _sql_lit(p) for k, p in redact.EXPOSURE_KIND_PATTERNS}
    exclude_by_kind = {
        "prefixed_key": _sql_lit(redact.PREFIXED_KEY_EXCLUDE_PATTERN),
        "kv_secret": _sql_lit(redact.KV_SECRET_EXCLUDE_PATTERN),
    }
    parts: dict[str, str] = {
        "exposure_combined_pattern": _sql_lit(combined_exposure),
        "exposure_fixture_marker_pattern": _sql_lit(redact.EXPOSURE_FIXTURE_MARKER_PATTERN),
        "exposure_exclude_prefixed_key": _sql_lit(redact.PREFIXED_KEY_EXCLUDE_PATTERN),
        "exposure_exclude_kv_secret": _sql_lit(redact.KV_SECRET_EXCLUDE_PATTERN),
        "exposure_exclude_email_noreply": _sql_lit(redact.EMAIL_NOREPLY_EXCLUDE_PATTERN),
        "exposure_exclude_email_git_header": _sql_lit(redact.EMAIL_GIT_HEADER_LINE_PATTERN),
        "exposure_cli_strip_prefix_pattern": _sql_lit(redact.CLI_BASIC_AUTH_STRIP_PREFIX_PATTERN),
        "exposure_cli_strip_non_dest_pattern": _sql_lit(
            redact.CLI_BASIC_AUTH_STRIP_NON_DEST_PATTERN
        ),
        "exposure_cli_bool_flag_pattern": _sql_lit(redact.CLI_BASIC_AUTH_BOOL_FLAG_PATTERN),
        "exposure_cli_loopback_dest_pattern": _sql_lit(redact.CLI_BASIC_AUTH_LOOPBACK_DEST_PATTERN),
        "exposure_cli_proxy_user_pattern": _sql_lit(redact.CLI_BASIC_AUTH_PROXY_USER_PATTERN),
        "exposure_scan_cli_basic_auth_logs": _sql_cli_basic_auth_scan("cli_exposure_text"),
        "exposure_scan_cli_basic_auth_spans": _sql_cli_basic_auth_scan("raw_exposure_text"),
        "error_diagnostic_redact": _sql_replace_chain(
            "error_window", (*redact.SQL_DIAGNOSTIC_REDACTIONS, *_SQL_HOME_REDACTIONS)
        ),
        "status_diagnostic_redact": _sql_replace_chain(
            "status_window", (*redact.SQL_DIAGNOSTIC_REDACTIONS, *_SQL_HOME_REDACTIONS)
        ),
        "snippet_diagnostic_redact": _sql_replace_chain(
            "exposure_window", (*redact.SQL_DIAGNOSTIC_REDACTIONS, *_SQL_HOME_REDACTIONS)
        ),
        "attr_secret_redact_v": _sql_replace_chain("v", _SQL_ATTR_SECRET_REDACTIONS),
    }
    for kind, pattern_lit in kind_patterns.items():
        parts[f"exposure_pattern_{kind}"] = pattern_lit
        if kind == "email":
            parts["exposure_scan_email"] = _sql_email_scan("raw_exposure_text", pattern_lit)
        elif kind != "cli_basic_auth":
            parts[f"exposure_scan_{kind}"] = _sql_kind_scan(
                "raw_exposure_text", pattern_lit, exclude_by_kind.get(kind)
            )
    return parts


@cache
def _render_select_template(select_file: str) -> str:
    select = _sql(select_file)
    if "{" + "command_shape}" in select:
        select = command_shape.fill(select, {"command_shape": command_shape_sql().rstrip("\n")})
    services = ", ".join(map(sql_string, registry_harnesses()))
    values = {
        "services": services,
        "window": "{window}",
        "canonical_log_service": canonical_service_sql("resource.`service.name`::String"),
        **_redact_sql_parts(),
    }
    return command_shape.fill(select, values)


def render_select(select_file: str, window: str) -> str:
    return _render_select_template(select_file).replace("{window}", window)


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


RULE_ID_TOKEN_PATTERN = r"^[A-Za-z0-9_.:/-]{1,64}$"
_RULE_ID_BRACKET_PATTERN = r"\[([A-Za-z0-9_.:/-]{1,64})\]"
_RULE_ID_KEYED_PATTERN = (
    r"(?i)\b(?:rule_id|rule|policy_id|policy|guard_rule)\s*[:=]\s*([A-Za-z0-9_.:/-]{1,64})"
)
_RULE_ID_SOURCE_PATTERN = r"(?i)^(?:hook|config|policy|reviewer):([A-Za-z0-9_.:/-]{1,64})$"
_RULE_ID_REJECT_PREFIX_PATTERN = r"^(?:sk-|gh[pousr]_|AKIA|ASIA|eyJ)"


def _sql_rule_id_expr(
    attrs_col: str,
    *,
    extra_keys: tuple[str, ...] = (),
    reason_expr: str = "",
    source_expr: str = "",
) -> str:
    """Build a ClickHouse expression extracting a strictly validated metadata-only rule_id."""
    keys = (
        "rule_id",
        "rule.id",
        "policy_id",
        "policy.id",
        "guard_rule",
        "guard_rule_id",
        "hook_name",
        "hook.name",
        *extra_keys,
    )
    direct = [f"{attrs_col}[{_sql_lit(key)}]" for key in keys]
    if source_expr:
        direct.append(f"extract({source_expr}, {_sql_lit(_RULE_ID_SOURCE_PATTERN)})")
    direct_array = (
        "arrayMap(x -> trimBoth(x), [\n" + ",\n".join(f"        {c}" for c in direct) + "\n    ])"
    )
    if reason_expr:
        candidates_expr = (
            "arrayConcat(\n"
            f"        {direct_array},\n"
            f"        extractAll({reason_expr}, {_sql_lit(_RULE_ID_BRACKET_PATTERN)}),\n"
            f"        extractAll({reason_expr}, {_sql_lit(_RULE_ID_KEYED_PATTERN)})\n"
            "    )"
        )
    else:
        candidates_expr = direct_array
    return (
        "arrayFirst(\n"
        f"    c -> match(c, {_sql_lit(RULE_ID_TOKEN_PATTERN)})\n"
        "        AND NOT match(lowerUTF8(c), '^redacted')\n"
        f"        AND NOT match(c, {_sql_lit(_RULE_ID_REJECT_PREFIX_PATTERN)}),\n"
        f"    {candidates_expr}\n"
        ")"
    )


@cache
def render_view_sql(views_file: str) -> str:
    services = ", ".join(map(sql_string, registry_harnesses()))
    values = {
        **project_buckets.sql_parts(),
        "canonical_prompt_harness": canonical_service_sql("harness"),
        "canonical_log_service": canonical_service_sql("resource.`service.name`::String"),
        "exposure_fixture_marker_pattern": _sql_lit(redact.EXPOSURE_FIXTURE_MARKER_PATTERN),
        "rule_id_from_log": _sql_rule_id_expr(
            "attrs_string",
            source_expr="attrs_string['source']",
            reason_expr=(
                "concat(attrs_string['reason'], ' ', attrs_string['block_reason'], ' ',"
                " attrs_string['decision_reason'], ' ', attrs_string['error.message'])"
            ),
        ),
        "rule_id_from_hook": _sql_rule_id_expr(
            "attrs_string",
            source_expr="attrs_string['source']",
            reason_expr=(
                "concat(attrs_string['reason'], ' ', attrs_string['block_reason'], ' ',"
                " attrs_string['decision_reason'])"
            ),
        ),
        "rule_id_from_policy_span": _sql_rule_id_expr(
            "attrs_string",
            extra_keys=(
                "pi.gen_ai.tool.rule_id",
                "pi.gen_ai.tool.policy_id",
                "pi.gen_ai.tool.guard_rule",
            ),
            source_expr="attrs_string['source']",
            reason_expr=(
                "concat(attrs_string['pi.gen_ai.tool.block_reason'], ' ',"
                " attrs_string['reason'], ' ', attrs_string['block_reason'], ' ',"
                " attrs_string['error.message'], ' ', status_message)"
            ),
        ),
        "services": services,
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


READER_ROLE = "introspection_reader"
READER_USER = "introspection_reader"
_IDENTIFIER_RE = re.compile(r"^[A-Za-z_][A-Za-z0-9_]*$")


def _validate_identifier(name: str, label: str) -> str:
    if not _IDENTIFIER_RE.match(name):
        raise ValueError(f"invalid ClickHouse {label}: {name!r}")
    return name


def reader_role_statements(
    role: str = READER_ROLE,
    *,
    user: str | None = None,
    password: str | None = None,
    database: str = DATABASE,
) -> list[str]:
    """Return idempotent ClickHouse RBAC DDL for a least-privilege read-only reader role.

    Grants ``SELECT`` strictly on ``{database}.*`` and ``system.view_refreshes`` with
    zero privileges on raw SigNoz tables (``signoz_logs.*``, ``signoz_traces.*``).
    """
    safe_role = _validate_identifier(role, "role")
    safe_db = _validate_identifier(database, "database")
    statements = [
        f"CREATE ROLE IF NOT EXISTS {safe_role}",
        f"REVOKE ALL ON *.* FROM {safe_role}",
        f"GRANT SELECT ON {safe_db}.* TO {safe_role}",
        f"GRANT SELECT ON system.view_refreshes TO {safe_role}",
    ]
    if user is not None:
        safe_user = _validate_identifier(user, "user")
        auth = (
            f"IDENTIFIED WITH sha256_password BY {sql_string(password)}"
            if password
            else "NOT IDENTIFIED"
        )
        statements.extend((
            f"CREATE USER IF NOT EXISTS {safe_user} {auth} SETTINGS readonly = 2",
            f"GRANT {safe_role} TO {safe_user}",
            f"ALTER USER {safe_user} DEFAULT ROLE {safe_role}",
        ))
    return statements


def safety_events_snapshot_migration_statements(database: str = DATABASE) -> list[str]:
    """Idempotent ADD COLUMN IF NOT EXISTS statements for upgrading safety_events snapshots."""
    safe_db = _validate_identifier(database, "database")
    return [
        f"ALTER TABLE IF EXISTS {safe_db}.safety_events_history "
        "ADD COLUMN IF NOT EXISTS snippet String DEFAULT ''",
        f"ALTER TABLE IF EXISTS {safe_db}.safety_events_history "
        "ADD COLUMN IF NOT EXISTS targets Array(String) DEFAULT []",
        f"ALTER TABLE IF EXISTS {safe_db}.safety_events_history "
        "ADD COLUMN IF NOT EXISTS exposure_tier LowCardinality(String) DEFAULT 'compromise'",
        f"ALTER TABLE IF EXISTS {safe_db}.safety_events_history "
        "ADD COLUMN IF NOT EXISTS call_id String DEFAULT ''",
        f"ALTER TABLE IF EXISTS {safe_db}.safety_events_history "
        "ADD COLUMN IF NOT EXISTS rule_id String DEFAULT ''",
        f"ALTER TABLE IF EXISTS {safe_db}.safety_events_recent "
        "ADD COLUMN IF NOT EXISTS snippet String DEFAULT ''",
        f"ALTER TABLE IF EXISTS {safe_db}.safety_events_recent "
        "ADD COLUMN IF NOT EXISTS targets Array(String) DEFAULT []",
        f"ALTER TABLE IF EXISTS {safe_db}.safety_events_recent "
        "ADD COLUMN IF NOT EXISTS exposure_tier LowCardinality(String) DEFAULT 'compromise'",
        f"ALTER TABLE IF EXISTS {safe_db}.safety_events_recent "
        "ADD COLUMN IF NOT EXISTS call_id String DEFAULT ''",
        f"ALTER TABLE IF EXISTS {safe_db}.safety_events_recent "
        "ADD COLUMN IF NOT EXISTS rule_id String DEFAULT ''",
    ]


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
