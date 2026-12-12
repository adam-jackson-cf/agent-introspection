from __future__ import annotations

import json
import re
from collections.abc import Callable
from typing import Any, Final
from urllib.parse import urlsplit

from agent_introspection.facts.store import (
    DATABASE,
    FactsError,
    SqlRunner,
    registry_harnesses,
    sql_string,
)
from agent_introspection.foundation.config import OTLP_HTTP_PORT, AppConfig, ConfigurationError

MINIMUM_VERSION: Final = (24, 10)

SPAN_TABLE: Final = ("signoz_traces", "distributed_signoz_index_v3")
SPAN_COLUMNS: Final = (
    "timestamp",
    "duration_nano",
    "serviceName",
    "name",
    "traceID",
    "spanID",
    "parentSpanID",
    "has_error",
    "status_code_string",
    "status_message",
    "attributes_string",
    "attributes_number",
    "attributes_bool",
)
LOG_TABLE: Final = ("signoz_logs", "distributed_logs_v2")
LOG_COLUMNS: Final = (
    "timestamp",
    "observed_timestamp",
    "id",
    "trace_id",
    "span_id",
    "severity_text",
    "attributes_string",
    "attributes_number",
    "attributes_bool",
    "resources_string",
    "resource",
)

REQUIRED_PRIVILEGES: Final = {
    "CREATE DATABASE": ("CREATE",),
    "CREATE TABLE": ("CREATE",),
    "CREATE VIEW": ("CREATE",),
    "DROP TABLE": ("DROP",),
    "DROP VIEW": ("DROP",),
    "INSERT": (),
    "SELECT": (),
}
_ALL = ("ALL", "ALL PRIVILEGES")
_FACTS_SCOPES = ("*.*", f"{DATABASE}.*")
_GRANT_LINE = re.compile(r"^(GRANT|REVOKE) (.+?) ON (\S+) (?:TO|FROM) ")

type Check = dict[str, Any]


def _check(name: str, status: str, detail: str, **extra: Any) -> Check:
    return {"name": name, "status": status, "detail": detail, **extra}


def _version(run: SqlRunner) -> Check:
    version = run("SELECT version()").strip()
    match = re.match(r"(\d+)\.(\d+)", version)
    minimum = ".".join(map(str, MINIMUM_VERSION))
    if match is None:
        return _check("clickhouse_version", "fail", f"unparseable version {version!r}")
    ok = (int(match[1]), int(match[2])) >= MINIMUM_VERSION
    return _check(
        "clickhouse_version",
        "pass" if ok else "fail",
        f"ClickHouse {version}; refreshable materialized views with APPEND and "
        f"DEPENDS ON need {minimum} or later",
        version=version,
        minimum=minimum,
    )


def _transport(config: AppConfig) -> Check:
    url = urlsplit(config.signoz.clickhouse_url)
    return _check("transport", "pass", f"{url.scheme} to {url.hostname} on this machine")


def _source(run: SqlRunner, table: tuple[str, str], columns: tuple[str, ...]) -> Check:
    database, name = table
    name_check = f"{database}.{name}"
    found = run(
        "SELECT name, type FROM system.columns WHERE database = "
        f"{sql_string(database)} AND table = {sql_string(name)} FORMAT JSONEachRow"
    )
    types = {row["name"]: row["type"] for row in map(json.loads, found.splitlines()) if row}
    missing = [column for column in columns if column not in types]
    if missing:
        return _check(name_check, "fail", "missing or not visible columns", missing=missing)
    if "resource" in columns and not types["resource"].startswith("JSON"):
        return _check(name_check, "fail", f"resource is {types['resource']}, expected JSON")
    probe = ", ".join(f"`{column}`" for column in columns)
    if "resource" in columns:
        probe += ", resource.`service.name`::String"
    run(f"SELECT {probe} FROM {database}.{name} WHERE 0 FORMAT Null")
    return _check(name_check, "pass", f"{len(columns)} columns present and readable")


def parse_grants(text: str) -> tuple[set[tuple[str, str]], set[tuple[str, str]]]:
    granted: set[tuple[str, str]] = set()
    revoked: set[tuple[str, str]] = set()
    for line in text.splitlines():
        match = _GRANT_LINE.match(line.strip())
        if match is None:
            continue
        privileges = re.sub(r"\([^)]*\)", "()", match[2])
        target = granted if match[1] == "GRANT" else revoked
        target.update((privilege.strip(), match[3]) for privilege in privileges.split(","))
    return granted, revoked


def missing_privileges(text: str, *, database_exists: bool) -> list[str]:
    granted, revoked = parse_grants(text)
    return [
        required
        for required in _required(database_exists)
        if _privilege_missing(required, granted, revoked)
    ]


def _privilege_missing(
    required: str, granted: set[tuple[str, str]], revoked: set[tuple[str, str]]
) -> bool:
    names = {required, *REQUIRED_PRIVILEGES[required], *_ALL}
    has = any((name, scope) in granted for name in names for scope in _FACTS_SCOPES)
    blocked = any(
        name in names and (scope == "*.*" or scope.startswith(f"{DATABASE}."))
        for name, scope in revoked
    )
    return not has or blocked


def _required(database_exists: bool) -> list[str]:
    return [
        privilege
        for privilege in REQUIRED_PRIVILEGES
        if not (privilege == "CREATE DATABASE" and database_exists)
    ]


def _grant_gaps(run: SqlRunner, database_exists: bool) -> tuple[list[str], str]:
    try:
        missing = [
            privilege
            for privilege in _required(database_exists)
            if run(f"CHECK GRANT {privilege} ON {DATABASE}.*").strip() != "1"
        ]
        return missing, "CHECK GRANT"
    except FactsError:
        pass
    try:
        return missing_privileges(
            run("SHOW GRANTS FINAL"), database_exists=database_exists
        ), "SHOW GRANTS FINAL"
    except FactsError:
        return missing_privileges(
            run("SHOW GRANTS"), database_exists=database_exists
        ), "SHOW GRANTS without role expansion"


def _grants(run: SqlRunner) -> Check:
    exists = run(f"SELECT count() FROM system.databases WHERE name = {sql_string(DATABASE)}")
    database_exists = exists.strip() == "1"
    missing, method = _grant_gaps(run, database_exists)
    detail = (
        f"missing on {DATABASE}.*: {', '.join(missing)}"
        if missing
        else f"database {DATABASE} {'exists' if database_exists else 'can be created'}"
    )
    return _check(
        "facts_database_grants",
        "fail" if missing else "pass",
        f"{detail} (via {method})",
        database_exists=database_exists,
        missing=missing,
    )


def _view_refreshes(run: SqlRunner) -> Check:
    run("SELECT view, status FROM system.view_refreshes WHERE 0 FORMAT Null")
    return _check("view_refreshes_readable", "pass", "facts status can read loader state")


def _producer_data(run: SqlRunner) -> Check:
    services = ", ".join(map(sql_string, registry_harnesses()))
    rows = run(
        "SELECT source, service, count() AS rows FROM ("
        "SELECT 'spans' AS source, serviceName AS service "
        f"FROM {'.'.join(SPAN_TABLE)} WHERE serviceName IN ({services}) "
        "AND timestamp > now() - INTERVAL 7 DAY "
        "UNION ALL SELECT 'logs' AS source, if(resource.`service.name`::String = 'Codex Desktop', "
        "'codex-app-server', resource.`service.name`::String) AS service "
        f"FROM {'.'.join(LOG_TABLE)} WHERE service IN ({services}) "
        "AND timestamp > toUInt64(toUnixTimestamp(now() - INTERVAL 7 DAY)) * 1000000000"
        ") GROUP BY source, service ORDER BY source, service FORMAT JSONEachRow"
    )
    counts = [
        {**row, "rows": int(row["rows"])} for row in map(json.loads, rows.splitlines()) if row
    ]
    detail = (
        f"{len({row['service'] for row in counts})} producer services sent data in 7 days"
        if counts
        else "no producer data in 7 days; configure producers' OTLP export before install"
    )
    return _check("producer_data", "info", detail, counts=counts)


def _otlp(config: AppConfig) -> Check:
    endpoint = config.collector_endpoint
    detail = (
        f"producers should export to {endpoint}"
        if endpoint is not None
        else f"no signoz.otlp_endpoint; producers use the default http://127.0.0.1:{OTLP_HTTP_PORT}"
    )
    return _check("otlp_endpoint", "info", detail, endpoint=endpoint)


def _guarded(name: str, check: Callable[[], Check], *, status: str = "fail") -> Check:
    try:
        return check()
    except FactsError as exc:
        return _check(name, status, str(exc))


def _setup_failure(name: str, exc: ConfigurationError) -> Check:
    return _check(name, "fail", f"{type(exc).__name__}: {exc}")


def _server_checks(run: SqlRunner) -> list[Check]:
    try:
        version = _guarded("clickhouse_version", lambda: _version(run))
    except ConfigurationError as exc:
        return [_setup_failure("connection", exc)]
    if version["status"] != "pass" and "version" not in version:
        return [version]
    return [
        version,
        _guarded(".".join(SPAN_TABLE), lambda: _source(run, SPAN_TABLE, SPAN_COLUMNS)),
        _guarded(".".join(LOG_TABLE), lambda: _source(run, LOG_TABLE, LOG_COLUMNS)),
        _guarded("facts_database_grants", lambda: _grants(run)),
        _guarded("view_refreshes_readable", lambda: _view_refreshes(run)),
        _guarded("producer_data", lambda: _producer_data(run), status="info"),
    ]


def _report(config: AppConfig, server_checks: list[Check]) -> dict[str, Any]:
    checks = [_transport(config), *server_checks, _otlp(config)]
    return {
        "passed": all(check["status"] != "fail" for check in checks),
        "checks": checks,
    }


def preflight(run: SqlRunner, config: AppConfig) -> dict[str, Any]:
    return _report(config, _server_checks(run))


def report(
    load: Callable[[], AppConfig], connect: Callable[[AppConfig], SqlRunner]
) -> dict[str, Any]:
    try:
        config = load()
    except ConfigurationError as exc:
        return {
            "passed": False,
            "checks": [_setup_failure("configuration", exc)],
        }
    try:
        run = connect(config)
    except ConfigurationError as exc:
        return _report(config, [_setup_failure("connection", exc)])
    return preflight(run, config)
