from __future__ import annotations

import hashlib
import json
import re
import sqlite3
import uuid
from collections.abc import Callable
from dataclasses import dataclass
from datetime import UTC, datetime
from typing import Any

from agent_introspection.facts import DATABASE, SqlRunner, enabled_filter
from agent_introspection.json_types import JsonObject

DETECTOR_ID = "facts.failure_cluster"
DETECTOR_VERSION = 1
CATEGORY = "tool_failure_cluster"
RETIRED_DETECTORS = (
    "tool_failure",
    "transport_instability",
    "repeated_attempt",
    "tool_loop",
    "facts.recurrence",
    "facts.repeated_correction",
)

EVALUATION_PATH = r"(^|\\W)(/private)?/(tmp|var/folders)(/|$|[^\\w.-])"
AUTOMATED_TEST_SESSION = (
    r"(?i)(^|[^a-z0-9])(pytest|ephemeral|slow[_-]?seam|smoke[_-]?test|e2e[_-]?test|test[_-]?session)"
    r"($|[^a-z0-9])"
)


def outside_evaluation(alias: str = "c.") -> str:
    return (
        f"NOT match({alias}workdir, '{EVALUATION_PATH}')"
        f" AND NOT match({alias}failure_signature, '{EVALUATION_PATH}')"
        f" AND NOT match({alias}session_id, '{AUTOMATED_TEST_SESSION}')"
        f" AND ({alias}harness, {alias}session_id) NOT IN (SELECT harness, session_id"
        f" FROM {DATABASE}.tool_calls_snapshot"
        " WHERE session_id != '' AND workdir != '' GROUP BY harness, session_id"
        f" HAVING min(match(workdir, '{EVALUATION_PATH}')) = 1)"
        f" AND NOT ({alias}harness = 'codex_exec'"
        f" AND ({alias}session_id = '' OR ({alias}harness, {alias}session_id) NOT IN ("
        f"SELECT harness, session_id FROM {DATABASE}.tool_calls_snapshot"
        " WHERE harness = 'codex_exec' AND session_id != '' AND workdir != ''"
        f" AND NOT match(workdir, '{EVALUATION_PATH}'))))"
    )


_LONDON_WEEK = "toDate({ts}, 'Europe/London') > toDate(now(), 'Europe/London') - 7"
GENERIC_CLASS = re.compile(
    r"^(\w+(Error|Exception)|Traceback \(most recent call last\):|Script (failed|error:?))$"
)

WINDOW_QUERY = f"""
WITH
    failed AS (
        SELECT c.harness AS harness, c.task_id AS task_id, c.ts AS ts,
            c.tool_family AS tool_family, c.failure_class AS failure_class,
            c.tool AS tool, c.failure_signature AS failure_signature
        FROM {DATABASE}.tool_calls_snapshot AS c
        WHERE {_LONDON_WEEK.format(ts="c.ts")} AND {enabled_filter("c.harness")}
            AND c.outcome = 'failed' AND c.failure_class != '' AND c.task_id != ''
            AND {outside_evaluation()}
    ),
    task_last_failure AS (
        SELECT harness, task_id,
            argMax((tool_family, failure_class), ts) AS last_cluster
        FROM failed
        GROUP BY harness, task_id
    )
SELECT f.tool_family AS tool_family, f.failure_class AS failure_class,
    count() AS occurrences, uniqExact(f.harness, f.task_id) AS tasks,
    uniqExact(toDate(f.ts, 'Europe/London')) AS days,
    uniqExactIf(
        (f.harness, f.task_id),
        t.clean_completion = 0 AND lf.last_cluster = (f.tool_family, f.failure_class)
    ) AS unclean_tasks,
    arraySort(groupUniqArray(f.harness)) AS harnesses,
    arraySort(groupUniqArray(f.tool)) AS tools,
    arraySort(topK(3)(f.failure_signature)) AS examples,
    toUnixTimestamp64Nano(min(f.ts)) AS first_seen_ns,
    toUnixTimestamp64Nano(max(f.ts)) AS last_seen_ns
FROM failed AS f
LEFT JOIN {DATABASE}.task_outcomes_snapshot AS t
    ON t.harness = f.harness AND t.task_id = f.task_id
INNER JOIN task_last_failure AS lf
    ON lf.harness = f.harness AND lf.task_id = f.task_id
GROUP BY f.tool_family, f.failure_class
HAVING tasks >= 2
FORMAT JSONEachRow
"""

type SubjectBuilder = Callable[[JsonObject], JsonObject]


@dataclass(frozen=True)
class Detector:
    detector_id: str
    category: str
    query: str
    key_fields: tuple[str, str]
    subject: SubjectBuilder


def impact(tasks: int, causal_unclean_tasks: int) -> int:
    return tasks + causal_unclean_tasks


def _failure_subject(row: dict[str, Any]) -> dict[str, Any]:
    return {
        "tool_family": row["tool_family"],
        "failure_class": row["failure_class"],
        "harnesses": row["harnesses"],
        "tools": row["tools"],
        "examples": row["examples"],
        "impact": impact(int(row["tasks"]), int(row["unclean_tasks"])),
        "generic": GENERIC_CLASS.match(str(row["failure_class"])) is not None,
    }


DETECTORS = (
    Detector(
        DETECTOR_ID, CATEGORY, WINDOW_QUERY, ("tool_family", "failure_class"), _failure_subject
    ),
)


def fingerprint(first: str, second: str, detector_id: str = DETECTOR_ID) -> str:
    return hashlib.sha256(f"{detector_id}\0{first}\0{second}".encode()).hexdigest()


def trend_state(occurrences: int, tasks: int, days: int, *, generic: bool = False) -> str:
    if generic:
        return "emerging"
    actionable = (occurrences >= 3 and tasks >= 2 and days >= 2) or (
        occurrences >= 5 and tasks >= 3
    )
    return "actionable" if actionable else "emerging"


def _key(detector: Detector, row: dict[str, Any]) -> str:
    first, second = detector.key_fields
    return fingerprint(str(row[first]), str(row[second]), detector.detector_id)


def _upsert(
    connection: sqlite3.Connection, detector: Detector, row: dict[str, Any], now: str
) -> str:
    key = _key(detector, row)
    fields = detector.subject(row)
    state = trend_state(
        int(row["occurrences"]),
        int(row["tasks"]),
        int(row["days"]),
        generic=bool(fields.get("generic")),
    )
    subject = json.dumps(fields, sort_keys=True)
    values = (
        state,
        int(row["last_seen_ns"]),
        int(row["occurrences"]),
        int(row["tasks"]),
        int(row["days"]),
        subject,
    )
    existing = connection.execute(
        "SELECT trend_state, last_seen_ns, occurrence_count, canonical_task_count, "
        "local_day_count, subject FROM findings WHERE fingerprint = ?",
        (key,),
    ).fetchone()
    if existing is None:
        connection.execute(
            """
            INSERT INTO findings (
                id, fingerprint, category, trend_state, detector_id, detector_version,
                first_seen_ns, last_seen_ns, occurrence_count, canonical_task_count,
                local_day_count, entity_version, updated_at, subject
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)
            """,
            (
                str(uuid.uuid4()),
                key,
                detector.category,
                state,
                detector.detector_id,
                DETECTOR_VERSION,
                int(row["first_seen_ns"]),
                *values[1:5],
                now,
                subject,
            ),
        )
        return "created"
    if tuple(existing) == values:
        return "unchanged"
    connection.execute(
        """
        UPDATE findings SET trend_state = ?, last_seen_ns = ?, occurrence_count = ?,
            canonical_task_count = ?, local_day_count = ?, subject = ?,
            first_seen_ns = MIN(first_seen_ns, ?), entity_version = entity_version + 1,
            updated_at = ?
        WHERE fingerprint = ?
        """,
        (*values, int(row["first_seen_ns"]), now, key),
    )
    return "updated"


def _mark_dormant(connection: sqlite3.Connection, keys: list[str], now: str) -> None:
    for key in keys:
        connection.execute(
            "UPDATE findings SET trend_state = 'dormant', occurrence_count = 0, "
            "canonical_task_count = 0, local_day_count = 0, "
            "entity_version = entity_version + 1, updated_at = ? WHERE fingerprint = ?",
            (now, key),
        )


def _stale(connection: sqlite3.Connection, seen: set[str]) -> list[str]:
    detectors = (*(detector.detector_id for detector in DETECTORS), *RETIRED_DETECTORS)
    return [
        key
        for (key,) in connection.execute(
            f"SELECT fingerprint FROM findings WHERE detector_id IN "
            f"({', '.join('?' for _ in detectors)}) AND is_active = 1 "
            "AND trend_state != 'dormant'",
            detectors,
        )
        if key not in seen
    ]


def refresh(run: SqlRunner, connection: sqlite3.Connection) -> dict[str, int]:
    now = datetime.now(UTC).isoformat()
    outcomes = {"created": 0, "updated": 0, "unchanged": 0, "dormant": 0}
    windows = [
        (detector, [json.loads(line) for line in run(detector.query).splitlines() if line])
        for detector in DETECTORS
    ]
    seen = {_key(detector, row) for detector, rows in windows for row in rows}
    with connection:
        for detector, rows in windows:
            for row in rows:
                outcomes[_upsert(connection, detector, row, now)] += 1
        stale = _stale(connection, seen)
        _mark_dormant(connection, stale, now)
        outcomes["dormant"] = len(stale)
    actionable = connection.execute(
        "SELECT count(*) FROM findings WHERE detector_id = ? AND trend_state = 'actionable'"
        " AND is_active = 1",
        (DETECTOR_ID,),
    ).fetchone()[0]
    return {**outcomes, "actionable": int(actionable)}
