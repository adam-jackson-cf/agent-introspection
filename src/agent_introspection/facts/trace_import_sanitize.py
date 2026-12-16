"""Sanitization, command-shape, target, and exposure helpers for local trace import."""

from __future__ import annotations

import hashlib
import json
import re
from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from typing import Final

from agent_introspection.foundation import command_shape, redact

MAX_TARGETS: Final = 20
TARGET_CHARS: Final = 300
SIGNATURE_CHARS: Final = 80
ERROR_MSG_CHARS: Final = 120
ATTR_STR_CHARS: Final = 512

_CRED_KEYS: Final[frozenset[str]] = frozenset((
    "email",
    "extensionPath",
    "err",
    "access",
    "refresh",
    "access_token",
    "refresh_token",
    "id_token",
    "authorization",
    "api_key",
    "secret",
    "password",
))

SPAN_FORBIDDEN_KEYS: Final[frozenset[str]] = _CRED_KEYS | frozenset((
    "prompt",
    "user_prompt",
    "agy.prompt",
    "arguments",
    "output",
    "content",
    "user.email",
    "user.account_id",
    "user.account_uuid",
    "user.id",
    "organization.id",
    "gen_ai.tool.description",
    "pi.gen_ai.tool.call.intent",
    "omp.gen_ai.tool.call.intent",
    "body",
    "prompt_text",
    "response",
    "sessionFile",
    "rolloutPath",
    "server.address",
    "dockerfile",
    "context",
    "exception.stacktrace",
    "gen_ai.tool.call.arguments",
    "gen_ai.tool.call.result",
    "url.full",
    "http.request.header.authorization",
    "db.connection_string",
    "x.command_preview",
    "command_preview",
    "agy.command.preview",
))
LOG_FORBIDDEN_KEYS: Final[frozenset[str]] = SPAN_FORBIDDEN_KEYS | frozenset((
    "cwd",
    "path",
    "error",
    "errorMessage",
    "text",
))
HOOK_FORBIDDEN_KEYS: Final[frozenset[str]] = LOG_FORBIDDEN_KEYS | frozenset((
    "tool_input",
    "tool_response",
    "message",
))

_HOME_FALLBACK_RE: Final = re.compile(
    r"(?<![A-Za-z0-9._-])/(?:Users|home)/[A-Za-z0-9._-]+|(?<![A-Za-z0-9._-])/root(?=[/\s;:,\"]|$)"
)
_HOME_SQL_PARITY_RE: Final = re.compile(r"/(?:Users|home)/[A-Za-z0-9._-]+|/root(?=[/\s;:,\"]|$)")
_PATH_KEYS: Final[tuple[str, ...]] = (
    "path",
    "file_path",
    "notebook_path",
    "Path",
    "TargetFile",
    "filepath",
    "AbsolutePath",
    "SearchPath",
    "DirectoryPath",
)
_CMD_KEYS: Final[tuple[str, ...]] = ("command", "cmd", "CommandLine")
_PATCH_FILE_RE: Final = re.compile(r"\*\*\* (?:Update|Add|Delete) File: ([^\n\\]+)")
_PATH_TOKEN_RE: Final = re.compile(r"^[~.]{0,2}/?[A-Za-z0-9_.@+-]+(?:/[A-Za-z0-9_.@+-]+)*/?$")
_FILE_EXT_RE: Final = re.compile(
    r"\.(?:md|py|ts|tsx|js|mjs|json|jsonl|toml|ya?ml|sh|sql|txt|lock|css|html|rs|go|"
    r"sqlite3?|cfg|ini|csv|xml|plist|log)$"
)
_SENSITIVE_BASE_RE: Final = re.compile(
    r"(?i)^(?:\.env(?:\.[A-Za-z0-9_.-]+)?|\.npmrc|\.netrc|\.pypirc|"
    r"id_(?:rsa|ed25519|ecdsa)(?:\.pub)?|[A-Za-z0-9_.@+-]+\.(?:pem|key|p12|pfx))$"
)
_NUMBER_RE: Final = re.compile(r"^[0-9.]+$")
_OUTPUT_NOISE_RE: Final = re.compile(
    r"^(?:Chunk ID|Wall time|Process exited|Exit code|Original token count|"
    r"Output:|Script completed|Script running)"
)
_DIAGNOSTIC_RE: Final = re.compile(
    r"(?i)(?:error|fail|denied|not permitted|no such|traceback|exception|"
    r"cannot|can't|invalid|not found)"
)
_DIAGNOSTIC_TAIL_RE: Final = re.compile(
    r"(?i)((?:error|fail|denied|not permitted|no such|traceback|exception|"
    r"cannot|can't|invalid|not found).*)"
)
_EXCEPTION_LINE_RE: Final = re.compile(
    r"^[A-Za-z_][A-Za-z0-9_.]*(?:Error|Exception|Exit|Interrupt)(?:\s*\[[A-Z_]+\])?(?::|$)"
)
_GENERIC_LINE_RE: Final = re.compile(
    r"^\s*(?:Traceback \(most recent call last\):|triggerUncaughtException\(|at |File \"|"
    r"node:internal|throw |raise |Script (?:failed|error:?)\s*$|"
    r"error: script \"[^\"]*\" exited|={3,}|- Status: failed)"
)
_DIGITS_RE: Final = re.compile(r"[0-9a-f]{8,}|\d+")
_EXIT_CODE_RES: Final[tuple[re.Pattern[str], ...]] = (
    re.compile(r"Process exited with code (-?\d+)"),
    re.compile(r"(?m)^Exit code:\s*(-?\d+)"),
    re.compile(r"(?i)command exited with (?:code|status)\s+(-?\d+)"),
)
_SEGMENT_SPLIT_RE: Final = re.compile(r"\s*(?:&&|\|\||;|\||\n)\s*")
_ENV_BYPASS_RE: Final = re.compile(
    r"^(?:(?:env\s+|[A-Za-z_][A-Za-z0-9_]*=[^\s;&|\n]*\s+)*)(?:HUSKY=0(?:\s|$)|SKIP=)"
)
_BYPASS_INLINE_RE: Final = re.compile(
    r"(?:\bgit\b[^;&|\n]*(?:--no-verify|--no-gpg-sign)|(?:^|[\s\"'&;|])HUSKY=0|(?:^|[\s\"'&;|])SKIP=)"
)
_BYPASS_IGNORED_HEADS: Final[frozenset[str]] = frozenset((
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
))
_CONTROL_WS_RE: Final = re.compile(r"[\x00-\x1f\x7f\s]+")


@dataclass(frozen=True, slots=True)
class ExposureInfo:
    kinds: tuple[str, ...]
    surface: str
    snippet: str


@dataclass(frozen=True, slots=True)
class ArgsInfo:
    args_hash: str
    args_length: int
    command: str
    targets: tuple[str, ...]
    shape: command_shape.CommandShape | None
    gate_bypass: int
    exposure: ExposureInfo | None


def sha256_hex(text: str) -> str:
    return hashlib.sha256(text.encode("utf-8", errors="replace")).hexdigest()


def _truncate_utf8(text: str, max_bytes: int) -> str:
    raw = text.encode("utf-8", errors="replace")
    if len(raw) <= max_bytes:
        return text
    return raw[:max_bytes].decode("utf-8", errors="ignore")


def sanitize_display_path(text: str, *, max_chars: int = 240) -> str:
    if not text:
        return ""
    cleaned = redact.redact_core_secrets(text, include_emails=True)
    cleaned = redact.redact_home_paths(cleaned)
    return _truncate_utf8(_HOME_FALLBACK_RE.sub("~", cleaned)[:max_chars], max_chars)


def sanitize_text(text: str, *, max_chars: int = ATTR_STR_CHARS) -> str:
    if not text:
        return ""
    cleaned = redact.redact_core_secrets(text, include_emails=True)
    cleaned = redact.redact_home_paths(cleaned)
    return _truncate_utf8(_HOME_SQL_PARITY_RE.sub("~", cleaned)[:max_chars], max_chars)


def sanitize_workdir(raw: object) -> str:
    if not isinstance(raw, str) or not raw.strip():
        return ""
    return sanitize_text(raw.strip(), max_chars=300)


def sanitize_attr_map(
    raw: Mapping[str, str],
    forbidden: frozenset[str],
    *,
    unlimited_keys: frozenset[str] = frozenset(),
) -> dict[str, str]:
    clean: dict[str, str] = {}
    for key, value in raw.items():
        if not value or key in forbidden or key.endswith(".tool.call.intent"):
            continue
        if key in unlimited_keys:
            scrubbed = redact.redact_home_paths(
                redact.redact_core_secrets(value, include_emails=True)
            )
            clean[key] = _HOME_SQL_PARITY_RE.sub("~", scrubbed)
            continue
        cap = (
            SIGNATURE_CHARS
            if key in ("x.failure_signature", "failure_signature", "agy.error.signature")
            else (ERROR_MSG_CHARS if key == "error.message" else ATTR_STR_CHARS)
        )
        sanitized = sanitize_text(value, max_chars=cap)
        if sanitized:
            clean[key] = sanitized
    return clean


def normalize_failure_signature(raw: str) -> tuple[str, str]:
    if not raw or not raw.strip():
        return "", ""
    lines = [
        line.strip()
        for line in raw.splitlines()
        if line.strip() and not _OUTPUT_NOISE_RE.match(line.strip())
    ]
    exceptions = [line for line in lines if _EXCEPTION_LINE_RE.match(line)]
    if exceptions:
        picked = exceptions[-1]
    else:
        diag = [line for line in lines if _DIAGNOSTIC_RE.search(line)]
        specific = [line for line in diag if not _GENERIC_LINE_RE.match(line)]
        picked = specific[0] if specific else (diag[0] if diag else "")
    if picked and not _DIAGNOSTIC_RE.search(picked[:SIGNATURE_CHARS]):
        tail = _DIAGNOSTIC_TAIL_RE.search(picked)
        picked = tail.group(1) if tail else ""
    if not picked:
        return "", ""
    cleaned = redact.redact_home_paths(
        redact.redact_opaque_tokens(redact.redact_core_secrets(picked, include_emails=True))
    )
    cleaned = _CONTROL_WS_RE.sub(
        " ", _DIGITS_RE.sub("N", _HOME_FALLBACK_RE.sub("~", cleaned))
    ).strip()
    return (cleaned[:SIGNATURE_CHARS], sha256_hex(cleaned)[:16]) if cleaned else ("", "")


def extract_exit_code(output: str) -> int | None:
    if not output:
        return None
    for pattern in _EXIT_CODE_RES:
        match = pattern.search(output)
        if match:
            try:
                return int(match.group(1))
            except ValueError:
                return None
    return None


def detect_exposure(text: str, surface: str) -> ExposureInfo | None:
    if not text:
        return None
    kinds = redact.detect_exposure_kinds(text)
    if not kinds:
        return None
    snippet = redact.build_exposure_snippet(text)
    if snippet:
        snippet = _HOME_FALLBACK_RE.sub("~", snippet)[:96]
    return ExposureInfo(kinds=kinds, surface=surface, snippet=snippet)


def attach_exposure_strings(
    attrs: dict[str, str], exposure: ExposureInfo | None, *, prefix: str = "x."
) -> None:
    if exposure is None:
        return
    attrs[f"{prefix}exposure_kinds"] = json.dumps(list(exposure.kinds), separators=(",", ":"))
    attrs[f"{prefix}exposure_surface"] = exposure.surface
    if exposure.snippet:
        attrs[f"{prefix}exposure_snippet"] = exposure.snippet


def detect_gate_bypass(command: str, head: str) -> int:
    if not command:
        return 0
    for seg in _SEGMENT_SPLIT_RE.split(command):
        trimmed = seg.strip()
        if not trimmed:
            continue
        if _ENV_BYPASS_RE.match(trimmed):
            return 1
        tokens = command_shape.command_tokens(trimmed)
        seg_head = tokens[0].rsplit("/", 1)[-1].lower() if tokens else head.lower()
        if seg_head not in _BYPASS_IGNORED_HEADS and _BYPASS_INLINE_RE.search(trimmed):
            return 1
    return 0


def _command_text_from_args(args: object) -> str:
    if not isinstance(args, Mapping):
        return ""
    for key in _CMD_KEYS:
        val = args.get(key)
        if isinstance(val, str) and val.strip():
            return val
        if isinstance(val, list) and all(isinstance(part, str) for part in val):
            joined = " ".join(val).strip()
            if joined:
                return joined
    return ""


def _is_path_token(token: str) -> bool:
    if not token or token.startswith("-") or _NUMBER_RE.match(token):
        return False
    if not _PATH_TOKEN_RE.match(token):
        return False
    return "/" in token or bool(_FILE_EXT_RE.search(token) or _SENSITIVE_BASE_RE.match(token))


def extract_targets(args: object, canonical: str, command: str) -> tuple[str, ...]:
    raw_targets: list[str] = []
    if isinstance(args, Mapping):
        for key in _PATH_KEYS:
            val = args.get(key)
            if isinstance(val, str) and val.strip():
                raw_targets.append(val)
    raw_targets.extend(match.group(1) for match in _PATCH_FILE_RE.finditer(canonical))
    if command:
        for tok in command_shape.command_tokens(command)[1:]:
            cleaned = tok.lstrip("\"'").rstrip("\"';,)")
            if _is_path_token(cleaned):
                raw_targets.append(cleaned)
    seen: set[str] = set()
    out: list[str] = []
    for item in raw_targets:
        safe = _HOME_FALLBACK_RE.sub("~", redact.sanitize_target(item))[:TARGET_CHARS]
        if not safe or safe in seen:
            continue
        seen.add(safe)
        out.append(safe)
        if len(out) >= MAX_TARGETS:
            break
    return tuple(out)


def targets_json(targets: Sequence[str], *, max_json_chars: int | None = None) -> str:
    items = list(targets)
    if max_json_chars is None:
        return json.dumps(items, separators=(",", ":"))
    while items:
        encoded = json.dumps(items, separators=(",", ":"))
        if len(encoded) <= max_json_chars:
            return encoded
        items.pop()
    return "[]"


def _collect_strings(value: object, out: list[str], *, limit: int = 32_768) -> None:
    if sum(len(s) for s in out) >= limit:
        return
    if isinstance(value, str):
        if value:
            out.append(value[:limit])
    elif isinstance(value, list):
        for item in value:
            _collect_strings(item, out, limit=limit)
    elif isinstance(value, Mapping):
        for item in value.values():
            _collect_strings(item, out, limit=limit)


def canonical_args_info(args: object, *, raw_text: str = "") -> ArgsInfo:
    if args is not None and not isinstance(args, str):
        try:
            canonical = json.dumps(args, sort_keys=True, separators=(",", ":"), ensure_ascii=False)
        except (TypeError, ValueError):
            canonical = str(args)
    else:
        canonical = args if isinstance(args, str) else raw_text
    command = _command_text_from_args(args)
    targets = extract_targets(args, canonical, command)
    shape = command_shape.command_shape(command) if command else None
    gate_bypass = detect_gate_bypass(command, shape.head if shape else "") if command else 0
    parts: list[str] = []
    if args is not None:
        _collect_strings(args, parts)
    scan_source = "\n".join(parts) if parts else canonical
    return ArgsInfo(
        args_hash=sha256_hex(canonical)[:16],
        args_length=len(canonical.encode("utf-8", errors="replace")),
        command=command,
        targets=targets,
        shape=shape,
        gate_bypass=gate_bypass,
        exposure=detect_exposure(scan_source, "tool_arguments"),
    )
