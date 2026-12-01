from __future__ import annotations

import shutil
from pathlib import Path

import pytest

from gates.proof import gate_parity as parity

_FIXTURES = Path(__file__).parent / "fixtures" / "proofs" / "proofs.gate"


def _repo(tmp_path: Path, name: str = "parity-matched") -> Path:
    root = tmp_path / "repo"
    shutil.copytree(_FIXTURES / name, root)
    return root


def _edit(path: Path, old: str, new: str) -> None:
    text = path.read_text(encoding="utf-8")
    assert old in text
    path.write_text(text.replace(old, new), encoding="utf-8")


def _rules(problems: list[str]) -> list[str]:
    return [problem.split(": ")[1] for problem in problems]


def test_matched_points_pass_without_a_codeowners_file(tmp_path: Path) -> None:
    assert parity.check(_repo(tmp_path)) == []


def test_hook_only_check_breaks_parity(tmp_path: Path) -> None:
    problems = parity.check(_repo(tmp_path, "parity-divergent"))

    assert _rules(problems) == ["GATE.parity"]
    assert "hook verify runs 'uv run tool verify'" in problems[0]


def test_validator_needs_a_ci_job_of_its_own(tmp_path: Path) -> None:
    problems = parity.check(_repo(tmp_path, "validator-unwired"))

    assert _rules(problems) == ["GATE.self-check"]
    assert "runs the validator as its own job" in problems[0]


def test_a_validator_job_running_a_hook_mode_is_not_its_own_job(tmp_path: Path) -> None:
    root = _repo(tmp_path)
    _edit(
        root / ".github/workflows/ci.yml",
        "bash scripts/gate.sh proofs",
        "bash scripts/gate.sh static",
    )
    _edit(root / "proofs.toml", 'ref = "scripts/gate.sh proofs"', 'ref = "scripts/gate.sh static"')

    problems = parity.check(root)

    assert any("runs the validator as its own job" in item for item in problems)


@pytest.mark.parametrize("suffix", [" || true", " ; true", " && true", " | cat"])
def test_masked_ci_invocation_breaks_parity(tmp_path: Path, suffix: str) -> None:
    root = _repo(tmp_path)
    workflow = root / ".github/workflows/ci.yml"
    _edit(workflow, "run: bash scripts/gate.sh static", f"run: bash scripts/gate.sh static{suffix}")

    problems = parity.check(root)

    assert any("job static does not run exactly one unmasked" in item for item in problems)


def test_a_job_that_bypasses_the_entrypoint_breaks_parity(tmp_path: Path) -> None:
    root = _repo(tmp_path)
    _edit(
        root / ".github/workflows/ci.yml",
        "run: bash scripts/gate.sh static",
        "run: uv run tool check",
    )

    problems = parity.check(root)

    assert any(
        "job static does not run exactly one unmasked scripts/gate.sh step" in item
        for item in problems
    )


def test_a_job_calling_an_undeclared_mode_breaks_parity(tmp_path: Path) -> None:
    root = _repo(tmp_path)
    _edit(
        root / ".github/workflows/ci.yml",
        "bash scripts/gate.sh static",
        "bash scripts/gate.sh lint",
    )
    _edit(root / "proofs.toml", 'ref = "scripts/gate.sh static"', 'ref = "scripts/gate.sh lint"')

    problems = parity.check(root)

    assert any(
        "job static runs mode lint, which scripts/gate.sh does not declare" in item
        for item in problems
    )


def test_aggregate_must_always_run_and_test_each_tier(tmp_path: Path) -> None:
    root = _repo(tmp_path)
    workflow = root / ".github/workflows/ci.yml"
    _edit(workflow, "    if: ${{ always() }}\n", "")
    _edit(workflow, 'test "${{ needs.static.result }}" = success', "true")

    problems = parity.check(root)

    assert any("skips after a failed tier" in item for item in problems)
    assert any("does not fail when static fails" in item for item in problems)


def test_hook_mode_without_a_ci_job_breaks_parity(tmp_path: Path) -> None:
    root = _repo(tmp_path)
    _edit(root / "scripts/gate.sh", "hook_modes=(static t1 t2)", "hook_modes=(static t1 t2 lint)")

    problems = parity.check(root)

    assert any("the hook runs lint but no CI job" in item for item in problems)


def test_points_of_one_claim_share_an_entrypoint(tmp_path: Path) -> None:
    root = _repo(tmp_path)
    _edit(root / "proofs.toml", 'ref = "scripts/gate.sh hook"', 'ref = "scripts/other.sh hook"')

    problems = parity.check(root)

    assert any("points invoke scripts/gate.sh, scripts/other.sh" in item for item in problems)


def test_commented_hook_entry_does_not_count(tmp_path: Path) -> None:
    root = _repo(tmp_path)
    _edit(
        root / ".pre-commit-config.yaml",
        "entry: bash scripts/gate.sh hook",
        "entry: echo  # scripts/gate.sh hook",
    )

    problems = parity.check(root)

    assert any("hook gate runs 'echo'" in item for item in problems)


def test_a_ci_point_must_name_the_workflow_of_its_job(tmp_path: Path) -> None:
    root = _repo(tmp_path)
    _edit(
        root / "proofs.toml",
        'file = ".github/workflows/ci.yml"\nref = "scripts/gate.sh static"',
        'file = "scripts/gate.sh"\nref = "scripts/gate.sh static"',
    )

    problems = parity.check(root)

    assert any("names scripts/gate.sh, which is not a workflow" in item for item in problems)


def test_a_ci_point_must_be_run_under_its_status(tmp_path: Path) -> None:
    root = _repo(tmp_path)
    _edit(root / "proofs.toml", 'ref = "scripts/gate.sh static"', 'ref = "scripts/gate.sh proofs"')

    problems = parity.check(root)

    assert any("status gate does not run 'scripts/gate.sh proofs'" in item for item in problems)


def _add_later_job(root: Path) -> None:
    _edit(root / "scripts/gate.sh", "  *)\n", "  t3)\n    uv run tool live\n    ;;\n  *)\n")
    _edit(
        root / ".github/workflows/ci.yml",
        "  gate:\n",
        "  live:\n    runs-on: ubuntu-latest\n    steps:\n      - run: bash scripts/gate.sh t3\n"
        "  gate:\n",
    )
    with (root / "proofs.toml").open("a", encoding="utf-8") as handle:
        handle.write(
            '\n[[claim.enforced_by]]\npoint = "later"\nfile = ".github/workflows/ci.yml"\n'
            'ref = "scripts/gate.sh t3"\n'
        )


def test_a_later_point_runs_the_entrypoint_in_a_job_of_its_own(tmp_path: Path) -> None:
    root = _repo(tmp_path)
    _add_later_job(root)

    assert parity.check(root) == []
    _edit(
        root / ".github/workflows/ci.yml", "bash scripts/gate.sh t3", "bash scripts/gate.sh static"
    )

    problems = parity.check(root)

    assert any("no job runs later point 'scripts/gate.sh t3'" in item for item in problems)


def test_a_later_job_is_never_a_required_merge_status(tmp_path: Path) -> None:
    root = _repo(tmp_path)
    _add_later_job(root)
    workflow = root / ".github/workflows/ci.yml"
    _edit(workflow, "needs: [static, t1, t2]", "needs: [static, t1, t2, live]")
    _edit(
        workflow,
        'test "${{ needs.static.result }}" = success\n',
        'test "${{ needs.static.result }}" = success\n'
        '          test "${{ needs.live.result }}" = success\n',
    )

    problems = parity.check(root)

    assert _rules(problems) == ["GATE.parity"]
    assert "later job live is a required merge status" in problems[0]


@pytest.mark.parametrize("event", ["push", "pull_request"])
def test_a_workflow_that_skips_push_or_pull_request_breaks_parity(
    tmp_path: Path, event: str
) -> None:
    root = _repo(tmp_path)
    _edit(root / ".github/workflows/ci.yml", f"  {event}:\n", "")

    problems = parity.check(root)

    assert _rules(problems) == ["GATE.parity"]
    assert f"does not run on every {event}" in problems[0]


def test_a_filtered_trigger_breaks_parity(tmp_path: Path) -> None:
    root = _repo(tmp_path)
    _edit(root / ".github/workflows/ci.yml", "  push:\n", "  push:\n    branches: [main]\n")

    problems = parity.check(root)

    assert any("does not run on every push" in item for item in problems)


def test_tier_selectors_that_leave_a_marker_combination_unrun_break_parity(
    tmp_path: Path,
) -> None:
    root = _repo(tmp_path)
    _edit(
        root / "scripts/gate.sh",
        "t2_tier='(boundary or deferred) and not (boundary and deferred)'",
        "t2_tier='boundary and not deferred'",
    )

    problems = parity.check(root)

    assert _rules(problems) == ["GATE.parity"]
    assert "tests marked deferred and not boundary match neither t1 nor t2" in problems[0]


def test_a_tier_selector_no_required_job_runs_breaks_parity(tmp_path: Path) -> None:
    root = _repo(tmp_path)
    _edit(root / "scripts/gate.sh", 'uv run pytest -m "$t2_tier"', "uv run tool check")

    problems = parity.check(root)

    assert any("no required CI job runs the t2 selector" in item for item in problems)


def test_a_required_job_running_deferred_tests_breaks_parity(tmp_path: Path) -> None:
    root = _repo(tmp_path)
    workflow = root / ".github/workflows/ci.yml"
    _edit(workflow, "needs: [static, t1, t2]", "needs: [static, t1, t2, install]")
    _edit(
        workflow,
        'test "${{ needs.t2.result }}" = success\n',
        'test "${{ needs.t2.result }}" = success\n'
        '          test "${{ needs.install.result }}" = success\n',
    )

    problems = parity.check(root)

    assert _rules(problems) == ["GATE.parity"]
    assert "job install runs deferred tests and is a required merge status" in problems[0]
