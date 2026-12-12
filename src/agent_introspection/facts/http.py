from __future__ import annotations

import base64
import os
import re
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
_SQL_TOKEN = re.compile(
    r"""
    --[^\n]*                              # single-line comment
    | /\*[\s\S]*?(?:\*/|\Z)               # block comment
    | '(?:\\[\s\S]|''|[^'\\])*(?:'|\Z)    # single-quoted string
    | "(?:\\[\s\S]|""|[^"\\])*(?:"|\Z)    # double-quoted string
    | `(?:\\[\s\S]|``|[^`\\])*(?:`|\Z)    # backtick-quoted identifier
    | ;                                   # statement separator
    """,
    re.VERBOSE,
)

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


def split_statements(sql: str) -> list[str]:
    statements: list[str] = []
    start = 0
    pos = 0
    has_code = False
    for match in _SQL_TOKEN.finditer(sql):
        mstart, mend = match.span()
        if not has_code and mstart > pos and not sql[pos:mstart].isspace():
            has_code = True
        token = match.group(0)
        if token == ";":
            if has_code:
                statements.append(sql[start:mstart].strip())
            start = mend
            has_code = False
        elif not token.startswith(("--", "/*")):
            has_code = True
        pos = mend
    if has_code or (pos < len(sql) and not sql[pos:].isspace()):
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
