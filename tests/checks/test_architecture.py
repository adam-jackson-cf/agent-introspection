from __future__ import annotations

import sys
from pathlib import Path

import pytest

from agent_introspection import analysis
from checks import architecture


def _write_module(root: Path, rel_path: str, source: str) -> Path:
    target = root / rel_path
    target.parent.mkdir(parents=True, exist_ok=True)
    target.write_text(source, encoding="utf-8")
    return target


@pytest.mark.parametrize("facts_module", sorted(architecture.FACTS_LAYER))
@pytest.mark.parametrize(
    "import_stmt",
    [
        "import agent_introspection.analysis",
        "from agent_introspection.analysis import themes",
        "from agent_introspection import diagnose",
    ],
)
def test_facts_layer_cannot_import_diagnosis_layer(
    tmp_path: Path, facts_module: str, import_stmt: str
) -> None:
    pkg_root = tmp_path / "agent_introspection"
    mod_path = _write_module(pkg_root, f"{facts_module}.py", f"{import_stmt}\n")
    violations = list(architecture._violations(mod_path, package_root=pkg_root))
    assert len(violations) == 1
    assert "facts-layer module must not import diagnosis-layer module" in violations[0]


@pytest.mark.parametrize(
    "import_stmt",
    [
        "from agent_introspection import facts",
        "from agent_introspection import diagnose",
        "from agent_introspection.analysis import trends",
        "from . import project_buckets",
    ],
)
def test_diagnose_stats_must_remain_a_pure_stdlib_leaf(tmp_path: Path, import_stmt: str) -> None:
    pkg_root = tmp_path / "agent_introspection"
    mod_path = _write_module(pkg_root, "diagnose_stats.py", f"{import_stmt}\n")
    violations = list(architecture._violations(mod_path, package_root=pkg_root))
    assert len(violations) == 1
    assert "foundation module must be independent of" in violations[0]


def test_diagnosis_layer_may_import_facts_and_foundation_modules(tmp_path: Path) -> None:
    pkg_root = tmp_path / "agent_introspection"
    analysis_mod = _write_module(
        pkg_root,
        "analysis/sample.py",
        (
            "from agent_introspection import classify, diagnose_stats, facts, project_buckets\n"
            "from agent_introspection.analysis import trends\n"
        ),
    )
    diagnose_mod = _write_module(
        pkg_root,
        "diagnose.py",
        "from agent_introspection import diagnose_stats, facts\nfrom .analysis import themes\n",
    )
    assert list(architecture._violations(analysis_mod, package_root=pkg_root)) == []
    assert list(architecture._violations(diagnose_mod, package_root=pkg_root)) == []


def test_repo_architecture_boundaries_and_analysis_exports(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(sys, "argv", ["architecture.py"])
    assert architecture.main() == 0
    assert {
        "facts",
        "facts_backup",
        "facts_http",
        "facts_registry",
        "facts_rollups",
        "facts_schema",
    } <= architecture.FACTS_LAYER
    assert set(analysis.__all__) == {
        "ast_metrics",
        "bridges",
        "fault_linkage",
        "git_extract",
        "jev_actions",
        "scope",
        "study",
        "themes",
        "trends",
    }
