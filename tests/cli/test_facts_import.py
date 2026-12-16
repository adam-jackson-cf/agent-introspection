"""T1 CLI tests for `agent-introspection facts import`."""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any

import pytest

from agent_introspection.cli import EXIT_CONFIG, EXIT_VALIDATION, main
from agent_introspection.facts import store as facts, trace_import
from tests.support.cli_config import clickhouse_machine, config_file


def _seed_claude(tmp_path: Path) -> Path:
    trace = tmp_path / "traces" / "sess-cli-1.jsonl"
    trace.parent.mkdir(parents=True, exist_ok=True)
    records = [
        {
            "type": "user",
            "sessionId": "sess-cli-1",
            "cwd": "/tmp/demo-repo",
            "timestamp": "2026-06-10T10:00:00.000Z",
            "message": {"role": "user", "content": "Hello"},
        },
        {
            "type": "assistant",
            "sessionId": "sess-cli-1",
            "timestamp": "2026-06-10T10:00:02.000Z",
            "message": {
                "id": "m1",
                "model": "claude-opus-4-6",
                "stop_reason": "end_turn",
                "usage": {"input_tokens": 100, "output_tokens": 50},
                "content": [{"type": "text", "text": "Hi"}],
            },
        },
    ]
    trace.write_text("\n".join(json.dumps(r) for r in records) + "\n", encoding="utf-8")
    return trace


def test_cli_import_discover_works_without_config_or_clickhouse(
    capsys: pytest.CaptureFixture[str], tmp_path: Path
) -> None:
    trace = _seed_claude(tmp_path)
    missing_cfg = tmp_path / "does-not-exist.toml"
    rc = main([
        "--config",
        str(missing_cfg),
        "facts",
        "import",
        "--discover",
        "--no-defaults",
        "--days",
        "0",
        "--harness",
        "claude-code",
        "--source",
        f"claude-code={trace.parent}",
    ])
    assert rc == 0
    payload = json.loads(capsys.readouterr().out)
    assert payload["schema_version"] == trace_import.SCHEMA_VERSION
    assert payload["mode"] == "discover"
    assert payload["totals"]["eligible_files"] == 1


def test_cli_import_dry_run_and_live_import(
    capsys: pytest.CaptureFixture[str], tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    trace = _seed_claude(tmp_path)
    cfg = config_file(tmp_path)
    queries: list[str] = []
    refreshed: list[bool] = []

    def fake_sql(sql: str) -> str:
        queries.append(sql)
        if "FROM system.tables" in sql:
            return "\n".join(json.dumps({"name": t}) for t in ("spans", "logs", "hook_events"))
        return ""

    monkeypatch.setattr(facts, "refresh_snapshots", lambda _run: refreshed.append(True))

    rc = main(
        [
            "--config",
            str(cfg),
            "facts",
            "import",
            "--dry-run",
            "--no-defaults",
            "--days",
            "0",
            "--harness",
            "claude-code",
            "--source",
            f"claude-code={trace.parent}",
            "--host",
            "test-host",
        ],
        machine=clickhouse_machine(fake_sql),
    )
    assert rc == 0
    dry = json.loads(capsys.readouterr().out)
    assert dry["mode"] == "dry_run"
    assert dry["totals"]["sessions_imported"] == 1
    assert not any(q.startswith("INSERT INTO") for q in queries)
    assert not refreshed

    queries.clear()
    rc = main(
        [
            "--config",
            str(cfg),
            "facts",
            "import",
            "--no-defaults",
            "--days",
            "0",
            "--harness",
            "claude-code",
            "--source",
            f"claude-code={trace.parent}",
            "--host",
            "test-host",
        ],
        machine=clickhouse_machine(fake_sql),
    )
    assert rc == 0
    live = json.loads(capsys.readouterr().out)
    assert live["mode"] == "import"
    assert live["totals"]["sessions_imported"] == 1
    assert any(q.startswith("INSERT INTO introspection.spans") for q in queries)
    assert refreshed == [True]


def test_cli_import_rejects_bad_source_and_additional_machine(
    capsys: pytest.CaptureFixture[str], tmp_path: Path
) -> None:
    cfg = config_file(tmp_path)
    with pytest.raises(SystemExit) as bad:
        main(["--config", str(cfg), "facts", "import", "--discover", "--source", "bad-spec"])
    assert bad.value.code == EXIT_VALIDATION
    assert "invalid --source" in capsys.readouterr().err

    cfg.write_text(
        cfg.read_text()
        + '[machine]\nrole = "additional"\nexport_endpoint = "http://signoz-host.example:4318"\n'
    )

    def fail_if_called(*_args: object) -> Any:
        pytest.fail("additional machine should not reach ClickHouse")

    with pytest.raises(SystemExit) as refused:
        main(
            ["--config", str(cfg), "facts", "import", "--no-defaults"],
            machine=clickhouse_machine(fail_if_called),
        )
    assert refused.value.code == EXIT_CONFIG
    assert "additional" in capsys.readouterr().err
