from __future__ import annotations

from pathlib import Path

import pytest

from gates.test_evidence import production_test_hooks as checker
from tests.support.repo_paths import CANARIES

CASES = CANARIES / "tests.hooks"
MARKERS = frozenset({"pytest", "test", "testing", "tests", "vitest", "jest"})


def _scope(root: Path, production: list[str], tests: list[str]) -> checker.Scope:
    return checker.Scope(root, production, tests, production, MARKERS)


@pytest.mark.parametrize(
    ("relative", "problem"),
    [
        ("violating/test_marker_branch.py", "reads the test marker PYTEST_CURRENT_TEST"),
        ("cases/test_hook_parameter.py", "declares the test-only parameter for_testing"),
        ("cases/loaded_test_module.py", "reads the test marker pytest from the loaded module"),
    ],
)
def test_a_production_test_hook_is_reported(relative: str, problem: str) -> None:
    (finding,) = checker.python_findings(_scope(CASES, [relative], []), relative)
    assert "TEST.no-test-hooks" in finding
    assert problem in finding


def test_production_that_reads_real_configuration_is_clean() -> None:
    relative = "passing/real_configuration.py"
    assert checker.python_findings(_scope(CASES, [relative], []), relative) == []


def test_a_bun_environment_branch_on_the_test_runner_is_reported(tmp_path: Path) -> None:
    (tmp_path / "server.ts").write_text(
        'const port = process.env.NODE_ENV === "test" ? 0 : 4173;\n', encoding="utf-8"
    )
    (finding,) = checker.typescript_findings(_scope(tmp_path, ["server.ts"], []), "server.ts")
    assert "NODE_ENV" in finding


def test_a_symbol_only_tests_reference_is_reported(tmp_path: Path) -> None:
    (tmp_path / "app.py").write_text(
        "def used() -> int:\n    return 1\n\n\ndef only_tested() -> int:\n    return used()\n",
        encoding="utf-8",
    )
    (tmp_path / "main.py").write_text("from app import used\n\nused()\n", encoding="utf-8")
    (tmp_path / "test_app.py").write_text(
        "from app import only_tested\n\n\ndef test_x() -> None:\n    only_tested()\n",
        encoding="utf-8",
    )
    scope = checker.Scope(
        tmp_path, ["app.py", "main.py"], ["test_app.py"], ["app.py", "main.py"], MARKERS
    )
    (finding,) = checker.test_only_findings(scope)
    assert finding.startswith("app.py:5: TEST.no-test-hooks: only_tested")


def test_shell_reads_of_test_marker_variables_are_reported(tmp_path: Path) -> None:
    (tmp_path / "run.sh").write_text(
        "#!/usr/bin/env bash\n"
        "config_path=$1\n"
        'cp "$config_path" "${pytest_report}"\n'
        'echo "\\$test_literal costs $TEST_BUDGET"\n',
        encoding="utf-8",
    )
    findings = checker.source_findings(_scope(tmp_path, ["run.sh"], []), "run.sh")
    assert [finding.split(": ", 2)[0] for finding in findings] == ["run.sh:3", "run.sh:4"]
    assert "reads the test marker pytest_report" in findings[0]
    assert "reads the test marker TEST_BUDGET" in findings[1]


def test_an_extensionless_shell_script_is_judged_as_shell(tmp_path: Path) -> None:
    (tmp_path / "ci").write_text('#!/bin/sh\nexec make "$TESTING_TARGET"\n', encoding="utf-8")
    (tmp_path / "notes").write_text("$TESTING_TARGET\n", encoding="utf-8")
    scope = _scope(tmp_path, ["ci", "notes"], [])
    (finding,) = checker.source_findings(scope, "ci")
    assert finding.startswith("ci:2: TEST.no-test-hooks: reads the test marker TESTING_TARGET")
    assert checker.source_findings(scope, "notes") == []


def _write(root: Path, files: dict[str, str]) -> None:
    for relative, text in files.items():
        (root / relative).parent.mkdir(parents=True, exist_ok=True)
        (root / relative).write_text(text, encoding="utf-8")


def test_typescript_exports_only_tests_reference_are_reported(tmp_path: Path) -> None:
    _write(
        tmp_path,
        {
            "web/shapes.ts": (
                "export type Shape = { side: number };\n"
                "export interface Panel { title: string }\n"
                "export default function render(): string {\n  return String(area(2));\n}\n"
                "function area(side: number): number {\n  return side * side;\n}\n"
                "export { area };\n"
            ),
            "web/main.ts": 'import draw from "./shapes";\n\ndraw();\n',
            "web/shapes.test.ts": (
                'import { area, type Panel, type Shape } from "./shapes";\n'
                "const shape: Shape = { side: 2 };\nconst panel: Panel = { title: 'x' };\n"
                "area(shape.side);\n"
            ),
        },
    )
    production = ["web/shapes.ts", "web/main.ts"]
    scope = checker.Scope(tmp_path, production, ["web/shapes.test.ts"], production, MARKERS)
    found = [finding.split(": ")[2].split(" ")[0] for finding in checker.test_only_findings(scope)]
    assert sorted(found) == ["Panel", "Shape"]


def test_a_locally_exported_list_name_only_tests_reference_is_reported(tmp_path: Path) -> None:
    _write(
        tmp_path,
        {
            "web/shapes.ts": (
                "function area(side: number): number {\n  return side * side;\n}\n"
                "export { area };\n"
            ),
            "web/shapes.test.ts": 'import { area } from "./shapes";\narea(2);\n',
        },
    )
    scope = checker.Scope(tmp_path, ["web/shapes.ts"], ["web/shapes.test.ts"], [], MARKERS)
    (finding,) = checker.test_only_findings(scope)
    assert finding.startswith("web/shapes.ts:1: TEST.no-test-hooks: area")


def test_declared_package_exports_count_as_production_use(tmp_path: Path) -> None:
    _write(
        tmp_path,
        {
            "pyproject.toml": '[project.scripts]\ntool = "pkg.cli:launch"\n',
            "pkg/__init__.py": "from .core import *\n",
            "pkg/core.py": "def publish() -> int:\n    return 1\n",
            "pkg/cli.py": "def launch() -> None:\n    return None\n",
            "web/index.ts": 'export * from "./format";\n',
            "web/format.ts": "export function label(): string {\n  return 'x';\n}\n",
            "tests/test_pkg.py": "from pkg import publish\nfrom pkg.cli import launch\n",
            "web/format.test.ts": 'import { label } from "./index";\nlabel();\n',
        },
    )
    production = ["pkg/__init__.py", "pkg/core.py", "pkg/cli.py", "web/index.ts", "web/format.ts"]
    tests = ["tests/test_pkg.py", "web/format.test.ts"]
    scope = checker.Scope(tmp_path, production, tests, production, MARKERS)
    assert checker.test_only_findings(scope) == []
