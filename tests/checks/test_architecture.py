from __future__ import annotations

import sys
from pathlib import Path

import pytest

from agent_introspection import diagnosis
from checks import architecture


def _write_module(root: Path, rel_path: str, source: str) -> Path:
    target = root / rel_path
    target.parent.mkdir(parents=True, exist_ok=True)
    target.write_text(source, encoding="utf-8")
    return target


@pytest.mark.parametrize(
    "import_stmt",
    [
        "import agent_introspection.diagnosis",
        "from agent_introspection.diagnosis import themes",
        "from agent_introspection.host import doctor",
        "from agent_introspection.cli import app",
    ],
)
def test_facts_tier_cannot_import_upper_tiers(tmp_path: Path, import_stmt: str) -> None:
    pkg_root = tmp_path / "agent_introspection"
    mod_path = _write_module(pkg_root, "facts/sample.py", f"{import_stmt}\n")
    violations = list(architecture._violations(mod_path, package_root=pkg_root))
    assert len(violations) == 1
    assert "facts-tier module must not import" in violations[0]


@pytest.mark.parametrize(
    "import_stmt",
    [
        "from agent_introspection.facts import store",
        "from agent_introspection.diagnosis import trends",
        "from . import config",
    ],
)
def test_foundation_leaf_must_remain_independent(tmp_path: Path, import_stmt: str) -> None:
    pkg_root = tmp_path / "agent_introspection"
    mod_path = _write_module(pkg_root, "foundation/stats.py", f"{import_stmt}\n")
    violations = list(architecture._violations(mod_path, package_root=pkg_root))
    assert len(violations) == 1
    assert "foundation" in violations[0]


def test_diagnosis_and_host_tiers_are_sibling_isolated(tmp_path: Path) -> None:
    pkg_root = tmp_path / "agent_introspection"
    diag = _write_module(
        pkg_root, "diagnosis/sample.py", "from agent_introspection.host import doctor\n"
    )
    host = _write_module(
        pkg_root, "host/sample.py", "from agent_introspection.diagnosis import themes\n"
    )
    assert len(list(architecture._violations(diag, package_root=pkg_root))) == 1
    assert len(list(architecture._violations(host, package_root=pkg_root))) == 1


def test_flat_module_at_package_root_is_rejected(tmp_path: Path) -> None:
    pkg_root = tmp_path / "agent_introspection"
    stray = _write_module(pkg_root, "stray.py", "x = 1\n")
    violations = list(architecture._violations(stray, package_root=pkg_root))
    assert len(violations) == 1
    assert "must live in a tier folder" in violations[0]


def test_telemetry_ts_tiers_enforce_direction_and_sibling_isolation(tmp_path: Path) -> None:
    root = tmp_path / "telemetry"
    bad_proto = _write_module(root, "protocol/a.ts", 'import { x } from "../relay/spool";\n')
    bad_relay = _write_module(root, "relay/a.ts", 'import { y } from "../gateway/server";\n')
    bad_gw = _write_module(root, "gateway/a.ts", 'import { z } from "../relay/spool";\n')
    ok_relay = _write_module(root, "relay/b.ts", 'import { c } from "../protocol/config";\n')
    assert len(list(architecture._ts_violations(bad_proto, telemetry_root=root))) == 1
    assert len(list(architecture._ts_violations(bad_relay, telemetry_root=root))) == 1
    assert len(list(architecture._ts_violations(bad_gw, telemetry_root=root))) == 1
    assert list(architecture._ts_violations(ok_relay, telemetry_root=root)) == []


def test_repo_architecture_boundaries_and_diagnosis_exports(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(sys, "argv", ["architecture.py"])
    assert architecture.main() == 0
    assert set(diagnosis.__all__) == {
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
