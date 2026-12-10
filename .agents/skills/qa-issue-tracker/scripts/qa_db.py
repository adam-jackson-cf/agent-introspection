#!/usr/bin/env python3
"""Deterministic SQLite issue-tracker CLI for browser-qa and data-qa roles."""

from __future__ import annotations

import argparse
import datetime as dt
import json
import sqlite3
import sys
import tempfile
from pathlib import Path
from typing import Any

SKILL_DIR = Path(__file__).resolve().parent.parent
REPO_ROOT = SKILL_DIR.parents[2]
DEFAULT_DB = REPO_ROOT / ".qa" / "issues.sqlite3"
SCHEMA_PATH = SKILL_DIR / "assets" / "schema.sql"

SOURCE_ROLES = ("browser-qa", "data-qa")
CATEGORIES = (
    "runtime-error",
    "interaction-bug",
    "layout-visual",
    "data-inconsistency",
    "missing-data",
    "facts-health",
    "surface-gap",
)
SEVERITIES = ("P0", "P1", "P2", "P3")
STATUSES = (
    "open",
    "triaged",
    "in-progress",
    "fixed",
    "verified",
    "wont-fix",
    "duplicate",
)
RESOLVED_STATUSES = {"fixed", "verified", "wont-fix", "duplicate"}


def _utc_now() -> str:
    return dt.datetime.now(dt.UTC).replace(microsecond=0).isoformat().replace("+00:00", "Z")


def _connect(db_path: Path) -> sqlite3.Connection:
    db_path.parent.mkdir(parents=True, exist_ok=True)
    conn = sqlite3.connect(str(db_path), timeout=30.0)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA busy_timeout = 30000;")
    conn.execute("PRAGMA foreign_keys = ON;")
    conn.execute("PRAGMA journal_mode = WAL;")
    return conn


def init_db(db_path: Path) -> bool:
    """Create the local .qa directory and SQLite DB on first run (idempotent).

    Returns True when a new database file was created, False when already present.
    """
    created = not db_path.exists()
    db_path.parent.mkdir(parents=True, exist_ok=True)
    schema = SCHEMA_PATH.read_text(encoding="utf-8")
    with _connect(db_path) as conn:
        conn.executescript(schema)
    return created


def ensure_initialized(db_path: Path) -> bool:
    """Auto-instantiate the local .qa directory and DB on first command run."""
    return init_db(db_path)


def _encode_list(items: list[str] | None) -> str:
    return json.dumps(items or [])


def _row_to_dict(row: sqlite3.Row) -> dict[str, Any]:
    data = dict(row)
    for key in ("evidence_paths", "suspected_files"):
        raw = data.get(key)
        if isinstance(raw, str):
            try:
                data[key] = json.loads(raw)
            except json.JSONDecodeError:
                data[key] = [raw] if raw else []
    return data


def _record_event(
    conn: sqlite3.Connection,
    issue_id: int,
    event_type: str,
    actor: str,
    note: str,
) -> None:
    conn.execute(
        "INSERT INTO issue_events (issue_id, event_type, actor, note, created_at) "
        "VALUES (?, ?, ?, ?, ?)",
        (issue_id, event_type, actor, note, _utc_now()),
    )


def add_issue(db_path: Path, args: argparse.Namespace) -> int:
    ensure_initialized(db_path)
    now = _utc_now()
    fingerprint = (args.fingerprint or "").strip() or None
    evidence = _encode_list(args.evidence)
    suspected = _encode_list(args.suspected_file)

    with _connect(db_path) as conn:
        if fingerprint is not None:
            existing = conn.execute(
                "SELECT * FROM issues WHERE fingerprint = ?", (fingerprint,)
            ).fetchone()
            if existing is not None:
                issue_id = int(existing["id"])
                new_status = (
                    "open" if existing["status"] in {"fixed", "verified"} else existing["status"]
                )
                conn.execute(
                    "UPDATE issues SET last_seen_at = ?, updated_at = ?, status = ?, "
                    "observed = CASE WHEN ? != '' THEN ? ELSE observed END WHERE id = ?",
                    (now, now, new_status, args.observed, args.observed, issue_id),
                )
                note = "Re-observed during QA run"
                if new_status != existing["status"]:
                    note = f"Reopened from {existing['status']} on repeat sighting"
                _record_event(conn, issue_id, "seen", args.source_role, note)
                updated = conn.execute("SELECT * FROM issues WHERE id = ?", (issue_id,)).fetchone()
                print(json.dumps({"action": "deduped", "issue": _row_to_dict(updated)}, indent=2))
                return 0

        cur = conn.execute(
            """
            INSERT INTO issues (
              fingerprint, source_role, category, severity, status,
              title, summary, route_or_surface, scope_params, repro_steps,
              expected, observed, evidence_paths, suspected_files,
              created_at, updated_at, last_seen_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                fingerprint,
                args.source_role,
                args.category,
                args.severity,
                args.status,
                args.title,
                args.summary,
                args.route,
                args.scope,
                args.repro,
                args.expected,
                args.observed,
                evidence,
                suspected,
                now,
                now,
                now,
            ),
        )
        issue_id = int(cur.lastrowid or 0)
        _record_event(conn, issue_id, "created", args.source_role, args.title)
        row = conn.execute("SELECT * FROM issues WHERE id = ?", (issue_id,)).fetchone()
        print(json.dumps({"action": "created", "issue": _row_to_dict(row)}, indent=2))
        return 0


def update_issue(db_path: Path, args: argparse.Namespace) -> int:
    ensure_initialized(db_path)
    now = _utc_now()
    updates: list[str] = ["updated_at = ?"]
    params: list[Any] = [now]
    changes: list[str] = []

    scalar_fields = (
        ("status", args.status),
        ("severity", args.severity),
        ("category", args.category),
        ("title", args.title),
        ("summary", args.summary),
        ("route_or_surface", args.route),
        ("scope_params", args.scope),
        ("repro_steps", args.repro),
        ("expected", args.expected),
        ("observed", args.observed),
        ("resolution_note", args.resolution_note),
        ("fix_commit", args.fix_commit),
    )
    for col, val in scalar_fields:
        if val is not None:
            updates.append(f"{col} = ?")
            params.append(val)
            changes.append(f"{col}={val}")

    if args.evidence is not None:
        updates.append("evidence_paths = ?")
        params.append(_encode_list(args.evidence))
        changes.append("evidence_paths updated")
    if args.suspected_file is not None:
        updates.append("suspected_files = ?")
        params.append(_encode_list(args.suspected_file))
        changes.append("suspected_files updated")
    if args.status is not None:
        if args.status in RESOLVED_STATUSES:
            updates.append("resolved_at = ?")
            params.append(now)
        else:
            updates.append("resolved_at = NULL")
    if args.touch:
        updates.append("last_seen_at = ?")
        params.append(now)
        changes.append("last_seen_at touched")

    if len(updates) == 1:
        print("No fields specified to update.", file=sys.stderr)
        return 2

    with _connect(db_path) as conn:
        existing = conn.execute("SELECT id FROM issues WHERE id = ?", (args.id,)).fetchone()
        if existing is None:
            print(f"Issue not found: id={args.id}", file=sys.stderr)
            return 2
        params.append(args.id)
        conn.execute(f"UPDATE issues SET {', '.join(updates)} WHERE id = ?", params)
        note = args.note or "; ".join(changes)
        _record_event(conn, args.id, "updated", args.actor, note)
        row = conn.execute("SELECT * FROM issues WHERE id = ?", (args.id,)).fetchone()
        print(json.dumps({"action": "updated", "issue": _row_to_dict(row)}, indent=2))
        return 0


def delete_issue(db_path: Path, args: argparse.Namespace) -> int:
    ensure_initialized(db_path)
    with _connect(db_path) as conn:
        existing = conn.execute("SELECT * FROM issues WHERE id = ?", (args.id,)).fetchone()
        if existing is None:
            print(f"Issue not found: id={args.id}", file=sys.stderr)
            return 2
        conn.execute("DELETE FROM issues WHERE id = ?", (args.id,))
        print(
            json.dumps({"action": "deleted", "id": args.id, "title": existing["title"]}, indent=2)
        )
        return 0


def get_issue(db_path: Path, args: argparse.Namespace) -> int:
    ensure_initialized(db_path)
    with _connect(db_path) as conn:
        row = conn.execute("SELECT * FROM issues WHERE id = ?", (args.id,)).fetchone()
        if row is None:
            print(f"Issue not found: id={args.id}", file=sys.stderr)
            return 2
        events = [
            dict(ev)
            for ev in conn.execute(
                "SELECT id, event_type, actor, note, created_at FROM issue_events "
                "WHERE issue_id = ? ORDER BY id ASC",
                (args.id,),
            ).fetchall()
        ]
        payload = _row_to_dict(row)
        payload["events"] = events
        print(json.dumps(payload, indent=2))
        return 0


def list_issues(db_path: Path, args: argparse.Namespace) -> int:
    ensure_initialized(db_path)
    where: list[str] = []
    params: list[Any] = []
    if args.status:
        where.append("status = ?")
        params.append(args.status)
    if args.source_role:
        where.append("source_role = ?")
        params.append(args.source_role)
    if args.category:
        where.append("category = ?")
        params.append(args.category)
    if args.severity:
        where.append("severity = ?")
        params.append(args.severity)
    if args.route:
        where.append("route_or_surface LIKE ?")
        params.append(f"%{args.route}%")

    sql = "SELECT * FROM issues"
    if where:
        sql += " WHERE " + " AND ".join(where)
    order_by = (
        " ORDER BY CASE severity WHEN 'P0' THEN 0 WHEN 'P1' THEN 1 "
        "WHEN 'P2' THEN 2 ELSE 3 END, id DESC"
    )
    sql += order_by

    with _connect(db_path) as conn:
        rows = [_row_to_dict(r) for r in conn.execute(sql, params).fetchall()]

    if args.json:
        print(json.dumps(rows, indent=2))
        return 0

    if not rows:
        print("No matching QA issues.")
        return 0

    header = (
        f"{'ID':>4}  {'SEV':<3}  {'STATUS':<11}  {'ROLE':<10}  "
        f"{'CATEGORY':<18}  {'ROUTE':<24}  TITLE"
    )
    print(header)
    for r in rows:
        route = (r["route_or_surface"] or "-")[:24]
        print(
            f"{r['id']:>4}  {r['severity']:<3}  {r['status']:<11}  "
            f"{r['source_role']:<10}  {r['category']:<18}  {route:<24}  {r['title']}"
        )
    return 0


def _selftest_add_and_dedup(db: Path, failures: list[str]) -> None:
    rc = main(["qa_db.py", "--db", str(db), "list"])
    if rc != 0 or not db.exists():
        failures.append(f"auto-instantiation on first run failed rc={rc} exists={db.exists()}")

    add_args = [
        "qa_db.py",
        "--db",
        str(db),
        "add",
        "--source-role",
        "browser-qa",
        "--category",
        "layout-visual",
        "--severity",
        "P2",
        "--fingerprint",
        "browser:overview:test-fp",
        "--title",
        "Sample layout issue",
        "--summary",
        "Card wraps at 1024px",
        "--route",
        "/overview",
        "--scope",
        "range=14&viewport=1024",
        "--repro",
        "Open /overview at 1024x900",
        "--expected",
        "0px overflow",
        "--observed",
        "12px overflow",
        "--evidence",
        "captures/step1.png",
        "--suspected-file",
        "dashboard/src/views/Overview.tsx",
    ]
    if main(add_args) != 0:
        failures.append("add failed")

    dedup_args = [
        "qa_db.py",
        "--db",
        str(db),
        "add",
        "--source-role",
        "browser-qa",
        "--category",
        "layout-visual",
        "--severity",
        "P2",
        "--fingerprint",
        "browser:overview:test-fp",
        "--title",
        "Sample layout issue",
        "--summary",
        "Card wraps at 1024px",
        "--observed",
        "14px overflow",
    ]
    if main(dedup_args) != 0:
        failures.append("dedup add failed")

    with _connect(db) as conn:
        count = conn.execute("SELECT COUNT(*) FROM issues").fetchone()[0]
        obs = conn.execute("SELECT observed FROM issues WHERE id = 1").fetchone()[0]
        if count != 1 or obs != "14px overflow":
            failures.append(f"dedup state wrong: count={count} obs={obs}")


def _selftest_update_reopen_delete(db: Path, failures: list[str]) -> None:
    upd_args = [
        "qa_db.py",
        "--db",
        str(db),
        "update",
        "--id",
        "1",
        "--status",
        "fixed",
        "--actor",
        "fixer-agent",
        "--resolution-note",
        "Adjusted grid track minmax",
        "--fix-commit",
        "abc1234",
    ]
    if main(upd_args) != 0:
        failures.append("update failed")

    with _connect(db) as conn:
        row = conn.execute(
            "SELECT status, fix_commit, resolved_at FROM issues WHERE id = 1"
        ).fetchone()
        ev_count = conn.execute("SELECT COUNT(*) FROM issue_events WHERE issue_id = 1").fetchone()[
            0
        ]
        if row["status"] != "fixed" or row["fix_commit"] != "abc1234" or not row["resolved_at"]:
            failures.append(f"update state wrong: {dict(row)}")
        if ev_count != 3:
            failures.append(f"expected 3 events got {ev_count}")

    reopen_args = [
        "qa_db.py",
        "--db",
        str(db),
        "add",
        "--source-role",
        "browser-qa",
        "--category",
        "layout-visual",
        "--severity",
        "P2",
        "--fingerprint",
        "browser:overview:test-fp",
        "--title",
        "Sample layout issue",
        "--summary",
        "Reappeared",
    ]
    main(reopen_args)
    with _connect(db) as conn:
        st = conn.execute("SELECT status FROM issues WHERE id = 1").fetchone()[0]
        if st != "open":
            failures.append(f"expected reopen to open, got {st}")

    if main(["qa_db.py", "--db", str(db), "delete", "--id", "1"]) != 0:
        failures.append("delete failed")
    if main(["qa_db.py", "--db", str(db), "get", "--id", "1"]) != 2:
        failures.append("expected exit 2 for deleted id")


def run_selftest() -> int:
    failures: list[str] = []
    with tempfile.TemporaryDirectory() as td:
        db = Path(td) / ".qa" / "issues.sqlite3"
        _selftest_add_and_dedup(db, failures)
        _selftest_update_reopen_delete(db, failures)

    if failures:
        for item in failures:
            print(f"FAIL: {item}", file=sys.stderr)
        print(f"qa_db selftest: {len(failures)} failed")
        return 1
    print("qa_db selftest: 0 failed")
    return 0


def _build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(description="Manage QA issues in SQLite.")
    parser.add_argument(
        "--db",
        default=str(DEFAULT_DB),
        help="Path to SQLite database file (defaults to <repo-root>/.qa/issues.sqlite3)",
    )
    sub = parser.add_subparsers(dest="cmd", required=True)

    sub.add_parser(
        "init", help="Create .qa/ and initialize the SQLite database schema (idempotent)"
    )
    sub.add_parser("selftest", help="Run built-in deterministic self-test")

    p_add = sub.add_parser("add", help="Add a new QA issue (or dedup by fingerprint)")
    p_add.add_argument("--source-role", required=True, choices=SOURCE_ROLES)
    p_add.add_argument("--category", required=True, choices=CATEGORIES)
    p_add.add_argument("--severity", required=True, choices=SEVERITIES)
    p_add.add_argument("--status", default="open", choices=STATUSES)
    p_add.add_argument("--fingerprint", default="", help="Optional stable dedup key")
    p_add.add_argument("--title", required=True)
    p_add.add_argument("--summary", required=True)
    p_add.add_argument("--route", default="", help="Route URL, CLI command, or facts view")
    p_add.add_argument("--scope", default="", help="Active filters, window, or viewport")
    p_add.add_argument("--repro", default="", help="Reproducible click path, CLI cmd, or SQL")
    p_add.add_argument("--expected", default="")
    p_add.add_argument("--observed", default="")
    p_add.add_argument(
        "--evidence", action="append", default=[], help="Screenshot or log path (repeatable)"
    )
    p_add.add_argument(
        "--suspected-file", action="append", default=[], help="Suspected source file (repeatable)"
    )

    p_upd = sub.add_parser("update", help="Update an existing QA issue by ID")
    p_upd.add_argument("--id", required=True, type=int)
    p_upd.add_argument("--actor", default="qa-agent", help="Role or agent applying update")
    p_upd.add_argument("--note", default="", help="Optional audit event note")
    p_upd.add_argument("--status", choices=STATUSES)
    p_upd.add_argument("--severity", choices=SEVERITIES)
    p_upd.add_argument("--category", choices=CATEGORIES)
    p_upd.add_argument("--title")
    p_upd.add_argument("--summary")
    p_upd.add_argument("--route")
    p_upd.add_argument("--scope")
    p_upd.add_argument("--repro")
    p_upd.add_argument("--expected")
    p_upd.add_argument("--observed")
    p_upd.add_argument("--evidence", action="append", default=None)
    p_upd.add_argument("--suspected-file", action="append", default=None)
    p_upd.add_argument("--resolution-note")
    p_upd.add_argument("--fix-commit")
    p_upd.add_argument("--touch", action="store_true", help="Refresh last_seen_at timestamp")

    p_del = sub.add_parser("delete", help="Delete a QA issue by ID")
    p_del.add_argument("--id", required=True, type=int)

    p_get = sub.add_parser("get", help="Show full issue details and audit events")
    p_get.add_argument("--id", required=True, type=int)

    p_list = sub.add_parser("list", help="List QA issues with optional filters")
    p_list.add_argument("--status", choices=STATUSES)
    p_list.add_argument("--source-role", choices=SOURCE_ROLES)
    p_list.add_argument("--category", choices=CATEGORIES)
    p_list.add_argument("--severity", choices=SEVERITIES)
    p_list.add_argument("--route", default="")
    p_list.add_argument("--json", action="store_true")

    return parser


def _init_cmd(db_path: Path, _args: argparse.Namespace) -> int:
    created = init_db(db_path)
    verb = "Created" if created else "Verified existing"
    print(f"{verb} QA database at {db_path}")
    return 0


def main(argv: list[str]) -> int:
    if len(argv) >= 2 and argv[1] == "selftest":
        return run_selftest()
    parser = _build_parser()
    args = parser.parse_args(argv[1:])
    if args.cmd == "selftest":
        return run_selftest()
    handlers = {
        "init": _init_cmd,
        "add": add_issue,
        "update": update_issue,
        "delete": delete_issue,
        "get": get_issue,
        "list": list_issues,
    }
    handler = handlers.get(args.cmd)
    return handler(Path(args.db), args) if handler else 2


if __name__ == "__main__":
    raise SystemExit(main(sys.argv))
