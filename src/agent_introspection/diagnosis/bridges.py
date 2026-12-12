"""P5-safe metadata-only external bridges for Diagnosis v2 (AE-01/03/10/11/12/17).

All bridges strictly extract allowlisted numeric, boolean, timestamp, and short
categorical/ID metadata. Raw prompt text, assistant prose, review comment bodies,
code diffs, secrets, and unredacted personal home paths are never returned, stored,
or logged.
"""

from __future__ import annotations

import hashlib
import json
import math
import re
import sqlite3
import subprocess
from collections import Counter, defaultdict
from collections.abc import Callable, Mapping, Sequence
from contextlib import closing
from dataclasses import dataclass, field
from pathlib import Path, PurePosixPath
from typing import Any, Final

from agent_introspection.diagnosis.fault_linkage import format_timestamp_utc, parse_timestamp_utc
from agent_introspection.facts.project_buckets import normalize_path, normalize_repo_key_fallback
from agent_introspection.facts.store import _run_local_command as run_local_command

type CommandRunner = Callable[[Sequence[str]], str]
type _EpochBounds = tuple[float | None, float | None]

_MAX_META_LEN: Final[int] = 128
_SAFE_IDENT_RE: Final[re.Pattern[str]] = re.compile(r"^[A-Za-z_][A-Za-z0-9_]*$")
_REPO_SLUG_RE: Final[re.Pattern[str]] = re.compile(r"^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$")
_DATE_STEM_RE: Final[re.Pattern[str]] = re.compile(r"^\d{4}-\d{2}-\d{2}$")
_HOME_PATH_RE: Final[re.Pattern[str]] = re.compile(
    r"(?:/Users/[^/\s]+|/home/[^/\s]+|[A-Za-z]:\\Users\\[^\\\s]+)"
)
_SECRET_TOKEN_RE: Final[re.Pattern[str]] = re.compile(
    r"(?:sk-[A-Za-z0-9_-]{8,}|gh[pousr]_[A-Za-z0-9]{12,}|github_pat_[A-Za-z0-9_]{12,}"
    r"|xox[baprs]-[A-Za-z0-9-]{8,}|AKIA[0-9A-Z]{12,}|Bearer\s+\S+|-----BEGIN\s+[A-Z ]+-----)"
)

_EDIT_TOOL_NAMES: Final[frozenset[str]] = frozenset({
    "edit",
    "multiedit",
    "write",
    "notebookedit",
    "apply_patch",
    "patch",
})
_INTERRUPT_TYPES: Final[frozenset[str]] = frozenset({
    "interrupt",
    "user_interrupt",
    "turn_aborted",
    "abort",
    "terminal_interrupt",
})
_INTERRUPT_STOP_REASONS: Final[frozenset[str]] = frozenset({
    "interrupted",
    "aborted",
    "user_abort",
    "user_interrupt",
})
_CC_INTERRUPT_PREFIX: Final[str] = "[Request interrupted by user"

_GH_CHECK_CONCLUSIONS: Final[frozenset[str]] = frozenset({
    "success",
    "failure",
    "neutral",
    "cancelled",
    "skipped",
    "timed_out",
    "action_required",
    "stale",
    "startup_failure",
    "pending",
})

_RAILS_SQLITE_COLUMNS: Final[dict[str, tuple[str, ...]]] = {
    "ts": ("ts", "timestamp", "created_at", "event_ts", "time"),
    "project_bucket": ("project_bucket", "repo_dir", "repo_path", "workdir", "cwd", "repo"),
    "session_id": ("session_id", "conversation_id", "session"),
    "rule_id": ("rule_id", "rule", "policy_id", "policy"),
    "decision": ("decision", "action", "outcome", "verdict"),
    "hook_event": ("hook_event", "event", "hook", "event_name"),
    "latency_ms": ("latency_ms", "duration_ms", "elapsed_ms"),
}

_HARNESS_ALIASES: Final[dict[str, str]] = {
    "cc": "claude-code",
    "claude": "claude-code",
    "claude-code": "claude-code",
    "claude_code": "claude-code",
    "omp": "oh-my-pi",
    "oh-my-pi": "oh-my-pi",
    "oh_my_pi": "oh-my-pi",
}


def _sanitize_meta_str(value: object, *, default: str = "", lower: bool = False) -> str:
    if value is None or isinstance(value, (dict, list, tuple, set)):
        return default
    raw = str(value).replace("\r", " ").replace("\n", " ").strip()
    if not raw:
        return default
    if _SECRET_TOKEN_RE.search(raw) or _HOME_PATH_RE.search(raw):
        return "[redacted]"
    capped = raw[:_MAX_META_LEN]
    return capped.lower() if lower else capped


def _coerce_optional_float(value: object) -> float | None:
    if value is None or isinstance(value, bool) or value == "":
        return None
    if isinstance(value, (int, float)):
        return round(float(value), 4)
    if isinstance(value, str):
        try:
            return round(float(value.strip()), 4)
        except ValueError:
            return None
    return None


def _coerce_bool(value: object) -> bool:
    if isinstance(value, bool):
        return value
    if isinstance(value, (int, float)):
        return bool(value)
    if isinstance(value, str):
        return value.strip().lower() in {"1", "true", "yes", "y"}
    return False


def _parse_optional_ts(value: str | None) -> float | None:
    if value is None or not value.strip():
        return None
    return parse_timestamp_utc(value)


def _parse_epoch_bounds(since: str | None, until: str | None) -> _EpochBounds:
    return (_parse_optional_ts(since), _parse_optional_ts(until))


def _within_bounds(epoch: float, bounds: _EpochBounds) -> bool:
    since_epoch, until_epoch = bounds
    return (since_epoch is None or epoch >= since_epoch) and (
        until_epoch is None or epoch <= until_epoch
    )


def _extract_ts_epoch(
    record: Mapping[str, Any],
    keys: tuple[str, ...],
    *,
    fallback_iso: str | None = None,
) -> tuple[float, str] | None:
    for key in keys:
        raw = record.get(key)
        if raw is None or raw == "":
            continue
        try:
            epoch = parse_timestamp_utc(raw)
        except (TypeError, ValueError):
            continue
        return epoch, format_timestamp_utc(epoch)
    if fallback_iso is not None:
        try:
            epoch = parse_timestamp_utc(fallback_iso)
        except (TypeError, ValueError):
            return None
        return epoch, format_timestamp_utc(epoch)
    return None


def _normalize_bucket(raw: object) -> str:
    if raw is None or isinstance(raw, (dict, list, tuple)):
        return "unattributed"
    text = str(raw).strip()
    if not text or _SECRET_TOKEN_RE.search(text):
        return "unattributed"
    is_path = "/" in text or "\\" in text or bool(_HOME_PATH_RE.search(text))
    matched = normalize_path(text) if is_path else normalize_repo_key_fallback(text)
    if matched is not None:
        candidate = matched[0]
        if "/" in candidate or "\\" in candidate or _HOME_PATH_RE.search(candidate):
            return "unattributed"
        return _sanitize_meta_str(candidate, default="unattributed")
    if is_path:
        return "unattributed"
    return _sanitize_meta_str(text, default="unattributed")


def _first_present(record: Mapping[str, Any], keys: tuple[str, ...]) -> object:
    for key in keys:
        if key in record and record[key] is not None and record[key] != "":
            return record[key]
    return None


def _expand_source_paths(
    paths: Sequence[Path],
    suffixes: frozenset[str],
) -> tuple[list[Path], int]:
    found: list[Path] = []
    missing = 0
    for path in paths:
        if not path.exists():
            missing += 1
            continue
        if path.is_dir():
            matched = sorted(
                child
                for child in path.rglob("*")
                if child.is_file() and child.suffix.lower() in suffixes
            )
            if not matched:
                missing += 1
            else:
                found.extend(matched)
        elif path.is_file():
            found.append(path)
        else:
            missing += 1
    return found, missing


def _source_status(found: int, missing: int) -> str:
    if found == 0:
        return "missing"
    if missing > 0:
        return "partial"
    return "ok"


def _extract_rails_event(
    row: Mapping[str, Any],
    bounds: _EpochBounds,
) -> dict[str, Any] | None:
    parsed_ts = _extract_ts_epoch(row, ("ts", "timestamp", "created_at", "event_ts", "time"))
    if parsed_ts is None:
        return None
    epoch, ts_iso = parsed_ts
    if not _within_bounds(epoch, bounds):
        return None
    bucket_raw = _first_present(
        row, ("project_bucket", "repo_dir", "repoDir", "repo_path", "workdir", "cwd", "repo")
    )
    return {
        "ts": ts_iso,
        "project_bucket": _normalize_bucket(bucket_raw),
        "session_id": _sanitize_meta_str(
            _first_present(row, ("session_id", "sessionId", "conversation_id", "session"))
        ),
        "rule_id": _sanitize_meta_str(
            _first_present(row, ("rule_id", "ruleId", "rule", "policy_id", "policy"))
        ),
        "decision": _sanitize_meta_str(
            _first_present(row, ("decision", "action", "outcome", "verdict")),
            default="unknown",
            lower=True,
        ),
        "hook_event": _sanitize_meta_str(
            _first_present(row, ("hook_event", "hookEvent", "event", "hook", "event_name"))
        ),
        "latency_ms": _coerce_optional_float(
            _first_present(row, ("latency_ms", "latencyMs", "duration_ms", "durationMs"))
        ),
    }


def _read_rails_jsonl(path: Path, bounds: _EpochBounds) -> tuple[list[dict[str, Any]], int]:
    events: list[dict[str, Any]] = []
    malformed = 0
    with path.open("r", encoding="utf-8", errors="replace") as handle:
        for line in handle:
            stripped = line.strip()
            if not stripped:
                continue
            try:
                payload = json.loads(stripped)
            except json.JSONDecodeError:
                malformed += 1
                continue
            if not isinstance(payload, Mapping):
                malformed += 1
                continue
            event = _extract_rails_event(payload, bounds)
            if event is not None:
                events.append(event)
    return events, malformed


def _resolve_sqlite_columns(columns: Sequence[str]) -> dict[str, str]:
    lowered = {col.lower(): col for col in columns}
    resolved: dict[str, str] = {}
    for target, candidates in _RAILS_SQLITE_COLUMNS.items():
        for candidate in candidates:
            if candidate in lowered and _SAFE_IDENT_RE.match(lowered[candidate]):
                resolved[target] = lowered[candidate]
                break
    return resolved


def _query_rails_sqlite(
    conn: sqlite3.Connection,
    bounds: _EpochBounds,
) -> list[dict[str, Any]]:
    events: list[dict[str, Any]] = []
    table_rows = conn.execute("SELECT name FROM sqlite_master WHERE type = 'table'").fetchall()
    tables = [
        row[0] for row in table_rows if isinstance(row[0], str) and _SAFE_IDENT_RE.match(row[0])
    ]
    for table in tables:
        col_rows = conn.execute(f'PRAGMA table_info("{table}")').fetchall()
        col_names = [str(row[1]) for row in col_rows]
        mapping = _resolve_sqlite_columns(col_names)
        if "ts" not in mapping or not ({"decision", "rule_id"} & mapping.keys()):
            continue
        targets = list(mapping.keys())
        select_cols = ", ".join(f'"{mapping[key]}"' for key in targets)
        for row in conn.execute(f'SELECT {select_cols} FROM "{table}"'):
            as_dict = dict(zip(targets, row, strict=True))
            event = _extract_rails_event(as_dict, bounds)
            if event is not None:
                events.append(event)
    return events


def _read_rails_sqlite(path: Path, bounds: _EpochBounds) -> tuple[list[dict[str, Any]], int]:
    uri = f"file:{path.as_posix()}?mode=ro"
    try:
        conn = sqlite3.connect(uri, uri=True)
    except sqlite3.Error:
        return [], 1

    with closing(conn):
        try:
            return _query_rails_sqlite(conn, bounds), 0
        except sqlite3.Error:
            return [], 1


def read_agent_rails_events(
    paths: Sequence[Path],
    *,
    since: str | None = None,
    until: str | None = None,
) -> dict[str, Any]:
    """Read local agent-rails JSONL or SQLite audit logs (AE-12, strictly metadata-only)."""
    bounds = _parse_epoch_bounds(since, until)
    sqlite_suffixes = frozenset({".db", ".sqlite", ".sqlite3"})
    all_suffixes = sqlite_suffixes | frozenset({".jsonl", ".ndjson", ".log"})
    resolved_files, missing = _expand_source_paths(paths, all_suffixes)

    events: list[dict[str, Any]] = []
    malformed = 0
    for file_path in resolved_files:
        if file_path.suffix.lower() in sqlite_suffixes:
            file_events, bad = _read_rails_sqlite(file_path, bounds)
        else:
            file_events, bad = _read_rails_jsonl(file_path, bounds)
        events.extend(file_events)
        malformed += bad

    events.sort(
        key=lambda item: (item["ts"], item["session_id"], item["rule_id"], item["decision"])
    )
    return {
        "bridge": "agent_rails",
        "anchor": "AE-12",
        "status": _source_status(len(resolved_files), missing),
        "sources_requested": len(paths),
        "sources_found": len(resolved_files),
        "sources_missing": missing,
        "malformed_rows": malformed,
        "event_count": len(events),
        "events": events,
        "summary": {
            "by_decision": dict(sorted(Counter(e["decision"] for e in events).items())),
            "by_rule_id": dict(
                sorted(Counter(e["rule_id"] for e in events if e["rule_id"]).items())
            ),
            "by_hook_event": dict(
                sorted(Counter(e["hook_event"] for e in events if e["hook_event"]).items())
            ),
        },
    }


def _extract_jev_row(
    row: Mapping[str, Any],
    *,
    default_policy: str,
    fallback_iso: str | None,
    bounds: _EpochBounds,
) -> tuple[dict[str, Any], str] | None:
    parsed_ts = _extract_ts_epoch(
        row, ("ts", "timestamp", "created_at", "time"), fallback_iso=fallback_iso
    )
    if parsed_ts is None:
        return None
    epoch, ts_iso = parsed_ts
    if not _within_bounds(epoch, bounds):
        return None
    raw_label = _first_present(row, ("label", "human_label", "ground_truth", "predicted_label"))
    label_val = _sanitize_meta_str(raw_label) if raw_label is not None else None
    event_id = _sanitize_meta_str(_first_present(row, ("event_id", "audit_id", "id")))
    record = {
        "ts": ts_iso,
        "policy": _sanitize_meta_str(
            _first_present(row, ("policy", "policy_name", "guard")),
            default=default_policy,
        ),
        "decision": _sanitize_meta_str(
            _first_present(row, ("decision", "action", "verdict", "outcome")),
            default="unknown",
            lower=True,
        ),
        "score": _coerce_optional_float(
            _first_present(row, ("score", "confidence", "probability"))
        ),
        "label": label_val or None,
        "shadow_mode": _coerce_bool(
            _first_present(row, ("shadow_mode", "shadowMode", "shadow", "dry_run"))
        ),
        "latency_ms": _coerce_optional_float(
            _first_present(row, ("latency_ms", "latencyMs", "duration_ms", "durationMs"))
        ),
    }
    return record, event_id


def _read_jev_jsonl_file(
    file_path: Path,
    default_policy: str,
    bounds: _EpochBounds,
) -> tuple[list[tuple[dict[str, Any], str]], int]:
    fallback_iso = f"{file_path.stem}T00:00:00Z" if _DATE_STEM_RE.match(file_path.stem) else None
    rows: list[tuple[dict[str, Any], str]] = []
    malformed = 0
    with file_path.open("r", encoding="utf-8", errors="replace") as handle:
        for line in handle:
            stripped = line.strip()
            if not stripped:
                continue
            try:
                payload = json.loads(stripped)
            except json.JSONDecodeError:
                malformed += 1
                continue
            if not isinstance(payload, Mapping):
                malformed += 1
                continue
            extracted = _extract_jev_row(
                payload,
                default_policy=default_policy,
                fallback_iso=fallback_iso,
                bounds=bounds,
            )
            if extracted is not None:
                rows.append(extracted)
    return rows, malformed


def read_jev_guard_audit(
    root_dir: Path,
    *,
    since: str | None = None,
    until: str | None = None,
) -> dict[str, Any]:
    """Read jev-guard daily policy audit logs and labels.jsonl (AE-12/AE-17, metadata-only)."""
    bounds = _parse_epoch_bounds(since, until)
    if not root_dir.exists() or not root_dir.is_dir():
        return {
            "bridge": "jev_guard",
            "anchor": "AE-12/AE-17",
            "status": "missing",
            "sources_found": 0,
            "sources_missing": 1,
            "malformed_rows": 0,
            "event_count": 0,
            "label_count": 0,
            "events": [],
            "labels": [],
            "summary": {
                "by_policy": {},
                "by_decision": {},
                "shadow_count": 0,
                "enforced_count": 0,
            },
        }

    jsonl_files = sorted(path for path in root_dir.rglob("*.jsonl") if path.is_file())
    raw_events: list[tuple[dict[str, Any], str]] = []
    labels: list[dict[str, Any]] = []
    labels_by_id: dict[str, str] = {}
    malformed = 0

    for file_path in jsonl_files:
        rel_parts = file_path.relative_to(root_dir).parts
        default_policy = _sanitize_meta_str(rel_parts[0]) if len(rel_parts) >= 2 else ""
        rows, bad = _read_jev_jsonl_file(file_path, default_policy, bounds)
        malformed += bad
        if file_path.name == "labels.jsonl":
            for rec, event_id in rows:
                labels.append(rec)
                if event_id and rec["label"]:
                    labels_by_id[event_id] = rec["label"]
        else:
            raw_events.extend(rows)

    events: list[dict[str, Any]] = []
    for rec, event_id in raw_events:
        if rec["label"] is None and event_id and event_id in labels_by_id:
            rec = {**rec, "label": labels_by_id[event_id]}
        events.append(rec)

    events.sort(key=lambda item: (item["ts"], item["policy"], item["decision"]))
    labels.sort(key=lambda item: (item["ts"], item["policy"], item["label"] or ""))
    shadow_count = sum(1 for item in events if item["shadow_mode"])
    return {
        "bridge": "jev_guard",
        "anchor": "AE-12/AE-17",
        "status": "ok" if jsonl_files else "empty",
        "sources_found": len(jsonl_files),
        "sources_missing": 0,
        "malformed_rows": malformed,
        "event_count": len(events),
        "label_count": len(labels),
        "events": events,
        "labels": labels,
        "summary": {
            "by_policy": dict(sorted(Counter(e["policy"] for e in events if e["policy"]).items())),
            "by_decision": dict(sorted(Counter(e["decision"] for e in events).items())),
            "shadow_count": shadow_count,
            "enforced_count": len(events) - shadow_count,
        },
    }


def _byte_length_of_content(value: object) -> int | None:
    if isinstance(value, str):
        return len(value.encode("utf-8"))
    if isinstance(value, list):
        total = 0
        counted = False
        for item in value:
            if isinstance(item, str):
                total += len(item.encode("utf-8"))
                counted = True
            elif isinstance(item, Mapping):
                text = item.get("text")
                if isinstance(text, str):
                    total += len(text.encode("utf-8"))
                    counted = True
        return total if counted else None
    if isinstance(value, Mapping):
        text = value.get("text")
        if isinstance(text, str):
            return len(text.encode("utf-8"))
    return None


def _percentile(sorted_vals: Sequence[int], pct: float) -> int:
    if not sorted_vals:
        return 0
    idx = math.ceil((pct / 100.0) * len(sorted_vals)) - 1
    return sorted_vals[max(0, min(idx, len(sorted_vals) - 1))]


def _summarize_byte_dist(samples: Sequence[int]) -> dict[str, int]:
    if not samples:
        return {
            "count": 0,
            "total_bytes": 0,
            "min_bytes": 0,
            "p50_bytes": 0,
            "p95_bytes": 0,
            "max_bytes": 0,
        }
    ordered = sorted(samples)
    return {
        "count": len(ordered),
        "total_bytes": sum(ordered),
        "min_bytes": ordered[0],
        "p50_bytes": _percentile(ordered, 50.0),
        "p95_bytes": _percentile(ordered, 95.0),
        "max_bytes": ordered[-1],
    }


def _hash_and_basename(raw_path: str) -> tuple[str, str] | None:
    cleaned = raw_path.strip().replace("\\", "/")
    if not cleaned:
        return None
    basename = PurePosixPath(cleaned).name
    if not basename or _SECRET_TOKEN_RE.search(basename):
        return None
    digest = hashlib.sha256(cleaned.encode("utf-8")).hexdigest()[:16]
    return basename[:_MAX_META_LEN], digest


def _is_cc_interrupt_text(content: object) -> bool:
    if isinstance(content, str):
        return content.lstrip().startswith(_CC_INTERRUPT_PREFIX)
    if isinstance(content, list):
        for block in content:
            if isinstance(block, str) and block.lstrip().startswith(_CC_INTERRUPT_PREFIX):
                return True
            if isinstance(block, Mapping):
                text = block.get("text")
                if isinstance(text, str) and text.lstrip().startswith(_CC_INTERRUPT_PREFIX):
                    return True
    return False


@dataclass(slots=True)
class _SessionMetaAccumulator:
    session_id: str
    output_bytes: list[int] = field(default_factory=list)
    interrupt_count: int = 0
    ingested_rows: int = 0
    path_edits: dict[tuple[str, str], int] = field(default_factory=lambda: defaultdict(int))


_SESSION_TS_KEYS: Final[tuple[str, ...]] = ("timestamp", "ts", "time")


def _session_row_window(row: Mapping[str, Any], bounds: _EpochBounds) -> str:
    if bounds == (None, None):
        return "in"
    ts = _extract_ts_epoch(row, _SESSION_TS_KEYS)
    if ts is None:
        return "untimestamped"
    return "in" if _within_bounds(ts[0], bounds) else "outside"


def _record_tool_call_edit(
    tool_name: object,
    args: object,
    acc: _SessionMetaAccumulator,
) -> None:
    if not isinstance(tool_name, str) or tool_name.strip().lower() not in _EDIT_TOOL_NAMES:
        return
    if not isinstance(args, Mapping):
        return
    raw_path = _first_present(args, ("file_path", "path", "notebook_path", "target_file"))
    if not isinstance(raw_path, str):
        return
    pair = _hash_and_basename(raw_path)
    if pair is not None:
        acc.path_edits[pair] += 1


def _extract_explicit_output_bytes(record: Mapping[str, Any]) -> int | None:
    for key in ("output_length", "outputLength", "output_bytes", "outputBytes"):
        val = record.get(key)
        if isinstance(val, (int, float)) and not isinstance(val, bool) and val >= 0:
            return int(val)
    return None


def _inspect_content_blocks(blocks: Sequence[object], acc: _SessionMetaAccumulator) -> None:
    for block in blocks:
        if not isinstance(block, Mapping):
            continue
        btype = str(block.get("type", "")).strip()
        if btype in {"tool_use", "toolCall", "tool_call"}:
            args = block.get("input") if "input" in block else block.get("arguments")
            _record_tool_call_edit(block.get("name"), args, acc)
        elif btype in {"tool_result", "toolResult"}:
            explicit = _extract_explicit_output_bytes(block)
            if explicit is not None:
                acc.output_bytes.append(explicit)
            else:
                measured = _byte_length_of_content(block.get("content"))
                if measured is not None:
                    acc.output_bytes.append(measured)


def _row_has_interrupt_signal(row: Mapping[str, Any], row_type: str) -> bool:
    subtype = str(row.get("subtype", "")).strip().lower()
    stop_reason = str(row.get("stop_reason", row.get("stopReason", ""))).strip().lower()
    return (
        _coerce_bool(row.get("interrupted"))
        or _coerce_bool(row.get("is_interrupt"))
        or row_type in _INTERRUPT_TYPES
        or subtype == "interrupted"
        or stop_reason in _INTERRUPT_STOP_REASONS
    )


def _ingest_session_message(
    row_type: str,
    message: Mapping[str, Any],
    acc: _SessionMetaAccumulator,
) -> None:
    msg_stop = str(message.get("stop_reason", message.get("stopReason", ""))).strip().lower()
    if msg_stop in _INTERRUPT_STOP_REASONS:
        acc.interrupt_count += 1
    content = message.get("content")
    if (row_type == "user" or message.get("role") == "user") and _is_cc_interrupt_text(content):
        acc.interrupt_count += 1
    if message.get("role") == "toolResult":
        explicit = _extract_explicit_output_bytes(message)
        measured = explicit if explicit is not None else _byte_length_of_content(content)
        if measured is not None:
            acc.output_bytes.append(measured)
    elif isinstance(content, list):
        _inspect_content_blocks(content, acc)


def _capture_session_id(row: Mapping[str, Any], acc: _SessionMetaAccumulator) -> None:
    if acc.session_id:
        return
    sid = _first_present(row, ("sessionId", "session_id"))
    if sid is None and str(row.get("type", "")).strip().lower() == "session":
        sid = row.get("id")
    if sid is not None:
        acc.session_id = _sanitize_meta_str(sid)


def _ingest_session_row(row: Mapping[str, Any], acc: _SessionMetaAccumulator) -> None:
    acc.ingested_rows += 1

    row_type = str(row.get("type", "")).strip().lower()
    if _row_has_interrupt_signal(row, row_type):
        acc.interrupt_count += 1

    explicit_bytes = _extract_explicit_output_bytes(row)
    if explicit_bytes is not None:
        acc.output_bytes.append(explicit_bytes)
    elif row_type in {"tool_result", "toolresult", "tool_execution_end"}:
        measured = _byte_length_of_content(_first_present(row, ("content", "result", "output")))
        if measured is not None:
            acc.output_bytes.append(measured)

    if row_type in {"tool_use", "toolcall", "tool_call", "tool_execution_start"}:
        args = row.get("input") if "input" in row else row.get("arguments")
        _record_tool_call_edit(row.get("name", row.get("tool")), args, acc)

    message = row.get("message")
    if isinstance(message, Mapping):
        _ingest_session_message(row_type, message, acc)
    elif row_type == "user" and _is_cc_interrupt_text(row.get("content")):
        acc.interrupt_count += 1


def _finalize_session_acc(acc: _SessionMetaAccumulator, fallback_id: str) -> dict[str, Any]:
    files = [
        {
            "path_basename": basename,
            "path_hash": digest,
            "edit_count": count,
            "repeat_edits": max(0, count - 1),
        }
        for (basename, digest), count in sorted(
            acc.path_edits.items(),
            key=lambda item: (-max(0, item[1] - 1), item[0][0], item[0][1]),
        )
    ]
    total_edits = sum(acc.path_edits.values())
    repeated_edits = sum(max(0, count - 1) for count in acc.path_edits.values())
    return {
        "session_id": acc.session_id or _sanitize_meta_str(fallback_id, default="unknown"),
        "tool_output_bytes": _summarize_byte_dist(acc.output_bytes),
        "terminal_interrupt_count": acc.interrupt_count,
        "uncommitted_edit_churn": {
            "total_edits": total_edits,
            "repeated_edit_count": repeated_edits,
            "distinct_files": len(files),
            "files": files,
        },
    }


def read_session_jsonl_metadata(
    paths: Sequence[Path],
    *,
    harness: str,
    since: str | None = None,
    until: str | None = None,
) -> dict[str, Any]:
    """Stream local CC/OMP session JSONLs for numeric/categorical metadata only (AE-01/03/10)."""
    normalized_harness = _HARNESS_ALIASES.get(
        harness.strip().lower(), _sanitize_meta_str(harness, default="unknown", lower=True)
    )
    resolved_files, missing = _expand_source_paths(paths, frozenset({".jsonl", ".ndjson"}))
    bounds = _parse_epoch_bounds(since, until)
    bounded = bounds != (None, None)

    sessions: list[dict[str, Any]] = []
    all_bytes: list[int] = []
    malformed = 0
    skipped: Counter[str] = Counter()

    for file_path in resolved_files:
        acc = _SessionMetaAccumulator(session_id="")
        with file_path.open("r", encoding="utf-8", errors="replace") as handle:
            for line in handle:
                stripped = line.strip()
                if not stripped:
                    continue
                try:
                    payload = json.loads(stripped)
                except json.JSONDecodeError:
                    malformed += 1
                    continue
                if not isinstance(payload, Mapping):
                    malformed += 1
                    continue
                _capture_session_id(payload, acc)
                placement = _session_row_window(payload, bounds)
                if placement != "in":
                    skipped[placement] += 1
                    continue
                _ingest_session_row(payload, acc)
        if bounded and acc.ingested_rows == 0:
            continue
        all_bytes.extend(acc.output_bytes)
        sessions.append(_finalize_session_acc(acc, file_path.stem))

    sessions.sort(key=lambda item: item["session_id"])
    return {
        "bridge": "session_jsonl",
        "anchor": "AE-01/AE-03/AE-10",
        "harness": normalized_harness,
        "status": _source_status(len(resolved_files), missing),
        "sources_requested": len(paths),
        "sources_found": len(resolved_files),
        "sources_missing": missing,
        "malformed_rows": malformed,
        "rows_outside_window": skipped["outside"],
        "untimestamped_rows": skipped["untimestamped"],
        "session_count": len(sessions),
        "sessions": sessions,
        "aggregate": {
            "tool_output_bytes": _summarize_byte_dist(all_bytes),
            "terminal_interrupt_count": sum(s["terminal_interrupt_count"] for s in sessions),
            "total_edits": sum(s["uncommitted_edit_churn"]["total_edits"] for s in sessions),
            "repeated_edit_count": sum(
                s["uncommitted_edit_churn"]["repeated_edit_count"] for s in sessions
            ),
        },
    }


def _default_gh_runner(command: Sequence[str]) -> str:
    completed = run_local_command(command)
    completed.check_returncode()
    return completed.stdout


_GH_PER_PAGE: Final[int] = 100


def _run_gh_json(runner: CommandRunner, endpoint: str) -> object:
    raw = runner(["gh", "api", endpoint])
    return json.loads(raw)


def _run_gh_paged_items(
    runner: CommandRunner, endpoint: str, items_key: str | None = None
) -> list[object]:
    items: list[object] = []
    page = 1
    while True:
        payload = _run_gh_json(runner, f"{endpoint}?per_page={_GH_PER_PAGE}&page={page}")
        page_items = (
            payload.get(items_key)
            if items_key is not None and isinstance(payload, Mapping)
            else payload
        )
        if not isinstance(page_items, list):
            raise ValueError(f"unexpected gh api payload for {endpoint}")
        items.extend(page_items)
        if len(page_items) < _GH_PER_PAGE:
            return items
        page += 1


def _check_run_conclusion(run: Mapping[str, Any], until_epoch: float | None) -> str | None:
    if until_epoch is not None:
        started = _extract_ts_epoch(run, ("started_at",))
        if started is not None and started[0] > until_epoch:
            return None
        completed = _extract_ts_epoch(run, ("completed_at",))
        if completed is None or completed[0] > until_epoch:
            return "pending"
    raw_conc = run.get("conclusion")
    conc = str(raw_conc).strip().lower() if raw_conc else "pending"
    return conc if conc in _GH_CHECK_CONCLUSIONS else "other"


def _extract_check_conclusions(
    runs: Sequence[object], until_epoch: float | None = None
) -> dict[str, int]:
    counts: Counter[str] = Counter()
    for run in runs:
        if not isinstance(run, Mapping):
            continue
        conc = _check_run_conclusion(run, until_epoch)
        if conc is not None:
            counts[conc] += 1
    return dict(sorted(counts.items()))


def _events_at_or_before(
    payload: Sequence[object], keys: tuple[str, ...], until_epoch: float | None
) -> list[Mapping[str, Any]]:
    items = [item for item in payload if isinstance(item, Mapping)]
    if until_epoch is None:
        return items
    kept: list[Mapping[str, Any]] = []
    for item in items:
        ts = _extract_ts_epoch(item, keys)
        if ts is not None and ts[0] <= until_epoch:
            kept.append(item)
    return kept


def _compute_review_turnaround(
    created_epoch: float,
    reviews: Sequence[object],
    until_epoch: float | None = None,
) -> tuple[int, float | None]:
    visible = _events_at_or_before(reviews, ("submitted_at",), until_epoch)
    earliest_review: float | None = None
    for item in visible:
        submitted = _extract_ts_epoch(item, ("submitted_at",))
        if submitted is not None and (earliest_review is None or submitted[0] < earliest_review):
            earliest_review = submitted[0]
    if earliest_review is None:
        return len(visible), None
    return len(visible), round(max(0.0, earliest_review - created_epoch), 2)


def _fetch_pr_comment_count(
    pr: Mapping[str, Any],
    repo_slug: str,
    number: int,
    runner: CommandRunner,
    until_epoch: float | None,
) -> int:
    raw_count = pr.get("review_comments")
    if until_epoch is None and isinstance(raw_count, int) and not isinstance(raw_count, bool):
        return max(0, raw_count)
    comments = _run_gh_paged_items(runner, f"repos/{repo_slug}/pulls/{number}/comments")
    return len(_events_at_or_before(comments, ("created_at",), until_epoch))


def _fetch_pr_check_conclusions(
    pr: Mapping[str, Any],
    repo_slug: str,
    runner: CommandRunner,
    until_epoch: float | None,
) -> dict[str, int]:
    head = pr.get("head")
    head_sha = head.get("sha") if isinstance(head, Mapping) else None
    if isinstance(head_sha, str) and re.fullmatch(r"[0-9a-fA-F]{7,40}", head_sha):
        check_runs = _run_gh_paged_items(
            runner, f"repos/{repo_slug}/commits/{head_sha}/check-runs", "check_runs"
        )
        return _extract_check_conclusions(check_runs, until_epoch)
    return {}


def _pr_lifecycle_as_of(
    pr: Mapping[str, Any], until_epoch: float | None
) -> tuple[str, tuple[float, str] | None, tuple[float, str] | None]:
    closed = _extract_ts_epoch(pr, ("closed_at",))
    merged = _extract_ts_epoch(pr, ("merged_at",))
    if until_epoch is None:
        raw_state = _sanitize_meta_str(pr.get("state"), default="open", lower=True)
        return ("merged" if merged is not None else raw_state), closed, merged
    closed = closed if closed is not None and closed[0] <= until_epoch else None
    merged = merged if merged is not None and merged[0] <= until_epoch else None
    state = "merged" if merged is not None else "closed" if closed is not None else "open"
    return state, closed, merged


def _fetch_single_pr_metadata(
    pr: Mapping[str, Any],
    repo_slug: str,
    runner: CommandRunner,
    bounds: _EpochBounds,
) -> tuple[dict[str, Any], bool] | None:
    number = pr.get("number")
    created = _extract_ts_epoch(pr, ("created_at",))
    if not isinstance(number, int) or isinstance(number, bool) or created is None:
        return None
    since_epoch, until_epoch = bounds
    updated = _extract_ts_epoch(pr, ("updated_at", "created_at"))
    if since_epoch is not None and updated is not None and updated[0] < since_epoch:
        return None
    if until_epoch is not None and created[0] > until_epoch:
        return None

    state, closed, merged = _pr_lifecycle_as_of(pr, until_epoch)
    reviews = _run_gh_paged_items(runner, f"repos/{repo_slug}/pulls/{number}/reviews")
    review_count, turnaround = _compute_review_turnaround(created[0], reviews, until_epoch)
    checks_unreconstructable = until_epoch is not None and (
        updated is None or updated[0] > until_epoch
    )
    checks = (
        {}
        if checks_unreconstructable
        else _fetch_pr_check_conclusions(pr, repo_slug, runner, until_epoch)
    )
    meta = {
        "number": number,
        "state": state,
        "created_at": created[1],
        "closed_at": closed[1] if closed is not None else None,
        "merged_at": merged[1] if merged is not None else None,
        "review_count": review_count,
        "review_comment_count": _fetch_pr_comment_count(pr, repo_slug, number, runner, until_epoch),
        "review_turnaround_seconds": turnaround,
        "check_run_conclusions": checks,
    }
    return meta, checks_unreconstructable


def _summarize_gh_prs(prs: Sequence[dict[str, Any]]) -> dict[str, Any]:
    turnarounds = [
        entry["review_turnaround_seconds"]
        for entry in prs
        if entry["review_turnaround_seconds"] is not None
    ]
    total_conclusions: Counter[str] = Counter()
    for entry in prs:
        total_conclusions.update(entry["check_run_conclusions"])
    return {
        "by_state": dict(sorted(Counter(p["state"] for p in prs).items())),
        "total_review_comments": sum(p["review_comment_count"] for p in prs),
        "median_review_turnaround_seconds": _median_float(turnarounds),
        "check_run_conclusions": dict(sorted(total_conclusions.items())),
    }


def _median_float(values: Sequence[float]) -> float | None:
    if not values:
        return None
    ordered = sorted(values)
    mid = len(ordered) // 2
    if len(ordered) % 2 == 1:
        return round(ordered[mid], 2)
    return round((ordered[mid - 1] + ordered[mid]) / 2.0, 2)


def _empty_gh_result(repo_slug: str, status: str) -> dict[str, Any]:
    return {
        "bridge": "gh_pr",
        "anchor": "AE-11",
        "repo_slug": _sanitize_meta_str(repo_slug, default="invalid"),
        "status": status,
        "pr_count": 0,
        "prs": [],
        "summary": {
            "by_state": {},
            "total_review_comments": 0,
            "median_review_turnaround_seconds": None,
            "check_run_conclusions": {},
        },
        "caveats": [],
    }


def _gh_cutoff_caveats(unreconstructable: Sequence[int]) -> list[dict[str, Any]]:
    if not unreconstructable:
        return []
    return [
        {
            "code": "gh_checks_unreconstructable_at_cutoff",
            "severity": "warning",
            "message": (
                "These PRs changed after the until cutoff; their check runs at the cutoff "
                "cannot be reconstructed, so check_run_conclusions is omitted for them."
            ),
            "pr_numbers": sorted(unreconstructable),
        }
    ]


def _collect_gh_prs(
    slug: str,
    exec_runner: CommandRunner,
    bounds: _EpochBounds,
    effective_limit: int,
) -> tuple[list[dict[str, Any]], list[int]] | None:
    since_epoch = bounds[0]
    prs: list[dict[str, Any]] = []
    unreconstructable: list[int] = []
    seen: set[int] = set()
    page = 1
    while len(prs) < effective_limit:
        endpoint = (
            f"repos/{slug}/pulls?state=all&sort=updated&direction=desc"
            f"&per_page={_GH_PER_PAGE}&page={page}"
        )
        payload = _run_gh_json(exec_runner, endpoint)
        if not isinstance(payload, list):
            return None
        for item in payload:
            if len(prs) >= effective_limit:
                break
            if not isinstance(item, Mapping) or item.get("number") in seen:
                continue
            fetched = _fetch_single_pr_metadata(item, slug, exec_runner, bounds)
            if fetched is None:
                continue
            pr_meta, checks_unreconstructable = fetched
            seen.add(pr_meta["number"])
            prs.append(pr_meta)
            if checks_unreconstructable:
                unreconstructable.append(pr_meta["number"])
        if len(payload) < _GH_PER_PAGE:
            break
        last = payload[-1]
        last_updated = (
            _extract_ts_epoch(last, ("updated_at", "created_at"))
            if isinstance(last, Mapping)
            else None
        )
        if since_epoch is not None and last_updated is not None and last_updated[0] < since_epoch:
            break
        page += 1
    prs.sort(key=lambda entry: entry["number"])
    return prs, unreconstructable


def fetch_gh_pr_metadata(
    repo_slug: str,
    *,
    since: str | None = None,
    until: str | None = None,
    runner: CommandRunner | None = None,
    limit: int = 50,
) -> dict[str, Any]:
    """Opt-in read-only ``gh api`` PR/CI metadata fetcher (AE-11, strips all prose bodies)."""
    slug = repo_slug.strip()
    if not _REPO_SLUG_RE.fullmatch(slug):
        return _empty_gh_result(slug, "invalid_repo")

    bounds = _parse_epoch_bounds(since, until)
    effective_limit = max(1, limit)
    exec_runner = runner if runner is not None else _default_gh_runner

    try:
        collected = _collect_gh_prs(slug, exec_runner, bounds, effective_limit)
    except FileNotFoundError:
        return _empty_gh_result(slug, "unavailable")
    except (OSError, subprocess.SubprocessError, json.JSONDecodeError, ValueError):
        return _empty_gh_result(slug, "error")
    if collected is None:
        return _empty_gh_result(slug, "error")
    prs, unreconstructable = collected

    return {
        "bridge": "gh_pr",
        "anchor": "AE-11",
        "repo_slug": slug,
        "status": "ok",
        "pr_count": len(prs),
        "prs": prs,
        "summary": _summarize_gh_prs(prs),
        "caveats": _gh_cutoff_caveats(unreconstructable),
    }
