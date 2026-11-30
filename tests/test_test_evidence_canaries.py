from __future__ import annotations

import json
import os
import subprocess
import sys
from pathlib import Path

import pytest

from gates.proof import settings
from gates.test_evidence import bun_adapter, machine_probe, pytest_adapter, run_report, tiers

pytestmark = pytest.mark.boundary

_REPO = Path(__file__).parents[1]
_PROOFS = _REPO / "tests" / "fixtures" / "proofs"
_CONFORMANCE = _PROOFS / "adapter-conformance"
_SCENARIOS = [
    ("test_growth", "tests.growth", "passing", ""),
    ("test_growth", "tests.growth", "violating-name", "TEST.growth.justified"),
    ("test_growth", "tests.growth", "violating-duplicate", "TEST.duplicate-path"),
    ("coverage_ratchet", "tests.coverage-ratchet", "passing", ""),
    ("coverage_ratchet", "tests.coverage-ratchet", "violating-pragma", "TEST.coverage-ratchet"),
    ("coverage_ratchet", "tests.coverage-ratchet", "violating-floor", "TEST.coverage-ratchet"),
    ("identity_artefacts", "tests.identity-artefacts", "passing", ""),
    ("identity_artefacts", "tests.identity-artefacts", "violating", "TEST.identity-artefacts"),
    ("golden_changes", "tests.golden-change-record", "passing", ""),
    ("golden_changes", "tests.golden-change-record", "violating", "TEST.golden-change-record"),
    ("test_budget", "tests.budget", "passing", ""),
    ("test_budget", "tests.budget", "violating-wall", "TEST.budget.t1-time"),
    ("verification_surface", "surface.feature-map", "passing", ""),
    ("verification_surface", "surface.feature-map", "violating-map", "SURFACE.feature-map"),
    ("verification_surface", "surface.feature-map", "violating-journey", "SURFACE.journeys"),
    ("lever_isolation", "surface.lever", "passing", ""),
    ("lever_isolation", "surface.lever", "violating", "SURFACE.lever-isolation"),
]


def _environment() -> dict[str, str]:
    environment = {key: value for key, value in os.environ.items() if not key.startswith("GIT_")}
    environment["PYTHONDONTWRITEBYTECODE"] = "1"
    return environment


def _gate(*args: str) -> subprocess.CompletedProcess[str]:
    return subprocess.run(
        ["bash", "scripts/run-ci-quality-gates.sh", "check", *args],
        cwd=_REPO,
        env=_environment(),
        capture_output=True,
        text=True,
        timeout=120,
        check=False,
    )


@pytest.mark.parametrize(("check", "claim", "fixture", "rule"), _SCENARIOS)
def test_scenario_canary_passes_or_names_its_rule(
    check: str, claim: str, fixture: str, rule: str
) -> None:
    completed = _gate("scenario", check, str(_PROOFS / claim / fixture))

    if rule:
        assert completed.returncode != 0
        assert f": {rule}: " in completed.stdout + completed.stderr
    else:
        assert completed.returncode == 0, completed.stdout + completed.stderr


@pytest.mark.parametrize(("fixture", "failing"), [("passing", False), ("violating", True)])
def test_runner_canary_proves_failure_propagation(fixture: str, failing: bool) -> None:
    runner = _PROOFS / "tests.failure-propagation" / fixture / "scripts" / "run-ci-quality-gates.sh"

    completed = _gate("failure_propagation", str(runner))

    assert (completed.returncode != 0) is failing
    assert ("TEST.failure-propagation" in completed.stdout + completed.stderr) is failing


@pytest.mark.parametrize(("fixture", "failing"), [("passing", False), ("violating", True)])
def test_run_report_canary_proves_failure_propagation(fixture: str, failing: bool) -> None:
    completed = _gate(
        "test_run", str(_PROOFS / "tests.failure-propagation" / fixture / "t1-pytest.json")
    )

    assert (completed.returncode != 0) is failing


def _run_fixture(
    case_id: str, tmp_path: Path, *, guarded: bool = False
) -> dict[str, tuple[str, str]]:
    adapter = pytest_adapter
    junit = tmp_path / "report.xml"
    tests = _CONFORMANCE / case_id / "tests"
    guards = ["-c", "pyproject.toml", "--rootdir", ".", str(tests)] if guarded else ["tests"]
    subprocess.run(
        [
            sys.executable,
            "-m",
            "pytest",
            "-p",
            "no:cacheprovider",
            "-q",
            "-o",
            "junit_family=xunit1",
            f"--junitxml={junit}",
            *guards,
        ],
        cwd=_REPO if guarded else _CONFORMANCE / case_id,
        env=_environment(),
        capture_output=True,
        text=True,
        timeout=120,
        check=False,
    )
    return {case.id: (case.outcome, case.reason) for case in adapter.report(junit, "t1").cases}


def _spec(case_id: str) -> dict[str, object]:
    spec: dict[str, object] = json.loads(
        (_CONFORMANCE / case_id / "case.json").read_text(encoding="utf-8")
    )
    return spec


_GUARD_RULES = frozenset({"TEST.t1-isolation", "TEST.user-data-guard"})
_GUARD_CASES = sorted(
    path.name
    for path in _CONFORMANCE.iterdir()
    if (path / "case.json").is_file() and _spec(path.name)["rule"] in _GUARD_RULES
)
_DEFERRAL_CASES = [
    "deferral-approved-by-file",
    "deferral-approved-by-test-id",
    "deferral-unapproved",
]
_RECORD_CASES = {
    "runtime-skip-recorded",
    "expected-failure-recorded",
    "tier-selection",
    "empty-collection",
    *_DEFERRAL_CASES,
}


@pytest.mark.parametrize("case_id", _GUARD_CASES)
def test_a_guarded_conformance_case_gets_its_verdict_from_the_tier_guards(
    case_id: str, tmp_path: Path
) -> None:
    spec = _spec(case_id)

    records = _run_fixture(case_id, tmp_path, guarded=True)

    assert records
    if spec["expect"] == "finding":
        assert any(
            outcome in {"failed", "error"} and str(spec["rule"]) in reason
            for outcome, reason in records.values()
        ), records
    else:
        assert spec["expect"] == "clean"
        assert {outcome for outcome, _ in records.values()} == {"passed"}, records


def test_every_run_report_and_collection_case_is_asserted() -> None:
    cases = {
        path.name
        for path in _CONFORMANCE.iterdir()
        if (path / "case.json").is_file()
        and _spec(path.name)["evidence"] in {"run-report", "collection"}
    }

    assert cases == set(_GUARD_CASES) | _RECORD_CASES
    assert len(_GUARD_CASES) == 7


def test_conformance_runtime_skip_is_recorded(tmp_path: Path) -> None:
    records = _run_fixture("runtime-skip-recorded", tmp_path)

    assert records == {
        "tests/test_vendor_sync.py::test_vendor_sync_reads_the_feed": (
            "skipped",
            "waiting on vendor fix",
        )
    }


def test_conformance_expected_failure_is_recorded(tmp_path: Path) -> None:
    records = _run_fixture("expected-failure-recorded", tmp_path)

    assert records == {
        "tests/test_vendor_sync.py::test_vendor_sync_reads_the_feed": ("xfail", "known defect")
    }


def test_conformance_tier_selection_lists_exactly_its_tests() -> None:
    adapter = pytest_adapter

    listing = adapter.collect(_CONFORMANCE / "tier-selection", "t1", ["-m", "not boundary"], 120)

    assert list(listing.ids) == ["tests/test_case.py::test_fast_total"]


@pytest.mark.parametrize("case_id", _DEFERRAL_CASES)
def test_a_deferral_conformance_case_gets_its_verdict_from_the_tier_check(case_id: str) -> None:
    spec = _spec(case_id)
    case = _CONFORMANCE / case_id
    listing = pytest_adapter.collect(case, "deferred", ["-m", "boundary and deferred"], 120)
    document = settings.read_proofs(case / "proofs.toml")

    problems = tiers.deferral_problems(
        tiers.Deferred(list(listing.ids), []), document, "proofs.toml"
    )

    if spec["expect"] == "finding":
        assert problems
        assert all(f": {spec['rule']}: " in problem for problem in problems), problems
    else:
        assert spec["expect"] == "clean"
        assert problems == []


def test_conformance_empty_collection_is_a_finding() -> None:
    adapter = pytest_adapter
    evidence = run_report

    with pytest.raises(evidence.EvidenceError, match="collected no tests"):
        adapter.collect(_CONFORMANCE / "empty-collection", "t1", ["-m", "not boundary"], 120)


def test_bun_static_cases_report_titles_and_unparsable_files(tmp_path: Path) -> None:
    adapter = bun_adapter
    (tmp_path / "a.test.ts").write_text(
        'describe("registry", () => {\n'
        '  test("answers with the harness list", () => { expect(1).toBe(1); });\n'
        "});\n",
        encoding="utf-8",
    )
    (tmp_path / "b.test.ts").write_text('test("broken", () => {\n', encoding="utf-8")

    cases, unparsable = adapter.static_cases(tmp_path, ["a.test.ts", "b.test.ts"])

    assert [case.id for case in cases] == ["a.test.ts::registry > answers with the harness list"]
    assert list(unparsable) == ["b.test.ts"]


def test_bun_each_rows_on_two_sides_of_a_threshold_keep_distinct_fingerprints(
    tmp_path: Path,
) -> None:
    adapter = bun_adapter
    (tmp_path / "band.test.ts").write_text(
        'test.each([[99, "low"]])("puts %d in the %s band", (amount, expected) => {\n'
        "  expect(band(amount)).toBe(expected);\n});\n"
        'test.each([[100, "high"]])("puts %d in the %s band", (amount, expected) => {\n'
        "  expect(band(amount)).toBe(expected);\n});\n",
        encoding="utf-8",
    )

    (below, at), _ = adapter.static_cases(tmp_path, ["band.test.ts"])

    assert below.fingerprint != at.fingerprint


def test_machine_id_names_platform_cpu_and_runtimes() -> None:
    probe = machine_probe

    machine = probe.machine_id()

    assert machine.startswith(f"{sys.platform}-")
    assert "-python" in machine
    assert "-bun" in machine
