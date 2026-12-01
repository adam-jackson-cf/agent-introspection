from __future__ import annotations

import importlib.util
import subprocess
import sys
from pathlib import Path
from types import ModuleType
from typing import Any

import pytest

pytestmark = pytest.mark.boundary

REPO_ROOT = Path(__file__).parents[1]
SCRIPTS = REPO_ROOT / "scripts"
PROOF_FIXTURES = REPO_ROOT / "tests/fixtures/proofs"


def _run(script: str, *args: str) -> subprocess.CompletedProcess[str]:
    return subprocess.run(
        [sys.executable, "-B", str(SCRIPTS / script), *args],
        cwd=REPO_ROOT,
        capture_output=True,
        text=True,
        check=False,
        timeout=120,
    )


def _write_module(root: Path, relpath: str, body: str) -> Path:
    module = root / "repo" / relpath
    module.parent.mkdir(parents=True, exist_ok=True)
    module.write_text(body, encoding="utf-8")
    return module


def _load_settings_module() -> ModuleType:
    spec = importlib.util.spec_from_file_location(
        "python_quality_settings", SCRIPTS / "lib/python_quality_settings.py"
    )
    assert spec is not None
    assert spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    sys.modules[spec.name] = module
    spec.loader.exec_module(module)
    return module


@pytest.fixture(scope="module")
def settings_module() -> ModuleType:
    return _load_settings_module()


@pytest.fixture
def table(settings_module: ModuleType) -> dict[str, Any]:
    composed: dict[str, Any] = settings_module.composed_table(REPO_ROOT)
    return composed


def test_repository_settings_parse_with_every_key(settings_module: ModuleType) -> None:
    settings = settings_module.python_quality()

    assert settings.class_max_lines == 700
    assert settings.max_loop_depth == 2
    assert settings.fanout_max == 10


def test_settings_reject_a_missing_key(settings_module: ModuleType, table: dict[str, Any]) -> None:
    del table["class_max_lines"]

    with pytest.raises(settings_module.SettingsError, match="class_max_lines is missing"):
        settings_module.parse_python_quality(table)


def test_settings_reject_an_unknown_key(settings_module: ModuleType, table: dict[str, Any]) -> None:
    table["max_public_methods"] = 20

    with pytest.raises(settings_module.SettingsError, match="unknown keys max_public_methods"):
        settings_module.parse_python_quality(table)


@pytest.mark.parametrize(
    ("key", "value"),
    [
        ("fanout_max", 0),
        ("class_max_instance_attributes", True),
        ("maintained_roots", "src"),
        ("subprocess_wrappers", {"src/x.py": []}),
        ("excluded_paths", {"tests/fixtures": ""}),
    ],
)
def test_settings_reject_a_mistyped_value(
    settings_module: ModuleType, table: dict[str, Any], key: str, value: object
) -> None:
    table[key] = value

    with pytest.raises(settings_module.SettingsError, match=key):
        settings_module.parse_python_quality(table)


@pytest.mark.parametrize(
    "script",
    ["check-python-scalability.py", "check-python-quality.py", "check-python-fanout.py"],
)
def test_unknown_path_filter_fails_with_diagnostic(script: str) -> None:
    result = _run(script, "does/not/exist")

    assert result.returncode == 2
    assert "does/not/exist" in result.stdout + result.stderr


@pytest.mark.parametrize(
    ("script", "fixture", "rule"),
    [
        ("check-python-quality.py", "python.quality/PYQ200/violating", "PYQ200"),
        ("check-python-scalability.py", "python.scalability/PYS250/violating", "PYS250"),
        ("check-python-fanout.py", "python.fanout/FANOUT.general/violating", "FANOUT.general"),
    ],
)
def test_an_excluded_fixture_passed_explicitly_is_still_judged(
    script: str, fixture: str, rule: str
) -> None:
    result = _run(script, str(PROOF_FIXTURES / fixture))

    assert result.returncode == 1
    assert f": {rule}: " in result.stdout + result.stderr


def test_test_modules_get_no_subprocess_exemption(tmp_path: Path) -> None:
    module = _write_module(
        tmp_path,
        "tests/test_runner.py",
        "import subprocess\n\n\ndef test_runs() -> None:\n    subprocess.run(['true'])\n",
    )

    result = _run("check-python-quality.py", str(module))

    assert result.returncode == 1
    assert "tests/test_runner.py:5: PYQ220: subprocess.run in test_runs" in result.stderr


@pytest.mark.parametrize(
    "body",
    [
        "from subprocess import run\n\n\ndef helper() -> None:\n    run(['true'])\n",
        "import subprocess as sp\n\n\ndef helper() -> None:\n    sp.run(['true'])\n",
        "import subprocess\n\n\ndef helper() -> bytes:\n"
        "    return subprocess.check_output(['true'])\n",
        "from subprocess import check_call as cc\n\n\ndef helper() -> None:\n    cc(['true'])\n",
        "import subprocess\n\n\ndef helper() -> int:\n    return subprocess.call(['true'])\n",
    ],
)
def test_quality_flags_aliased_and_alternative_subprocess_calls(tmp_path: Path, body: str) -> None:
    module = _write_module(tmp_path, "src/pkg/scan.py", body)

    result = _run("check-python-quality.py", str(module))

    assert result.returncode == 1
    assert "PYQ220" in result.stderr


@pytest.mark.parametrize(("depth", "expected"), [(2, 0), (3, 1)])
def test_loop_depth_limit_comes_from_settings(tmp_path: Path, depth: int, expected: int) -> None:
    loops = "".join(f"{'    ' * (level + 1)}for i{level} in x:\n" for level in range(depth))
    body = f"def scan(x: list[int]) -> None:\n{loops}{'    ' * (depth + 1)}print(x)\n"

    module = _write_module(tmp_path, "src/pkg/loops.py", body)

    result = _run("check-python-scalability.py", str(module))

    assert result.returncode == expected, result.stdout
    if expected:
        assert "PYS250: nested loop depth 3 exceeds 2 in scan" in result.stdout


@pytest.mark.parametrize(("imports", "expected"), [(10, 0), (11, 1)])
def test_fanout_limit_comes_from_settings(tmp_path: Path, imports: int, expected: int) -> None:
    body = "".join(f"import thirdparty_{index}\n" for index in range(imports))
    module = _write_module(tmp_path, "src/pkg/wide.py", body)

    result = _run("check-python-fanout.py", str(module))

    assert result.returncode == expected, result.stderr
    if expected:
        assert f"src/pkg/wide.py:1: FANOUT.general: architectural imports {imports} > 10" in (
            result.stderr
        )


def test_fanout_reports_an_unparsable_module_instead_of_crashing(tmp_path: Path) -> None:
    module = _write_module(tmp_path, "src/pkg/broken.py", "def broken(:\n")

    result = _run("check-python-fanout.py", str(module))

    assert result.returncode == 1
    assert "src/pkg/broken.py:1: FANOUT.general: could not parse Python file" in result.stderr
    assert "Traceback" not in result.stderr
