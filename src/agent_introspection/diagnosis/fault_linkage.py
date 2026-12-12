"""AE-16 longitudinal symbol, feature, and test fault-linkage joiner.

Performs deterministic forward interval joins over ``24h``, ``7d``, and ``30d`` windows
strictly matching ``(commit_ts, commit_ts + W]`` (zero backward leakage) between AE-15
entity changes, telemetry failure events (AE-01/03/04/05), and subsequent git commits
(AE-11 reverts/fixups and subsequent AE-15 edits).
"""

from __future__ import annotations

from bisect import bisect_right
from collections import defaultdict
from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from datetime import UTC, datetime
from typing import Any, Final

WINDOW_SECONDS: Final[dict[str, int]] = {
    "24h": 24 * 3600,
    "7d": 7 * 86_400,
    "30d": 30 * 86_400,
}
WINDOW_NAMES: Final[tuple[str, ...]] = ("24h", "7d", "30d")

_EVENT_KIND_MAP: Final[dict[str, str]] = {
    "ae-01": "tool_failure",
    "ae_01": "tool_failure",
    "tool_failure": "tool_failure",
    "tool_error": "tool_failure",
    "edit_error": "tool_failure",
    "ae-03": "user_correction",
    "ae_03": "user_correction",
    "user_correction": "user_correction",
    "correction": "user_correction",
    "ae-04": "verify_failure",
    "ae_04": "verify_failure",
    "verify_failure": "verify_failure",
    "test_failure": "verify_failure",
    "ae-05": "build_error",
    "ae_05": "build_error",
    "build_error": "build_error",
    "runtime_error": "build_error",
    "compile_error": "build_error",
}


def parse_timestamp_utc(value: str | int | float | datetime) -> float:
    """Parse an ISO-8601 string, datetime, or epoch number into UTC epoch seconds."""
    if isinstance(value, datetime):
        dt = value if value.tzinfo is not None else value.replace(tzinfo=UTC)
        return dt.astimezone(UTC).timestamp()
    if isinstance(value, (int, float)) and not isinstance(value, bool):
        return float(value)
    if isinstance(value, str):
        text = value.strip()
        if not text:
            raise ValueError("Empty timestamp string")
        normalized = f"{text[:-1]}+00:00" if text.endswith(("Z", "z")) else text
        dt = datetime.fromisoformat(normalized)
        if dt.tzinfo is None:
            dt = dt.replace(tzinfo=UTC)
        return dt.astimezone(UTC).timestamp()
    raise TypeError(f"Unsupported timestamp type: {type(value).__name__}")


def format_timestamp_utc(epoch: float) -> str:
    """Format UTC epoch seconds as canonical ISO-8601 ``YYYY-MM-DDTHH:MM:SSZ``."""
    return datetime.fromtimestamp(epoch, tz=UTC).strftime("%Y-%m-%dT%H:%M:%SZ")


def _normalize_file_path(path: str) -> str:
    cleaned = path.strip().replace("\\", "/")
    while cleaned.startswith("./"):
        cleaned = cleaned[2:]
    return cleaned


def _normalize_event_kind(raw: str) -> str:
    key = raw.strip().lower().replace(" ", "_")
    if key not in _EVENT_KIND_MAP:
        raise ValueError(f"Unsupported telemetry failure event_kind: {raw!r}")
    return _EVENT_KIND_MAP[key]


def _coerce_bool(value: object, *, default: bool = False) -> bool:
    if isinstance(value, bool):
        return value
    if isinstance(value, (int, float)):
        return bool(value)
    if isinstance(value, str):
        return value.strip().lower() in {"1", "true", "yes", "y"}
    return default


def _coerce_int(value: object, *, default: int = 0) -> int:
    if isinstance(value, bool):
        return int(value)
    if isinstance(value, int):
        return value
    if isinstance(value, float):
        return int(value)
    if isinstance(value, str) and value.strip():
        return int(value.strip())
    return default


def _coerce_optional_int(value: object) -> int | None:
    if value is None or value == "":
        return None
    return _coerce_int(value)


def _coerce_str(value: object, *, default: str = "") -> str:
    if value is None:
        return default
    return str(value).strip()


@dataclass(frozen=True, slots=True)
class EntityChange:
    """Normalized AE-15 symbol/file change record with provenance."""

    project_bucket: str
    commit_sha: str
    commit_ts: str
    file_path: str
    qualified_name: str
    is_test_file: bool = False
    change_type: str = "modified"
    cognitive_delta: int = 0
    sloc_delta: int = 0
    gross_churn_lines: int | None = None
    session_id: str = ""
    harness: str = ""
    model: str = ""
    effort: str = ""
    post_compaction: bool = False
    commit_author_mode: str = "unmatched_commit"

    @classmethod
    def from_mapping(cls, data: Mapping[str, Any]) -> EntityChange:
        raw_ts = data.get("commit_ts", "")
        ts_str = format_timestamp_utc(parse_timestamp_utc(raw_ts))
        return cls(
            project_bucket=_coerce_str(data.get("project_bucket")),
            commit_sha=_coerce_str(data.get("commit_sha")),
            commit_ts=ts_str,
            file_path=_normalize_file_path(_coerce_str(data.get("file_path"))),
            qualified_name=_coerce_str(data.get("qualified_name")),
            is_test_file=_coerce_bool(data.get("is_test_file")),
            change_type=_coerce_str(data.get("change_type"), default="modified") or "modified",
            cognitive_delta=_coerce_int(data.get("cognitive_delta")),
            sloc_delta=_coerce_int(data.get("sloc_delta")),
            gross_churn_lines=_coerce_optional_int(data.get("gross_churn_lines")),
            session_id=_coerce_str(data.get("session_id")),
            harness=_coerce_str(data.get("harness")),
            model=_coerce_str(data.get("model")),
            effort=_coerce_str(data.get("effort")),
            post_compaction=_coerce_bool(data.get("post_compaction")),
            commit_author_mode=(
                _coerce_str(data.get("commit_author_mode"), default="unmatched_commit")
                or "unmatched_commit"
            ),
        )

    def churn_lines(self) -> int:
        if self.gross_churn_lines is not None:
            return max(0, self.gross_churn_lines)
        return abs(self.sloc_delta)

    def to_dict(self) -> dict[str, Any]:
        return {
            "project_bucket": self.project_bucket,
            "commit_sha": self.commit_sha,
            "commit_ts": self.commit_ts,
            "file_path": self.file_path,
            "qualified_name": self.qualified_name,
            "is_test_file": self.is_test_file,
            "change_type": self.change_type,
            "cognitive_delta": self.cognitive_delta,
            "sloc_delta": self.sloc_delta,
            "gross_churn_lines": self.gross_churn_lines,
            "session_id": self.session_id,
            "harness": self.harness,
            "model": self.model,
            "effort": self.effort,
            "post_compaction": self.post_compaction,
            "commit_author_mode": self.commit_author_mode,
        }


@dataclass(frozen=True, slots=True)
class TelemetryFailureEvent:
    """Normalized downstream telemetry failure event (AE-01/03/04/05)."""

    project_bucket: str
    file_path: str
    ts: str
    event_kind: str
    session_id: str = ""
    qualified_name: str = ""

    @classmethod
    def from_mapping(cls, data: Mapping[str, Any]) -> TelemetryFailureEvent:
        raw_ts = data.get("ts", "")
        ts_str = format_timestamp_utc(parse_timestamp_utc(raw_ts))
        return cls(
            project_bucket=_coerce_str(data.get("project_bucket")),
            file_path=_normalize_file_path(_coerce_str(data.get("file_path"))),
            ts=ts_str,
            event_kind=_normalize_event_kind(_coerce_str(data.get("event_kind"))),
            session_id=_coerce_str(data.get("session_id")),
            qualified_name=_coerce_str(data.get("qualified_name")),
        )


@dataclass(frozen=True, slots=True)
class GitFollowupCommit:
    """Normalized subsequent git commit record (AE-11 revert/fixup or follow-up edit)."""

    project_bucket: str
    commit_sha: str
    commit_ts: str
    file_path: str
    is_revert_or_fixup: bool = False
    churn_lines: int = 0
    session_id: str = ""
    qualified_name: str = ""
    touched_test_files: tuple[str, ...] = ()

    @classmethod
    def from_mapping(cls, data: Mapping[str, Any]) -> GitFollowupCommit:
        raw_ts = data.get("commit_ts", data.get("ts", ""))
        ts_str = format_timestamp_utc(parse_timestamp_utc(raw_ts))
        commit_kind = _coerce_str(data.get("commit_kind")).lower()
        revert_flag = (
            _coerce_bool(data.get("is_revert_or_fixup"))
            or _coerce_bool(data.get("is_revert"))
            or _coerce_bool(data.get("is_fixup"))
            or commit_kind in {"revert", "fixup"}
        )
        raw_tests = data.get("touched_test_files", ())
        test_files = (
            tuple(_normalize_file_path(_coerce_str(item)) for item in raw_tests if item)
            if isinstance(raw_tests, (list, tuple, set, frozenset))
            else ()
        )
        return cls(
            project_bucket=_coerce_str(data.get("project_bucket")),
            commit_sha=_coerce_str(data.get("commit_sha")),
            commit_ts=ts_str,
            file_path=_normalize_file_path(_coerce_str(data.get("file_path"))),
            is_revert_or_fixup=revert_flag,
            churn_lines=max(0, _coerce_int(data.get("churn_lines"))),
            session_id=_coerce_str(data.get("session_id")),
            qualified_name=_coerce_str(data.get("qualified_name")),
            touched_test_files=test_files,
        )


@dataclass(frozen=True, slots=True)
class WindowFaultCounts:
    """Aggregated forward fault counts for a single time window ``(commit_ts, commit_ts + W]``."""

    tool_failures: int = 0
    user_corrections: int = 0
    verify_failures: int = 0
    build_errors: int = 0
    reverts_or_fixups: int = 0
    followup_commits: int = 0
    rework_churn_lines: int = 0
    distinct_sessions_to_stabilize: int = 0

    @property
    def total_faults(self) -> int:
        return (
            self.tool_failures
            + self.user_corrections
            + self.verify_failures
            + self.build_errors
            + self.reverts_or_fixups
        )

    @property
    def has_fault(self) -> bool:
        return self.total_faults > 0

    def to_dict(self) -> dict[str, int]:
        return {
            "tool_failures": self.tool_failures,
            "user_corrections": self.user_corrections,
            "verify_failures": self.verify_failures,
            "build_errors": self.build_errors,
            "reverts_or_fixups": self.reverts_or_fixups,
            "followup_commits": self.followup_commits,
            "rework_churn_lines": self.rework_churn_lines,
            "distinct_sessions_to_stabilize": self.distinct_sessions_to_stabilize,
        }


@dataclass(frozen=True, slots=True)
class FaultLinkageRecord:
    """AE-16 per-entity longitudinal fault-linkage record."""

    project_bucket: str
    commit_sha: str
    commit_ts: str
    file_path: str
    qualified_name: str
    is_test_file: bool
    change_type: str
    cognitive_delta: int
    sloc_delta: int
    session_id: str
    harness: str
    model: str
    effort: str
    post_compaction: bool
    commit_author_mode: str
    window_24h: WindowFaultCounts
    window_7d: WindowFaultCounts
    window_30d: WindowFaultCounts
    complexity_ratchet_streak: int
    net_complexity_delta_30d: int
    test_maintenance_drag_7d: int
    test_maintenance_drag_30d: int

    def window_for(self, name: str) -> WindowFaultCounts:
        if name == "24h":
            return self.window_24h
        if name == "7d":
            return self.window_7d
        if name == "30d":
            return self.window_30d
        raise ValueError(f"Unknown window name: {name!r}")

    def to_dict(self) -> dict[str, Any]:
        return {
            "project_bucket": self.project_bucket,
            "commit_sha": self.commit_sha,
            "commit_ts": self.commit_ts,
            "file_path": self.file_path,
            "qualified_name": self.qualified_name,
            "is_test_file": self.is_test_file,
            "change_type": self.change_type,
            "cognitive_delta": self.cognitive_delta,
            "sloc_delta": self.sloc_delta,
            "session_id": self.session_id,
            "harness": self.harness,
            "model": self.model,
            "effort": self.effort,
            "post_compaction": self.post_compaction,
            "commit_author_mode": self.commit_author_mode,
            "windows": {
                "24h": self.window_24h.to_dict(),
                "7d": self.window_7d.to_dict(),
                "30d": self.window_30d.to_dict(),
            },
            "complexity_ratchet_streak": self.complexity_ratchet_streak,
            "net_complexity_delta_30d": self.net_complexity_delta_30d,
            "test_maintenance_drag_7d": self.test_maintenance_drag_7d,
            "test_maintenance_drag_30d": self.test_maintenance_drag_30d,
        }


@dataclass(frozen=True, slots=True)
class _TimedTelemetry:
    ts_epoch: float
    event_kind: str
    session_id: str
    qualified_name: str


@dataclass(frozen=True, slots=True)
class _MergedCommitFile:
    commit_sha: str
    ts_epoch: float
    is_revert_or_fixup: bool
    churn_lines: int
    session_id: str
    touched_test_files: frozenset[str]
    target_symbols: frozenset[str] | None = None


def _merge_target_symbols(
    existing: frozenset[str] | None, incoming: frozenset[str]
) -> frozenset[str]:
    if existing is None:
        return incoming
    if existing and incoming:
        return existing | incoming
    return frozenset()


@dataclass(frozen=True, slots=True)
class _TimedSymbolChange:
    ts_epoch: float
    commit_sha: str
    cognitive_delta: int


@dataclass(frozen=True, slots=True)
class _TimedTestTouch:
    ts_epoch: float
    commit_sha: str
    test_file: str


@dataclass(slots=True)
class _LinkageIndexes:
    telemetry_by_file: dict[tuple[str, str], tuple[list[float], list[_TimedTelemetry]]]
    commits_by_file: dict[tuple[str, str], tuple[list[float], list[_MergedCommitFile]]]
    symbols_by_key: dict[tuple[str, str, str], tuple[list[float], list[_TimedSymbolChange]]]
    tests_by_session: dict[tuple[str, str], tuple[list[float], list[_TimedTestTouch]]]


def _coerce_entity(item: EntityChange | Mapping[str, Any]) -> EntityChange:
    if isinstance(item, EntityChange):
        return EntityChange(
            project_bucket=item.project_bucket.strip(),
            commit_sha=item.commit_sha.strip(),
            commit_ts=format_timestamp_utc(parse_timestamp_utc(item.commit_ts)),
            file_path=_normalize_file_path(item.file_path),
            qualified_name=item.qualified_name.strip(),
            is_test_file=item.is_test_file,
            change_type=item.change_type.strip() or "modified",
            cognitive_delta=item.cognitive_delta,
            sloc_delta=item.sloc_delta,
            gross_churn_lines=item.gross_churn_lines,
            session_id=item.session_id.strip(),
            harness=item.harness.strip(),
            model=item.model.strip(),
            effort=item.effort.strip(),
            post_compaction=item.post_compaction,
            commit_author_mode=item.commit_author_mode.strip() or "unmatched_commit",
        )
    return EntityChange.from_mapping(item)


def _coerce_telemetry(item: TelemetryFailureEvent | Mapping[str, Any]) -> TelemetryFailureEvent:
    if isinstance(item, TelemetryFailureEvent):
        return TelemetryFailureEvent(
            project_bucket=item.project_bucket.strip(),
            file_path=_normalize_file_path(item.file_path),
            ts=format_timestamp_utc(parse_timestamp_utc(item.ts)),
            event_kind=_normalize_event_kind(item.event_kind),
            session_id=item.session_id.strip(),
            qualified_name=item.qualified_name.strip(),
        )
    return TelemetryFailureEvent.from_mapping(item)


def _coerce_commit(item: GitFollowupCommit | Mapping[str, Any]) -> GitFollowupCommit:
    if isinstance(item, GitFollowupCommit):
        return GitFollowupCommit(
            project_bucket=item.project_bucket.strip(),
            commit_sha=item.commit_sha.strip(),
            commit_ts=format_timestamp_utc(parse_timestamp_utc(item.commit_ts)),
            file_path=_normalize_file_path(item.file_path),
            is_revert_or_fixup=item.is_revert_or_fixup,
            churn_lines=max(0, item.churn_lines),
            session_id=item.session_id.strip(),
            qualified_name=item.qualified_name.strip(),
            touched_test_files=tuple(_normalize_file_path(p) for p in item.touched_test_files if p),
        )
    return GitFollowupCommit.from_mapping(item)


def _index_telemetry(
    events: Sequence[TelemetryFailureEvent],
) -> dict[tuple[str, str], tuple[list[float], list[_TimedTelemetry]]]:
    grouped: dict[tuple[str, str], list[_TimedTelemetry]] = defaultdict(list)
    for event in events:
        epoch = parse_timestamp_utc(event.ts)
        grouped[event.project_bucket, event.file_path].append(
            _TimedTelemetry(
                ts_epoch=epoch,
                event_kind=event.event_kind,
                session_id=event.session_id,
                qualified_name=event.qualified_name,
            )
        )
    indexed: dict[tuple[str, str], tuple[list[float], list[_TimedTelemetry]]] = {}
    for key, items in grouped.items():
        items.sort(key=lambda entry: entry.ts_epoch)
        indexed[key] = ([entry.ts_epoch for entry in items], items)
    return indexed


def _collect_commit_tests(
    entities: Sequence[EntityChange],
    commits: Sequence[GitFollowupCommit],
) -> dict[tuple[str, str], set[str]]:
    tests_by_commit: dict[tuple[str, str], set[str]] = defaultdict(set)
    for entity in entities:
        if entity.is_test_file and entity.commit_sha:
            tests_by_commit[entity.project_bucket, entity.commit_sha].add(entity.file_path)
    for commit in commits:
        if commit.commit_sha and commit.touched_test_files:
            tests_by_commit[commit.project_bucket, commit.commit_sha].update(
                commit.touched_test_files
            )
    return tests_by_commit


def _index_commits_by_file(
    entities: Sequence[EntityChange],
    commits: Sequence[GitFollowupCommit],
    tests_by_commit: Mapping[tuple[str, str], set[str]],
) -> dict[tuple[str, str], tuple[list[float], list[_MergedCommitFile]]]:
    entity_agg: dict[tuple[str, str, str], list[Any]] = {}
    for entity in entities:
        key = (entity.project_bucket, entity.file_path, entity.commit_sha)
        epoch = parse_timestamp_utc(entity.commit_ts)
        if key not in entity_agg:
            entity_agg[key] = [epoch, 0, entity.session_id]
        entity_agg[key][1] += entity.churn_lines()
        if not entity_agg[key][2] and entity.session_id:
            entity_agg[key][2] = entity.session_id

    merged: dict[tuple[str, str, str], _MergedCommitFile] = {}
    for (bucket, file_path, sha), (epoch, churn, session_id) in entity_agg.items():
        merged[bucket, file_path, sha] = _MergedCommitFile(
            commit_sha=sha,
            ts_epoch=epoch,
            is_revert_or_fixup=False,
            churn_lines=churn,
            session_id=session_id,
            touched_test_files=frozenset(tests_by_commit.get((bucket, sha), ())),
        )

    for commit in commits:
        key = (commit.project_bucket, commit.file_path, commit.commit_sha)
        epoch = parse_timestamp_utc(commit.commit_ts)
        tests = frozenset(tests_by_commit.get((commit.project_bucket, commit.commit_sha), ()))
        targets = frozenset((commit.qualified_name,)) if commit.qualified_name else frozenset()
        existing = merged.get(key)
        if existing is None:
            merged[key] = _MergedCommitFile(
                commit_sha=commit.commit_sha,
                ts_epoch=epoch,
                is_revert_or_fixup=commit.is_revert_or_fixup,
                churn_lines=commit.churn_lines,
                session_id=commit.session_id,
                touched_test_files=tests,
                target_symbols=targets,
            )
        else:
            merged[key] = _MergedCommitFile(
                commit_sha=commit.commit_sha,
                ts_epoch=existing.ts_epoch,
                is_revert_or_fixup=existing.is_revert_or_fixup or commit.is_revert_or_fixup,
                churn_lines=commit.churn_lines if commit.churn_lines > 0 else existing.churn_lines,
                session_id=existing.session_id or commit.session_id,
                touched_test_files=existing.touched_test_files | tests,
                target_symbols=_merge_target_symbols(existing.target_symbols, targets),
            )

    by_file: dict[tuple[str, str], list[_MergedCommitFile]] = defaultdict(list)
    for (bucket, file_path, _sha), record in merged.items():
        by_file[bucket, file_path].append(record)

    indexed: dict[tuple[str, str], tuple[list[float], list[_MergedCommitFile]]] = {}
    for file_key, items in by_file.items():
        items.sort(key=lambda entry: (entry.ts_epoch, entry.commit_sha))
        indexed[file_key] = ([entry.ts_epoch for entry in items], items)
    return indexed


def _index_symbols(
    entities: Sequence[EntityChange],
) -> dict[tuple[str, str, str], tuple[list[float], list[_TimedSymbolChange]]]:
    grouped: dict[tuple[str, str, str], list[_TimedSymbolChange]] = defaultdict(list)
    for entity in entities:
        key = (entity.project_bucket, entity.file_path, entity.qualified_name)
        grouped[key].append(
            _TimedSymbolChange(
                ts_epoch=parse_timestamp_utc(entity.commit_ts),
                commit_sha=entity.commit_sha,
                cognitive_delta=entity.cognitive_delta,
            )
        )
    indexed: dict[tuple[str, str, str], tuple[list[float], list[_TimedSymbolChange]]] = {}
    for key, items in grouped.items():
        items.sort(key=lambda entry: (entry.ts_epoch, entry.commit_sha))
        indexed[key] = ([entry.ts_epoch for entry in items], items)
    return indexed


def _index_tests_by_session(
    entities: Sequence[EntityChange],
    commits: Sequence[GitFollowupCommit],
) -> dict[tuple[str, str], tuple[list[float], list[_TimedTestTouch]]]:
    grouped: dict[tuple[str, str], list[_TimedTestTouch]] = defaultdict(list)
    for entity in entities:
        if entity.is_test_file and entity.session_id:
            grouped[entity.project_bucket, entity.session_id].append(
                _TimedTestTouch(
                    ts_epoch=parse_timestamp_utc(entity.commit_ts),
                    commit_sha=entity.commit_sha,
                    test_file=entity.file_path,
                )
            )
    for commit in commits:
        if commit.session_id and commit.touched_test_files:
            epoch = parse_timestamp_utc(commit.commit_ts)
            for test_file in commit.touched_test_files:
                grouped[commit.project_bucket, commit.session_id].append(
                    _TimedTestTouch(
                        ts_epoch=epoch,
                        commit_sha=commit.commit_sha,
                        test_file=test_file,
                    )
                )
    indexed: dict[tuple[str, str], tuple[list[float], list[_TimedTestTouch]]] = {}
    for key, items in grouped.items():
        items.sort(key=lambda entry: (entry.ts_epoch, entry.commit_sha, entry.test_file))
        indexed[key] = ([entry.ts_epoch for entry in items], items)
    return indexed


def _slice_forward[T](
    bucket_entry: tuple[list[float], list[T]] | None,
    start_exclusive: float,
    end_inclusive: float,
) -> list[T]:
    if bucket_entry is None:
        return []
    epochs, items = bucket_entry
    lo = bisect_right(epochs, start_exclusive)
    hi = bisect_right(epochs, end_inclusive)
    return items[lo:hi]


def _compute_window_counts(
    entity: EntityChange,
    commit_epoch: float,
    window_sec: int,
    indexes: _LinkageIndexes,
) -> tuple[WindowFaultCounts, list[_MergedCommitFile]]:
    end_epoch = commit_epoch + window_sec
    file_key = (entity.project_bucket, entity.file_path)
    telemetry_slice = _slice_forward(
        indexes.telemetry_by_file.get(file_key), commit_epoch, end_epoch
    )
    commit_slice = [
        item
        for item in _slice_forward(indexes.commits_by_file.get(file_key), commit_epoch, end_epoch)
        if item.commit_sha != entity.commit_sha
        and (not item.target_symbols or entity.qualified_name in item.target_symbols)
    ]

    counts = {
        "tool_failure": 0,
        "user_correction": 0,
        "verify_failure": 0,
        "build_error": 0,
    }
    sessions: set[str] = set()
    for event in telemetry_slice:
        if event.qualified_name and event.qualified_name != entity.qualified_name:
            continue
        counts[event.event_kind] += 1
        if event.session_id:
            sessions.add(event.session_id)

    reverts = 0
    churn = 0
    for commit in commit_slice:
        if commit.is_revert_or_fixup:
            reverts += 1
        churn += commit.churn_lines
        if commit.session_id:
            sessions.add(commit.session_id)

    window_counts = WindowFaultCounts(
        tool_failures=counts["tool_failure"],
        user_corrections=counts["user_correction"],
        verify_failures=counts["verify_failure"],
        build_errors=counts["build_error"],
        reverts_or_fixups=reverts,
        followup_commits=len(commit_slice),
        rework_churn_lines=churn,
        distinct_sessions_to_stabilize=len(sessions),
    )
    return window_counts, commit_slice


def _compute_complexity_ratchet(
    entity: EntityChange,
    commit_epoch: float,
    indexes: _LinkageIndexes,
) -> tuple[int, int]:
    """Compute forward complexity ratchet streak and 30d net delta.

    Evaluates strictly over ``(commit_ts, commit_ts + 30d]``.

    ``complexity_ratchet_streak`` counts consecutive subsequent commits on the same
    ``(project_bucket, file_path, qualified_name)`` within 30 days whose
    ``cognitive_delta > 0`` before any non-increasing/refactoring commit occurs.
    ``net_complexity_delta_30d`` sums ``cognitive_delta`` across all subsequent
    commits on that symbol within ``(commit_ts, commit_ts + 30d]``.
    """
    sym_key = (entity.project_bucket, entity.file_path, entity.qualified_name)
    subsequent = [
        item
        for item in _slice_forward(
            indexes.symbols_by_key.get(sym_key),
            commit_epoch,
            commit_epoch + WINDOW_SECONDS["30d"],
        )
        if item.commit_sha != entity.commit_sha
    ]
    net_delta = sum(item.cognitive_delta for item in subsequent)
    streak = 0
    for item in subsequent:
        if item.cognitive_delta > 0:
            streak += 1
        else:
            break
    return streak, net_delta


def _compute_test_maintenance_drag(
    entity: EntityChange,
    commit_epoch: float,
    window_sec: int,
    followup_commits: Sequence[_MergedCommitFile],
    indexes: _LinkageIndexes,
) -> int:
    if entity.is_test_file:
        return 0
    end_epoch = commit_epoch + window_sec
    rewritten_tests: set[str] = set()
    relevant_sessions: set[str] = set()
    if entity.session_id:
        relevant_sessions.add(entity.session_id)

    for commit in followup_commits:
        rewritten_tests.update(commit.touched_test_files)
        if commit.session_id:
            relevant_sessions.add(commit.session_id)

    for session_id in relevant_sessions:
        touches = _slice_forward(
            indexes.tests_by_session.get((entity.project_bucket, session_id)),
            commit_epoch,
            end_epoch,
        )
        for touch in touches:
            if touch.commit_sha != entity.commit_sha:
                rewritten_tests.add(touch.test_file)

    return len(rewritten_tests)


def _build_linkage_record(
    entity: EntityChange,
    indexes: _LinkageIndexes,
) -> FaultLinkageRecord:
    commit_epoch = parse_timestamp_utc(entity.commit_ts)
    w24, _ = _compute_window_counts(entity, commit_epoch, WINDOW_SECONDS["24h"], indexes)
    w7, commits_7d = _compute_window_counts(entity, commit_epoch, WINDOW_SECONDS["7d"], indexes)
    w30, commits_30d = _compute_window_counts(entity, commit_epoch, WINDOW_SECONDS["30d"], indexes)
    streak, net_delta_30d = _compute_complexity_ratchet(entity, commit_epoch, indexes)
    drag_7d = _compute_test_maintenance_drag(
        entity, commit_epoch, WINDOW_SECONDS["7d"], commits_7d, indexes
    )
    drag_30d = _compute_test_maintenance_drag(
        entity, commit_epoch, WINDOW_SECONDS["30d"], commits_30d, indexes
    )
    return FaultLinkageRecord(
        project_bucket=entity.project_bucket,
        commit_sha=entity.commit_sha,
        commit_ts=entity.commit_ts,
        file_path=entity.file_path,
        qualified_name=entity.qualified_name,
        is_test_file=entity.is_test_file,
        change_type=entity.change_type,
        cognitive_delta=entity.cognitive_delta,
        sloc_delta=entity.sloc_delta,
        session_id=entity.session_id,
        harness=entity.harness,
        model=entity.model,
        effort=entity.effort,
        post_compaction=entity.post_compaction,
        commit_author_mode=entity.commit_author_mode,
        window_24h=w24,
        window_7d=w7,
        window_30d=w30,
        complexity_ratchet_streak=streak,
        net_complexity_delta_30d=net_delta_30d,
        test_maintenance_drag_7d=drag_7d,
        test_maintenance_drag_30d=drag_30d,
    )


def link_faults(
    entity_changes: Sequence[EntityChange | Mapping[str, Any]],
    telemetry_events: Sequence[TelemetryFailureEvent | Mapping[str, Any]] = (),
    followup_commits: Sequence[GitFollowupCommit | Mapping[str, Any]] = (),
) -> list[FaultLinkageRecord]:
    """Join AE-15 entity changes forward over 24h, 7d, and 30d against failures and git commits."""
    entities = [_coerce_entity(item) for item in entity_changes]
    telemetry = [_coerce_telemetry(item) for item in telemetry_events]
    commits = [_coerce_commit(item) for item in followup_commits]

    tests_by_commit = _collect_commit_tests(entities, commits)
    indexes = _LinkageIndexes(
        telemetry_by_file=_index_telemetry(telemetry),
        commits_by_file=_index_commits_by_file(entities, commits, tests_by_commit),
        symbols_by_key=_index_symbols(entities),
        tests_by_session=_index_tests_by_session(entities, commits),
    )
    return [_build_linkage_record(entity, indexes) for entity in entities]


def _rate(numerator: int, denominator: int) -> float:
    return round(numerator / denominator, 6) if denominator > 0 else 0.0


def _is_window_complete(
    rec: FaultLinkageRecord,
    window_name: str,
    cutoff_epoch: float | None,
) -> bool:
    if cutoff_epoch is None:
        return True
    return parse_timestamp_utc(rec.commit_ts) + WINDOW_SECONDS[window_name] <= cutoff_epoch


_TELEMETRY_DEPENDENT_WINDOW_FIELDS = (
    "entities_with_any_fault",
    "any_fault_rate",
    "tool_failures",
    "tool_failure_rate",
    "user_corrections",
    "user_correction_rate",
    "verify_failures",
    "verify_failure_rate",
    "build_errors",
    "build_error_rate",
    "mean_sessions_to_stabilize",
)


def _summarize_window_slice(
    records: Sequence[FaultLinkageRecord],
    window_name: str,
    *,
    cutoff_epoch: float | None = None,
    telemetry_measured: bool = True,
) -> dict[str, Any]:
    eligible = [rec for rec in records if _is_window_complete(rec, window_name, cutoff_epoch)]
    count = len(eligible)
    excluded = len(records) - count
    windows = [rec.window_for(window_name) for rec in eligible]
    any_fault = sum(1 for win in windows if win.has_fault)
    tool_fail_entities = sum(1 for win in windows if win.tool_failures > 0)
    correction_entities = sum(1 for win in windows if win.user_corrections > 0)
    verify_entities = sum(1 for win in windows if win.verify_failures > 0)
    build_entities = sum(1 for win in windows if win.build_errors > 0)
    revert_entities = sum(1 for win in windows if win.reverts_or_fixups > 0)
    followup_entities = sum(1 for win in windows if win.followup_commits > 0)
    total_churn = sum(win.rework_churn_lines for win in windows)
    total_sessions = sum(win.distinct_sessions_to_stabilize for win in windows)
    summary: dict[str, Any] = {
        "eligible_entities": count,
        "excluded_incomplete_window": excluded,
        "entities_with_any_fault": any_fault,
        "any_fault_rate": _rate(any_fault, count),
        "tool_failures": sum(win.tool_failures for win in windows),
        "tool_failure_rate": _rate(tool_fail_entities, count),
        "user_corrections": sum(win.user_corrections for win in windows),
        "user_correction_rate": _rate(correction_entities, count),
        "verify_failures": sum(win.verify_failures for win in windows),
        "verify_failure_rate": _rate(verify_entities, count),
        "build_errors": sum(win.build_errors for win in windows),
        "build_error_rate": _rate(build_entities, count),
        "reverts_or_fixups": sum(win.reverts_or_fixups for win in windows),
        "revert_or_fixup_rate": _rate(revert_entities, count),
        "followup_commits": sum(win.followup_commits for win in windows),
        "followup_commit_rate": _rate(followup_entities, count),
        "rework_churn_lines": total_churn,
        "mean_rework_churn_lines": _rate(total_churn, count),
        "mean_sessions_to_stabilize": _rate(total_sessions, count),
    }
    if not telemetry_measured:
        summary.update(dict.fromkeys(_TELEMETRY_DEPENDENT_WINDOW_FIELDS))
    return summary


def _summarize_group(
    records: Sequence[FaultLinkageRecord],
    *,
    cutoff_epoch: float | None = None,
    telemetry_measured: bool = True,
) -> dict[str, Any]:
    count = len(records)
    ratcheted = sum(1 for rec in records if rec.complexity_ratchet_streak > 0)
    eligible_7d = [rec for rec in records if _is_window_complete(rec, "7d", cutoff_epoch)]
    eligible_30d = [rec for rec in records if _is_window_complete(rec, "30d", cutoff_epoch)]
    return {
        "entity_count": count,
        "windows": {
            name: _summarize_window_slice(
                records, name, cutoff_epoch=cutoff_epoch, telemetry_measured=telemetry_measured
            )
            for name in WINDOW_NAMES
        },
        "ratchet_rate": _rate(ratcheted, count),
        "mean_ratchet_streak": _rate(sum(rec.complexity_ratchet_streak for rec in records), count),
        "mean_net_complexity_delta_30d": _rate(
            sum(rec.net_complexity_delta_30d for rec in eligible_30d), len(eligible_30d)
        ),
        "mean_test_maintenance_drag_7d": _rate(
            sum(rec.test_maintenance_drag_7d for rec in eligible_7d), len(eligible_7d)
        ),
        "mean_test_maintenance_drag_30d": _rate(
            sum(rec.test_maintenance_drag_30d for rec in eligible_30d), len(eligible_30d)
        ),
    }


def summarize_fault_linkage(
    records: Sequence[FaultLinkageRecord],
    *,
    observation_cutoff: str | int | float | datetime | None = None,
    telemetry_measured: bool = True,
) -> dict[str, Any]:
    """Stratify AE-16 fault rates by ``(change_type, model, effort, harness, post_compaction)``."""
    cutoff_epoch = (
        parse_timestamp_utc(observation_cutoff) if observation_cutoff is not None else None
    )
    groups: dict[tuple[str, str, str, str, bool], list[FaultLinkageRecord]] = defaultdict(list)
    for rec in records:
        key = (rec.change_type, rec.model, rec.effort, rec.harness, rec.post_compaction)
        groups[key].append(rec)

    strata: list[dict[str, Any]] = []
    for key in sorted(groups):
        change_type, model, effort, harness, post_compaction = key
        strata.append({
            "change_type": change_type,
            "model": model,
            "effort": effort,
            "harness": harness,
            "post_compaction": post_compaction,
            **_summarize_group(
                groups[key], cutoff_epoch=cutoff_epoch, telemetry_measured=telemetry_measured
            ),
        })

    result: dict[str, Any] = {
        "total_entities": len(records),
        "overall": _summarize_group(
            records, cutoff_epoch=cutoff_epoch, telemetry_measured=telemetry_measured
        ),
        "by_stratum": strata,
    }
    if cutoff_epoch is not None:
        result["observation_cutoff"] = format_timestamp_utc(cutoff_epoch)
    return result
