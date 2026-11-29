from __future__ import annotations

import argparse
import subprocess
from collections.abc import Iterable, Sequence
from dataclasses import dataclass
from pathlib import Path

from gates.process import isolated_environment
from gates.proof.settings import base_ref

GIT_TIMEOUT_SECONDS = 60
EMPTY_TREE = "4b825dc642cb6eb9a060e54bf8d69288fbee4904"
STAGED = "--staged"
MERGE_BASE = "--merge-base"


class GitError(RuntimeError):
    pass


@dataclass(frozen=True)
class DiffBase:
    commit: str
    staged: bool


@dataclass(frozen=True)
class Change:
    status: str
    path: str
    old_path: str | None


def _git(
    root: Path, args: Sequence[str], *, scratch: bool = False
) -> subprocess.CompletedProcess[bytes]:
    return subprocess.run(
        ["git", "-c", "core.quotePath=false", *args],
        cwd=root,
        env=isolated_environment() if scratch else None,
        check=False,
        capture_output=True,
        timeout=GIT_TIMEOUT_SECONDS,
    )


def git_text(root: Path, args: Sequence[str], *, scratch: bool = False) -> str:
    completed = _git(root, args, scratch=scratch)
    if completed.returncode != 0:
        message = completed.stderr.decode("utf-8", "replace").strip()
        raise GitError(f"git {' '.join(args)} failed: {message}")
    return completed.stdout.decode("utf-8")


def _split(output: str) -> list[str]:
    return [item for item in output.split("\0") if item]


def repo_root(start: Path) -> Path:
    return Path(git_text(start, ["rev-parse", "--show-toplevel"]).strip())


def resolve(root: Path, ref: str) -> str:
    return git_text(root, ["rev-parse", "--verify", f"{ref}^{{commit}}"]).strip()


def head_commit(root: Path) -> str | None:
    completed = _git(root, ["rev-parse", "--verify", "--quiet", "HEAD^{commit}"])
    return completed.stdout.decode("utf-8").strip() if completed.returncode == 0 else None


def merge_base(root: Path, ref: str) -> str:
    return git_text(root, ["merge-base", ref, "HEAD"]).strip()


def index_paths(root: Path, pathspecs: Sequence[str] = ()) -> list[str]:
    return _split(git_text(root, ["ls-files", "-z", "--", *pathspecs]))


def untracked_paths(root: Path) -> list[str]:
    return _split(git_text(root, ["ls-files", "-z", "--others", "--exclude-standard"]))


def listed_paths(root: Path, pathspecs: Sequence[str]) -> list[str]:
    args = ["ls-files", "-z", "--cached", "--others", "--exclude-standard", "--", *pathspecs]
    return sorted(set(_split(git_text(root, args))))


def tracked_files(root: Path, patterns: Iterable[str]) -> list[str]:
    pathspecs = [f":(glob){pattern}" for pattern in patterns]
    if not pathspecs:
        return []
    return [name for name in listed_paths(root, pathspecs) if (root / name).is_file()]


def tree_paths(root: Path, revision: str | None) -> list[str]:
    if revision is None:
        return []
    return _split(git_text(root, ["ls-tree", "-r", "-z", "--name-only", revision]))


def file_at(root: Path, ref: str, path: str) -> str | None:
    completed = _git(root, ["show", f"{ref}:{path}"])
    return completed.stdout.decode("utf-8") if completed.returncode == 0 else None


def _cached(staged: bool) -> list[str]:
    return ["--cached"] if staged else []


def _parse_changes(text: str) -> list[Change]:
    items = _split(text)
    changes: list[Change] = []
    index = 0
    while index < len(items):
        status = items[index]
        if status[0] in "RC":
            changes.append(Change(status[0], items[index + 2], items[index + 1]))
            index += 3
        else:
            changes.append(Change(status[0], items[index + 1], None))
            index += 2
    return changes


def diff_changes(root: Path, revisions: Sequence[str], filters: str = "") -> list[Change]:
    selected = [f"--diff-filter={filters}"] if filters else []
    args = ["diff", "-z", "-M", "--name-status", *selected, *revisions, "--"]
    return _parse_changes(git_text(root, args))


def changes_since(root: Path, base: str, *, staged: bool = False) -> list[Change]:
    return diff_changes(root, [*_cached(staged), base])


def staged_changes(root: Path, filters: str = "") -> list[Change]:
    return diff_changes(root, ["--cached", head_commit(root) or EMPTY_TREE], filters)


def added_lines(
    root: Path, base: str, paths: list[str], *, staged: bool = False
) -> dict[str, list[tuple[int, str]]]:
    if not paths:
        return {}
    diff = git_text(
        root, ["diff", *_cached(staged), "-U0", "--no-color", "--no-ext-diff", base, "--", *paths]
    )
    found: dict[str, list[tuple[int, str]]] = {}
    current = ""
    line = 0
    for text in diff.splitlines():
        if text.startswith("+++ "):
            current = text[6:] if text.startswith("+++ b/") else ""
        elif text.startswith("@@"):
            line = int(text.split("+", 1)[1].split(" ", 1)[0].split(",", 1)[0])
        elif text.startswith("+") and current:
            found.setdefault(current, []).append((line, text[1:]))
            line += 1
    return found


def add_base_arguments(parser: argparse.ArgumentParser, *, required: bool) -> None:
    group = parser.add_mutually_exclusive_group(required=required)
    group.add_argument("--base", help="judge the worktree against this ref")
    group.add_argument("--staged", action="store_true", help="judge the staged changes")
    group.add_argument(
        "--merge-base",
        action="store_true",
        help="judge HEAD against its merge base with proofs.toml [scope] base_ref",
    )


def event_base(root: Path, event: str) -> DiffBase:
    if event == STAGED:
        return DiffBase(resolve(root, "HEAD"), staged=True)
    if event == MERGE_BASE:
        return DiffBase(merge_base(root, base_ref(root)), staged=False)
    raise GitError(f"unknown event {event}; use {STAGED} or {MERGE_BASE}")


def diff_base(root: Path, arguments: argparse.Namespace) -> DiffBase | None:
    if arguments.staged:
        return event_base(root, STAGED)
    if arguments.merge_base:
        return event_base(root, MERGE_BASE)
    if arguments.base is None:
        return None
    return DiffBase(resolve(root, arguments.base), staged=False)


def required_diff_base(root: Path, arguments: argparse.Namespace) -> DiffBase:
    base = diff_base(root, arguments)
    if base is None:
        raise GitError("no diff base; pass --base, --staged or --merge-base")
    return base


def changed_paths(root: Path, event: str, filters: str) -> list[str]:
    base = event_base(root, event)
    revisions = [*_cached(base.staged), base.commit]
    return sorted(change.path for change in diff_changes(root, revisions, filters))


def base_text(root: Path, event: str, path: str) -> str | None:
    return file_at(root, event_base(root, event).commit, path)


def head_files(root: Path, base: DiffBase | None) -> list[str]:
    files = index_paths(root)
    if base is not None and base.staged:
        return files
    return [path for path in files if (root / path).is_file()]


def head_text(root: Path, base: DiffBase | None, path: str) -> str | None:
    if base is not None and base.staged:
        return file_at(root, "", path)
    target = root / path
    return target.read_text(encoding="utf-8") if target.is_file() else None
