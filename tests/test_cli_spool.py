import json
import subprocess
from pathlib import Path

import pytest

from agent_introspection import schedule
from agent_introspection.cli import main
from agent_introspection.schedule import SchedulerHost
from tests.support.cli_config import config_file
from tests.support.otlp_collector import spool_records


def test_spool_status_counts_pending_and_quarantined_records(
    capsys: pytest.CaptureFixture[str], tmp_path: Path, inbox: Path
) -> None:
    spool_records(inbox, 2)
    (inbox / "rejected").mkdir()
    (inbox / "rejected" / "old.json").write_text("{}")

    assert main(["--config", str(config_file(tmp_path)), "spool", "status"]) == 0

    result = json.loads(capsys.readouterr().out)
    assert (result["pending"], result["rejected"]) == (2, 1)


def test_schedule_status_counts_the_spool_and_its_rejections(inbox: Path) -> None:
    spool_records(inbox, 3)
    (inbox / "rejected").mkdir()
    (inbox / "rejected" / "old.json").write_text("{}")

    def launchctl(*args: str) -> subprocess.CompletedProcess[str]:
        return subprocess.CompletedProcess(args, 1, "", "")

    status = schedule.schedule_status(SchedulerHost(platform="darwin", launchctl=launchctl))

    assert (status["inbox_backlog"], status["inbox_rejected"]) == (3, 1)
