from __future__ import annotations

import json

import pytest

from agent_introspection import command_shape
from tests.support.repo_paths import REPO_ROOT

CASES = json.loads((REPO_ROOT / "tests/fixtures/command_shape.json").read_text())


@pytest.mark.parametrize("case", CASES, ids=[case["command"][:40] for case in CASES])
def test_command_shape_matches_the_shared_fixture(case: dict[str, object]) -> None:
    shape = command_shape.command_shape(str(case["command"]))

    assert {
        "head": shape.head,
        "sub": shape.sub,
        "segments": shape.segments,
        "verification_kinds": list(shape.verification_kinds),
        "gate_run": shape.gate_run,
    } == {key: case[key] for key in ("head", "sub", "segments", "verification_kinds", "gate_run")}


def test_the_fixture_covers_every_verification_kind_and_a_gate_run() -> None:
    kinds = {kind for case in CASES for kind in case["verification_kinds"]}

    assert kinds == {rule[0] for rule in command_shape.KIND_RULES}
    assert any(case["gate_run"] for case in CASES)
    assert any(case["gate_run"] == 0 and case["command"] == "npm ci" for case in CASES)


def test_command_tokens_keep_paths_for_target_extraction_only() -> None:
    assert command_shape.command_tokens("FOO=1 cat a.py && b") == ["cat", "a.py", "&&", "b"]


def test_substantive_verification_distinguishes_tests_builds_gates_from_lint_and_ci() -> None:
    for cmd in (
        "uv run pytest -q",
        "pytest -m integration",
        "pytest -m e2e",
        "cargo build --release",
        "mypy src",
        "make check",
        "playwright test",
    ):
        assert command_shape.is_substantive_verification(command_shape.command_shape(cmd)) is True

    # Historical rows carrying legacy `integration_e2e` remain substantive.
    assert (
        command_shape.is_substantive_verification(
            command_shape.CommandShape("playwright", "", 1, ("integration_e2e",), 0)
        )
        is True
    )

    for cmd in ("ruff check .", "prettier --check .", "gh pr checks 12", "gh run watch", "ls"):
        assert command_shape.is_substantive_verification(command_shape.command_shape(cmd)) is False


def test_command_shape_sql_renders_all_heredoc_quote_and_git_parts() -> None:
    parts = command_shape.sql_parts()
    for key in (
        "heredoc_named",
        "heredoc_tail",
        "quoted_text",
        "skipped_git_subs",
        "git_flag_step",
        "git_mutating_subs",
        "git_chain_subs",
    ):
        assert parts.get(key)
    assert "'add', 'stage'" in parts["skipped_git_subs"]
    assert "'commit'" in parts["git_mutating_subs"]
    assert "'status'" in parts["git_chain_subs"]
    assert "'integration_test'" in parts["kinds"]
    assert "'e2e_test'" in parts["kinds"]
    assert "'full_gate_suite'" in parts["kinds"]
    assert "'build'" in parts["kinds"]


@pytest.mark.parametrize(
    ("command", "expected_sub", "expected_segments"),
    [
        ("git add . && git commit -m 'wip'", "commit", 2),
        ("git status && git add -A && git commit -m 'msg'", "commit", 3),
        ("git -C foo add . && git -C foo commit -m x", "commit", 2),
        ("git -C '/tmp/my repo' add . && git -C '/tmp/my repo' commit -m x", "commit", 2),
        ("git --git-dir /tmp/.git --work-tree /tmp add . && git commit -m x", "commit", 2),
        ("git --no-pager -p -c user.name=a status && git add . && git commit -m x", "commit", 3),
        ("git add . && git commit -m 'wip' && git push", "push", 3),
        ("git fetch origin && git merge origin/main", "merge", 2),
        ("git add src/app.py", "add", 1),
        ("git status", "status", 1),
        ("git -C /tmp/repo status", "status", 1),
        ("git status | head -5", "status", 2),
    ],
)
def test_compound_git_chains_prefer_terminal_mutating_subcommand(
    command: str, expected_sub: str, expected_segments: int
) -> None:
    shape = command_shape.command_shape(command)
    assert (shape.head, shape.sub, shape.segments) == ("git", expected_sub, expected_segments)


@pytest.mark.parametrize(
    ("command", "expected_kinds"),
    [
        ("pytest -m integration", ("integration_test",)),
        ("pytest -m t2", ("integration_test",)),
        ("pytest tests/integration/test_x.py", ("integration_test",)),
        ("pytest tests/component/test_x.py", ("integration_test",)),
        ("npm run test:integration", ("integration_test",)),
        ("npm run test:component", ("integration_test",)),
        ("bash checks/run.sh t2", ("integration_test",)),
        ("playwright test", ("e2e_test",)),
        ("cypress run", ("e2e_test",)),
        ("npm run e2e", ("e2e_test",)),
        ("pytest -m e2e", ("e2e_test",)),
        ("pytest -m t3", ("e2e_test",)),
        ("pytest tests/e2e/test_x.py", ("e2e_test",)),
        ("bash checks/run.sh t3", ("e2e_test",)),
        ("pytest -m integration && playwright test", ("e2e_test", "integration_test")),
        (
            "pytest tests/unit/test_a.py && pytest -m integration && cypress run",
            ("e2e_test", "integration_test", "unit_test"),
        ),
    ],
)
def test_verification_kinds_separate_t2_integration_from_t3_e2e(
    command: str, expected_kinds: tuple[str, ...]
) -> None:
    shape = command_shape.command_shape(command)
    assert shape.verification_kinds == expected_kinds


@pytest.mark.parametrize(
    ("command", "expected_kinds"),
    [
        ("bash checks/run.sh --tier ci", ("full_gate_suite",)),
        ("sh checks/run.sh --tier commit", ("full_gate_suite",)),
        ("./checks/run.sh --tier ci --skip-audit", ("full_gate_suite",)),
        ("checks/run.sh --tier=commit", ("full_gate_suite",)),
        ("bash checks/run.sh hook", ("full_gate_suite",)),
        ("./checks/run.sh hook", ("full_gate_suite",)),
    ],
)
def test_documented_quality_gate_entrypoints_are_classified_as_gate_runs(
    command: str, expected_kinds: tuple[str, ...]
) -> None:
    shape = command_shape.command_shape(command)
    assert shape.gate_run == 1
    assert shape.verification_kinds == expected_kinds
    assert command_shape.is_substantive_verification(shape) is True


@pytest.mark.parametrize(
    ("command", "expected_kinds"),
    [
        ("bash checks/run.sh t1", ("unit_test",)),
        ("checks/run.sh t1", ("unit_test",)),
        ("bash checks/run.sh static", ("lint_format", "typecheck")),
        ("./checks/run.sh static", ("lint_format", "typecheck")),
    ],
)
def test_partial_check_entrypoints_are_not_classified_as_full_gate_runs(
    command: str, expected_kinds: tuple[str, ...]
) -> None:
    shape = command_shape.command_shape(command)
    assert shape.gate_run == 0
    assert shape.verification_kinds == expected_kinds
    assert "full_gate_suite" not in shape.verification_kinds
    assert command_shape.is_substantive_verification(shape) is True
