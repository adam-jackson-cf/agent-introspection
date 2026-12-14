from __future__ import annotations

import hashlib
import os
import select
import shutil
import signal
import stat
import subprocess
import sys
from contextlib import suppress
from pathlib import Path

import pytest

from tests.support.repo_paths import REPO_ROOT

pytestmark = pytest.mark.boundary

_CHECKS = REPO_ROOT / "checks"
_STUB = """#!/bin/sh
printf '%s %s\\n' "$(basename "$0")" "$*" >>"$STUB_CALLS"
case "$*" in
  *checks.python_scope*) printf 'module.py\\000' ;;
esac
exit 0
"""


def _isolated_env() -> dict[str, str]:
    return {key: value for key, value in os.environ.items() if not key.startswith("GIT_")}


def _git(repo: Path, *args: str) -> str:
    completed = subprocess.run(
        ["git", *args],
        cwd=repo,
        env=_isolated_env(),
        check=True,
        capture_output=True,
        text=True,
        timeout=60,
    )
    return completed.stdout


def _run(repo: Path, script: str, *args: str) -> subprocess.CompletedProcess[str]:
    stubs = repo.parent / f"{repo.name}-bin"
    environment = {
        **_isolated_env(),
        "PATH": f"{stubs}{os.pathsep}{_isolated_env()['PATH']}",
        "STUB_CALLS": str(repo.parent / f"{repo.name}-calls"),
    }
    return subprocess.run(
        ["bash", f"checks/{script}", *args],
        cwd=repo,
        env=environment,
        capture_output=True,
        text=True,
        timeout=120,
        check=False,
    )


def _calls(repo: Path) -> list[str]:
    log = repo.parent / f"{repo.name}-calls"
    return log.read_text().splitlines() if log.exists() else []


def _uv_run_prefix() -> str:
    if any(os.environ.get(flag) == "1" for flag in ("UV_OFFLINE", "CI_GATE_OFFLINE")):
        return "uv run --offline --no-sync"
    return "uv run"


def _make_gate_repo(root: Path) -> Path:
    (root / "checks").mkdir(parents=True)
    for script in ("run.sh", "static_gates.sh", "tier_runners.sh", "fix.sh"):
        shutil.copy(_CHECKS / script, root / "checks")
    stubs = root.parent / f"{root.name}-bin"
    stubs.mkdir()
    for tool in ("uv", "bun"):
        stub = stubs / tool
        stub.write_text(_STUB)
        stub.chmod(stub.stat().st_mode | stat.S_IXUSR)
    (root / "module.py").write_text("x=1\n")
    _git(root, "init", "-q")
    _git(root, "config", "user.email", "test@example.com")
    _git(root, "config", "user.name", "test")
    _git(root, "add", "-A")
    _git(root, "commit", "-qm", "init")
    return root


@pytest.fixture
def gate_repo(tmp_path: Path) -> Path:
    return _make_gate_repo(tmp_path / "repo")


def test_git_hook_environment_does_not_leak_into_temp_repos(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    host = tmp_path / "host"
    host.mkdir()
    (host / "tracked.txt").write_text("host\n")
    _git(host, "init", "-q")
    _git(host, "config", "user.email", "host@example.com")
    _git(host, "config", "user.name", "host")
    _git(host, "add", "-A")
    _git(host, "commit", "-qm", "host")
    head_before = _git(host, "rev-parse", "HEAD")
    monkeypatch.setenv("GIT_DIR", str(host / ".git"))
    monkeypatch.setenv("GIT_INDEX_FILE", str(host / ".git/index"))
    monkeypatch.setenv("GIT_WORK_TREE", str(host))

    repo = _make_gate_repo(tmp_path / "scratch")
    result = _run(repo, "run.sh", "check", "ruff_format", "module.py")

    assert result.returncode == 0, result.stderr
    assert _calls(repo) == [f"{_uv_run_prefix()} ruff format --check --no-cache module.py"]
    assert _git(host, "rev-parse", "HEAD") == head_before
    assert _git(host, "ls-files") == "tracked.txt\n"
    assert _git(host, "config", "user.email") == "host@example.com\n"
    assert _git(repo, "rev-parse", "--show-toplevel").strip() == str(repo.resolve())


@pytest.mark.parametrize("flag", ["--fix", "--stage"])
def test_the_gate_entrypoint_rejects_the_removed_fix_and_stage_flags(
    gate_repo: Path, flag: str
) -> None:
    result = _run(gate_repo, "run.sh", flag)

    assert result.returncode == 2
    assert "Usage:" in result.stderr
    assert _calls(gate_repo) == []
    assert _git(gate_repo, "status", "--porcelain") == ""


def test_a_named_check_only_reports_and_leaves_the_tree_unchanged(gate_repo: Path) -> None:
    result = _run(gate_repo, "run.sh", "check", "ruff", "module.py")

    assert result.returncode == 0, result.stderr
    assert _calls(gate_repo) == [f"{_uv_run_prefix()} ruff check --no-fix --no-cache module.py"]
    assert _git(gate_repo, "status", "--porcelain") == ""


def test_the_fix_script_is_the_only_route_that_rewrites_files(gate_repo: Path) -> None:
    result = _run(gate_repo, "fix.sh")

    assert result.returncode == 0, result.stderr
    assert _calls(gate_repo) == [
        "uv run python -m checks.python_scope",
        "uv run ruff format --force-exclude module.py",
        "uv run ruff check --fix --force-exclude module.py",
        "bun run --cwd dashboard format",
    ]


def test_the_fix_script_formats_tracked_typescript_outside_the_dashboard(gate_repo: Path) -> None:
    (gate_repo / "checks" / "lister.ts").write_text("export const a=1\n")
    _git(gate_repo, "add", "checks/lister.ts")

    result = _run(gate_repo, "fix.sh")

    assert result.returncode == 0, result.stderr
    assert (
        _calls(gate_repo)[-1] == "bun dashboard/node_modules/.bin/prettier --write checks/lister.ts"
    )


def test_edit_tier_allows_unstaged_edits_and_runs_static_and_t1(gate_repo: Path) -> None:
    (gate_repo / "dashboard" / "node_modules").mkdir(parents=True)
    lock = gate_repo / "dashboard" / "bun.lock"
    lock.write_text("{}\n")
    (gate_repo / "notes.md").write_text("# Notes\n")
    (gate_repo / "app.ts").write_text("export const x = 1;\n")
    _git(gate_repo, "add", "dashboard/bun.lock", "notes.md", "app.ts")
    _git(gate_repo, "commit", "-qm", "add fixture files")
    digest = f"{hashlib.sha256(lock.read_bytes()).hexdigest()}  -\n"
    (gate_repo / "dashboard" / "node_modules" / ".bun-lock.sha256").write_text(digest)
    (gate_repo / "module.py").write_text("x=2\n")

    result = _run(gate_repo, "run.sh", "--tier", "edit")

    assert result.returncode == 0, result.stderr
    calls = _calls(gate_repo)
    assert any("checks.budget 120 T1" in call for call in calls), calls
    assert not any("pytest" in call and "boundary" in call for call in calls), calls


def test_budget_sigterm_reaps_worker_and_kills_remaining_group() -> None:
    worker = (
        "import subprocess, sys; subprocess.run([sys.executable, '-c', sys.argv[1]], check=True)"
    )
    descendant = (
        "import os, signal; signal.signal(signal.SIGTERM, signal.SIG_IGN); "
        "print(os.getppid(), flush=True); signal.pause()"
    )
    command = [
        sys.executable,
        "-m",
        "checks.budget",
        "30",
        "test",
        sys.executable,
        "-c",
        worker,
        descendant,
    ]
    with subprocess.Popen(command, cwd=_CHECKS.parent, stdout=subprocess.PIPE) as budget:
        assert budget.stdout is not None
        worker_pid = None
        try:
            ready, _, _ = select.select([budget.stdout], [], [], 5)
            assert ready, "worker group did not start"
            worker_pid = int(budget.stdout.readline())
            budget.terminate()
            # The inherited pipe stays open while any member of the group survives.
            budget.communicate(timeout=5)
            assert budget.returncode == 143
            with pytest.raises(ProcessLookupError):
                os.kill(worker_pid, 0)
        finally:
            if worker_pid is not None:
                with suppress(ProcessLookupError):
                    os.killpg(worker_pid, signal.SIGKILL)
            if budget.poll() is None:
                budget.kill()
