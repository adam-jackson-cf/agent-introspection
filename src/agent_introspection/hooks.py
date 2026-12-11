from __future__ import annotations

import hashlib
import json
import math
import os
import re
import sys
import tempfile
import time
from collections.abc import Callable, Iterator
from dataclasses import dataclass, field
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

from agent_introspection import redact
from agent_introspection.command_shape import command_shape, command_tokens

SCHEMA = "agent-introspection.hook-event/1"
TURN_STALE_SECONDS = 6 * 3600
MAX_TARGETS = 20
TARGET_CHARS = 300
SIGNATURE_CHARS = 80
PRODUCERS = ("claude-code", "omp")

type Record = dict[str, Any]
type Attrs = dict[str, Any]
type Envelope = dict[str, Any]


def data_dir() -> Path:
    return Path.home() / ".local/share/agent-introspection"


def inbox_dir() -> Path:
    return data_dir() / "hook-inbox"


def state_dir() -> Path:
    return data_dir() / "hook-state"


def log_file() -> Path:
    return data_dir() / "hooks.log"


def read_stdin() -> str:
    return sys.stdin.read()


_PATH_TOKEN = re.compile(r"^[~.]{0,2}/?[A-Za-z0-9_.@+-]+(/[A-Za-z0-9_.@+-]+)*/?$")
_FILE_EXTENSION = re.compile(
    r"\.(md|py|ts|tsx|js|mjs|json|jsonl|toml|ya?ml|sh|sql|txt|lock|css|html|rs|go|sqlite3?"
    r"|cfg|ini|csv|xml|plist|log)$"
)
_SENSITIVE_BASENAME = re.compile(
    r"(?i)^(?:\.env(?:\.[A-Za-z0-9_.-]+)?|\.npmrc|\.netrc|\.pypirc|"
    r"id_(?:rsa|ed25519|ecdsa)(?:\.pub)?|[A-Za-z0-9_.@+-]+\.(?:pem|key|p12|pfx))$"
)
_SHELL_SEG_SPLIT = re.compile(r"\s*(?:&&|\|\||;|\||\n)\s*")
_LEADING_ENV_ASSIGN = re.compile(r"^[A-Za-z_][A-Za-z0-9_]*=")
_LEADING_BYPASS_ASSIGN = re.compile(
    r"^(?:(?:env\s+|[A-Za-z_][A-Za-z0-9_]*=[^\s;&|\n]*\s+)*)(?:HUSKY=0(?:\s|$)|SKIP=)"
)
_NUMBER = re.compile(r"^[0-9.]+$")
_TOKEN_QUOTES = (re.compile(r"^[\"']+"), re.compile(r"[\"';,)]+$"))
_PATCH_FILE = re.compile(r"\*\*\* (?:Update|Add|Delete) File: ([^\n\\]+)")
_GATE_BYPASS = re.compile(
    r"(\bgit\b[^;&|\n]*(--no-verify|--no-gpg-sign)|(^|[\s\"'&;|])HUSKY=0|(^|[\s\"'&;|])SKIP=)"
)
_BENIGN_BYPASS_HEADS = frozenset({
    "grep",
    "rg",
    "egrep",
    "fgrep",
    "cat",
    "sed",
    "awk",
    "head",
    "tail",
    "less",
    "more",
    "wc",
    "bun",
    "pytest",
    "uv",
    "python",
    "python3",
    "node",
    "npm",
    "pnpm",
    "yarn",
    "echo",
    "printf",
    "jq",
    "ls",
    "find",
    "fd",
    "pwd",
    "mkdir",
    "py_compile",
})
_OUTPUT_NOISE = re.compile(
    r"^(Chunk ID|Wall time|Process exited|Exit code|Original token count|Output:"
    r"|Script completed|Script running)"
)
_DIAGNOSTIC = re.compile(
    r"(?i)(error|fail|denied|not permitted|no such|traceback|exception|cannot|can't|invalid"
    r"|not found)"
)
_DIAGNOSTIC_TAIL = re.compile(
    r"(?i)((error|fail|denied|not permitted|no such|traceback|exception|cannot|can't|invalid"
    r"|not found).*)"
)
_EXCEPTION_LINE = re.compile(
    r"^[A-Za-z_][A-Za-z0-9_.]*(Error|Exception|Exit|Interrupt)(\s*\[[A-Z_]+\])?(:|$)"
)
_GENERIC_LINE = re.compile(
    r"^\s*(Traceback \(most recent call last\):|triggerUncaughtException\(|at |File \""
    r"|node:internal|throw |raise |Script (failed|error:?)\s*$"
    r"|error: script \"[^\"]*\" exited|={3,}|- Status: failed)"
)
_DIGITS = re.compile(r"[0-9a-f]{8,}|\d+")
REDACTIONS: tuple[tuple[str, str], ...] = redact.SQL_DIAGNOSTIC_REDACTIONS
_REDACTORS = tuple((re.compile(pattern), repl) for pattern, repl in REDACTIONS)
_QUOTED_LITERAL = re.compile(
    r"(?<![A-Za-z0-9_])'((?:[^'\\]|\\.)*)'(?![A-Za-z0-9_])"
    r"|\"((?:[^\"\\]|\\.)*)\""
    r"|`((?:[^`\\]|\\.)*)`"
)
_TRIVIAL_QUOTED = re.compile(r"^[a-z][a-z0-9_.-]{0,11}$")
_ASSERTION_LINE = re.compile(
    r"(?i)(?:assertion|\bassert\b|\bexpected\b|\breceived\b|\bactual\b)|==|!="
)
_STRUCTURED_TOKEN_SCRUBBERS = (
    re.compile(r"\beyJ[A-Za-z0-9_-]{6,}\.[A-Za-z0-9_-]{6,}(?:\.[A-Za-z0-9_-]{6,})?\b"),
    re.compile(
        r"(?<![/\w~])(?:[A-Za-z0-9+/]{16,}={1,2}|[A-Za-z0-9+/=_-]*\+[A-Za-z0-9+/=_-]{15,})(?![/\w])"
    ),
)
_OPAQUE_TOKEN_SCRUBBER = re.compile(
    r"(?<![/\w~])(?!0x[0-9a-fA-F]+\b)"
    r"(?=[A-Za-z0-9+/=_-]*[A-Z])(?=[A-Za-z0-9+/=_-]*[a-z])(?=[A-Za-z0-9+/=_-]*[0-9])"
    r"[A-Za-z0-9+/=_-]{16,}(?![/\w])"
)
_PATH_KEYS = ("path", "file_path", "notebook_path")
_LATENCY_MS_KEYS = (
    "latency_ms",
    "duration_ms",
    "elapsed_ms",
    "hook_latency_ms",
    "hook_duration_ms",
    "latencyMs",
    "durationMs",
)
_ERROR_CLASS = re.compile(r"^[A-Za-z0-9_.:-]{1,64}$")
_SHORT_TOKEN = re.compile(r"^[A-Za-z0-9_.-]{1,32}$")
_TRAILING_WRAP = " \t\r\n`'\"*_)]>~"


def redact_home(path: str) -> str:
    return redact.redact_home_paths(path)


def canonical_arguments(arguments: object) -> str:
    return json.dumps(arguments, sort_keys=True, separators=(",", ":"), ensure_ascii=False)


def command_text(arguments: object) -> str:
    if not isinstance(arguments, dict):
        return ""
    for key in ("command", "cmd"):
        value = arguments.get(key)
        if isinstance(value, str):
            return value
        if isinstance(value, list) and all(isinstance(part, str) for part in value):
            return " ".join(value)
    return ""


def _strip_token(token: str) -> str:
    for pattern in _TOKEN_QUOTES:
        token = pattern.sub("", token)
    return token


def _is_path_token(token: str) -> bool:
    return (
        not token.startswith("-")
        and _PATH_TOKEN.match(token) is not None
        and (
            "/" in token
            or _FILE_EXTENSION.search(token) is not None
            or _SENSITIVE_BASENAME.match(token) is not None
        )
        and _NUMBER.match(token) is None
    )


def command_paths(tokens: list[str]) -> list[str]:
    return [token for token in map(_strip_token, tokens[1:]) if _is_path_token(token)]


def targets(arguments: object, canonical: str, tokens: list[str]) -> list[str]:
    found = _PATCH_FILE.findall(canonical)
    if isinstance(arguments, dict):
        found += [
            value for key in _PATH_KEYS if isinstance(value := arguments.get(key), str) and value
        ]
    found += command_paths(tokens)
    distinct = dict.fromkeys(redact.sanitize_target(path)[:TARGET_CHARS] for path in found)
    return list(distinct)[:MAX_TARGETS]


def _segment_head(segment: str) -> str:
    for raw in segment.split():
        token = _strip_token(raw)
        if not token or token == "exec" or _LEADING_ENV_ASSIGN.match(token):
            continue
        return token.rsplit("/", 1)[-1].lower()
    return ""


def gate_bypass(command: str, command_head: str = "") -> int:
    if not command:
        return 0
    segments = [seg.strip() for seg in _SHELL_SEG_SPLIT.split(command) if seg.strip()]
    if not segments:
        return 0
    for seg in segments:
        if _LEADING_BYPASS_ASSIGN.search(seg) is not None:
            return 1
        head = _segment_head(seg) or (command_head.lower() if len(segments) == 1 else "")
        if head in _BENIGN_BYPASS_HEADS:
            continue
        if _GATE_BYPASS.search(seg) is not None:
            return 1
    return 0


def arguments_hash(canonical: str) -> str:
    return hashlib.sha256(canonical.encode()).hexdigest()[:16]


def _error_line(output: str) -> str:
    lines = [line for line in output.split("\n") if line and not _OUTPUT_NOISE.match(line)]
    diagnostic = [line for line in lines if _DIAGNOSTIC.search(line)]
    exception = [line for line in lines if _EXCEPTION_LINE.match(line)]
    if exception:
        return exception[-1]
    specific = [line for line in diagnostic if not _GENERIC_LINE.match(line)]
    if specific:
        return specific[0]
    return diagnostic[0] if diagnostic else ""


def _scrub_signature_literals(line: str) -> str:
    is_assertion = _ASSERTION_LINE.search(line) is not None

    def _replace_quoted(match: re.Match[str]) -> str:
        quote = match.group(0)[0]
        inner = next(group for group in match.groups() if group is not None)
        if not is_assertion and _TRIVIAL_QUOTED.match(inner):
            return match.group(0)
        return f"{quote}...{quote}"

    line = _QUOTED_LITERAL.sub(_replace_quoted, line)
    return _OPAQUE_TOKEN_SCRUBBER.sub("<token>", line)


def normalized_failure_line(output: str) -> str:
    line = _error_line(output)
    if not _DIAGNOSTIC.search(line[:SIGNATURE_CHARS]):
        tail = _DIAGNOSTIC_TAIL.search(line)
        line = tail.group(1) if tail else ""
    for pattern, repl in _REDACTORS[:4]:
        line = pattern.sub(repl, line)
    for token_pattern in _STRUCTURED_TOKEN_SCRUBBERS:
        line = token_pattern.sub("<token>", line)
    for pattern, repl in _REDACTORS[4:]:
        line = pattern.sub(repl, line)
    line = _scrub_signature_literals(line)
    line = redact.redact_emails(line)
    return _DIGITS.sub("N", redact.redact_home_paths(line))


def failure_signature(output: str) -> str:
    return normalized_failure_line(output)[:SIGNATURE_CHARS]


def signature_hash(line: str) -> str:
    return hashlib.sha256(line.encode()).hexdigest()[:16] if line else ""


type Clock = Callable[[], datetime]


@dataclass
class Context:
    state_dir: Path = field(default_factory=state_dir)
    now: Clock = field(default=lambda: datetime.now(UTC))


def timestamp(moment: datetime) -> str:
    return moment.astimezone(UTC).isoformat(timespec="microseconds").replace("+00:00", "Z")


def record(head: tuple[str, str, str], occurred_at: str, key: str, attrs: Attrs) -> Record:
    producer, session_id, event_type = head
    digest = hashlib.sha256(
        "\0".join((producer, session_id, event_type, occurred_at, key)).encode()
    ).hexdigest()
    return {
        "schema": SCHEMA,
        "event_id": digest,
        "producer": producer,
        "session_id": session_id,
        "event_type": event_type,
        "occurred_at": occurred_at,
        "attrs": attrs,
    }


def _text(envelope: Envelope, key: str) -> str:
    value = envelope.get(key)
    return value if isinstance(value, str) else ""


def _session(envelope: Envelope) -> str:
    session_id = _text(envelope, "session_id")
    if not session_id or any(ord(char) < 32 or ord(char) == 127 for char in session_id):
        raise ValueError("session_id is required")
    return session_id


def _argument_strings(value: object) -> list[str]:
    if isinstance(value, str):
        return [value] if value else []
    if isinstance(value, dict):
        out: list[str] = []
        for item in value.values():
            out.extend(_argument_strings(item))
        return out
    if isinstance(value, list | tuple):
        out = []
        for item in value:
            out.extend(_argument_strings(item))
        return out
    return []


def tool_call_attrs(envelope: Envelope) -> Attrs:
    arguments = envelope.get("tool_input", {})
    canonical = canonical_arguments(arguments)
    command = command_text(arguments)
    shape = command_shape(command)
    workdir = ""
    if isinstance(arguments, dict):
        workdir = next(
            (v for k in ("workdir", "cwd") if isinstance(v := arguments.get(k), str) and v), ""
        )
    attrs: Attrs = {
        "tool_use_id": _text(envelope, "tool_use_id"),
        "tool_name": _text(envelope, "tool_name"),
        "arguments_hash": arguments_hash(canonical),
        "arguments_length": len(canonical.encode()),
        "command_head": shape.head,
        "command_sub": shape.sub,
        "segments": shape.segments,
        "verification_kinds": list(shape.verification_kinds),
        "gate_run": shape.gate_run,
        "targets": targets(arguments, canonical, command_tokens(command)),
        "gate_bypass": gate_bypass(command, shape.head),
        "workdir": redact_home(workdir or _text(envelope, "cwd")),
    }
    decoded_text = "\n".join(_argument_strings(arguments))
    decoded_kinds = redact.detect_exposure_kinds(decoded_text) if decoded_text else ()
    canonical_kinds = redact.detect_exposure_kinds(canonical)
    exposure_kinds = tuple(dict.fromkeys((*decoded_kinds, *canonical_kinds)))
    if exposure_kinds:
        attrs["exposure_kinds"] = list(exposure_kinds)
        attrs["exposure_surface"] = "tool_arguments"
        snippet_source = decoded_text if decoded_kinds else canonical
        snippet = redact.build_exposure_snippet(snippet_source)
        if snippet:
            attrs["exposure_snippet"] = snippet
    return attrs


def tool_failure_attrs(envelope: Envelope) -> Attrs:
    raw_error = _text(envelope, "error")
    line = normalized_failure_line(raw_error)
    attrs: Attrs = {
        "tool_use_id": _text(envelope, "tool_use_id"),
        "tool_name": _text(envelope, "tool_name"),
        "failure_signature": line[:SIGNATURE_CHARS],
        "failure_signature_hash": signature_hash(line),
        "interrupted": int(envelope.get("is_interrupt") is True),
    }
    exit_code = envelope.get("exit_code")
    if isinstance(exit_code, int | float) and not isinstance(exit_code, bool):
        attrs["exit_code"] = exit_code
    exposure_kinds = redact.detect_exposure_kinds(raw_error)
    if exposure_kinds:
        attrs["exposure_kinds"] = list(exposure_kinds)
        attrs["exposure_surface"] = "error_output"
        snippet = redact.build_exposure_snippet(raw_error)
        if snippet:
            attrs["exposure_snippet"] = snippet
    return attrs


def _state_path(context: Context, producer: str, session_id: str) -> Path:
    digest = hashlib.sha256(f"{producer}\0{session_id}".encode()).hexdigest()[:32]
    return context.state_dir / f"{digest}.turn"


def turn_open(context: Context, producer: str, session_id: str) -> int:
    path = _state_path(context, producer, session_id)
    try:
        age = time.time() - path.stat().st_mtime
    except OSError:
        return 0
    return int(age < TURN_STALE_SECONDS)


def open_turn(context: Context, producer: str, session_id: str, prompt_id: str) -> None:
    context.state_dir.mkdir(parents=True, exist_ok=True, mode=0o700)
    marker = {"prompt_id": prompt_id, "opened_at": timestamp(context.now())}
    atomic_write(_state_path(context, producer, session_id), json.dumps(marker) + "\n")


def close_turn(context: Context, producer: str, session_id: str) -> None:
    _state_path(context, producer, session_id).unlink(missing_ok=True)


def _prompt_records(
    head: tuple[str, str], envelope: Envelope, context: Context, occurred_at: str
) -> Iterator[Record]:
    producer, session_id = head
    prompt_id = (
        _text(envelope, "prompt_id")
        or hashlib.sha256(f"{producer}\0{session_id}\0{occurred_at}".encode()).hexdigest()[:16]
    )
    raw_prompt = _text(envelope, "prompt")
    attrs: Attrs = {
        "prompt_id": prompt_id,
        "prompt_length": len(raw_prompt),
        "turn_open": turn_open(context, producer, session_id),
    }
    exposure_kinds = redact.detect_exposure_kinds(raw_prompt)
    if exposure_kinds:
        attrs["exposure_kinds"] = list(exposure_kinds)
        attrs["exposure_surface"] = "prompt"
        snippet = redact.build_exposure_snippet(raw_prompt)
        if snippet:
            attrs["exposure_snippet"] = snippet
    open_turn(context, producer, session_id, prompt_id)
    yield record((producer, session_id, "prompt_submitted"), occurred_at, prompt_id, attrs)


def _is_prompt_entry(entry: dict[str, Any], prompt_id: str) -> bool:
    if entry.get("type") != "user" or entry.get("isMeta") or entry.get("isSidechain"):
        return False
    if prompt_id:
        return entry.get("promptId") == prompt_id
    message = entry.get("message")
    return (
        isinstance(message, dict)
        and isinstance(message.get("content"), str)
        and "toolUseResult" not in entry
    )


@dataclass(frozen=True, slots=True)
class TurnMetrics:
    reasoning_tokens: float = 0.0
    response_model: str = ""
    stop_reason: str = ""
    assistant_text_chars: int = 0
    thinking_chars: int = 0
    ends_with_question: int = 0
    assistant_messages: int = 0


@dataclass(slots=True)
class _MessageSnapshot:
    model: str = ""
    reasoning_tokens: float = 0.0
    stop_reason: str = ""
    text_chars: int = 0
    thinking_chars: int = 0
    last_text_question: bool | None = None


def _short_token(value: object, *, fallback: str = "") -> str:
    if not isinstance(value, str):
        return fallback
    cleaned = value.strip()
    if not cleaned:
        return ""
    return cleaned if _SHORT_TOKEN.match(cleaned) else fallback


def _content_metrics(content: object) -> tuple[int, int, bool | None]:
    if isinstance(content, str):
        cleaned = content.rstrip(_TRAILING_WRAP)
        return len(content), 0, (cleaned.endswith("?") if cleaned else None)
    if not isinstance(content, list):
        return 0, 0, None
    text_chars = 0
    thinking_chars = 0
    last_question: bool | None = None
    for block in content:
        if not isinstance(block, dict):
            continue
        block_type = block.get("type")
        if block_type == "text" and isinstance(text := block.get("text"), str):
            text_chars += len(text)
            cleaned = text.rstrip(_TRAILING_WRAP)
            if cleaned:
                last_question = cleaned.endswith("?")
        elif block_type == "thinking":
            thought = block.get("thinking")
            if not isinstance(thought, str):
                thought = block.get("text")
            if isinstance(thought, str):
                thinking_chars += len(thought)
    return text_chars, thinking_chars, last_question


def _assistant_entry(entry: dict[str, Any]) -> tuple[str, _MessageSnapshot] | None:
    message = entry.get("message")
    if (
        entry.get("type") != "assistant"
        or entry.get("isSidechain")
        or not isinstance(message, dict)
    ):
        return None
    usage = message.get("usage") if isinstance(message.get("usage"), dict) else {}
    details = usage.get("output_tokens_details") if isinstance(usage, dict) else None
    thinking = details.get("thinking_tokens", 0) if isinstance(details, dict) else 0
    model = message.get("model")
    text_chars, thinking_chars, last_question = _content_metrics(message.get("content"))
    key = str(message.get("id") or entry.get("uuid") or "")
    snapshot = _MessageSnapshot(
        model=model if isinstance(model, str) else "",
        reasoning_tokens=float(thinking) if isinstance(thinking, int | float) else 0.0,
        stop_reason=_short_token(message.get("stop_reason")),
        text_chars=text_chars,
        thinking_chars=thinking_chars,
        last_text_question=last_question,
    )
    return key, snapshot


def _merge_snapshot(
    turn: dict[str, _MessageSnapshot], key: str, incoming: _MessageSnapshot
) -> None:
    existing = turn.get(key)
    if existing is None:
        turn[key] = _MessageSnapshot(
            model=incoming.model,
            reasoning_tokens=incoming.reasoning_tokens,
            stop_reason=incoming.stop_reason,
            text_chars=incoming.text_chars,
            thinking_chars=incoming.thinking_chars,
            last_text_question=incoming.last_text_question,
        )
        return
    if incoming.model:
        existing.model = incoming.model
    existing.reasoning_tokens = incoming.reasoning_tokens
    if incoming.stop_reason:
        existing.stop_reason = incoming.stop_reason
    existing.text_chars += incoming.text_chars
    existing.thinking_chars += incoming.thinking_chars
    if incoming.last_text_question is not None:
        existing.last_text_question = incoming.last_text_question


def _entries(transcript: Path) -> Iterator[dict[str, Any]]:
    with transcript.open(encoding="utf-8", errors="replace") as lines:
        for line in lines:
            try:
                entry = json.loads(line)
            except ValueError:
                continue
            if isinstance(entry, dict):
                yield entry


def _summarize_metrics(turn: dict[str, _MessageSnapshot]) -> TurnMetrics:
    real = [snap for snap in turn.values() if snap.model != "<synthetic>"]
    models = [snap.model for snap in real if snap.model]
    stops = [snap.stop_reason for snap in real if snap.stop_reason]
    questions = [snap.last_text_question for snap in real if snap.last_text_question is not None]
    return TurnMetrics(
        reasoning_tokens=sum(snap.reasoning_tokens for snap in turn.values()),
        response_model=models[-1] if models else "",
        stop_reason=stops[-1] if stops else "",
        assistant_text_chars=sum(snap.text_chars for snap in real),
        thinking_chars=sum(snap.thinking_chars for snap in real),
        ends_with_question=int(questions[-1]) if questions else 0,
        assistant_messages=len(real),
    )


def transcript_metrics(transcript: Path, prompt_id: str) -> TurnMetrics:
    by_prompt: dict[str, _MessageSnapshot] | None = None
    closed = False
    since_last: dict[str, _MessageSnapshot] = {}
    for entry in _entries(transcript):
        started = False
        if by_prompt is None and prompt_id and _is_prompt_entry(entry, prompt_id):
            by_prompt = {}
            started = True
        if _is_prompt_entry(entry, ""):
            since_last = {}
            if not started and by_prompt is not None:
                closed = True
        parsed = _assistant_entry(entry)
        if parsed is None:
            continue
        key, snapshot = parsed
        _merge_snapshot(since_last, key, snapshot)
        if by_prompt is not None and not closed:
            _merge_snapshot(by_prompt, key, snapshot)
    return _summarize_metrics(by_prompt if by_prompt is not None else since_last)


def transcript_usage(transcript: Path, prompt_id: str) -> tuple[float, str]:
    metrics = transcript_metrics(transcript, prompt_id)
    return metrics.reasoning_tokens, metrics.response_model


def _nonneg_ms(value: object) -> float | None:
    if isinstance(value, bool) or not isinstance(value, int | float):
        return None
    numeric = float(value)
    return round(numeric, 3) if math.isfinite(numeric) and numeric >= 0.0 else None


def _latency_from_mapping(source: object) -> float | None:
    if not isinstance(source, dict):
        return None
    for key in _LATENCY_MS_KEYS:
        parsed = _nonneg_ms(source.get(key))
        if parsed is not None:
            return parsed
    return None


def _extract_latency_ms(envelope: Envelope) -> float | None:
    direct = _latency_from_mapping(envelope)
    if direct is not None:
        return direct
    timing = envelope.get("timing")
    nested = _latency_from_mapping(timing)
    if nested is not None:
        return nested
    if isinstance(timing, dict):
        start_ms = _nonneg_ms(timing.get("start_ms"))
        end_ms = _nonneg_ms(timing.get("end_ms"))
        if start_ms is not None and end_ms is not None and end_ms >= start_ms:
            return round(end_ms - start_ms, 3)
    return None


def _turn_stop_attrs(envelope: Envelope) -> Attrs:
    prompt_id = _text(envelope, "prompt_id")
    path = _text(envelope, "transcript_path")
    try:
        metrics = transcript_metrics(Path(path), prompt_id) if path else TurnMetrics()
    except OSError:
        metrics = TurnMetrics()
    attrs: Attrs = {
        "prompt_id": prompt_id,
        "reasoning_tokens": metrics.reasoning_tokens,
        "response_model": metrics.response_model,
        "stop_reason": metrics.stop_reason,
        "assistant_text_chars": metrics.assistant_text_chars,
        "thinking_chars": metrics.thinking_chars,
        "ends_with_question": metrics.ends_with_question,
        "assistant_messages": metrics.assistant_messages,
    }
    latency_ms = _extract_latency_ms(envelope)
    if latency_ms is not None:
        attrs["latency_ms"] = latency_ms
    return attrs


def _error_class(envelope: Envelope) -> str:
    error = envelope.get("error")
    if isinstance(error, dict):
        error = error.get("type")
    return error if isinstance(error, str) and _ERROR_CLASS.match(error) else "unknown"


def _claude(event: str, envelope: Envelope, context: Context, occurred_at: str) -> Iterator[Record]:
    session_id = _session(envelope)
    head = ("claude-code", session_id)
    prompt_id = _text(envelope, "prompt_id")
    if event == "UserPromptSubmit":
        yield from _prompt_records(head, envelope, context, occurred_at)
        return
    if event in ("Stop", "StopFailure"):
        close_turn(context, *head)
    simple: dict[str, tuple[str, Callable[[Envelope], Attrs], str]] = {
        "PreToolUse": ("tool_call", tool_call_attrs, "tool_use_id"),
        "PostToolUseFailure": ("tool_failure", tool_failure_attrs, "tool_use_id"),
        "Stop": ("turn_stop", _turn_stop_attrs, "prompt_id"),
        "StopFailure": (
            "turn_failure",
            lambda env: {"prompt_id": prompt_id, "error_class": _error_class(env)},
            "prompt_id",
        ),
        "SubagentStart": (
            "subagent_start",
            lambda env: {
                "agent_id": _text(env, "agent_id"),
                "agent_type": _text(env, "agent_type"),
                "prompt_id": prompt_id,
            },
            "agent_id",
        ),
        "PreCompact": (
            "compaction",
            lambda env: {"trigger": _short_token(_text(env, "trigger"), fallback="unknown")},
            "trigger",
        ),
    }
    if event not in simple:
        raise ValueError(f"unsupported claude-code hook: {event}")
    event_type, derive, key = simple[event]
    yield record((*head, event_type), occurred_at, _text(envelope, key), derive(envelope))


def _omp_simple(event: str, envelope: Envelope) -> tuple[str, str, Attrs] | None:
    if event == "tool_call":
        return "tool_call", _text(envelope, "tool_use_id"), tool_call_attrs(envelope)
    if event == "tool_result":
        return "tool_failure", _text(envelope, "tool_use_id"), tool_failure_attrs(envelope)
    if event == "tool_approval_resolved":
        tool_use_id = _text(envelope, "tool_use_id")
        attrs: Attrs = {
            "tool_use_id": tool_use_id,
            "tool_name": _text(envelope, "tool_name"),
            "approved": int(envelope.get("approved") is True),
        }
        return "approval", tool_use_id, attrs
    if event in ("auto_retry_start", "auto_retry_end"):
        attempt = envelope.get("attempt")
        phase = event.removeprefix("auto_retry_")
        number = attempt if isinstance(attempt, int | float) else 0
        retry: Attrs = {"attempt": number, "phase": phase}
        if phase == "end":
            retry["success"] = int(envelope.get("success") is True)
        return "retry", f"{phase}:{number}", retry
    if event == "session_compact":
        trigger = _short_token(_text(envelope, "trigger"), fallback="unknown")
        return "compaction", trigger, {"trigger": trigger}
    return None


def _omp(event: str, envelope: Envelope, context: Context, occurred_at: str) -> Iterator[Record]:
    session_id = _session(envelope)
    if event == "input":
        if envelope.get("idle") is False:
            attrs = {"prompt_length": len(_text(envelope, "text"))}
            yield record(("omp", session_id, "steer"), occurred_at, "", attrs)
        return
    simple = _omp_simple(event, envelope)
    if simple is None:
        raise ValueError(f"unsupported omp hook: {event}")
    event_type, key, attrs = simple
    yield record(("omp", session_id, event_type), occurred_at, key, attrs)


_PRODUCERS = {"claude-code": _claude, "omp": _omp}


def iter_records(
    producer: str, hook_event: str, envelope: Envelope, context: Context | None = None
) -> Iterator[Record]:
    if producer not in _PRODUCERS:
        raise ValueError(f"producer must be one of {', '.join(PRODUCERS)}")
    context = context or Context()
    yield from _PRODUCERS[producer](hook_event, envelope, context, timestamp(context.now()))


def normalize(
    producer: str, hook_event: str, envelope: Envelope, context: Context | None = None
) -> list[Record]:
    return list(iter_records(producer, hook_event, envelope, context))


def atomic_write(destination: Path, content: str) -> None:
    descriptor, temporary = tempfile.mkstemp(
        prefix=f".{destination.name}.", suffix=".tmp", dir=destination.parent
    )
    try:
        with os.fdopen(descriptor, "w", encoding="utf-8") as handle:
            handle.write(content)
        os.replace(temporary, destination)
    finally:
        Path(temporary).unlink(missing_ok=True)


def write(item: Record, inbox: Path | None = None) -> Path:
    inbox = inbox or inbox_dir()
    inbox.mkdir(parents=True, exist_ok=True)
    destination = inbox / f"{item['event_id']}.json"
    atomic_write(destination, json.dumps(item, separators=(",", ":")) + "\n")
    return destination


def log(producer: str, hook_event: str, problem: str) -> None:
    try:
        path = log_file()
        path.parent.mkdir(parents=True, exist_ok=True)
        with path.open("a", encoding="utf-8") as handle:
            handle.write(f"{timestamp(datetime.now(UTC))} {producer} {hook_event} {problem}\n")
    except OSError:
        pass


def _drain_one_batch(config: Path | None) -> None:
    from agent_introspection import spool

    endpoint = spool.hook_endpoint(config)
    if endpoint is not None:
        spool.drain(endpoint, max_batches=1)


def main(
    producer: str,
    hook_event: str,
    config: Path | None = None,
    read_envelope: Callable[[], str] = read_stdin,
) -> int:
    try:
        envelope = json.loads(read_envelope())
        if not isinstance(envelope, dict):
            raise ValueError("envelope must be a JSON object")
        for item in iter_records(producer, hook_event, envelope):
            write(item)
    except (OSError, ValueError) as exc:
        log(producer[:32], hook_event[:64], type(exc).__name__)
    try:
        _drain_one_batch(config)
    except (OSError, ValueError) as exc:
        log("spool", type(exc).__name__, "0")
    return 0
