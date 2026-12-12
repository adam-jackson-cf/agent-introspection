from __future__ import annotations

import json
import re

import pytest

from agent_introspection.facts import store as facts
from agent_introspection.foundation import command_shape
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


@pytest.mark.parametrize(
    ("command", "expected_head", "expected_sub"),
    [
        # Command substitutions, nested substitutions, backticks, arrays, arithmetic
        ("TMPDIR=$(mktemp -d /tmp/foo.XXXXXX) && rg -u pat src/", "rg", ""),
        ("A=1 B=$(git rev-parse --show-toplevel) pytest -q", "pytest", ""),
        ("VAR=$(dirname $(git rev-parse --git-dir)) git status", "git", "status"),
        ("VAR=$(echo a && echo b); pytest -q", "pytest", ""),
        ("OUT=$(curl -s 'https://a.com?x=1&y=2' | jq -r .id) && curl -s https://b.com", "curl", ""),
        ("TMP=`mktemp -d /tmp/bar.XXXXXX` && rm -rf /tmp/bar", "rm", ""),
        ("ARR=(foo -d bar) && uv run pytest -q", "pytest", ""),
        ("N=$((1 + 2)) git diff", "git", "diff"),
        # Quoted assignments & export
        ('VAR="foo bar" pytest -q', "pytest", ""),
        ("VAR='foo && bar' git status", "git", "status"),
        ('VAR="$(mktemp -d /tmp/x)" && rm -rf "$VAR"', "rm", ""),
        ("export ROOT=$(git rev-parse --show-toplevel) && uv run pytest", "pytest", ""),
        # Quoted single-token command heads
        ('"/usr/local/bin/pytest" -q', "pytest", ""),
        ("'git' status", "git", "status"),
        ('FOO=1 "curl" -s https://example.com', "curl", ""),
        # Subshell / brace grouping
        ("(cd /app && pytest -q)", "pytest", ""),
        ("{ cd /app && git status; }", "git", "status"),
        # Wrappers with flags and wrapper chains
        ("timeout -k 5 30 pytest -q", "pytest", ""),
        ("timeout -s TERM --preserve-status 10s git push", "git", "push"),
        ("timeout --signal=KILL 5m uv run pytest", "pytest", ""),
        ("nice -n 10 pytest -q", "pytest", ""),
        ("nice -5 git status", "git", "status"),
        ("nohup curl -s https://example.com", "curl", ""),
        ("time -p pytest -q", "pytest", ""),
        ("command git status", "git", "status"),
        ("command -p git status", "git", "status"),
        ("command -- rm -rf dist", "rm", ""),
        ("command -v pytest", "command", ""),
        ("builtin cd /tmp && pytest -q", "pytest", ""),
        ("exec -c git status", "git", "status"),
        ("exec -a mygit git status", "git", "status"),
        ("env FOO=1 exec -a mygit git status", "git", "status"),
        ("timeout 30 env FOO=1 nice -n 5 pytest -q", "pytest", ""),
        ('cd /repo && bash -c "pytest -q"', "pytest", ""),
        ('timeout 30 bash -c "rm -rf /tmp/foo"', "rm", ""),
        ("env FOO=1 sh -c 'curl -s https://example.com'", "curl", ""),
        ('nice -n 10 zsh -lc "git status"', "git", "status"),
        ('VAR=$(mktemp -d) bash -c "git diff"', "git", "diff"),
        ('bash -l -c "uv run pytest -q"', "pytest", ""),
    ],
)
def test_command_shape_strips_assignments_and_unwraps_wrappers_cleanly(
    command: str, expected_head: str, expected_sub: str
) -> None:
    shape = command_shape.command_shape(command)
    assert (shape.head, shape.sub) == (expected_head, expected_sub), command


@pytest.mark.parametrize(
    "malformed",
    [
        "VAR=$(mktemp -d /tmp/foo.XXXXXX)",
        "VAR=$(mktemp -d /tmp/truncated",
        'VAR="unclosed -d /tmp/foo',
        "-d /tmp/foo",
        "-f /tmp/bar",
        "-u user:pass",
        "_",
        '""',
        "...)",
        ")",
        "foo)",
    ],
)
def test_command_shape_never_emits_flags_placeholders_or_subshell_fragments(
    malformed: str,
) -> None:
    shape = command_shape.command_shape(malformed)
    assert shape.head == "", f"unexpected head {shape.head!r} for {malformed!r}"


def test_command_shape_command_v_is_not_classified_as_verification() -> None:
    shape = command_shape.command_shape("command -v pytest")
    assert shape.head == "command"
    assert shape.verification_kinds == ()
    assert shape.gate_run == 0


def test_command_shape_sql_renders_cleanly_with_re2_compatible_patterns() -> None:
    rendered = facts.command_shape_sql()
    assert not re.search(r"\{[a-z_]+\}", rendered)
    parts = command_shape.sql_parts()
    for key in (
        "shell_c_dbl",
        "shell_c_sgl",
        "quoted_head",
        "arith_sub",
        "cmd_sub",
        "cmd_sub_unclosed",
        "backtick_sub",
        "array_assign",
        "group_open",
        "group_close",
        "valid_head",
    ):
        assert parts.get(key), key
        pat = parts[key].strip("'")
        assert not re.search(r"\(\?[=!<]", pat), f"non-RE2 lookaround in {key}"
        assert not re.search(r"\\[1-9]", pat), f"non-RE2 backref in {key}"
