from __future__ import annotations

import sys
from collections.abc import Sequence
from dataclasses import dataclass
from pathlib import Path

from gates.git import index_paths, listed_paths
from gates.proof.settings import PROOFS_FILE, SettingsError
from gates.python_quality.settings import TABLE, python_quality

_EXCLUDED_AT_ANY_DEPTH = frozenset({
    ".git",
    ".mypy_cache",
    ".pytest_cache",
    ".ruff_cache",
    ".tox",
    ".venv",
    "__pycache__",
    "node_modules",
    "venv",
})
_EXCLUDED_AT_ROOT = (".build/", "build/", "dist/")
FIXTURE_ROOT_NAME = "repo"


@dataclass(frozen=True)
class SourceFile:
    path: Path
    relpath: str
    root: Path


def path_matches_prefix(relpath: str, prefix: str) -> bool:
    normalized_prefix = prefix.rstrip("/")
    return relpath == normalized_prefix or relpath.startswith(f"{normalized_prefix}/")


def _is_bundled_exclusion(normalized: str) -> bool:
    folders = normalized.split("/")[:-1]
    return normalized.startswith(_EXCLUDED_AT_ROOT) or not _EXCLUDED_AT_ANY_DEPTH.isdisjoint(
        folders
    )


def is_excluded_python_path(path: str) -> bool:
    normalized = path.removeprefix("./")
    if _is_bundled_exclusion(normalized):
        return True
    return any(
        path_matches_prefix(normalized, excluded) for excluded in python_quality().excluded_paths
    )


def is_skill_path(path: str) -> bool:
    return any(path_matches_prefix(path, root) for root in python_quality().skill_roots)


def is_maintained_python_path(path: str) -> bool:
    normalized = path.removeprefix("./")
    if not normalized.endswith(".py") or is_excluded_python_path(normalized):
        return False
    if is_skill_path(normalized):
        return "/scripts/" in normalized
    return any(path_matches_prefix(normalized, root) for root in python_quality().maintained_roots)


def candidate_python_relpaths(repo_root: Path) -> list[str]:
    return [
        relpath
        for relpath in listed_paths(repo_root, ["*.py"])
        if (repo_root / relpath).is_file() and not is_excluded_python_path(relpath)
    ]


def fixture_location(raw_path: str, root_name: str = FIXTURE_ROOT_NAME) -> tuple[Path, str]:
    path = Path(raw_path).resolve()
    indexes = [index for index, part in enumerate(path.parts[:-1]) if part == root_name]
    if not indexes:
        raise SystemExit(
            f"{raw_path}: fixture path has no '{root_name}' directory; "
            f"put the fixture files below a directory named '{root_name}'"
        )
    root = Path(*path.parts[: indexes[-1] + 1])
    return root, path.relative_to(root).as_posix()


def _is_fixture_target(repo_root: Path, target: Path) -> bool:
    if not target.is_relative_to(repo_root):
        return True
    return is_excluded_python_path(f"{target.relative_to(repo_root).as_posix()}/")


def _fixture_sources(target: Path) -> list[SourceFile]:
    files = [target] if target.is_file() else sorted(target.rglob("*.py"))
    sources: list[SourceFile] = []
    for path in files:
        if path.suffix != ".py" or path.is_symlink():
            continue
        root, relpath = fixture_location(str(path))
        if not _is_bundled_exclusion(relpath):
            sources.append(SourceFile(path.resolve(), relpath, root))
    return sources


def select_sources(repo_root: Path, raw_paths: Sequence[str]) -> tuple[list[SourceFile], list[str]]:
    candidates = [
        SourceFile((repo_root / relpath).resolve(), relpath, repo_root)
        for relpath in candidate_python_relpaths(repo_root)
    ]
    if not raw_paths:
        return candidates, []
    sources: dict[Path, SourceFile] = {}
    unmatched: list[str] = []
    for raw_path in raw_paths:
        target = (repo_root / raw_path).resolve()
        if _is_fixture_target(repo_root, target):
            matched = _fixture_sources(target) if target.exists() else []
        else:
            matched = [
                source
                for source in candidates
                if source.path == target or source.path.is_relative_to(target)
            ]
        if not matched:
            unmatched.append(raw_path)
        sources.update((source.path, source) for source in matched)
    return [sources[path] for path in sorted(sources)], unmatched


def report_settings_error(error: SettingsError, label: str) -> None:
    print(f"{label} {error}", file=sys.stderr)


def tracked_python_files() -> list[str]:
    paths = [path for path in sorted(index_paths(Path.cwd(), ["*.py"])) if Path(path).is_file()]
    unclassified = [
        path
        for path in paths
        if not is_excluded_python_path(path) and not is_maintained_python_path(path)
    ]
    if unclassified:
        formatted_paths = "\n".join(f"  - {path}" for path in unclassified)
        raise RuntimeError(
            "Python quality scope has unclassified tracked files; add each path's root to "
            f"[{TABLE}] maintained_roots or excluded_paths in {PROOFS_FILE}:\n{formatted_paths}"
        )
    return [path for path in paths if is_maintained_python_path(path)]


def main() -> int:
    try:
        paths = tracked_python_files()
        sys.stdout.buffer.write(b"".join(path.encode("utf-8") + b"\0" for path in paths))
        return 0
    except (OSError, RuntimeError, SettingsError) as error:
        print(error, file=sys.stderr)
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
