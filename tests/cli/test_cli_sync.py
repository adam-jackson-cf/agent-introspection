import json
import re
import urllib.request
from pathlib import Path
from typing import Any

import pytest

from agent_introspection import schedule
from agent_introspection.cli import main
from agent_introspection.cli.common import MachineAccess
from agent_introspection.facts import FactsError
from agent_introspection.findings import WINDOW_QUERY
from agent_introspection.spool import SpoolAccess
from tests.support.cli_config import config_file
from tests.support.clickhouse_http import clickhouse_access
from tests.support.http_response import CannedResponse
from tests.support.otlp_collector import names, spool_records
from tests.support.workflow import seed_applied_proposal


def test_facts_sync_ships_the_spool_then_runs_the_loaders_before_labels_and_findings(
    capsys: pytest.CaptureFixture[str], tmp_path: Path
) -> None:
    steps: list[str] = []

    def run(statement: str) -> str:
        if "FROM signoz_logs.distributed_logs_v2" in statement:
            steps.append("labels")
        elif statement == WINDOW_QUERY.strip():
            steps.append("findings")
        elif "AS matched_tasks" in statement:
            steps.append("evaluations")
        else:
            steps.append(statement)
        return ""

    def post(_request: object, _timeout: float) -> CannedResponse:
        steps.append("spool")
        return CannedResponse(b"{}")

    machine = MachineAccess(clickhouse=clickhouse_access(run), spool=SpoolAccess(urlopen=post))
    config = config_file(tmp_path)
    config.write_text(config.read_text() + '[labels]\nopenrouter_key_command = ["security"]\n')
    assert main(["--config", str(config), "proposal", "list"]) == 0
    capsys.readouterr()
    seed_applied_proposal(tmp_path / "workflow.sqlite3")

    assert main(["--config", str(config), "facts", "sync"], machine=machine) == 0

    assert steps == [
        "spool",
        "SYSTEM REFRESH VIEW introspection.load_hook_events",
        "SYSTEM WAIT VIEW introspection.load_hook_events",
        "labels",
        "findings",
        "evaluations",
        "evaluations",
    ]
    result = json.loads(capsys.readouterr().out)
    assert result["spool"]["drain"]["sent"] == 1
    assert result["evaluations"]["evaluated"][0]["verdict"] == "inconclusive"


def test_a_logged_sync_writes_its_summary_and_errors_to_the_timestamped_log(
    capsys: pytest.CaptureFixture[str], tmp_path: Path
) -> None:
    log = schedule.log_file()
    down: list[bool] = []

    def run(_sql: str) -> str:
        if down:
            raise FactsError("clickhouse is down")
        return ""

    machine = MachineAccess(
        clickhouse=clickhouse_access(run),
        spool=SpoolAccess(urlopen=lambda _request, _timeout: CannedResponse(b"{}")),
    )
    argv = ["--config", str(config_file(tmp_path)), "facts", "sync", "--log"]

    assert main(argv, machine=machine) == 0
    down.append(True)
    with pytest.raises(SystemExit):
        main(argv, machine=machine)

    stamped = [line.split(" ", 1) for line in log.read_text().splitlines()]
    summary, error = (rest for _, rest in stamped)
    assert summary == json.dumps(json.loads(summary), sort_keys=True, separators=(",", ":"))
    assert set(json.loads(summary)) == {"spool", "labels", "findings", "evaluations"}
    assert error == "FactsError: clickhouse is down"
    assert all(re.fullmatch(r"\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ", stamp) for stamp, _ in stamped)
    captured = capsys.readouterr()
    assert captured.out == ""
    assert captured.err == ""


def test_spool_sync_sends_without_touching_clickhouse(
    capsys: pytest.CaptureFixture[str],
    tmp_path: Path,
    inbox: Path,
) -> None:
    posted: list[dict[str, Any]] = []

    def post(request: urllib.request.Request, _timeout: float) -> CannedResponse:
        assert isinstance(request.data, bytes)
        posted.append(json.loads(request.data))
        return CannedResponse(b"{}")

    config = tmp_path / "config.toml"
    config.write_text('[hooks]\notlp_logs_endpoint = "http://collector.test/v1/logs"\n')
    machine = MachineAccess(
        clickhouse=clickhouse_access(lambda _sql: pytest.fail("no ClickHouse")),
        spool=SpoolAccess(urlopen=post),
    )
    spool_records(inbox, 2)

    assert main(["--config", str(config), "spool", "sync"], machine=machine) == 0

    result = json.loads(capsys.readouterr().out)
    assert result["drain"]["sent"] == 3
    assert result["status"]["pending"] == 0
    assert names(inbox) == set()
    records = [
        entry for body in posted for entry in body["resourceLogs"][0]["scopeLogs"][0]["logRecords"]
    ]
    assert len(records) == 3


def test_spool_status_counts_pending_and_quarantined_records(
    capsys: pytest.CaptureFixture[str], tmp_path: Path, inbox: Path
) -> None:
    spool_records(inbox, 2)
    (inbox / "rejected").mkdir()
    (inbox / "rejected" / "old.json").write_text("{}")

    assert main(["--config", str(config_file(tmp_path)), "spool", "status"]) == 0

    result = json.loads(capsys.readouterr().out)
    assert (result["pending"], result["rejected"]) == (2, 1)
