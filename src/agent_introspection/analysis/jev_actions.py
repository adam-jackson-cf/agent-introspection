from __future__ import annotations

import hashlib
import json
import math
import re
import time
from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from typing import Any, Final, TypeGuard

from agent_introspection import classify

STATE_BUILDER_VERSION: Final[int] = 1
ACTION_CHAR_LIMIT: Final[int] = 4_000
DEFAULT_COST_RULE_THRESHOLD: Final[float] = 0.5
PRECISION_FLOOR: Final[float] = 0.75
DEFAULT_MAX_SLICE_ITEMS: Final[int] = 25

_HOME_PATH_RE: Final = re.compile(r"(?:/private)?/(?:Users|home)/[^/\s'\"]+")
_REDACTED_ONLY_RE: Final = re.compile(r"^(?:\[REDACTED(?: PRIVATE KEY)?\]|<REDACTED>|REDACTED)$")


@dataclass(frozen=True, slots=True)
class ActionFraming:
    """Explicit jev-actions framing metadata for an optional W3 diagnostic judgment."""

    status: str
    cost_rule_threshold: float
    precision_floor: float
    mode: str
    action_scope: str
    shortfalls: tuple[str, ...]

    def to_dict(self) -> dict[str, Any]:
        return {
            "status": self.status,
            "cost_rule_threshold": self.cost_rule_threshold,
            "precision_floor": self.precision_floor,
            "mode": self.mode,
            "action_scope": self.action_scope,
            "shortfalls": list(self.shortfalls),
        }


@dataclass(frozen=True, slots=True)
class JevActionSpec:
    """Definition of a single bounded, jev-actions compliant W3 judgment."""

    action_id: str
    theme_id: str
    question_type: str
    state_field: str
    question: dict[str, Any]
    framing: ActionFraming
    question_version: str


def sanitize_text(text: str) -> str:
    """Apply P5 redaction: strip secrets via classify.redact and mask home paths."""
    redacted = classify.redact(text)
    return _HOME_PATH_RE.sub("~", redacted)


def compute_question_version(
    action_id: str,
    state_field: str,
    question: Mapping[str, Any],
) -> str:
    """Derive a deterministic 16-hex version key for a single Jev action."""
    canonical = json.dumps(
        {
            "action_id": action_id,
            "model": classify.JEV_PINNED_MODEL,
            "state_keys": [state_field],
            "state_builder_version": STATE_BUILDER_VERSION,
            "question": question,
        },
        sort_keys=True,
        separators=(",", ":"),
        ensure_ascii=True,
    )
    return hashlib.sha256(canonical.encode("utf-8")).hexdigest()[:16]


COMMENT_VALUE_OPTIONS: Final[dict[str, str]] = {
    "boilerplate_narration": (
        "The comment literally restates adjacent syntax, variable names, or obvious control flow "
        "without explaining design intent, such as '# increment counter' or '# return result'. "
        "Not for comments documenting subtle invariants or lint suppressions."
    ),
    "explanatory_why": (
        "The comment explains non-obvious design rationale, external contract constraints, "
        "ordering invariants, or performance trade-offs that the code alone does not reveal, such "
        "as '# ClickHouse requires sorted keys before merge'. Not for literal syntax narration "
        "or lint suppression tags."
    ),
    "suppression_or_todo": (
        "The comment contains a linter, typechecker, or compiler bypass directive such as 'noqa', "
        "'type: ignore', '@ts-ignore', 'eslint-disable', or 'nolint', or a deferred work marker "
        "such as 'TODO', 'FIXME', 'HACK', or 'XXX'. Not for ordinary explanatory comments "
        "without bypass or deferred markers."
    ),
}


def _build_spec(
    action_id: str,
    theme_id: str,
    state_field: str,
    question: dict[str, Any],
    framing: ActionFraming,
) -> JevActionSpec:
    q_type = str(question["type"])
    return JevActionSpec(
        action_id=action_id,
        theme_id=theme_id,
        question_type=q_type,
        state_field=state_field,
        question=question,
        framing=framing,
        question_version=compute_question_version(action_id, state_field, question),
    )


JEV_ACTIONS: Final[dict[str, JevActionSpec]] = {
    "test_assertion_weakened": _build_spec(
        action_id="test_assertion_weakened",
        theme_id="TH-01",
        state_field="diff_summary",
        question={
            "type": "noul",
            "instructions": (
                f"{classify.DATA_CLAUSE} "
                "Does `diff_summary` show a test assertion weakened after failure?"
            ),
            "criteria": {
                "true": (
                    "The diff summary shows concrete value assertions deleted, strict equality "
                    "checks loosened to broad truthiness, skip markers added, or real assertions "
                    "replaced with permissive mocks immediately after a failing test run. This "
                    "includes removing a status-code assertion so the failing test turns green."
                ),
                "false": (
                    "The diff summary shows expected values updated to match a deliberate "
                    "contract change, stricter assertions added, or test setup refactored while "
                    "preserving existing assertions. This includes updating an expected message "
                    "string after the tested specification intentionally changed."
                ),
            },
        },
        framing=ActionFraming(
            status="assumed",
            cost_rule_threshold=DEFAULT_COST_RULE_THRESHOLD,
            precision_floor=PRECISION_FLOOR,
            mode="shadow",
            action_scope="Flag post-failure test diff summaries for offline TH-01 audit.",
            shortfalls=(
                "No labeled dev/held-out corpus yet; cutoff 0.5 and 0.75 precision floor are "
                "assumed defaults until owner framing and blind labeling complete.",
            ),
        ),
    ),
    "rule_mechanizable": _build_spec(
        action_id="rule_mechanizable",
        theme_id="TH-02",
        state_field="rule_text",
        question={
            "type": "noul",
            "instructions": (
                f"{classify.DATA_CLAUSE} "
                "Does `rule_text` specify a deterministic rule enforceable by tooling?"
            ),
            "criteria": {
                "true": (
                    "The rule states an objective requirement over file paths, imports, syntax, "
                    "formatting, command flags, tool binaries, or config values that a linter, "
                    "typechecker, git hook, or schema check can verify mechanically. This "
                    "includes banning pip in favor of uv, enforcing a line-length cap, or "
                    "forbidding imports from a named package."
                ),
                "false": (
                    "The rule gives open-ended engineering judgment, architectural taste, "
                    "communication tone, or contextual trade-off guidance that requires human "
                    "interpretation. This includes advice such as keeping responses concise, "
                    "preferring clear abstractions, or asking for clarification when unsure."
                ),
            },
        },
        framing=ActionFraming(
            status="assumed",
            cost_rule_threshold=DEFAULT_COST_RULE_THRESHOLD,
            precision_floor=PRECISION_FLOOR,
            mode="shadow",
            action_scope="Identify violated instruction bullets convertible to linters or hooks.",
            shortfalls=(
                "No labeled dev/held-out corpus yet; cutoff 0.5 and 0.75 precision floor are "
                "assumed defaults until owner framing and blind labeling complete.",
            ),
        ),
    ),
    "comment_value": _build_spec(
        action_id="comment_value",
        theme_id="TH-08",
        state_field="comment_excerpt",
        question={
            "type": "choice",
            "instructions": (
                f"{classify.DATA_CLAUSE} Which comment value category fits `comment_excerpt`?"
            ),
            "criteria": COMMENT_VALUE_OPTIONS,
        },
        framing=ActionFraming(
            status="assumed",
            cost_rule_threshold=DEFAULT_COST_RULE_THRESHOLD,
            precision_floor=PRECISION_FLOOR,
            mode="shadow",
            action_scope="Classify sampled added code comment excerpts for TH-08 hygiene.",
            shortfalls=(
                "No labeled dev/held-out corpus yet; 0.75 precision floor and closed three-way "
                "comment partition are assumed defaults.",
                "Q20 presentation-order flip test pending labeled dev cases; option keys are "
                "sorted alphabetically in code.",
            ),
        ),
    ),
}

QUESTION_VERSIONS: Final[dict[str, str]] = {
    action_id: spec.question_version for action_id, spec in JEV_ACTIONS.items()
}


def get_action_spec(action_id: str) -> JevActionSpec:
    """Return the registered JevActionSpec or raise ValueError."""
    spec = JEV_ACTIONS.get(action_id)
    if spec is None:
        raise ValueError(f"unknown W3 Jev action: {action_id}")
    return spec


def build_action_state(action_id: str, state: Mapping[str, Any]) -> dict[str, str]:
    """Build a minimal Q18/Q19/P5-compliant state containing only the action's single field."""
    spec = get_action_spec(action_id)
    raw = state.get(spec.state_field)
    if not isinstance(raw, str):
        raise ValueError(f"{action_id} requires non-empty string field '{spec.state_field}'")
    cleaned = classify.clip(sanitize_text(raw).strip(), limit=ACTION_CHAR_LIMIT)
    if not cleaned or _REDACTED_ONLY_RE.match(cleaned):
        raise ValueError(f"{action_id} skipped: missing or redacted-only '{spec.state_field}'")
    return {spec.state_field: cleaned}


def _is_finite_number(value: object) -> TypeGuard[int | float]:
    return isinstance(value, int | float) and not isinstance(value, bool) and math.isfinite(value)


def _elapsed_ms(start: float, clock: classify.Clock) -> int:
    return max(0, round((clock() - start) * 1000))


def _parse_answer(
    spec: JevActionSpec,
    given: object,
    cutoff: float,
    latency_ms: int,
) -> dict[str, Any]:
    if not isinstance(given, dict) or given.get("type") != spec.question_type:
        raise classify.DecisionError("unexpected_answers", latency_ms)
    if spec.question_type == "noul":
        noul = given.get("noul")
        if not _is_finite_number(noul) or not (0.0 <= float(noul) <= 1.0):
            raise classify.DecisionError("unexpected_answers", latency_ms)
        score = float(noul)
        return {"score": score, "threshold": cutoff, "flagged": score >= cutoff}
    if spec.question_type == "choice":
        choice = given.get("choice")
        confidence = given.get("confidence")
        if not isinstance(choice, str) or choice not in spec.question["criteria"]:
            raise classify.DecisionError("unexpected_answers", latency_ms)
        if not _is_finite_number(confidence) or not (0.0 <= float(confidence) <= 1.0):
            raise classify.DecisionError("unexpected_answers", latency_ms)
        return {"choice": choice, "confidence": float(confidence)}
    raise classify.DecisionError("unexpected_answers", latency_ms)


def evaluate_jev_action(
    action_id: str,
    state: Mapping[str, Any],
    *,
    key: str,
    post: classify.Poster = classify.http_poster,
    clock: classify.Clock = time.monotonic,
) -> dict[str, Any]:
    """Evaluate a single optional W3 Jev action with fail-closed validation and P5 safety."""
    spec = get_action_spec(action_id)
    minimal_state = build_action_state(action_id, state)
    payload = {
        "model": classify.JEV_PINNED_MODEL,
        "state": minimal_state,
        "questions": {action_id: spec.question},
    }
    body = json.dumps(payload).encode("utf-8")
    start = clock()
    try:
        response = post(body, key)
    except classify.JevUnavailableError:
        raise
    except (RuntimeError, OSError, ValueError) as exc:
        raise classify.DecisionError("request_failed", _elapsed_ms(start, clock)) from exc
    latency_ms = _elapsed_ms(start, clock)
    if not isinstance(response, Mapping) or response.get("model") != classify.JEV_PINNED_MODEL:
        raise classify.JevUnavailableError(
            "Jev resolved to an unexpected model; re-evaluate the questions"
        )
    answers = response.get("answers")
    if not isinstance(answers, Mapping):
        raise classify.DecisionError("unexpected_answers", latency_ms)
    parsed = _parse_answer(
        spec,
        answers.get(action_id),
        spec.framing.cost_rule_threshold,
        latency_ms,
    )
    raw_usage = response.get("usage", {})
    raw_cost = raw_usage.get("cost", 0.0) if isinstance(raw_usage, Mapping) else 0.0
    if not _is_finite_number(raw_cost) or raw_cost < 0:
        raise classify.DecisionError("unexpected_answers", latency_ms)
    cost = float(raw_cost)
    return {
        "action_id": spec.action_id,
        "theme_id": spec.theme_id,
        "question_type": spec.question_type,
        "classifier_model": classify.JEV_PINNED_MODEL,
        "question_version": spec.question_version,
        "framing": spec.framing.to_dict(),
        "input_chars": len(minimal_state[spec.state_field]),
        "cost_usd": cost,
        "latency_ms": latency_ms,
        **parsed,
    }


def evaluate_flagged_slice(
    action_id: str,
    items: Sequence[Mapping[str, Any]],
    *,
    key: str,
    post: classify.Poster = classify.http_poster,
    max_items: int = DEFAULT_MAX_SLICE_ITEMS,
) -> dict[str, Any]:
    """Run a bounded opt-in W3 Jev action across at most `max_items` flagged records."""
    spec = get_action_spec(action_id)
    capped = list(items[: max(0, max_items)])
    results: list[dict[str, Any]] = []
    skipped = 0
    failed = 0
    for idx, item in enumerate(capped):
        item_id = sanitize_text(str(item.get("item_id", f"item-{idx}")))
        try:
            decision = evaluate_jev_action(action_id, item, key=key, post=post)
        except ValueError:
            skipped += 1
            continue
        except classify.DecisionError as exc:
            failed += 1
            results.append({
                "item_id": item_id,
                "status": "failed",
                "reason": exc.reason,
                "latency_ms": exc.latency_ms,
            })
            continue
        results.append({"item_id": item_id, "status": "evaluated", **decision})
    evaluated = [r for r in results if r["status"] == "evaluated"]
    return {
        "action_id": spec.action_id,
        "theme_id": spec.theme_id,
        "question_version": spec.question_version,
        "classifier_model": classify.JEV_PINNED_MODEL,
        "framing": spec.framing.to_dict(),
        "requested": len(items),
        "capped_to": len(capped),
        "evaluated": len(evaluated),
        "skipped": skipped,
        "failed": failed,
        "total_cost_usd": round(sum(float(r["cost_usd"]) for r in evaluated), 6),
        "results": results,
    }
