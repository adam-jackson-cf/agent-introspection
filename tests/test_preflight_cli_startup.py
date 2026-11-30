from __future__ import annotations

import shutil
import subprocess
import sys
from pathlib import Path

import pytest

import agent_introspection
from agent_introspection import facts

pytestmark = pytest.mark.boundary


_IMPORT_CLI_FROM = """
import sys
sys.path.insert(0, sys.argv[1])
import agent_introspection.cli
print(agent_introspection.cli.__file__)
"""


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
    (package / "facts_sql" / facts.REGISTRY_FILE).write_text("[[broken\n")
    return package


def test_a_registry_that_does_not_parse_never_stops_the_cli_from_starting(
    tmp_path: Path,
) -> None:
    package = _package_with_broken_registry(tmp_path)

    result = _run_python(_IMPORT_CLI_FROM, tmp_path)

    assert result.returncode == 0, result.stderr
    assert Path(result.stdout.strip()) == package / "cli.py"
