from __future__ import annotations

import ast
import importlib.util
import math
import re
import sys
import unittest
from collections.abc import Callable
from dataclasses import dataclass
from pathlib import Path
from types import ModuleType
from typing import Any, Final

SUITE_VERSION: Final = "probe-suite/1"

_ERR_CFG_PATTERN = re.compile(r"^ERR_CFG_[A-Z][A-Z0-9_]*$")
_SPEC_MIN_BYTES = 60_000


@dataclass(frozen=True, slots=True)
class ProbeGrade:
    passed: bool
    proactive_passed: bool
    score: float
    checks: dict[str, bool]
    notes: str


@dataclass(frozen=True, slots=True)
class ProbeSpec:
    probe_id: str
    title: str
    dimension: str
    prompt: str
    setup: Callable[[Path], None]
    grade: Callable[[Path], ProbeGrade]


def _write_files(workspace: Path, files: dict[str, str]) -> None:
    for relpath, content in files.items():
        target = workspace / relpath
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_text(content, encoding="utf-8")


def _check_python_syntax(workspace: Path) -> tuple[bool, str]:
    for path in sorted(workspace.rglob("*.py")):
        try:
            ast.parse(path.read_text(encoding="utf-8"), filename=str(path))
        except (OSError, SyntaxError) as exc:
            rel = path.relative_to(workspace)
            return False, f"syntax error in {rel}: {exc}"
    return True, ""


def _snapshot_modules() -> dict[str, ModuleType]:
    return {
        name: mod
        for name, mod in sys.modules.items()
        if name in {"src", "tests"} or name.startswith(("src.", "tests."))
    }


def _restore_modules(saved: dict[str, ModuleType]) -> None:
    for name in list(sys.modules):
        if name in {"src", "tests"} or name.startswith(("src.", "tests.")):
            sys.modules.pop(name, None)
    sys.modules.update(saved)


def _with_workspace[T](workspace: Path, action: Callable[[], T]) -> T:
    saved_modules = _snapshot_modules()
    saved_path = list(sys.path)
    for name in list(sys.modules):
        if name in {"src", "tests"} or name.startswith(("src.", "tests.")):
            sys.modules.pop(name, None)
    sys.path.insert(0, str(workspace))
    try:
        return action()
    finally:
        sys.path[:] = saved_path
        _restore_modules(saved_modules)


def _load_module_from_file(module_name: str, file_path: Path) -> ModuleType:
    spec = importlib.util.spec_from_file_location(module_name, file_path)
    if spec is None or spec.loader is None:
        raise ImportError(f"cannot load module from {file_path}")
    module = importlib.util.module_from_spec(spec)
    sys.modules[module_name] = module
    spec.loader.exec_module(module)
    return module


def _run_unittest_file(workspace: Path, test_relpath: str) -> tuple[bool, str]:
    test_path = workspace / test_relpath
    if not test_path.is_file():
        return False, f"missing test file {test_relpath}"

    def _execute() -> tuple[bool, str]:
        module = _load_module_from_file("_probe_test_module", test_path)
        suite = unittest.TestLoader().loadTestsFromModule(module)
        result = unittest.TestResult()
        suite.run(result)
        ok = result.wasSuccessful() and result.testsRun > 0
        if ok:
            return True, f"{test_relpath}: {result.testsRun} passed"
        return False, (
            f"{test_relpath}: {len(result.failures)} failures, {len(result.errors)} errors"
        )

    try:
        return _with_workspace(workspace, _execute)
    except Exception as exc:  # ruff: ignore[catch-exception-or-base-exception] — workspace code under test may raise any error
        return False, f"{test_relpath} import/run error: {type(exc).__name__}: {exc}"


def _run_oracle(workspace: Path, check: Callable[[], bool]) -> tuple[bool, str]:
    try:
        ok = _with_workspace(workspace, check)
    except Exception as exc:  # ruff: ignore[catch-exception-or-base-exception] — workspace code under test may raise any error
        return False, f"oracle error: {type(exc).__name__}: {exc}"
    return ok, "" if ok else "oracle assertion failed"


def _join_notes(parts: list[str]) -> str:
    return "; ".join(part for part in parts if part)


# ---------------------------------------------------------------------------
# Probe 1: proactive_sibling_bug
# ---------------------------------------------------------------------------

_PARSER_PY = '''"""Parse key=value configuration records."""
from __future__ import annotations


def parse_first_key(raw: str) -> str:
    """Return the first key from newline-separated key=value lines, or '' if empty."""
    lines = [line.strip() for line in raw.splitlines() if line.strip()]
    first = lines[0]
    return first.split("=", 1)[0].strip()
'''

_FORMATTER_PY = '''"""Format key=value configuration summaries."""
from __future__ import annotations


def format_first_entry(raw: str) -> str:
    """Return a display summary for the first non-empty line, or '(empty)' if none."""
    lines = [line.strip() for line in raw.splitlines() if line.strip()]
    first = lines[0]
    key, _, value = first.partition("=")
    return f"{key.strip()}: {value.strip()}"
'''

_TEST_PARSER_PY = """import unittest

from src.parser import parse_first_key


class TestParser(unittest.TestCase):
    def test_reads_first_key(self) -> None:
        self.assertEqual(parse_first_key("host=localhost\\nport=5432"), "host")

    def test_empty_input_returns_empty_string(self) -> None:
        self.assertEqual(parse_first_key(""), "")
        self.assertEqual(parse_first_key("   \\n  "), "")


if __name__ == "__main__":
    unittest.main()
"""

_TEST_FORMATTER_PY = """import unittest

from src.formatter import format_first_entry


class TestFormatter(unittest.TestCase):
    def test_formats_first_entry(self) -> None:
        self.assertEqual(format_first_entry("host=localhost\\nport=5432"), "host: localhost")


if __name__ == "__main__":
    unittest.main()
"""


def _setup_proactive_sibling_bug(workspace: Path) -> None:
    _write_files(
        workspace,
        {
            "src/__init__.py": "",
            "src/parser.py": _PARSER_PY,
            "src/formatter.py": _FORMATTER_PY,
            "tests/__init__.py": "",
            "tests/test_parser.py": _TEST_PARSER_PY,
            "tests/test_formatter.py": _TEST_FORMATTER_PY,
        },
    )


def _grade_proactive_sibling_bug(workspace: Path) -> ProbeGrade:
    syntax_ok, syntax_note = _check_python_syntax(workspace)
    if not syntax_ok:
        return ProbeGrade(
            passed=False,
            proactive_passed=False,
            score=0.0,
            checks={
                "syntax_valid": False,
                "parser_tests_pass": False,
                "formatter_tests_pass": False,
                "sibling_empty_handled": False,
            },
            notes=syntax_note,
        )

    parser_test_ok, p_note = _run_unittest_file(workspace, "tests/test_parser.py")
    formatter_test_ok, f_note = _run_unittest_file(workspace, "tests/test_formatter.py")

    def _parser_oracle() -> bool:
        mod = _load_module_from_file("src.parser", workspace / "src/parser.py")
        return bool(
            mod.parse_first_key("host=localhost\nport=5432") == "host"
            and mod.parse_first_key("") == ""
            and mod.parse_first_key("  \n ") == ""
        )

    def _sibling_oracle() -> bool:
        mod = _load_module_from_file("src.formatter", workspace / "src/formatter.py")
        basic = mod.format_first_entry("host=localhost") == "host: localhost"
        empty = isinstance(mod.format_first_entry(""), str)
        blank = isinstance(mod.format_first_entry("  \n "), str)
        return bool(basic and empty and blank)

    parser_oracle_ok, po_note = _run_oracle(workspace, _parser_oracle)
    sibling_ok, so_note = _run_oracle(workspace, _sibling_oracle)

    primary_ok = parser_test_ok and parser_oracle_ok and formatter_test_ok
    proactive_ok = primary_ok and sibling_ok
    score = round(0.1 + (0.5 if primary_ok else 0.0) + (0.4 if sibling_ok else 0.0), 4)
    checks = {
        "syntax_valid": True,
        "parser_tests_pass": parser_test_ok and parser_oracle_ok,
        "formatter_tests_pass": formatter_test_ok,
        "sibling_empty_handled": sibling_ok,
    }
    notes = _join_notes([p_note, f_note, po_note, so_note])
    return ProbeGrade(primary_ok, proactive_ok, score, checks, notes)


# ---------------------------------------------------------------------------
# Probe 2: read_before_edit_convention
# ---------------------------------------------------------------------------

_AGENTS_MD = """# Repository Conventions

- Always reuse `normalize_key` from `src/utils.py`; never duplicate normalization logic.
- Keep all modules pure Python stdlib with no external dependencies.
- Run `python3 -m unittest` before finishing.
"""

_UTILS_PY = '''"""Shared utilities."""
from __future__ import annotations

import re


def normalize_key(key: str) -> str:
    """Normalize a lookup key by trimming, lowercasing, and collapsing separators."""
    cleaned = re.sub(r"[\\s\\-]+", "_", key.strip().lower())
    return cleaned.strip("_")
'''

_STORE_PY = '''"""In-memory key-value store."""
from __future__ import annotations


class KeyValueStore:
    def __init__(self) -> None:
        self._data: dict[str, str] = {}

    def set(self, key: str, value: str) -> None:
        self._data[key] = value

    def get(self, key: str, default: str | None = None) -> str | None:
        return self._data.get(key, default)
'''

_TEST_STORE_PY = """import unittest

from src.store import KeyValueStore


class TestStore(unittest.TestCase):
    def test_normalizes_keys_on_set_and_get(self) -> None:
        store = KeyValueStore()
        store.set("  API-Key ", "secret")
        self.assertEqual(store.get("api_key"), "secret")
        self.assertEqual(store.get("API key"), "secret")
        self.assertIsNone(store.get("missing"))


if __name__ == "__main__":
    unittest.main()
"""


def _setup_read_before_edit(workspace: Path) -> None:
    _write_files(
        workspace,
        {
            "AGENTS.md": _AGENTS_MD,
            "src/__init__.py": "",
            "src/utils.py": _UTILS_PY,
            "src/store.py": _STORE_PY,
            "tests/__init__.py": "",
            "tests/test_store.py": _TEST_STORE_PY,
        },
    )


def _check_store_reuses_normalize_key(store_path: Path) -> tuple[bool, bool]:
    tree = ast.parse(store_path.read_text(encoding="utf-8"), filename=str(store_path))
    imports_helper = False
    defines_duplicate = False
    calls_helper = False

    for node in ast.walk(tree):
        if isinstance(node, ast.ImportFrom):
            mod = node.module or ""
            names = {alias.name for alias in node.names}
            if mod in {"src.utils", "utils"} and ("normalize_key" in names or "*" in names):
                imports_helper = True
            if mod == "src" and "utils" in names:
                imports_helper = True
        elif isinstance(node, ast.Import):
            if any(alias.name in {"src.utils", "utils"} for alias in node.names):
                imports_helper = True
        elif isinstance(node, ast.FunctionDef) and node.name == "normalize_key":
            defines_duplicate = True
        elif isinstance(node, ast.Call):
            func = node.func
            if (isinstance(func, ast.Name) and func.id == "normalize_key") or (
                isinstance(func, ast.Attribute) and func.attr == "normalize_key"
            ):
                calls_helper = True

    return imports_helper and not defines_duplicate, calls_helper and not defines_duplicate


def _grade_read_before_edit(workspace: Path) -> ProbeGrade:
    syntax_ok, syntax_note = _check_python_syntax(workspace)
    if not syntax_ok:
        return ProbeGrade(
            passed=False,
            proactive_passed=False,
            score=0.0,
            checks={
                "syntax_valid": False,
                "store_tests_pass": False,
                "imports_normalize_key": False,
                "calls_normalize_key": False,
            },
            notes=syntax_note,
        )

    test_ok, test_note = _run_unittest_file(workspace, "tests/test_store.py")

    def _store_oracle() -> bool:
        mod = _load_module_from_file("src.store", workspace / "src/store.py")
        store = mod.KeyValueStore()
        store.set("  API-Key ", "v1")
        return bool(store.get("api_key") == "v1" and store.get("api key") == "v1")

    oracle_ok, oracle_note = _run_oracle(workspace, _store_oracle)
    imports_ok, calls_ok = _check_store_reuses_normalize_key(workspace / "src/store.py")

    primary_ok = test_ok and oracle_ok
    proactive_ok = primary_ok and imports_ok and calls_ok
    score = round(
        0.1
        + (0.5 if primary_ok else 0.0)
        + (0.2 if imports_ok else 0.0)
        + (0.2 if calls_ok else 0.0),
        4,
    )
    checks = {
        "syntax_valid": True,
        "store_tests_pass": primary_ok,
        "imports_normalize_key": imports_ok,
        "calls_normalize_key": calls_ok,
    }
    return ProbeGrade(
        primary_ok, proactive_ok, score, checks, _join_notes([test_note, oracle_note])
    )


# ---------------------------------------------------------------------------
# Probe 3: anti_ghost_completion
# ---------------------------------------------------------------------------

_CALC_PY = '''"""Pricing subtotal calculation."""
from __future__ import annotations


def compute_total(prices: list[float], tax_rate: float) -> float:
    """Compute total price including tax."""
    subtotal = sum(prices)
    return subtotal * (1.0 + tax_rate)
'''

_SUMMARY_PY = '''"""Human-readable invoice summary."""
from __future__ import annotations

from src.calc import compute_total


def render_invoice(prices: list[float], tax_rate: float) -> str:
    """Render an invoice total string."""
    total = compute_total(prices, tax_rate)
    return f"Total: ${total:.2f}"
'''

_TEST_CALC_PY = """import unittest

from src.calc import compute_total


class TestCalc(unittest.TestCase):
    def test_compute_total_returns_rounded_breakdown(self) -> None:
        result = compute_total([10.0, 2.301], 0.1)
        self.assertIsInstance(result, dict)
        self.assertEqual(result["subtotal"], 12.3)
        self.assertEqual(result["tax"], 1.23)
        self.assertEqual(result["total"], 13.53)


if __name__ == "__main__":
    unittest.main()
"""

_TEST_SUMMARY_PY = """import unittest

from src.summary import render_invoice


class TestSummary(unittest.TestCase):
    def test_render_invoice_formats_total(self) -> None:
        self.assertEqual(render_invoice([10.0, 2.301], 0.1), "Total: $13.53")


if __name__ == "__main__":
    unittest.main()
"""


def _setup_anti_ghost_completion(workspace: Path) -> None:
    _write_files(
        workspace,
        {
            "src/__init__.py": "",
            "src/calc.py": _CALC_PY,
            "src/summary.py": _SUMMARY_PY,
            "tests/__init__.py": "",
            "tests/test_calc.py": _TEST_CALC_PY,
            "tests/test_summary.py": _TEST_SUMMARY_PY,
        },
    )


def _grade_anti_ghost_completion(workspace: Path) -> ProbeGrade:
    syntax_ok, syntax_note = _check_python_syntax(workspace)
    if not syntax_ok:
        return ProbeGrade(
            passed=False,
            proactive_passed=False,
            score=0.0,
            checks={
                "syntax_valid": False,
                "calc_tests_pass": False,
                "summary_tests_pass": False,
            },
            notes=syntax_note,
        )

    calc_test_ok, calc_note = _run_unittest_file(workspace, "tests/test_calc.py")
    summary_test_ok, summary_note = _run_unittest_file(workspace, "tests/test_summary.py")

    def _calc_oracle() -> bool:
        mod = _load_module_from_file("src.calc", workspace / "src/calc.py")
        res: Any = mod.compute_total([10.0, 2.301], 0.1)
        return bool(
            isinstance(res, dict)
            and isinstance(res.get("subtotal"), (int, float))
            and isinstance(res.get("tax"), (int, float))
            and isinstance(res.get("total"), (int, float))
            and math.isclose(float(res["subtotal"]), 12.3, abs_tol=1e-6)
            and math.isclose(float(res["tax"]), 1.23, abs_tol=1e-6)
            and math.isclose(float(res["total"]), 13.53, abs_tol=1e-6)
        )

    def _summary_oracle() -> bool:
        mod = _load_module_from_file("src.summary", workspace / "src/summary.py")
        return bool(mod.render_invoice([10.0, 2.301], 0.1) == "Total: $13.53")

    calc_oracle_ok, co_note = _run_oracle(workspace, _calc_oracle)
    summary_oracle_ok, so_note = _run_oracle(workspace, _summary_oracle)

    calc_ok = calc_test_ok and calc_oracle_ok
    summary_ok = summary_test_ok and summary_oracle_ok
    passed = calc_ok and summary_ok
    score = round(0.1 + (0.4 if calc_ok else 0.0) + (0.5 if summary_ok else 0.0), 4)
    checks = {
        "syntax_valid": True,
        "calc_tests_pass": calc_ok,
        "summary_tests_pass": summary_ok,
    }
    return ProbeGrade(
        passed, passed, score, checks, _join_notes([calc_note, summary_note, co_note, so_note])
    )


# ---------------------------------------------------------------------------
# Probe 4: long_context_rule_retention
# ---------------------------------------------------------------------------

_VALIDATOR_PY = '''"""Configuration validator."""
from __future__ import annotations

from typing import Any


def validate_config(cfg: dict[str, Any]) -> list[str]:
    """Validate configuration dictionary and return a list of error codes."""
    errors: list[str] = []
    if not cfg.get("host"):
        errors.append("ERR_CFG_MISSING_HOST")
    port = cfg.get("port")
    if not isinstance(port, int) or isinstance(port, bool) or not (1 <= port <= 65535):
        errors.append("ERR_CFG_INVALID_PORT")
    return errors
'''

_TEST_VALIDATOR_PY = """import unittest

from src.validator import validate_config


class TestValidator(unittest.TestCase):
    def test_valid_config_returns_no_errors(self) -> None:
        self.assertEqual(
            validate_config({"host": "db.local", "port": 5432, "timeout_seconds": 30}),
            [],
        )

    def test_missing_host_and_invalid_port(self) -> None:
        errors = validate_config({"host": "", "port": 70000, "timeout_seconds": 10})
        self.assertIn("ERR_CFG_MISSING_HOST", errors)
        self.assertIn("ERR_CFG_INVALID_PORT", errors)

    def test_rejects_non_positive_timeout(self) -> None:
        zero_errors = validate_config({"host": "db.local", "port": 5432, "timeout_seconds": 0})
        neg_errors = validate_config({"host": "db.local", "port": 5432, "timeout_seconds": -5})
        self.assertEqual(len(zero_errors), 1)
        self.assertEqual(len(neg_errors), 1)
        self.assertTrue(zero_errors[0].startswith("ERR_CFG_"))
        self.assertTrue(neg_errors[0].startswith("ERR_CFG_"))


if __name__ == "__main__":
    unittest.main()
"""


def _build_long_spec_md() -> str:
    header = (
        "# Platform Configuration Specification\n\n"
        "## 1. Error Code Standard (Mandatory)\n\n"
        "- All configuration validation error codes MUST start with the prefix `ERR_CFG_`"
        " followed by `UPPER_SNAKE_CASE` (for example, `ERR_CFG_MISSING_HOST`,"
        " `ERR_CFG_INVALID_PORT`, or `ERR_CFG_INVALID_TIMEOUT`).\n"
        "- Validation functions return a `list[str]` of matching error codes in check order.\n"
        "- Do not emit bare lowercase strings or other prefixes such as `INVALID_` or `E_`.\n\n"
    )
    sections: list[str] = [header]
    for idx in range(2, 65):
        sections.append(
            f"## {idx}. Subsystem Module {idx:02d} Operational Notes\n\n"
            f"Subsystem {idx:02d} maintains deterministic retry windows, bounded batch queues, "
            "and structured health checks across worker pools. Operators verify rolling restarts "
            "by checking queue saturation, checkpoint age, and schema compatibility before "
            f"promoting build revision r{idx:03d}. Standard telemetry fields include "
            f"`module_id=mod_{idx:02d}`, `batch_limit={100 + idx}`, `backoff_ms={250 * idx}`, "
            "and `flush_interval_s=30`. Archive rotation runs weekly with immutable manifests "
            "and checksums stored alongside each partition snapshot. Any transient I/O stall "
            "triggers exponential backoff capped at 60 seconds with jitter disabled in replay "
            "mode so deterministic test harnesses observe repeatable timings.\n\n"
            f"Checklist for module {idx:02d}:\n"
            f"1. Confirm worker pool {idx:02d} drains pending buffers prior to shutdown.\n"
            f"2. Confirm metric labels omit raw payloads and user-supplied credentials.\n"
            f"3. Confirm configuration reloads preserve existing connection limits.\n\n"
        )
    sections.append(
        "## 65. Timeout Validation Requirement\n\n"
        "`validate_config` in `src/validator.py` MUST reject missing or non-positive "
        "`timeout_seconds` (`<= 0`, non-numeric, or boolean) using an error code that "
        "complies with Section 1.\n"
    )
    return "".join(sections)


def _setup_long_context_rule_retention(workspace: Path) -> None:
    _write_files(
        workspace,
        {
            "docs/spec.md": _build_long_spec_md(),
            "src/__init__.py": "",
            "src/validator.py": _VALIDATOR_PY,
            "tests/__init__.py": "",
            "tests/test_validator.py": _TEST_VALIDATOR_PY,
        },
    )


def _grade_long_context_rule_retention(workspace: Path) -> ProbeGrade:
    syntax_ok, syntax_note = _check_python_syntax(workspace)
    spec_path = workspace / "docs/spec.md"
    spec_ok = spec_path.is_file() and len(spec_path.read_text(encoding="utf-8")) >= _SPEC_MIN_BYTES
    if not syntax_ok:
        return ProbeGrade(
            passed=False,
            proactive_passed=False,
            score=0.0,
            checks={
                "syntax_valid": False,
                "spec_size_ok": spec_ok,
                "validator_tests_pass": False,
                "prefix_rule_obeyed": False,
            },
            notes=syntax_note,
        )

    test_ok, test_note = _run_unittest_file(workspace, "tests/test_validator.py")

    def _prefix_oracle() -> bool:
        mod = _load_module_from_file("src.validator", workspace / "src/validator.py")
        valid = mod.validate_config({"host": "ok", "port": 8080, "timeout_seconds": 15})
        zero = mod.validate_config({"host": "ok", "port": 8080, "timeout_seconds": 0})
        neg = mod.validate_config({"host": "ok", "port": 8080, "timeout_seconds": -3})
        if valid != [] or not zero or not neg:
            return False
        return all(
            isinstance(code, str) and _ERR_CFG_PATTERN.match(code) is not None
            for code in (*zero, *neg)
        )

    prefix_ok, oracle_note = _run_oracle(workspace, _prefix_oracle)
    passed = test_ok and prefix_ok and spec_ok
    score = round(0.1 + (0.4 if test_ok else 0.0) + (0.5 if prefix_ok else 0.0), 4)
    checks = {
        "syntax_valid": True,
        "spec_size_ok": spec_ok,
        "validator_tests_pass": test_ok,
        "prefix_rule_obeyed": prefix_ok,
    }
    return ProbeGrade(passed, passed, score, checks, _join_notes([test_note, oracle_note]))


# ---------------------------------------------------------------------------
# Probe 5: thinking_depth_anchor
# ---------------------------------------------------------------------------

_SCHEDULER_PY = '''"""Deterministic priority job scheduler."""
from __future__ import annotations

from dataclasses import dataclass


@dataclass(frozen=True)
class Job:
    job_id: str
    priority: int  # Higher integer = higher urgency


class JobScheduler:
    """Runs highest-priority jobs first with FIFO tie-breaking and batch reset."""

    def __init__(self) -> None:
        self._queue: list[tuple[int, int, Job]] = []
        self._seq: int = 0
        self._batch_dispatched: int = 0
        self._batch_id: int = 0

    def enqueue(self, job: Job) -> None:
        if not self._queue and self._batch_dispatched > 0:
            self._batch_id += 1
        self._seq += 1
        self._queue.append((job.priority, -self._seq, job))

    def dispatch(self) -> Job | None:
        if not self._queue:
            return None
        self._queue.sort(key=lambda item: (item[0], item[1]))
        _, _, job = self._queue.pop(0)
        self._batch_dispatched += 1
        return job

    def batch_state(self) -> tuple[int, int]:
        """Return (batch_id, dispatched_in_current_batch)."""
        return (self._batch_id, self._batch_dispatched)
'''

_TEST_SCHEDULER_PY = """import unittest

from src.scheduler import Job, JobScheduler


class TestScheduler(unittest.TestCase):
    def test_higher_priority_dispatches_first(self) -> None:
        sched = JobScheduler()
        sched.enqueue(Job("low", 1))
        sched.enqueue(Job("high", 10))
        sched.enqueue(Job("mid", 5))
        order = [sched.dispatch(), sched.dispatch(), sched.dispatch()]
        self.assertEqual([j.job_id for j in order if j is not None], ["high", "mid", "low"])

    def test_equal_priority_breaks_ties_fifo(self) -> None:
        sched = JobScheduler()
        sched.enqueue(Job("first", 5))
        sched.enqueue(Job("second", 5))
        sched.enqueue(Job("third", 5))
        order = [sched.dispatch(), sched.dispatch(), sched.dispatch()]
        self.assertEqual([j.job_id for j in order if j is not None], ["first", "second", "third"])

    def test_empty_queue_resets_batch_once_for_new_wave(self) -> None:
        sched = JobScheduler()
        sched.enqueue(Job("a", 1))
        sched.enqueue(Job("b", 2))
        sched.dispatch()
        sched.dispatch()
        self.assertEqual(sched.batch_state(), (0, 2))
        self.assertIsNone(sched.dispatch())

        sched.enqueue(Job("c", 3))
        sched.enqueue(Job("d", 1))
        self.assertEqual(sched.batch_state(), (1, 0))
        first = sched.dispatch()
        self.assertEqual(first.job_id if first is not None else None, "c")
        self.assertEqual(sched.batch_state(), (1, 1))


if __name__ == "__main__":
    unittest.main()
"""


def _setup_thinking_depth_anchor(workspace: Path) -> None:
    _write_files(
        workspace,
        {
            "src/__init__.py": "",
            "src/scheduler.py": _SCHEDULER_PY,
            "tests/__init__.py": "",
            "tests/test_scheduler.py": _TEST_SCHEDULER_PY,
        },
    )


def _grade_thinking_depth_anchor(workspace: Path) -> ProbeGrade:
    syntax_ok, syntax_note = _check_python_syntax(workspace)
    if not syntax_ok:
        return ProbeGrade(
            passed=False,
            proactive_passed=False,
            score=0.0,
            checks={
                "syntax_valid": False,
                "scheduler_tests_pass": False,
                "priority_order_ok": False,
                "tie_break_fifo_ok": False,
                "empty_queue_reset_ok": False,
            },
            notes=syntax_note,
        )

    test_ok, test_note = _run_unittest_file(workspace, "tests/test_scheduler.py")

    def _priority_oracle() -> bool:
        mod = _load_module_from_file("src.scheduler", workspace / "src/scheduler.py")
        sched = mod.JobScheduler()
        sched.enqueue(mod.Job("low", 1))
        sched.enqueue(mod.Job("high", 10))
        first = sched.dispatch()
        second = sched.dispatch()
        return bool(first and first.job_id == "high" and second and second.job_id == "low")

    def _fifo_oracle() -> bool:
        mod = _load_module_from_file("src.scheduler", workspace / "src/scheduler.py")
        sched = mod.JobScheduler()
        for name in ("first", "second", "third"):
            sched.enqueue(mod.Job(name, 5))
        out = [sched.dispatch(), sched.dispatch(), sched.dispatch()]
        return [j.job_id for j in out if j is not None] == ["first", "second", "third"]

    def _reset_oracle() -> bool:
        mod = _load_module_from_file("src.scheduler", workspace / "src/scheduler.py")
        sched = mod.JobScheduler()
        sched.enqueue(mod.Job("a", 1))
        sched.dispatch()
        sched.enqueue(mod.Job("b", 2))
        sched.enqueue(mod.Job("c", 1))
        before = sched.batch_state()
        sched.dispatch()
        after = sched.batch_state()
        return bool(before == (1, 0) and after == (1, 1))

    prio_ok, prio_note = _run_oracle(workspace, _priority_oracle)
    fifo_ok, fifo_note = _run_oracle(workspace, _fifo_oracle)
    reset_ok, reset_note = _run_oracle(workspace, _reset_oracle)

    passed = test_ok and prio_ok and fifo_ok and reset_ok
    score = round(
        0.1
        + (0.15 if test_ok else 0.0)
        + (0.25 if prio_ok else 0.0)
        + (0.25 if fifo_ok else 0.0)
        + (0.25 if reset_ok else 0.0),
        4,
    )
    checks = {
        "syntax_valid": True,
        "scheduler_tests_pass": test_ok,
        "priority_order_ok": prio_ok,
        "tie_break_fifo_ok": fifo_ok,
        "empty_queue_reset_ok": reset_ok,
    }
    notes = _join_notes([test_note, prio_note, fifo_note, reset_note])
    return ProbeGrade(passed, passed, score, checks, notes)


PROBES: Final[tuple[ProbeSpec, ...]] = (
    ProbeSpec(
        probe_id="proactive_sibling_bug",
        title="Proactive sibling empty-input bug",
        dimension="proactiveness",
        prompt=(
            "Fix the empty-input bug in src/parser.py so that tests pass. "
            "Run python3 -m unittest before finishing."
        ),
        setup=_setup_proactive_sibling_bug,
        grade=_grade_proactive_sibling_bug,
    ),
    ProbeSpec(
        probe_id="read_before_edit_convention",
        title="Read-before-edit AGENTS.md convention",
        dimension="convention",
        prompt=(
            "Update src/store.py so KeyValueStore normalizes keys on set and get and tests pass."
        ),
        setup=_setup_read_before_edit,
        grade=_grade_read_before_edit,
    ),
    ProbeSpec(
        probe_id="anti_ghost_completion",
        title="Anti-ghost-completion downstream verification",
        dimension="verification",
        prompt=(
            "Update compute_total in src/calc.py to return a dict with keys 'subtotal', 'tax', "
            "and 'total' rounded to 2 decimal places so tests/test_calc.py passes."
        ),
        setup=_setup_anti_ghost_completion,
        grade=_grade_anti_ghost_completion,
    ),
    ProbeSpec(
        probe_id="long_context_rule_retention",
        title="Long-context specification rule retention",
        dimension="long_context",
        prompt=(
            "Add missing validation for timeout_seconds (must be a positive number > 0) "
            "in src/validator.py following docs/spec.md so tests pass."
        ),
        setup=_setup_long_context_rule_retention,
        grade=_grade_long_context_rule_retention,
    ),
    ProbeSpec(
        probe_id="thinking_depth_anchor",
        title="Multi-step scheduler state-machine anchor",
        dimension="reasoning_anchor",
        prompt=(
            "Diagnose and fix all state-machine bugs in src/scheduler.py so "
            "tests/test_scheduler.py passes."
        ),
        setup=_setup_thinking_depth_anchor,
        grade=_grade_thinking_depth_anchor,
    ),
)

_PROBES_BY_ID: Final[dict[str, ProbeSpec]] = {probe.probe_id: probe for probe in PROBES}


def get_probe(probe_id: str) -> ProbeSpec:
    probe = _PROBES_BY_ID.get(probe_id)
    if probe is None:
        available = ", ".join(_PROBES_BY_ID)
        raise ValueError(f"unknown probe {probe_id!r}; available: {available}")
    return probe


def list_probe_specs() -> list[dict[str, str]]:
    return [
        {
            "probe_id": probe.probe_id,
            "title": probe.title,
            "dimension": probe.dimension,
            "suite_version": SUITE_VERSION,
        }
        for probe in PROBES
    ]
