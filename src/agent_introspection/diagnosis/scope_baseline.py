"""AE-18 repository baseline snapshot and gate changepoint timeline extraction."""

from __future__ import annotations

import re
from collections.abc import Sequence
from dataclasses import dataclass
from pathlib import Path, PurePosixPath
from typing import Any, Final

from agent_introspection.diagnosis import extract_bridges
from agent_introspection.diagnosis.git_extract import _run_git

_COMMIT_MARKER: Final = "@@AE18_COMMIT@@"

GATE_NAMES: Final[tuple[str, ...]] = (
    "agent_rails",
    "agents_md",
    "ci",
    "gate_script",
    "linter_typecheck",
    "pre_commit",
    "skills",
    "tests",
)

_LANGUAGE_BY_SUFFIX: Final[dict[str, str]] = {
    ".py": "python",
    ".ts": "typescript",
    ".tsx": "typescript",
    ".mts": "typescript",
    ".cts": "typescript",
    ".js": "javascript",
    ".jsx": "javascript",
    ".mjs": "javascript",
    ".cjs": "javascript",
    ".go": "go",
    ".sh": "shell",
    ".bash": "shell",
    ".sql": "sql",
    ".md": "markdown",
    ".markdown": "markdown",
}

_PRE_COMMIT_EXACT: Final[frozenset[str]] = frozenset({
    ".pre-commit-config.yaml",
    ".pre-commit-config.yml",
    "checks/install.sh",
})
_GATE_SCRIPT_EXACT: Final[frozenset[str]] = frozenset({
    "Makefile",
    "justfile",
    "Justfile",
    "scripts/run-ci-quality-gates.sh",
})
_CI_EXACT: Final[frozenset[str]] = frozenset({
    ".gitlab-ci.yml",
    ".circleci/config.yml",
    "azure-pipelines.yml",
    ".buildkite/pipeline.yml",
})
_LINTER_TYPECHECK_NAMES: Final[frozenset[str]] = frozenset({
    "pyproject.toml",
    "ruff.toml",
    ".ruff.toml",
    "mypy.ini",
    ".mypy.ini",
    "pyrightconfig.json",
    ".flake8",
    ".pylintrc",
    "oxlint.config.ts",
    ".oxlintrc.json",
    "tsconfig.json",
    "biome.json",
    ".golangci.yml",
    ".golangci.yaml",
})
_TEST_DIR_NAMES: Final[frozenset[str]] = frozenset({"tests", "test", "__tests__", "spec"})
_TEST_FILE_RE: Final = re.compile(
    r"(^test_.*\.py$|_test\.(?:py|go)$|\.(?:test|spec)\.[jt]sx?$|\.deferred\.ts$)"
)
_ESLINT_NAME_RE: Final = re.compile(r"^(?:eslint\.config\..+|\.eslintrc(?:\..+)?)$")
_AGENT_RAILS_ROOT_RE: Final = re.compile(r"^\.agent-?rails(?:\.[^/]+)?$")
_GATE_SCRIPT_RE: Final = re.compile(r"^scripts/.*(?:gate|check).*\.sh$")


@dataclass(frozen=True)
class RepoBaselineSnapshot:
    project_bucket: str
    commit_sha: str
    commit_ts: str
    languages: dict[str, int]
    gates: dict[str, bool]
    governance_files: dict[str, int]
    total_governance_bytes: int

    def to_dict(self) -> dict[str, Any]:
        return {
            "project_bucket": self.project_bucket,
            "commit_sha": self.commit_sha,
            "commit_ts": self.commit_ts,
            "languages": dict(sorted(self.languages.items())),
            "gates": dict(sorted(self.gates.items())),
            "governance_files": dict(sorted(self.governance_files.items())),
            "total_governance_bytes": self.total_governance_bytes,
        }


@dataclass(frozen=True)
class GateChangepoint:
    commit_sha: str
    commit_ts: str
    subject: str
    paths: tuple[str, ...]
    categories: tuple[str, ...]

    def to_dict(self) -> dict[str, Any]:
        return {
            "commit_sha": self.commit_sha,
            "commit_ts": self.commit_ts,
            "subject": self.subject,
            "paths": list(self.paths),
            "categories": list(self.categories),
        }


@dataclass(frozen=True)
class _CommitRecord:
    commit_sha: str
    commit_ts: str
    subject: str
    paths: tuple[str, ...]


def parse_ls_tree_lines(output: str) -> tuple[tuple[str, int], ...]:
    entries: list[tuple[str, int]] = []
    for line in output.splitlines():
        if "\t" not in line:
            continue
        meta, rel_path = line.split("\t", 1)
        parts = meta.split()
        if len(parts) < 4 or parts[1] != "blob" or parts[3] == "-":
            continue
        try:
            size = int(parts[3])
        except ValueError:
            continue
        entries.append((rel_path, size))
    return tuple(entries)


def _is_pre_commit_path(rel_path: str) -> bool:
    return (
        rel_path in _PRE_COMMIT_EXACT
        or rel_path.startswith(".husky/")
        or rel_path.startswith(".githooks/")
    )


def _is_gate_script_path(rel_path: str) -> bool:
    return (
        rel_path in _GATE_SCRIPT_EXACT
        or rel_path.startswith("checks/")
        or bool(_GATE_SCRIPT_RE.match(rel_path))
    )


def _is_ci_path(rel_path: str) -> bool:
    return rel_path in _CI_EXACT or (
        rel_path.startswith(".github/workflows/") and rel_path.endswith((".yml", ".yaml"))
    )


def _is_linter_typecheck_path(name: str) -> bool:
    return name in _LINTER_TYPECHECK_NAMES or bool(_ESLINT_NAME_RE.match(name))


def _is_agent_rails_path(rel_path: str, first_part: str) -> bool:
    return rel_path.startswith((".agentrails/", ".agent-rails/")) or bool(
        _AGENT_RAILS_ROOT_RE.match(first_part)
    )


def _is_skills_path(rel_path: str, name: str) -> bool:
    return rel_path.startswith((".agents/skills/", ".claude/skills/")) or name == "SKILL.md"


def _is_test_path(parts: tuple[str, ...], name: str) -> bool:
    return any(part in _TEST_DIR_NAMES for part in parts[:-1]) or bool(_TEST_FILE_RE.search(name))


def _is_governance_path(rel_path: str, first_part: str, name: str) -> bool:
    return (
        name in {"AGENTS.md", "CLAUDE.md", "SKILL.md"}
        or rel_path.startswith((".agents/skills/", ".claude/skills/"))
        or _is_agent_rails_path(rel_path, first_part)
    )


def classify_changepoint_path(path: str) -> tuple[str, ...]:
    rel_path = path.strip()
    while rel_path.startswith("./"):
        rel_path = rel_path.removeprefix("./")
    rel_path = rel_path.lstrip("/")
    if not rel_path:
        return ()
    posix = PurePosixPath(rel_path)
    name = posix.name
    first_part = posix.parts[0]
    categories: list[str] = []
    if _is_ci_path(rel_path):
        categories.append("ci")
    if _is_pre_commit_path(rel_path):
        categories.append("pre_commit")
    if _is_gate_script_path(rel_path):
        categories.append("gate_script")
    if name in {"AGENTS.md", "CLAUDE.md"}:
        categories.append("agents_md")
    if _is_skills_path(rel_path, name):
        categories.append("skills")
    if _is_agent_rails_path(rel_path, first_part):
        categories.append("agent_rails")
    if _is_linter_typecheck_path(name):
        categories.append("linter_typecheck")
    return tuple(sorted(set(categories)))


def _update_gates_for_path(gates: dict[str, bool], rel_path: str) -> None:
    posix = PurePosixPath(rel_path)
    name = posix.name
    parts = posix.parts
    for category in classify_changepoint_path(rel_path):
        gates[category] = True
    if _is_test_path(parts, name):
        gates["tests"] = True


def build_baseline_snapshot(
    project_bucket: str,
    commit_sha: str,
    commit_ts: str,
    entries: Sequence[tuple[str, int]],
) -> RepoBaselineSnapshot:
    languages: dict[str, int] = {}
    gates: dict[str, bool] = dict.fromkeys(GATE_NAMES, False)
    governance_files: dict[str, int] = {}
    for rel_path, size in entries:
        posix = PurePosixPath(rel_path)
        name = posix.name
        first_part = posix.parts[0] if posix.parts else ""
        language = _LANGUAGE_BY_SUFFIX.get(posix.suffix.lower())
        if language is not None:
            languages[language] = languages.get(language, 0) + 1
        _update_gates_for_path(gates, rel_path)
        if _is_governance_path(rel_path, first_part, name):
            governance_files[rel_path] = size
    sorted_gov = dict(sorted(governance_files.items()))
    return RepoBaselineSnapshot(
        project_bucket=project_bucket,
        commit_sha=commit_sha,
        commit_ts=commit_ts,
        languages=dict(sorted(languages.items())),
        gates=gates,
        governance_files=sorted_gov,
        total_governance_bytes=sum(sorted_gov.values()),
    )


def _resolve_commit_meta(repo_path: Path, commit_sha: str, commit_ts: str) -> tuple[str, str]:
    if commit_sha != "HEAD" and commit_ts:
        return (commit_sha, commit_ts)
    result = _run_git(repo_path, ["show", "-s", "--format=%H\t%cI", commit_sha])
    if result.returncode != 0:
        raise RuntimeError(f"git show failed for {repo_path}@{commit_sha}: {result.stderr.strip()}")
    line = result.stdout.strip().splitlines()[0]
    resolved_sha, _, resolved_ts = line.partition("\t")
    return (resolved_sha, commit_ts or resolved_ts)


def extract_ae18_baseline(
    repo_path: Path,
    commit_sha: str = "HEAD",
    *,
    commit_ts: str = "",
    project_bucket: str = "",
) -> RepoBaselineSnapshot:
    resolved_sha, resolved_ts = _resolve_commit_meta(repo_path, commit_sha, commit_ts)
    result = _run_git(repo_path, ["ls-tree", "-r", "-l", resolved_sha])
    if result.returncode != 0:
        raise RuntimeError(
            f"git ls-tree failed for {repo_path}@{resolved_sha}: {result.stderr.strip()}"
        )
    bucket = project_bucket or repo_path.resolve().name
    entries = parse_ls_tree_lines(result.stdout)
    return build_baseline_snapshot(bucket, resolved_sha, resolved_ts, entries)


def _parse_git_log_records(output: str) -> tuple[_CommitRecord, ...]:
    records: list[_CommitRecord] = []
    current_meta: tuple[str, str, str] | None = None
    current_paths: list[str] = []
    for raw_line in output.splitlines():
        if raw_line.startswith(_COMMIT_MARKER):
            if current_meta is not None:
                records.append(
                    _CommitRecord(
                        commit_sha=current_meta[0],
                        commit_ts=current_meta[1],
                        subject=current_meta[2],
                        paths=tuple(sorted(set(current_paths))),
                    )
                )
            payload = raw_line.removeprefix(_COMMIT_MARKER)
            parts = payload.split("\t", 2)
            sha = parts[0]
            ts = parts[1] if len(parts) > 1 else ""
            subject = parts[2] if len(parts) > 2 else ""
            current_meta = (sha, ts, subject)
            current_paths = []
        elif current_meta is not None and raw_line.strip():
            current_paths.append(raw_line.strip())
    if current_meta is not None:
        records.append(
            _CommitRecord(
                commit_sha=current_meta[0],
                commit_ts=current_meta[1],
                subject=current_meta[2],
                paths=tuple(sorted(set(current_paths))),
            )
        )
    return tuple(records)


def _sample_checkpoints(
    records: Sequence[_CommitRecord], max_checkpoints: int
) -> tuple[_CommitRecord, ...]:
    if max_checkpoints <= 0 or not records:
        return ()
    if len(records) <= max_checkpoints:
        return tuple(records)
    if max_checkpoints == 1:
        return (records[-1],)
    by_day: dict[str, _CommitRecord] = {}
    for record in records:
        day_key = record.commit_ts[:10] if len(record.commit_ts) >= 10 else record.commit_sha
        by_day[day_key] = record
    daily = list(by_day.values())
    if len(daily) <= max_checkpoints:
        return tuple(daily)
    last_index = len(daily) - 1
    indices = sorted({
        round(step * last_index / (max_checkpoints - 1)) for step in range(max_checkpoints)
    })
    return tuple(daily[index] for index in indices)


def _extract_changepoints(records: Sequence[_CommitRecord]) -> tuple[GateChangepoint, ...]:
    changepoints: list[GateChangepoint] = []
    for record in records:
        matched_paths: list[str] = []
        categories: set[str] = set()
        for path in record.paths:
            path_categories = classify_changepoint_path(path)
            if path_categories:
                matched_paths.append(path)
                categories.update(path_categories)
        if matched_paths:
            changepoints.append(
                GateChangepoint(
                    commit_sha=record.commit_sha,
                    commit_ts=record.commit_ts,
                    subject=record.subject,
                    paths=tuple(sorted(set(matched_paths))),
                    categories=tuple(sorted(categories)),
                )
            )
    return tuple(changepoints)


def _baseline_before(repo_path: Path, until: str | None) -> tuple[_CommitRecord, ...]:
    args = ["log", "-1", "--first-parent", "--format=%H%x09%cI"]
    if until:
        canon_until = extract_bridges.canonicalize_iso_bound(
            until, end_of_day=True, field_name="until"
        )
        args.append(f"--until={canon_until}")
    result = _run_git(repo_path, args)
    sha, _, ts = result.stdout.strip().partition("\t")
    if result.returncode != 0 or not sha:
        return ()
    return (_CommitRecord(commit_sha=sha, commit_ts=ts, subject="", paths=()),)


def extract_ae18_timeline(
    repo_path: Path,
    *,
    since: str | None = None,
    until: str | None = None,
    max_checkpoints: int = 30,
    project_bucket: str = "",
) -> tuple[tuple[RepoBaselineSnapshot, ...], tuple[GateChangepoint, ...]]:
    canon_since, canon_until = extract_bridges.resolve_time_bounds(since or None, until or None)
    args = [
        "log",
        "--first-parent",
        "-m",
        "--reverse",
        "--name-only",
        f"--format={_COMMIT_MARKER}%H%x09%cI%x09%s",
    ]
    if canon_since:
        args.append(f"--since={canon_since}")
    if canon_until:
        args.append(f"--until={canon_until}")
    result = _run_git(repo_path, args)
    if result.returncode != 0:
        if "does not have any commits yet" in result.stderr:
            return ((), ())
        raise RuntimeError(f"git log failed for {repo_path}: {result.stderr.strip()}")
    records = _parse_git_log_records(result.stdout)
    bucket = project_bucket or repo_path.resolve().name
    checkpoints = (
        _sample_checkpoints(records, max_checkpoints)
        if records
        else _baseline_before(repo_path, canon_until)
    )
    snapshots = tuple(
        extract_ae18_baseline(
            repo_path,
            record.commit_sha,
            commit_ts=record.commit_ts,
            project_bucket=bucket,
        )
        for record in checkpoints
    )
    return (snapshots, _extract_changepoints(records))
