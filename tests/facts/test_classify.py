import hashlib
import io
import json
import re
import subprocess
import urllib.error
from collections.abc import Callable, Sequence
from email.message import Message
from pathlib import Path
from typing import Any

import pytest

from agent_introspection.cli import main
from agent_introspection.facts import classify
from agent_introspection.facts.classify import TypeSafeAccess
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
            "proactive_gap": {"type": "noul", "noul": 0.2},
            "handoff_intent": {"type": "choice", "choice": "redirect_fix", "confidence": 0.85},
            "handoff_any_fits": {"type": "noul", "noul": 0.92},
            "prompt_specificity": {
                "type": "score",
                "score": 1.1,
                "probabilities": {"0": 0.1, "1": 0.7, "2": 0.2},
                "confidence": 0.75,
            },
            "complexity": {
                "type": "score",
                "score": 0.25,
                "probabilities": {"0": 0.8, "1": 0.15, "2": 0.05},
                "confidence": 0.82,
            },
            "rework_severity": {
                "type": "score",
                "score": 1.05,
                "probabilities": {"0": 0.15, "1": 0.65, "2": 0.2},
                "confidence": 0.7,
            },
            "has_friction": {"type": "noul", "noul": 0.91},
            "friction_target": {
                "type": "choice",
                "choice": "assistant",
                "confidence": 0.88,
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
        PROMPT,
        "k",
        lambda _body, _key: jev_response(),
        clock=fake_clock(10.0, 10.2456),
    )
    assert result["latency_ms"] == 246

    clamped = classify.decide(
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
        classify.http_poster(b"{}", "key", TypeSafeAccess(urlopen=failing))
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
    monkeypatch.setenv("TYPESAFE_API_KEY", "env-key")

    access = TypeSafeAccess(run_key_command=commands)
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
    monkeypatch.delenv("TYPESAFE_API_KEY", raising=False)

    with pytest.raises(classify.JevUnavailableError, match="typesafe_key_command") as raised:
        classify.api_key(("security", "-w"), TypeSafeAccess(run_key_command=commands))
    assert "leaked" not in str(raised.value)
    assert "stderr" not in str(raised.value)
    assert commands.ran == [("security", "-w")]


def test_no_key_command_names_the_setting_even_with_a_key_in_the_environment(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    commands = KeyCommands()
    monkeypatch.setenv("TYPESAFE_API_KEY", "env-key")

    with pytest.raises(classify.JevUnavailableError, match=r"\[labels\] typesafe_key_command"):
        classify.api_key(None, TypeSafeAccess(run_key_command=commands))
    assert commands.ran == []


def test_labels_resolve_the_key_with_the_configured_command(
    capsys: pytest.CaptureFixture[str], tmp_path: Path
) -> None:
    commands = KeyCommands(security=printed("k\n"))
    sent: list[tuple[str | None, str, float]] = []

    def post(request: Any, timeout: float) -> CannedResponse:
        sent.append((request.get_header("Authorization"), request.full_url, timeout))
        return CannedResponse(json.dumps(jev_response()).encode())

    ch = FakeClickHouse(pending("a"))
    config = config_file(tmp_path)
    config.write_text(config.read_text() + '[labels]\ntypesafe_key_command = ["security", "-w"]\n')

    argv = ["--config", str(config), "facts", "classify", "--days", "5", "--limit", "7"]
    access = TypeSafeAccess(run_key_command=commands, urlopen=post)

    assert main(argv, typesafe=access, machine=clickhouse_machine(ch)) == 0

    assert json.loads(capsys.readouterr().out)["labelled"] == 1
    assert "INTERVAL 5 DAY" in ch.statements[0]
    assert "LIMIT 7\n" in ch.statements[0]
    assert commands.ran == [("security", "-w")]
    assert sent == [("Bearer k", classify.JEV_ENDPOINT, classify.TIMEOUT_SECONDS)]


def test_usage_cost_supports_direct_typesafe_tokens_and_rejects_invalid_values() -> None:
    assert classify.JEV_PINNED_MODEL == "jev-1.14.0"
    assert classify.JEV_ENDPOINT == "https://api.typesafe.ai/v1/systemone"
    assert classify.usage_cost(None) == pytest.approx(0.0)
    assert classify.usage_cost({}) == pytest.approx(0.0)
    assert classify.usage_cost({"cost": 0.0012}) == pytest.approx(0.0012)
    assert classify.usage_cost({"input_tokens": 1_000_000, "output_tokens": 50}) == pytest.approx(
        classify.JEV_INPUT_USD_PER_MTOK
    )
    assert classify.usage_cost({"input_tokens": 295, "output_tokens": 23}) == pytest.approx(
        295 * classify.JEV_INPUT_USD_PER_MTOK / 1_000_000
    )
    for bad in (
        "invalid",
        {"cost": -0.01},
        {"cost": float("nan")},
        {"cost": float("inf")},
        {"cost": True},
        {"input_tokens": -10},
        {"input_tokens": float("nan")},
        {"input_tokens": "295"},
    ):
        with pytest.raises(ValueError, match="usage"):
            classify.usage_cost(bad)

    direct_resp = {
        "model": classify.JEV_PINNED_MODEL,
        "answers": jev_response()["answers"],
        "usage": {"input_tokens": 500, "output_tokens": 20},
    }
    labelled = classify.decide("fix the test", "k", lambda _b, _k: direct_resp)
    assert labelled["cost_usd"] == pytest.approx(500 * classify.JEV_INPUT_USD_PER_MTOK / 1_000_000)


def test_labels_are_off_without_a_key_command(
    capsys: pytest.CaptureFixture[str], tmp_path: Path
) -> None:
    ch = FakeClickHouse(pending("a"))

    argv = ["--config", str(config_file(tmp_path)), "facts", "classify"]
    assert main(argv, machine=clickhouse_machine(ch)) == 0

    assert json.loads(capsys.readouterr().out)["status"] == "off"
    assert ch.statements == []


def test_v2_fields_and_deterministic_question_version_are_stored() -> None:
    ch = FakeClickHouse(pending("a"))
    classify.run(ch, key=lambda: "k", post=lambda _b, _k: jev_response())
    (row,) = inserted_rows(ch.statements[-1])

    expected_hash = hashlib.sha256(
        json.dumps(
            {
                "model": classify.JEV_PINNED_MODEL,
                "state_keys": ["message"],
                "questions": classify.QUESTIONS,
            },
            sort_keys=True,
            separators=(",", ":"),
            ensure_ascii=True,
        ).encode("utf-8")
    ).hexdigest()[:16]

    assert classify.CLASSIFIER_VERSION == 3
    assert expected_hash == classify.QUESTION_VERSION
    assert re.fullmatch(r"[0-9a-f]{16}", row["question_version"])
    assert row["classifier_version"] == 3
    assert row["question_version"] == expected_hash
    assert row["proactive_gap"] == pytest.approx(0.2)
    assert row["handoff_intent"] == "redirect_fix"
    assert row["handoff_any_fits"] == pytest.approx(0.92)
    assert row["prompt_specificity"] == 1
    assert row["prompt_specificity_score"] == pytest.approx(1.1)
    assert row["complexity"] == 0
    assert row["complexity_score"] == pytest.approx(0.25)
    assert row["rework_severity"] == 1
    assert row["rework_severity_score"] == pytest.approx(1.05)
    assert row["friction_target"] == "assistant"
    assert row["friction_target_confidence"] == pytest.approx(0.88)


def test_handoff_intent_is_gated_by_handoff_any_fits_never_confidence() -> None:
    below_val = round(classify.HANDOFF_FIT_THRESHOLD - 0.01, 4)
    below = jev_response()["answers"]
    below["handoff_any_fits"] = {"type": "noul", "noul": below_val}
    below["handoff_intent"] = {"type": "choice", "choice": "new_task", "confidence": 0.99}
    labelled_below = classify.label(below, cost=0.0)
    assert labelled_below["handoff_intent"] == ""
    assert labelled_below["handoff_any_fits"] == pytest.approx(below_val)

    at_threshold = jev_response()["answers"]
    at_threshold["handoff_any_fits"] = {"type": "noul", "noul": classify.HANDOFF_FIT_THRESHOLD}
    at_threshold["handoff_intent"] = {
        "type": "choice",
        "choice": "nudge_finish",
        "confidence": 0.15,
    }
    labelled_at = classify.label(at_threshold, cost=0.0)
    assert labelled_at["handoff_intent"] == "nudge_finish"
    assert labelled_at["handoff_any_fits"] == pytest.approx(classify.HANDOFF_FIT_THRESHOLD)


@pytest.mark.parametrize("kind", ["missed_context", "passive_punt", "hallucinated_claim"])
def test_v2_correction_kinds_are_accepted(kind: str) -> None:
    answers = jev_response()["answers"]
    answers["correction_kind"] = {"type": "choice", "choice": kind, "confidence": 0.8}
    assert classify._answers_match(answers) is True
    assert classify.label(answers, cost=0.0)["correction_kind"] == kind


@pytest.mark.parametrize(
    "bad_noul",
    [-0.1, 1.1, True, "0.5", None],
)
def test_malformed_noul_answers_are_rejected(bad_noul: object) -> None:
    answers = jev_response()["answers"]
    answers["proactive_gap"] = {"type": "noul", "noul": bad_noul}
    assert classify._answers_match(answers) is False


def test_relabel_below_version_targets_older_versions_only_when_requested() -> None:
    ch_default = FakeClickHouse()
    classify.run(ch_default, key=lambda: "k")
    assert "classifier_version >=" not in ch_default.statements[0]

    ch_relabel = FakeClickHouse()
    classify.run(ch_relabel, key=lambda: "k", relabel_below_version=2)
    assert "classifier_version >= 2" in ch_relabel.statements[0]
    assert f"question_version = '{classify.QUESTION_VERSION}'" in ch_relabel.statements[0]

    ch_flag = FakeClickHouse()
    classify.run(ch_flag, key=lambda: "k", relabel=True)
    assert f"classifier_version >= {classify.CLASSIFIER_VERSION}" in ch_flag.statements[0]
    assert f"question_version = '{classify.QUESTION_VERSION}'" in ch_flag.statements[0]


def test_relabel_query_includes_antigravity_cli_matching_pending_query() -> None:
    for query in (
        classify._pending_query(7, 50, None, relabel=False),
        classify._pending_query(7, 50, None, relabel=True),
        classify._pending_query(7, 50, 2, relabel=False),
    ):
        assert "harness = 'antigravity-cli', attributes_string['gen_ai.conversation.id']" in query
        assert "resource.`service.name`::String = 'antigravity-cli'" in query
        assert "attributes_string['event.name'] = 'agy.user_prompt'" in query


def test_correction_kind_excludes_none_and_is_gated_by_correction_threshold() -> None:
    assert "none" not in classify.CORRECTION_KINDS

    below_val = round(classify.CORRECTION_THRESHOLD - 0.01, 4)
    below = jev_response()["answers"]
    below["correction"] = {"type": "noul", "noul": below_val}
    below["correction_kind"] = {
        "type": "choice",
        "choice": "wrong_approach",
        "confidence": 0.95,
    }
    labelled_below = classify.label(below, cost=0.0)
    assert labelled_below["correction"] == pytest.approx(below_val)
    assert labelled_below["correction_kind"] == ""

    at = jev_response()["answers"]
    at["correction"] = {"type": "noul", "noul": classify.CORRECTION_THRESHOLD}
    at["correction_kind"] = {"type": "choice", "choice": "missed_context", "confidence": 0.3}
    labelled_at = classify.label(at, cost=0.0)
    assert labelled_at["correction"] == pytest.approx(classify.CORRECTION_THRESHOLD)
    assert labelled_at["correction_kind"] == "missed_context"


def test_cli_classify_relabel_flag_and_inbox_schema_parity(tmp_path: Path) -> None:
    from agent_introspection.facts import inbox

    assert inbox._STRUCTURES["prompt_labels"] == classify._PROMPT_LABELS_STRUCTURE

    commands = KeyCommands(security=printed("k\n"))
    ch = FakeClickHouse()
    config = config_file(tmp_path)
    config.write_text(config.read_text() + '[labels]\ntypesafe_key_command = ["security", "-w"]\n')
    argv = ["--config", str(config), "facts", "classify", "--days", "7", "--relabel"]
    access = TypeSafeAccess(run_key_command=commands)
    assert main(argv, typesafe=access, machine=clickhouse_machine(ch)) == 0
    assert f"question_version = '{classify.QUESTION_VERSION}'" in ch.statements[0]
    assert f"classifier_version >= {classify.CLASSIFIER_VERSION}" in ch.statements[0]


def test_questions_satisfy_jev_q1_to_q20_invariants() -> None:
    forbidden_q3 = re.compile(r"\b(?:unless|except|other than)\b", re.IGNORECASE)
    compound_q2 = re.compile(r"\b(?:and|or)\b", re.IGNORECASE)

    assert len(classify.QUESTIONS) == 12
    assert "has_friction" in classify.QUESTIONS
    assert "friction_target" in classify.QUESTIONS

    for qid, question in classify.QUESTIONS.items():
        instructions = question["instructions"]
        assert instructions.startswith(f"{classify.DATA_CLAUSE} "), qid
        question_part = instructions.removeprefix(f"{classify.DATA_CLAUSE} ")
        assert question_part.endswith("?"), qid
        assert question_part.count("?") == 1, qid
        assert "`message`" in question_part, qid
        assert not compound_q2.search(question_part), qid
        assert not forbidden_q3.search(instructions), qid

        criteria = question["criteria"]
        if question["type"] == "choice":
            keys = list(criteria)
            assert keys == sorted(keys), f"{qid} options must be sorted deterministically (Q20)"
            assert "other" not in keys, f"{qid} must not define an 'other' option (Q11)"
            for text in criteria.values():
                assert not forbidden_q3.search(text), qid
        elif question["type"] == "noul":
            assert set(criteria) == {"true", "false"}, qid
            for text in criteria.values():
                assert not forbidden_q3.search(text), qid
        elif question["type"] == "score":
            assert isinstance(criteria, list), qid
            assert len(criteria) == 3, qid
            for text in criteria:
                assert isinstance(text, str), qid
                assert text.strip(), qid
                assert not forbidden_q3.search(text), qid

    any_fits_instr = classify.QUESTIONS["handoff_any_fits"]["instructions"]
    for intent in classify.HANDOFF_INTENTS:
        assert f"`{intent}`" in any_fits_instr


def test_clip_preserves_head_and_tail_for_long_prompts() -> None:
    long_prompt = "A" * 500 + "MIDDLE" + "Z" * 500
    clipped = classify.clip(long_prompt, limit=100)
    assert clipped.startswith("A" * 80)
    assert clipped.endswith("Z" * 20)
    assert "characters omitted" in clipped
    assert "MIDDLE" not in clipped


def test_failed_relabel_does_not_overwrite_existing_label() -> None:
    statements: list[str] = []
    pending_row = json.dumps({
        "harness": "claude-code",
        "session_id": "sess-1",
        "prompt_key": "pk-1",
        "prompt_id": "p-1",
        "ts": "2026-12-01 10:00:00.000000000",
        "prompt": "fix the bug in auth.py",
        "attempts": 1,
    })

    def run_sql(sql: str) -> str:
        statements.append(sql)
        return pending_row if len(statements) == 1 else ""

    def failing_post(_body: bytes, _key: str) -> dict[str, Any]:
        raise RuntimeError("503 unavailable")

    result = classify.run(
        run_sql,
        days=7,
        limit=10,
        key=lambda: "sk-test",
        post=failing_post,
        relabel=True,
    )
    assert result == {"pending": 1, "labelled": 0, "failed": 1, "cost_usd": 0.0}
    assert len(statements) == 2
    (row,) = inserted_rows(statements[-1])
    assert row["prompt_key"] == classify.attempt_prompt_key("pk-1")
    assert row["prompt_key"] != "pk-1", "failed relabel must not overwrite existing good label key"
    assert (row["status"], row["reason"], row["attempts"]) == (
        "relabel_failed",
        "request_failed",
        2,
    )
    assert row["classifier_version"] == classify.CLASSIFIER_VERSION
    assert row["question_version"] == classify.QUESTION_VERSION


def test_codex_desktop_alias_is_matched_and_normalized_in_queries_and_rows() -> None:
    for query in (
        classify._pending_query(7, 50, None, relabel=False),
        classify._pending_query(7, 50, None, relabel=True),
    ):
        assert "'Codex Desktop'" in query
        assert "'codex-app-server'" in query
        assert "AS harness" in query

    ch = FakeClickHouse(pending("codex-1") | {"harness": "Codex Desktop"})
    result = classify.run(ch, key=lambda: "k", post=lambda _b, _k: jev_response())
    assert result["labelled"] == 1
    (row,) = inserted_rows(ch.statements[-1])
    assert row["harness"] == "codex-app-server"


def test_retry_failed_bypasses_and_resets_exhausted_request_failed_attempts(
    tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    default_q = classify._pending_query(7, 50, None, relabel=False, retry_failed=False)
    retry_q = classify._pending_query(7, 50, None, relabel=False, retry_failed=True)
    relabel_retry_q = classify._pending_query(7, 50, None, relabel=True, retry_failed=True)

    assert "coalesce(l.last_request_failed, 0) = 1" not in default_q
    assert "coalesce(l.last_request_failed, 0) = 1" in retry_q
    assert "coalesce(l.last_request_failed, 0) = 1" in relabel_retry_q
    assert "splitByString('#attempt:', prompt_key)[1]" in default_q

    ch = FakeClickHouse(pending("exhausted", attempts=classify.MAX_ATTEMPTS))
    result = classify.run(
        ch, key=lambda: "k", post=lambda _b, _k: jev_response(), retry_failed=True
    )
    assert result["labelled"] == 1
    (row,) = inserted_rows(ch.statements[-1])
    assert (row["status"], row["attempts"]) == ("labelled", 1)

    commands = KeyCommands(security=printed("k\n"))
    cli_ch = FakeClickHouse()
    config = config_file(tmp_path)
    config.write_text(config.read_text() + '[labels]\ntypesafe_key_command = ["security", "-w"]\n')
    argv = ["--config", str(config), "facts", "classify", "--days", "7", "--retry-failed"]
    assert (
        main(
            argv,
            typesafe=TypeSafeAccess(run_key_command=commands),
            machine=clickhouse_machine(cli_ch),
        )
        == 0
    )
    assert "coalesce(l.last_request_failed, 0) = 1" in cli_ch.statements[0]
    assert json.loads(capsys.readouterr().out)["pending"] == 0


@pytest.mark.parametrize(
    "target",
    ["assistant", "environment_or_tooling", "external_or_user"],
)
def test_friction_target_options_are_sorted_and_accepted(target: str) -> None:
    assert list(classify.FRICTION_TARGETS) == [
        "assistant",
        "environment_or_tooling",
        "external_or_user",
    ]
    answers = jev_response()["answers"]
    answers["has_friction"] = {"type": "noul", "noul": classify.HAS_FRICTION_THRESHOLD}
    answers["friction_target"] = {"type": "choice", "choice": target, "confidence": 0.77}
    assert classify._answers_match(answers) is True
    labelled = classify.label(answers, cost=0.0)
    assert labelled["friction_target"] == target
    assert labelled["friction_target_confidence"] == pytest.approx(0.77)


@pytest.mark.parametrize("bad_choice", ["other", "unknown", "", None])
def test_friction_target_rejects_invalid_choice(bad_choice: object) -> None:
    answers = jev_response()["answers"]
    answers["friction_target"] = {"type": "choice", "choice": bad_choice, "confidence": 0.7}
    assert classify._answers_match(answers) is False


def test_friction_target_missing_confidence_fails_closed() -> None:
    response = jev_response()
    del response["answers"]["friction_target"]["confidence"]
    with pytest.raises(classify.DecisionError) as raised:
        classify.decide(
            PROMPT,
            "k",
            lambda _body, _key: response,
            clock=fake_clock(1.0, 1.05),
        )
    assert raised.value.reason == "unexpected_answers"


def test_friction_target_failed_row_defaults_and_omits_prompt_text() -> None:
    failed = classify._row(
        pending("f1"),
        "k",
        lambda _body, _key: jev_response(answers={}),
        clock=fake_clock(1.0, 1.1),
    )
    assert failed["friction_target"] == ""
    assert failed["friction_target_confidence"] == pytest.approx(0.0)
    serialized = json.dumps(failed)
    assert "uv, not pip" not in serialized
    assert "supersecret123" not in serialized


def test_question_version_is_deterministic_and_sensitive_to_friction_target() -> None:
    assert classify._question_version(classify.QUESTIONS) == classify.QUESTION_VERSION
    modified = {qid: dict(question) for qid, question in classify.QUESTIONS.items()}
    modified["friction_target"] = {
        **classify.QUESTIONS["friction_target"],
        "criteria": {
            **classify.FRICTION_TARGETS,
            "assistant": f"{classify.FRICTION_TARGETS['assistant']} Revised.",
        },
    }
    mutated_version = classify._question_version(modified)
    assert re.fullmatch(r"[0-9a-f]{16}", mutated_version)
    assert mutated_version != classify.QUESTION_VERSION


def test_prompt_labels_schema_parity_across_sql_inbox_and_classify() -> None:
    from agent_introspection.facts import inbox, store as facts

    tables_sql = facts.install_statements()[0]
    assert not re.search(
        r"DROP\s+TABLE\s+(?:IF\s+EXISTS\s+)?introspection\.prompt_labels\b",
        tables_sql,
        re.IGNORECASE,
    )

    create_match = re.search(
        r"CREATE TABLE IF NOT EXISTS introspection\.prompt_labels\s*\((.*?)\)\s*ENGINE",
        tables_sql,
        re.DOTALL,
    )
    assert create_match is not None
    sql_columns = {
        line.strip().split()[0] for line in create_match.group(1).splitlines() if line.strip()
    }
    alter_columns = set(
        re.findall(
            r"ALTER TABLE introspection\.prompt_labels ADD COLUMN IF NOT EXISTS (\w+)\b",
            tables_sql,
        )
    )
    sql_columns |= alter_columns

    def _structure_columns(structure: str) -> list[str]:
        parts = re.split(r",\s*(?=[a-z_]+\s+[A-Z])", structure.strip())
        return [part.split()[0] for part in parts]

    assert inbox._STRUCTURES["prompt_labels"] == classify._PROMPT_LABELS_STRUCTURE
    structure_cols = _structure_columns(classify._PROMPT_LABELS_STRUCTURE)
    assert len(structure_cols) == len(set(structure_cols))

    labelled_row = classify._row(
        pending("ok"),
        "k",
        lambda _body, _key: jev_response(),
        clock=fake_clock(1.0, 1.1),
    )
    failed_row = classify._row(
        pending("bad"),
        "k",
        lambda _body, _key: jev_response(answers={}),
        clock=fake_clock(1.0, 1.1),
    )

    expected = sql_columns - {"loaded_at"}
    assert set(structure_cols) == expected
    assert set(labelled_row) == expected
    assert set(failed_row) == expected
    assert "friction_target" in expected
    assert "friction_target_confidence" in expected
