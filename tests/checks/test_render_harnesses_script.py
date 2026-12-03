from __future__ import annotations

import shutil
import subprocess
import sys
from pathlib import Path

import pytest

from tests.support.repo_paths import REPO_ROOT

pytestmark = pytest.mark.boundary

CHECKS = REPO_ROOT / "checks"


def _render(root: Path, *args: str) -> subprocess.CompletedProcess[str]:
    return subprocess.run(
        [sys.executable, str(root / "checks" / "render_harnesses.py"), *args],
        cwd=root,
        capture_output=True,
        text=True,
        check=False,
        timeout=60,
    )


def test_render_harnesses_writes_a_missing_harness_module_and_then_reports_it_current(
    tmp_path: Path,
) -> None:
    (tmp_path / "checks").mkdir(parents=True)
    shutil.copy(CHECKS / "render_harnesses.py", tmp_path / "checks")
    (tmp_path / "dashboard" / "src").mkdir(parents=True)

    stale = _render(tmp_path, "--check")
    assert stale.returncode == 1
    assert "out of date" in stale.stdout

    assert _render(tmp_path).returncode == 0
    assert (tmp_path / "dashboard" / "src" / "harnesses.generated.ts").read_text().strip()

    current = _render(tmp_path, "--check")
    assert current.returncode == 0, current.stdout + current.stderr
