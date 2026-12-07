from __future__ import annotations

import os
import re
import subprocess
from collections import defaultdict, deque
from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from itertools import combinations
from pathlib import Path
from typing import Any, Final

from agent_introspection.analysis.ast_metrics import (
    FileSnapshot,
    TestQualityMetrics,
    analyze_source,
    detect_language,
    diff_file_snapshots,
    is_test_file,
)

COMMENT_SUBTYPES: Final[tuple[str, ...]] = (
    "doc_or_explanatory",
    "todo_fixme_hack",
    "suppression_bypass",
    "narration_boilerplate",
)

_GIT_TIMEOUT_SECONDS: Final[float] = 30.0
_COCHANGE_WINDOW_DAYS: Final[int] = 90
_COCHANGE_WINDOW_SECONDS: Final[int] = _COCHANGE_WINDOW_DAYS * 86_400
_COCHANGE_MIN_SUPPORT: Final[int] = 3
_COCHANGE_MIN_CONFIDENCE: Final[float] = 0.5
_MAX_COCHANGE_FILES_PER_COMMIT: Final[int] = 30
_SESSION_BEFORE_GRACE_S: Final[int] = 60
_SESSION_AFTER_GRACE_S: Final[int] = 300

_SUPPRESSION_RE = re.compile(
    r"(?:type:\s*ignore\b|noqa\b|pylint:\s*disable\b|pragma:\s*no\s*cover\b|"
    r"@ts-ignore\b|@ts-expect-error\b|@ts-nocheck\b|"
    r"eslint-disable\b|oxlint-disable\b|prettier-ignore\b|biome-ignore\b|"
    r"nolint\b|nosec\b|noinspection\b|ruff:\s*noqa\b)",
    re.IGNORECASE,
)
_TODO_RE = re.compile(
    r"\b(?:TODO|FIXME|HACK|XXX|WORKAROUND|KLUDGE)\b|\b(?:todo|fixme|hack)\s*:",
)
_NARRATION_RE = re.compile(
    r"^(?:"
    r"(?:step|phase)\s+\d+\b|"
    r"(?:helper|utility|main)\s+(?:function|method|class|helpers?)\b|"
    r"(?:imports?|constants?|types?|interfaces?|exports?|constructor|getters?|setters?|"
    r"variables?|initialization|initialize|setup|cleanup)\s*:?$|"
    r"(?:return\s+the\s+result|handle\s+errors?|check\s+if|loop\s+(?:through|over)|"
    r"iterate\s+over|define\s+(?:the|a)|create\s+(?:the|a)|update\s+(?:the|a)|"
    r"set\s+(?:the|a)|get\s+(?:the|a))\b|"
    r"(?:added|updated|fixed|changed|removed|refactored)\s+(?:by|for|to)\b|"
    r"[-=*#_~]{3,}|"
    r"(?:end\s+of|begin|start\s+of)\s+\w+"
    r")",
    re.IGNORECASE,
)

_REVERT_SUBJECT_RE = re.compile(r"""^revert(?:\s+["']|\s*[:(])""", re.IGNORECASE)
_FIXUP_SUBJECT_RE = re.compile(r"^(?:fixup|squash|amend)!", re.IGNORECASE)
_FIX_SUBJECT_RE = re.compile(r"^fix(?:\([^)]*\))?!?\s*:", re.IGNORECASE)

_C_BLOCK_COMMENT_RE = re.compile(r"/\*(.*?)(?:\*/|$)")
_HTML_COMMENT_RE = re.compile(r"<!--(.*?)(?:-->|$)")


@dataclass(frozen=True, slots=True)
class _CommitHeader:
    sha: str
    parent_sha: str | None
    commit_ts: str
    commit_epoch: int
    subject: str


@dataclass(frozen=True, slots=True)
class _CochangeCommit:
    sha: str
    commit_ts: int
    files: tuple[str, ...]


@dataclass(frozen=True, slots=True)
class _FileDiffLines:
    added: tuple[str, ...]
    removed: tuple[str, ...]


def _clean_git_env() -> dict[str, str]:
    return {k: v for k, v in os.environ.items() if not k.startswith("GIT_")}


def _run_git(repo_path: Path, args: Sequence[str]) -> subprocess.CompletedProcess[str]:
    return subprocess.run(
        [
            "git",
            "-c",
            "core.quotepath=false",
            "-c",
            "diff.noprefix=false",
            "-c",
            "diff.mnemonicPrefix=false",
            *args,
        ],
        cwd=repo_path,
        env=_clean_git_env(),
        capture_output=True,
        text=True,
        errors="replace",
        timeout=_GIT_TIMEOUT_SECONDS,
        check=False,
    )


def _find_unquoted_marker(line: str, marker: str, quotes: str) -> int:
    active: str | None = None
    escaped = False
    end = len(line) - len(marker) + 1
    for idx in range(max(0, end)):
        ch = line[idx]
        if active is not None:
            if escaped:
                escaped = False
            elif ch == "\\":
                escaped = True
            elif ch == active:
                active = None
            continue
        if ch in quotes:
            active = ch
            continue
        if line.startswith(marker, idx):
            return idx
    return -1


def _extract_c_style_comment(line: str, stripped: str) -> str | None:
    pos = _find_unquoted_marker(line, "//", "'\"`")
    if pos >= 0:
        return line[pos + 2 :].strip()
    block = _C_BLOCK_COMMENT_RE.search(stripped)
    if block:
        return block.group(1).strip()
    if stripped.startswith("* ") or stripped == "*":
        return stripped[1:].strip()
    return None


def _extract_sql_comment(line: str, stripped: str) -> str | None:
    pos = _find_unquoted_marker(line, "--", "'")
    if pos >= 0:
        return line[pos + 2 :].strip()
    block = _C_BLOCK_COMMENT_RE.search(stripped)
    return block.group(1).strip() if block else None


def _extract_comment_text(line: str, language: str) -> str | None:
    stripped = line.strip()
    if not stripped:
        return None
    if language in {"python", "shell"}:
        pos = _find_unquoted_marker(line, "#", "'\"")
        return line[pos + 1 :].strip() if pos >= 0 else None
    if language in {"typescript", "javascript", "go"}:
        return _extract_c_style_comment(line, stripped)
    if language == "sql":
        return _extract_sql_comment(line, stripped)
    if language == "markdown":
        html = _HTML_COMMENT_RE.search(stripped)
        return html.group(1).strip() if html else None
    return None


def _classify_comment_text(text: str) -> str:
    if _SUPPRESSION_RE.search(text):
        return "suppression_bypass"
    if _TODO_RE.search(text):
        return "todo_fixme_hack"
    if _NARRATION_RE.search(text):
        return "narration_boilerplate"
    return "doc_or_explanatory"


def classify_comments(added_lines: Sequence[str], language: str) -> dict[str, int]:
    counts: dict[str, int] = dict.fromkeys(COMMENT_SUBTYPES, 0)
    for line in added_lines:
        comment = _extract_comment_text(line, language)
        if not comment:
            continue
        counts[_classify_comment_text(comment)] += 1
    return counts


def classify_commit_kind(subject: str) -> str:
    cleaned = subject.strip()
    if _REVERT_SUBJECT_RE.match(cleaned):
        return "revert"
    if _FIXUP_SUBJECT_RE.match(cleaned):
        return "fixup"
    if _FIX_SUBJECT_RE.match(cleaned):
        return "fix"
    return "regular"


def _parse_iso_utc(raw: str) -> datetime:
    dt = datetime.fromisoformat(raw.strip())
    if dt.tzinfo is None:
        return dt.replace(tzinfo=UTC)
    return dt.astimezone(UTC)


def _normalize_path(raw: str) -> str:
    normalized = raw.replace("\\", "/").strip()
    while normalized.startswith("./"):
        normalized = normalized[2:]
    return normalized


def _paths_overlap(git_files: Sequence[str], session_files: Sequence[str]) -> int:
    norm_git = [_normalize_path(p) for p in git_files if p]
    norm_sess = [_normalize_path(p) for p in session_files if p]
    if not norm_git or not norm_sess:
        return 0
    matched = 0
    for rel in norm_git:
        suffix = f"/{rel}"
        if any(cand == rel or cand.endswith(suffix) for cand in norm_sess):
            matched += 1
    return matched


def _window_files(window: Mapping[str, Any]) -> list[str]:
    raw = window.get("edited_files") or window.get("touched_files") or window.get("targets") or ()
    if isinstance(raw, str):
        return [raw]
    if isinstance(raw, Sequence):
        return [str(item) for item in raw if item]
    return []


def _score_session_candidate(
    commit_dt: datetime,
    touched_files: Sequence[str],
    window: Mapping[str, Any],
) -> tuple[tuple[int, float, str], str] | None:
    session_id = str(window.get("session_id") or "")
    start_raw = str(window.get("start_ts") or "")
    end_raw = str(window.get("end_ts") or start_raw)
    if not session_id or not start_raw:
        return None
    try:
        start_dt = _parse_iso_utc(start_raw)
        end_dt = _parse_iso_utc(end_raw)
    except ValueError:
        return None
    if commit_dt < start_dt - timedelta(seconds=_SESSION_BEFORE_GRACE_S):
        return None
    if commit_dt > end_dt + timedelta(seconds=_SESSION_AFTER_GRACE_S):
        return None
    overlap = _paths_overlap(touched_files, _window_files(window))
    if overlap == 0:
        return None
    distance = (
        0.0
        if start_dt <= commit_dt <= end_dt
        else min(
            abs((commit_dt - start_dt).total_seconds()),
            abs((commit_dt - end_dt).total_seconds()),
        )
    )
    return (-overlap, distance, session_id), session_id


def match_commit_to_session(
    commit_ts: str,
    touched_files: Sequence[str],
    session_windows: Sequence[Mapping[str, Any]],
) -> tuple[str | None, str]:
    if not touched_files or not session_windows:
        return None, "unmatched_commit"
    try:
        commit_dt = _parse_iso_utc(commit_ts)
    except ValueError:
        return None, "unmatched_commit"
    scored = [
        candidate
        for window in session_windows
        if (candidate := _score_session_candidate(commit_dt, touched_files, window)) is not None
    ]
    if not scored:
        return None, "unmatched_commit"
    _, best_id = min(scored, key=lambda item: item[0])
    return best_id, "agent_matched"


def _parse_cochange_header(line: str) -> tuple[str, int] | None:
    parts = line[len("__COMMIT__") :].split("\x1f", 1)
    if len(parts) != 2:
        return None
    try:
        return parts[0].strip(), int(parts[1].strip())
    except ValueError:
        return None


def _parse_cochange_log(stdout: str) -> list[_CochangeCommit]:
    commits: list[_CochangeCommit] = []
    current_sha: str | None = None
    current_ts = 0
    current_files: set[str] = set()
    for raw_line in stdout.splitlines():
        if raw_line.startswith("__COMMIT__"):
            if current_sha is not None:
                commits.append(
                    _CochangeCommit(current_sha, current_ts, tuple(sorted(current_files)))
                )
            parsed = _parse_cochange_header(raw_line)
            current_sha, current_ts = parsed if parsed is not None else (None, 0)
            current_files = set()
            continue
        path = raw_line.strip()
        if path and current_sha is not None:
            current_files.add(_normalize_path(path))
    if current_sha is not None:
        commits.append(_CochangeCommit(current_sha, current_ts, tuple(sorted(current_files))))
    return commits


def _fetch_cochange_history(
    repo_path: Path,
    headers: Sequence[_CommitHeader],
) -> list[_CochangeCommit]:
    min_ts = min(header.commit_epoch for header in headers)
    max_ts = max(header.commit_epoch for header in headers)
    since_iso = datetime.fromtimestamp(min_ts - _COCHANGE_WINDOW_SECONDS, tz=UTC).isoformat()
    until_iso = datetime.fromtimestamp(max_ts, tz=UTC).isoformat()
    res = _run_git(
        repo_path,
        [
            "log",
            "--no-merges",
            "--name-only",
            "--format=__COMMIT__%H%x1f%ct",
            f"--since={since_iso}",
            f"--until={until_iso}",
        ],
    )
    if res.returncode != 0:
        return []
    return list(reversed(_parse_cochange_log(res.stdout)))


class _CochangeWindow:
    __slots__ = ("_cursor", "_entries", "_file_counts", "_history", "_history_pos", "_pair_counts")

    def __init__(self, history: Sequence[_CochangeCommit]) -> None:
        self._history = history
        self._history_pos = {entry.sha: idx for idx, entry in enumerate(history)}
        self._cursor = 0
        self._entries: deque[_CochangeCommit] = deque()
        self._file_counts: dict[str, int] = {}
        self._pair_counts: dict[tuple[str, str], int] = {}

    def _apply_files(self, files: tuple[str, ...], delta: int) -> None:
        if not files or len(files) > _MAX_COCHANGE_FILES_PER_COMMIT:
            return
        for path in files:
            updated = self._file_counts.get(path, 0) + delta
            if updated > 0:
                self._file_counts[path] = updated
            else:
                self._file_counts.pop(path, None)
        if len(files) < 2:
            return
        for left, right in combinations(files, 2):
            updated = self._pair_counts.get((left, right), 0) + delta
            if updated > 0:
                self._pair_counts[left, right] = updated
            else:
                self._pair_counts.pop((left, right), None)

    def _push_until(
        self,
        end_idx: int | None,
        commit_epoch: int,
        cutoff_ts: int,
        *,
        stop_sha: str | None,
    ) -> None:
        while self._cursor < len(self._history):
            entry = self._history[self._cursor]
            if end_idx is not None:
                if self._cursor >= end_idx:
                    break
            elif entry.commit_ts > commit_epoch or entry.sha == stop_sha:
                break
            self._cursor += 1
            if entry.commit_ts >= cutoff_ts:
                self._entries.append(entry)
                self._apply_files(entry.files, 1)

    def _evict_before(self, cutoff_ts: int) -> None:
        while self._entries and self._entries[0].commit_ts < cutoff_ts:
            expired = self._entries.popleft()
            self._apply_files(expired.files, -1)

    def advance_before(self, sha: str, commit_epoch: int) -> None:
        cutoff_ts = commit_epoch - _COCHANGE_WINDOW_SECONDS
        self._push_until(self._history_pos.get(sha), commit_epoch, cutoff_ts, stop_sha=sha)
        self._evict_before(cutoff_ts)

    def advance_through(self, sha: str, commit_epoch: int) -> None:
        cutoff_ts = commit_epoch - _COCHANGE_WINDOW_SECONDS
        target_idx = self._history_pos.get(sha)
        end_idx = target_idx + 1 if target_idx is not None else None
        self._push_until(end_idx, commit_epoch, cutoff_ts, stop_sha=None)
        self._evict_before(cutoff_ts)

    def _append_edge(
        self,
        edges_by_file: dict[str, list[tuple[str, float, int]]],
        src: str,
        dst: str,
        support: int,
    ) -> None:
        denom = self._file_counts.get(src, 0)
        if not denom:
            return
        confidence = support / denom
        if confidence >= _COCHANGE_MIN_CONFIDENCE:
            edges_by_file[src].append((dst, round(confidence, 4), support))

    def build_graph(self) -> dict[str, tuple[tuple[str, float, int], ...]]:
        edges_by_file: dict[str, list[tuple[str, float, int]]] = defaultdict(list)
        for (left, right), support in self._pair_counts.items():
            if support < _COCHANGE_MIN_SUPPORT:
                continue
            self._append_edge(edges_by_file, left, right, support)
            self._append_edge(edges_by_file, right, left, support)
        return {
            src: tuple(sorted(targets, key=lambda item: (-item[1], -item[2], item[0])))
            for src, targets in sorted(edges_by_file.items())
        }


def detect_forgotten_siblings(
    touched_files: Sequence[str],
    graph: Mapping[str, Sequence[tuple[str, float, int]]],
) -> list[dict[str, Any]]:
    touched = {_normalize_path(p) for p in touched_files if p}
    best_by_omitted: dict[str, tuple[float, int, str]] = {}
    for file_path in sorted(touched):
        for sibling, confidence, support in graph.get(file_path, ()):
            norm_sib = _normalize_path(sibling)
            if norm_sib in touched:
                continue
            cand = (round(float(confidence), 4), int(support), file_path)
            prev = best_by_omitted.get(norm_sib)
            if prev is None or (cand[0], cand[1]) > (prev[0], prev[1]):
                best_by_omitted[norm_sib] = cand
    ranked = sorted(
        best_by_omitted.items(),
        key=lambda item: (-item[1][0], -item[1][1], item[0]),
    )
    return [
        {
            "file_path": triggered_by,
            "omitted_sibling": omitted,
            "confidence": conf,
            "support": sup,
        }
        for omitted, (conf, sup, triggered_by) in ranked
    ]


def _list_commit_headers(
    repo_path: Path,
    *,
    since: str | None,
    until: str | None,
    max_commits: int,
) -> list[_CommitHeader]:
    args = [
        "log",
        "--no-merges",
        f"-n{max(1, max_commits)}",
        "--format=%H%x1f%P%x1f%cI%x1f%ct%x1f%s",
    ]
    if since:
        args.append(f"--since={since}")
    if until:
        args.append(f"--until={until}")
    res = _run_git(repo_path, args)
    if res.returncode != 0:
        return []
    headers: list[_CommitHeader] = []
    for line in res.stdout.splitlines():
        if not line.strip():
            continue
        parts = line.split("\x1f", 4)
        if len(parts) < 5:
            continue
        sha, parents, commit_ts, epoch_raw, subject = parts
        headers.append(
            _CommitHeader(
                sha=sha,
                parent_sha=parents.split()[0] if parents.strip() else None,
                commit_ts=commit_ts,
                commit_epoch=int(epoch_raw),
                subject=subject,
            )
        )
    return headers


def _commit_file_statuses(repo_path: Path, header: _CommitHeader) -> list[tuple[str, str]]:
    if header.parent_sha is not None:
        args = [
            "diff",
            "--no-ext-diff",
            "--no-textconv",
            "--name-status",
            "--no-renames",
            header.parent_sha,
            header.sha,
        ]
    else:
        args = [
            "diff-tree",
            "--no-ext-diff",
            "--no-textconv",
            "--no-commit-id",
            "--name-status",
            "-r",
            "--root",
            "--no-renames",
            header.sha,
        ]
    res = _run_git(repo_path, args)
    if res.returncode != 0:
        return []
    items: list[tuple[str, str]] = []
    for line in res.stdout.splitlines():
        parts = line.split("\t")
        if len(parts) >= 2:
            items.append((parts[0][:1], _normalize_path(parts[1])))
    return items


def _parse_unified_diff(stdout: str) -> dict[str, _FileDiffLines]:
    per_file_added: dict[str, list[str]] = defaultdict(list)
    per_file_removed: dict[str, list[str]] = defaultdict(list)
    current_file: str | None = None
    for line in stdout.splitlines():
        if line.startswith("diff --git "):
            current_file = None
            continue
        if line.startswith("+++ b/"):
            current_file = _normalize_path(line[6:])
            continue
        if line.startswith("--- a/") and current_file is None:
            current_file = _normalize_path(line[6:])
            continue
        if current_file is None or line.startswith(("+++ ", "--- ", "@@", "\\")):
            continue
        if line.startswith("+"):
            per_file_added[current_file].append(line[1:])
        elif line.startswith("-"):
            per_file_removed[current_file].append(line[1:])
    all_files = set(per_file_added) | set(per_file_removed)
    return {
        path: _FileDiffLines(
            added=tuple(per_file_added.get(path, ())),
            removed=tuple(per_file_removed.get(path, ())),
        )
        for path in all_files
    }


def _commit_diff_lines(repo_path: Path, header: _CommitHeader) -> dict[str, _FileDiffLines]:
    diff_flags = [
        "--unified=0",
        "--no-color",
        "--no-ext-diff",
        "--no-textconv",
        "--no-renames",
        "--src-prefix=a/",
        "--dst-prefix=b/",
    ]
    if header.parent_sha is not None:
        args = ["diff", *diff_flags, header.parent_sha, header.sha]
    else:
        args = ["show", *diff_flags, "--format=", header.sha]
    res = _run_git(repo_path, args)
    if res.returncode != 0:
        return {}
    return _parse_unified_diff(res.stdout)


def _read_blob_text(repo_path: Path, rev: str, file_path: str) -> str | None:
    res = _run_git(repo_path, ["show", "--no-textconv", f"{rev}:{file_path}"])
    if res.returncode != 0 or "\x00" in res.stdout:
        return None
    return res.stdout


def _build_test_delta(
    meta: Mapping[str, Any],
    file_path: str,
    before: FileSnapshot | None,
    after: FileSnapshot | None,
) -> dict[str, Any]:
    before_tq: TestQualityMetrics | None = before.test_quality if before is not None else None
    after_tq: TestQualityMetrics | None = after.test_quality if after is not None else None
    change_type = "created" if before is None else ("deleted" if after is None else "modified")
    anchor = after if after is not None else before
    language = anchor.language if anchor is not None else detect_language(file_path)
    return {
        **meta,
        "file_path": file_path,
        "language": language,
        "change_type": change_type,
        "before": before_tq.to_dict() if before_tq is not None else None,
        "after": after_tq.to_dict() if after_tq is not None else None,
        "delta_test_count": (after_tq.test_count if after_tq else 0)
        - (before_tq.test_count if before_tq else 0),
        "delta_assertion_count": (after_tq.assertion_count if after_tq else 0)
        - (before_tq.assertion_count if before_tq else 0),
        "delta_zero_assertion_tests": (after_tq.zero_assertion_tests if after_tq else 0)
        - (before_tq.zero_assertion_tests if before_tq else 0),
        "delta_mock_count": (after_tq.mock_count if after_tq else 0)
        - (before_tq.mock_count if before_tq else 0),
        "delta_skip_xfail_count": (after_tq.skip_xfail_count if after_tq else 0)
        - (before_tq.skip_xfail_count if before_tq else 0),
        "delta_sleep_wait_markers": (after_tq.sleep_wait_markers if after_tq else 0)
        - (before_tq.sleep_wait_markers if before_tq else 0),
    }


def _aggregate_diff_stats(
    diff_map: Mapping[str, _FileDiffLines],
) -> tuple[int, int, dict[str, int], dict[str, int], dict[str, int]]:
    lines_added = 0
    lines_removed = 0
    file_churn: dict[str, int] = {}
    comments_added = dict.fromkeys(COMMENT_SUBTYPES, 0)
    comments_removed = dict.fromkeys(COMMENT_SUBTYPES, 0)
    for file_path, diff_lines in diff_map.items():
        added_count = len(diff_lines.added)
        removed_count = len(diff_lines.removed)
        lines_added += added_count
        lines_removed += removed_count
        file_churn[file_path] = added_count + removed_count
        lang = detect_language(file_path)
        for kind, count in classify_comments(diff_lines.added, lang).items():
            comments_added[kind] += count
        for kind, count in classify_comments(diff_lines.removed, lang).items():
            comments_removed[kind] += count
    return lines_added, lines_removed, file_churn, comments_added, comments_removed


def _extract_file_ast_deltas(
    repo_path: Path,
    header: _CommitHeader,
    file_statuses: Sequence[tuple[str, str]],
    commit_meta: Mapping[str, Any],
) -> tuple[list[dict[str, Any]], list[dict[str, Any]]]:
    symbol_rows: list[dict[str, Any]] = []
    test_rows: list[dict[str, Any]] = []
    for status, file_path in file_statuses:
        if detect_language(file_path) == "unknown":
            continue
        before_src = (
            _read_blob_text(repo_path, header.parent_sha, file_path)
            if header.parent_sha is not None and status != "A"
            else None
        )
        after_src = _read_blob_text(repo_path, header.sha, file_path) if status != "D" else None
        before_snap = analyze_source(file_path, before_src) if before_src is not None else None
        after_snap = analyze_source(file_path, after_src) if after_src is not None else None
        for delta in diff_file_snapshots(before_snap, after_snap):
            symbol_rows.append({**commit_meta, **delta.to_dict()})
        if is_test_file(file_path):
            test_rows.append(_build_test_delta(commit_meta, file_path, before_snap, after_snap))
    return symbol_rows, test_rows


def _extract_single_commit(
    repo_path: Path,
    project_bucket: str,
    header: _CommitHeader,
    cochange_graph: Mapping[str, Sequence[tuple[str, float, int]]],
    session_windows: Sequence[Mapping[str, Any]],
) -> tuple[dict[str, Any], list[dict[str, Any]], list[dict[str, Any]]]:
    statuses = _commit_file_statuses(repo_path, header)
    touched_files = [path for _, path in statuses]
    session_id, author_mode = match_commit_to_session(
        header.commit_ts, touched_files, session_windows
    )
    commit_kind = classify_commit_kind(header.subject)
    lines_added, lines_removed, file_churn, comments_added, comments_removed = (
        _aggregate_diff_stats(_commit_diff_lines(repo_path, header))
    )
    per_file_churn = {path: file_churn.get(path, 0) for path in touched_files}
    commit_row: dict[str, Any] = {
        "project_bucket": project_bucket,
        "commit_sha": header.sha,
        "parent_sha": header.parent_sha,
        "commit_ts": header.commit_ts,
        "commit_kind": commit_kind,
        "is_revert": commit_kind == "revert",
        "is_fixup": commit_kind == "fixup",
        "session_id": session_id,
        "commit_author_mode": author_mode,
        "files_changed": len(touched_files),
        "touched_files": touched_files,
        "file_churn": per_file_churn,
        "lines_added": lines_added,
        "lines_removed": lines_removed,
        "comments_added": comments_added,
        "comments_removed": comments_removed,
        "forgotten_siblings": detect_forgotten_siblings(touched_files, cochange_graph),
    }
    commit_meta = {
        "project_bucket": project_bucket,
        "commit_sha": header.sha,
        "commit_ts": header.commit_ts,
        "session_id": session_id,
        "commit_author_mode": author_mode,
    }
    sym_rows, test_rows = _extract_file_ast_deltas(repo_path, header, statuses, commit_meta)
    return commit_row, sym_rows, test_rows


def _extract_commits_with_cochange(
    repo_path: Path,
    project_bucket: str,
    headers: Sequence[_CommitHeader],
    session_windows: Sequence[Mapping[str, Any]],
) -> tuple[list[dict[str, Any]], list[dict[str, Any]], list[dict[str, Any]], int]:
    window = _CochangeWindow(_fetch_cochange_history(repo_path, headers))
    extracted: list[tuple[dict[str, Any], list[dict[str, Any]], list[dict[str, Any]]]] = []
    for header in reversed(headers):
        window.advance_before(header.sha, header.commit_epoch)
        extracted.append(
            _extract_single_commit(
                repo_path,
                project_bucket,
                header,
                window.build_graph(),
                session_windows,
            )
        )
    window.advance_through(headers[0].sha, headers[0].commit_epoch)
    cochange_edges = sum(len(edges) for edges in window.build_graph().values())
    commit_rows: list[dict[str, Any]] = []
    symbol_deltas: list[dict[str, Any]] = []
    test_deltas: list[dict[str, Any]] = []
    for row, sym_rows, test_rows in reversed(extracted):
        commit_rows.append(row)
        symbol_deltas.extend(sym_rows)
        test_deltas.extend(test_rows)
    return commit_rows, symbol_deltas, test_deltas, cochange_edges


def extract_repo_commits(  # noqa: PLR0913
    repo_path: Path,
    project_bucket: str,
    *,
    since: str | None = None,
    until: str | None = None,
    session_windows: Sequence[Mapping[str, Any]] = (),
    max_commits: int = 200,
) -> dict[str, Any]:
    resolved_repo = Path(repo_path)
    headers = _list_commit_headers(
        resolved_repo,
        since=since,
        until=until,
        max_commits=max_commits,
    )
    if headers:
        commit_rows, symbol_deltas, test_deltas, cochange_edges = _extract_commits_with_cochange(
            resolved_repo, project_bucket, headers, session_windows
        )
    else:
        commit_rows, symbol_deltas, test_deltas, cochange_edges = [], [], [], 0
    return {
        "project_bucket": project_bucket,
        "repo_path": str(resolved_repo),
        "commit_count": len(commit_rows),
        "commits": commit_rows,
        "symbol_deltas": symbol_deltas,
        "test_deltas": test_deltas,
        "cochange_edges": cochange_edges,
    }
