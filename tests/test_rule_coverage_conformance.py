from __future__ import annotations

import json
import os
import subprocess
import sys
from pathlib import Path
from typing import Any

import pytest

pytestmark = pytest.mark.boundary

_REPO = Path(__file__).parents[1]
_VALIDATOR = _REPO / "gates" / "proof" / "validate_rule_coverage.py"
_CASES: dict[str, Any] = json.loads(
    (_REPO / "tests" / "fixtures" / "proofs" / "validator-conformance" / "cases.json").read_text(
        encoding="utf-8"
    )
)
_TIMEOUT_SECONDS = 120


def _run(argv: list[str], cwd: Path) -> subprocess.CompletedProcess[str]:
    environment = {key: value for key, value in os.environ.items() if not key.startswith("GIT_")}
    return subprocess.run(
        argv,
        cwd=cwd,
        env=environment,
        capture_output=True,
        text=True,
        timeout=_TIMEOUT_SECONDS,
        check=False,
    )


def _toml_lines(data: dict[str, Any], prefix: tuple[str, ...] = ()) -> list[str]:
    lines: list[str] = []
    nested: list[tuple[str, dict[str, Any], str]] = []
    for key, value in data.items():
        header = ".".join(json.dumps(part) for part in (*prefix, key))
        if isinstance(value, dict):
            nested.append((f"[{header}]", value, key))
        elif isinstance(value, list) and value and all(isinstance(item, dict) for item in value):
            nested += [(f"[[{header}]]", item, key) for item in value]
        else:
            lines.append(f"{json.dumps(key)} = {json.dumps(value)}")
    for header, table, key in nested:
        lines += ["", header, *_toml_lines(table, (*prefix, key))]
    return lines


def _edited(base: dict[str, Any], edits: list[dict[str, Any]]) -> dict[str, Any]:
    data: dict[str, Any] = json.loads(json.dumps(base))
    for change in edits:
        *parents, last = change["path"]
        target: Any = data
        for key in parents:
            target = target[key]
        if change["value"] is None:
            del target[last]
        else:
            target[last] = change["value"]
    return data


def _write(root: Path, files: dict[str, str]) -> None:
    for name, text in files.items():
        path = root / name
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(text, encoding="utf-8")


def _fixture(root: Path, case: dict[str, Any]) -> None:
    shared = _CASES["fixture"]
    assert _run(["git", "init", "-q", str(root)], root.parent).returncode == 0
    assert _run(["git", "remote", "add", "origin", shared["origin"]], root).returncode == 0
    _write(root, {**shared["files"], **case.get("files", {})})
    assert _run(["git", "add", "-A"], root).returncode == 0
    _write(root, case.get("untracked", {}))
    proofs = _edited(_CASES["base"], case["edits"])
    (root / "proofs.toml").write_text("\n".join(_toml_lines(proofs)) + "\n", encoding="utf-8")


def _arguments(tmp_path: Path, root: Path, case: dict[str, Any]) -> list[str]:
    argv = [sys.executable, str(_VALIDATOR), "--root"]
    argv.append(str(tmp_path / "absent" if case.get("root_missing") else root))
    if "catalog" in case:
        catalog = tmp_path / "catalog.json"
        catalog.write_text(json.dumps(_CASES["catalogs"][case["catalog"]]), encoding="utf-8")
        argv += ["--catalog", str(catalog)]
    if case.get("structure_only"):
        argv.append("--structure-only")
    if case.get("live"):
        argv.append("--live-host-query")
    return argv


@pytest.mark.parametrize("case", _CASES["cases"], ids=[case["name"] for case in _CASES["cases"]])
def test_validator_meets_every_shared_conformance_case(
    tmp_path: Path, case: dict[str, Any]
) -> None:
    root = tmp_path / "repo"
    _fixture(root, case)

    completed = _run(_arguments(tmp_path, root, case), tmp_path)

    errors = sorted(
        line.removeprefix("proofs FAIL: ")
        for line in completed.stderr.splitlines()
        if line.startswith("proofs FAIL: ")
    )
    assert errors == sorted(case["expect"])
    assert completed.returncode == (2 if case.get("root_missing") else 1 if case["expect"] else 0)
    if "stdout" in case:
        assert completed.stdout.splitlines() == case["stdout"]
