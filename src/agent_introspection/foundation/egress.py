"""Fail-closed read-time egress sanitization gate for CLI stdout, files, and stderr."""

from __future__ import annotations

import json
import sys
from collections.abc import Callable, Mapping
from dataclasses import dataclass
from typing import Any, Final

from agent_introspection.foundation import redact

REDACTED_EGRESS: Final[str] = "[REDACTED_EGRESS]"

SAFE_EXACT_KEYS: Final[frozenset[str]] = frozenset({
    "session_id",
    "root_session_id",
    "task_id",
    "trace_id",
    "span_id",
    "log_id",
    "turn_id",
    "source_id",
    "arguments_hash",
    "failure_signature_hash",
    "status_hash",
    "ts",
    "start_ts",
    "end_ts",
    "day",
    "date",
    "harness",
    "project_bucket",
    "bucket_class",
    "model",
    "theme_id",
    "command_head",
    "command_sub",
})

_FREE_TEXT_EMAIL_KEYS: Final[frozenset[str]] = frozenset({
    "detail",
    "failure_signature",
    "reason",
    "targets",
    "snippet",
    "sample_snippets",
    "message",
    "error",
    "status_message",
    "representative",
    "exemplar",
})


class EgressSanitizationError(RuntimeError):
    """Raised fail-closed when a serialized egress payload still contains secret patterns."""


@dataclass(frozen=True, slots=True)
class EgressAudit:
    """Summary of redactions performed on a single egress payload."""

    scrubbed_fields: int = 0
    detected_kinds: tuple[str, ...] = ()
    fallback_triggered: bool = False


def _default_warn(message: str) -> None:
    print(message, file=sys.stderr)


def _secret_kinds(text: str, *, include_emails: bool) -> tuple[str, ...]:
    kinds = redact.detect_exposure_kinds(text)
    if include_emails:
        return kinds
    return tuple(k for k in kinds if k in redact.SECRET_EXPOSURE_KINDS)


def sanitize_field_value(
    key: str | None,
    text: str,
    *,
    include_emails: bool = False,
    strip_opaque: bool = False,
) -> tuple[str, tuple[str, ...]]:
    """Sanitize one string value respecting ``SAFE_EXACT_KEYS``.

    Structured identifiers/slugs in ``SAFE_EXACT_KEYS`` bypass generic opaque-token
    scrubbing so legitimate model slugs and hashes survive intact, while still being
    checked against high-confidence secret detectors.
    """
    if not text:
        return text, ()
    if key is not None and key in SAFE_EXACT_KEYS:
        high = tuple(
            k
            for k in redact.detect_exposure_kinds(text)
            if k in redact.HIGH_CONFIDENCE_SECRET_KINDS
        )
        cleaned = redact.redact_core_secrets(text, include_emails=include_emails) if high else text
        return redact.redact_home_paths(cleaned), high
    scrub_emails = include_emails or (key is not None and key in _FREE_TEXT_EMAIL_KEYS)
    matched = _secret_kinds(text, include_emails=scrub_emails)
    cleaned = redact.redact_core_secrets(text, include_emails=scrub_emails)
    if strip_opaque:
        cleaned = redact.redact_opaque_tokens(cleaned)
    cleaned = redact.redact_home_paths(cleaned)
    return cleaned, matched


def _walk_sanitize(
    value: Any,
    *,
    key: str | None,
    include_emails: bool,
    kinds: set[str],
    scrubbed: list[int],
) -> Any:
    if isinstance(value, str):
        cleaned, matched = sanitize_field_value(key, value, include_emails=include_emails)
        if cleaned != value or matched:
            scrubbed[0] += 1
            kinds.update(matched)
        return cleaned
    if isinstance(value, Mapping):
        out: dict[Any, Any] = {}
        for raw_k, raw_v in value.items():
            k_str = str(raw_k)
            clean_k = raw_k
            if isinstance(raw_k, str):
                sanitized_k, k_matched = sanitize_field_value(
                    None, raw_k, include_emails=include_emails
                )
                if sanitized_k != raw_k or k_matched:
                    scrubbed[0] += 1
                    kinds.update(k_matched)
                    clean_k = sanitized_k
            out[clean_k] = _walk_sanitize(
                raw_v,
                key=k_str,
                include_emails=include_emails,
                kinds=kinds,
                scrubbed=scrubbed,
            )
        return out
    if isinstance(value, list):
        return [
            _walk_sanitize(
                item, key=key, include_emails=include_emails, kinds=kinds, scrubbed=scrubbed
            )
            for item in value
        ]
    if isinstance(value, tuple):
        return [
            _walk_sanitize(
                item, key=key, include_emails=include_emails, kinds=kinds, scrubbed=scrubbed
            )
            for item in value
        ]
    return value


def _aggressive_scrub_leaf(
    value: Any,
    *,
    key: str | None,
    include_emails: bool,
    kinds: set[str],
    scrubbed: list[int],
) -> Any:
    if isinstance(value, str):
        direct = _secret_kinds(value, include_emails=include_emails)
        paired: tuple[str, ...] = ()
        if not direct and key is not None:
            paired = _secret_kinds(f'"{key}":"{value}"', include_emails=include_emails)
        if direct or paired:
            scrubbed[0] += 1
            kinds.update(direct or paired)
            return REDACTED_EGRESS
        return value
    if isinstance(value, Mapping):
        return {
            raw_k: _aggressive_scrub_leaf(
                raw_v,
                key=str(raw_k),
                include_emails=include_emails,
                kinds=kinds,
                scrubbed=scrubbed,
            )
            for raw_k, raw_v in value.items()
        }
    if isinstance(value, list | tuple):
        return [
            _aggressive_scrub_leaf(
                item, key=key, include_emails=include_emails, kinds=kinds, scrubbed=scrubbed
            )
            for item in value
        ]
    return value


def _default_dumps(value: Any) -> str:
    return json.dumps(value, sort_keys=True, separators=(",", ":"))


def _verify_and_serialize(
    value: Any,
    *,
    include_emails: bool,
    warn: Callable[[str], None],
    dumps: Callable[[Any], str],
) -> tuple[Any, str, EgressAudit]:
    kinds: set[str] = set()
    scrubbed = [0]
    sanitized = _walk_sanitize(
        value, key=None, include_emails=include_emails, kinds=kinds, scrubbed=scrubbed
    )
    serialized = dumps(sanitized)
    remaining = _secret_kinds(serialized, include_emails=include_emails)
    fallback_triggered = False
    if remaining:
        fallback_triggered = True
        kinds.update(remaining)
        before = scrubbed[0]
        sanitized = _aggressive_scrub_leaf(
            sanitized, key=None, include_emails=include_emails, kinds=kinds, scrubbed=scrubbed
        )
        added = max(scrubbed[0] - before, len(remaining))
        warn(f"EgressRedactionWarning: scrubbed {added} secret match(es) before output")
        serialized = dumps(sanitized)
        still_remaining = _secret_kinds(serialized, include_emails=include_emails)
        if still_remaining:
            raise EgressSanitizationError(
                "Egress payload failed fail-closed secret verification "
                f"(remaining kinds: {', '.join(still_remaining)})"
            )
    return (
        sanitized,
        serialized,
        EgressAudit(
            scrubbed_fields=scrubbed[0],
            detected_kinds=tuple(sorted(kinds)),
            fallback_triggered=fallback_triggered,
        ),
    )


def sanitize_payload(
    value: Any,
    *,
    include_emails: bool = False,
    warn: Callable[[str], None] | None = None,
    dumps: Callable[[Any], str] | None = None,
) -> tuple[Any, EgressAudit]:
    """Recursively sanitize a payload and run a fail-closed post-serialization canary."""
    sanitized, _, audit = _verify_and_serialize(
        value,
        include_emails=include_emails,
        warn=warn or _default_warn,
        dumps=dumps or _default_dumps,
    )
    return sanitized, audit


def sanitize_json(
    value: Any,
    *,
    indent: int | None = None,
    sort_keys: bool = True,
    include_emails: bool = False,
    warn: Callable[[str], None] | None = None,
) -> tuple[str, EgressAudit]:
    """Sanitize a payload and return its verified JSON string and audit summary."""
    separators = None if indent is not None else (",", ":")

    def _serialize(obj: Any) -> str:
        return json.dumps(obj, indent=indent, sort_keys=sort_keys, separators=separators)

    _, serialized, audit = _verify_and_serialize(
        value,
        include_emails=include_emails,
        warn=warn or _default_warn,
        dumps=_serialize,
    )
    return serialized, audit


def redact_error_text(message: str) -> str:
    """Scrub credentials, emails, and home paths from CLI error/diagnostic messages."""
    cleaned = redact.redact_core_secrets(message, include_emails=True)
    cleaned = redact.redact_home_paths(cleaned)
    if _secret_kinds(cleaned, include_emails=True):
        return REDACTED_EGRESS
    return cleaned
