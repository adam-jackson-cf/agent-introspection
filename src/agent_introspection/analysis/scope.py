from __future__ import annotations

import json
import math
import re
import tomllib
from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from datetime import UTC, datetime
from pathlib import Path, PurePosixPath
from typing import Any, Final

from agent_introspection import facts, project_buckets
from agent_introspection.analysis.git_extract import _run_git

MANIFEST_VERSION: Final = 1
PRIMARY_WINDOW: Final = "recent_14d_vs_prior_42d"
SENSITIVITY_WINDOW: Final = "recent_30d_vs_prior_60d"
_COMMIT_MARKER: Final = "@@AE18_COMMIT@@"
_DB_IDENTIFIER: Final = re.compile(r"^[A-Za-z_][A-Za-z0-9_]*$")
_SKIP_SEARCH_DIRS: Final[frozenset[str]] = frozenset({
    ".git",
    ".mypy_cache",
    ".pytest_cache",
    ".ruff_cache",
    ".venv",
    "__pycache__",
    "node_modules",
})

VALID_TIERS: Final[frozenset[str]] = frozenset({"A", "A_telemetry_only", "B", "C", "excluded"})
_TIER_SORT_ORDER: Final[dict[str, int]] = {
    "A": 0,
    "A_telemetry_only": 1,
    "B": 2,
    "C": 3,
    "excluded": 4,
}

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

_EXCLUDED_CLASS_REASONS: Final[dict[str, str]] = {
    "eval_sandbox": "synthetic evaluation sandbox",
    "automated_bot": "automated or scheduled bot workload",
    "scratch_tmp": "ephemeral scratch or tmp workspace",
    "personal_chat": "non-engineering personal chat or maintenance",
    "system_memory": "automated system memory consolidation",
    "unattributed": "unattributed tasks with no repository path",
}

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
class ProjectOverride:
    bucket: str
    local_path: str | None = None
    bucket_class: str | None = None
    tier: str | None = None
    excluded_reason: str | None = None

    def to_dict(self) -> dict[str, Any]:
        return {
            "bucket": self.bucket,
            "local_path": self.local_path,
            "bucket_class": self.bucket_class,
            "tier": self.tier,
            "excluded_reason": self.excluded_reason,
        }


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
class BucketScopeEntry:
    project_bucket: str
    bucket_class: str
    tier: str
    tasks: int
    source_edit_tasks: int
    verify_calls: int
    cost_usd: float
    harnesses: tuple[str, ...]
    min_date: str
    max_date: str
    local_path: str | None
    has_vcs: bool
    excluded_reason: str | None
    latest_baseline: RepoBaselineSnapshot | None
    baseline_history: tuple[RepoBaselineSnapshot, ...]
    changepoints: tuple[GateChangepoint, ...]

    def to_dict(self) -> dict[str, Any]:
        return {
            "project_bucket": self.project_bucket,
            "bucket_class": self.bucket_class,
            "tier": self.tier,
            "tasks": self.tasks,
            "source_edit_tasks": self.source_edit_tasks,
            "verify_calls": self.verify_calls,
            "cost_usd": self.cost_usd,
            "harnesses": list(self.harnesses),
            "min_date": self.min_date,
            "max_date": self.max_date,
            "local_path": self.local_path,
            "has_vcs": self.has_vcs,
            "excluded_reason": self.excluded_reason,
            "latest_baseline": (
                self.latest_baseline.to_dict() if self.latest_baseline is not None else None
            ),
            "baseline_history": [snapshot.to_dict() for snapshot in self.baseline_history],
            "changepoints": [changepoint.to_dict() for changepoint in self.changepoints],
        }


@dataclass(frozen=True)
class StudyManifest:
    manifest_version: int
    generated_at: str
    date_range: tuple[str, str]
    primary_window: str
    sensitivity_window: str
    buckets: tuple[BucketScopeEntry, ...]

    def to_dict(self) -> dict[str, Any]:
        return {
            "manifest_version": self.manifest_version,
            "generated_at": self.generated_at,
            "date_range": list(self.date_range),
            "primary_window": self.primary_window,
            "sensitivity_window": self.sensitivity_window,
            "buckets": [bucket.to_dict() for bucket in self.buckets],
        }


@dataclass(frozen=True)
class _CommitRecord:
    commit_sha: str
    commit_ts: str
    subject: str
    paths: tuple[str, ...]


def _optional_text(entry: Mapping[str, Any], key: str, bucket: str) -> str | None:
    if key not in entry or entry[key] is None:
        return None
    value = entry[key]
    if not isinstance(value, str) or not value.strip():
        raise ValueError(f"projects override {bucket!r}: {key} must be a non-empty string")
    return value.strip()


def _parse_override_entry(bucket: str, entry: Mapping[str, Any]) -> ProjectOverride:
    name = bucket.strip()
    if not name:
        raise ValueError("projects override bucket name must be non-empty")
    local_path = _optional_text(entry, "local_path", name)
    bucket_class = _optional_text(entry, "bucket_class", name)
    tier = _optional_text(entry, "tier", name)
    excluded_reason = _optional_text(entry, "excluded_reason", name)
    if bucket_class is not None and bucket_class not in project_buckets.BUCKET_CLASSES:
        raise ValueError(f"projects override {name!r}: unknown bucket_class {bucket_class!r}")
    if tier is not None and tier not in VALID_TIERS:
        raise ValueError(f"projects override {name!r}: unknown tier {tier!r}")
    return ProjectOverride(
        bucket=name,
        local_path=local_path,
        bucket_class=bucket_class,
        tier=tier,
        excluded_reason=excluded_reason,
    )


def load_project_overrides(path: Path | None) -> dict[str, ProjectOverride]:
    if path is None or not path.exists():
        return {}
    document = tomllib.loads(path.read_text(encoding="utf-8"))
    if isinstance(document.get("projects"), dict):
        raw_items = list(document["projects"].items())
    elif isinstance(document.get("project"), list):
        raw_items = [(str(item.get("bucket", "")), item) for item in document["project"]]
    else:
        raw_items = [(k, v) for k, v in document.items() if isinstance(v, dict)]
    overrides: dict[str, ProjectOverride] = {}
    for bucket, entry in raw_items:
        if not isinstance(entry, dict):
            raise ValueError(f"projects override {bucket!r} must be a table")
        parsed = _parse_override_entry(bucket, entry)
        overrides[parsed.bucket] = parsed
    return overrides


def _has_git_marker(directory: Path) -> bool:
    return (directory / ".git").exists()


def _search_root_candidates(root: Path, bucket: str) -> list[Path]:
    root_path = root.expanduser()
    if not root_path.is_dir():
        return []
    candidates: list[Path] = []
    direct = root_path / bucket
    if direct.is_dir():
        candidates.append(direct)
    children = sorted(
        (
            child
            for child in root_path.iterdir()
            if child.is_dir() and child.name not in _SKIP_SEARCH_DIRS
        ),
        key=lambda item: item.name,
    )
    for child in children:
        nested = child / bucket
        if nested.is_dir():
            candidates.append(nested)
    return candidates


def discover_local_repo(
    bucket: str,
    search_roots: Sequence[Path],
    overrides: Mapping[str, ProjectOverride],
) -> tuple[Path | None, bool]:
    override = overrides.get(bucket)
    if override is not None and override.local_path is not None:
        explicit = Path(override.local_path).expanduser()
        if explicit.is_dir():
            return (explicit.resolve(), _has_git_marker(explicit))
        return (None, False)
    if not bucket or bucket == "unattributed" or ":" in bucket:
        return (None, False)
    first_non_vcs: Path | None = None
    for root in search_roots:
        for candidate in _search_root_candidates(root, bucket):
            if _has_git_marker(candidate):
                return (candidate.resolve(), True)
            if first_non_vcs is None:
                first_non_vcs = candidate.resolve()
    return (first_non_vcs, False)


_SIMPLE_CLASS_TIERS: Final[dict[str, str]] = {
    "config_tooling": "B",
    "docs_planning": "C",
}


def _override_tier(
    effective_class: str,
    override: ProjectOverride | None,
) -> tuple[str, str | None] | None:
    if override is None:
        return None
    if override.tier is not None:
        if override.tier == "excluded":
            reason = override.excluded_reason or _EXCLUDED_CLASS_REASONS.get(
                effective_class, "explicitly excluded by project override"
            )
            return ("excluded", reason)
        return (override.tier, None)
    if override.excluded_reason is not None:
        return ("excluded", override.excluded_reason)
    return None


def classify_tier(
    bucket: str,
    bucket_class: str,
    has_vcs: bool,
    override: ProjectOverride | None,
) -> tuple[str, str | None]:
    effective_class = (
        override.bucket_class if override is not None and override.bucket_class else bucket_class
    ) or project_buckets.bucket_class_for(bucket)
    overridden = _override_tier(effective_class, override)
    if overridden is not None:
        return overridden
    if effective_class == "code_repo":
        return ("A" if has_vcs else "A_telemetry_only", None)
    if effective_class in _SIMPLE_CLASS_TIERS:
        return (_SIMPLE_CLASS_TIERS[effective_class], None)
    return (
        "excluded",
        _EXCLUDED_CLASS_REASONS.get(effective_class, f"excluded bucket class: {effective_class}"),
    )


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
        args.append(f"--until={until}")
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
    args = [
        "log",
        "--first-parent",
        "-m",
        "--reverse",
        "--name-only",
        f"--format={_COMMIT_MARKER}%H%x09%cI%x09%s",
    ]
    if since:
        args.append(f"--since={since}")
    if until:
        args.append(f"--until={until}")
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
        else _baseline_before(repo_path, until)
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


def _validate_db(database: str) -> str:
    if not _DB_IDENTIFIER.fullmatch(database):
        raise ValueError(f"invalid database identifier: {database!r}")
    return database


def _as_int(value: Any) -> int:
    if value is None or value == "":
        return 0
    try:
        numeric = float(value)
    except (TypeError, ValueError):
        return 0
    return round(numeric) if math.isfinite(numeric) else 0


def _as_float(value: Any) -> float:
    if value is None or value == "":
        return 0.0
    try:
        numeric = float(value)
    except (TypeError, ValueError):
        return 0.0
    return round(numeric, 4) if math.isfinite(numeric) else 0.0


def _normalize_inventory_row(raw: Mapping[str, Any]) -> dict[str, Any]:
    bucket = str(raw.get("project_bucket") or "").strip() or "unattributed"
    raw_class = str(raw.get("bucket_class") or "").strip()
    bucket_class = raw_class or project_buckets.bucket_class_for(bucket)
    raw_harnesses = raw.get("harnesses")
    harnesses = (
        sorted({str(item) for item in raw_harnesses if str(item)})
        if isinstance(raw_harnesses, list)
        else []
    )
    return {
        "project_bucket": bucket,
        "bucket_class": bucket_class,
        "tasks": _as_int(raw.get("tasks")),
        "source_edit_tasks": _as_int(raw.get("source_edit_tasks")),
        "verify_calls": _as_int(raw.get("verify_calls")),
        "cost_usd": _as_float(raw.get("cost_usd")),
        "harnesses": harnesses,
        "min_date": str(raw.get("min_date") or ""),
        "max_date": str(raw.get("max_date") or ""),
    }


def query_bucket_inventory(
    run: facts.SqlRunner,
    *,
    days: int | None = None,
    database: str = facts.DATABASE,
) -> list[dict[str, Any]]:
    db = _validate_db(database)
    if days is not None and days < 1:
        raise ValueError(f"days must be >= 1, got {days}")
    where_clause = f"WHERE start_ts >= now64(9) - INTERVAL {days} DAY\n" if days is not None else ""
    sql = (
        "SELECT\n"
        "    if(project_bucket = '', 'unattributed', project_bucket) AS project_bucket,\n"
        "    if(any(bucket_class) = '', 'unattributed', any(bucket_class)) AS bucket_class,\n"
        "    count() AS tasks,\n"
        "    countIf(edited_source_code = 1) AS source_edit_tasks,\n"
        "    sum(verify_calls) AS verify_calls,\n"
        "    round(sum(cost_usd), 4) AS cost_usd,\n"
        "    arraySort(groupUniqArray(harness)) AS harnesses,\n"
        "    formatDateTime(min(start_ts), '%Y-%m-%d', 'UTC') AS min_date,\n"
        "    formatDateTime(max(start_ts), '%Y-%m-%d', 'UTC') AS max_date\n"
        f"FROM {db}.task_diagnostics_snapshot\n"
        f"{where_clause}"
        "GROUP BY project_bucket\n"
        "ORDER BY tasks DESC, project_bucket ASC\n"
        "FORMAT JSONEachRow"
    )
    raw_output = run(sql)
    rows = [
        _normalize_inventory_row(json.loads(line))
        for line in raw_output.splitlines()
        if line.strip()
    ]
    rows.sort(key=lambda row: (-int(row["tasks"]), str(row["project_bucket"])))
    return rows


def _extract_repo_baselines(
    local_path: Path | None,
    has_vcs: bool,
    tier: str,
    bucket: str,
    include_history: bool,
) -> tuple[
    RepoBaselineSnapshot | None, tuple[RepoBaselineSnapshot, ...], tuple[GateChangepoint, ...]
]:
    if local_path is None or not has_vcs or tier == "excluded":
        return (None, (), ())
    if include_history:
        history, changepoints = extract_ae18_timeline(local_path, project_bucket=bucket)
        latest = history[-1] if history else None
        return (latest, history, changepoints)
    probe = _run_git(local_path, ["rev-parse", "--verify", "HEAD"])
    if probe.returncode != 0:
        return (None, (), ())
    return (extract_ae18_baseline(local_path, project_bucket=bucket), (), ())


def _build_bucket_entry(
    row: Mapping[str, Any],
    search_roots: Sequence[Path],
    overrides: Mapping[str, ProjectOverride],
    include_history: bool,
) -> BucketScopeEntry:
    bucket = str(row["project_bucket"])
    override = overrides.get(bucket)
    bucket_class = (
        override.bucket_class
        if override is not None and override.bucket_class
        else str(row["bucket_class"])
    )
    local_path, has_vcs = discover_local_repo(bucket, search_roots, overrides)
    tier, excluded_reason = classify_tier(bucket, bucket_class, has_vcs, override)
    latest, history, changepoints = _extract_repo_baselines(
        local_path, has_vcs, tier, bucket, include_history
    )
    return BucketScopeEntry(
        project_bucket=bucket,
        bucket_class=bucket_class,
        tier=tier,
        tasks=int(row["tasks"]),
        source_edit_tasks=int(row["source_edit_tasks"]),
        verify_calls=int(row["verify_calls"]),
        cost_usd=float(row["cost_usd"]),
        harnesses=tuple(row["harnesses"]),
        min_date=str(row["min_date"]),
        max_date=str(row["max_date"]),
        local_path=str(local_path) if local_path is not None else None,
        has_vcs=has_vcs,
        excluded_reason=excluded_reason,
        latest_baseline=latest,
        baseline_history=history,
        changepoints=changepoints,
    )


def build_study_manifest(
    run: facts.SqlRunner,
    *,
    search_roots: Sequence[Path] = (),
    overrides_path: Path | None = None,
    days: int | None = None,
    include_history: bool = True,
) -> StudyManifest:
    overrides = load_project_overrides(overrides_path)
    inventory = query_bucket_inventory(run, days=days)
    entries = [
        _build_bucket_entry(row, search_roots, overrides, include_history) for row in inventory
    ]
    entries.sort(
        key=lambda item: (
            _TIER_SORT_ORDER.get(item.tier, 99),
            -item.tasks,
            item.project_bucket,
        )
    )
    min_dates = [entry.min_date for entry in entries if entry.min_date]
    max_dates = [entry.max_date for entry in entries if entry.max_date]
    date_range = (min(min_dates), max(max_dates)) if min_dates and max_dates else ("", "")
    generated_at = datetime.now(UTC).replace(microsecond=0).isoformat().replace("+00:00", "Z")
    return StudyManifest(
        manifest_version=MANIFEST_VERSION,
        generated_at=generated_at,
        date_range=date_range,
        primary_window=PRIMARY_WINDOW,
        sensitivity_window=SENSITIVITY_WINDOW,
        buckets=tuple(entries),
    )
