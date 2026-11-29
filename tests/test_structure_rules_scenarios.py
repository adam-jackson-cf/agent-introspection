from __future__ import annotations

import subprocess
from pathlib import Path
from types import ModuleType

import pytest

from gates import git as git_layer
from gates.proof import scenario_repo
from gates.structure import judge

pytestmark = pytest.mark.boundary

_SCENARIOS = Path(__file__).parent / "fixtures" / "proofs" / "structure"


@pytest.fixture(scope="module")
def checker() -> ModuleType:
    return judge


@pytest.fixture(scope="module")
def git() -> ModuleType:
    return git_layer


_VIOLATIONS = {
    "reversed-import": "STRUCT.dependency-direction: rates (core) imports cli (interface)",
    "unmapped-module": "STRUCT.dependency-direction: module part 'orders' has no tier",
    "sibling-import": "STRUCT.sibling-isolation: invoice imports its 'service' sibling billing",
    "one-reader": "STRUCT.single-owner-placement: 'rounding' sits in shared tier 'core'",
    "misplaced-file": "deploy/run.sh: STRUCT.folder-placement: no [structure].owners entry",
    "grab-bag-folder": "src/shop/misc: STRUCT.folder-placement: directory 'misc' is a grab-bag",
    "banned-word": "docs/utils.md: NAME.conventions: 'utils' is a banned word",
    "child-repeats-parent": "NAME.conventions: 'billing-notes' repeats its parent 'billing'",
    "version-suffix": "NAME.conventions: 'publish-v2' carries a version token",
    "rename-residue": "docs/guide.md:3: RENAME.residue: retired name 'export-report'",
    "ts-reversed-import": "STRUCT.dependency-direction: web/rates (contract) imports web/main",
    "ts-sibling-import": "STRUCT.sibling-isolation: web/invoice imports its 'view' sibling",
}


@pytest.mark.parametrize("name", ["compliant", "ts-compliant"])
def test_compliant_scenario_passes(
    checker: ModuleType, capsys: pytest.CaptureFixture[str], name: str
) -> None:
    assert checker.main(["--scenario", str(_SCENARIOS / name)]) == 0
    assert capsys.readouterr().out == ""


@pytest.mark.parametrize(("name", "expected"), sorted(_VIOLATIONS.items()))
def test_violating_scenario_fails_with_one_line_per_finding(
    checker: ModuleType, capsys: pytest.CaptureFixture[str], name: str, expected: str
) -> None:
    assert checker.main(["--scenario", str(_SCENARIOS / name)]) == 1
    output = capsys.readouterr().out.splitlines()
    assert any(expected in line for line in output)
    assert all("; " in line for line in output)


def test_a_single_word_rename_flags_its_path_references_but_not_the_plain_word(
    checker: ModuleType, capsys: pytest.CaptureFixture[str]
) -> None:
    assert checker.main(["--scenario", str(_SCENARIOS / "rename-residue")]) == 1
    output = capsys.readouterr().out.splitlines()
    flagged = [
        line.split(": RENAME.residue")[0] for line in output if "retired name 'service'" in line
    ]
    assert flagged == ["docs/guide.md:5"]


def test_a_renamed_python_module_is_flagged_where_imported_but_not_as_a_symbol_or_in_prose(
    checker: ModuleType, capsys: pytest.CaptureFixture[str]
) -> None:
    assert checker.main(["--scenario", str(_SCENARIOS / "rename-residue")]) == 1
    output = capsys.readouterr().out.splitlines()
    flagged = [
        line.split(": RENAME.residue")[0] for line in output if "retired name 'catalog'" in line
    ]
    assert flagged == ["src/shop/cli.py:2", "src/shop/cli.py:5"]


def test_a_separator_only_rename_flags_the_old_spelling_but_not_the_new_name(
    checker: ModuleType, git: ModuleType, tmp_path: Path
) -> None:
    repo = _scenario_repo(git, tmp_path, "compliant")
    _git(repo, "commit", "-q", "-m", "head")
    _git(repo, "mv", "scripts/export-report.sh", "scripts/export_report.sh")
    (repo / "docs" / "guide.md").write_text(
        "Run scripts/export-report.sh.\nRun scripts/export_report.sh.\n", encoding="utf-8"
    )
    _git(repo, "add", "-A")
    _, findings = checker.judge(repo, "staged", [])
    residue = [
        f"{finding.path}:{finding.line}" for finding in findings if finding.rule == "RENAME.residue"
    ]
    assert residue == ["docs/guide.md:1"]


def test_a_deleted_fixture_paired_with_a_new_file_retires_no_name(
    checker: ModuleType, git: ModuleType, tmp_path: Path
) -> None:
    repo = _scenario_repo(git, tmp_path, "compliant")
    (repo / "tests" / "fixtures" / "sample").mkdir(parents=True)
    (repo / "tests" / "fixtures" / "sample" / "__init__.py").write_text("", encoding="utf-8")
    _git(repo, "add", "-A")
    _git(repo, "commit", "-q", "-m", "head")
    _git(repo, "rm", "-q", "tests/fixtures/sample/__init__.py")
    (repo / "src" / "shop" / "orders").mkdir()
    (repo / "src" / "shop" / "orders" / "__init__.py").write_text("", encoding="utf-8")
    _git(repo, "add", "-A")
    _, findings = checker.judge(repo, "staged", [])
    assert [finding for finding in findings if finding.rule == "RENAME.residue"] == []


def _scenario_repo(git: ModuleType, tmp_path: Path, name: str) -> Path:
    return scenario_repo.staged(_SCENARIOS / name, tmp_path / "repo")


def test_an_exception_never_releases_rename_residue(
    checker: ModuleType, git: ModuleType, tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    repo = _scenario_repo(git, tmp_path, "rename-residue")
    settings = repo / "proofs.toml"
    settings.write_text(
        settings.read_text(encoding="utf-8").replace(
            "[layout]",
            '[[exception]]\nrule = "RENAME.residue"\npath = "docs/guide.md"\n'
            'reason = "Kept for readers."\napproved_by = "owner"\nexpires = "2099-01-01"\n\n'
            "[layout]",
        ),
        encoding="utf-8",
    )
    with pytest.raises(checker.SettingsError, match=r"RENAME\.residue takes no exceptions"):
        checker.judge(repo, "staged", [])
    capsys.readouterr()


def test_python_paths_are_judged_by_the_naming_conventions(
    checker: ModuleType, git: ModuleType, tmp_path: Path
) -> None:
    repo = _scenario_repo(git, tmp_path, "compliant")
    (repo / "src" / "shop" / "utils.py").write_text("VALUE = 1\n", encoding="utf-8")
    git.git_text(repo, ["add", "src/shop/utils.py"])
    _, findings = checker.judge(repo, "staged", [])
    assert ("src/shop/utils.py", "NAME.conventions") in {
        (finding.path, finding.rule) for finding in findings
    }


def test_merge_base_event_judges_branch_additions_only(
    checker: ModuleType, git: ModuleType, tmp_path: Path
) -> None:
    repo = _scenario_repo(git, tmp_path, "banned-word")
    identity = ["-c", "user.name=t", "-c", "user.email=t@localhost"]
    git.git_text(repo, ["branch", "-f", "base-line", "HEAD"])
    git.git_text(repo, [*identity, "commit", "-q", "-m", "head"])
    settings = repo / "proofs.toml"
    settings.write_text(
        settings.read_text(encoding="utf-8").replace("origin/main", "base-line"), encoding="utf-8"
    )
    scope, findings = checker.judge(repo, "merge-base", [])
    assert scope.judged == ("docs/utils.md",)
    assert [finding.rule for finding in findings] == ["NAME.conventions"]


def test_full_scan_judges_legacy_paths_and_explicit_paths_judge_given_files(
    checker: ModuleType, git: ModuleType, tmp_path: Path
) -> None:
    repo = _scenario_repo(git, tmp_path, "banned-word")
    (repo / "docs" / "notes-v2.md").write_text("Legacy notes.\n", encoding="utf-8")
    identity = ["-c", "user.name=t", "-c", "user.email=t@localhost"]
    git.git_text(repo, ["add", "docs/notes-v2.md"])
    git.git_text(repo, [*identity, "commit", "-q", "-m", "legacy", "--", "docs/notes-v2.md"])
    _, staged = checker.judge(repo, "staged", [])
    _, full = checker.judge(repo, None, [])
    _, explicit = checker.judge(repo, None, [str(repo / "docs" / "notes-v2.md")])
    assert [finding.path for finding in staged] == ["docs/utils.md"]
    assert {finding.path for finding in full} >= {"docs/utils.md", "docs/notes-v2.md"}
    assert {finding.path for finding in explicit} == {"docs/notes-v2.md"}


def test_missing_base_ref_fails_instead_of_skipping(
    checker: ModuleType, git: ModuleType, tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    repo = _scenario_repo(git, tmp_path, "compliant")
    with pytest.raises(git.GitError, match="merge-base"):
        checker.judge(repo, "merge-base", [])
    capsys.readouterr()


def _git(cwd: Path, *args: str) -> str:
    return subprocess.run(
        ["git", "-c", "user.name=t", "-c", "user.email=t@localhost", *args],
        cwd=cwd,
        check=True,
        capture_output=True,
        text=True,
        timeout=30,
    ).stdout


def test_scenario_repo_ignores_a_hook_exported_git_location(
    git: ModuleType, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    outer = tmp_path / "outer"
    outer.mkdir()
    _git(outer, "init", "-q")
    _git(outer, "commit", "-q", "--allow-empty", "-m", "outer")
    before = (outer / ".git" / "HEAD").read_text(encoding="utf-8")
    monkeypatch.setenv("GIT_DIR", str(outer / ".git"))
    monkeypatch.setenv("GIT_INDEX_FILE", str(outer / ".git" / "index"))
    repo = scenario_repo.staged(_SCENARIOS / "compliant", tmp_path / "work" / "repo")
    assert (repo / ".git").is_dir()
    assert (outer / ".git" / "HEAD").read_text(encoding="utf-8") == before
    monkeypatch.delenv("GIT_DIR")
    monkeypatch.delenv("GIT_INDEX_FILE")
    assert _git(outer, "log", "--format=%s").split() == ["outer"]
