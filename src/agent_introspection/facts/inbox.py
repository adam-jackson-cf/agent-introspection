from __future__ import annotations

import json
from typing import Any

from agent_introspection.facts import store as facts

type Row = dict[str, Any]

_STRUCTURES = {
    "prompt_labels": (
        "harness String, session_id String, prompt_key String, prompt_id String, "
        "ts DateTime64(9, 'UTC'), prompt_length UInt32, attempts UInt8, "
        "classified_at DateTime64(3, 'UTC'), status String, reason String, "
        "task_type String, task_type_confidence Float32, correction Float32, "
        "correction_kind String, sentiment String, sentiment_confidence Float32, "
        "proactive_gap Float32, handoff_intent String, handoff_any_fits Float32, "
        "prompt_specificity UInt8, prompt_specificity_score Float32, "
        "complexity UInt8, complexity_score Float32, "
        "rework_severity UInt8, rework_severity_score Float32, "
        "friction_target String, friction_target_confidence Float32, "
        "classifier_model String, classifier_version UInt16, question_version String, "
        "cost_usd Float64, latency_ms UInt32"
    ),
}


def insert_statements(table: str, rows: list[Row]) -> list[str]:
    structure = f"{facts.sql_string(_STRUCTURES[table])}, " if table in _STRUCTURES else ""
    columns = ", ".join(rows[0])
    return [
        f"INSERT INTO {facts.DATABASE}.{table} ({columns}) "
        f"SELECT {columns} FROM format(JSONEachRow, {structure}"
        + facts.sql_string("\n".join(chunk))
        + ") SETTINGS date_time_input_format = 'best_effort'"
        for chunk in facts.insert_chunks([json.dumps(row) for row in rows])
    ]
