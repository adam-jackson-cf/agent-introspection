from __future__ import annotations

import shutil
import sys
from pathlib import Path

from gates.git import GitError, git_text
from gates.test_evidence.machine_probe import machine_id

MACHINE_TOKEN = "@machine@"
IDENTITY = ("-c", "user.name=scenario", "-c", "user.email=scenario@localhost")


def _git(repo: Path, *args: str) -> str:
    return git_text(repo, [*IDENTITY, *args], scratch=True).strip()


def _place(tree: Path, repo: Path) -> None:
    for entry in list(repo.iterdir()):
        if entry.name == ".git":
            continue
        if entry.is_dir() and not entry.is_symlink():
            shutil.rmtree(entry)
        else:
            entry.unlink()
    shutil.copytree(tree, repo, dirs_exist_ok=True, symlinks=True)
    token_files = (
        path
        for path in repo.rglob("*")
        if path.is_file() and not path.is_symlink() and ".git" not in path.parts
    )
    machine = ""
    for path in token_files:
        text = path.read_text(encoding="utf-8")
        if MACHINE_TOKEN in text:
            machine = machine or machine_id()
            path.write_text(text.replace(MACHINE_TOKEN, machine), encoding="utf-8")


def _commit(repo: Path, message: str, parent: str | None = None) -> str:
    _git(repo, "add", "-A")
    tree = _git(repo, "write-tree")
    parents = ["-p", parent] if parent else []
    commit = _git(repo, "commit-tree", tree, *parents, "-m", message)
    _git(repo, "update-ref", "HEAD", commit)
    return commit


def _base_repo(fixture: Path, repo: Path) -> str:
    repo.mkdir(parents=True)
    _git(repo, "init", "-q", "-b", "main")
    base_tree = fixture / "base"
    if base_tree.is_dir():
        _place(base_tree, repo)
    return _commit(repo, "scenario base")


def committed(fixture: Path, repo: Path) -> str:
    if not (fixture / "head").is_dir() or not (fixture / "argv").is_file():
        raise GitError(f"{fixture} needs a head/ tree and an argv file")
    base = _base_repo(fixture, repo)
    _place(fixture / "head", repo)
    _commit(repo, "scenario head", base)
    return base


def staged(fixture: Path, repo: Path) -> Path:
    if not (fixture / "base").is_dir() or not (fixture / "head").is_dir():
        raise GitError(f"scenario {fixture} needs base/ and head/ directories")
    _base_repo(fixture, repo)
    _place(fixture / "head", repo)
    _git(repo, "add", "-A")
    return repo


def main(argv: list[str]) -> int:
    if len(argv) != 2:
        print("usage: python -m gates.proof.scenario_repo FIXTURE DEST", file=sys.stderr)
        return 2
    try:
        print(committed(Path(argv[0]), Path(argv[1])))
    except (OSError, GitError) as error:
        print(f"gates.proof.scenario_repo: {error}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main(sys.argv[1:]))
