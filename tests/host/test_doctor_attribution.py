from __future__ import annotations

import json
from collections.abc import Sequence
from dataclasses import replace
from typing import Any

from agent_introspection.facts import store as facts
from agent_introspection.host import doctor_pipeline
from tests.support.doctor_machine import Machine, one


def _json_rows(rows: Sequence[dict[str, Any]]) -> str:
    return "\n".join(json.dumps(row) for row in rows)


def _attribution_runner(
    rows: Sequence[dict[str, Any]], captured: list[str] | None = None
) -> facts.SqlRunner:
    def run(sql: str) -> str:
        if captured is not None:
            captured.append(sql)
        return _json_rows(rows)

    return run


def test_harness_attribution_warns_on_7d_collapse() -> None:
    seen: list[str] = []
    run = _attribution_runner(
        [
            {
                "harness": "claude-code",
                "tasks_24h": "25",
                "unattributed_24h": "1",
                "tasks_7d": "140",
                "unattributed_7d": "4",
            },
            {
                "harness": "oh-my-pi",
                "tasks_24h": "20",
                "unattributed_24h": "20",
                "tasks_7d": "180",
                "unattributed_7d": "180",
            },
        ],
        captured=seen,
    )

    result = doctor_pipeline.harness_attribution_check(run)

    assert len(seen) == 1
    assert "task_diagnostics_snapshot FINAL" in seen[0]
    assert "is_subagent = 0" in seen[0]
    assert "bucket_class = 'unattributed' OR project_bucket = 'unattributed'" in seen[0]
    assert result["name"] == "harness_attribution"
    assert result["status"] == "warn"
    assert "oh-my-pi" in result["detail"]
    assert "180/180" in result["detail"]
    assert "100.0%" in result["detail"]
    assert "harness configure omp" in result["fix"]
    assert "workdir" in result["fix"]
    assert len(result["drops"]) == 1
    assert result["drops"][0]["harness"] == "oh-my-pi"
    assert result["drops"][0]["profile"] == "omp"
    assert result["drops"][0]["drop_7d"] is True
    assert result["drops"][0]["drop_24h"] is True
    assert len(result["harnesses"]) == 2


def test_harness_attribution_warns_on_sudden_24h_collapse() -> None:
    run = _attribution_runner([
        {
            "harness": "oh-my-pi",
            "tasks_24h": "10",
            "unattributed_24h": "10",
            "tasks_7d": "40",
            "unattributed_7d": "10",
        }
    ])

    result = doctor_pipeline.harness_attribution_check(run)

    assert result["status"] == "warn"
    assert "oh-my-pi" in result["detail"]
    assert "10/10" in result["detail"]
    assert "100.0%" in result["detail"]
    assert "24h" in result["detail"]
    assert "10/40" in result["detail"]
    assert "harness configure omp" in result["fix"]
    assert len(result["drops"]) == 1
    assert result["drops"][0]["drop_24h"] is True
    assert result["drops"][0]["drop_7d"] is False


def test_harness_attribution_ignores_low_volume_noise() -> None:
    run = _attribution_runner([
        {
            "harness": "oh-my-pi",
            "tasks_24h": "2",
            "unattributed_24h": "2",
            "tasks_7d": "2",
            "unattributed_7d": "2",
        },
        {
            "harness": "antigravity-cli",
            "tasks_24h": "4",
            "unattributed_24h": "4",
            "tasks_7d": "9",
            "unattributed_7d": "9",
        },
    ])

    result = doctor_pipeline.harness_attribution_check(run)

    assert result["status"] == "pass"
    assert "drops" not in result
    assert len(result["harnesses"]) == 2
    assert all(entry["drop"] is False for entry in result["harnesses"])


def test_harness_attribution_passes_for_healthy_multi_harness() -> None:
    run = _attribution_runner([
        {
            "harness": "claude-code",
            "tasks_24h": "30",
            "unattributed_24h": "0",
            "tasks_7d": "210",
            "unattributed_7d": "5",
        },
        {
            "harness": "codex_cli_rs",
            "tasks_24h": "12",
            "unattributed_24h": "1",
            "tasks_7d": "85",
            "unattributed_7d": "6",
        },
        {
            "harness": "oh-my-pi",
            "tasks_24h": "15",
            "unattributed_24h": "2",
            "tasks_7d": "90",
            "unattributed_7d": "8",
        },
    ])

    result = doctor_pipeline.harness_attribution_check(run)

    assert result["status"] == "pass"
    assert "claude-code" in result["detail"]
    assert "codex_cli_rs" in result["detail"]
    assert "oh-my-pi" in result["detail"]
    assert len(result["harnesses"]) == 3


def test_harness_attribution_returns_info_on_clickhouse_error() -> None:
    def failing_run(_sql: str) -> str:
        raise facts.FactsError("Code: 60. DB::Exception: UNKNOWN_TABLE")

    result = doctor_pipeline.harness_attribution_check(failing_run)

    assert result["name"] == "harness_attribution"
    assert result["status"] == "info"
    assert result["detail"] == "not checked: FactsError"


def test_pipeline_health_checks_when_run_is_none() -> None:
    checks = doctor_pipeline.pipeline_health_checks(None, no_run="unreachable")

    assert [item["name"] for item in checks] == ["hook_freshness", "harness_attribution"]
    assert all(item["status"] == "info" for item in checks)
    assert all(item["detail"] == "not checked: unreachable" for item in checks)


def test_doctor_report_surfaces_harness_attribution_drop(machine: Machine) -> None:
    base_run = machine.run_sql()

    def run_with_drop(sql: str) -> str:
        if "FROM introspection.task_diagnostics_snapshot FINAL" in sql:
            return _json_rows([
                {
                    "harness": "oh-my-pi",
                    "tasks_24h": "0",
                    "unattributed_24h": "0",
                    "tasks_7d": "180",
                    "unattributed_7d": "180",
                }
            ])
        return base_run(sql)

    report = machine.report(replace(machine.probes, connect=lambda _cfg: run_with_drop))
    attr = one(report, "harness_attribution")
    hook = one(report, "hook_freshness")

    assert hook["status"] == "pass"
    assert attr["status"] == "warn"
    assert "oh-my-pi" in attr["detail"]
    assert "100.0%" in attr["detail"]
    assert "harness configure omp" in attr["fix"]
