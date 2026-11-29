from __future__ import annotations

from gates.test_evidence import coverage_ratchet

_BASE = {"run": {"omit": ["*/cli.py"]}, "report": {"fail_under": 85}}


def test_raising_the_floor_needs_no_approval() -> None:
    ratchet = coverage_ratchet

    assert (
        ratchet.config_changes(_BASE, {"run": {"omit": ["*/cli.py"]}, "report": {"fail_under": 90}})
        == []
    )


def test_lowering_or_removing_the_floor_is_a_change_needing_approval() -> None:
    ratchet = coverage_ratchet

    lowered = ratchet.config_changes(
        _BASE, {"run": {"omit": ["*/cli.py"]}, "report": {"fail_under": 80}}
    )
    removed = ratchet.config_changes(_BASE, {"run": {"omit": ["*/cli.py"]}})

    assert lowered == ["[tool.coverage.report] fail_under lowered from 85 to 80"]
    assert removed == ["[tool.coverage.report] fail_under lowered from 85 to None"]


def test_a_new_omit_entry_is_a_change_needing_approval() -> None:
    ratchet = coverage_ratchet
    after = {"run": {"omit": ["*/cli.py", "*/schedule.py"]}, "report": {"fail_under": 85}}

    assert ratchet.config_changes(_BASE, after) == ["[tool.coverage.run] omit gained */schedule.py"]


def test_pragma_patterns_find_python_and_script_exclusions() -> None:
    ratchet = coverage_ratchet
    patterns = ratchet.pragma_patterns({"report": {"exclude_also": ["if TYPE_CHECKING:"]}})
    pragma = "# pragma" + ": no cover"
    lines = [f"x = 1  {pragma}", "/* istanbul" + " ignore next */", "if TYPE_CHECKING:", "x = 2"]

    flagged = [line for line in lines if any(pattern.search(line) for pattern in patterns)]

    assert flagged == lines[:3]


def test_coverage_table_reads_only_tool_coverage() -> None:
    ratchet = coverage_ratchet
    text = "[tool.coverage.report]\nfail_under = 85\n[tool.ruff]\nline-length = 100\n"

    assert ratchet.coverage_table(text) == {"report": {"fail_under": 85}}
