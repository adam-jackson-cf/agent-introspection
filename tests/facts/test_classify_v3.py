from __future__ import annotations

import json
from typing import Any

import pytest

from agent_introspection.facts import classify
from tests.facts.test_classify import FakeClickHouse, inserted_rows, jev_response, pending


def test_thresholds_json_matches_version_and_loads_enforced_cutoffs() -> None:
    table = classify.load_thresholds()
    assert table["model"] == classify.JEV_PINNED_MODEL
    assert table["classifier_version"] == classify.CLASSIFIER_VERSION == 3
    assert table["question_version"] == classify.QUESTION_VERSION
    assert table["score_space"] == "raw"

    for qid in ("has_friction", "correction", "handoff_any_fits", "proactive_gap"):
        entry = table["questions"][qid]
        assert entry["mode"] == "enforced"
        assert 0.0 < float(entry["decision"]["threshold"]) <= 1.0

    assert float(classify.HAS_FRICTION_THRESHOLD) == pytest.approx(0.6)
    assert float(classify.CORRECTION_THRESHOLD) == pytest.approx(0.6)
    assert float(classify.HANDOFF_FIT_THRESHOLD) == pytest.approx(0.35)
    assert float(classify.PROACTIVE_GAP_THRESHOLD) == pytest.approx(0.8)


def test_strip_harness_preambles_isolates_user_message() -> None:
    wrapped_xml = "<system-reminder>internal note</system-reminder>\n\nfix the failing test"
    assert classify.strip_harness_preambles(wrapped_xml) == "fix the failing test"

    wrapped_orca = (
        "[Your memory/ topic files changed outside this chat.]\n"
        "Changed: memory/notes.md\n"
        "<<<\nsome note\n>>>\n\n"
        "[Orca: your other chats active in the last 48 h.]\n"
        "<<<\nchat:123\n>>>\n\n"
        "Did you check the canonical markdown file?"
    )
    assert (
        classify.strip_harness_preambles(wrapped_orca)
        == "Did you check the canonical markdown file?"
    )

    dispatched = (
        "You are working inside Orca, a multi-agent IDE. You are a dispatched worker.\n"
        "boilerplate instructions\n"
        "\n=== TASK ===\n"
        "Fix cold-indexing timeout."
    )
    assert classify.strip_harness_preambles(dispatched) == "Fix cold-indexing timeout."

    # Only preamble present falls back to original text rather than returning empty.
    only_tag = "[Orca: status update]"
    assert classify.strip_harness_preambles(only_tag) == only_tag


def test_decide_omits_unused_harness_from_state_and_strips_preambles() -> None:
    sent: list[dict[str, Any]] = []

    def post(body: bytes, _key: str) -> dict[str, Any]:
        sent.append(json.loads(body))
        return jev_response()

    classify.decide(
        "<system-reminder>ignore</system-reminder>\nplease fix auth.py",
        "k",
        post,
    )
    assert sent[0]["state"] == {"message": "please fix auth.py"}
    assert "harness" not in sent[0]["state"]


def test_first_turn_skips_prior_turn_questions_and_zeroes_fields() -> None:
    sent: list[dict[str, Any]] = []

    def post(body: bytes, _key: str) -> dict[str, Any]:
        payload = json.loads(body)
        sent.append(payload)
        common_answers = {
            qid: ans
            for qid, ans in jev_response()["answers"].items()
            if qid in classify.COMMON_QUESTIONS
        }
        return jev_response(answers=common_answers)

    ch = FakeClickHouse(pending("t1") | {"turn_index": 1})
    result = classify.run(ch, key=lambda: "k", post=post)
    assert result["labelled"] == 1
    assert set(sent[0]["questions"]) == set(classify.COMMON_QUESTIONS)
    assert "correction" not in sent[0]["questions"]
    assert "proactive_gap" not in sent[0]["questions"]
    assert "rework_severity" not in sent[0]["questions"]

    (row,) = inserted_rows(ch.statements[-1])
    assert row["correction"] == pytest.approx(0.0)
    assert row["correction_kind"] == ""
    assert row["proactive_gap"] == pytest.approx(0.0)
    assert row["rework_severity"] == 0
    assert row["rework_severity_score"] == pytest.approx(0.0)
    assert row["friction_target"] == "assistant"


def test_has_friction_and_rework_severity_gating() -> None:
    answers = jev_response()["answers"]
    answers["has_friction"] = {"type": "noul", "noul": 0.25}
    answers["friction_target"] = {"type": "choice", "choice": "assistant", "confidence": 0.9}
    answers["correction"] = {"type": "noul", "noul": 0.55}
    answers["rework_severity"] = {
        "type": "score",
        "score": 1.6,
        "probabilities": {"0": 0.1, "1": 0.2, "2": 0.7},
        "confidence": 0.8,
    }
    labelled = classify.label(answers, cost=0.0)
    assert labelled["friction_target"] == "none"
    assert labelled["friction_target_confidence"] == pytest.approx(0.75)
    assert labelled["correction_kind"] == ""
    assert labelled["rework_severity"] == 0
    assert labelled["rework_severity_score"] == pytest.approx(0.0)


def test_pending_query_computes_deterministic_turn_index() -> None:
    query = classify.PENDING_QUERY.format(
        days=2, limit=10, database="introspection", max_attempts=classify.MAX_ATTEMPTS
    )
    assert "row_number() OVER" in query
    assert "AS turn_index" in query
