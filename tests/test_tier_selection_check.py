from __future__ import annotations

from pathlib import Path

import pytest

from gates.test_evidence import tiers as checker

EVERYTHING = [
    "tests/test_a.py::test_one",
    "tests/test_a.py::test_two",
    "tests/test_b.py::test_three",
]


def test_disjoint_selectors_that_cover_every_file_are_clean() -> None:
    selected = {"t1": EVERYTHING[:2], "t2": EVERYTHING[2:]}
    assert checker.tier_problems(selected, EVERYTHING) == []


def test_an_unselected_test_is_reported() -> None:
    selected = {"t1": EVERYTHING[:2], "t2": ["tests/test_c.py::test_four"]}
    problems = checker.tier_problems(selected, [*EVERYTHING, *selected["t2"]])
    assert problems == [
        "tests/test_b.py: TEST.tier-selectors: tests/test_b.py::test_three is selected by no "
        "tier; tag it so exactly one selector matches"
    ]


def test_an_overlapping_selection_is_reported() -> None:
    problems = checker.tier_problems({"t1": EVERYTHING, "t2": EVERYTHING[2:]}, EVERYTHING)
    assert any("selected by t1, t2" in problem for problem in problems)


def test_a_file_with_two_tiers_is_reported() -> None:
    problems = checker.tier_problems({"t1": EVERYTHING[:1], "t2": EVERYTHING[1:]}, EVERYTHING)
    assert problems == [
        "tests/test_a.py: TEST.tier-selectors: holds tests of tiers t1, t2; move the tests of "
        "one tier into their own file so each file has one tier"
    ]


def test_an_empty_tier_is_reported() -> None:
    problems = checker.tier_problems({"t1": EVERYTHING, "t2": []}, EVERYTHING)
    assert problems == [
        "TEST.tier-selectors: tier t2 selects no tests; tag tests for it or drop the tier"
    ]


def test_every_tier_must_be_named_with_its_selector() -> None:
    arguments = checker.parse_arguments([
        "--tier",
        "t1=not boundary",
        "--tier",
        "t2=boundary",
        "--proofs",
        "proofs.toml",
        "x",
    ])
    assert (arguments.tiers, arguments.paths) == ({"t1": "not boundary", "t2": "boundary"}, ["x"])


def test_the_proofs_file_and_deferred_files_are_read_from_the_arguments() -> None:
    arguments = checker.parse_arguments([
        "--tier",
        "t1=not boundary",
        "--tier",
        "deferred=boundary and deferred",
        "--proofs",
        "proofs.toml",
        "--deferred-file",
        "dashboard/server/pipeline.deferred.ts",
    ])
    assert arguments.proofs == Path("proofs.toml")
    assert arguments.deferred_files == ["dashboard/server/pipeline.deferred.ts"]


def test_the_proofs_file_is_required() -> None:
    with pytest.raises(ValueError, match="--proofs"):
        checker.parse_arguments(["--tier", "t1=not boundary", "--tier", "t2=boundary"])


JOURNEY = "tests/journeys/test_install_journey.py::test_a_new_machine_installs"
BUN_FILE = "dashboard/server/pipeline.deferred.ts"


def _approvals(*paths: str) -> dict[str, list[dict[str, str]]]:
    return {
        "exception": [
            {
                "rule": "TEST.tier-selectors",
                "path": path,
                "reason": "Deferred T2: needs Docker, which the commit hook lacks.",
                "approved_by": "owner, 2026-11-30",
                "expires": "2027-05-30",
            }
            for path in paths
        ]
    }


def test_a_deferred_test_approved_by_its_test_id_or_file_is_clean() -> None:
    deferred = checker.Deferred([JOURNEY], [BUN_FILE])
    assert checker.deferral_problems(deferred, _approvals(JOURNEY, BUN_FILE), "proofs.toml") == []
    by_file = _approvals("tests/journeys/test_install_journey.py", BUN_FILE)
    assert checker.deferral_problems(deferred, by_file, "proofs.toml") == []


def test_a_parametrised_deferred_test_is_approved_by_its_function_id() -> None:
    deferred = checker.Deferred([f"{JOURNEY}[linux]", f"{JOURNEY}[macos]"], [])
    assert checker.deferral_problems(deferred, _approvals(JOURNEY), "proofs.toml") == []


def test_a_deferred_test_with_no_approval_is_reported_with_its_fix() -> None:
    deferred = checker.Deferred([JOURNEY], [BUN_FILE])
    problems = checker.deferral_problems(deferred, _approvals(), "proofs.toml")
    assert problems == [
        f"tests/journeys/test_install_journey.py: TEST.tier-selectors: {JOURNEY} is deferred "
        "but no TEST.tier-selectors [[exception]] in proofs.toml names its test ID or file; "
        f'add an owner-approved exception with path = "{JOURNEY}", or drop the deferred tag',
        f"{BUN_FILE}: TEST.tier-selectors: {BUN_FILE} is deferred but no TEST.tier-selectors "
        "[[exception]] in proofs.toml names its test ID or file; add an owner-approved "
        f'exception with path = "{BUN_FILE}", or drop the deferred tag',
    ]


def test_an_exception_for_another_rule_does_not_approve_a_deferral() -> None:
    document = _approvals(JOURNEY)
    document["exception"][0]["rule"] = "TEST.no-evasion"
    problems = checker.deferral_problems(checker.Deferred([JOURNEY], []), document, "proofs.toml")
    assert [problem.split(": ")[1] for problem in problems] == ["TEST.tier-selectors"]
    assert f"{JOURNEY} is deferred" in problems[0]


def test_an_exception_that_names_no_deferred_test_is_reported() -> None:
    stale = "tests/test_retired.py::test_gone"
    document = _approvals(JOURNEY, stale)
    problems = checker.deferral_problems(checker.Deferred([JOURNEY], []), document, "proofs.toml")
    assert problems == [
        f"proofs.toml: TEST.tier-selectors: exception path {stale} names no test the deferred "
        "selector collects; point it at a deferred test ID or file, or remove the exception"
    ]


def test_a_collected_id_with_spaces_in_its_parameters_is_kept() -> None:
    output = (
        "tests/test_a.py::test_one[import subprocess as sp]\n"
        "tests/test_a.py::test_two\n"
        "\n"
        "2 tests collected in 0.01s\n"
    )
    assert checker.listed_ids(output) == [
        "tests/test_a.py::test_one[import subprocess as sp]",
        "tests/test_a.py::test_two",
    ]
