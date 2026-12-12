import json
import re
from pathlib import Path

import pytest

from agent_introspection.cli import main
from agent_introspection.cli.context import MachineAccess
from agent_introspection.facts.store import FactsError
from agent_introspection.host import schedule
from tests.support.cli_config import config_file
from tests.support.clickhouse_http import clickhouse_access


def test_facts_sync_runs_the_loaders_before_labels(
    capsys: pytest.CaptureFixture[str], tmp_path: Path
) -> None:
    steps: list[str] = []

    def run(statement: str) -> str:
        if "FROM signoz_logs.distributed_logs_v2" in statement:
            steps.append("labels")
        else:
            steps.append(statement)
        return ""

    machine = MachineAccess(clickhouse=clickhouse_access(run))
    config = config_file(tmp_path)
    config.write_text(config.read_text() + '[labels]\ntypesafe_key_command = ["security"]\n')

    assert main(["--config", str(config), "facts", "sync"], machine=machine) == 0

    assert steps == [
        "SYSTEM REFRESH VIEW introspection.load_hook_events",
        "SYSTEM WAIT VIEW introspection.load_hook_events",
        "labels",
    ]
    result = json.loads(capsys.readouterr().out)
    assert set(result) == {"labels"}


def test_a_logged_sync_writes_its_summary_and_errors_to_the_timestamped_log(
    capsys: pytest.CaptureFixture[str], tmp_path: Path
) -> None:
    log = schedule.log_file()
    down: list[bool] = []

    def run(_sql: str) -> str:
        if down:
            raise FactsError("clickhouse is down")
        return ""

    machine = MachineAccess(clickhouse=clickhouse_access(run))
    argv = ["--config", str(config_file(tmp_path)), "facts", "sync", "--log"]

    assert main(argv, machine=machine) == 0
    down.append(True)
    with pytest.raises(SystemExit):
        main(argv, machine=machine)

    stamped = [line.split(" ", 1) for line in log.read_text().splitlines()]
    summary, error = (rest for _, rest in stamped)
    assert summary == json.dumps(json.loads(summary), sort_keys=True, separators=(",", ":"))
    assert set(json.loads(summary)) == {"labels"}
    assert error == "FactsError: clickhouse is down"
    assert all(re.fullmatch(r"\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ", stamp) for stamp, _ in stamped)
    captured = capsys.readouterr()
    assert captured.out == ""
    assert captured.err == ""


def test_relay_status_counts_pending_and_quarantined_records(
    capsys: pytest.CaptureFixture[str], tmp_path: Path, relay_state: Path
) -> None:
    spool_dir = relay_state / "spool"
    spool_dir.mkdir(parents=True)
    (spool_dir / "item-1.json").write_text("{}")
    (spool_dir / "item-2.json").write_text("{}")
    (spool_dir / "rejected").mkdir()
    (spool_dir / "rejected" / "old.json").write_text("{}")

    assert main(["--config", str(config_file(tmp_path)), "relay", "status"]) == 0

    result = json.loads(capsys.readouterr().out)
    assert result["pending"] == 2
    assert result["rejected"] == 1


def test_facts_sync_retry_failed_forwards_flag_to_classify(
    capsys: pytest.CaptureFixture[str], tmp_path: Path
) -> None:
    seen_sql: list[str] = []

    def run(statement: str) -> str:
        seen_sql.append(statement)
        return ""

    machine = MachineAccess(clickhouse=clickhouse_access(run))
    config = config_file(tmp_path)
    config.write_text(config.read_text() + '[labels]\ntypesafe_key_command = ["security"]\n')

    assert main(["--config", str(config), "facts", "sync", "--retry-failed"], machine=machine) == 0
    label_queries = [sql for sql in seen_sql if "FROM signoz_logs.distributed_logs_v2" in sql]
    assert len(label_queries) == 1
    assert "coalesce(l.last_request_failed, 0) = 1" in label_queries[0]
    assert json.loads(capsys.readouterr().out)["labels"]["pending"] == 0
