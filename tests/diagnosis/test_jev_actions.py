from __future__ import annotations

import json
import re
from collections.abc import Callable
from typing import Any

import pytest

from agent_introspection.diagnosis import jev_actions
from agent_introspection.facts import classify


def fake_clock(*readings: float) -> Callable[[], float]:
    ticks = iter(readings)
    return lambda: next(ticks)


def noul_response(
    action_id: str,
    score: float,
    *,
    model: str = classify.JEV_PINNED_MODEL,
    cost: float = 0.00002,
) -> dict[str, Any]:
    return {
        "model": model,
        "answers": {action_id: {"type": "noul", "noul": score}},
        "usage": {"cost": cost},
    }


def choice_response(
    action_id: str,
    choice: str,
    confidence: float = 0.85,
    *,
    model: str = classify.JEV_PINNED_MODEL,
    cost: float = 0.00002,
) -> dict[str, Any]:
    return {
        "model": model,
        "answers": {action_id: {"type": "choice", "choice": choice, "confidence": confidence}},
        "usage": {"cost": cost},
    }


def test_w3_jev_actions_satisfy_q1_to_q20_rubric_invariants() -> None:
    forbidden_q3 = re.compile(r"\b(?:unless|except|other than)\b", re.IGNORECASE)
    compound_q2 = re.compile(r"\b(?:and|or)\b", re.IGNORECASE)

    assert set(jev_actions.JEV_ACTIONS) == {
        "test_assertion_weakened",
        "rule_mechanizable",
        "comment_value",
    }
    assert jev_actions.JEV_ACTIONS["test_assertion_weakened"].theme_id == "TH-01"
    assert jev_actions.JEV_ACTIONS["rule_mechanizable"].theme_id == "TH-02"
    assert jev_actions.JEV_ACTIONS["comment_value"].theme_id == "TH-08"

    for action_id, spec in jev_actions.JEV_ACTIONS.items():
        question = spec.question
        instructions = str(question["instructions"])
        # Q1: exact DATA_CLAUSE + single question sentence
        assert instructions.startswith(f"{classify.DATA_CLAUSE} "), action_id
        q_part = instructions.removeprefix(f"{classify.DATA_CLAUSE} ")
        assert q_part.endswith("?"), action_id
        assert q_part.count("?") == 1, action_id
        # Q2: no 'and' or 'or' joining two conditions in instructions
        assert not compound_q2.search(q_part), f"Q2 failed for {action_id}: {q_part}"
        # Q3: zero 'unless', 'except', or 'other than' in instructions
        assert not forbidden_q3.search(instructions), f"Q3 failed in instructions for {action_id}"
        # Q7 & Q13: backticked single state field path in instructions
        assert f"`{spec.state_field}`" in q_part, f"Q7 failed for {action_id}"

        # Q4, Q5, Q11, Q20: criteria checks
        criteria = question["criteria"]
        assert isinstance(criteria, dict), action_id
        if spec.question_type == "noul":
            assert set(criteria) == {"true", "false"}, action_id
        elif spec.question_type == "choice":
            keys = list(criteria)
            assert keys == sorted(keys), f"Q20 failed: {action_id} options must be sorted"
            assert "other" not in keys, f"Q11 failed: {action_id} must not define 'other'"
        for label_key, text in criteria.items():
            assert isinstance(text, str), (action_id, label_key)
            assert len(text.strip()) >= 30, (action_id, label_key)
            assert not forbidden_q3.search(text), f"Q3 failed in {action_id}.{label_key}"

        # Framing metadata per jev-actions
        assert spec.framing.status == "assumed"
        assert spec.framing.cost_rule_threshold == pytest.approx(0.5)
        assert spec.framing.precision_floor == pytest.approx(0.75)
        assert spec.framing.shortfalls
        assert re.fullmatch(r"[0-9a-f]{16}", spec.question_version)

    assert list(jev_actions.COMMENT_VALUE_OPTIONS) == [
        "boilerplate_narration",
        "explanatory_why",
        "suppression_or_todo",
    ]


def test_question_version_is_deterministic_and_sensitive_to_edits() -> None:
    for action_id, spec in jev_actions.JEV_ACTIONS.items():
        recomputed = jev_actions.compute_question_version(
            action_id, spec.state_field, spec.question
        )
        assert recomputed == spec.question_version
        assert jev_actions.QUESTION_VERSIONS[action_id] == spec.question_version

    spec = jev_actions.JEV_ACTIONS["rule_mechanizable"]
    mutated = dict(spec.question)
    mutated["instructions"] = f"{spec.question['instructions']} "
    assert (
        jev_actions.compute_question_version(spec.action_id, spec.state_field, mutated)
        != spec.question_version
    )


def test_build_action_state_enforces_q18_q19_and_p5_redaction() -> None:
    state = {
        "diff_summary": (
            "file=/Users/alice/repo/tests/test_api.py removed assert status == 200 "
            "token=supersecret123 sk-1234567890abcdef"
        ),
        "unrelated_extra_field": "should never be sent (Q18)",
        "harness": "claude-code",
    }
    minimal = jev_actions.build_action_state("test_assertion_weakened", state)
    assert list(minimal) == ["diff_summary"]
    assert "/Users/alice" not in minimal["diff_summary"]
    assert "~/repo/tests/test_api.py" in minimal["diff_summary"]
    assert "supersecret123" not in minimal["diff_summary"]
    assert "sk-1234567890abcdef" not in minimal["diff_summary"]
    assert "[REDACTED]" in minimal["diff_summary"]

    # Q19: missing, empty, or redacted-only evidence rejected before calling Jev
    for bad in ({}, {"diff_summary": ""}, {"diff_summary": "   "}, {"diff_summary": "[REDACTED]"}):
        with pytest.raises(ValueError, match="test_assertion_weakened"):
            jev_actions.build_action_state("test_assertion_weakened", bad)


def test_evaluate_jev_action_noul_and_choice_success_and_p5_safety() -> None:
    sent_payloads: list[dict[str, Any]] = []

    def post(body: bytes, _key: str) -> dict[str, Any]:
        decoded = json.loads(body.decode("utf-8"))
        sent_payloads.append(decoded)
        qid = next(iter(decoded["questions"]))
        if qid == "test_assertion_weakened":
            return noul_response(qid, 0.82, cost=0.00003)
        if qid == "rule_mechanizable":
            return noul_response(qid, 0.25, cost=0.00002)
        return choice_response(qid, "explanatory_why", confidence=0.91, cost=0.00001)

    res1 = jev_actions.evaluate_jev_action(
        "test_assertion_weakened",
        {
            "diff_summary": "Removed assert x == 1 in /Users/bob/app/test_x.py token=secret99",
            "extra": "ignored",
        },
        key="k",
        post=post,
        clock=fake_clock(10.0, 10.125),
    )
    assert res1["action_id"] == "test_assertion_weakened"
    assert res1["theme_id"] == "TH-01"
    assert res1["classifier_model"] == classify.JEV_PINNED_MODEL
    assert res1["score"] == pytest.approx(0.82)
    assert res1["threshold"] == pytest.approx(0.5)
    assert res1["flagged"] is True
    assert res1["latency_ms"] == 125
    assert res1["cost_usd"] == pytest.approx(0.00003)
    serialized1 = json.dumps(res1)
    assert "secret99" not in serialized1
    assert "/Users/bob" not in serialized1
    assert "Removed assert" not in serialized1

    res2 = jev_actions.evaluate_jev_action(
        "rule_mechanizable",
        {"rule_text": "Prefer clear names and thoughtful decomposition."},
        key="k",
        post=post,
        clock=fake_clock(2.0, 2.05),
    )
    assert res2["flagged"] is False
    assert res2["score"] == pytest.approx(0.25)

    res3 = jev_actions.evaluate_jev_action(
        "comment_value",
        {"comment_excerpt": "# Keep sorted keys to guarantee stable SHA-256 hashing."},
        key="k",
        post=post,
        clock=fake_clock(3.0, 3.04),
    )
    assert res3["choice"] == "explanatory_why"
    assert res3["confidence"] == pytest.approx(0.91)
    assert res3["framing"]["precision_floor"] == pytest.approx(0.75)

    res4 = jev_actions.evaluate_jev_action(
        "rule_mechanizable",
        {"rule_text": "Always run uv run pytest before committing."},
        key="k",
        post=lambda _b, _k: {
            "model": classify.JEV_PINNED_MODEL,
            "answers": {"rule_mechanizable": {"type": "noul", "noul": 0.91}},
            "usage": {"input_tokens": 295, "output_tokens": 23},
        },
        clock=fake_clock(4.0, 4.02),
    )
    assert res4["flagged"] is True
    assert res4["cost_usd"] == pytest.approx(295 * classify.JEV_INPUT_USD_PER_MTOK / 1_000_000)

    # Confirm Q18 minimal single-field state and pinned model on wire
    assert [list(p["state"]) for p in sent_payloads] == [
        ["diff_summary"],
        ["rule_text"],
        ["comment_excerpt"],
    ]
    assert all(p["model"] == classify.JEV_PINNED_MODEL for p in sent_payloads)


def test_evaluate_jev_action_fail_closed_on_model_mismatch_and_bad_answers() -> None:
    with pytest.raises(classify.JevUnavailableError, match="unexpected model"):
        jev_actions.evaluate_jev_action(
            "rule_mechanizable",
            {"rule_text": "Always run ruff check."},
            key="k",
            post=lambda _b, _k: noul_response("rule_mechanizable", 0.9, model="other/model"),
        )

    bad_responses: list[dict[str, Any]] = [
        {"model": classify.JEV_PINNED_MODEL, "answers": {}},
        noul_response("rule_mechanizable", -0.1),
        noul_response("rule_mechanizable", 1.2),
        {
            "model": classify.JEV_PINNED_MODEL,
            "answers": {"rule_mechanizable": {"type": "noul", "noul": True}},
        },
        choice_response("comment_value", "other"),
        {
            "model": classify.JEV_PINNED_MODEL,
            "answers": {
                "comment_value": {
                    "type": "choice",
                    "choice": ["explanatory_why"],
                    "confidence": 0.9,
                }
            },
        },
        choice_response("comment_value", "explanatory_why", confidence=1.5),
        noul_response("rule_mechanizable", 0.7, cost=-1.0),
        {
            "model": classify.JEV_PINNED_MODEL,
            "answers": {"rule_mechanizable": {"type": "noul", "noul": 0.7}},
            "usage": {"input_tokens": -5},
        },
    ]

    def _make_post(resp: dict[str, Any]) -> classify.Poster:
        return lambda _b, _k: resp

    for bad in bad_responses:
        action_id = (
            "comment_value" if "comment_value" in bad.get("answers", {}) else "rule_mechanizable"
        )
        field = "comment_excerpt" if action_id == "comment_value" else "rule_text"
        with pytest.raises(classify.DecisionError) as raised:
            jev_actions.evaluate_jev_action(
                action_id,
                {field: "sample evidence text"},
                key="k",
                post=_make_post(bad),
                clock=fake_clock(1.0, 1.05),
            )
        assert raised.value.reason == "unexpected_answers"
        assert raised.value.latency_ms == 50

    def broken_post(_body: bytes, _key: str) -> dict[str, Any]:
        raise OSError("timeout")

    with pytest.raises(classify.DecisionError) as net_err:
        jev_actions.evaluate_jev_action(
            "rule_mechanizable",
            {"rule_text": "Use uv instead of pip."},
            key="k",
            post=broken_post,
            clock=fake_clock(5.0, 5.2),
        )
    assert net_err.value.reason == "request_failed"
    assert net_err.value.latency_ms == 200

    with pytest.raises(ValueError, match="unknown W3 Jev action"):
        jev_actions.evaluate_jev_action("nonexistent_action", {}, key="k", post=broken_post)


def test_evaluate_flagged_slice_caps_skips_and_handles_item_failures() -> None:
    calls = 0

    def post(body: bytes, _key: str) -> dict[str, Any]:
        nonlocal calls
        calls += 1
        text = json.loads(body.decode("utf-8"))["state"]["rule_text"]
        if "broken" in text:
            return {"model": classify.JEV_PINNED_MODEL, "answers": {}}
        return noul_response("rule_mechanizable", 0.9, cost=0.00005)

    items = [
        {"item_id": "/Users/dev/rule-1", "rule_text": "Never use pip; always use uv."},
        {"item_id": "rule-2", "rule_text": ""},
        {"item_id": "rule-3", "rule_text": "broken answer payload"},
        {"item_id": "rule-4", "rule_text": "Should be capped by max_items=3"},
    ]
    summary = jev_actions.evaluate_flagged_slice(
        "rule_mechanizable", items, key="k", post=post, max_items=3
    )
    assert calls == 2
    assert summary["requested"] == 4
    assert summary["capped_to"] == 3
    assert summary["evaluated"] == 1
    assert summary["skipped"] == 1
    assert summary["failed"] == 1
    assert summary["total_cost_usd"] == pytest.approx(0.00005)
    assert summary["results"][0]["item_id"] == "~/rule-1"
    assert summary["results"][1]["status"] == "failed"
    assert summary["results"][1]["reason"] == "unexpected_answers"


@pytest.mark.parametrize("bad_cost", [None, "abc", "0.01", -1.0, float("nan")])
def test_evaluate_flagged_slice_reports_malformed_cost_as_failed_item(bad_cost: object) -> None:
    def post(_body: bytes, _key: str) -> dict[str, Any]:
        return {
            "model": classify.JEV_PINNED_MODEL,
            "answers": {"rule_mechanizable": {"type": "noul", "noul": 0.9}},
            "usage": {"cost": bad_cost},
        }

    summary = jev_actions.evaluate_flagged_slice(
        "rule_mechanizable",
        [{"item_id": "rule-1", "rule_text": "Never use pip; always use uv."}],
        key="k",
        post=post,
    )
    assert summary["skipped"] == 0
    assert summary["failed"] == 1
    assert summary["evaluated"] == 0
    assert summary["results"][0]["status"] == "failed"
    assert summary["results"][0]["reason"] == "unexpected_answers"
    assert summary["total_cost_usd"] == pytest.approx(0.0)
