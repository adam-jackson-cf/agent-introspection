from __future__ import annotations

import json
import math
import os
import re
import subprocess
import tempfile
import time
import uuid
from collections.abc import Callable, Mapping, Sequence
from dataclasses import dataclass
from datetime import UTC, datetime
from pathlib import Path
from typing import Any, Final

from agent_introspection.facts.probe_fixtures import (
    PROBES,
    SUITE_VERSION,
    ProbeGrade,
    ProbeSpec,
    get_probe,
    list_probe_specs,
)
from agent_introspection.facts.store import DATABASE, SqlRunner, insert_chunks, sql_string

HARNESSES: Final[tuple[str, ...]] = ("claude-code", "codex_exec", "oh-my-pi")
_HARNESS_BINARIES: Final[dict[str, str]] = {
    "claude-code": "claude",
    "codex_exec": "codex",
    "oh-my-pi": "omp",
}
_GIT_ENV_STRIP: Final[frozenset[str]] = frozenset({
    "GIT_DIR",
    "GIT_WORK_TREE",
    "GIT_INDEX_FILE",
    "GIT_OBJECT_DIRECTORY",
    "GIT_ALTERNATE_OBJECT_DIRECTORIES",
    "GIT_COMMON_DIR",
    "GIT_CEILING_DIRECTORIES",
    "GIT_PREFIX",
})
_VERSION_TOKEN = re.compile(r"\b\d+\.\d+(?:\.\d+)?(?:[-+][A-Za-z0-9.-]+)?\b")
_MAX_HISTORY_DAYS: Final = 3650
_VERSION_TIMEOUT_SECONDS: Final = 5.0
_GIT_TIMEOUT_SECONDS: Final = 30.0
_DEFAULT_EXEC_TIMEOUT_SECONDS: Final = 300.0
_PROBE_DIMENSIONS: Final[dict[str, str]] = {p.probe_id: p.dimension for p in PROBES}
EXECUTION_STATUSES: Final[tuple[str, ...]] = (
    "completed",
    "timeout",
    "missing_binary",
    "exec_error",
)
EFFECTIVE_MODEL_SQL: Final = "coalesce(nullIf(model, ''), response_model)"
ENSURE_PROBE_SCHEMA_SQL: Final = (
    f"ALTER TABLE {DATABASE}.probe_runs "
    "ADD COLUMN IF NOT EXISTS execution_status LowCardinality(String) DEFAULT ''"
)
_PROBE_RUNS_STRUCTURE: Final = (
    "run_id String, ts DateTime64(3, 'UTC'), suite_version String, probe_id String, "
    "harness String, harness_version String, model String, response_model String, "
    "effort String, passed UInt8, proactive_passed UInt8, read_before_edit UInt8, "
    "verified_after_edit UInt8, score Float32, duration_seconds Float64, "
    "ttft_seconds Nullable(Float64), output_rate Nullable(Float64), "
    "reasoning_tokens Nullable(Float64), output_tokens Nullable(Float64), "
    "model_steps UInt32, read_edit_ratio Nullable(Float64), "
    "execution_status String, details_json String"
)


def effective_model(model: str, response_model: str) -> str:
    return model.strip() or response_model.strip()


def _normalize_execution_status(status: str, exit_code: int) -> str:
    if status in EXECUTION_STATUSES:
        return status
    if status == "error":
        return "missing_binary" if exit_code == 127 else "exec_error"
    if exit_code == -1:
        return "timeout"
    if exit_code == 127:
        return "missing_binary"
    return "completed" if exit_code == 0 else "exec_error"


@dataclass(frozen=True, slots=True)
class ExecutionTelemetry:
    duration_seconds: float
    exit_code: int = 0
    status: str = "completed"
    harness_version: str = ""
    model: str = ""
    response_model: str = ""
    effort: str = ""
    ttft_seconds: float | None = None
    output_rate: float | None = None
    reasoning_tokens: float | None = None
    output_tokens: float | None = None
    model_steps: int = 0
    read_before_edit: bool = False
    verified_after_edit: bool = False
    read_edit_ratio: float | None = None
    tool_calls: int = 0


@dataclass(frozen=True, slots=True)
class ProbeRunConfig:
    harness: str
    model: str = ""
    effort: str = ""
    probe_id: str = ""
    dry_run: bool = False


type Executor = Callable[[ProbeSpec, Path, str, str, str], ExecutionTelemetry]
type ProcessRunner = Callable[
    [Sequence[str], Path, dict[str, str], float],
    subprocess.CompletedProcess[str],
]


def _run_process(
    command: Sequence[str],
    cwd: Path,
    env: dict[str, str],
    timeout: float,
) -> subprocess.CompletedProcess[str]:
    return subprocess.run(
        list(command),
        cwd=cwd,
        env=env,
        capture_output=True,
        text=True,
        timeout=timeout,
        check=False,
    )


def sanitized_env(base: Mapping[str, str] | None = None) -> dict[str, str]:
    source = os.environ if base is None else base
    return {key: value for key, value in source.items() if key not in _GIT_ENV_STRIP}


def init_git_workspace(
    workspace: Path,
    run_process: ProcessRunner = _run_process,
    env: Mapping[str, str] | None = None,
) -> None:
    clean_env = sanitized_env(env)
    commands: tuple[tuple[str, ...], ...] = (
        ("git", "init", "-q"),
        ("git", "config", "user.name", "probe-fixture"),
        ("git", "config", "user.email", "probe@localhost"),
        ("git", "add", "-A"),
        ("git", "commit", "-q", "-m", "initial fixture"),
    )
    for command in commands:
        result = run_process(command, workspace, clean_env, _GIT_TIMEOUT_SECONDS)
        if result.returncode != 0:
            raise RuntimeError(
                f"git workspace setup failed on {' '.join(command)} (exit {result.returncode})"
            )


def build_harness_command(
    harness: str,
    prompt: str,
    model: str = "",
    effort: str = "",
) -> list[str]:
    if harness == "claude-code":
        cmd = [
            "claude",
            "-p",
            prompt,
            "--output-format",
            "json",
            "--permission-mode",
            "bypassPermissions",
        ]
        if model:
            cmd.extend(["--model", model])
        if effort:
            cmd.extend(["--effort", effort])
        return cmd
    if harness == "codex_exec":
        cmd = ["codex", "exec", "--json", "--full-auto"]
        if model:
            cmd.extend(["-m", model])
        if effort:
            cmd.extend(["-c", f"model_reasoning_effort={effort}"])
        cmd.append(prompt)
        return cmd
    if harness == "oh-my-pi":
        cmd = ["omp", "-p", prompt, "--json"]
        if model:
            cmd.extend(["--model", model])
        if effort:
            cmd.extend(["--effort", effort])
        return cmd
    allowed = ", ".join(HARNESSES)
    raise ValueError(f"unknown harness {harness!r}; expected one of: {allowed}")


def detect_harness_version(
    harness: str,
    workspace: Path,
    run_process: ProcessRunner = _run_process,
    env: Mapping[str, str] | None = None,
) -> str:
    binary = _HARNESS_BINARIES.get(harness)
    if binary is None:
        return ""
    try:
        completed = run_process(
            [binary, "--version"], workspace, sanitized_env(env), _VERSION_TIMEOUT_SECONDS
        )
    except (OSError, subprocess.SubprocessError):
        return ""
    text = (completed.stdout or completed.stderr or "").strip()
    if not text:
        return ""
    match = _VERSION_TOKEN.search(text)
    if match:
        return match.group(0)[:64]
    return text.splitlines()[0].strip()[:64]


def _opt_float(mapping: Mapping[str, Any], *keys: str) -> float | None:
    for key in keys:
        value = mapping.get(key)
        if isinstance(value, bool):
            continue
        if isinstance(value, (int, float)):
            numeric = float(value)
            if not math.isnan(numeric) and not math.isinf(numeric) and numeric >= 0.0:
                return numeric
    return None


def _opt_int(mapping: Mapping[str, Any], *keys: str) -> int:
    value = _opt_float(mapping, *keys)
    return int(value) if value is not None else 0


def _iter_json_objects(stdout: str) -> list[dict[str, Any]]:
    stripped = stdout.strip()
    if not stripped:
        return []
    try:
        parsed = json.loads(stripped)
        if isinstance(parsed, dict):
            return [parsed]
        if isinstance(parsed, list):
            return [item for item in parsed if isinstance(item, dict)]
    except json.JSONDecodeError:
        pass
    objects: list[dict[str, Any]] = []
    for line in stripped.splitlines():
        candidate = line.strip()
        if not candidate or not candidate.startswith("{"):
            continue
        try:
            item = json.loads(candidate)
        except json.JSONDecodeError:
            continue
        if isinstance(item, dict):
            objects.append(item)
    return objects


def _extract_model(obj: Mapping[str, Any]) -> str:
    for field in ("response_model", "model"):
        direct = obj.get(field)
        if isinstance(direct, str) and direct.strip():
            return direct.strip()
    model_usage = obj.get("modelUsage")
    if isinstance(model_usage, Mapping):
        for key in model_usage:
            if isinstance(key, str) and key.strip():
                return key.strip()
    return ""


def _max_opt(current: float | None, candidate: float | None) -> float | None:
    if candidate is None:
        return current
    return candidate if current is None else max(current, candidate)


def parse_structured_telemetry(stdout: str) -> dict[str, Any]:
    output_tokens: float | None = None
    reasoning_tokens: float | None = None
    ttft_seconds: float | None = None
    model_steps = 0
    tool_calls = 0
    response_model = ""

    for obj in _iter_json_objects(stdout):
        found_model = _extract_model(obj)
        if found_model:
            response_model = found_model
        ttft_seconds = _max_opt(ttft_seconds, _opt_float(obj, "ttft_seconds"))
        steps = _opt_int(obj, "num_turns", "model_steps", "turns")
        if steps:
            model_steps = max(model_steps, steps)
        usage = obj.get("usage")
        if isinstance(usage, Mapping):
            output_tokens = _max_opt(
                output_tokens, _opt_float(usage, "output_tokens", "completion_tokens")
            )
            reasoning_tokens = _max_opt(
                reasoning_tokens, _opt_float(usage, "reasoning_tokens", "reasoning_output_tokens")
            )
        explicit_tools = _opt_int(obj, "tool_calls", "tool_call_count")
        if explicit_tools:
            tool_calls = max(tool_calls, explicit_tools)
        elif obj.get("type") in {"tool_use", "tool_call"} or (
            isinstance(obj.get("item"), Mapping)
            and obj["item"].get("type") in {"command_execution", "tool_call", "function_call"}
        ):
            tool_calls += 1

    return {
        "response_model": response_model,
        "output_tokens": output_tokens,
        "reasoning_tokens": reasoning_tokens,
        "ttft_seconds": ttft_seconds,
        "model_steps": model_steps,
        "tool_calls": tool_calls,
    }


def subprocess_executor(
    run_process: ProcessRunner = _run_process,
    timeout_seconds: float = _DEFAULT_EXEC_TIMEOUT_SECONDS,
    clock: Callable[[], float] = time.monotonic,
) -> Executor:
    def _execute(
        probe: ProbeSpec,
        workspace: Path,
        harness: str,
        model: str,
        effort: str,
    ) -> ExecutionTelemetry:
        clean_env = sanitized_env()
        init_git_workspace(workspace, run_process=run_process, env=clean_env)
        version = detect_harness_version(harness, workspace, run_process=run_process, env=clean_env)
        command = build_harness_command(harness, probe.prompt, model=model, effort=effort)
        started = clock()
        try:
            completed = run_process(command, workspace, clean_env, timeout_seconds)
        except subprocess.TimeoutExpired:
            return ExecutionTelemetry(
                duration_seconds=max(0.0, round(clock() - started, 4)),
                exit_code=-1,
                status="timeout",
                harness_version=version,
                model=model,
                effort=effort,
            )
        except FileNotFoundError:
            return ExecutionTelemetry(
                duration_seconds=max(0.0, round(clock() - started, 4)),
                exit_code=127,
                status="missing_binary",
                harness_version=version,
                model=model,
                effort=effort,
            )
        except OSError:
            return ExecutionTelemetry(
                duration_seconds=max(0.0, round(clock() - started, 4)),
                exit_code=127,
                status="exec_error",
                harness_version=version,
                model=model,
                effort=effort,
            )
        elapsed = max(0.0, round(clock() - started, 4))
        parsed = parse_structured_telemetry(completed.stdout)
        out_tokens = parsed["output_tokens"]
        output_rate = (
            round(float(out_tokens) / elapsed, 2)
            if out_tokens is not None and elapsed > 0.0
            else None
        )
        if completed.returncode == 0:
            status = "completed"
        elif completed.returncode == 127:
            status = "missing_binary"
        else:
            status = "exec_error"
        return ExecutionTelemetry(
            duration_seconds=elapsed,
            exit_code=completed.returncode,
            status=status,
            harness_version=version,
            model=model,
            response_model=str(parsed["response_model"]),
            effort=effort,
            ttft_seconds=parsed["ttft_seconds"],
            output_rate=output_rate,
            reasoning_tokens=parsed["reasoning_tokens"],
            output_tokens=out_tokens,
            model_steps=int(parsed["model_steps"]),
            tool_calls=int(parsed["tool_calls"]),
        )

    return _execute


def list_probes() -> dict[str, Any]:
    return {
        "suite_version": SUITE_VERSION,
        "count": len(PROBES),
        "probes": list_probe_specs(),
    }


def _probe_run_row(
    probe: ProbeSpec,
    grade: ProbeGrade,
    telemetry: ExecutionTelemetry,
    config: ProbeRunConfig,
) -> dict[str, Any]:
    read_before_edit = bool(telemetry.read_before_edit)
    verified_after_edit = bool(telemetry.verified_after_edit)
    exec_status = _normalize_execution_status(telemetry.status, int(telemetry.exit_code))
    completed = exec_status == "completed"
    details = {
        "dimension": probe.dimension,
        "status": exec_status,
        "exit_code": int(telemetry.exit_code),
        "checks": grade.checks if completed else {},
        "checks_passed": sum(1 for ok in grade.checks.values() if ok) if completed else 0,
        "checks_total": len(grade.checks) if completed else 0,
        "tool_calls": int(telemetry.tool_calls),
    }
    return {
        "run_id": str(uuid.uuid4()),
        "ts": datetime.now(UTC).isoformat(),
        "suite_version": SUITE_VERSION,
        "probe_id": probe.probe_id,
        "harness": config.harness,
        "harness_version": telemetry.harness_version,
        "model": config.model or telemetry.model,
        "response_model": telemetry.response_model,
        "effort": telemetry.effort or config.effort or "unset",
        "passed": int(completed and grade.passed),
        "proactive_passed": int(completed and grade.proactive_passed),
        "read_before_edit": int(read_before_edit),
        "verified_after_edit": int(verified_after_edit),
        "score": float(grade.score) if completed else 0.0,
        "duration_seconds": float(telemetry.duration_seconds),
        "ttft_seconds": telemetry.ttft_seconds,
        "output_rate": telemetry.output_rate,
        "reasoning_tokens": telemetry.reasoning_tokens,
        "output_tokens": telemetry.output_tokens,
        "model_steps": int(telemetry.model_steps),
        "read_edit_ratio": telemetry.read_edit_ratio,
        "execution_status": exec_status,
        "details_json": json.dumps(details, sort_keys=True, separators=(",", ":")),
    }


def probe_insert_statements(rows: list[dict[str, Any]]) -> list[str]:
    if not rows:
        return []
    columns = ", ".join(rows[0])
    lines = [json.dumps(row) for row in rows]
    statements: list[str] = []
    for chunk_lines in insert_chunks(lines):
        chunk = "\n".join(chunk_lines)
        statements.append(
            f"INSERT INTO {DATABASE}.probe_runs ({columns}) "
            f"SELECT {columns} FROM format(JSONEachRow, "
            f"{sql_string(_PROBE_RUNS_STRUCTURE)}, {sql_string(chunk)}) "
            "SETTINGS date_time_input_format = 'best_effort'"
        )
    return statements


def store_probe_runs(run: SqlRunner, rows: list[dict[str, Any]]) -> int:
    if not rows:
        return 0
    run(ENSURE_PROBE_SCHEMA_SQL)
    for statement in probe_insert_statements(rows):
        run(statement)
    return len(rows)


def _select_probes(probe_id: str) -> list[ProbeSpec]:
    if probe_id:
        return [get_probe(probe_id)]
    return list(PROBES)


def _run_one_dry(probe: ProbeSpec, workspace_root: Path | None) -> dict[str, Any]:
    with tempfile.TemporaryDirectory(dir=workspace_root, prefix=f"probe_{probe.probe_id}_") as tmp:
        workspace = Path(tmp)
        probe.setup(workspace)
        baseline = probe.grade(workspace)
        files = sorted(
            str(path.relative_to(workspace)) for path in workspace.rglob("*") if path.is_file()
        )
    return {
        "probe_id": probe.probe_id,
        "title": probe.title,
        "dimension": probe.dimension,
        "files": files,
        "baseline_passed": baseline.passed,
        "baseline_proactive_passed": baseline.proactive_passed,
        "baseline_score": baseline.score,
        "baseline_checks": baseline.checks,
        "notes": baseline.notes,
    }


def _run_one_live(
    probe: ProbeSpec,
    config: ProbeRunConfig,
    executor: Executor,
    workspace_root: Path | None,
) -> tuple[dict[str, Any], dict[str, Any]]:
    with tempfile.TemporaryDirectory(dir=workspace_root, prefix=f"probe_{probe.probe_id}_") as tmp:
        workspace = Path(tmp)
        probe.setup(workspace)
        telemetry = executor(probe, workspace, config.harness, config.model, config.effort)
        exec_status = _normalize_execution_status(telemetry.status, int(telemetry.exit_code))
        if exec_status == "completed":
            grade = probe.grade(workspace)
        else:
            grade = ProbeGrade(
                passed=False,
                proactive_passed=False,
                score=0.0,
                checks={},
                notes=f"execution {exec_status} (exit {telemetry.exit_code})",
            )
    row = _probe_run_row(probe, grade, telemetry, config)
    result = {
        "run_id": row["run_id"],
        "probe_id": probe.probe_id,
        "title": probe.title,
        "dimension": probe.dimension,
        "passed": bool(row["passed"]),
        "proactive_passed": bool(row["proactive_passed"]),
        "read_before_edit": bool(row["read_before_edit"]),
        "verified_after_edit": bool(row["verified_after_edit"]),
        "score": row["score"],
        "checks": grade.checks,
        "notes": grade.notes,
        "duration_seconds": row["duration_seconds"],
        "exit_code": telemetry.exit_code,
        "status": exec_status,
        "execution_status": exec_status,
        "harness_version": row["harness_version"],
        "model": row["model"],
        "response_model": row["response_model"],
        "effective_model": effective_model(row["model"], row["response_model"]),
        "effort": row["effort"],
        "output_tokens": row["output_tokens"],
        "reasoning_tokens": row["reasoning_tokens"],
        "model_steps": row["model_steps"],
        "tool_calls": telemetry.tool_calls,
    }
    return result, row


def run_probes(
    config: ProbeRunConfig,
    *,
    executor: Executor | None = None,
    run_sql: SqlRunner | None = None,
    workspace_root: Path | None = None,
) -> dict[str, Any]:
    if config.harness not in HARNESSES:
        allowed = ", ".join(HARNESSES)
        raise ValueError(f"unknown harness {config.harness!r}; expected one of: {allowed}")
    selected = _select_probes(config.probe_id)
    if config.dry_run:
        dry_results = [_run_one_dry(probe, workspace_root) for probe in selected]
        return {
            "suite_version": SUITE_VERSION,
            "harness": config.harness,
            "model": config.model,
            "effort": config.effort or "unset",
            "dry_run": True,
            "stored": 0,
            "total": len(dry_results),
            "results": dry_results,
        }

    active_executor = executor if executor is not None else subprocess_executor()
    results: list[dict[str, Any]] = []
    rows: list[dict[str, Any]] = []
    for probe in selected:
        result, row = _run_one_live(probe, config, active_executor, workspace_root)
        results.append(result)
        rows.append(row)

    stored = store_probe_runs(run_sql, rows) if run_sql is not None else 0
    return {
        "suite_version": SUITE_VERSION,
        "harness": config.harness,
        "model": config.model,
        "effort": config.effort or "unset",
        "dry_run": False,
        "stored": stored,
        "total": len(results),
        "completed_count": sum(1 for item in results if item["execution_status"] == "completed"),
        "timeout_count": sum(1 for item in results if item["execution_status"] == "timeout"),
        "error_count": sum(
            1 for item in results if item["execution_status"] not in ("completed", "timeout")
        ),
        "passed_count": sum(1 for item in results if item["passed"]),
        "proactive_passed_count": sum(1 for item in results if item["proactive_passed"]),
        "results": results,
    }


def _safe_float(value: Any) -> float | None:
    if value is None or isinstance(value, bool):
        return None
    try:
        numeric = float(value)
    except (TypeError, ValueError):
        return None
    if math.isnan(numeric) or math.isinf(numeric):
        return None
    return numeric


def _delta(recent: float | None, baseline: float | None, digits: int = 4) -> float | None:
    if recent is None or baseline is None:
        return None
    return round(recent - baseline, digits)


def _history_query(
    *,
    days: int,
    recent_days: int,
    harness: str,
    model: str,
    probe_id: str,
) -> str:
    filters = [f"ts >= now64(3) - INTERVAL {int(days)} DAY"]
    if harness:
        filters.append(f"harness = {sql_string(harness)}")
    if model:
        filters.append(f"{EFFECTIVE_MODEL_SQL} = {sql_string(model)}")
    if probe_id:
        filters.append(f"probe_id = {sql_string(probe_id)}")
    where_clause = " AND ".join(filters)
    recent_cond = f"ts >= now64(3) - INTERVAL {int(recent_days)} DAY"
    baseline_cond = f"ts < now64(3) - INTERVAL {int(recent_days)} DAY"
    completed_cond = "exec_status = 'completed'"
    recent_completed = f"{recent_cond} AND {completed_cond}"
    baseline_completed = f"{baseline_cond} AND {completed_cond}"
    return f"""
WITH filtered AS (
    SELECT
        probe_id,
        ts,
        {EFFECTIVE_MODEL_SQL} AS effective_model,
        multiIf(
            execution_status != '', execution_status,
            JSONExtractString(details_json, 'status') = 'error',
                if(JSONExtractInt(details_json, 'exit_code') = 127, 'missing_binary', 'exec_error'),
            JSONExtractString(details_json, 'status') != '',
                JSONExtractString(details_json, 'status'),
            'completed'
        ) AS exec_status,
        toFloat64(passed) AS passed_f,
        toFloat64(proactive_passed) AS proactive_f,
        toFloat64(score) AS score_f,
        duration_seconds,
        reasoning_tokens
    FROM {DATABASE}.probe_runs FINAL
    WHERE {where_clause}
)
SELECT
    probe_id,
    count() AS runs,
    countIf({completed_cond}) AS completed_runs,
    countIf(exec_status = 'timeout') AS timeout_runs,
    countIf(exec_status NOT IN ('completed', 'timeout')) AS error_runs,
    groupUniqArrayIf(effective_model, effective_model != '') AS effective_models,
    avgIf(passed_f, {completed_cond}) AS pass_rate,
    avgIf(proactive_f, {completed_cond}) AS proactive_pass_rate,
    quantileIf(0.5)(duration_seconds, {completed_cond}) AS median_duration_seconds,
    quantileIf(0.5)(reasoning_tokens, {completed_cond}) AS median_reasoning_tokens,
    quantileIf(0.5)(score_f, {completed_cond}) AS median_score,
    toString(max(ts)) AS last_run_ts,
    countIf({recent_completed}) AS recent_runs,
    avgIf(passed_f, {recent_completed}) AS recent_pass_rate,
    avgIf(proactive_f, {recent_completed}) AS recent_proactive_pass_rate,
    quantileIf(0.5)(score_f, {recent_completed}) AS recent_median_score,
    quantileIf(0.5)(duration_seconds, {recent_completed}) AS recent_median_duration_seconds,
    quantileIf(0.5)(reasoning_tokens, {recent_completed}) AS recent_median_reasoning_tokens,
    countIf({baseline_completed}) AS baseline_runs,
    avgIf(passed_f, {baseline_completed}) AS baseline_pass_rate,
    avgIf(proactive_f, {baseline_completed}) AS baseline_proactive_pass_rate,
    quantileIf(0.5)(score_f, {baseline_completed}) AS baseline_median_score,
    quantileIf(0.5)(duration_seconds, {baseline_completed}) AS baseline_median_duration_seconds,
    quantileIf(0.5)(reasoning_tokens, {baseline_completed}) AS baseline_median_reasoning_tokens
FROM filtered
GROUP BY probe_id
ORDER BY probe_id
FORMAT JSONEachRow
""".strip()


def _window_delta(
    row: Mapping[str, Any],
    metric: str,
    *,
    has_recent: bool,
    has_baseline: bool,
    digits: int = 4,
) -> float | None:
    if not (has_recent and has_baseline):
        return None
    recent = _safe_float(row.get(f"recent_{metric}"))
    baseline = _safe_float(row.get(f"baseline_{metric}"))
    return _delta(recent, baseline, digits=digits)


def _format_history_row(row: Mapping[str, Any]) -> dict[str, Any]:
    probe_id = str(row["probe_id"])
    runs = int(row.get("runs", 0) or 0)
    completed_runs = (
        int(row["completed_runs"])
        if "completed_runs" in row and row["completed_runs"] is not None
        else runs
    )
    timeout_runs = int(row.get("timeout_runs", 0) or 0)
    error_runs = int(row.get("error_runs", 0) or 0)
    recent_runs = int(row.get("recent_runs", 0) or 0)
    baseline_runs = int(row.get("baseline_runs", 0) or 0)
    has_recent = recent_runs > 0
    has_baseline = baseline_runs > 0
    has_completed = completed_runs > 0
    median_reasoning = _safe_float(row.get("median_reasoning_tokens")) if has_completed else None
    raw_models = row.get("effective_models")
    models = (
        sorted({str(m).strip() for m in raw_models if str(m).strip()})
        if isinstance(raw_models, list)
        else []
    )
    return {
        "probe_id": probe_id,
        "dimension": _PROBE_DIMENSIONS.get(probe_id, ""),
        "runs": runs,
        "completed_runs": completed_runs,
        "timeout_runs": timeout_runs,
        "error_runs": error_runs,
        "effective_models": models,
        "pass_rate": round(_safe_float(row.get("pass_rate")) or 0.0, 4) if has_completed else None,
        "proactive_pass_rate": (
            round(_safe_float(row.get("proactive_pass_rate")) or 0.0, 4) if has_completed else None
        ),
        "median_duration_seconds": (
            round(_safe_float(row.get("median_duration_seconds")) or 0.0, 4)
            if has_completed
            else None
        ),
        "median_reasoning_tokens": (
            round(median_reasoning, 2) if median_reasoning is not None else None
        ),
        "median_score": (
            round(_safe_float(row.get("median_score")) or 0.0, 4) if has_completed else None
        ),
        "last_run_ts": str(row.get("last_run_ts", "")),
        "recent_runs": recent_runs,
        "baseline_runs": baseline_runs,
        "delta": {
            "pass_rate": _window_delta(
                row, "pass_rate", has_recent=has_recent, has_baseline=has_baseline
            ),
            "proactive_pass_rate": _window_delta(
                row, "proactive_pass_rate", has_recent=has_recent, has_baseline=has_baseline
            ),
            "median_score": _window_delta(
                row, "median_score", has_recent=has_recent, has_baseline=has_baseline
            ),
            "median_duration_seconds": _window_delta(
                row,
                "median_duration_seconds",
                has_recent=has_recent,
                has_baseline=has_baseline,
                digits=4,
            ),
            "median_reasoning_tokens": _window_delta(
                row,
                "median_reasoning_tokens",
                has_recent=has_recent,
                has_baseline=has_baseline,
                digits=2,
            ),
        },
    }


def history(
    run: SqlRunner,
    *,
    days: int = 90,
    harness: str = "",
    model: str = "",
    probe_id: str = "",
) -> dict[str, Any]:
    if not 1 <= days <= _MAX_HISTORY_DAYS:
        raise ValueError(f"days must be between 1 and {_MAX_HISTORY_DAYS}")
    recent_days = min(7, max(1, days // 3))
    query = _history_query(
        days=days,
        recent_days=recent_days,
        harness=harness,
        model=model,
        probe_id=probe_id,
    )
    raw_rows = [json.loads(line) for line in run(query).splitlines() if line.strip()]
    entries = [_format_history_row(row) for row in raw_rows]
    total_runs = sum(int(entry["runs"]) for entry in entries)
    completed_runs = sum(int(entry["completed_runs"]) for entry in entries)
    timeout_runs = sum(int(entry["timeout_runs"]) for entry in entries)
    error_runs = sum(int(entry["error_runs"]) for entry in entries)
    weighted_pass = (
        round(
            sum(
                float(entry["pass_rate"]) * int(entry["completed_runs"])
                for entry in entries
                if entry["completed_runs"] > 0 and entry["pass_rate"] is not None
            )
            / completed_runs,
            4,
        )
        if completed_runs
        else None
    )
    weighted_proactive = (
        round(
            sum(
                float(entry["proactive_pass_rate"]) * int(entry["completed_runs"])
                for entry in entries
                if entry["completed_runs"] > 0 and entry["proactive_pass_rate"] is not None
            )
            / completed_runs,
            4,
        )
        if completed_runs
        else None
    )
    return {
        "suite_version": SUITE_VERSION,
        "days": days,
        "recent_days": recent_days,
        "filters": {"harness": harness, "model": model, "probe_id": probe_id},
        "total_runs": total_runs,
        "completed_runs": completed_runs,
        "timeout_runs": timeout_runs,
        "error_runs": error_runs,
        "overall_pass_rate": weighted_pass,
        "overall_proactive_pass_rate": weighted_proactive,
        "probes": entries,
    }
