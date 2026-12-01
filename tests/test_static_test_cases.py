from __future__ import annotations

from pathlib import Path
from typing import Any

from gates.test_evidence import bun_adapter, growth, pytest_adapter

_CONFORMANCE = Path(__file__).parent / "fixtures" / "proofs" / "adapter-conformance"


def _cases(path: str, source: str) -> list[Any]:
    adapter = pytest_adapter
    cases: list[Any] = adapter.static_cases(path, source)
    return cases


def test_parameter_rows_share_one_static_case() -> None:
    source = (_CONFORMANCE / "behaviour-name-present" / "tests" / "test_totals.py").read_text(
        encoding="utf-8"
    )

    cases = _cases("tests/test_totals.py", source)

    assert [case.id for case in cases] == ["tests/test_totals.py::test_total_adds_every_amount"]


def test_class_methods_carry_their_class_in_the_id() -> None:
    source = "class TestTotals:\n    def test_adds_amounts(self):\n        assert 1\n"

    assert [case.id for case in _cases("tests/test_t.py", source)] == [
        "tests/test_t.py::TestTotals::test_adds_amounts"
    ]


def test_renamed_locals_keep_the_same_fingerprint() -> None:
    first = "def test_a():\n    value = load(1)\n    assert value == 2\n"
    second = "def test_b():\n    result = load(1)\n    assert result == 2\n"

    left, right = _cases("tests/test_x.py", first + "\n\n" + second)

    assert left.fingerprint == right.fingerprint


def test_different_inputs_give_different_fingerprints() -> None:
    first = "def test_a():\n    value = load(1)\n    assert value == 2\n"
    second = "def test_b():\n    value = load(3)\n    assert value == 2\n"

    left, right = _cases("tests/test_x.py", first + "\n\n" + second)

    assert left.fingerprint != right.fingerprint


def test_cases_on_two_sides_of_a_threshold_keep_distinct_fingerprints() -> None:
    below = (
        "def test_below():\n    amount = 99\n    expected = 'low'\n"
        "    assert band(amount) == expected\n"
    )
    at = (
        "def test_at():\n    amount = 100\n    expected = 'high'\n"
        "    assert band(amount) == expected\n"
    )

    left, right = _cases("tests/test_x.py", below + "\n\n" + at)

    assert left.fingerprint != right.fingerprint


def test_a_new_duplicate_names_both_tests_and_the_fix() -> None:
    source = (
        "def test_adds_two_amounts():\n    assert total([1, 2]) == 3\n\n\n"
        "def test_sums_a_pair():\n    assert total([1, 2]) == 3\n"
    )
    existing, new = _cases("tests/test_x.py", source)

    problems = growth._duplicates([new], [existing, new])

    assert problems == [
        "tests/test_x.py:5: TEST.duplicate-path: tests/test_x.py::test_sums_a_pair duplicates "
        "tests/test_x.py::test_adds_two_amounts (same normalised calls and assertions); "
        "merge the two tests or remove one"
    ]


def test_two_new_duplicates_are_reported_once() -> None:
    source = (
        "def test_adds_two_amounts():\n    assert total([1, 2]) == 3\n\n\n"
        "def test_sums_a_pair():\n    assert total([1, 2]) == 3\n"
    )
    cases = _cases("tests/test_x.py", source)

    assert len(growth._duplicates(cases, cases)) == 1


def test_bun_titles_split_into_behaviour_words() -> None:
    adapter = bun_adapter

    assert adapter.behaviour_words("rejects a foreign host") == ["rejects", "a", "foreign", "host"]
