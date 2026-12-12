from __future__ import annotations

import json
import os
import subprocess
from dataclasses import replace
from datetime import UTC, datetime, timedelta
from importlib.resources import files
from pathlib import Path
from typing import Any

import pytest

from agent_introspection.cli import EXIT_CONFIG, EXIT_VALIDATION, main
from agent_introspection.facts import backup as facts_backup, store as facts
from agent_introspection.host import doctor
from tests.support.cli_config import clickhouse_machine, config_file
from tests.support.doctor_machine import build_machine, one

CONTAINER_SETTING = "AGENT_INTROSPECTION_TEST_CLICKHOUSE"
FIXED_NOW = datetime(2026, 12, 3, 21, 0, 0, tzinfo=UTC)


def _sample_rows() -> dict[str, list[dict[str, Any]]]:
    return {
        "spans": [
            {
                "harness": "claude-code",
                "ts": "2026-06-01 10:00:00.000000000",
                "trace_id": "t1",
                "span_id": "s1",
                "parent_span_id": "",
                "name": "tool",
                "duration_ns": "100",
                "has_error": False,
                "status_code": "OK",
                "status_message": "",
                "attrs_string": {"k": "v;with;semicolon"},
                "attrs_number": {"n": 1.5},
                "attrs_bool": {"b": True},
                "loaded_at": "2026-06-01 10:01:00.000",
            },
            {
                "harness": "codex_cli_rs",
                "ts": "2026-07-15 12:30:00.000000000",
                "trace_id": "t2",
                "span_id": "s2",
                "parent_span_id": "s1",
                "name": "model",
                "duration_ns": "250",
                "has_error": False,
                "status_code": "OK",
                "status_message": "",
                "attrs_string": {},
                "attrs_number": {},
                "attrs_bool": {},
                "loaded_at": "2026-07-15 12:31:00.000",
            },
        ],
        "logs": [
            {
                "harness": "claude-code",
                "ts": "2026-06-02 09:00:00.000000000",
                "log_id": "l1",
                "trace_id": "t1",
                "span_id": "s1",
                "event_name": "user_prompt",
                "severity": "INFO",
                "attrs_string": {"text": "hello"},
                "attrs_number": {},
                "attrs_bool": {},
                "loaded_at": "2026-06-02 09:01:00.000",
            }
        ],
        "hook_events": [
            {
                "event_id": "e1",
                "producer": "claude-code",
                "session_id": "sess-1",
                "event_type": "Stop",
                "occurred_at": "2026-06-03 08:00:00.000000",
                "attrs_string": {"cwd": "/repo"},
                "attrs_number": {"turn": 1.0},
                "loaded_at": "2026-06-03 08:01:00.000",
                "host": "workstation",
            }
        ],
        "prompt_labels": [],
    }


def _fake_export_runner(
    tables: dict[str, list[dict[str, Any]]],
) -> tuple[list[str], facts.SqlRunner]:
    queries: list[str] = []

    def run(sql: str) -> str:
        queries.append(sql)
        for table in facts_backup.BACKUP_TABLES:
            if f"FROM introspection.{table.name} FINAL" in sql and sql.startswith("SELECT *"):
                return "\n".join(json.dumps(row) for row in tables.get(table.name, []))
        return ""

    return queries, run


def _fake_bounds_runner(
    bounds: dict[str, tuple[int, datetime]],
    protected_counts: dict[str, int] | None = None,
) -> facts.SqlRunner:
    def run(sql: str) -> str:
        if "oldest_ts" in sql:
            lines = [
                json.dumps({
                    "table": table,
                    "rows": str(rows),
                    "oldest_ts": str(int(oldest.timestamp())),
                })
                for table, (rows, oldest) in bounds.items()
            ]
            return "\n".join(lines)
        if protected_counts is not None and "SELECT table, rows FROM" in sql:
            return "\n".join(
                json.dumps({"table": table, "rows": str(rows)})
                for table, rows in protected_counts.items()
            )
        return ""

    return run


def test_backup_exports_all_raw_tables_with_deterministic_manifest(tmp_path: Path) -> None:
    queries, run = _fake_export_runner(_sample_rows())
    target = tmp_path / "backup"

    summary = facts_backup.backup(run, target, older_than_days=90, now=FIXED_NOW)

    assert summary == {
        "backup_dir": str(target.resolve()),
        "manifest": str((target / "manifest.json").resolve()),
        "schema_version": facts_backup.SCHEMA_VERSION,
        "created_at": "2026-12-03T21:00:00Z",
        "cutoff_utc": "2026-09-04T21:00:00Z",
        "older_than_days": 90,
        "rows": {"spans": 2, "logs": 1, "hook_events": 1, "prompt_labels": 0},
        "total_rows": 4,
    }
    assert len(queries) == 4
    assert any(
        "hook_events FINAL WHERE occurred_at < toDateTime64('2026-09-04 21:00:00', 6" in q
        for q in queries
    )
    assert any("spans FINAL WHERE ts < toDateTime64('2026-09-04 21:00:00', 9" in q for q in queries)

    manifest_text = (target / "manifest.json").read_text(encoding="utf-8")
    manifest = json.loads(manifest_text)
    assert manifest_text == json.dumps(manifest, indent=2, sort_keys=True) + "\n"
    assert manifest["schema_version"] == facts_backup.SCHEMA_VERSION
    assert manifest["cutoff_utc"] == "2026-09-04T21:00:00Z"
    assert manifest["tables"] == [
        {"file": "spans.jsonl", "name": "spans", "rows": 2, "time_column": "ts"},
        {"file": "logs.jsonl", "name": "logs", "rows": 1, "time_column": "ts"},
        {
            "file": "hook_events.jsonl",
            "name": "hook_events",
            "rows": 1,
            "time_column": "occurred_at",
        },
        {"file": "prompt_labels.jsonl", "name": "prompt_labels", "rows": 0, "time_column": "ts"},
    ]
    assert len((target / "spans.jsonl").read_text().splitlines()) == 2
    assert (target / "prompt_labels.jsonl").read_text() == ""


def test_backup_rejects_negative_older_than_days(tmp_path: Path) -> None:
    _, run = _fake_export_runner({})
    with pytest.raises(facts_backup.BackupError, match="non-negative integer"):
        facts_backup.backup(run, tmp_path / "backup", older_than_days=-1, now=FIXED_NOW)


def test_backup_preserves_previous_generation_when_rerun_fails_mid_export(tmp_path: Path) -> None:
    target = tmp_path / "backup"
    original = _sample_rows()
    _, first_run = _fake_export_runner(original)
    facts_backup.backup(first_run, target, older_than_days=90, now=FIXED_NOW)
    original_spans = (target / "spans.jsonl").read_text()
    original_manifest = (target / "manifest.json").read_text()

    replacement_span = {**original["spans"][0], "span_id": "new-span-that-must-not-publish"}

    def failing_run(sql: str) -> str:
        if "FROM introspection.spans FINAL" in sql:
            return json.dumps(replacement_span)
        if "FROM introspection.logs FINAL" in sql:
            raise RuntimeError("clickhouse disconnected mid-backup")
        return ""

    later = FIXED_NOW + timedelta(days=1)
    with pytest.raises(RuntimeError, match="disconnected mid-backup"):
        facts_backup.backup(failing_run, target, older_than_days=90, now=later)

    assert (target / "spans.jsonl").read_text() == original_spans
    assert (target / "manifest.json").read_text() == original_manifest
    assert not any(child.name.startswith(".backup-staging-") for child in target.iterdir())
    restored = facts_backup.restore(lambda _sql: "", target)
    assert restored["rows"] == {"spans": 2, "logs": 1, "hook_events": 1, "prompt_labels": 0}


def test_restore_validates_and_inserts_idempotently(tmp_path: Path) -> None:
    _, export_run = _fake_export_runner(_sample_rows())
    backup_dir = tmp_path / "backup"
    facts_backup.backup(export_run, backup_dir, older_than_days=90, now=FIXED_NOW)

    inserted: list[str] = []

    def restore_run(sql: str) -> str:
        inserted.append(sql)
        return ""

    first = facts_backup.restore(restore_run, backup_dir)
    second = facts_backup.restore(restore_run, backup_dir)

    assert (
        first
        == second
        == {
            "source_dir": str(backup_dir.resolve()),
            "schema_version": facts_backup.SCHEMA_VERSION,
            "cutoff_utc": "2026-09-04T21:00:00Z",
            "rows": {"spans": 2, "logs": 1, "hook_events": 1, "prompt_labels": 0},
            "total_rows": 4,
        }
    )
    # 3 non-empty tables per restore call; prompt_labels has 0 rows so no INSERT needed
    assert len(inserted) == 6
    assert inserted[0].startswith("INSERT INTO introspection.spans FORMAT JSONEachRow\n")
    assert inserted[1].startswith("INSERT INTO introspection.logs FORMAT JSONEachRow\n")
    assert inserted[2].startswith("INSERT INTO introspection.hook_events FORMAT JSONEachRow\n")
    assert inserted[:3] == inserted[3:]


def test_restore_rejects_missing_or_corrupt_artifacts_before_touching_clickhouse(
    tmp_path: Path,
) -> None:
    touched: list[str] = []

    def run(sql: str) -> str:
        touched.append(sql)
        return ""

    # Missing directory
    with pytest.raises(facts_backup.BackupError, match="does not exist"):
        facts_backup.restore(run, tmp_path / "nope")

    # Missing manifest
    empty_dir = tmp_path / "empty"
    empty_dir.mkdir()
    with pytest.raises(facts_backup.BackupError, match="manifest not found"):
        facts_backup.restore(run, empty_dir)

    # Corrupt manifest JSON
    corrupt_dir = tmp_path / "corrupt"
    corrupt_dir.mkdir()
    (corrupt_dir / "manifest.json").write_text("{not json")
    with pytest.raises(facts_backup.BackupError, match="unreadable"):
        facts_backup.restore(run, corrupt_dir)

    # Unsupported schema version
    bad_schema = tmp_path / "bad_schema"
    bad_schema.mkdir()
    (bad_schema / "manifest.json").write_text(json.dumps({"schema_version": "other/99"}))
    with pytest.raises(facts_backup.BackupError, match="unsupported backup schema_version"):
        facts_backup.restore(run, bad_schema)

    # Unknown table name
    bad_table = tmp_path / "bad_table"
    bad_table.mkdir()
    (bad_table / "manifest.json").write_text(
        json.dumps({
            "schema_version": facts_backup.SCHEMA_VERSION,
            "created_at": "2026-12-03T21:00:00Z",
            "cutoff_utc": "2026-09-04T21:00:00Z",
            "tables": [{"name": "users; DROP TABLE spans", "file": "x.jsonl", "rows": 0}],
        })
    )
    with pytest.raises(facts_backup.BackupError, match="unknown table"):
        facts_backup.restore(run, bad_table)

    # Path traversal in filename
    traversal = tmp_path / "traversal"
    traversal.mkdir()
    (traversal / "manifest.json").write_text(
        json.dumps({
            "schema_version": facts_backup.SCHEMA_VERSION,
            "created_at": "2026-12-03T21:00:00Z",
            "cutoff_utc": "2026-09-04T21:00:00Z",
            "tables": [{"name": "spans", "file": "../secret.jsonl", "rows": 0}],
        })
    )
    with pytest.raises(facts_backup.BackupError, match="invalid filename"):
        facts_backup.restore(run, traversal)

    # Valid backup with missing data file, corrupt jsonl line, and row count mismatch
    _, export_run = _fake_export_runner(_sample_rows())
    valid_dir = tmp_path / "valid"
    facts_backup.backup(export_run, valid_dir, older_than_days=90, now=FIXED_NOW)

    (valid_dir / "logs.jsonl").unlink()
    with pytest.raises(facts_backup.BackupError, match="data file missing"):
        facts_backup.restore(run, valid_dir)

    (valid_dir / "logs.jsonl").write_text("not-json\n")
    with pytest.raises(facts_backup.BackupError, match="invalid JSON"):
        facts_backup.restore(run, valid_dir)

    (valid_dir / "logs.jsonl").write_text("")
    with pytest.raises(facts_backup.BackupError, match="manifest expects 1"):
        facts_backup.restore(run, valid_dir)

    assert touched == []


def test_backup_status_detects_old_history_and_recent_or_stale_backups(tmp_path: Path) -> None:
    backup_dir = tmp_path / "backups"
    old_ts = FIXED_NOW - timedelta(days=120)
    recent_ts = FIXED_NOW - timedelta(days=20)

    # Within retention -> no backup needed
    recent_status = facts_backup.backup_status(
        _fake_bounds_runner({"spans": (10, recent_ts)}),
        backup_dir,
        retention_days=90,
        max_age_days=30,
        now=FIXED_NOW,
    )
    assert recent_status["needs_backup"] is False
    assert recent_status["has_recent_backup"] is False
    assert not backup_dir.exists()

    # Past retention with no backup -> needs backup
    old_run = _fake_bounds_runner({"spans": (10, recent_ts), "hook_events": (3, old_ts)})
    missing_status = facts_backup.backup_status(old_run, backup_dir, now=FIXED_NOW)
    assert missing_status["needs_backup"] is True
    assert missing_status["has_recent_backup"] is False
    assert missing_status["tables_past_retention"] == ["hook_events"]

    # Stale backup (45 days old) -> not recent
    _, export_run = _fake_export_runner(_sample_rows())
    facts_backup.backup(export_run, backup_dir / "2026-10-19", now=FIXED_NOW - timedelta(days=45))
    stale_status = facts_backup.backup_status(old_run, backup_dir, now=FIXED_NOW)
    assert stale_status["needs_backup"] is True
    assert stale_status["has_recent_backup"] is False
    assert stale_status["latest_backup_at"] == "2026-10-19T21:00:00Z"

    # Recent nested backup (5 days old) -> recent
    facts_backup.backup(export_run, backup_dir / "2026-11-28", now=FIXED_NOW - timedelta(days=5))
    fresh_status = facts_backup.backup_status(old_run, backup_dir, now=FIXED_NOW)
    assert fresh_status["needs_backup"] is True
    assert fresh_status["has_recent_backup"] is True
    assert fresh_status["latest_backup_at"] == "2026-11-28T21:00:00Z"

    # If a data file is deleted from the recent backup, it is ignored as invalid
    (backup_dir / "2026-11-28" / "spans.jsonl").unlink()
    degraded_status = facts_backup.backup_status(old_run, backup_dir, now=FIXED_NOW)
    assert degraded_status["has_recent_backup"] is False
    assert degraded_status["latest_backup_at"] == "2026-10-19T21:00:00Z"


def test_backup_status_rejects_backups_whose_cutoff_misses_retention_window(
    tmp_path: Path,
) -> None:
    backup_dir = tmp_path / "backups"
    _, export_run = _fake_export_runner(_sample_rows())
    old_run = _fake_bounds_runner({"hook_events": (3, FIXED_NOW - timedelta(days=120))})

    # A fresh backup with older_than_days=365 leaves 90-365 day history unprotected
    facts_backup.backup(
        export_run, backup_dir / "too-old-cutoff", older_than_days=365, now=FIXED_NOW
    )
    uncovered = facts_backup.backup_status(old_run, backup_dir, retention_days=90, now=FIXED_NOW)
    assert uncovered["needs_backup"] is True
    assert uncovered["has_recent_backup"] is False
    assert uncovered["latest_backup_at"] == "2026-12-03T21:00:00Z"

    # A 20-day-old backup with older_than_days=90 has cutoff=110d ago; if oldest row is 95d old,
    # the backup exported nothing for it and must not silence the warning
    narrow_run = _fake_bounds_runner({"hook_events": (3, FIXED_NOW - timedelta(days=95))})
    facts_backup.backup(
        export_run,
        backup_dir / "predates-oldest",
        older_than_days=90,
        now=FIXED_NOW - timedelta(days=20),
    )
    predated = facts_backup.backup_status(narrow_run, backup_dir, retention_days=90, now=FIXED_NOW)
    assert predated["needs_backup"] is True
    assert predated["has_recent_backup"] is False

    # A qualifying backup (older_than_days=90, cutoff > oldest_ts) protects the store even when
    # a newer non-qualifying backup (older_than_days=365) also exists
    facts_backup.backup(
        export_run,
        backup_dir / "qualifying",
        older_than_days=90,
        now=FIXED_NOW - timedelta(days=2),
    )
    covered = facts_backup.backup_status(old_run, backup_dir, retention_days=90, now=FIXED_NOW)
    assert covered["has_recent_backup"] is True
    assert covered["latest_backup_at"] == "2026-12-01T21:00:00Z"


def test_cli_facts_backup_and_restore_emit_json_and_handle_errors(
    capsys: pytest.CaptureFixture[str], tmp_path: Path
) -> None:
    cfg = str(config_file(tmp_path))
    _, export_run = _fake_export_runner(_sample_rows())
    backup_dir = tmp_path / "cli-backup"

    assert (
        main(
            [
                "--config",
                cfg,
                "facts",
                "backup",
                "--dir",
                str(backup_dir),
                "--older-than-days",
                "90",
            ],
            machine=clickhouse_machine(export_run),
        )
        == 0
    )
    backup_out = json.loads(capsys.readouterr().out)
    assert backup_out["total_rows"] == 4
    assert backup_out["rows"] == {"spans": 2, "logs": 1, "hook_events": 1, "prompt_labels": 0}
    assert (backup_dir / "manifest.json").is_file()

    # Default backup dir resolves under redirected HOME
    assert main(["--config", cfg, "facts", "backup"], machine=clickhouse_machine(export_run)) == 0
    default_out = json.loads(capsys.readouterr().out)
    assert Path(default_out["backup_dir"]) == facts_backup.default_backup_dir().resolve()
    assert (facts_backup.default_backup_dir() / "manifest.json").is_file()

    inserted: list[str] = []

    def restore_run(sql: str) -> str:
        inserted.append(sql)
        return ""

    assert (
        main(
            ["--config", cfg, "facts", "restore", "--dir", str(backup_dir)],
            machine=clickhouse_machine(restore_run),
        )
        == 0
    )
    restore_out = json.loads(capsys.readouterr().out)
    assert restore_out["total_rows"] == 4
    assert len(inserted) == 3

    with pytest.raises(SystemExit) as raised:
        main(
            ["--config", cfg, "facts", "restore", "--dir", str(tmp_path / "missing")],
            machine=clickhouse_machine(restore_run),
        )
    assert raised.value.code == EXIT_VALIDATION
    assert "BackupError" in capsys.readouterr().err


def test_cli_additional_machine_refuses_facts_backup_and_restore(
    capsys: pytest.CaptureFixture[str], tmp_path: Path
) -> None:
    cfg = config_file(tmp_path)
    cfg.write_text(
        cfg.read_text()
        + '[machine]\nrole = "additional"\nexport_endpoint = "http://signoz-host.example:4318"\n'
    )
    machine = clickhouse_machine(lambda _sql: pytest.fail("should not reach ClickHouse"))
    for argv in (
        ["facts", "backup"],
        ["facts", "restore", "--dir", str(tmp_path)],
    ):
        with pytest.raises(SystemExit) as raised:
            main(["--config", str(cfg), *argv], machine=machine)
        assert raised.value.code == EXIT_CONFIG
        assert "additional" in capsys.readouterr().err


def test_doctor_warns_when_history_exceeds_90_days_without_recent_backup(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    machine = build_machine(tmp_path, monkeypatch)
    now = datetime.now(UTC)
    backup_dir = tmp_path / "doctor-backups"
    options = doctor.Options(
        config_path=machine.config,
        relay_state=machine.relay_state,
        backup_dir=backup_dir,
    )

    def run_doctor(bounds_json: str | Exception) -> dict[str, Any]:
        base_run = machine.run_sql()

        def run(sql: str) -> str:
            if "oldest_ts" in sql:
                if isinstance(bounds_json, Exception):
                    raise bounds_json
                return bounds_json
            return base_run(sql)

        return one(
            doctor.report(options, replace(machine.probes, connect=lambda _cfg: run)),
            "facts_backup",
        )

    recent_row = json.dumps({
        "table": "spans",
        "rows": "5",
        "oldest_ts": str(int((now - timedelta(days=10)).timestamp())),
    })
    assert run_doctor(recent_row)["status"] == "pass"

    old_row = json.dumps({
        "table": "hook_events",
        "rows": "5",
        "oldest_ts": str(int((now - timedelta(days=120)).timestamp())),
    })
    warn_check = run_doctor(old_row)
    assert warn_check["status"] == "warn"
    assert "hook_events" in warn_check["detail"]
    assert "facts backup" in warn_check["fix"]
    assert f"--config {machine.config.resolve()}" in warn_check["fix"]

    _, export_run = _fake_export_runner(_sample_rows())
    facts_backup.backup(export_run, backup_dir, now=now - timedelta(days=45))
    stale_check = run_doctor(old_row)
    assert stale_check["status"] == "warn"
    assert "older than 30 days" in stale_check["detail"]

    facts_backup.backup(export_run, backup_dir, now=now - timedelta(days=2))
    assert run_doctor(old_row)["status"] == "pass"

    missing_check = run_doctor(facts.FactsError("Database introspection does not exist"))
    assert missing_check["status"] == "info"


def test_backup_status_flags_stale_when_backfill_adds_rows_in_protected_range(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    backup_dir = tmp_path / "backups"
    _, export_run = _fake_export_runner(_sample_rows())
    facts_backup.backup(export_run, backup_dir, older_than_days=90, now=FIXED_NOW)

    old_ts = FIXED_NOW - timedelta(days=120)
    bounds = {"spans": (2, old_ts), "logs": (1, old_ts), "hook_events": (1, old_ts)}

    matching = facts_backup.backup_status(
        _fake_bounds_runner(bounds, protected_counts={"spans": 2, "logs": 1, "hook_events": 1}),
        backup_dir,
        now=FIXED_NOW,
    )
    assert matching["has_recent_backup"] is True
    assert matching["incomplete_tables"] == {}

    after_backfill = facts_backup.backup_status(
        _fake_bounds_runner(bounds, protected_counts={"spans": 50, "logs": 1, "hook_events": 1}),
        backup_dir,
        now=FIXED_NOW,
    )
    assert after_backfill["has_recent_backup"] is False
    assert after_backfill["latest_backup_is_recent"] is True
    assert after_backfill["incomplete_tables"] == {"spans": {"live_rows": 50, "backup_rows": 2}}

    machine = build_machine(tmp_path, monkeypatch)
    now = datetime.now(UTC)
    doctor_backup_dir = tmp_path / "doctor-gap-backups"
    facts_backup.backup(export_run, doctor_backup_dir, now=now - timedelta(days=1))
    base_run = machine.run_sql()

    def gap_run(sql: str) -> str:
        if "oldest_ts" in sql:
            return json.dumps({
                "table": "spans",
                "rows": "50",
                "oldest_ts": str(int((now - timedelta(days=120)).timestamp())),
            })
        if "SELECT table, rows FROM" in sql:
            return json.dumps({"table": "spans", "rows": "50"})
        return base_run(sql)

    options = doctor.Options(
        config_path=machine.config, relay_state=machine.relay_state, backup_dir=doctor_backup_dir
    )
    check_result = one(
        doctor.report(options, replace(machine.probes, connect=lambda _cfg: gap_run)),
        "facts_backup",
    )
    assert check_result["status"] == "warn"
    assert "incomplete for spans" in check_result["detail"]
    assert check_result["incomplete_tables"] == {"spans": {"live_rows": 50, "backup_rows": 2}}


def test_backup_status_invalidates_when_rows_age_past_retention_after_backup(
    tmp_path: Path,
) -> None:
    backup_dir = tmp_path / "aged-backups"
    _, export_run = _fake_export_runner(_sample_rows())
    backup_time = FIXED_NOW - timedelta(days=7)
    facts_backup.backup(export_run, backup_dir, older_than_days=90, now=backup_time)

    # Current retention cutoff is 7 days newer than the backup's cutoff_utc.
    expected_current_cutoff = (FIXED_NOW - timedelta(days=90)).strftime("%Y-%m-%d %H:%M:%S")
    old_ts = FIXED_NOW - timedelta(days=120)
    seen_queries: list[str] = []

    def aged_run(sql: str) -> str:
        seen_queries.append(sql)
        if "oldest_ts" in sql:
            return "\n".join(
                json.dumps({
                    "table": table,
                    "rows": str(rows),
                    "oldest_ts": str(int(old_ts.timestamp())),
                })
                for table, rows in (("spans", 5), ("logs", 1), ("hook_events", 1))
            )
        if "SELECT table, rows FROM" in sql:
            # Rows aged past retention after last week's backup: 5 live rows at current cutoff,
            # whereas only 2 existed at the older manifest cutoff.
            spans_count = 5 if expected_current_cutoff in sql else 2
            return "\n".join(
                json.dumps({"table": table, "rows": str(rows)})
                for table, rows in (("spans", spans_count), ("logs", 1), ("hook_events", 1))
            )
        return ""

    result = facts_backup.backup_status(aged_run, backup_dir, retention_days=90, now=FIXED_NOW)
    assert result["has_recent_backup"] is False
    assert result["latest_backup_is_recent"] is True
    assert result["incomplete_tables"] == {"spans": {"live_rows": 5, "backup_rows": 2}}
    count_queries = [q for q in seen_queries if "SELECT table, rows FROM" in q]
    assert count_queries
    assert all(expected_current_cutoff in q for q in count_queries)


def _clickhouse_container() -> str:
    container = os.environ.get(CONTAINER_SETTING)
    if not container:
        pytest.fail(
            f"{CONTAINER_SETTING} names no ClickHouse container; run "
            "bash checks/run.sh install, which starts one"
        )
    return container


def _docker_clickhouse_runner(container: str) -> facts.SqlRunner:
    def run(sql: str) -> str:
        outputs: list[str] = []
        for statement in facts.split_statements(sql):
            result = subprocess.run(
                ["docker", "exec", "-i", container, "clickhouse-client"],
                input=statement,
                capture_output=True,
                text=True,
                timeout=120,
                check=False,
            )
            if result.returncode != 0:
                raise facts.FactsError(result.stderr.strip() or f"exit {result.returncode}")
            outputs.append(result.stdout)
        return "".join(outputs)

    return run


@pytest.mark.boundary
@pytest.mark.deferred
def test_clickhouse_backup_truncate_and_restore_round_trip(tmp_path: Path) -> None:
    run = _docker_clickhouse_runner(_clickhouse_container())
    now = datetime(2026, 12, 3, 21, 0, 0, tzinfo=UTC)
    backup_dir = tmp_path / "round-trip-backup"

    run("DROP DATABASE IF EXISTS introspection SYNC")
    try:
        tables_sql = files("agent_introspection.facts.sql").joinpath("001_tables.sql").read_text()
        run(tables_sql)

        # Insert 2 old (>90d) and 1 recent (<90d) row into each raw table
        run(
            "INSERT INTO introspection.spans "
            "(harness, ts, trace_id, span_id, parent_span_id, name, duration_ns, "
            "has_error, status_code, status_message, attrs_string, attrs_number, attrs_bool) "
            "VALUES "
            "('claude-code', toDateTime64('2026-06-01 00:00:00', 9, 'UTC'), 't1', 's1', '', "
            "'tool', 10, false, 'OK', '', {'a': 'x;y'}, {'n': 1.5}, {'b': true}), "
            "('codex_cli_rs', toDateTime64('2026-07-01 00:00:00', 9, 'UTC'), 't2', 's2', 's1', "
            "'model', 20, true, 'ERROR', 'boom', {}, {}, {}), "
            "('claude-code', toDateTime64('2026-11-20 00:00:00', 9, 'UTC'), 't3', 's3', '', "
            "'recent', 30, false, 'OK', '', {}, {}, {})"
        )
        run(
            "INSERT INTO introspection.logs "
            "(harness, ts, log_id, trace_id, span_id, event_name, severity, "
            "attrs_string, attrs_number, attrs_bool) "
            "VALUES "
            "('claude-code', toDateTime64('2026-06-02 00:00:00', 9, 'UTC'), 'l1', 't1', 's1', "
            "'evt', 'INFO', {'k': 'v'}, {}, {}), "
            "('claude-code', toDateTime64('2026-11-20 00:00:00', 9, 'UTC'), 'l2', 't3', 's3', "
            "'evt', 'INFO', {}, {}, {})"
        )
        run(
            "INSERT INTO introspection.hook_events "
            "(event_id, producer, session_id, event_type, occurred_at, "
            "attrs_string, attrs_number, host) "
            "VALUES "
            "('e1', 'claude-code', 'sess-1', 'Stop', "
            "toDateTime64('2026-06-03 00:00:00', 6, 'UTC'), "
            "{'cwd': '/repo'}, {'turn': 1.0}, 'mac'), "
            "('e2', 'claude-code', 'sess-1', 'Stop', "
            "toDateTime64('2026-11-20 00:00:00', 6, 'UTC'), {}, {}, 'mac')"
        )
        run(
            "INSERT INTO introspection.prompt_labels "
            "(harness, session_id, prompt_key, prompt_id, ts, prompt_length, attempts, "
            "status, reason, classified_at) "
            "VALUES "
            "('claude-code', 'sess-1', 'pk1', 'pid1', "
            "toDateTime64('2026-06-04 00:00:00', 9, 'UTC'), 42, 1, 'ok', '', "
            "toDateTime64('2026-06-04 00:01:00', 3, 'UTC')), "
            "('claude-code', 'sess-1', 'pk2', 'pid2', "
            "toDateTime64('2026-11-20 00:00:00', 9, 'UTC'), 12, 1, 'ok', '', "
            "toDateTime64('2026-11-20 00:01:00', 3, 'UTC'))"
        )

        before_status = facts_backup.backup_status(run, backup_dir, now=now)
        assert before_status["needs_backup"] is True
        assert before_status["has_recent_backup"] is False

        exported = facts_backup.backup(run, backup_dir, older_than_days=90, now=now)
        expected_counts = {"spans": 2, "logs": 1, "hook_events": 1, "prompt_labels": 1}
        assert exported["rows"] == expected_counts

        after_backup_status = facts_backup.backup_status(run, backup_dir, now=now)
        assert after_backup_status["has_recent_backup"] is True

        for table in facts_backup.BACKUP_TABLES:
            run(f"TRUNCATE TABLE introspection.{table.name}")
            assert int(run(f"SELECT count() FROM introspection.{table.name} FINAL").strip()) == 0

        # Restore twice to verify ReplacingMergeTree idempotency
        assert facts_backup.restore(run, backup_dir)["rows"] == expected_counts
        assert facts_backup.restore(run, backup_dir)["rows"] == expected_counts

        restored_counts = {
            table.name: int(run(f"SELECT count() FROM introspection.{table.name} FINAL").strip())
            for table in facts_backup.BACKUP_TABLES
        }
        assert restored_counts == expected_counts
    finally:
        run("DROP DATABASE IF EXISTS introspection SYNC")
