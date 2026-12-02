from __future__ import annotations

import json
from pathlib import Path

import pytest

from gates.dependency import lock_parity

_UV_PIN = '[tool.uv]\nrequired-version = "==0.13.7"\n'


def _lock_fixture(tmp_path: Path, specifier: str) -> Path:
    pyproject = tmp_path / "pyproject.toml"
    pyproject.write_text(
        '[project]\nname = "demo"\nversion = "1.0"\ndependencies = ["requests>=2.0"]\n' + _UV_PIN,
        encoding="utf-8",
    )
    (tmp_path / "uv.lock").write_text(
        '[[package]]\nname = "demo"\nversion = "1.0"\n'
        "[package.metadata]\n"
        f'requires-dist = [{{ name = "requests", specifier = "{specifier}" }}]\n',
        encoding="utf-8",
    )
    return pyproject


def test_lock_parity_detects_specifier_change(tmp_path: Path) -> None:
    checker = lock_parity
    assert checker.check_python(_lock_fixture(tmp_path, ">=2.0")) == []
    problems = checker.check_python(_lock_fixture(tmp_path, ">=1.0"))
    assert len(problems) == 1
    assert "dependency drift" in problems[0]


def test_lock_parity_detects_marker_change(tmp_path: Path) -> None:
    checker = lock_parity
    pyproject = _lock_fixture(tmp_path, ">=2.0")
    pyproject.write_text(
        '[project]\nname = "demo"\nversion = "1.0"\n'
        "dependencies = [\"requests>=2.0; python_version >= '3.13'\"]\n" + _UV_PIN,
        encoding="utf-8",
    )
    problems = checker.check_python(pyproject)
    assert len(problems) == 1
    assert "dependency drift" in problems[0]
    (tmp_path / "uv.lock").write_text(
        '[[package]]\nname = "demo"\nversion = "1.0"\n'
        "[package.metadata]\n"
        'requires-dist = [{ name = "requests", specifier = ">=2.0", '
        "marker = \"python_version >= '3.13'\" }]\n",
        encoding="utf-8",
    )
    assert checker.check_python(pyproject) == []


def _bun_project(root: Path, **package: object) -> Path:
    root.mkdir()
    manifest = root / "package.json"
    workspace = {"name": "app", "dependencies": {"a": "1.0.0"}}
    manifest.write_text(json.dumps({**workspace, **package}), encoding="utf-8")
    lock = {"lockfileVersion": 1, "workspaces": {"": workspace}}
    (root / "bun.lock").write_text(json.dumps(lock), encoding="utf-8")
    return manifest


def test_pinned_bun_project_passes(tmp_path: Path) -> None:
    manifest = _bun_project(tmp_path / "app", packageManager="bun@1.3.0")

    assert lock_parity.check_files([manifest]) == []


def test_missing_bun_pin_and_foreign_lock_are_reported(tmp_path: Path) -> None:
    manifest = _bun_project(tmp_path / "app")
    foreign_lock = manifest.with_name("yarn.lock")
    foreign_lock.touch()

    pin_problem, lock_problem = sorted(lock_parity.check_files([manifest]))

    assert f"{manifest}: PARITY.package-manager:" in pin_problem
    assert "is not an exact bun pin" in pin_problem
    assert f"{foreign_lock}: PARITY.package-manager:" in lock_problem


def test_dependency_free_manifest_needs_no_lock(tmp_path: Path) -> None:
    manifest = tmp_path / "package.json"
    manifest.write_text('{"name": "plugin"}', encoding="utf-8")

    assert lock_parity.check_files([manifest]) == []


def test_mise_and_ci_must_agree_with_the_bun_manifest(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.chdir(tmp_path)
    manifest = _bun_project(Path("app"), packageManager="bun@1.3.0")
    mise = Path("mise.toml")
    workflow = Path(".github/workflows/ci.yml")
    workflow.parent.mkdir(parents=True)
    setup_bun = (
        "jobs:\n  static:\n    steps:\n      - uses: oven-sh/setup-bun@v2\n"
        "        with:\n          "
    )
    mise.write_text('[tools]\nbun = "1.4.4"\n', encoding="utf-8")
    workflow.write_text(setup_bun + "bun-version: 1.3.0\n", encoding="utf-8")

    mise_problem, ci_problem = lock_parity.check_files([manifest, mise, workflow])

    assert "bun 1.4.4 differs" in mise_problem
    assert "use bun-version-file: app/package.json" in ci_problem

    mise.write_text('[tools]\nbun = "1.3.0"\n', encoding="utf-8")
    workflow.write_text(setup_bun + "bun-version-file: app/package.json\n", encoding="utf-8")

    assert lock_parity.check_files([manifest, mise, workflow]) == []


@pytest.mark.parametrize(
    "uv_table",
    ["", "[tool.uv]\npackage = true\n", '[tool.uv]\nrequired-version = ">=0.13"\n'],
)
def test_uv_project_requires_an_exact_pin(tmp_path: Path, uv_table: str) -> None:
    pyproject = _lock_fixture(tmp_path, ">=2.0")
    assert lock_parity.check_files([pyproject]) == []
    project = pyproject.read_text(encoding="utf-8").removesuffix(_UV_PIN)
    pyproject.write_text(project + uv_table, encoding="utf-8")

    (problem,) = lock_parity.check_files([pyproject])

    assert "PARITY.package-manager" in problem
    assert 'required-version = "==<x.y.z>"' in problem
