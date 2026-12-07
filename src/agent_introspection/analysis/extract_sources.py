"""Stage 0 scoping entry point and injectable Stage 1 source dependencies."""

from __future__ import annotations

from collections.abc import Callable, Mapping, Sequence
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Protocol

from agent_introspection.analysis import git_extract, jev_actions, scope as analysis_scope


class GitExtractorFn(Protocol):
    def __call__(  # noqa: PLR0913
        self,
        repo_path: Path,
        project_bucket: str,
        *,
        since: str | None = None,
        until: str | None = None,
        session_windows: Sequence[Mapping[str, Any]] = (),
        max_commits: int = 200,
    ) -> dict[str, Any]: ...


class Ae18ExtractorFn(Protocol):
    def __call__(
        self,
        repo_path: Path,
        *,
        since: str | None = None,
        until: str | None = None,
        project_bucket: str = "",
    ) -> tuple[
        tuple[analysis_scope.RepoBaselineSnapshot, ...],
        tuple[analysis_scope.GateChangepoint, ...],
    ]: ...


@dataclass(frozen=True)
class ExtractDeps:
    """Injectable external-source collaborators for Stage 1 extraction."""

    git_extractor: GitExtractorFn = git_extract.extract_repo_commits
    ae18_extractor: Ae18ExtractorFn = analysis_scope.extract_ae18_timeline
    home_dir: Path | None = None
    now_fn: Callable[[], float] | None = None


def sanitize_text(text: str) -> str:
    return jev_actions.sanitize_text(text)


def _sanitize_scope_manifest(manifest_dict: dict[str, Any]) -> dict[str, Any]:
    buckets_out: list[dict[str, Any]] = []
    for raw_bucket in manifest_dict.get("buckets", []):
        bucket = dict(raw_bucket)
        local_path = bucket.get("local_path")
        if isinstance(local_path, str):
            bucket["local_path"] = jev_actions.sanitize_text(local_path)
        bucket["changepoints"] = [
            {**cp, "subject": jev_actions.sanitize_text(str(cp.get("subject", "")))}
            for cp in bucket.get("changepoints", [])
        ]
        buckets_out.append(bucket)
    return {**manifest_dict, "buckets": buckets_out}


def scope_study(
    run: Callable[[str], str],
    *,
    search_roots: Sequence[Path] = (),
    overrides_path: Path | None = None,
    days: int | None = None,
    include_history: bool = True,
) -> dict[str, Any]:
    """Stage 0 scoping: inventory project buckets, assign tiers, and extract AE-18 baselines."""
    manifest = analysis_scope.build_study_manifest(
        run,
        search_roots=search_roots,
        overrides_path=overrides_path,
        days=days,
        include_history=include_history,
    )
    return _sanitize_scope_manifest(manifest.to_dict())
