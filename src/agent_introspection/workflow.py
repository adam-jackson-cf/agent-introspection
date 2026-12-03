from __future__ import annotations

import sqlite3
from importlib.resources import files
from pathlib import Path

_REVIEW_SESSIONS_MIGRATED_DDL = """
CREATE TABLE review_sessions_migrated (
    id TEXT PRIMARY KEY,
    batch_id TEXT NOT NULL,
    nonce TEXT NOT NULL UNIQUE,
    schema_version INTEGER NOT NULL CHECK (schema_version > 0),
    purpose TEXT NOT NULL CHECK (purpose = 'proposal'),
    requested_model TEXT NOT NULL,
    requested_effort TEXT NOT NULL,
    ordered_candidate_ids_json TEXT NOT NULL CHECK (json_valid(ordered_candidate_ids_json)),
    payload_hash TEXT NOT NULL CHECK (length(payload_hash) = 64),
    byte_count INTEGER NOT NULL CHECK (byte_count >= 0),
    reserved_model_budget INTEGER NOT NULL CHECK (reserved_model_budget >= 0),
    status TEXT NOT NULL CHECK (status IN ('exported', 'imported', 'released')),
    entity_version INTEGER NOT NULL CHECK (entity_version > 0),
    created_at TEXT NOT NULL,
    imported_at TEXT
) STRICT
"""

_REVIEW_SESSIONS_COLUMNS = (
    "id, batch_id, nonce, schema_version, purpose, requested_model, requested_effort, "
    "ordered_candidate_ids_json, payload_hash, byte_count, reserved_model_budget, "
    "status, entity_version, created_at, imported_at"
)


def schema() -> str:
    return files("agent_introspection").joinpath("workflow.sql").read_text()


def _schema_sql(connection: sqlite3.Connection, object_type: str, name: str) -> str:
    row = connection.execute(
        "SELECT sql FROM sqlite_master WHERE type = ? AND name = ?",
        (object_type, name),
    ).fetchone()
    return str(row[0]) if row and row[0] else ""


def _migrate_review_sessions(connection: sqlite3.Connection) -> None:
    table_sql = _schema_sql(connection, "table", "review_sessions")
    trigger_sql = _schema_sql(connection, "trigger", "review_sessions_guard_update")
    if "'released'" in table_sql and "'released'" in trigger_sql:
        return
    if "'released'" not in table_sql:
        connection.execute("PRAGMA foreign_keys = OFF")
        committed = False
        try:
            connection.execute("BEGIN IMMEDIATE")
            connection.execute(_REVIEW_SESSIONS_MIGRATED_DDL)
            connection.execute(
                f"INSERT INTO review_sessions_migrated ({_REVIEW_SESSIONS_COLUMNS}) "
                f"SELECT {_REVIEW_SESSIONS_COLUMNS} FROM review_sessions"
            )
            connection.execute("DROP TABLE review_sessions")
            connection.execute("ALTER TABLE review_sessions_migrated RENAME TO review_sessions")
            connection.commit()
            committed = True
        finally:
            if not committed and connection.in_transaction:
                connection.rollback()
            connection.execute("PRAGMA foreign_keys = ON")
        connection.executescript(schema())
        return
    connection.execute("DROP TRIGGER IF EXISTS review_sessions_guard_update")
    connection.executescript(schema())


def connect_workflow(path: Path | str, *, busy_timeout_ms: int = 5000) -> sqlite3.Connection:
    if str(path) != ":memory:":
        Path(path).parent.mkdir(parents=True, exist_ok=True)
    connection = sqlite3.connect(path)
    connection.execute("PRAGMA foreign_keys = ON")
    connection.execute(f"PRAGMA busy_timeout = {int(busy_timeout_ms)}")
    connection.execute("PRAGMA journal_mode = DELETE")
    connection.executescript(schema())
    columns = {row[1] for row in connection.execute("PRAGMA table_info(findings)")}
    if "subject" not in columns:
        connection.execute(
            "ALTER TABLE findings ADD COLUMN subject TEXT NOT NULL DEFAULT '' "
            "CHECK (subject = '' OR json_valid(subject))"
        )
    _migrate_review_sessions(connection)
    return connection
