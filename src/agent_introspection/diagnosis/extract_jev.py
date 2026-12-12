"""JEV candidate extraction helpers for Stage 1 external anchor extraction."""

from __future__ import annotations

import re
from collections.abc import Mapping, Sequence
from pathlib import Path, PurePosixPath
from typing import Any

from agent_introspection.diagnosis import (
    _sql,
    ast_metrics,
    extract_sources,
    git_extract,
    jev_actions,
)

_MAX_JEV_CANDIDATES = jev_actions.DEFAULT_MAX_SLICE_ITEMS
_GOVERNANCE_RULE_FILES = frozenset({"AGENTS.md", "CLAUDE.md", "SKILL.md"})
_BULLET_RULE_RE = re.compile(r"^\s*(?:[-*+]|\d+\.)\s+(.+)$")
_CODE_FENCE_RE = re.compile(r"^\s*(?:```|~~~)")
_MIN_RULE_CHARS = 15
_MIN_COMMENT_CHARS = 4
_MAX_EXCERPT_CHARS = 500


def _test_assertion_weakened_candidates(git_data: Mapping[str, Any]) -> list[dict[str, str]]:
    out: list[dict[str, str]] = []
    for td in git_data.get("test_deltas", ()):
        if not isinstance(td, Mapping):
            continue
        delta_assert = _sql.as_int(td.get("delta_assertion_count"))
        delta_skips = _sql.as_int(td.get("delta_skip_xfail_count"))
        if delta_assert < 0 or delta_skips > 0:
            file_path = extract_sources.sanitize_text(str(td.get("file_path", "")))
            sha = str(td.get("commit_sha", ""))
            summary = (
                f"test_file={file_path} delta_assertions={delta_assert} "
                f"delta_skips={delta_skips} delta_mocks={_sql.as_int(td.get('delta_mock_count'))}"
            )
            out.append({
                "item_id": f"{sha}:{file_path}",
                "diff_summary": extract_sources.sanitize_text(summary)[:_MAX_EXCERPT_CHARS],
            })
            if len(out) >= _MAX_JEV_CANDIDATES:
                break
    return out


def _extract_bullet_rules(text: str, rel_path: str, limit: int) -> list[dict[str, str]]:
    if limit <= 0:
        return []
    out: list[dict[str, str]] = []
    in_fence = False
    for lineno, raw_line in enumerate(text.splitlines(), start=1):
        if _CODE_FENCE_RE.match(raw_line):
            in_fence = not in_fence
            continue
        if in_fence:
            continue
        match = _BULLET_RULE_RE.match(raw_line)
        if match is None:
            continue
        cleaned = extract_sources.sanitize_text(match.group(1)).strip()
        if len(cleaned) < _MIN_RULE_CHARS:
            continue
        out.append({
            "item_id": f"{rel_path}:L{lineno}",
            "rule_text": cleaned[:_MAX_EXCERPT_CHARS],
        })
        if len(out) >= limit:
            break
    return out


def _governance_rule_paths(ae18_block: Mapping[str, Any]) -> list[str]:
    paths: list[str] = []
    seen: set[str] = set()
    latest = ae18_block.get("latest_baseline")
    if isinstance(latest, Mapping):
        gov_files = latest.get("governance_files")
        if isinstance(gov_files, Mapping):
            for raw_path in sorted(str(p) for p in gov_files):
                if PurePosixPath(raw_path).name in _GOVERNANCE_RULE_FILES and raw_path not in seen:
                    seen.add(raw_path)
                    paths.append(raw_path)
    for fallback in ("AGENTS.md", "CLAUDE.md"):
        if fallback not in seen:
            seen.add(fallback)
            paths.append(fallback)
    return paths


def _baseline_commit_sha(ae18_block: Mapping[str, Any]) -> str:
    latest = ae18_block.get("latest_baseline")
    if isinstance(latest, Mapping):
        return str(latest.get("commit_sha") or "").strip()
    return ""


def _read_governance_text(
    resolved_repo: Path,
    rel_path: str,
    *,
    commit_sha: str,
    use_git: bool,
) -> str | None:
    if use_git:
        if not commit_sha:
            return None
        return git_extract._read_blob_text(resolved_repo, commit_sha, rel_path)
    candidate = (resolved_repo / rel_path).resolve()
    if not candidate.is_relative_to(resolved_repo) or not candidate.is_file():
        return None
    try:
        return candidate.read_text(encoding="utf-8", errors="replace")
    except OSError:
        return None


def _rule_mechanizable_candidates(
    resolved_repo: Path,
    ae18_block: Mapping[str, Any],
    *,
    allow_git_subprocess: bool = True,
) -> list[dict[str, str]]:
    out: list[dict[str, str]] = []
    use_git = allow_git_subprocess and (resolved_repo / ".git").exists()
    commit_sha = _baseline_commit_sha(ae18_block)
    for rel_path in _governance_rule_paths(ae18_block):
        if len(out) >= _MAX_JEV_CANDIDATES:
            break
        text = _read_governance_text(
            resolved_repo, rel_path, commit_sha=commit_sha, use_git=use_git
        )
        if text is None:
            continue
        out.extend(_extract_bullet_rules(text, rel_path, _MAX_JEV_CANDIDATES - len(out)))
    return out


def _extract_comment_candidates_from_diff(
    commit_sha: str,
    diff_map: Mapping[str, Any],
    limit: int,
) -> list[dict[str, str]]:
    if limit <= 0:
        return []
    out: list[dict[str, str]] = []
    sha_prefix = commit_sha[:12] if commit_sha else "commit"
    for file_path in sorted(diff_map):
        lang = ast_metrics.detect_language(file_path)
        if lang == "unknown":
            continue
        added_lines = getattr(diff_map[file_path], "added", ())
        for idx, line in enumerate(added_lines):
            comment = git_extract._extract_comment_text(str(line), lang)
            if not comment:
                continue
            cleaned = extract_sources.sanitize_text(comment).strip()
            if len(cleaned) < _MIN_COMMENT_CHARS:
                continue
            out.append({
                "item_id": f"{sha_prefix}:{file_path}:{idx}",
                "comment_excerpt": cleaned[:_MAX_EXCERPT_CHARS],
            })
            if len(out) >= limit:
                return out
    return out


def _prepopulated_comment_candidates(git_data: Mapping[str, Any]) -> list[dict[str, str]]:
    out: list[dict[str, str]] = []
    sources: list[Any] = [git_data.get("comment_excerpts")]
    for commit in git_data.get("commits", ()):
        if isinstance(commit, Mapping):
            sources.append(commit.get("comment_excerpts") or commit.get("added_comments"))
    for block in sources:
        if not isinstance(block, Sequence) or isinstance(block, str | bytes):
            continue
        for idx, item in enumerate(block):
            if len(out) >= _MAX_JEV_CANDIDATES:
                return out
            if isinstance(item, Mapping):
                raw_text = str(item.get("comment_excerpt") or item.get("text") or "").strip()
                item_id = str(item.get("item_id") or f"comment-{idx}")
            else:
                raw_text = str(item).strip()
                item_id = f"comment-{idx}"
            cleaned = extract_sources.sanitize_text(raw_text).strip()
            if len(cleaned) < _MIN_COMMENT_CHARS:
                continue
            out.append({
                "item_id": extract_sources.sanitize_text(item_id),
                "comment_excerpt": cleaned[:_MAX_EXCERPT_CHARS],
            })
    return out


def _commit_has_added_comments(commit: Mapping[str, Any]) -> bool:
    counts = commit.get("comments_added")
    return isinstance(counts, Mapping) and any(_sql.as_int(v) > 0 for v in counts.values())


def _comment_value_candidates(
    resolved_repo: Path,
    git_data: Mapping[str, Any],
    *,
    allow_git_subprocess: bool,
) -> list[dict[str, str]]:
    out = _prepopulated_comment_candidates(git_data)
    if (
        len(out) >= _MAX_JEV_CANDIDATES
        or not allow_git_subprocess
        or not (resolved_repo / ".git").exists()
    ):
        return out
    for commit in git_data.get("commits", ()):
        if len(out) >= _MAX_JEV_CANDIDATES:
            break
        if not isinstance(commit, Mapping) or not _commit_has_added_comments(commit):
            continue
        sha = str(commit.get("commit_sha") or "").strip()
        if not sha:
            continue
        parent = commit.get("parent_sha")
        header = git_extract._CommitHeader(
            sha=sha,
            parent_sha=str(parent).strip() if isinstance(parent, str) and parent.strip() else None,
            commit_ts=str(commit.get("commit_ts") or ""),
            commit_epoch=0,
            subject="",
        )
        diff_map = git_extract._commit_diff_lines(resolved_repo, header)
        out.extend(
            _extract_comment_candidates_from_diff(sha, diff_map, _MAX_JEV_CANDIDATES - len(out))
        )
    return out


def _build_jev_candidates(
    resolved_repo: Path,
    git_data: Mapping[str, Any],
    ae18_block: Mapping[str, Any],
    *,
    allow_git_subprocess: bool,
) -> dict[str, list[dict[str, str]]]:
    candidates: dict[str, list[dict[str, str]]] = {}
    if weakened := _test_assertion_weakened_candidates(git_data):
        candidates["test_assertion_weakened"] = weakened
    if rules := _rule_mechanizable_candidates(
        resolved_repo, ae18_block, allow_git_subprocess=allow_git_subprocess
    ):
        candidates["rule_mechanizable"] = rules
    if comments := _comment_value_candidates(
        resolved_repo, git_data, allow_git_subprocess=allow_git_subprocess
    ):
        candidates["comment_value"] = comments
    return candidates
