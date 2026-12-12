from __future__ import annotations

import tomllib
from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from datetime import UTC, datetime
from pathlib import Path
from typing import Any, Final

from agent_introspection.diagnosis import _sql
from agent_introspection.diagnosis.git_extract import _run_git
from agent_introspection.diagnosis.scope_baseline import (
    GATE_NAMES as GATE_NAMES,
    GateChangepoint as GateChangepoint,
    RepoBaselineSnapshot as RepoBaselineSnapshot,
    _baseline_before as _baseline_before,
    _CommitRecord as _CommitRecord,
    _extract_changepoints as _extract_changepoints,
    _parse_git_log_records as _parse_git_log_records,
    _sample_checkpoints as _sample_checkpoints,
    build_baseline_snapshot as build_baseline_snapshot,
    classify_changepoint_path as classify_changepoint_path,
    extract_ae18_baseline as extract_ae18_baseline,
    extract_ae18_timeline as extract_ae18_timeline,
    parse_ls_tree_lines as parse_ls_tree_lines,
)
from agent_introspection.facts import project_buckets, store as facts

MANIFEST_VERSION: Final = 1
PRIMARY_WINDOW: Final = "recent_14d_vs_prior_42d"
SENSITIVITY_WINDOW: Final = "recent_30d_vs_prior_60d"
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

_EXCLUDED_CLASS_REASON_TEXT: Final[dict[str, str]] = {
    "eval_sandbox": "synthetic evaluation sandbox",
    "automated_bot": "automated or scheduled bot workload",
    "scratch_tmp": "ephemeral scratch or tmp workspace",
    "personal_chat": "non-engineering personal chat or maintenance",
    "system_memory": "automated system memory consolidation",
    "unattributed": "unattributed tasks with no repository path",
}
_EXCLUDED_CLASS_REASONS: Final[dict[str, str]] = {
    cls: _EXCLUDED_CLASS_REASON_TEXT.get(cls, f"excluded bucket class: {cls}")
    for cls in _sql.NON_INTERACTIVE_BUCKET_CLASSES
}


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
        "tasks": _sql.as_int(raw.get("tasks")),
        "source_edit_tasks": _sql.as_int(raw.get("source_edit_tasks")),
        "verify_calls": _sql.as_int(raw.get("verify_calls")),
        "cost_usd": round(_sql.as_float(raw.get("cost_usd")), 4),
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
    db = _sql.validate_db(database)
    if days is not None:
        _sql.validate_positive("days", days)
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
    rows = [_normalize_inventory_row(raw) for raw in _sql.query_rows(run, sql)]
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
