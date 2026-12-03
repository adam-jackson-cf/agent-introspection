from pathlib import Path

from agent_introspection.cli.common import MachineAccess
from agent_introspection.facts import SqlRunner
from tests.support.clickhouse_http import clickhouse_access


def config_file(tmp_path: Path) -> Path:
    path = tmp_path / "config.toml"
    path.write_text(f'[database]\npath = "{tmp_path / "workflow.sqlite3"}"\n')
    return path


def clickhouse_machine(run: SqlRunner) -> MachineAccess:
    return MachineAccess(clickhouse=clickhouse_access(run))
