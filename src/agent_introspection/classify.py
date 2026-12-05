from __future__ import annotations

import json
import re
import subprocess
import time
import urllib.error
import urllib.request
from collections.abc import Callable, Sequence
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass
from datetime import UTC, datetime
from typing import Any, Final

from agent_introspection.facts import DATABASE, SqlRunner
from agent_introspection.inbox import insert_statements

JEV_PINNED_MODEL = "typesafe/jev-1.13-20260917"
JEV_ENDPOINT = "https://openrouter.ai/api/alpha/decisions"
CLASSIFIER_VERSION = 1
PROMPT_CHAR_LIMIT = 12_000
MAX_ATTEMPTS = 3
WORKERS = 4
TIMEOUT_SECONDS = 15.0

TASK_TYPES = {
    "bugfix": "Fix a defect, error, failing test, or broken behaviour.",
    "feature": "Add new behaviour or a new capability.",
    "refactor": "Restructure, clean up, or migrate code without changing behaviour.",
    "investigate": "Explain, research, diagnose, or explore, without asking for a change.",
    "review": "Review, audit, or assess existing work.",
    "ops": "Run, install, configure, deploy, or operate tools, services, or environments.",
    "docs": "Write or edit documentation, plans, or other prose.",
    "continue": "Approve, acknowledge, or tell the agent to carry on, with no new task.",
}
CORRECTION_KINDS = {
    "none": "The prompt does not correct the agent.",
    "ignored_instruction": (
        "The agent ignored or broke an instruction, rule, or convention it was given."
    ),
    "wrong_approach": "The agent used the wrong method, tool, or command.",
    "wrong_scope": "The agent changed too much, too little, or the wrong files or area.",
    "incomplete": "The agent stopped early or left required work undone.",
    "incorrect_result": "The agent's result is wrong, broken, or does not work.",
}
SENTIMENTS = ("frustrated", "neutral", "satisfied")

QUESTIONS: dict[str, dict[str, Any]] = {
    "task_type": {
        "type": "choice",
        "instructions": "What kind of work does this message ask a coding agent to do?",
        "criteria": TASK_TYPES,
    },
    "correction": {
        "type": "noul",
        "instructions": (
            "Does this message say the agent's previous work was wrong, incomplete, broke "
            "an instruction, or was not what was asked, and ask for it to be changed or redone?"
        ),
    },
    "correction_kind": {
        "type": "choice",
        "instructions": "If the message corrects the agent, what went wrong?",
        "criteria": CORRECTION_KINDS,
    },
    "sentiment": {
        "type": "score",
        "instructions": "How does the user feel about the agent's work, as expressed here?",
        "criteria": [
            "Frustrated, annoyed, or impatient.",
            "Neutral or matter-of-fact.",
            "Satisfied, pleased, or appreciative.",
        ],
    },
}


_SECRETS = (
    (
        re.compile(
            r"\b(?:sk-[\w-]{8,}|gh[pousr]_[\w-]{8,}|github_pat_[\w-]{8,}|AKIA[0-9A-Z]{16})\b"
        ),
        "[REDACTED]",
    ),
    (
        re.compile(r"-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----"),
        "[REDACTED PRIVATE KEY]",
    ),
    (re.compile(r"\b(Bearer\s+)[\w~+/-]+(?:\.[\w~+/-]+)*", re.IGNORECASE), r"\1[REDACTED]"),
    (re.compile(r"\beyJ[\w-]+\.[\w-]+\.[\w-]+\b"), "[REDACTED]"),
    (
        re.compile(
            r"\b((?:[\w.-]*(?:api[_-]?key|token|secret|password|passwd|authorization))"
            r"\s*(?:[:=]|\bis\b)\s*['\"]?)[^\s'\",;]+",
            re.IGNORECASE,
        ),
        r"\1[REDACTED]",
    ),
)

type Poster = Callable[[bytes, str], dict[str, Any]]
type KeySource = Callable[[], str]
type Clock = Callable[[], float]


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
    for pattern, replacement in _SECRETS:
        text = pattern.sub(replacement, text)
    return text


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


type KeyCommandRunner = Callable[[Sequence[str]], subprocess.CompletedProcess[str]]
type HttpOpener = Callable[[urllib.request.Request, float], Any]


@dataclass(frozen=True, slots=True)
class OpenRouterAccess:
    run_key_command: KeyCommandRunner = _run_key_command
    urlopen: HttpOpener = _urlopen


SYSTEM_OPENROUTER: Final = OpenRouterAccess()


def _command_key(command: Sequence[str], missing: str, access: OpenRouterAccess) -> str:
    try:
        result = access.run_key_command(command)
    except (OSError, subprocess.TimeoutExpired) as exc:
        raise JevUnavailableError(missing) from exc
    key = result.stdout.strip()
    if result.returncode != 0 or not key:
        raise JevUnavailableError(missing)
    return key


def api_key(key_command: Sequence[str] | None, access: OpenRouterAccess = SYSTEM_OPENROUTER) -> str:
    if key_command is None:
        raise JevUnavailableError("no OpenRouter key: set [labels] openrouter_key_command")
    return _command_key(
        key_command, "labels.openrouter_key_command printed no OpenRouter key", access
    )


def http_poster(
    body: bytes, key: str, access: OpenRouterAccess = SYSTEM_OPENROUTER
) -> dict[str, Any]:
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
                f"OpenRouter refused the key or credit (HTTP {code})"
            ) from None
        raise RuntimeError(f"Jev returned HTTP {code}") from None


def label(answers: dict[str, Any], cost: float, latency_ms: int = 0) -> dict[str, Any]:
    task_type = answers["task_type"]
    sentiment = answers["sentiment"]
    level = max(range(len(SENTIMENTS)), key=lambda i: sentiment["probabilities"][str(i)])
    return {
        "task_type": task_type["choice"],
        "task_type_confidence": float(task_type["confidence"]),
        "correction": float(answers["correction"]["noul"]),
        "correction_kind": answers["correction_kind"]["choice"],
        "sentiment": SENTIMENTS[level],
        "sentiment_confidence": float(sentiment["confidence"]),
        "classifier_model": JEV_PINNED_MODEL,
        "classifier_version": CLASSIFIER_VERSION,
        "cost_usd": cost,
        "latency_ms": latency_ms,
    }


def _answers_match(answers: dict[str, Any]) -> bool:
    for question_id, question in QUESTIONS.items():
        given = answers.get(question_id)
        if not isinstance(given, dict) or given.get("type") != question["type"]:
            return False
        if question["type"] == "choice" and given.get("choice") not in question["criteria"]:
            return False
        if question["type"] == "score":
            levels = len(question["criteria"])
            score, probabilities = given.get("score"), given.get("probabilities")
            if not (
                isinstance(score, int | float)
                and not isinstance(score, bool)
                and 0 <= score <= levels - 1
                and isinstance(probabilities, dict)
                and set(probabilities) == {str(level) for level in range(levels)}
                and all(
                    isinstance(p, int | float) and not isinstance(p, bool)
                    for p in probabilities.values()
                )
            ):
                return False
    return True


def decide(
    harness: str,
    prompt: str,
    key: str,
    post: Poster,
    *,
    clock: Clock = time.monotonic,
) -> dict[str, Any]:
    state = {"harness": harness, "message": clip(redact(prompt))}
    body = json.dumps({"model": JEV_PINNED_MODEL, "state": state, "questions": QUESTIONS}).encode()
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
    if not isinstance(answers, dict) or not _answers_match(answers):
        raise DecisionError("unexpected_answers", latency_ms)
    try:
        return label(answers, float(response.get("usage", {}).get("cost", 0.0)), latency_ms)
    except (KeyError, TypeError, ValueError, IndexError) as exc:
        raise DecisionError("unexpected_answers", latency_ms) from exc


PENDING_QUERY = """
SELECT p.harness AS harness, p.prompt_key AS prompt_key, p.session_id AS session_id,
    p.prompt_id AS prompt_id, p.ts AS ts, p.prompt AS prompt,
    toUInt32(coalesce(l.attempts, 0)) AS attempts
FROM (
    SELECT
        resource.`service.name`::String AS harness,
        id AS prompt_key,
        multiIf(
            startsWith(harness, 'codex'), attributes_string['conversation.id'],
            harness = 'antigravity-cli', attributes_string['gen_ai.conversation.id'],
            attributes_string['session.id']
        ) AS session_id,
        attributes_string['prompt.id'] AS prompt_id,
        toString(fromUnixTimestamp64Nano(toInt64(timestamp), 'UTC')) AS ts,
        attributes_string['prompt'] AS prompt
    FROM signoz_logs.distributed_logs_v2
    WHERE timestamp > toUInt64(toUnixTimestamp(now() - INTERVAL {days} DAY)) * 1000000000
        AND (
            (resource.`service.name`::String = 'claude-code'
                AND attributes_string['event.name'] = 'user_prompt')
            OR (resource.`service.name`::String
                    IN ('codex-app-server', 'codex_cli_rs', 'codex_exec')
                AND attributes_string['event.name'] = 'codex.user_prompt')
            OR (resource.`service.name`::String = 'oh-my-pi'
                AND attributes_string['event.name'] = 'omp.user_prompt')
            OR (resource.`service.name`::String = 'antigravity-cli'
                AND attributes_string['event.name'] = 'agy.user_prompt')
        )
        AND attributes_string['prompt'] != ''
        AND NOT match(attributes_string['prompt'], '^[\\[<]?REDACTED[\\]>]?$')
) AS p
LEFT JOIN (
    SELECT prompt_key, max(attempts) AS attempts, max(status = 'labelled') AS done
    FROM {database}.prompt_labels FINAL GROUP BY prompt_key
) AS l ON l.prompt_key = p.prompt_key
WHERE coalesce(l.done, 0) = 0 AND coalesce(l.attempts, 0) < {max_attempts}
ORDER BY p.ts DESC
LIMIT {limit}
FORMAT JSONEachRow
"""


UNLABELLED: dict[str, Any] = {
    "task_type": "",
    "task_type_confidence": 0.0,
    "correction": 0.0,
    "correction_kind": "",
    "sentiment": "",
    "sentiment_confidence": 0.0,
    "classifier_model": JEV_PINNED_MODEL,
    "classifier_version": CLASSIFIER_VERSION,
    "cost_usd": 0.0,
    "latency_ms": 0,
}


def _row(
    prompt: dict[str, Any],
    key: str,
    post: Poster,
    *,
    clock: Clock = time.monotonic,
) -> dict[str, Any]:
    base = {
        "harness": prompt["harness"],
        "session_id": prompt["session_id"],
        "prompt_key": prompt["prompt_key"],
        "prompt_id": prompt["prompt_id"],
        "ts": prompt["ts"],
        "prompt_length": len(prompt["prompt"]),
        "attempts": int(prompt["attempts"]) + 1,
        "classified_at": datetime.now(UTC).isoformat(),
    }
    try:
        labels = decide(prompt["harness"], prompt["prompt"], key, post, clock=clock)
    except DecisionError as exc:
        return (
            base
            | {"status": "failed", "reason": exc.reason}
            | UNLABELLED
            | {"latency_ms": exc.latency_ms}
        )
    return base | {"status": "labelled", "reason": ""} | labels


def run(
    run_sql: SqlRunner,
    *,
    days: int = 2,
    limit: int = 60,
    key: KeySource,
    post: Poster = http_poster,
) -> dict[str, Any]:
    query = PENDING_QUERY.format(
        days=int(days), limit=int(limit), database=DATABASE, max_attempts=MAX_ATTEMPTS
    )
    prompts = [json.loads(line) for line in run_sql(query).splitlines() if line]
    if not prompts:
        return {"pending": 0, "labelled": 0, "failed": 0, "cost_usd": 0.0}
    secret = key()
    with ThreadPoolExecutor(max_workers=WORKERS) as pool:
        rows = list(pool.map(lambda prompt: _row(prompt, secret, post), prompts))
    run_sql(";\n".join(insert_statements("prompt_labels", rows)))
    labelled = [row for row in rows if row["status"] == "labelled"]
    return {
        "pending": len(prompts),
        "labelled": len(labelled),
        "failed": len(rows) - len(labelled),
        "cost_usd": round(sum(float(row["cost_usd"]) for row in labelled), 6),
    }
