from __future__ import annotations

import os
import subprocess
import uuid

import pytest

from agent_introspection.facts import store as facts
from tests.support.repo_paths import REPO_ROOT

pytestmark = [pytest.mark.boundary, pytest.mark.deferred]

ANCHOR = "toDateTime('2026-12-04 17:19:00', 'UTC')"
CUTOFF = f"toUInt64(toUnixTimestamp({ANCHOR} - INTERVAL 3 DAY)) * 1000000000"
FIXTURE_ROWS = 126_000


def _clickhouse(sql: str) -> str:
    container = os.environ["AGENT_INTROSPECTION_TEST_CLICKHOUSE"]
    result = subprocess.run(
        ["docker", "exec", "-i", container, "clickhouse-client", "--multiquery"],
        input=sql,
        capture_output=True,
        text=True,
        timeout=120,
        check=True,
    )
    return result.stdout.strip()


def _create_fixture(database: str) -> None:
    stub = (REPO_ROOT / "tests/sandbox/signoz-stub.sql").read_text()
    raw = next(
        sql
        for sql in facts.split_statements(stub)
        if sql.startswith("CREATE TABLE IF NOT EXISTS signoz_logs.distributed_logs_v2")
    ).replace("signoz_logs.distributed_logs_v2", f"{database}.raw")
    raw = raw.replace(
        "ORDER BY timestamp",
        "PARTITION BY toDate(timestamp / 1000000000)\nORDER BY (timestamp, id)",
    )
    target = next(
        sql
        for sql in facts.split_statements(facts.install_statements()[0])
        if sql.startswith("CREATE TABLE IF NOT EXISTS introspection.logs")
    ).replace("introspection.logs", f"{database}.logs")
    _clickhouse(f"""
        {raw};
        {target};
        CREATE TABLE {database}.distributed AS {database}.raw
        ENGINE = Distributed(default, {database}, raw);
        INSERT INTO {database}.raw
            (timestamp, observed_timestamp, id, severity_text, attributes_string, resource)
        WITH
            {CUTOFF} + number * 2100000000 AS ts,
            number % 7 = 0 AS failed,
            multiIf(number % 1000 = 0, 1000, number % 100 = 0, 160,
                    number % 10 = 0, 25, 4) AS repetitions,
            concat('{{"cmd":"', repeat('uv run python tests/f.py && ', repetitions),
                   'git status","workdir":"/home/example/project"}}') AS arguments,
            concat(repeat('fixture output fragment: no data\n', number % 60),
                   if(failed, 'FixtureError: failure\nProcess exited with code 1',
                      'Process exited with code 0')) AS output
        SELECT ts, ts + 1000000, toString(number), if(failed, 'ERROR', 'INFO'),
               map('event.name', if(number % 5 = 0, 'codex.tool_result', 'codex.sse_event'),
                   'arguments', if(number % 5 = 0, arguments, 'fixture non-tool argument'),
                   'output', if(number % 5 = 0, output, repeat('x', 350)),
                   'success', if(failed, 'false', 'true'), 'prompt', 'fixture private prompt'),
               CAST(concat('{{"service":{{"name":"',
                    ['Codex Desktop', 'codex_cli_rs', 'codex_exec', 'claude-code',
                     'oh-my-pi', 'unregistered'][1 + number % 6],
                    '"}}}}'), 'JSON')
        FROM numbers({FIXTURE_ROWS});
        INSERT INTO {database}.raw SELECT * FROM {database}.raw WHERE id = '60';
    """)


def _coverage(database: str) -> tuple[int, int]:
    totals = _clickhouse(f"""
        WITH source_keys AS (
            SELECT if(resource.`service.name`::String = 'Codex Desktop',
                      'codex-app-server', resource.`service.name`::String) AS harness, id AS log_id
            FROM {database}.raw
            WHERE timestamp > {CUTOFF} AND harness IN
                  ('codex-app-server', 'codex_cli_rs', 'codex_exec', 'claude-code', 'oh-my-pi')
            GROUP BY harness, log_id
        )
        SELECT count() AS keys, countIf(f.log_id = '') AS missing
        FROM source_keys AS s
        LEFT JOIN (SELECT harness, log_id FROM {database}.logs FINAL) AS f
        ON s.harness = f.harness AND s.log_id = f.log_id
        FORMAT TSV
    """)
    keys, missing = totals.split("\t")
    return int(keys), int(missing)


def _log_fingerprint(database: str) -> str:
    return _clickhouse(f"""
        SELECT count(), groupBitXor(cityHash64(
            harness, ts, log_id, trace_id, span_id, event_name, severity,
            toJSONString(attrs_string), toJSONString(attrs_number), toJSONString(attrs_bool)))
        FROM {database}.logs FINAL
    """)


def _load_sql(database: str, name: str) -> str:
    loader = next(loader for loader in facts.LOADERS if loader.name == name)
    ddl = facts.loader_ddl(loader)
    select = (
        ddl
        .split("\nAS\n", 1)[1]
        .replace("now()", ANCHOR)
        .replace("signoz_logs.distributed_logs_v2", f"{database}.distributed")
        .replace(f"max_memory_usage = {facts.REFRESH_MAX_MEMORY}", "max_memory_usage = 805306368")
    )
    return f"INSERT INTO {database}.logs {select}"


def test_full_log_sweep_fits_memory_and_replays_late_rows_idempotently() -> None:
    database = f"sweep_test_{uuid.uuid4().hex}"
    sweep = _load_sql(database, "sweep_logs")
    _clickhouse(f"CREATE DATABASE {database}")
    try:
        _create_fixture(database)
        _clickhouse(sweep)
        assert _coverage(database) == (104_999, 0)
        _clickhouse(f"""
            INSERT INTO {database}.raw
                (timestamp, observed_timestamp, id, attributes_string, resource)
            SELECT {CUTOFF} - 1 + number,
                   toUInt64(toUnixTimestamp({ANCHOR} - INTERVAL 1 HOUR)) * 1000000000,
                   ['before', 'exact', 'late'][number + 1],
                   map('event.name', 'codex.sse_event'),
                   CAST(
                       '{{"service":{{"name":"Codex Desktop"}}}}', 'JSON')
            FROM numbers(3)
        """)
        _clickhouse(_load_sql(database, "load_logs"))
        assert _coverage(database) == (105_000, 1)

        _clickhouse(sweep)
        assert _coverage(database) == (105_000, 0)
        assert (
            _clickhouse(f"""
                SELECT log_id, harness FROM {database}.logs FINAL
                WHERE log_id IN ('before', 'exact', 'late')
            """)
            == "late\tcodex-app-server"
        )
        assert (
            _clickhouse(f"""
                SELECT countIf(mapContains(attrs_string, 'prompt') OR
                               mapContains(attrs_string, 'arguments') OR
                               mapContains(attrs_string, 'output')),
                       countIf(event_name != 'codex.tool_result' AND
                               (mapContains(attrs_string, 'x.command_head') OR
                                mapContains(attrs_number, 'x.output_length'))),
                       countIf(event_name = 'codex.tool_result' AND
                               (attrs_string['x.command_head'] != 'python' OR
                                attrs_number['x.output_length'] = 0))
                FROM {database}.logs FINAL
            """)
            == "0\t0\t0"
        )
        fingerprint = _log_fingerprint(database)
        assert fingerprint.startswith("105000\t")
        _clickhouse(sweep)
        assert _log_fingerprint(database) == fingerprint
    finally:
        _clickhouse(f"DROP DATABASE {database} SYNC")
