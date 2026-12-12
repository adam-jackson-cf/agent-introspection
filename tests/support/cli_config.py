from pathlib import Path

from agent_introspection.cli.context import MachineAccess
from agent_introspection.facts.store import SqlRunner
from tests.support.clickhouse_http import clickhouse_access


def config_file(tmp_path: Path) -> Path:
    path = tmp_path / "config.toml"
    path.write_text("")
    return path


def clickhouse_machine(run: SqlRunner) -> MachineAccess:
    return MachineAccess(clickhouse=clickhouse_access(run))
