import json
import plistlib
import subprocess
from dataclasses import replace
from pathlib import Path
from typing import Any

import pytest

from agent_introspection.cli import (
    EXIT_CONFIG,
    EXIT_FACTS,
    EXIT_INTERNAL,
    EXIT_VALIDATION,
    main,
)
from agent_introspection.facts import store as facts
from agent_introspection.facts.store import ClickHouseAccess, FactsError
from agent_introspection.host import schedule
from agent_introspection.host.schedule import SchedulerHost
from tests.support.cli_config import clickhouse_machine, config_file


def test_cli_emits_structured_json(capsys: pytest.CaptureFixture[str], tmp_path: Path) -> None:
    assert main(["--config", str(config_file(tmp_path)), "relay", "status"]) == 0

    captured = capsys.readouterr()
    result = json.loads(captured.out)
    assert (result["pending"], result["rejected"]) == (0, 0)
    assert captured.err == ""


def test_cli_emits_diagnostics_on_stderr_with_stable_exit_codes(
    capsys: pytest.CaptureFixture[str], tmp_path: Path
) -> None:
    retired = tmp_path / "retired.toml"
    retired.write_text("[scheduler]\ninterval_seconds = 300\n")
    with pytest.raises(SystemExit) as raised:
        main(["--config", str(retired), "relay", "install", "--dry-run"])
    assert raised.value.code == EXIT_CONFIG
    assert "ConfigurationError" in capsys.readouterr().err

    with pytest.raises(SystemExit) as raised:
        main(
            ["--config", str(config_file(tmp_path)), "facts", "refresh", "nope"],
            machine=clickhouse_machine(lambda _sql: ""),
        )
    captured = capsys.readouterr()
    assert raised.value.code == EXIT_VALIDATION
    assert captured.out == ""
    assert "ValueError" in captured.err


def test_facts_failures_exit_with_the_facts_code(
    capsys: pytest.CaptureFixture[str], tmp_path: Path
) -> None:
    def failing(_statement: str) -> str:
        raise FactsError("Code: 81. DB::Exception: Database introspection does not exist")

    with pytest.raises(SystemExit) as raised:
        main(
            ["--config", str(config_file(tmp_path)), "facts", "status"],
            machine=clickhouse_machine(failing),
        )

    assert raised.value.code == EXIT_FACTS
    assert "does not exist" in capsys.readouterr().err


def test_an_additional_machine_refuses_every_command_that_needs_clickhouse(
    capsys: pytest.CaptureFixture[str], tmp_path: Path
) -> None:
    config = config_file(tmp_path)
    config.write_text(
        config.read_text()
        + '[machine]\nrole = "additional"\nexport_endpoint = "http://signoz-host.example:4318"\n'
    )

    def reached(*_args: object) -> Any:
        pytest.fail("an additional machine reached ClickHouse or a scheduler")

    machine = replace(
        clickhouse_machine(reached),
        clickhouse=ClickHouseAccess(run_command=reached, urlopen=reached),
    )
    scheduler = SchedulerHost(launchctl=reached, systemctl=reached)
    refusal = 'which this additional machine ([machine] role = "additional") does not have'

    for argv in (
        ["facts", "status"],
        ["facts", "sync"],
        ["producers", "discover"],
        ["facts", "schedule", "install"],
    ):
        with pytest.raises(SystemExit) as raised:
            main(["--config", str(config), *argv], scheduler=scheduler, machine=machine)
        assert raised.value.code == EXIT_CONFIG, argv
        assert refusal in capsys.readouterr().err, argv


def test_schedule_install_passes_the_selected_configuration(tmp_path: Path) -> None:
    config = config_file(tmp_path)
    (tmp_path / "agent-introspection").write_text("")

    def launchctl(*args: str) -> subprocess.CompletedProcess[str]:
        return subprocess.CompletedProcess(args, 113 if args[0] == "list" else 0, "", "")

    scheduler = SchedulerHost(
        platform="darwin", python_executable=str(tmp_path / "python"), launchctl=launchctl
    )

    assert main(["--config", str(config), "facts", "schedule", "install"], scheduler=scheduler) == 0
    arguments = plistlib.loads(schedule.plist_file().read_bytes())["ProgramArguments"]
    assert arguments[1:3] == ["--config", str(config.resolve())]


def install_runner(failing: str = "") -> tuple[list[str], facts.SqlRunner]:
    ran: list[str] = []

    def run(sql: str) -> str:
        ran.append(sql)
        if failing and sql.startswith(failing):
            raise facts.FactsError("Code: 241. DB::Exception: boom")
        return ""

    return ran, run


def test_facts_install_writes_enabled_harnesses(
    capsys: pytest.CaptureFixture[str], tmp_path: Path
) -> None:
    ran, run = install_runner()

    config = config_file(tmp_path)
    config.write_text(config.read_text() + '[harnesses]\nenabled = ["claude-code", "codex"]\n')

    assert main(["--config", str(config), "facts", "install"], machine=clickhouse_machine(run)) == 0
    result = json.loads(capsys.readouterr().out)
    assert result["harnesses"]["enabled"] == [
        "codex-app-server",
        "codex_cli_rs",
        "codex_exec",
        "claude-code",
    ]
    harnesses = next(s for s in ran if s.startswith("INSERT INTO introspection.harnesses"))
    assert '{"harness": "oh-my-pi", "label": "omp", "enabled": 0}' in harnesses
    assert '{"harness": "codex_exec", "label": "Codex exec", "enabled": 1}' in harnesses


def test_an_operating_system_error_exits_internal_and_a_defect_raises(
    capsys: pytest.CaptureFixture[str], tmp_path: Path
) -> None:
    argv = ["--config", str(config_file(tmp_path)), "facts", "install"]

    def unreachable(_sql: str) -> str:
        raise ConnectionRefusedError("clickhouse refused")

    with pytest.raises(SystemExit) as failed:
        main(argv, machine=clickhouse_machine(unreachable))
    assert failed.value.code == EXIT_INTERNAL
    assert "ConnectionRefusedError: clickhouse refused" in capsys.readouterr().err

    def defect(_sql: str) -> str:
        raise TypeError("defect")

    with pytest.raises(TypeError):
        main(argv, machine=clickhouse_machine(defect))


def test_facts_refresh_refreshes_one_named_refresher(
    capsys: pytest.CaptureFixture[str], tmp_path: Path
) -> None:
    ran: list[str] = []

    def run(sql: str) -> str:
        ran.append(sql)
        return ""

    machine = clickhouse_machine(run)
    config = str(config_file(tmp_path))

    argv = ["--config", config, "facts", "refresh", "refresh_tool_calls_recent"]
    assert main(argv, machine=machine) == 0
    assert json.loads(capsys.readouterr().out) == {"refreshed": "refresh_tool_calls_recent"}
    assert ran[0] == "SYSTEM REFRESH VIEW introspection.refresh_tool_calls_recent"

    with pytest.raises(SystemExit) as unknown:
        main(["--config", config, "facts", "refresh", "nope"], machine=machine)
    assert unknown.value.code == EXIT_VALIDATION
    assert len(ran) == 2


def test_facts_backfill_counts_only_requested_window() -> None:
    from datetime import UTC, datetime

    count_queries: list[str] = []

    def run(sql: str) -> str:
        if sql.startswith("SELECT count() FROM introspection."):
            count_queries.append(sql)
            return "0\n"
        return ""

    result = facts.backfill(run, days=2, now=datetime(2026, 12, 8, 12, 0, 0, tzinfo=UTC))
    assert result["rows"] == {"spans": 0, "logs": 0, "hook_events": 0, "canonical_events": 0}
    assert len(count_queries) == 4
    for query in count_queries:
        assert "2026-12-06 00:00:00" in query
        assert "2026-12-08 12:00:00" in query
    assert "ts >= toDateTime64('2026-12-06 00:00:00', 9, 'UTC')" in count_queries[0]
    assert "ts >= toDateTime64('2026-12-06 00:00:00', 9, 'UTC')" in count_queries[1]
    assert (
        "observed_timestamp >= toUInt64(toUnixTimestamp64Nano("
        "toDateTime64('2026-12-06 00:00:00', 9, 'UTC')))"
    ) in count_queries[2]
    assert "WHERE occurred_at >=" not in count_queries[2]
    assert (
        "observed_timestamp >= toUInt64(toUnixTimestamp64Nano("
        "toDateTime64('2026-12-06 00:00:00', 9, 'UTC')))"
    ) in count_queries[3]
