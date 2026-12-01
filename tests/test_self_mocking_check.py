from __future__ import annotations

from pathlib import Path

import pytest

from gates.test_evidence import mocking as checker
from tests.support.repo_paths import CANARIES, REPO_ROOT

CASES = CANARIES / "tests.mocking"
LAYOUT = checker.load_layout(REPO_ROOT)
INPUT_FIX = "in through a production input of the code under test"


def _problems(relative: str) -> list[str]:
    problems: list[str] = checker.check_python(LAYOUT, CASES / relative, relative)
    return problems


def _source_problems(tmp_path: Path, source: str) -> list[str]:
    path = tmp_path / "test_x.py"
    path.write_text(source, encoding="utf-8")
    problems: list[str] = checker.check_python(LAYOUT, path, "tests/test_x.py")
    return problems


@pytest.mark.parametrize(
    ("relative", "test_id", "target"),
    [
        (
            "cases/test_dotted_target.py",
            "test_patches_by_dotted_name",
            "agent_introspection.findings.refresh",
        ),
        (
            "cases/test_imported_object.py",
            "test_patches_an_imported_module_attribute",
            "agent_introspection.findings.refresh",
        ),
        (
            "cases/test_assignment.py",
            "test_rebinds_an_owned_attribute",
            "agent_introspection.findings.refresh",
        ),
        (
            "cases/test_spec.py",
            "test_builds_a_mock_specced_on_an_owned_class",
            "agent_introspection.config.AppConfig",
        ),
        (
            "violating/test_patches_owned_code.py",
            "test_a_test_that_patches_owned_logic",
            "agent_introspection.spool.sync",
        ),
    ],
)
def test_patching_owned_code_names_the_test_the_target_and_the_production_input_fix(
    relative: str, test_id: str, target: str
) -> None:
    (problem,) = _problems(relative)
    assert problem.startswith(f"{relative}:")
    assert ": TEST.no-self-mocking: " in problem
    assert f"{relative}::{test_id} " in problem
    assert f"{target} (owned code)" in problem
    assert f"pass a substitute for {target} {INPUT_FIX}" in problem


def test_passing_a_substitute_in_through_a_production_input_is_clean() -> None:
    assert _problems("passing/test_passes_a_substitute_in.py") == []


def test_patching_an_owned_adapter_function_is_reported(tmp_path: Path) -> None:
    (problem,) = _source_problems(
        tmp_path,
        "from agent_introspection import spool\n\n\ndef test_x(monkeypatch):\n"
        "    monkeypatch.setattr(spool, 'host_name', lambda: 'canary')\n",
    )
    assert problem.startswith("tests/test_x.py:5: TEST.no-self-mocking: tests/test_x.py::test_x ")
    assert "agent_introspection.spool.host_name (owned code)" in problem


def test_a_third_party_patch_names_the_owned_adapter_fix(tmp_path: Path) -> None:
    (problem,) = _source_problems(
        tmp_path,
        "import urllib.request\n\n\ndef test_x(monkeypatch):\n"
        "    monkeypatch.setattr(urllib.request, 'urlopen', None)\n",
    )
    assert "urllib.request.urlopen (a third party)" in problem
    assert (
        "wrap urllib.request.urlopen in an owned adapter and pass a substitute for that "
        f"adapter {INPUT_FIX}" in problem
    )


def test_a_monkeypatch_held_on_self_is_inspected(tmp_path: Path) -> None:
    (problem,) = _source_problems(
        tmp_path,
        "from agent_introspection import spool\n\n\nclass TestSync:\n"
        "    def test_x(self):\n"
        "        self.monkeypatch.setattr(spool, 'host_name', lambda: 'canary')\n",
    )
    assert "tests/test_x.py::TestSync::test_x monkeypatch.setattr" in problem
    assert "agent_introspection.spool.host_name (owned code)" in problem


@pytest.mark.parametrize(
    "source",
    [
        "    spool.build_body([], create_autospec(spool.SpoolAccess, instance=True))\n",
        "    access = Mock(spec=spool.SpoolAccess)\n    spool.build_body([], access=access)\n",
    ],
)
def test_a_specced_mock_passed_in_through_a_production_input_is_clean(
    tmp_path: Path, source: str
) -> None:
    header = (
        "from unittest.mock import Mock, create_autospec\n\n"
        "from agent_introspection import spool\n\n\ndef test_x():\n"
    )
    assert _source_problems(tmp_path, header + source) == []


def test_a_specced_mock_patched_in_is_reported(tmp_path: Path) -> None:
    problems = _source_problems(
        tmp_path,
        "from unittest import mock\n\nfrom agent_introspection import spool\n\n\n"
        "def test_x():\n"
        "    fake = mock.create_autospec(spool.host_name)\n"
        "    with mock.patch.object(spool, 'host_name', fake):\n"
        "        spool.build_body([])\n",
    )
    assert len(problems) == 2
    assert all(
        "agent_introspection.spool.host_name (owned code)" in problem for problem in problems
    )


@pytest.mark.parametrize(
    ("line", "finding"),
    [
        ('vi.mock("../server/pipeline");', "the test replaces the module ../server/pipeline;"),
        ("mock.module('./facts', () => ({}));", "the test replaces the module ./facts;"),
        ('const spy = spyOn(service, "start");', "the test spies on service.start;"),
    ],
)
def test_a_typescript_replacement_names_the_line_the_target_and_the_production_input_fix(
    tmp_path: Path, line: str, finding: str
) -> None:
    path = tmp_path / "app.test.ts"
    path.write_text(f"import {{ test }} from 'bun:test';\n{line}\n", encoding="utf-8")

    (problem,) = checker.check_typescript(path, "dashboard/app.test.ts")

    assert problem.startswith("dashboard/app.test.ts:2: TEST.no-self-mocking: ")
    assert finding in problem
    assert f"pass a substitute for the owned adapter {INPUT_FIX}" in problem
