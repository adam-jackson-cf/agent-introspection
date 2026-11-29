from __future__ import annotations

import importlib.util
import json
import sys
from pathlib import Path
from types import ModuleType

import pytest

_SCRIPTS = Path(__file__).parents[1] / "scripts"


def _load(name: str) -> ModuleType:
    if str(_SCRIPTS) not in sys.path:
        sys.path.insert(0, str(_SCRIPTS))
    spec = importlib.util.spec_from_file_location(name.replace("-", "_"), _SCRIPTS / f"{name}.py")
    assert spec is not None
    assert spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    sys.modules[spec.name] = module
    spec.loader.exec_module(module)
    return module


lock_parity = _load("check-lock-parity")
skill_metadata = _load("check-skill-metadata")
_SCHEMA = Path(__file__).parents[1] / ".agents" / "skill-metadata.schema.json"


def _bun_project(root: Path, **package: object) -> Path:
    root.mkdir(parents=True, exist_ok=True)
    manifest = root / "package.json"
    body = {"name": "app", "dependencies": {"a": "1.0.0"}, **package}
    manifest.write_text(json.dumps(body), encoding="utf-8")
    lock = {
        "lockfileVersion": 1,
        "workspaces": {"": {"name": "app", "dependencies": {"a": "1.0.0"}}},
    }
    (root / "bun.lock").write_text(json.dumps(lock), encoding="utf-8")
    return manifest


def test_pinned_bun_project_passes(tmp_path: Path) -> None:
    manifest = _bun_project(tmp_path / "app", packageManager="bun@1.3.0")

    assert lock_parity.check_files([manifest]) == []


def test_missing_pin_and_foreign_lock_fail_package_manager(tmp_path: Path) -> None:
    manifest = _bun_project(tmp_path / "app")
    (tmp_path / "app/yarn.lock").write_text("", encoding="utf-8")

    problems = lock_parity.check_files([manifest])

    assert len(problems) == 2
    assert all("PARITY.package-manager" in problem for problem in problems)


def test_dependency_free_manifest_needs_no_lock(tmp_path: Path) -> None:
    manifest = tmp_path / "package.json"
    manifest.write_text('{"name": "plugin"}', encoding="utf-8")

    assert lock_parity.check_files([manifest]) == []


def test_mise_and_ci_must_read_the_package_manager_pin(tmp_path: Path) -> None:
    manifest = _bun_project(tmp_path / "app", packageManager="bun@1.3.0")
    mise = tmp_path / "mise.toml"
    mise.write_text('[tools]\nbun = "1.4.4"\n', encoding="utf-8")
    workflow = tmp_path / ".github/workflows/ci.yml"
    workflow.parent.mkdir(parents=True)
    workflow.write_text(
        "jobs:\n  a:\n    steps:\n      - uses: oven-sh/setup-bun@v2\n"
        "        with:\n          bun-version: 1.3.0\n",
        encoding="utf-8",
    )

    problems = lock_parity.check_files([manifest, mise, workflow])

    assert any("bun 1.4.4 differs" in problem for problem in problems)
    assert any("use bun-version-file" in problem for problem in problems)


def test_skill_frontmatter_must_match_the_schema(tmp_path: Path) -> None:
    schema = skill_metadata.load_schema(_SCHEMA)
    skill = tmp_path / "demo" / "SKILL.md"
    skill.parent.mkdir()
    skill.write_text(
        "---\nname: demo\ndescription: Use when testing\nversion: 2\nglobal: yes-please\n---\n",
        encoding="utf-8",
    )

    problems = skill_metadata.check_skill(skill, schema)

    assert any("'version' is not in the schema" in problem for problem in problems)
    assert any("'global' must be a boolean" in problem for problem in problems)


def test_open_skill_schema_is_rejected(tmp_path: Path) -> None:
    schema = tmp_path / "schema.json"
    schema.write_text('{"type": "object", "properties": {}, "required": []}', encoding="utf-8")

    with pytest.raises(skill_metadata.SchemaError, match="closed object"):
        skill_metadata.load_schema(schema)
