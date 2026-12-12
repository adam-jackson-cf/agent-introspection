from __future__ import annotations

import base64
import os
import shutil
import subprocess
import sys
from collections.abc import Iterator
from pathlib import Path

import pytest

import agent_introspection
from agent_introspection.facts import store as facts
from agent_introspection.foundation.config import (
    AppConfig,
    ConfigurationError,
    SigNozConfig,
    parse_config,
)
from tests.support.clickhouse_http import ClickHouseHttp, Received

pytestmark = pytest.mark.boundary

PACKAGE = Path(agent_introspection.__file__).parent
_IMPORT_CLI_FROM = """
import sys
sys.path.insert(0, sys.argv[1])
import agent_introspection.cli
print(agent_introspection.cli.__file__)
"""


@pytest.fixture
def clickhouse() -> Iterator[ClickHouseHttp]:
    server = ClickHouseHttp()
    yield server
    server.close()


def _http_config(server: ClickHouseHttp) -> AppConfig:
    return parse_config({
        "signoz": {
            "clickhouse_url": server.url,
            "clickhouse_user": "facts",
            "clickhouse_password_env": "CH_PASSWORD",
        }
    })


def test_http_runner_round_trips_queries_errors_and_disconnects_over_real_http(
    clickhouse: ClickHouseHttp, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv("CH_PASSWORD", "s3cret")
    runner = facts.http_runner(_http_config(clickhouse))
    clickhouse.answers = [
        (200, b"1\n"),
        (200, b"2\n"),
        (403, b"Code: 497. DB::Exception: facts: Not enough privileges\ntrace"),
    ]

    assert runner("SELECT 1;\nSELECT 2;") == "1\n2\n"
    token = base64.b64encode(b"facts:s3cret").decode()
    assert clickhouse.received == [
        Received("/?wait_end_of_query=1", f"Basic {token}", b"SELECT 1"),
        Received("/?wait_end_of_query=1", f"Basic {token}", b"SELECT 2"),
    ]

    with pytest.raises(facts.FactsError, match="Code: 497") as raised:
        runner("SELECT 1")
    assert "s3cret" not in str(raised.value)

    clickhouse.close()
    with pytest.raises(facts.FactsError, match="ClickHouse HTTP request failed"):
        runner("SELECT 1")


def test_password_command_output_is_the_password_and_never_in_errors() -> None:
    ok = SigNozConfig(clickhouse_url="https://ch", clickhouse_password_command=("echo", "s3cret"))
    assert facts.clickhouse_password(ok) == "s3cret"
    # Detached stdin (DEVNULL) means commands that read stdin see immediate EOF instead of hanging
    eof_cmd = SigNozConfig(
        clickhouse_url="https://ch",
        clickhouse_password_command=("sh", "-c", "cat >/dev/null && echo from-eof"),
    )
    assert facts.clickhouse_password(eof_cmd) == "from-eof"
    failing = SigNozConfig(
        clickhouse_url="https://ch", clickhouse_password_command=("sh", "-c", "echo leak; exit 3")
    )
    with pytest.raises(ConfigurationError) as error:
        facts.clickhouse_password(failing)
    assert "leak" not in str(error.value)


def _run_registry_probe(package_root: Path) -> subprocess.CompletedProcess[str]:
    return subprocess.run(
        [
            sys.executable,
            "-c",
            "from agent_introspection.facts import store as facts; facts.registry_harnesses()",
        ],
        capture_output=True,
        text=True,
        check=False,
        timeout=60,
        env={**os.environ, "PYTHONPATH": str(package_root), "PYTHONDONTWRITEBYTECODE": "1"},
    )


def test_a_registry_without_harnesses_is_refused(tmp_path: Path) -> None:
    copy = tmp_path / "agent_introspection"
    shutil.copytree(PACKAGE, copy, ignore=shutil.ignore_patterns("__pycache__"))
    (copy / "facts" / "sql" / facts.REGISTRY_FILE).write_text("[harnesses]\n", encoding="utf-8")
    completed = _run_registry_probe(tmp_path)
    assert completed.returncode == 1
    assert "RegistryError: registry needs [harnesses]" in completed.stderr


def _run_python(code: str, package_parent: Path) -> subprocess.CompletedProcess[str]:
    return subprocess.run(
        [sys.executable, "-I", "-c", code, str(package_parent)],
        capture_output=True,
        text=True,
        timeout=60,
        check=False,
    )


def _package_with_broken_registry(parent: Path) -> Path:
    package = parent / "agent_introspection"
    source = Path(agent_introspection.__file__).parent
    shutil.copytree(source, package, ignore=shutil.ignore_patterns("__pycache__"))
    (package / "facts" / "sql" / facts.REGISTRY_FILE).write_text("[[broken\n")
    return package


def test_a_registry_that_does_not_parse_never_stops_the_cli_from_starting(
    tmp_path: Path,
) -> None:
    package = _package_with_broken_registry(tmp_path)

    result = _run_python(_IMPORT_CLI_FROM, tmp_path)

    assert result.returncode == 0, result.stderr
    assert Path(result.stdout.strip()) == package / "cli" / "__init__.py"
