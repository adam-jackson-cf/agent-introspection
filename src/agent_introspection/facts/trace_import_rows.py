"""Deterministic IDs, timestamps, and ClickHouse row builders for local trace import."""

from __future__ import annotations

import math
import re
import socket
from collections.abc import Mapping
from dataclasses import dataclass, field
from datetime import UTC, datetime
from pathlib import Path
from typing import Any, Final

from agent_introspection.facts import trace_import_sanitize as san

SUPPORTED_HARNESSES: Final[tuple[str, ...]] = (
    "claude-code",
    "codex",
    "oh-my-pi",
    "antigravity-cli",
)

HARNESS_ALIASES: Final[dict[str, str]] = {
    "claude": "claude-code",
    "cc": "claude-code",
    "claude-code": "claude-code",
    "claude_code": "claude-code",
    "codex": "codex",
    "codex-cli": "codex",
    "codex_cli_rs": "codex",
    "codex-app-server": "codex",
    "codex_exec": "codex",
    "omp": "oh-my-pi",
    "pi": "oh-my-pi",
    "oh-my-pi": "oh-my-pi",
    "oh_my_pi": "oh-my-pi",
    "agy": "antigravity-cli",
    "antigravity": "antigravity-cli",
    "antigravity-cli": "antigravity-cli",
    "antigravity_cli": "antigravity-cli",
}

MIN_EPOCH_NS: Final = 1_577_836_800_000_000_000  # 2020-01-01T00:00:00Z
MAX_STEP_DURATION_NS: Final = 600_000_000_000  # 10 min cap for inferred step delta

_HOST_CLEAN_RE: Final = re.compile(r"[^A-Za-z0-9._-]+")
_SHORT_TOKEN_RE: Final = re.compile(r"^[A-Za-z0-9_.-]{1,32}$")
_EFFORT_VALUES: Final[frozenset[str]] = frozenset(("low", "medium", "high", "xhigh", "max"))
_EFFORT_SUFFIX_RE: Final = re.compile(r"(?:[-_\s(]+)(low|medium|high|xhigh|max)(?:[)\s]*)$", re.I)


@dataclass(frozen=True, slots=True)
class ParseOptions:
    host_name: str
    since_ns: int | None = None
    until_ns: int | None = None


@dataclass(frozen=True, slots=True)
class SpanSpec:
    harness: str
    ts_ns: int
    trace_id: str
    span_id: str
    parent_span_id: str
    name: str
    duration_ns: int
    has_error: bool = False
    status_code: str = "STATUS_CODE_OK"
    status_message: str = ""
    attrs_string: Mapping[str, str] = field(default_factory=dict)
    attrs_number: Mapping[str, float | int] = field(default_factory=dict)
    attrs_bool: Mapping[str, bool] = field(default_factory=dict)


@dataclass(frozen=True, slots=True)
class LogSpec:
    harness: str
    ts_ns: int
    log_id: str
    trace_id: str
    span_id: str
    event_name: str
    severity: str = "INFO"
    attrs_string: Mapping[str, str] = field(default_factory=dict)
    attrs_number: Mapping[str, float | int] = field(default_factory=dict)
    attrs_bool: Mapping[str, bool] = field(default_factory=dict)


@dataclass(frozen=True, slots=True)
class HookSpec:
    producer: str
    session_id: str
    event_type: str
    occurred_at_ns: int
    event_key: str
    host: str
    attrs_string: Mapping[str, str] = field(default_factory=dict)
    attrs_number: Mapping[str, float | int] = field(default_factory=dict)


@dataclass(slots=True)
class ParsedSession:
    harness_group: str
    harness: str
    session_id: str
    source_file: str
    min_ts_ns: int | None = None
    max_ts_ns: int | None = None
    turns: int = 0
    model_calls: int = 0
    tool_calls: int = 0
    malformed_lines: int = 0
    spans: list[dict[str, Any]] = field(default_factory=list)
    logs: list[dict[str, Any]] = field(default_factory=list)
    hook_events: list[dict[str, Any]] = field(default_factory=list)

    def note_ts(self, ts_ns: int) -> None:
        if ts_ns < MIN_EPOCH_NS:
            return
        if self.min_ts_ns is None or ts_ns < self.min_ts_ns:
            self.min_ts_ns = ts_ns
        if self.max_ts_ns is None or ts_ns > self.max_ts_ns:
            self.max_ts_ns = ts_ns


def normalize_harness_name(raw: str) -> str:
    resolved = HARNESS_ALIASES.get(raw.strip().lower())
    if resolved is None:
        known = ", ".join(SUPPORTED_HARNESSES)
        raise ValueError(f"unsupported harness {raw!r}; expected one of: {known}")
    return resolved


def default_host_name(override: str | None = None) -> str:
    raw = (override or "").strip() or socket.gethostname().split(".")[0]
    cleaned = _HOST_CLEAN_RE.sub("-", san.sanitize_text(raw, max_chars=64)).strip("-")[:64]
    return cleaned or "local-import"


def make_trace_id(harness: str, session_id: str, key: str) -> str:
    return san.sha256_hex(f"trace-import:trace\0{harness}\0{session_id}\0{key}")[:32]


def make_span_id(harness: str, session_id: str, key: str) -> str:
    return san.sha256_hex(f"trace-import:span\0{harness}\0{session_id}\0{key}")[:16]


def make_log_id(harness: str, session_id: str, key: str) -> str:
    return san.sha256_hex(f"trace-import:log\0{harness}\0{session_id}\0{key}")[:32]


def make_hook_event_id(producer: str, session_id: str, event_type: str, key: str) -> str:
    return san.sha256_hex(f"trace-import:hook\0{producer}\0{session_id}\0{event_type}\0{key}")


def _numeric_to_ns(value: float) -> int | None:
    if not math.isfinite(value) or value <= 0:
        return None
    if value >= 1e17:
        ns = int(value)
    elif value >= 1e14:
        ns = int(value * 1_000)
    elif value >= 1e11:
        ns = int(value * 1_000_000)
    else:
        ns = int(value * 1_000_000_000)
    return ns if ns >= MIN_EPOCH_NS else None


def parse_timestamp_ns(value: object) -> int | None:
    if isinstance(value, bool) or value is None:
        return None
    if isinstance(value, (int, float)):
        return _numeric_to_ns(float(value))
    raw = value.strip() if isinstance(value, str) else ""
    if not raw:
        return None
    if raw.replace(".", "", 1).isdigit():
        return _numeric_to_ns(float(raw))
    try:
        parsed = datetime.fromisoformat(raw.replace("Z", "+00:00"))
    except ValueError:
        return None
    utc = (parsed.replace(tzinfo=UTC) if parsed.tzinfo is None else parsed).astimezone(UTC)
    ns = int(utc.timestamp()) * 1_000_000_000 + utc.microsecond * 1_000
    return ns if ns >= MIN_EPOCH_NS else None


def format_ts_ns(ts_ns: int) -> str:
    sec, rem_ns = divmod(max(0, ts_ns), 1_000_000_000)
    return f"{datetime.fromtimestamp(sec, UTC):%Y-%m-%d %H:%M:%S}.{rem_ns:09d}"


def format_ts_us(ts_ns: int) -> str:
    sec, rem_ns = divmod(max(0, ts_ns), 1_000_000_000)
    return f"{datetime.fromtimestamp(sec, UTC):%Y-%m-%d %H:%M:%S}.{rem_ns // 1_000:06d}"


def ts_in_window(ts_ns: int, options: ParseOptions) -> bool:
    if options.since_ns is not None and ts_ns < options.since_ns:
        return False
    return not (options.until_ns is not None and ts_ns > options.until_ns)


def short_token(value: object, fallback: str = "") -> str:
    if not isinstance(value, str):
        return fallback
    cleaned = value.strip()
    return (
        cleaned
        if (cleaned and _SHORT_TOKEN_RE.match(cleaned))
        else ("" if not cleaned else fallback)
    )


def normalize_effort(value: object) -> str:
    if not isinstance(value, str):
        return ""
    cleaned = value.strip().lower()
    if cleaned in _EFFORT_VALUES:
        return cleaned
    match = _EFFORT_SUFFIX_RE.search(cleaned)
    return match.group(1).lower() if match else ""


def non_neg_float(value: object) -> float:
    if isinstance(value, bool) or value is None:
        return 0.0
    if isinstance(value, (int, float)):
        return max(0.0, float(value)) if math.isfinite(float(value)) else 0.0
    if isinstance(value, str):
        try:
            parsed = float(value.strip())
        except ValueError:
            return 0.0
        return max(0.0, parsed) if math.isfinite(parsed) else 0.0
    return 0.0


def clamp_step_duration_ns(prev_ts_ns: int | None, end_ts_ns: int) -> int:
    if prev_ts_ns is None or end_ts_ns <= prev_ts_ns:
        return 0
    return min(end_ts_ns - prev_ts_ns, MAX_STEP_DURATION_NS)


def safe_source_label(path: Path) -> str:
    return san.sanitize_text(str(path), max_chars=240)


def _clean_numbers(raw: Mapping[str, float | int]) -> dict[str, float]:
    out: dict[str, float] = {}
    for key, value in raw.items():
        if isinstance(value, bool):
            continue
        num = float(value)
        if math.isfinite(num):
            out[key] = num
    return out


def build_span_row(spec: SpanSpec) -> dict[str, Any]:
    clean_status = san.sanitize_text(spec.status_message, max_chars=san.SIGNATURE_CHARS)
    clean_strings = san.sanitize_attr_map(
        spec.attrs_string, san.SPAN_FORBIDDEN_KEYS, unlimited_keys=frozenset(("x.targets",))
    )
    if clean_status and "x.status_hash" not in clean_strings:
        clean_strings["x.status_hash"] = san.sha256_hex(clean_status)[:16]
    return {
        "harness": spec.harness,
        "ts": format_ts_ns(spec.ts_ns),
        "trace_id": spec.trace_id,
        "span_id": spec.span_id,
        "parent_span_id": spec.parent_span_id,
        "name": san.sanitize_text(spec.name, max_chars=128),
        "duration_ns": max(0, int(spec.duration_ns)),
        "has_error": bool(spec.has_error),
        "status_code": spec.status_code,
        "status_message": clean_status,
        "attrs_string": clean_strings,
        "attrs_number": _clean_numbers(spec.attrs_number),
        "attrs_bool": {k: bool(v) for k, v in spec.attrs_bool.items()},
    }


def build_log_row(spec: LogSpec) -> dict[str, Any]:
    clean_strings = san.sanitize_attr_map(
        spec.attrs_string, san.LOG_FORBIDDEN_KEYS, unlimited_keys=frozenset(("x.targets",))
    )
    return {
        "harness": spec.harness,
        "ts": format_ts_ns(spec.ts_ns),
        "log_id": spec.log_id,
        "trace_id": spec.trace_id,
        "span_id": spec.span_id,
        "event_name": spec.event_name,
        "severity": spec.severity,
        "attrs_string": clean_strings,
        "attrs_number": _clean_numbers(spec.attrs_number),
        "attrs_bool": {k: bool(v) for k, v in spec.attrs_bool.items()},
    }


def build_hook_row(spec: HookSpec) -> dict[str, Any]:
    clean_strings = san.sanitize_attr_map(
        spec.attrs_string, san.HOOK_FORBIDDEN_KEYS, unlimited_keys=frozenset(("targets",))
    )
    return {
        "event_id": make_hook_event_id(
            spec.producer, spec.session_id, spec.event_type, spec.event_key
        ),
        "producer": spec.producer,
        "session_id": spec.session_id,
        "event_type": spec.event_type,
        "occurred_at": format_ts_us(spec.occurred_at_ns),
        "attrs_string": clean_strings,
        "attrs_number": _clean_numbers(spec.attrs_number),
        "host": san.sanitize_text(spec.host, max_chars=64),
    }
