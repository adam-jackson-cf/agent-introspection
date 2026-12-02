from __future__ import annotations

import sys
from pathlib import Path

from gates.git import index_paths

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
_EXCLUDED_AT_ROOT = (".build/", "build/", "dist/", "tests/fixtures/")
_MAINTAINED_ROOTS = ("gates/", "scripts/", "src/", "tests/")


def _is_bundled_exclusion(normalized: str) -> bool:
    folders = normalized.split("/")[:-1]
    return normalized.startswith(_EXCLUDED_AT_ROOT) or not _EXCLUDED_AT_ANY_DEPTH.isdisjoint(
        folders
    )


def is_excluded_python_path(path: str) -> bool:
    normalized = path.removeprefix("./")
    return _is_bundled_exclusion(normalized)


def is_maintained_python_path(path: str) -> bool:
    normalized = path.removeprefix("./")
    if not normalized.endswith(".py") or is_excluded_python_path(normalized):
        return False
    return normalized.startswith(_MAINTAINED_ROOTS) or (
        normalized.startswith(".agents/skills/") and "/scripts/" in normalized
    )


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
            f"the maintained or excluded roots in {__file__}:\n{formatted_paths}"
        )
    return [path for path in paths if is_maintained_python_path(path)]


def main() -> int:
    try:
        paths = tracked_python_files()
        sys.stdout.buffer.write(b"".join(path.encode("utf-8") + b"\0" for path in paths))
        return 0
    except (OSError, RuntimeError) as error:
        print(error, file=sys.stderr)
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
