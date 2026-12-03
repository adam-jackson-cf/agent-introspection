import json
import plistlib
import subprocess
from dataclasses import replace
from pathlib import Path
from typing import Any

import pytest

from agent_introspection import facts, schedule
from agent_introspection.cli import (
    EXIT_CONFIG,
    EXIT_CONFLICT,
    EXIT_DATABASE,
    EXIT_FACTS,
    EXIT_INTERNAL,
    EXIT_VALIDATION,
    main,
)
from agent_introspection.facts import ClickHouseAccess, FactsError
from agent_introspection.proposals import (
    ProposalState,
    TransitionProposalRequest,
    create_proposal,
    transition_proposal,
)
from agent_introspection.review import create_review_session
from agent_introspection.schedule import SchedulerHost
from tests.conftest import OpenWorkflow
from tests.support.cli_config import clickhouse_machine, config_file
from tests.support.workflow import facts_runner, insert_finding, proposal_database, proposal_input


def test_cli_emits_structured_json_and_creates_the_workflow_store(
    capsys: pytest.CaptureFixture[str], tmp_path: Path
) -> None:
    assert main(["--config", str(config_file(tmp_path)), "proposal", "list"]) == 0

    captured = capsys.readouterr()
    assert json.loads(captured.out) == {"proposals": []}
    assert captured.err == ""
    assert (tmp_path / "workflow.sqlite3").exists()


def test_cli_emits_diagnostics_on_stderr_with_stable_exit_codes(
    capsys: pytest.CaptureFixture[str], tmp_path: Path
) -> None:
    retired = tmp_path / "retired.toml"
    retired.write_text("[scheduler]\ninterval_seconds = 300\n")
    with pytest.raises(SystemExit) as raised:
        main(["--config", str(retired), "proposal", "list"])
    assert raised.value.code == EXIT_CONFIG
    assert "ConfigurationError" in capsys.readouterr().err

    with pytest.raises(SystemExit) as raised:
        main(["--config", str(config_file(tmp_path)), "proposal", "show", "missing"])
    captured = capsys.readouterr()
    assert raised.value.code == EXIT_VALIDATION
    assert captured.out == ""
    assert "KeyError" in captured.err


def test_facts_failures_exit_with_the_facts_code(
    capsys: pytest.CaptureFixture[str], tmp_path: Path
) -> None:
    def failing(_statement: str) -> str:
        raise FactsError("Code: 81. DB::Exception: Database introspection does not exist")

    with pytest.raises(SystemExit) as raised:
        main(
            ["--config", str(config_file(tmp_path)), "facts", "status"],
            machine=clickhouse_machine(failing),
        )

    assert raised.value.code == EXIT_FACTS
    assert "does not exist" in capsys.readouterr().err


def test_candidates_export_reports_no_candidates_without_actionable_findings(
    capsys: pytest.CaptureFixture[str], tmp_path: Path
) -> None:
    config = str(config_file(tmp_path))

    assert main(["--config", config, "candidates", "export", "--reserved-model-budget", "10"]) == 0

    assert json.loads(capsys.readouterr().out) == {"status": "no_candidates"}


def test_proposal_create_persists_nothing_when_a_proposal_insert_fails(
    capsys: pytest.CaptureFixture[str], tmp_path: Path, open_workflow: OpenWorkflow
) -> None:
    config = config_file(tmp_path)
    connection = proposal_database(open_workflow, path=tmp_path / "workflow.sqlite3")
    envelope = create_review_session(
        connection, candidates=[{"id": "finding-1"}], reserved_model_budget=100
    )
    connection.execute(
        """
        CREATE TRIGGER fail_proposal_insert
        BEFORE INSERT ON proposals BEGIN
            SELECT RAISE(ABORT, 'proposal store unavailable');
        END
        """
    )
    connection.commit()
    document = {
        "session_id": envelope.session_id,
        "nonce": envelope.nonce,
        "schema_version": envelope.schema_version,
        "payload_hash": envelope.payload_hash,
        "requested_model": envelope.requested_model,
        "requested_effort": envelope.requested_effort,
        "results": [{"candidate_id": "finding-1", "proposal": proposal_input().__dict__}],
        "provenance": {
            "model": envelope.requested_model,
            "effort": envelope.requested_effort,
            "trace_id": "trace-1",
            "token_count": 40,
        },
    }
    source = tmp_path / "output.json"
    source.write_text(json.dumps(document))

    with pytest.raises(SystemExit) as raised:
        main(["--config", str(config), "proposal", "create", "--input-json", str(source)])

    assert raised.value.code == EXIT_DATABASE
    assert "proposal store unavailable" in capsys.readouterr().err
    assert connection.execute(
        "SELECT status, entity_version FROM review_sessions WHERE id = ?", (envelope.session_id,)
    ).fetchone() == ("exported", 1)
    for table in ("model_runs", "proposal_drafts", "proposals", "proposal_events"):
        assert connection.execute(f"SELECT COUNT(*) FROM {table}").fetchone() == (0,)
    assert connection.execute(
        "SELECT entry_type, amount FROM model_budget_ledger WHERE review_session_id = ?",
        (envelope.session_id,),
    ).fetchall() == [("reserved", 100)]


@pytest.mark.parametrize(
    "evidence",
    [
        {"validation": "failed"},
        {"validation": {"status": "failed", "checks": ["quality command failed"]}},
    ],
)
def test_mark_applied_rejects_unsuccessful_validation_before_any_transition(
    capsys: pytest.CaptureFixture[str],
    tmp_path: Path,
    evidence: dict[str, object],
    open_workflow: OpenWorkflow,
) -> None:
    config = config_file(tmp_path)
    connection = proposal_database(open_workflow, path=tmp_path / "workflow.sqlite3")
    proposal_id = create_proposal(connection, proposal_input())
    transition_proposal(
        connection,
        TransitionProposalRequest(
            proposal_id=proposal_id,
            target_state=ProposalState.APPROVED,
            actor="user",
            evidence={"decision": "approve"},
        ),
    )
    source = tmp_path / "evidence.json"
    source.write_text(json.dumps(evidence))
    arguments = ["--config", str(config), "proposal", "mark-applied", proposal_id]

    with pytest.raises(SystemExit) as raised:
        main([*arguments, "--actor", "user", "--input-json", str(source)])

    assert raised.value.code == EXIT_VALIDATION
    assert "validation evidence" in capsys.readouterr().err
    assert connection.execute(
        "SELECT state, entity_version FROM proposals WHERE id = ?", (proposal_id,)
    ).fetchone() == ("approved", 2)

    source.write_text(
        json.dumps({"validation": {"status": "passed", "checks": ["quality command passed"]}})
    )
    assert main([*arguments, "--actor", "user", "--input-json", str(source)]) == 0
    assert json.loads(capsys.readouterr().out) == {"proposal_id": proposal_id, "status": "applied"}
    assert open_workflow(tmp_path / "workflow.sqlite3").execute(
        "SELECT state FROM proposals WHERE id = ?", (proposal_id,)
    ).fetchone() == ("applied",)


def test_mark_applied_leaves_an_approved_proposal_approved_when_applied_fails(
    capsys: pytest.CaptureFixture[str], tmp_path: Path, open_workflow: OpenWorkflow
) -> None:
    config = config_file(tmp_path)
    connection = proposal_database(open_workflow, path=tmp_path / "workflow.sqlite3")
    proposal_id = create_proposal(connection, proposal_input())
    transition_proposal(
        connection,
        TransitionProposalRequest(
            proposal_id=proposal_id,
            target_state=ProposalState.APPROVED,
            actor="user",
            evidence={"decision": "approve"},
        ),
    )
    connection.execute(
        """
        CREATE TRIGGER fail_applied_event
        BEFORE INSERT ON proposal_events WHEN NEW.event_type = 'applied' BEGIN
            SELECT RAISE(ABORT, 'event store unavailable');
        END
        """
    )
    connection.commit()
    source = tmp_path / "evidence.json"
    source.write_text(
        json.dumps({"validation": {"status": "passed", "checks": ["quality command passed"]}})
    )

    with pytest.raises(SystemExit) as raised:
        main([
            "--config",
            str(config),
            "proposal",
            "mark-applied",
            proposal_id,
            "--actor",
            "user",
            "--input-json",
            str(source),
        ])

    assert raised.value.code == EXIT_DATABASE
    assert "event store unavailable" in capsys.readouterr().err
    assert connection.execute(
        "SELECT state, entity_version FROM proposals WHERE id = ?", (proposal_id,)
    ).fetchone() == ("approved", 2)
    assert connection.execute(
        "SELECT event_type FROM proposal_events WHERE proposal_id = ? ORDER BY sequence",
        (proposal_id,),
    ).fetchall() == [("created",), ("approved",)]


def test_proposal_create_rejects_a_proposal_for_an_unreviewed_finding(
    capsys: pytest.CaptureFixture[str], tmp_path: Path, open_workflow: OpenWorkflow
) -> None:
    config = config_file(tmp_path)
    connection = proposal_database(open_workflow, path=tmp_path / "workflow.sqlite3")
    envelope = create_review_session(
        connection, candidates=[{"id": "reviewed"}], reserved_model_budget=100
    )
    document = {
        "session_id": envelope.session_id,
        "nonce": envelope.nonce,
        "schema_version": envelope.schema_version,
        "payload_hash": envelope.payload_hash,
        "requested_model": envelope.requested_model,
        "requested_effort": envelope.requested_effort,
        "results": [{"candidate_id": "reviewed", "proposal": proposal_input().__dict__}],
        "provenance": {
            "model": envelope.requested_model,
            "effort": envelope.requested_effort,
            "trace_id": "trace-1",
            "token_count": 40,
        },
    }
    source = tmp_path / "output.json"
    source.write_text(json.dumps(document))

    with pytest.raises(SystemExit) as raised:
        main(["--config", str(config), "proposal", "create", "--input-json", str(source)])

    assert raised.value.code == EXIT_VALIDATION
    assert "candidate_id" in capsys.readouterr().err
    assert connection.execute(
        "SELECT status FROM review_sessions WHERE id = ?", (envelope.session_id,)
    ).fetchone() == ("exported",)
    assert connection.execute("SELECT COUNT(*) FROM proposals").fetchone() == (0,)


def test_an_additional_machine_refuses_every_command_that_needs_clickhouse(
    capsys: pytest.CaptureFixture[str], tmp_path: Path
) -> None:
    config = config_file(tmp_path)
    config.write_text(
        config.read_text()
        + '[machine]\nrole = "additional"\nexport_endpoint = "http://signoz-host.example:4318"\n'
    )

    def reached(*_args: object) -> Any:
        pytest.fail("an additional machine reached ClickHouse or a scheduler")

    machine = replace(
        clickhouse_machine(reached),
        clickhouse=ClickHouseAccess(run_command=reached, urlopen=reached),
    )
    scheduler = SchedulerHost(launchctl=reached, systemctl=reached)
    refusal = 'which this additional machine ([machine] role = "additional") does not have'

    for argv in (
        ["facts", "status"],
        ["facts", "sync"],
        ["producers", "discover"],
        ["candidates", "export", "--reserved-model-budget", "100"],
        ["facts", "schedule", "install"],
    ):
        with pytest.raises(SystemExit) as raised:
            main(["--config", str(config), *argv], scheduler=scheduler, machine=machine)
        assert raised.value.code == EXIT_CONFIG, argv
        assert refusal in capsys.readouterr().err, argv


def test_schedule_install_passes_the_selected_configuration(tmp_path: Path) -> None:
    config = config_file(tmp_path)
    (tmp_path / "agent-introspection").write_text("")

    def launchctl(*args: str) -> subprocess.CompletedProcess[str]:
        return subprocess.CompletedProcess(args, 113 if args[0] == "list" else 0, "", "")

    scheduler = SchedulerHost(
        platform="darwin", python_executable=str(tmp_path / "python"), launchctl=launchctl
    )

    assert main(["--config", str(config), "facts", "schedule", "install"], scheduler=scheduler) == 0
    arguments = plistlib.loads(schedule.plist_file().read_bytes())["ProgramArguments"]
    assert arguments[1:3] == ["--config", str(config.resolve())]


def install_runner(failing: str = "") -> tuple[list[str], facts.SqlRunner]:
    ran: list[str] = []

    def run(sql: str) -> str:
        ran.append(sql)
        if failing and sql.startswith(failing):
            raise facts.FactsError("Code: 241. DB::Exception: boom")
        return ""

    return ran, run


def test_facts_install_creates_the_workflow_store(
    capsys: pytest.CaptureFixture[str], tmp_path: Path
) -> None:
    ran, run = install_runner()

    config = config_file(tmp_path)
    config.write_text(config.read_text() + '[harnesses]\nenabled = ["claude-code", "codex"]\n')

    assert main(["--config", str(config), "facts", "install"], machine=clickhouse_machine(run)) == 0
    result = json.loads(capsys.readouterr().out)
    assert result["harnesses"]["enabled"] == [
        "codex-app-server",
        "codex_cli_rs",
        "codex_exec",
        "claude-code",
    ]
    harnesses = next(s for s in ran if s.startswith("INSERT INTO introspection.harnesses"))
    assert '{"harness": "oh-my-pi", "label": "omp", "enabled": 0}' in harnesses
    assert '{"harness": "codex_exec", "label": "Codex exec", "enabled": 1}' in harnesses
    assert (tmp_path / "workflow.sqlite3").exists()


LIVE_LOADER = "CREATE MATERIALIZED VIEW introspection.load_spans"


def test_facts_install_still_creates_the_workflow_store_when_the_install_fails(
    tmp_path: Path,
) -> None:
    _, run = install_runner(LIVE_LOADER)

    with pytest.raises(SystemExit):
        main(
            ["--config", str(config_file(tmp_path)), "facts", "install"],
            machine=clickhouse_machine(run),
        )
    assert (tmp_path / "workflow.sqlite3").exists()


def test_an_operating_system_error_exits_internal_and_a_defect_raises(
    capsys: pytest.CaptureFixture[str], tmp_path: Path
) -> None:
    argv = ["--config", str(config_file(tmp_path)), "facts", "install"]

    def unreachable(_sql: str) -> str:
        raise ConnectionRefusedError("clickhouse refused")

    with pytest.raises(SystemExit) as failed:
        main(argv, machine=clickhouse_machine(unreachable))
    assert failed.value.code == EXIT_INTERNAL
    assert "ConnectionRefusedError: clickhouse refused" in capsys.readouterr().err

    def defect(_sql: str) -> str:
        raise TypeError("defect")

    with pytest.raises(TypeError):
        main(argv, machine=clickhouse_machine(defect))


def test_facts_install_failure_survives_a_workflow_store_error(
    capsys: pytest.CaptureFixture[str], tmp_path: Path
) -> None:
    _, run = install_runner(LIVE_LOADER)
    (tmp_path / "workflow.sqlite3").mkdir()

    with pytest.raises(SystemExit) as failed:
        main(
            ["--config", str(config_file(tmp_path)), "facts", "install"],
            machine=clickhouse_machine(run),
        )
    assert failed.value.code == EXIT_FACTS
    err = capsys.readouterr().err
    assert "Code: 241. DB::Exception: boom" in err
    assert "workflow store setup also failed: unable to open database file" in err


def test_facts_install_still_fails_when_only_the_workflow_store_errors(
    tmp_path: Path,
) -> None:
    _, run = install_runner()
    (tmp_path / "workflow.sqlite3").mkdir()

    with pytest.raises(SystemExit) as failed:
        main(
            ["--config", str(config_file(tmp_path)), "facts", "install"],
            machine=clickhouse_machine(run),
        )
    assert failed.value.code == EXIT_DATABASE


def test_facts_refresh_refreshes_one_named_refresher(
    capsys: pytest.CaptureFixture[str], tmp_path: Path
) -> None:
    ran: list[str] = []

    def run(sql: str) -> str:
        ran.append(sql)
        return ""

    machine = clickhouse_machine(run)
    config = str(config_file(tmp_path))

    argv = ["--config", config, "facts", "refresh", "refresh_tool_calls_recent"]
    assert main(argv, machine=machine) == 0
    assert json.loads(capsys.readouterr().out) == {"refreshed": "refresh_tool_calls_recent"}
    assert ran[0] == "SYSTEM REFRESH VIEW introspection.refresh_tool_calls_recent"

    with pytest.raises(SystemExit) as unknown:
        main(["--config", config, "facts", "refresh", "nope"], machine=machine)
    assert unknown.value.code == EXIT_VALIDATION
    assert len(ran) == 2


def test_candidates_export_picks_the_highest_impact_cluster_with_its_evidence(
    capsys: pytest.CaptureFixture[str],
    tmp_path: Path,
    open_workflow: OpenWorkflow,
) -> None:
    config = str(config_file(tmp_path))
    connection = open_workflow(tmp_path / "workflow.sqlite3")
    insert_finding(connection, "a-low", impact=3, last_seen_ns=9)
    insert_finding(connection, "b-high", impact=8, last_seen_ns=2)
    insert_finding(
        connection, "c-retired", impact=9, last_seen_ns=9, detector_id="facts.repeated_correction"
    )
    _, run = facts_runner()

    argv = ["--config", config, "candidates", "export", "--reserved-model-budget", "10"]
    assert main(argv, machine=clickhouse_machine(run)) == 0

    review = json.loads(capsys.readouterr().out)["review"]
    assert review["ordered_candidate_ids"] == ["b-high"]
    candidate = review["payload"]["candidates"][0]
    assert candidate["finding"]["subject"]["impact"] == 8
    assert candidate["evidence"]["workdirs"][0]["workdir"] == "~/Projects/example"
    assert "signatures" in candidate["evidence"]


def _fake_codex_bin(tmp_path: Path) -> Path:
    bin_dir = tmp_path / "bin"
    bin_dir.mkdir(exist_ok=True)
    codex_bin = bin_dir / "codex"
    codex_bin.write_text("#!/bin/sh\nexit 0\n")
    codex_bin.chmod(0o755)
    return bin_dir


def test_proposal_draft_dry_run_and_evaluate_commands(
    capsys: pytest.CaptureFixture[str],
    tmp_path: Path,
    open_workflow: OpenWorkflow,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setenv("PATH", str(_fake_codex_bin(tmp_path)))
    config = str(config_file(tmp_path))
    connection = open_workflow(tmp_path / "workflow.sqlite3")
    insert_finding(connection, "a-cluster", impact=3, last_seen_ns=9)
    _, run = facts_runner(workdir=str(tmp_path))
    machine = clickhouse_machine(run)

    argv = ["--config", config, "proposal", "draft", "--reserved-model-budget", "100", "--dry-run"]
    assert main(argv, machine=machine) == 0
    result = json.loads(capsys.readouterr().out)
    assert result["status"] == "dry_run"
    assert result["command_line"].startswith("codex exec --model gpt-5.4")
    assert "--skip-git-repo-check" in result["command"]
    assert connection.execute("SELECT COUNT(*) FROM review_sessions").fetchone() == (0,)

    assert main([*argv, "--model", "gpt-5.4-mini"], machine=machine) == 0
    override = json.loads(capsys.readouterr().out)
    assert override["command_line"].startswith("codex exec --model gpt-5.4-mini")
    assert override["review"]["requested_model"] == "gpt-5.4-mini"

    evaluate = ["--config", config, "proposal", "evaluate", "--now"]
    assert main([*evaluate, "2026-10-01T00:00:00Z"], machine=machine) == 0
    assert json.loads(capsys.readouterr().out) == {"evaluated": [], "skipped": []}

    with pytest.raises(SystemExit) as raised:
        main([*evaluate, "2026-10-01T00:00:00"], machine=machine)
    assert raised.value.code == EXIT_VALIDATION


def test_proposal_draft_uses_configured_model_and_fails_dry_run_preflight(
    capsys: pytest.CaptureFixture[str],
    tmp_path: Path,
    open_workflow: OpenWorkflow,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setenv("PATH", str(_fake_codex_bin(tmp_path)))
    config = config_file(tmp_path)
    config.write_text(config.read_text() + '[drafting]\nmodel = "o3"\n')
    connection = open_workflow(tmp_path / "workflow.sqlite3")
    insert_finding(connection, "a-cluster", impact=3, last_seen_ns=9)
    _, run = facts_runner(workdir=str(tmp_path))
    machine = clickhouse_machine(run)

    argv = [
        "--config",
        str(config),
        "proposal",
        "draft",
        "--reserved-model-budget",
        "100",
        "--dry-run",
    ]
    assert main(argv, machine=machine) == 0
    result = json.loads(capsys.readouterr().out)
    assert result["command_line"].startswith("codex exec --model o3")
    assert result["review"]["requested_model"] == "o3"

    with pytest.raises(SystemExit) as bad_model:
        main([*argv, "--model", ""], machine=machine)
    assert bad_model.value.code == EXIT_VALIDATION
    assert "valid model name" in capsys.readouterr().err

    monkeypatch.setenv("PATH", "")
    with pytest.raises(SystemExit) as no_codex:
        main(argv, machine=machine)
    assert no_codex.value.code == EXIT_CONFLICT
    assert "codex executable not found" in capsys.readouterr().err
