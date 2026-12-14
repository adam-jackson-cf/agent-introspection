from __future__ import annotations

import json
import math
import subprocess
import time
import urllib.error
import urllib.request
from collections.abc import Callable, Mapping, Sequence
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass
from datetime import UTC, datetime
from typing import Any, Final, TypeGuard

from agent_introspection.facts import classify_rubric as _rubric, store as facts
from agent_introspection.facts.registry import (
    canonical_service_name,
    canonical_service_sql,
    service_names_with_aliases,
)
from agent_introspection.foundation import redact as _redact

CLASSIFIER_VERSION = _rubric.CLASSIFIER_VERSION
COMMON_QUESTIONS = _rubric.COMMON_QUESTIONS
CORRECTION_KINDS = _rubric.CORRECTION_KINDS
CORRECTION_THRESHOLD = _rubric.CORRECTION_THRESHOLD
DATA_CLAUSE = _rubric.DATA_CLAUSE
FOLLOWUP_ONLY_QUESTIONS = _rubric.FOLLOWUP_ONLY_QUESTIONS
FRICTION_TARGETS = _rubric.FRICTION_TARGETS
HANDOFF_FIT_THRESHOLD = _rubric.HANDOFF_FIT_THRESHOLD
HANDOFF_INTENTS = _rubric.HANDOFF_INTENTS
HAS_FRICTION_THRESHOLD = _rubric.HAS_FRICTION_THRESHOLD
JEV_ENDPOINT = _rubric.JEV_ENDPOINT
JEV_INPUT_USD_PER_MTOK = _rubric.JEV_INPUT_USD_PER_MTOK
JEV_PINNED_MODEL = _rubric.JEV_PINNED_MODEL
PROACTIVE_GAP_THRESHOLD = _rubric.PROACTIVE_GAP_THRESHOLD
PROMPT_CHAR_LIMIT = _rubric.PROMPT_CHAR_LIMIT
QUESTION_VERSION = _rubric.QUESTION_VERSION
QUESTIONS = _rubric.QUESTIONS
SENTIMENTS = _rubric.SENTIMENTS
STATE_KEYS = _rubric.STATE_KEYS
TASK_TYPES = _rubric.TASK_TYPES
THRESHOLDS_PATH = _rubric.THRESHOLDS_PATH
load_thresholds = _rubric.load_thresholds
strip_harness_preambles = _rubric.strip_harness_preambles
_question_version = _rubric.question_version

MAX_ATTEMPTS = 3
WORKERS = 4
TIMEOUT_SECONDS = 15.0

type Poster = Callable[[bytes, str], dict[str, Any]]
type KeySource = Callable[[], str]
type Clock = Callable[[], float]
type KeyCommandRunner = Callable[[Sequence[str]], subprocess.CompletedProcess[str]]
type HttpOpener = Callable[[urllib.request.Request, float], Any]


class JevUnavailableError(RuntimeError):
    pass


class DecisionError(RuntimeError):
    def __init__(self, reason: str, latency_ms: int = 0) -> None:
        super().__init__(reason)
        self.reason = reason
        self.latency_ms = latency_ms


def _elapsed_ms(start: float, clock: Clock) -> int:
    return max(0, round((clock() - start) * 1000))


def redact(text: str) -> str:
    return _redact.redact_egress(text)


def clip(text: str, limit: int = PROMPT_CHAR_LIMIT) -> str:
    if len(text) <= limit:
        return text
    tail = min(limit // 5, 2_000)
    head = limit - tail
    return f"{text[:head]}\n…[{len(text) - head - tail} characters omitted]…\n{text[-tail:]}"


def _run_key_command(command: Sequence[str]) -> subprocess.CompletedProcess[str]:
    return subprocess.run(command, capture_output=True, text=True, timeout=10, check=False)


def _urlopen(request: urllib.request.Request, timeout: float) -> Any:
    return urllib.request.urlopen(request, timeout=timeout)


@dataclass(frozen=True, slots=True)
class TypeSafeAccess:
    run_key_command: KeyCommandRunner = _run_key_command
    urlopen: HttpOpener = _urlopen


SYSTEM_TYPESAFE: Final = TypeSafeAccess()


def _command_key(command: Sequence[str], missing: str, access: TypeSafeAccess) -> str:
    try:
        result = access.run_key_command(command)
    except (OSError, subprocess.TimeoutExpired) as exc:
        raise JevUnavailableError(missing) from exc
    key = result.stdout.strip()
    if result.returncode != 0 or not key:
        raise JevUnavailableError(missing)
    return key


def api_key(key_command: Sequence[str] | None, access: TypeSafeAccess = SYSTEM_TYPESAFE) -> str:
    if key_command is None:
        raise JevUnavailableError("no TypeSafe API key: set [labels] typesafe_key_command")
    return _command_key(
        key_command, "labels.typesafe_key_command printed no TypeSafe API key", access
    )


def http_poster(body: bytes, key: str, access: TypeSafeAccess = SYSTEM_TYPESAFE) -> dict[str, Any]:
    request = urllib.request.Request(
        JEV_ENDPOINT,
        data=body,
        headers={"Authorization": f"Bearer {key}", "Content-Type": "application/json"},
        method="POST",
    )
    try:
        with access.urlopen(request, TIMEOUT_SECONDS) as response:
            return dict(json.load(response))
    except urllib.error.HTTPError as exc:
        with exc:
            code = exc.code
        if code in (401, 402, 403):
            raise JevUnavailableError(
                f"TypeSafe AI refused the key or credit (HTTP {code})"
            ) from None
        raise RuntimeError(f"Jev returned HTTP {code}") from None


def _score_level(answer: dict[str, Any], levels: int) -> int:
    return max(range(levels), key=lambda i: float(answer["probabilities"][str(i)]))


def _is_number(value: object) -> TypeGuard[int | float]:
    return isinstance(value, int | float) and not isinstance(value, bool) and math.isfinite(value)


def usage_cost(usage: object) -> float:
    """Return USD cost from a Jev response usage block."""
    if usage is None:
        return 0.0
    if not isinstance(usage, Mapping):
        raise ValueError("usage must be a mapping")
    if "cost" in usage:
        raw_cost = usage["cost"]
        if not _is_number(raw_cost) or float(raw_cost) < 0:
            raise ValueError("usage.cost must be a finite non-negative number")
        return float(raw_cost)
    if "input_tokens" in usage:
        raw_tokens = usage["input_tokens"]
        if not _is_number(raw_tokens) or float(raw_tokens) < 0:
            raise ValueError("usage.input_tokens must be a finite non-negative number")
        return float(raw_tokens) * JEV_INPUT_USD_PER_MTOK / 1_000_000
    return 0.0


def _followup_fields(answers: dict[str, Any], *, is_first_turn: bool) -> dict[str, Any]:
    if is_first_turn:
        return {
            "correction": 0.0,
            "correction_kind": "",
            "proactive_gap": 0.0,
            "rework_severity": 0,
            "rework_severity_score": 0.0,
        }
    correction = float(answers["correction"]["noul"])
    is_correction = correction >= CORRECTION_THRESHOLD
    rework = answers["rework_severity"]
    return {
        "correction": correction,
        "correction_kind": answers["correction_kind"]["choice"] if is_correction else "",
        "proactive_gap": float(answers["proactive_gap"]["noul"]),
        "rework_severity": _score_level(rework, 3) if is_correction else 0,
        "rework_severity_score": float(rework["score"]) if is_correction else 0.0,
    }


def label(
    answers: dict[str, Any],
    cost: float,
    latency_ms: int = 0,
    *,
    is_first_turn: bool = False,
) -> dict[str, Any]:
    task_type = answers["task_type"]
    sentiment = answers["sentiment"]
    handoff_any_fits = float(answers["handoff_any_fits"]["noul"])
    handoff_intent = (
        answers["handoff_intent"]["choice"] if handoff_any_fits >= HANDOFF_FIT_THRESHOLD else ""
    )
    specificity = answers["prompt_specificity"]
    complexity = answers["complexity"]
    has_friction = float(answers["has_friction"]["noul"])
    friction_raw = answers["friction_target"]
    friction_conf_raw = float(friction_raw["confidence"])
    if has_friction >= HAS_FRICTION_THRESHOLD:
        friction_target = friction_raw["choice"]
        friction_target_confidence = friction_conf_raw
    else:
        friction_target = "none"
        friction_target_confidence = max(0.0, min(1.0, 1.0 - has_friction))

    return {
        "task_type": task_type["choice"],
        "task_type_confidence": float(task_type["confidence"]),
        **_followup_fields(answers, is_first_turn=is_first_turn),
        "sentiment": SENTIMENTS[_score_level(sentiment, len(SENTIMENTS))],
        "sentiment_confidence": float(sentiment["confidence"]),
        "handoff_intent": handoff_intent,
        "handoff_any_fits": handoff_any_fits,
        "prompt_specificity": _score_level(specificity, 3),
        "prompt_specificity_score": float(specificity["score"]),
        "complexity": _score_level(complexity, 3),
        "complexity_score": float(complexity["score"]),
        "friction_target": friction_target,
        "friction_target_confidence": friction_target_confidence,
        "classifier_model": JEV_PINNED_MODEL,
        "classifier_version": CLASSIFIER_VERSION,
        "question_version": QUESTION_VERSION,
        "cost_usd": cost,
        "latency_ms": latency_ms,
    }


def _valid_score(given: dict[str, Any], levels: int) -> bool:
    score, probabilities = given.get("score"), given.get("probabilities")
    return (
        _is_number(score)
        and 0 <= float(score) <= levels - 1
        and isinstance(probabilities, dict)
        and set(probabilities) == {str(level) for level in range(levels)}
        and all(_is_number(p) for p in probabilities.values())
    )


def _valid_answer(question: dict[str, Any], given: object) -> bool:
    if not isinstance(given, dict) or given.get("type") != question["type"]:
        return False
    kind = question["type"]
    if kind == "choice":
        return given.get("choice") in question["criteria"]
    if kind == "noul":
        noul = given.get("noul")
        return _is_number(noul) and 0 <= float(noul) <= 1
    if kind == "score":
        return _valid_score(given, len(question["criteria"]))
    return False


def _answers_match(
    answers: dict[str, Any],
    questions: Mapping[str, dict[str, Any]] = QUESTIONS,
) -> bool:
    return all(
        _valid_answer(question, answers.get(question_id))
        for question_id, question in questions.items()
    )


def decide(
    prompt: str,
    key: str,
    post: Poster,
    *,
    clock: Clock = time.monotonic,
    turn_index: int | None = None,
) -> dict[str, Any]:
    is_first_turn = turn_index == 1
    active_questions = COMMON_QUESTIONS if is_first_turn else QUESTIONS
    state = {"message": clip(strip_harness_preambles(redact(prompt)))}
    body = json.dumps({
        "model": JEV_PINNED_MODEL,
        "state": state,
        "questions": active_questions,
    }).encode()
    start = clock()
    try:
        response = post(body, key)
    except JevUnavailableError:
        raise
    except (RuntimeError, OSError, ValueError) as exc:
        raise DecisionError("request_failed", _elapsed_ms(start, clock)) from exc
    latency_ms = _elapsed_ms(start, clock)
    if response.get("model") != JEV_PINNED_MODEL:
        raise JevUnavailableError("Jev resolved to an unexpected model; re-evaluate the questions")
    answers = response.get("answers", {})
    if not isinstance(answers, dict) or not _answers_match(answers, active_questions):
        raise DecisionError("unexpected_answers", latency_ms)
    try:
        return label(
            answers,
            usage_cost(response.get("usage")),
            latency_ms,
            is_first_turn=is_first_turn,
        )
    except (KeyError, TypeError, ValueError, IndexError) as exc:
        raise DecisionError("unexpected_answers", latency_ms) from exc


_ATTEMPT_KEY_SEP: Final = "#attempt:"
_RAW_LOG_SERVICE_EXPR: Final = "resource.`service.name`::String"


def attempt_prompt_key(
    prompt_key: str,
    classifier_version: int = CLASSIFIER_VERSION,
    question_version: str = QUESTION_VERSION,
) -> str:
    return f"{prompt_key}{_ATTEMPT_KEY_SEP}v{classifier_version}:{question_version}"


def _service_match_sql(expr: str, canonical_names: Sequence[str]) -> str:
    names = service_names_with_aliases(canonical_names)
    if len(names) == 1:
        return f"{expr} = {facts.sql_string(names[0])}"
    return f"{expr} IN ({', '.join(map(facts.sql_string, names))})"


def _prompt_source_sql() -> str:
    canonical_harness = canonical_service_sql(_RAW_LOG_SERVICE_EXPR)
    claude_match = _service_match_sql(_RAW_LOG_SERVICE_EXPR, ("claude-code",))
    codex_match = _service_match_sql(
        _RAW_LOG_SERVICE_EXPR, ("codex-app-server", "codex_cli_rs", "codex_exec")
    )
    omp_match = _service_match_sql(_RAW_LOG_SERVICE_EXPR, ("oh-my-pi",))
    agy_match = _service_match_sql(_RAW_LOG_SERVICE_EXPR, ("antigravity-cli",))
    return f"""    SELECT
        raw.harness AS harness, raw.prompt_key AS prompt_key, raw.session_id AS session_id,
        raw.prompt_id AS prompt_id, raw.ts AS ts, raw.prompt AS prompt,
        if(
            raw.session_id != '',
            toUInt32(row_number() OVER (
                PARTITION BY raw.session_id ORDER BY raw.raw_ts ASC, raw.prompt_key ASC
            )),
            toUInt32(2)
        ) AS turn_index
    FROM (
        SELECT
            {canonical_harness} AS harness, id AS prompt_key,
            multiIf(
                startsWith(harness, 'codex'), attributes_string['conversation.id'],
                harness = 'antigravity-cli', attributes_string['gen_ai.conversation.id'],
                attributes_string['session.id']
            ) AS session_id,
            attributes_string['prompt.id'] AS prompt_id, timestamp AS raw_ts,
            toString(fromUnixTimestamp64Nano(toInt64(timestamp), 'UTC')) AS ts,
            attributes_string['prompt'] AS prompt
        FROM signoz_logs.distributed_logs_v2
        WHERE timestamp > toUInt64(toUnixTimestamp(now() - INTERVAL {{days}} DAY)) * 1000000000
            AND (
                ({claude_match} AND attributes_string['event.name'] = 'user_prompt')
                OR ({codex_match} AND attributes_string['event.name'] = 'codex.user_prompt')
                OR ({omp_match} AND attributes_string['event.name'] = 'omp.user_prompt')
                OR ({agy_match} AND attributes_string['event.name'] = 'agy.user_prompt')
            )
            AND attributes_string['prompt'] != ''
            AND NOT match(attributes_string['prompt'], '^[\\[<]?REDACTED[\\]>]?$')
    ) AS raw"""


def _build_query_template(*, relabel: bool, retry_failed: bool = False) -> str:
    source_sql = _prompt_source_sql()
    attempt_sep = facts.sql_string(_ATTEMPT_KEY_SEP)
    if relabel:
        rubric_pred = "classifier_version >= {min_version} AND question_version = {current_qv}"
        done_expr = f"max(status = 'labelled' AND {rubric_pred})"
    else:
        rubric_pred = (
            f"classifier_version = {CLASSIFIER_VERSION} "
            f"AND question_version = {facts.sql_string(QUESTION_VERSION)}"
        )
        done_expr = "max(status = 'labelled')"
    attempt_filter = (
        "(coalesce(l.attempts, 0) < {max_attempts} OR coalesce(l.last_request_failed, 0) = 1)"
        if retry_failed
        else "coalesce(l.attempts, 0) < {max_attempts}"
    )
    return f"""
SELECT p.harness AS harness, p.prompt_key AS prompt_key, p.session_id AS session_id,
    p.prompt_id AS prompt_id, p.ts AS ts, p.prompt AS prompt, p.turn_index AS turn_index,
    toUInt32(coalesce(l.attempts, 0)) AS attempts
FROM (
{source_sql}
) AS p
LEFT JOIN (
    SELECT
        splitByString({attempt_sep}, prompt_key)[1] AS base_prompt_key,
        maxIf(attempts, {rubric_pred}) AS attempts,
        {done_expr} AS done,
        argMaxIf(reason, classified_at, status != 'labelled' AND {rubric_pred})
            = 'request_failed' AS last_request_failed
    FROM {{database}}.prompt_labels FINAL
    GROUP BY base_prompt_key
) AS l ON l.base_prompt_key = p.prompt_key
WHERE coalesce(l.done, 0) = 0 AND {attempt_filter}
ORDER BY p.ts DESC
LIMIT {{limit}}
FORMAT JSONEachRow
"""


PENDING_QUERY = _build_query_template(relabel=False)
RELABEL_QUERY = _build_query_template(relabel=True)

_PROMPT_LABELS_STRUCTURE: Final = (
    "harness String, session_id String, prompt_key String, prompt_id String, "
    "ts DateTime64(9, 'UTC'), prompt_length UInt32, attempts UInt8, "
    "classified_at DateTime64(3, 'UTC'), status String, reason String, "
    "task_type String, task_type_confidence Float32, correction Float32, "
    "correction_kind String, sentiment String, sentiment_confidence Float32, "
    "proactive_gap Float32, handoff_intent String, handoff_any_fits Float32, "
    "prompt_specificity UInt8, prompt_specificity_score Float32, "
    "complexity UInt8, complexity_score Float32, "
    "rework_severity UInt8, rework_severity_score Float32, "
    "friction_target String, friction_target_confidence Float32, "
    "classifier_model String, classifier_version UInt16, question_version String, "
    "cost_usd Float64, latency_ms UInt32"
)

UNLABELLED: dict[str, Any] = {
    "task_type": "",
    "task_type_confidence": 0.0,
    "correction": 0.0,
    "correction_kind": "",
    "sentiment": "",
    "sentiment_confidence": 0.0,
    "proactive_gap": 0.0,
    "handoff_intent": "",
    "handoff_any_fits": 0.0,
    "prompt_specificity": 0,
    "prompt_specificity_score": 0.0,
    "complexity": 0,
    "complexity_score": 0.0,
    "rework_severity": 0,
    "rework_severity_score": 0.0,
    "friction_target": "",
    "friction_target_confidence": 0.0,
    "classifier_model": JEV_PINNED_MODEL,
    "classifier_version": CLASSIFIER_VERSION,
    "question_version": QUESTION_VERSION,
    "cost_usd": 0.0,
    "latency_ms": 0,
}


def _insert_prompt_labels(rows: list[dict[str, Any]]) -> list[str]:
    structure = f"{facts.sql_string(_PROMPT_LABELS_STRUCTURE)}, "
    columns = ", ".join(rows[0])
    return [
        f"INSERT INTO {facts.DATABASE}.prompt_labels ({columns}) "
        f"SELECT {columns} FROM format(JSONEachRow, {structure}"
        + facts.sql_string("\n".join(chunk))
        + ") SETTINGS date_time_input_format = 'best_effort'"
        for chunk in facts.insert_chunks([json.dumps(row) for row in rows])
    ]


def _pending_query(
    days: int,
    limit: int,
    relabel_below_version: int | None,
    *,
    relabel: bool = False,
    retry_failed: bool = False,
) -> str:
    is_relabel = relabel or relabel_below_version is not None
    template = _build_query_template(relabel=is_relabel, retry_failed=retry_failed)
    if not is_relabel:
        return template.format(
            days=int(days), limit=int(limit), database=facts.DATABASE, max_attempts=MAX_ATTEMPTS
        )
    min_version = (
        CLASSIFIER_VERSION if relabel_below_version is None else int(relabel_below_version)
    )
    return template.format(
        days=int(days),
        limit=int(limit),
        database=facts.DATABASE,
        max_attempts=MAX_ATTEMPTS,
        min_version=min_version,
        current_qv=facts.sql_string(QUESTION_VERSION),
    )


def _row(  # ruff: ignore[too-many-parameters]
    prompt: dict[str, Any],
    key: str,
    post: Poster,
    *,
    clock: Clock = time.monotonic,
    is_relabel: bool = False,
    retry_failed: bool = False,
) -> dict[str, Any]:
    harness = canonical_service_name(str(prompt["harness"]))
    prior_attempts = int(prompt["attempts"])
    attempts = (
        1 if (retry_failed and prior_attempts >= MAX_ATTEMPTS) else min(255, prior_attempts + 1)
    )
    raw_turn = prompt.get("turn_index")
    turn_index = int(raw_turn) if raw_turn is not None else None
    base = {
        "harness": harness,
        "session_id": prompt["session_id"],
        "prompt_key": prompt["prompt_key"],
        "prompt_id": prompt["prompt_id"],
        "ts": prompt["ts"],
        "prompt_length": len(prompt["prompt"]),
        "attempts": attempts,
        "classified_at": datetime.now(UTC).isoformat(),
    }
    try:
        labels = decide(prompt["prompt"], key, post, clock=clock, turn_index=turn_index)
    except DecisionError as exc:
        failed_key = (
            attempt_prompt_key(prompt["prompt_key"]) if is_relabel else prompt["prompt_key"]
        )
        failed_status = "relabel_failed" if is_relabel else "failed"
        return (
            base
            | {"prompt_key": failed_key, "status": failed_status, "reason": exc.reason}
            | UNLABELLED
            | {"latency_ms": exc.latency_ms}
        )
    return base | {"status": "labelled", "reason": ""} | labels


def run(  # ruff: ignore[too-many-parameters]
    run_sql: facts.SqlRunner,
    *,
    days: int = 2,
    limit: int = 60,
    key: KeySource,
    post: Poster = http_poster,
    relabel_below_version: int | None = None,
    relabel: bool = False,
    retry_failed: bool = False,
) -> dict[str, Any]:
    is_relabel = relabel or relabel_below_version is not None
    query = _pending_query(
        days, limit, relabel_below_version, relabel=relabel, retry_failed=retry_failed
    )
    prompts = [json.loads(line) for line in run_sql(query).splitlines() if line]
    if not prompts:
        return {"pending": 0, "labelled": 0, "failed": 0, "cost_usd": 0.0}
    secret = key()
    with ThreadPoolExecutor(max_workers=WORKERS) as pool:
        rows = list(
            pool.map(
                lambda p: _row(p, secret, post, is_relabel=is_relabel, retry_failed=retry_failed),
                prompts,
            )
        )
    labelled = [row for row in rows if row["status"] == "labelled"]
    if rows:
        run_sql(";\n".join(_insert_prompt_labels(rows)))
    return {
        "pending": len(prompts),
        "labelled": len(labelled),
        "failed": len(rows) - len(labelled),
        "cost_usd": round(sum(float(row["cost_usd"]) for row in labelled), 6),
    }
