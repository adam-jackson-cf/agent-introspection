from __future__ import annotations

import os
import shutil
import subprocess
import sys
from pathlib import Path

import pytest

from tests.support.repo_paths import REPO_ROOT

pytestmark = pytest.mark.boundary


@pytest.fixture
def protected_home(tmp_path: Path) -> Path:
    home = tmp_path / "protected-home"
    home.mkdir()
    # Let the real conftest register both guards against a disposable account home.
    (tmp_path / "conftest.py").write_text(
        "from types import SimpleNamespace\n"
        "from unittest.mock import patch\n\n"
        f"with patch('pwd.getpwuid', return_value=SimpleNamespace(pw_dir={str(home)!r})):\n"
        "    from tests.conftest import pytest_configure\n",
        encoding="utf-8",
    )
    return home


@pytest.mark.parametrize(
    ("source", "diagnostic"),
    [
        pytest.param(
            "import subprocess\n"
            "import sys\n"
            "from contextlib import suppress\n\n"
            "def test_probe():\n"
            "    with suppress(RuntimeError):\n"
            "        subprocess.run([sys.executable, '-c', 'pass'], check=True, timeout=5)\n",
            "TEST.t1-isolation: T1 call started a process (subprocess.Popen",
            id="process",
        ),
        pytest.param(
            "import socket\n\n"
            "def test_probe():\n"
            "    with socket.socket() as connection:\n"
            "        connection.settimeout(1)\n"
            "        connection.connect(('127.0.0.1', 9))\n",
            "TEST.t1-isolation: T1 call opened a network connection (socket.connect",
            id="network",
        ),
        pytest.param(
            "from pathlib import Path\n\n"
            "def test_probe():\n"
            "    Path('protected-home/note.txt').write_text('blocked', encoding='utf-8')\n",
            "TEST.user-data-guard: open would change",
            id="protected-home",
        ),
    ],
)
def test_pytest_guards_refuse_side_effects(
    tmp_path: Path, protected_home: Path, source: str, diagnostic: str
) -> None:
    probe = tmp_path / "test_probe.py"
    probe.write_text(source, encoding="utf-8")
    runtime_tmp = tmp_path / "runtime-tmp"
    runtime_tmp.mkdir()
    # Keep the guard's allowed temp root separate from the protected home.
    completed = subprocess.run(
        [sys.executable, "-m", "pytest", "-p", "no:cacheprovider", "-q", str(probe)],
        cwd=tmp_path,
        env={**os.environ, "PYTHONPATH": str(REPO_ROOT), "TMPDIR": str(runtime_tmp)},
        capture_output=True,
        text=True,
        check=False,
        timeout=30,
    )
    output = completed.stdout + completed.stderr
    assert completed.returncode == 1, output
    assert diagnostic in output, output
    assert "1 failed" in output, output
    assert not (protected_home / "note.txt").exists()


@pytest.mark.parametrize(
    ("action", "api"),
    [
        pytest.param('Bun.spawnSync(["true"], { timeout: 5000 })', "Bun.spawnSync", id="process"),
        pytest.param('await fetch("http://127.0.0.1:9")', "fetch", id="network"),
    ],
)
def test_dashboard_bun_preload_refuses_side_effects(tmp_path: Path, action: str, api: str) -> None:
    bun = shutil.which("bun")
    assert bun is not None, "bun must be on PATH for the dashboard tier"
    probe = tmp_path / "guard-probe.test.ts"
    probe.write_text(
        f'import {{ test }} from "bun:test";\ntest("guard probe", async () => {{ {action}; }});\n',
        encoding="utf-8",
    )

    completed = subprocess.run(
        [bun, "test", str(probe)],
        cwd=REPO_ROOT / "dashboard",
        capture_output=True,
        text=True,
        check=False,
        timeout=30,
    )
    output = completed.stdout + completed.stderr
    assert completed.returncode == 1, output
    assert f"TEST.t1-isolation: a T1 bun test called {api};" in output, output
