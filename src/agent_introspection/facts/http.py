from __future__ import annotations

import base64
import os
import subprocess
import urllib.error
import urllib.request
from collections.abc import Callable, Sequence
from dataclasses import dataclass
from typing import Any, Final, cast

from agent_introspection.foundation.config import (
    AppConfig,
    ConfigurationError,
    SigNozConfig,
    require_host,
)

INSERT_CHUNK_ROWS: Final = 300
INSERT_CHUNK_BYTES: Final = 192 * 1024
_QUERY_TIMEOUT_SECONDS = 600.0
_QUOTES = frozenset("'\"`")

type SqlRunner = Callable[[str], str]
type LocalCommandRunner = Callable[[Sequence[str]], subprocess.CompletedProcess[str]]
type HttpOpener = Callable[[urllib.request.Request, float], Any]


class FactsError(RuntimeError):
    pass


class RefreshStillRunningError(FactsError):
    pass


class StatementTimeoutError(FactsError):
    pass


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
    return subprocess.run(
        command,
        stdin=subprocess.DEVNULL,
        capture_output=True,
        text=True,
        timeout=15,
        check=False,
    )


def _urlopen(request: urllib.request.Request, timeout: float) -> Any:
    return urllib.request.urlopen(request, timeout=timeout)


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
