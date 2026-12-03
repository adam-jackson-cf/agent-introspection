from __future__ import annotations

import subprocess
from collections.abc import Sequence
from pathlib import Path

GIT_TIMEOUT_SECONDS = 60


class GitError(RuntimeError):
    pass


def _ls_files(root: Path, args: Sequence[str]) -> list[str]:
    completed = subprocess.run(
        ["git", "ls-files", "-z", *args],
        cwd=root,
        check=False,
        capture_output=True,
        timeout=GIT_TIMEOUT_SECONDS,
    )
    if completed.returncode != 0:
        message = completed.stderr.decode("utf-8", "replace").strip()
        raise GitError(f"git ls-files failed: {message}")
    return [item for item in completed.stdout.decode("utf-8").split("\0") if item]


def index_paths(root: Path, pathspecs: Sequence[str]) -> list[str]:
    return _ls_files(root, ["--", *pathspecs])


def listed_paths(root: Path, pathspecs: Sequence[str]) -> list[str]:
    args = ["--cached", "--others", "--exclude-standard", "--", *pathspecs]
    return sorted(set(_ls_files(root, args)))
