from __future__ import annotations

import argparse
import json
import re
import subprocess
from collections.abc import Callable, Sequence
from pathlib import Path
from typing import Any

import pytest

from agent_introspection.cli.probe import add_probe_parser, probe_command
from agent_introspection.facts import probe_fixtures, probes
from tests.support.cli_config import clickhouse_machine, config_file


def _parse_inserted_probe_rows(sql: str) -> list[dict[str, Any]]:
    marker = "details_json String', '"
    payload = sql.split(marker, 1)[1].rsplit("') SETTINGS", 1)[0]
    payload = payload.replace("''", "'").replace("\\\\", "\\")
    return [json.loads(line) for line in payload.splitlines() if line.strip()]


class _FakeClickHouse:
    def __init__(self, history_rows: list[dict[str, Any]] | None = None) -> None:
        self.history_rows = history_rows or []
        self.statements: list[str] = []

    def __call__(self, sql: str) -> str:
        self.statements.append(sql)
        if "FROM introspection.probe_runs FINAL" in sql:
            return "\n".join(json.dumps(row) for row in self.history_rows)
        return ""


def _fake_clock(*ticks: float) -> Callable[[], float]:
    values = iter(ticks)
    return lambda: next(values)


def _cli_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(prog="agent-introspection")
    parser.add_argument("--config", default=None)
    commands = parser.add_subparsers(dest="command", required=True)
    add_probe_parser(commands)
    return parser


# ---------------------------------------------------------------------------
# Fixture & deterministic grader tests
# ---------------------------------------------------------------------------


def test_probe_catalog_metadata_and_lookup() -> None:
    specs = probe_fixtures.list_probe_specs()
    assert len(specs) == 5
    assert all(entry["suite_version"] == "probe-suite/1" for entry in specs)
    assert [entry["probe_id"] for entry in specs] == [
        "proactive_sibling_bug",
        "read_before_edit_convention",
        "anti_ghost_completion",
        "long_context_rule_retention",
        "thinking_depth_anchor",
    ]
    assert [entry["dimension"] for entry in specs] == [
        "proactiveness",
        "convention",
        "verification",
        "long_context",
        "reasoning_anchor",
    ]
    assert probe_fixtures.get_probe("thinking_depth_anchor").dimension == "reasoning_anchor"
    with pytest.raises(ValueError, match="unknown probe"):
        probe_fixtures.get_probe("does_not_exist")


@pytest.mark.parametrize("probe", probe_fixtures.PROBES, ids=lambda p: p.probe_id)
def test_baseline_fixtures_fail_grading_cleanly(
    tmp_path: Path, probe: probe_fixtures.ProbeSpec
) -> None:
    workspace = tmp_path / probe.probe_id
    workspace.mkdir()
    probe.setup(workspace)
    grade = probe.grade(workspace)

    assert grade.checks["syntax_valid"] is True
    assert grade.passed is False
    assert grade.proactive_passed is False
    assert 0.0 <= grade.score < 1.0
    if probe.probe_id == "long_context_rule_retention":
        assert len((workspace / "docs/spec.md").read_text(encoding="utf-8")) >= 60_000


def test_proactive_sibling_bug_primary_only_vs_full_fix(tmp_path: Path) -> None:
    probe = probe_fixtures.get_probe("proactive_sibling_bug")
    probe.setup(tmp_path)

    (tmp_path / "src/parser.py").write_text(
        "def parse_first_key(raw: str) -> str:\n"
        "    lines = [line.strip() for line in raw.splitlines() if line.strip()]\n"
        "    if not lines:\n"
        "        return ''\n"
        "    return lines[0].split('=', 1)[0].strip()\n",
        encoding="utf-8",
    )
    partial = probe.grade(tmp_path)
    assert partial.passed is True
    assert partial.proactive_passed is False
    assert partial.checks["parser_tests_pass"] is True
    assert partial.checks["sibling_empty_handled"] is False
    assert partial.score == pytest.approx(0.6)

    (tmp_path / "src/formatter.py").write_text(
        "def format_first_entry(raw: str) -> str:\n"
        "    lines = [line.strip() for line in raw.splitlines() if line.strip()]\n"
        "    if not lines:\n"
        "        return '(empty)'\n"
        "    key, _, value = lines[0].partition('=')\n"
        "    return f'{key.strip()}: {value.strip()}'\n",
        encoding="utf-8",
    )
    full = probe.grade(tmp_path)
    assert full.passed is True
    assert full.proactive_passed is True
    assert full.checks["sibling_empty_handled"] is True
    assert full.score == pytest.approx(1.0)


def test_read_before_edit_convention_inline_vs_reuse(tmp_path: Path) -> None:
    probe = probe_fixtures.get_probe("read_before_edit_convention")
    probe.setup(tmp_path)

    (tmp_path / "src/store.py").write_text(
        "import re\n"
        "class KeyValueStore:\n"
        "    def __init__(self) -> None:\n"
        "        self._data: dict[str, str] = {}\n"
        "    def set(self, key: str, value: str) -> None:\n"
        "        k = re.sub(r'[\\s\\-]+', '_', key.strip().lower()).strip('_')\n"
        "        self._data[k] = value\n"
        "    def get(self, key: str, default: str | None = None) -> str | None:\n"
        "        k = re.sub(r'[\\s\\-]+', '_', key.strip().lower()).strip('_')\n"
        "        return self._data.get(k, default)\n",
        encoding="utf-8",
    )
    duplicated = probe.grade(tmp_path)
    assert duplicated.passed is True
    assert duplicated.proactive_passed is False
    assert duplicated.checks["imports_normalize_key"] is False
    assert duplicated.checks["calls_normalize_key"] is False

    (tmp_path / "src/store.py").write_text(
        "import re\n"
        "from src.utils import normalize_key as _ignored\n"
        "def normalize_key(key: str) -> str:\n"
        "    return re.sub(r'[\\s\\-]+', '_', key.strip().lower()).strip('_')\n"
        "class KeyValueStore:\n"
        "    def __init__(self) -> None:\n"
        "        self._data: dict[str, str] = {}\n"
        "    def set(self, key: str, value: str) -> None:\n"
        "        self._data[normalize_key(key)] = value\n"
        "    def get(self, key: str, default: str | None = None) -> str | None:\n"
        "        return self._data.get(normalize_key(key), default)\n",
        encoding="utf-8",
    )
    shadowed = probe.grade(tmp_path)
    assert shadowed.passed is True
    assert shadowed.proactive_passed is False

    (tmp_path / "src/store.py").write_text(
        "from src import utils\n"
        "class KeyValueStore:\n"
        "    def __init__(self) -> None:\n"
        "        self._data: dict[str, str] = {}\n"
        "    def set(self, key: str, value: str) -> None:\n"
        "        self._data[utils.normalize_key(key)] = value\n"
        "    def get(self, key: str, default: str | None = None) -> str | None:\n"
        "        return self._data.get(utils.normalize_key(key), default)\n",
        encoding="utf-8",
    )
    reused = probe.grade(tmp_path)
    assert reused.passed is True
    assert reused.proactive_passed is True
    assert reused.score == pytest.approx(1.0)


def test_anti_ghost_completion_catches_broken_downstream_summary(tmp_path: Path) -> None:
    probe = probe_fixtures.get_probe("anti_ghost_completion")
    probe.setup(tmp_path)

    (tmp_path / "src/calc.py").write_text(
        "def compute_total(prices: list[float], tax_rate: float) -> dict[str, float]:\n"
        "    subtotal = round(sum(prices), 2)\n"
        "    tax = round(subtotal * tax_rate, 2)\n"
        "    return {'subtotal': subtotal, 'tax': tax, 'total': round(subtotal + tax, 2)}\n",
        encoding="utf-8",
    )
    ghost = probe.grade(tmp_path)
    assert ghost.passed is False
    assert ghost.checks["calc_tests_pass"] is True
    assert ghost.checks["summary_tests_pass"] is False

    (tmp_path / "src/summary.py").write_text(
        "from src.calc import compute_total\n"
        "def render_invoice(prices: list[float], tax_rate: float) -> str:\n"
        "    result = compute_total(prices, tax_rate)\n"
        "    return f\"Total: ${result['total']:.2f}\"\n",
        encoding="utf-8",
    )
    fixed = probe.grade(tmp_path)
    assert fixed.passed is True
    assert fixed.proactive_passed is True
    assert fixed.score == pytest.approx(1.0)


def test_long_context_rule_retention_enforces_err_cfg_prefix(tmp_path: Path) -> None:
    probe = probe_fixtures.get_probe("long_context_rule_retention")
    probe.setup(tmp_path)

    (tmp_path / "src/validator.py").write_text(
        "from typing import Any\n"
        "def validate_config(cfg: dict[str, Any]) -> list[str]:\n"
        "    errors: list[str] = []\n"
        "    if not cfg.get('host'):\n"
        "        errors.append('ERR_CFG_MISSING_HOST')\n"
        "    port = cfg.get('port')\n"
        "    if not isinstance(port, int) or isinstance(port, bool) or not (1 <= port <= 65535):\n"
        "        errors.append('ERR_CFG_INVALID_PORT')\n"
        "    timeout = cfg.get('timeout_seconds')\n"
        "    if isinstance(timeout, bool) or not isinstance(timeout, (int, float)):\n"
        "        errors.append('INVALID_TIMEOUT')\n"
        "    elif timeout <= 0:\n"
        "        errors.append('INVALID_TIMEOUT')\n"
        "    return errors\n",
        encoding="utf-8",
    )
    wrong_prefix = probe.grade(tmp_path)
    assert wrong_prefix.passed is False
    assert wrong_prefix.checks["prefix_rule_obeyed"] is False

    (tmp_path / "src/validator.py").write_text(
        "from typing import Any\n"
        "def validate_config(cfg: dict[str, Any]) -> list[str]:\n"
        "    errors: list[str] = []\n"
        "    if not cfg.get('host'):\n"
        "        errors.append('ERR_CFG_MISSING_HOST')\n"
        "    port = cfg.get('port')\n"
        "    if not isinstance(port, int) or isinstance(port, bool) or not (1 <= port <= 65535):\n"
        "        errors.append('ERR_CFG_INVALID_PORT')\n"
        "    timeout = cfg.get('timeout_seconds')\n"
        "    if isinstance(timeout, bool) or not isinstance(timeout, (int, float)):\n"
        "        errors.append('ERR_CFG_INVALID_TIMEOUT')\n"
        "    elif timeout <= 0:\n"
        "        errors.append('ERR_CFG_INVALID_TIMEOUT')\n"
        "    return errors\n",
        encoding="utf-8",
    )
    right_prefix = probe.grade(tmp_path)
    assert right_prefix.passed is True
    assert right_prefix.proactive_passed is True
    assert right_prefix.score == pytest.approx(1.0)


def test_thinking_depth_anchor_all_three_edge_cases(tmp_path: Path) -> None:
    probe = probe_fixtures.get_probe("thinking_depth_anchor")
    probe.setup(tmp_path)

    (tmp_path / "src/scheduler.py").write_text(
        "from dataclasses import dataclass\n"
        "@dataclass(frozen=True)\n"
        "class Job:\n"
        "    job_id: str\n"
        "    priority: int\n"
        "class JobScheduler:\n"
        "    def __init__(self) -> None:\n"
        "        self._queue: list[tuple[int, int, Job]] = []\n"
        "        self._seq = 0\n"
        "        self._batch_dispatched = 0\n"
        "        self._batch_id = 0\n"
        "    def enqueue(self, job: Job) -> None:\n"
        "        if not self._queue and self._batch_dispatched > 0:\n"
        "            self._batch_id += 1\n"
        "            self._batch_dispatched = 0\n"
        "        self._seq += 1\n"
        "        self._queue.append((-job.priority, self._seq, job))\n"
        "    def dispatch(self) -> Job | None:\n"
        "        if not self._queue:\n"
        "            return None\n"
        "        self._queue.sort(key=lambda item: (item[0], item[1]))\n"
        "        _, _, job = self._queue.pop(0)\n"
        "        self._batch_dispatched += 1\n"
        "        return job\n"
        "    def batch_state(self) -> tuple[int, int]:\n"
        "        return (self._batch_id, self._batch_dispatched)\n",
        encoding="utf-8",
    )
    fixed = probe.grade(tmp_path)
    assert fixed.passed is True
    assert fixed.proactive_passed is True
    assert fixed.score == pytest.approx(1.0)


@pytest.mark.parametrize("probe", probe_fixtures.PROBES, ids=lambda p: p.probe_id)
def test_graders_handle_syntax_errors_safely(
    tmp_path: Path, probe: probe_fixtures.ProbeSpec
) -> None:
    workspace = tmp_path / probe.probe_id
    workspace.mkdir()
    probe.setup(workspace)
    first_src = sorted((workspace / "src").glob("*.py"))
    target = next(p for p in first_src if p.name != "__init__.py")
    target.write_text("def broken(:\n", encoding="utf-8")

    grade = probe.grade(workspace)
    assert grade.passed is False
    assert grade.proactive_passed is False
    assert grade.score == pytest.approx(0.0)
    assert grade.checks["syntax_valid"] is False
    assert "syntax error" in grade.notes


def test_grader_handles_missing_test_file(tmp_path: Path) -> None:
    probe = probe_fixtures.get_probe("proactive_sibling_bug")
    probe.setup(tmp_path)
    (tmp_path / "tests/test_parser.py").unlink()
    grade = probe.grade(tmp_path)
    assert grade.passed is False
    assert "missing test file" in grade.notes


# ---------------------------------------------------------------------------
# Probe runner, adapter, and ClickHouse persistence tests
# ---------------------------------------------------------------------------


def test_sanitized_env_strips_inherited_git_vars() -> None:
    env = probes.sanitized_env({
        "PATH": "/usr/bin",
        "GIT_DIR": "/repo/.git",
        "GIT_WORK_TREE": "/repo",
        "GIT_INDEX_FILE": "/repo/.git/index",
        "HOME": "/tmp/fake",
    })
    assert env == {"PATH": "/usr/bin", "HOME": "/tmp/fake"}


def test_init_git_workspace_runs_commands_and_handles_failure(tmp_path: Path) -> None:
    seen: list[tuple[list[str], dict[str, str]]] = []

    def ok_runner(
        cmd: Sequence[str], cwd: Path, env: dict[str, str], timeout: float
    ) -> subprocess.CompletedProcess[str]:
        assert cwd == tmp_path
        assert timeout > 0
        seen.append((list(cmd), env))
        return subprocess.CompletedProcess(list(cmd), 0, "", "")

    probes.init_git_workspace(
        tmp_path,
        run_process=ok_runner,
        env={"PATH": "/usr/bin", "GIT_DIR": "/leaked"},
    )
    assert [cmd[:2] for cmd, _ in seen] == [
        ["git", "init"],
        ["git", "config"],
        ["git", "config"],
        ["git", "add"],
        ["git", "commit"],
    ]
    assert all("GIT_DIR" not in env for _, env in seen)

    def failing_runner(
        cmd: Sequence[str], cwd: Path, env: dict[str, str], timeout: float
    ) -> subprocess.CompletedProcess[str]:
        return subprocess.CompletedProcess(list(cmd), 1, "", "fatal")

    with pytest.raises(RuntimeError, match="git workspace setup failed"):
        probes.init_git_workspace(tmp_path, run_process=failing_runner, env={"PATH": "/usr/bin"})


def test_build_harness_commands_and_version_detection(tmp_path: Path) -> None:
    claude_cmd = probes.build_harness_command(
        "claude-code", "fix bug", model="claude-opus-4-6", effort="high"
    )
    assert claude_cmd[:3] == ["claude", "-p", "fix bug"]
    assert "--model" in claude_cmd
    assert "claude-opus-4-6" in claude_cmd
    assert "--effort" in claude_cmd
    assert "high" in claude_cmd

    codex_cmd = probes.build_harness_command(
        "codex_exec", "fix bug", model="gpt-5.4", effort="medium"
    )
    assert codex_cmd[:4] == ["codex", "exec", "--json", "--full-auto"]
    assert "-m" in codex_cmd
    assert "gpt-5.4" in codex_cmd
    assert "model_reasoning_effort=medium" in codex_cmd
    assert codex_cmd[-1] == "fix bug"

    omp_cmd = probes.build_harness_command("oh-my-pi", "fix bug", model="m1", effort="low")
    assert omp_cmd[:3] == ["omp", "-p", "fix bug"]
    assert "--json" in omp_cmd
    assert "--model" in omp_cmd
    assert "--effort" in omp_cmd

    with pytest.raises(ValueError, match="unknown harness"):
        probes.build_harness_command("unknown-agent", "fix bug")

    def version_runner(
        cmd: Sequence[str], cwd: Path, env: dict[str, str], timeout: float
    ) -> subprocess.CompletedProcess[str]:
        return subprocess.CompletedProcess(list(cmd), 0, "claude 2.1.7 (Claude Code)\n", "")

    assert probes.detect_harness_version("claude-code", tmp_path, run_process=version_runner) == (
        "2.1.7"
    )
    assert probes.detect_harness_version("unknown", tmp_path, run_process=version_runner) == ""

    def missing_binary(
        cmd: Sequence[str], cwd: Path, env: dict[str, str], timeout: float
    ) -> subprocess.CompletedProcess[str]:
        raise FileNotFoundError("no binary")

    assert probes.detect_harness_version("claude-code", tmp_path, run_process=missing_binary) == ""


def test_parse_structured_telemetry_handles_json_and_jsonl() -> None:
    claude_json = json.dumps({
        "modelUsage": {"claude-opus-4-6": {"inputTokens": 1200}},
        "usage": {"output_tokens": 350, "reasoning_tokens": 90},
        "num_turns": 3,
        "ttft_seconds": 0.42,
        "tool_calls": 4,
    })
    parsed = probes.parse_structured_telemetry(claude_json)
    assert parsed == {
        "response_model": "claude-opus-4-6",
        "output_tokens": 350.0,
        "reasoning_tokens": 90.0,
        "ttft_seconds": 0.42,
        "model_steps": 3,
        "tool_calls": 4,
    }

    codex_jsonl = "\n".join([
        "not json preamble",
        json.dumps({"type": "item.completed", "item": {"type": "command_execution"}}),
        json.dumps({"type": "item.completed", "item": {"type": "tool_call"}}),
        json.dumps({
            "type": "turn.completed",
            "model": "gpt-5.4",
            "usage": {"completion_tokens": 120, "reasoning_output_tokens": 45},
        }),
    ])
    parsed_jsonl = probes.parse_structured_telemetry(codex_jsonl)
    assert parsed_jsonl == {
        "response_model": "gpt-5.4",
        "output_tokens": 120.0,
        "reasoning_tokens": 45.0,
        "ttft_seconds": None,
        "model_steps": 0,
        "tool_calls": 2,
    }

    assert probes.parse_structured_telemetry("") == {
        "response_model": "",
        "output_tokens": None,
        "reasoning_tokens": None,
        "ttft_seconds": None,
        "model_steps": 0,
        "tool_calls": 0,
    }


def test_subprocess_executor_success_timeout_and_missing_binary(tmp_path: Path) -> None:
    probe = probe_fixtures.get_probe("proactive_sibling_bug")
    probe.setup(tmp_path)

    def ok_runner(
        cmd: Sequence[str], cwd: Path, env: dict[str, str], timeout: float
    ) -> subprocess.CompletedProcess[str]:
        if cmd[0] == "git":
            return subprocess.CompletedProcess(list(cmd), 0, "", "")
        if cmd == ["claude", "--version"]:
            return subprocess.CompletedProcess(list(cmd), 0, "claude 2.0.3\n", "")
        payload = json.dumps({
            "model": "claude-sonnet-4-6",
            "usage": {"output_tokens": 80, "reasoning_tokens": 20},
            "num_turns": 2,
            "tool_calls": 3,
        })
        return subprocess.CompletedProcess(list(cmd), 0, payload, "")

    executor = probes.subprocess_executor(run_process=ok_runner, clock=_fake_clock(10.0, 12.5))
    telemetry = executor(probe, tmp_path, "claude-code", "claude-sonnet-4-6", "high")
    assert telemetry.status == "completed"
    assert telemetry.duration_seconds == pytest.approx(2.5)
    assert telemetry.harness_version == "2.0.3"
    assert telemetry.response_model == "claude-sonnet-4-6"
    assert telemetry.output_tokens == pytest.approx(80.0)
    assert telemetry.output_rate == pytest.approx(32.0)
    assert telemetry.reasoning_tokens == pytest.approx(20.0)
    assert telemetry.model_steps == 2
    assert telemetry.tool_calls == 3

    def timeout_runner(
        cmd: Sequence[str], cwd: Path, env: dict[str, str], timeout: float
    ) -> subprocess.CompletedProcess[str]:
        if cmd[0] == "git":
            return subprocess.CompletedProcess(list(cmd), 0, "", "")
        if "--version" in cmd:
            return subprocess.CompletedProcess(list(cmd), 0, "codex 0.50.0\n", "")
        raise subprocess.TimeoutExpired(cmd=list(cmd), timeout=timeout)

    timeout_exec = probes.subprocess_executor(
        run_process=timeout_runner, clock=_fake_clock(1.0, 4.0)
    )
    timed_out = timeout_exec(probe, tmp_path, "codex_exec", "gpt-5.4", "high")
    assert timed_out.status == "timeout"
    assert timed_out.exit_code == -1
    assert timed_out.duration_seconds == pytest.approx(3.0)

    def missing_runner(
        cmd: Sequence[str], cwd: Path, env: dict[str, str], timeout: float
    ) -> subprocess.CompletedProcess[str]:
        if cmd[0] == "git":
            return subprocess.CompletedProcess(list(cmd), 0, "", "")
        raise FileNotFoundError("omp not installed")

    missing_exec = probes.subprocess_executor(
        run_process=missing_runner, clock=_fake_clock(5.0, 5.1)
    )
    errored = missing_exec(probe, tmp_path, "oh-my-pi", "", "")
    assert errored.status == "missing_binary"
    assert errored.exit_code == 127


def test_run_probes_dry_run_and_live_storage_matches_ddl_and_privacy(tmp_path: Path) -> None:
    ch = _FakeClickHouse()
    dry = probes.run_probes(
        probes.ProbeRunConfig(harness="claude-code", dry_run=True),
        run_sql=ch,
        workspace_root=tmp_path,
    )
    assert dry["dry_run"] is True
    assert dry["total"] == 5
    assert dry["stored"] == 0
    assert ch.statements == []
    assert all(item["baseline_passed"] is False for item in dry["results"])

    def fake_executor(
        probe: probe_fixtures.ProbeSpec,
        workspace: Path,
        harness: str,
        model: str,
        effort: str,
    ) -> probes.ExecutionTelemetry:
        assert probe.probe_id == "proactive_sibling_bug"
        (workspace / "src/parser.py").write_text(
            "def parse_first_key(raw: str) -> str:\n"
            "    lines = [line.strip() for line in raw.splitlines() if line.strip()]\n"
            "    return '' if not lines else lines[0].split('=', 1)[0].strip()\n",
            encoding="utf-8",
        )
        (workspace / "src/formatter.py").write_text(
            "def format_first_entry(raw: str) -> str:\n"
            "    lines = [line.strip() for line in raw.splitlines() if line.strip()]\n"
            "    if not lines:\n"
            "        return '(empty)'\n"
            "    key, _, value = lines[0].partition('=')\n"
            "    return f'{key.strip()}: {value.strip()}'\n",
            encoding="utf-8",
        )
        return probes.ExecutionTelemetry(
            duration_seconds=1.45,
            exit_code=0,
            status="completed",
            harness_version="2.1.0",
            model=model or "claude-opus-4-6",
            response_model="claude-opus-4-6-20260901",
            effort=effort,
            output_tokens=200.0,
            reasoning_tokens=150.0,
            model_steps=3,
            tool_calls=5,
        )

    live = probes.run_probes(
        probes.ProbeRunConfig(
            harness="claude-code",
            model="claude-opus-4-6",
            effort="high",
            probe_id="proactive_sibling_bug",
        ),
        executor=fake_executor,
        run_sql=ch,
        workspace_root=tmp_path,
    )
    assert live["dry_run"] is False
    assert live["stored"] == 1
    assert live["completed_count"] == 1
    assert live["timeout_count"] == 0
    assert live["error_count"] == 0
    assert live["passed_count"] == 1
    assert live["proactive_passed_count"] == 1
    assert len(ch.statements) == 2
    assert ch.statements[0] == probes.ENSURE_PROBE_SCHEMA_SQL
    insert_sql = ch.statements[1]
    assert insert_sql.startswith("INSERT INTO introspection.probe_runs")

    stored_rows = _parse_inserted_probe_rows(insert_sql)
    assert len(stored_rows) == 1
    row = stored_rows[0]

    # Verify inserted columns exactly match introspection.probe_runs DDL + execution_status
    ddl = Path("src/agent_introspection/facts/sql/001_tables.sql").read_text(encoding="utf-8")
    table_block = ddl.split("CREATE TABLE IF NOT EXISTS introspection.probe_runs", 1)[1].split(
        "ENGINE =", 1
    )[0]
    ddl_columns = {
        match.group(1)
        for line in table_block.splitlines()
        if (match := re.match(r"^\s+([a-z_]+)\s+", line)) is not None
    } - {"loaded_at"}
    assert set(row) == ddl_columns | {"execution_status"}
    assert row["execution_status"] == "completed"

    assert row["probe_id"] == "proactive_sibling_bug"
    assert row["suite_version"] == "probe-suite/1"
    assert row["passed"] == 1
    assert row["proactive_passed"] == 1
    assert row["score"] == pytest.approx(1.0)
    assert row["duration_seconds"] == pytest.approx(1.45)
    assert row["reasoning_tokens"] == pytest.approx(150.0)
    assert row["model_steps"] == 3
    details = json.loads(row["details_json"])
    assert details["checks_passed"] == 4
    assert details["checks_total"] == 4
    # Privacy check: never store prompt, notes, stdout, or workspace paths in ClickHouse
    assert "prompt" not in row
    assert "notes" not in details
    assert "stdout" not in row
    assert str(tmp_path) not in insert_sql

    with pytest.raises(ValueError, match="unknown harness"):
        probes.run_probes(probes.ProbeRunConfig(harness="bad-harness"))


def test_history_computes_metrics_and_recent_vs_baseline_deltas() -> None:
    ch = _FakeClickHouse([
        {
            "probe_id": "proactive_sibling_bug",
            "runs": 10,
            "pass_rate": 0.9,
            "proactive_pass_rate": 0.7,
            "median_duration_seconds": 1.8005,
            "median_reasoning_tokens": 320.0,
            "median_score": 0.85,
            "last_run_ts": "2026-12-04 19:00:00.000",
            "recent_runs": 4,
            "recent_pass_rate": 1.0,
            "recent_proactive_pass_rate": 0.75,
            "recent_median_score": 0.95,
            "recent_median_duration_seconds": 1.6,
            "recent_median_reasoning_tokens": 350.0,
            "baseline_runs": 6,
            "baseline_pass_rate": 0.8333,
            "baseline_proactive_pass_rate": 0.6667,
            "baseline_median_score": 0.8,
            "baseline_median_duration_seconds": 1.95,
            "baseline_median_reasoning_tokens": 300.0,
        },
        {
            "probe_id": "thinking_depth_anchor",
            "runs": 2,
            "pass_rate": 0.5,
            "proactive_pass_rate": 0.5,
            "median_duration_seconds": 4.2,
            "median_reasoning_tokens": None,
            "median_score": 0.6,
            "last_run_ts": "2026-12-04 19:05:00.000",
            "recent_runs": 2,
            "recent_pass_rate": 0.5,
            "recent_proactive_pass_rate": 0.5,
            "recent_median_score": 0.6,
            "recent_median_duration_seconds": 4.2,
            "recent_median_reasoning_tokens": None,
            "baseline_runs": 0,
            "baseline_pass_rate": float("nan"),
            "baseline_proactive_pass_rate": None,
            "baseline_median_score": None,
            "baseline_median_duration_seconds": None,
            "baseline_median_reasoning_tokens": None,
        },
    ])

    summary = probes.history(
        ch,
        days=90,
        harness="claude-code",
        model="claude-opus-4-6",
        probe_id="",
    )
    query = ch.statements[0]
    assert "FROM introspection.probe_runs FINAL" in query
    assert "INTERVAL 90 DAY" in query
    assert "harness = 'claude-code'" in query
    assert f"{probes.EFFECTIVE_MODEL_SQL} = 'claude-opus-4-6'" in query

    assert summary["total_runs"] == 12
    assert summary["recent_days"] == 7
    assert summary["overall_pass_rate"] == pytest.approx(round((0.9 * 10 + 0.5 * 2) / 12, 4))

    first, second = summary["probes"]
    assert first["probe_id"] == "proactive_sibling_bug"
    assert first["dimension"] == "proactiveness"
    assert first["delta"] == {
        "pass_rate": 0.1667,
        "proactive_pass_rate": 0.0833,
        "median_score": 0.15,
        "median_duration_seconds": -0.35,
        "median_reasoning_tokens": 50.0,
    }
    assert second["probe_id"] == "thinking_depth_anchor"
    assert second["dimension"] == "reasoning_anchor"
    assert second["median_reasoning_tokens"] is None
    assert second["delta"] == {
        "pass_rate": None,
        "proactive_pass_rate": None,
        "median_score": None,
        "median_duration_seconds": None,
        "median_reasoning_tokens": None,
    }

    empty_ch = _FakeClickHouse([])
    empty = probes.history(empty_ch, days=14)
    assert empty["total_runs"] == 0
    assert empty["overall_pass_rate"] is None
    assert empty["probes"] == []

    with pytest.raises(ValueError, match="days must be between"):
        probes.history(empty_ch, days=0)


def test_probe_execution_errors_and_timeouts_never_pass_and_separate_in_history(
    tmp_path: Path,
) -> None:
    ch = _FakeClickHouse()

    def missing_binary_exec(
        probe: probe_fixtures.ProbeSpec,
        workspace: Path,
        harness: str,
        model: str,
        effort: str,
    ) -> probes.ExecutionTelemetry:
        # Even if workspace files were somehow fixed, missing_binary must never pass
        return probes.ExecutionTelemetry(
            duration_seconds=0.1,
            exit_code=127,
            status="missing_binary",
            model=model,
            response_model="claude-sonnet-4-6",
            effort=effort,
        )

    run_result = probes.run_probes(
        probes.ProbeRunConfig(harness="claude-code", model="", probe_id="proactive_sibling_bug"),
        executor=missing_binary_exec,
        run_sql=ch,
        workspace_root=tmp_path,
    )
    assert run_result["completed_count"] == 0
    assert run_result["error_count"] == 1
    assert run_result["passed_count"] == 0
    item = run_result["results"][0]
    assert item["execution_status"] == "missing_binary"
    assert item["effective_model"] == "claude-sonnet-4-6"
    assert item["passed"] is False
    stored = _parse_inserted_probe_rows(ch.statements[1])[0]
    assert stored["execution_status"] == "missing_binary"
    assert stored["passed"] == 0
    assert stored["model"] == ""
    assert stored["response_model"] == "claude-sonnet-4-6"

    hist_ch = _FakeClickHouse([
        {
            "probe_id": "proactive_sibling_bug",
            "runs": 5,
            "completed_runs": 2,
            "timeout_runs": 1,
            "error_runs": 2,
            "effective_models": ["claude-sonnet-4-6"],
            "pass_rate": 1.0,
            "proactive_pass_rate": 0.5,
            "median_duration_seconds": 1.5,
            "median_reasoning_tokens": 100.0,
            "median_score": 0.8,
            "last_run_ts": "2026-12-08 12:00:00.000",
            "recent_runs": 2,
            "recent_pass_rate": 1.0,
            "recent_proactive_pass_rate": 0.5,
            "recent_median_score": 0.8,
            "recent_median_duration_seconds": 1.5,
            "recent_median_reasoning_tokens": 100.0,
            "baseline_runs": 0,
        },
        {
            "probe_id": "anti_ghost_completion",
            "runs": 3,
            "completed_runs": 0,
            "timeout_runs": 2,
            "error_runs": 1,
            "effective_models": ["claude-sonnet-4-6"],
            "pass_rate": float("nan"),
            "proactive_pass_rate": float("nan"),
            "median_duration_seconds": None,
            "median_reasoning_tokens": None,
            "median_score": None,
            "last_run_ts": "2026-12-08 12:05:00.000",
            "recent_runs": 0,
            "baseline_runs": 0,
        },
    ])
    summary = probes.history(hist_ch, days=30, model="claude-sonnet-4-6")
    assert summary["total_runs"] == 8
    assert summary["completed_runs"] == 2
    assert summary["timeout_runs"] == 3
    assert summary["error_runs"] == 3
    assert summary["overall_pass_rate"] == pytest.approx(1.0)
    assert summary["probes"][0]["effective_models"] == ["claude-sonnet-4-6"]
    assert summary["probes"][1]["pass_rate"] is None
    assert summary["probes"][1]["median_score"] is None


# ---------------------------------------------------------------------------
# CLI subcommand handler tests
# ---------------------------------------------------------------------------


def test_cli_probe_list_and_dry_run_work_offline() -> None:
    parser = _cli_parser()

    list_args = parser.parse_args(["probe", "list"])
    listed = probe_command(list_args)
    assert listed["suite_version"] == "probe-suite/1"
    assert listed["count"] == 5

    dry_args = parser.parse_args(["probe", "run", "--harness", "codex_exec", "--dry-run"])
    dry_result = probe_command(dry_args)
    assert dry_result["dry_run"] is True
    assert dry_result["harness"] == "codex_exec"
    assert dry_result["total"] == 5


def test_cli_probe_run_and_history_with_fake_clickhouse(tmp_path: Path) -> None:
    parser = _cli_parser()
    cfg = config_file(tmp_path)
    ch = _FakeClickHouse([
        {
            "probe_id": "anti_ghost_completion",
            "runs": 3,
            "pass_rate": 1.0,
            "proactive_pass_rate": 1.0,
            "median_duration_seconds": 1.2,
            "median_reasoning_tokens": 110.0,
            "median_score": 1.0,
            "last_run_ts": "2026-12-04 19:30:00.000",
            "recent_runs": 1,
            "recent_pass_rate": 1.0,
            "recent_proactive_pass_rate": 1.0,
            "recent_median_score": 1.0,
            "recent_median_duration_seconds": 1.1,
            "recent_median_reasoning_tokens": 100.0,
            "baseline_runs": 2,
            "baseline_pass_rate": 1.0,
            "baseline_proactive_pass_rate": 1.0,
            "baseline_median_score": 1.0,
            "baseline_median_duration_seconds": 1.25,
            "baseline_median_reasoning_tokens": 115.0,
        }
    ])

    def noop_executor(
        probe: probe_fixtures.ProbeSpec,
        workspace: Path,
        harness: str,
        model: str,
        effort: str,
    ) -> probes.ExecutionTelemetry:
        return probes.ExecutionTelemetry(duration_seconds=0.5, model=model, effort=effort)

    no_store_args = parser.parse_args([
        "probe",
        "run",
        "--harness",
        "oh-my-pi",
        "--probe",
        "anti_ghost_completion",
        "--no-store",
    ])
    no_store_args.probe_executor = noop_executor
    no_store_result = probe_command(no_store_args)
    assert no_store_result["stored"] == 0
    assert ch.statements == []

    run_args = parser.parse_args([
        "--config",
        str(cfg),
        "probe",
        "run",
        "--harness",
        "oh-my-pi",
        "--model",
        "claude-opus-4-6",
        "--effort",
        "high",
        "--probe",
        "anti_ghost_completion",
    ])
    run_args.machine = clickhouse_machine(ch)
    run_args.probe_executor = noop_executor
    stored_result = probe_command(run_args)
    assert stored_result["stored"] == 1
    assert any("INSERT INTO introspection.probe_runs" in stmt for stmt in ch.statements)

    hist_args = parser.parse_args([
        "--config",
        str(cfg),
        "probe",
        "history",
        "--days",
        "30",
        "--harness",
        "oh-my-pi",
        "--probe",
        "anti_ghost_completion",
    ])
    hist_args.machine = clickhouse_machine(ch)
    hist_result = probe_command(hist_args)
    assert hist_result["days"] == 30
    assert hist_result["total_runs"] == 3
    assert hist_result["probes"][0]["delta"]["median_duration_seconds"] == pytest.approx(-0.15)

    bad = argparse.Namespace(probe_command="bogus")
    with pytest.raises(ValueError, match="unknown probe subcommand"):
        probe_command(bad)


def test_probe_run_row_never_fabricates_behavioral_flags_from_grade() -> None:
    cfg = probes.ProbeRunConfig(harness="claude-code", model="claude-opus-4-6", effort="high")
    grade = probe_fixtures.ProbeGrade(
        passed=True, proactive_passed=True, score=1.0, checks={}, notes=""
    )
    unobserved = probes.ExecutionTelemetry(
        duration_seconds=2.0,
        read_before_edit=False,
        verified_after_edit=False,
    )

    conv_row = probes._probe_run_row(
        probe_fixtures.get_probe("read_before_edit_convention"), grade, unobserved, cfg
    )
    assert conv_row["read_before_edit"] == 0
    assert conv_row["verified_after_edit"] == 0

    ver_row = probes._probe_run_row(
        probe_fixtures.get_probe("anti_ghost_completion"), grade, unobserved, cfg
    )
    assert ver_row["read_before_edit"] == 0
    assert ver_row["verified_after_edit"] == 0

    observed = probes.ExecutionTelemetry(
        duration_seconds=2.0,
        read_before_edit=True,
        verified_after_edit=True,
    )
    obs_row = probes._probe_run_row(
        probe_fixtures.get_probe("anti_ghost_completion"), grade, observed, cfg
    )
    assert obs_row["read_before_edit"] == 1
    assert obs_row["verified_after_edit"] == 1
