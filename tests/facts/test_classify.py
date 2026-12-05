import io
import json
import subprocess
import urllib.error
from collections.abc import Callable, Sequence
from email.message import Message
from pathlib import Path
from typing import Any

import pytest

from agent_introspection import classify
from agent_introspection.classify import OpenRouterAccess
from agent_introspection.cli import main
from tests.support.cli_config import clickhouse_machine, config_file
from tests.support.http_response import CannedResponse

PROMPT = "no, you ignored me: use uv, not pip. token=supersecret123"


def jev_response(**overrides: Any) -> dict[str, Any]:
    response = {
        "model": classify.JEV_PINNED_MODEL,
        "answers": {
            "task_type": {"type": "choice", "choice": "ops", "confidence": 0.9},
            "correction": {"type": "noul", "noul": 0.95},
            "correction_kind": {
                "type": "choice",
                "choice": "ignored_instruction",
                "confidence": 0.8,
            },
            "sentiment": {
                "type": "score",
                "score": 0.6,
                "probabilities": {"0": 0.55, "1": 0.3, "2": 0.15},
                "confidence": 0.7,
            },
        },
        "usage": {"cost": 0.000035},
    }
    return response | overrides


def pending(key: str, attempts: int = 0) -> dict[str, Any]:
    return {
        "harness": "claude-code",
        "prompt_key": key,
        "session_id": "s1",
        "prompt_id": "p1",
        "ts": "2026-09-30 12:00:00.000000000",
        "prompt": PROMPT,
        "attempts": attempts,
    }


def fake_clock(*readings: float) -> Callable[[], float]:
    ticks = iter(readings)
    return lambda: next(ticks)


def inserted_rows(statement: str) -> list[dict[str, Any]]:
    payload = statement.split("latency_ms UInt32', '", 1)[1].rsplit("') SETTINGS", 1)[0]
    return [json.loads(line) for line in payload.splitlines()]


class FakeClickHouse:
    def __init__(self, *rows: dict[str, Any]) -> None:
        self.rows = rows
        self.statements: list[str] = []

    def __call__(self, sql: str) -> str:
        self.statements.append(sql)
        if "FROM signoz_logs.distributed_logs_v2" in sql:
            return "\n".join(json.dumps(row) for row in self.rows)
        return ""


def test_run_labels_prompts_and_stores_only_answers() -> None:
    sent: list[bytes] = []

    def post(body: bytes, _key: str) -> dict[str, Any]:
        sent.append(body)
        return jev_response()

    ch = FakeClickHouse(pending("a"))
    result = classify.run(ch, key=lambda: "k", post=post)

    assert result == {"pending": 1, "labelled": 1, "failed": 0, "cost_usd": 0.000035}
    insert = ch.statements[-1]
    assert insert.startswith("INSERT INTO introspection.prompt_labels")
    assert "ignored_instruction" in insert
    assert "frustrated" in insert
    assert "uv, not pip" not in insert
    assert "supersecret123" not in sent[0].decode()
    assert json.loads(sent[0])["model"] == classify.JEV_PINNED_MODEL
    assert "supersecret123" not in insert


def test_malformed_score_fails_only_its_prompt() -> None:
    def post(body: bytes, _key: str) -> dict[str, Any]:
        bad = json.loads(body)["state"]["message"] == "bad"
        answers = jev_response()["answers"]
        if bad:
            answers["sentiment"]["score"] = "0"
        return jev_response(answers=answers)

    good, broken = pending("a"), pending("b") | {"prompt": "bad"}
    ch = FakeClickHouse(good, broken)
    result = classify.run(ch, key=lambda: "k", post=post)

    assert (result["labelled"], result["failed"]) == (1, 1)
    assert "unexpected_answers" in ch.statements[-1]


def test_failed_decisions_are_recorded_with_a_reason_and_retried_later() -> None:
    def post(_body: bytes, _key: str) -> dict[str, Any]:
        return jev_response(answers={})

    ch = FakeClickHouse(pending("a", attempts=1))
    result = classify.run(ch, key=lambda: "k", post=post)

    assert result["failed"] == 1
    (row,) = inserted_rows(ch.statements[-1])
    assert (row["status"], row["reason"], row["attempts"]) == ("failed", "unexpected_answers", 2)
    assert row["task_type"] == ""
    assert type(row["latency_ms"]) is int
    assert row["latency_ms"] >= 0


def test_decide_records_latency_ms_on_success() -> None:
    result = classify.decide(
        "claude-code",
        PROMPT,
        "k",
        lambda _body, _key: jev_response(),
        clock=fake_clock(10.0, 10.2456),
    )
    assert result["latency_ms"] == 246

    clamped = classify.decide(
        "claude-code",
        PROMPT,
        "k",
        lambda _body, _key: jev_response(),
        clock=fake_clock(10.0, 9.5),
    )
    assert clamped["latency_ms"] == 0


def _response_without_confidence() -> dict[str, Any]:
    response = jev_response()
    del response["answers"]["task_type"]["confidence"]
    return response


@pytest.mark.parametrize(
    ("outcome", "expected_reason", "expected_ms"),
    [
        (RuntimeError("Jev returned HTTP 500"), "request_failed", 180),
        (OSError("connection timed out"), "request_failed", 312),
        (jev_response(answers={}), "unexpected_answers", 95),
        (_response_without_confidence(), "unexpected_answers", 64),
    ],
)
def test_decide_records_latency_ms_on_failure(
    outcome: dict[str, Any] | Exception, expected_reason: str, expected_ms: int
) -> None:
    def post(_body: bytes, _key: str) -> dict[str, Any]:
        if isinstance(outcome, Exception):
            raise outcome
        return outcome

    with pytest.raises(classify.DecisionError) as raised:
        classify.decide(
            "claude-code",
            PROMPT,
            "k",
            post,
            clock=fake_clock(5.0, 5.0 + expected_ms / 1000),
        )
    assert raised.value.reason == expected_reason
    assert raised.value.latency_ms == expected_ms


def test_row_carries_latency_ms_on_success_and_failure() -> None:
    labelled = classify._row(
        pending("ok"),
        "k",
        lambda _body, _key: jev_response(),
        clock=fake_clock(1.0, 1.375),
    )
    assert (labelled["status"], labelled["latency_ms"]) == ("labelled", 375)

    def failing(_body: bytes, _key: str) -> dict[str, Any]:
        raise OSError("network unreachable")

    failed = classify._row(pending("fail"), "k", failing, clock=fake_clock(2.0, 2.425))
    assert (failed["status"], failed["reason"], failed["latency_ms"]) == (
        "failed",
        "request_failed",
        425,
    )


def test_run_writes_latency_ms_for_labelled_and_failed_prompts() -> None:
    def post(body: bytes, _key: str) -> dict[str, Any]:
        message = json.loads(body)["state"]["message"]
        if message == "net-fail":
            raise OSError("connection reset")
        if message == "bad-answers":
            return jev_response(answers={})
        return jev_response()

    ch = FakeClickHouse(
        pending("ok") | {"prompt": "good"},
        pending("net") | {"prompt": "net-fail"},
        pending("bad") | {"prompt": "bad-answers"},
    )
    result = classify.run(ch, key=lambda: "k", post=post)

    assert (result["labelled"], result["failed"]) == (1, 2)
    rows = {row["prompt_key"]: row for row in inserted_rows(ch.statements[-1])}
    assert (rows["ok"]["status"], rows["ok"]["reason"]) == ("labelled", "")
    assert (rows["net"]["status"], rows["net"]["reason"]) == ("failed", "request_failed")
    assert (rows["bad"]["status"], rows["bad"]["reason"]) == ("failed", "unexpected_answers")
    for row in rows.values():
        assert type(row["latency_ms"]) is int
        assert row["latency_ms"] >= 0


def test_pending_query_skips_placeholders_labelled_and_exhausted_prompts() -> None:
    query = classify.PENDING_QUERY.format(
        days=2, limit=10, database="introspection", max_attempts=classify.MAX_ATTEMPTS
    )
    assert "REDACTED" in query
    assert "coalesce(l.done, 0) = 0" in query
    assert "coalesce(l.attempts, 0) < 3" in query
    for event in ("'user_prompt'", "'codex.user_prompt'", "'omp.user_prompt'"):
        assert event in query


def test_no_pending_prompts_needs_no_key() -> None:
    def no_key() -> str:
        pytest.fail("the key was asked for with nothing to label")

    assert classify.run(FakeClickHouse(), key=no_key)["pending"] == 0


def test_unexpected_model_stops_the_run() -> None:
    with pytest.raises(classify.JevUnavailableError):
        classify.run(
            FakeClickHouse(pending("a")),
            key=lambda: "k",
            post=lambda _b, _k: jev_response(model="other/model"),
        )


@pytest.mark.parametrize(
    ("status", "error"), [(403, classify.JevUnavailableError), (500, RuntimeError)]
)
def test_http_poster_closes_the_error_response_and_withholds_its_body(
    status: int, error: type[Exception]
) -> None:
    body = io.BytesIO(b"echoed prompt text")

    def failing(request: object, timeout: float) -> None:
        raise urllib.error.HTTPError("http://jev", status, "err", Message(), body)

    with pytest.raises(error, match=str(status)) as raised:
        classify.http_poster(b"{}", "key", OpenRouterAccess(urlopen=failing))
    assert "echoed" not in str(raised.value)
    assert body.closed


class KeyCommands:
    def __init__(self, **outcomes: subprocess.CompletedProcess[str] | Exception) -> None:
        self.outcomes = outcomes
        self.ran: list[tuple[str, ...]] = []

    def __call__(self, command: Sequence[str]) -> subprocess.CompletedProcess[str]:
        self.ran.append(tuple(command))
        outcome = self.outcomes[command[0]]
        if isinstance(outcome, Exception):
            raise outcome
        return outcome


def printed(key: str, code: int = 0) -> subprocess.CompletedProcess[str]:
    return subprocess.CompletedProcess((), code, key, "stderr text")


def test_the_key_comes_only_from_the_configured_command(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    commands = KeyCommands(security=printed("command-key\n"))
    monkeypatch.setenv("OPENROUTER_API_KEY", "env-key")

    access = OpenRouterAccess(run_key_command=commands)
    assert classify.api_key(("security", "-w"), access) == "command-key"
    assert commands.ran == [("security", "-w")]


@pytest.mark.parametrize(
    "outcome",
    [
        printed("leaked-key", code=3),
        printed("  \n"),
        OSError("not found"),
        subprocess.TimeoutExpired("security", 10, output="leaked-key"),
    ],
)
def test_a_failing_key_command_is_an_error_without_its_output(
    monkeypatch: pytest.MonkeyPatch, outcome: subprocess.CompletedProcess[str] | Exception
) -> None:
    commands = KeyCommands(security=outcome)
    monkeypatch.delenv("OPENROUTER_API_KEY", raising=False)

    with pytest.raises(classify.JevUnavailableError, match="openrouter_key_command") as raised:
        classify.api_key(("security", "-w"), OpenRouterAccess(run_key_command=commands))
    assert "leaked" not in str(raised.value)
    assert "stderr" not in str(raised.value)
    assert commands.ran == [("security", "-w")]


def test_no_key_command_names_the_setting_even_with_a_key_in_the_environment(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    commands = KeyCommands()
    monkeypatch.setenv("OPENROUTER_API_KEY", "env-key")

    with pytest.raises(classify.JevUnavailableError, match=r"\[labels\] openrouter_key_command"):
        classify.api_key(None, OpenRouterAccess(run_key_command=commands))
    assert commands.ran == []


def test_labels_resolve_the_key_with_the_configured_command(
    capsys: pytest.CaptureFixture[str], tmp_path: Path
) -> None:
    commands = KeyCommands(security=printed("k\n"))
    sent: list[tuple[str | None, float]] = []

    def post(request: Any, timeout: float) -> CannedResponse:
        sent.append((request.get_header("Authorization"), timeout))
        return CannedResponse(json.dumps(jev_response()).encode())

    ch = FakeClickHouse(pending("a"))
    config = config_file(tmp_path)
    config.write_text(
        config.read_text() + '[labels]\nopenrouter_key_command = ["security", "-w"]\n'
    )

    argv = ["--config", str(config), "facts", "classify", "--days", "5", "--limit", "7"]
    access = OpenRouterAccess(run_key_command=commands, urlopen=post)

    assert main(argv, openrouter=access, machine=clickhouse_machine(ch)) == 0

    assert json.loads(capsys.readouterr().out)["labelled"] == 1
    assert "INTERVAL 5 DAY" in ch.statements[0]
    assert "LIMIT 7\n" in ch.statements[0]
    assert commands.ran == [("security", "-w")]
    assert sent == [("Bearer k", classify.TIMEOUT_SECONDS)]


def test_labels_are_off_without_a_key_command(
    capsys: pytest.CaptureFixture[str], tmp_path: Path
) -> None:
    ch = FakeClickHouse(pending("a"))

    argv = ["--config", str(config_file(tmp_path)), "facts", "classify"]
    assert main(argv, machine=clickhouse_machine(ch)) == 0

    assert json.loads(capsys.readouterr().out)["status"] == "off"
    assert ch.statements == []


def test_pending_query_includes_antigravity_cli_user_prompt_events() -> None:
    ch = FakeClickHouse()

    classify.run(ch, key=lambda: "k", post=lambda _b, _k: jev_response())

    pending_sql = ch.statements[0]
    assert "resource.`service.name`::String = 'antigravity-cli'" in pending_sql
    assert "attributes_string['event.name'] = 'agy.user_prompt'" in pending_sql
    assert "harness = 'antigravity-cli', attributes_string['gen_ai.conversation.id']" in pending_sql
