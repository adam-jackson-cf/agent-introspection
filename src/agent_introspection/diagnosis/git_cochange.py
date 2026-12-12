"""Rolling 90-day git co-change window and forgotten-sibling detection."""

from __future__ import annotations

from collections import defaultdict, deque
from collections.abc import Callable, Mapping, Sequence
from dataclasses import dataclass
from datetime import UTC, datetime
from itertools import combinations
from pathlib import Path
from typing import Any, Final

_COCHANGE_WINDOW_DAYS: Final[int] = 90
_COCHANGE_WINDOW_SECONDS: Final[int] = _COCHANGE_WINDOW_DAYS * 86_400
_COCHANGE_MIN_SUPPORT: Final[int] = 3
_COCHANGE_MIN_CONFIDENCE: Final[float] = 0.5
_MAX_COCHANGE_FILES_PER_COMMIT: Final[int] = 30


@dataclass(frozen=True, slots=True)
class _CochangeCommit:
    sha: str
    commit_ts: int
    files: tuple[str, ...]


def _normalize_path(raw: str) -> str:
    cleaned = raw.strip().replace("\\", "/")
    while cleaned.startswith("./"):
        cleaned = cleaned[2:]
    return cleaned.lstrip("/")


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
    headers: Sequence[Any],
    run_git: Callable[[Path, Sequence[str]], Any],
) -> list[_CochangeCommit]:
    min_ts = min(header.commit_epoch for header in headers)
    max_ts = max(header.commit_epoch for header in headers)
    since_iso = datetime.fromtimestamp(min_ts - _COCHANGE_WINDOW_SECONDS, tz=UTC).strftime(
        "%Y-%m-%dT%H:%M:%SZ"
    )
    until_iso = datetime.fromtimestamp(max_ts, tz=UTC).strftime("%Y-%m-%dT%H:%M:%SZ")
    res = run_git(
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
