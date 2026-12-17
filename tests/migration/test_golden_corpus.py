"""T1 verification that frozen Stage 1 golden fixtures stay in sync with the Python oracle."""

from __future__ import annotations

import json

import pytest

from tests.migration.generate_corpus import CORPUS_DIR, SUITES, render_suite


@pytest.mark.parametrize("suite_name", sorted(SUITES))
def test_golden_fixture_matches_python_oracle(suite_name: str) -> None:
    path = CORPUS_DIR / suite_name
    assert path.is_file(), f"Missing golden fixture {path}; run generate_corpus.py --write"
    actual = json.loads(path.read_text(encoding="utf-8"))
    expected = json.loads(render_suite(suite_name))
    assert actual == expected
