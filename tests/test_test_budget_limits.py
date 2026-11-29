from __future__ import annotations

from pathlib import Path
from types import ModuleType

import pytest

from gates.proof import settings
from gates.test_evidence import budget, run_report


def _reports(seconds: list[float], wall: float) -> list[run_report.RunReport]:
    evidence = run_report
    cases = tuple(
        evidence.CaseRecord(f"tests/test_a.py::test_case_{index}", "passed", "", value, 0)
        for index, value in enumerate(seconds)
    )
    return [evidence.RunReport("t1", "pytest", 100.0, wall, cases)]


def _limits(checker: ModuleType) -> budget.Limits:
    return budget.Limits(wall_seconds=10.0)


def test_a_run_within_the_approved_limit_passes() -> None:
    checker = budget

    assert checker.judge(_reports([0.1, 0.9], 4.0), _limits(checker), "machine") == []


def test_a_run_over_the_wall_limit_names_the_rule_and_machine() -> None:
    checker = budget

    problems = checker.judge(_reports([0.1], 12.5), _limits(checker), "machine")

    assert problems == [
        "proofs.toml: TEST.budget.t1-time: T1 took 12.50s on machine, over the approved 10s; "
        "speed up the slowest T1 tests (a limit raise needs owner approval)"
    ]


def test_machine_limits_are_read_for_the_probed_machine() -> None:
    checker = budget
    entry = {
        "id": "m1",
        "wall_limit_s": 30,
        "approved_by": "owner, 2026-11-27",
    }

    limits = checker.machine_limits({"test_budget": {"machine": [entry]}}, "m1")

    assert limits == checker.Limits(30.0)


def test_an_unknown_machine_has_no_limits() -> None:
    checker = budget

    assert checker.machine_limits({}, "m1") is None


@pytest.mark.parametrize(
    ("entry", "message"),
    [
        ({"id": "m1", "wall_limit_s": 30}, "no approved_by"),
        ({"id": "m1", "wall_limit_s": -1, "approved_by": "o"}, "positive"),
        ({"id": "m1", "wall_limit_s": "30", "approved_by": "o"}, "number"),
    ],
)
def test_invalid_machine_limits_are_rejected(entry: dict[str, object], message: str) -> None:
    checker = budget

    with pytest.raises(settings.SettingsError, match=message):
        checker.machine_limits({"test_budget": {"machine": [entry]}}, "m1")


def test_a_stale_or_wrong_tier_report_is_rejected(tmp_path: Path) -> None:
    checker = budget
    evidence = run_report
    stale = tmp_path / "t1.json"
    other = tmp_path / "t2.json"
    evidence.write_report(evidence.RunReport("t1", "pytest", 100.0, 1.0, ()), stale)
    evidence.write_report(evidence.RunReport("t2", "pytest", 300.0, 1.0, ()), other)

    reports, problems = checker._reports([stale, other], 200.0)

    assert reports == []
    assert [problem.split(": ", 2)[2] for problem in problems] == [
        "report predates this run; rerun T1 for a fresh report",
        "report is for tier t2, not t1; pass only T1 run reports",
    ]
