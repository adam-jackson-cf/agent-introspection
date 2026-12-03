from __future__ import annotations

import json
import sqlite3
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any

from agent_introspection.facts import SqlRunner
from agent_introspection.findings import DETECTOR_ID
from agent_introspection.proposals import ProposalInput
from tests.conftest import OpenWorkflow

SUCCESS_METRIC: dict[str, Any] = {
    "metric": "cluster_task_rate",
    "harnesses": ["codex_exec"],
    "baseline_days": 14,
    "evaluation_days": 14,
    "max_ratio": 0.5,
}

PASSED_VALIDATION: dict[str, Any] = {
    "validation": {"status": "passed", "checks": ["quality command passed"]}
}

_SUBJECT: dict[str, Any] = {
    "tool_family": "shell",
    "failure_class": "not_found",
    "harnesses": ["codex_exec"],
}


def proposal_database(
    open_workflow: OpenWorkflow, state: str = "actionable", path: Path | str = ":memory:"
) -> sqlite3.Connection:
    connection: sqlite3.Connection = open_workflow(path)
    connection.execute(
        """
        INSERT INTO findings (
            id, fingerprint, category, trend_state, detector_id, detector_version,
            first_seen_ns, last_seen_ns, occurrence_count, canonical_task_count,
            local_day_count, entity_version, updated_at
        ) VALUES ('finding-1', ?, 'tool_failure', ?, 'tool_failure', 1, 1, 2, 3, 2, 2, 1, 'now')
        """,
        ("f" * 64, state),
    )
    connection.commit()
    return connection


def proposal_input() -> ProposalInput:
    return ProposalInput(
        finding_id="finding-1",
        root_cause="Repeated unsafe workflow",
        trend_window="seven days",
        occurrence_count=3,
        task_count=2,
        day_count=2,
        representative_evidence=["observation-1"],
        membership_rationale="same deterministic fingerprint",
        intervention_type="established_tool",
        scope="project",
        target="quality command",
        intended_change="enforce the command before mutation",
        established_tool_audit=[
            {
                "tier": "Established tools of a project first.",
                "can_enforce": True,
                "reason_unavailable": None,
            },
            {
                "tier": "New tools second.",
                "can_enforce": False,
                "reason_unavailable": "established tool selected",
            },
            {
                "tier": "Bespoke scripts third.",
                "can_enforce": False,
                "reason_unavailable": "established tool selected",
            },
        ],
        rejected_alternatives=["new tool", "bespoke script"],
        validation_criteria=["quality command passes before mutation"],
        rollback_criteria=["restore prior tool configuration"],
        predicted_success_metric=dict(SUCCESS_METRIC),
    )


def insert_finding(
    connection: sqlite3.Connection,
    finding_id: str,
    *,
    impact: int,
    last_seen_ns: int,
    detector_id: str = DETECTOR_ID,
) -> None:
    subject = {
        "tool_family": "shell",
        "failure_class": "not_found",
        "harnesses": ["claude-code", "codex_exec"],
        "tools": ["exec_command"],
        "examples": ["cat: <path>: No such file"],
        "impact": impact,
    }
    connection.execute(
        """
        INSERT INTO findings (
            id, fingerprint, category, trend_state, detector_id, detector_version,
            first_seen_ns, last_seen_ns, occurrence_count, canonical_task_count,
            local_day_count, entity_version, updated_at, subject
        ) VALUES (?, ?, 'tool_failure_cluster', 'actionable', ?, 1, 1, ?, 6, 3, 2, 1, 'now', ?)
        """,
        (finding_id, finding_id[0] * 64, detector_id, last_seen_ns, json.dumps(subject)),
    )
    connection.commit()


def facts_runner(
    workdir: str = "~/Projects/example", signature_rows: int = 2
) -> tuple[list[str], SqlRunner]:
    statements: list[str] = []

    def run(sql: str) -> str:
        statements.append(sql)
        if "GROUP BY workdir" in sql:
            return json.dumps({"workdir": workdir, "failures": 5, "tasks": 3}) + "\n"
        if "failure_signature AS signature" in sql:
            return "".join(
                json.dumps({"signature": f"sig-{index}-" + "x" * 400, "failures": 1}) + "\n"
                for index in range(signature_rows)
            )
        return ""

    return statements, run


def seed_applied_proposal(path: Path) -> None:
    applied = (datetime.now(UTC) - timedelta(days=30)).isoformat()
    with sqlite3.connect(path) as connection:
        connection.execute(
            """
            INSERT INTO findings (
                id, fingerprint, category, trend_state, detector_id, detector_version,
                first_seen_ns, last_seen_ns, occurrence_count, canonical_task_count,
                local_day_count, entity_version, updated_at, subject
            ) VALUES ('finding-1', ?, 'tool_failure', 'actionable', 'tool_failure', 1,
                1, 2, 3, 2, 2, 1, 'now', ?)
            """,
            ("f" * 64, json.dumps(_SUBJECT)),
        )
        connection.execute(
            "INSERT INTO proposals VALUES ('proposal-1', 'finding-1', 'applied', ?, ?, ?, 4)",
            (json.dumps({"predicted_success_metric": SUCCESS_METRIC}), applied, applied),
        )
        connection.execute(
            "INSERT INTO proposal_events VALUES ('event-1', 'proposal-1', 1, 'applied', '{}', ?)",
            (applied,),
        )
    connection.close()
