from __future__ import annotations

import json
import socket
from collections.abc import Sequence
from dataclasses import replace
from pathlib import Path
from typing import Any

import pytest

from agent_introspection.cli import EXIT_FACTS, main
from agent_introspection.facts import store as facts
from agent_introspection.foundation import config
from agent_introspection.host import doctor, preflight, producers
from tests.support.doctor_machine import (
    CLAUDE_ENV,
    CODEX_HTTP,
    ENABLED,
    HOST,
    SECRET,
    SERVICES,
    Machine,
    find,
    one,
    replace_settings,
    settings_of,
    through_seams,
    tree,
    write,
)
from tests.support.host_probes import fake_machine_access
from tests.support.producer_clickhouse import FakeClickHouse, FakeService

_LEFT_TO_THE_HOST = (
    "signoz",
    "schedule",
    "prompt_labels",
    "dashboard",
    "daily_anchor_rollups",
)
_NO_CLICKHOUSE = "an additional machine has no ClickHouse; run doctor on the host"
_HOST_LOGS = f"http://{HOST}:4318/v1/logs"
_HOOKS_FIX = (
    "remove [hooks] otlp_logs_endpoint from the config, so records go to "
    "[machine] export_endpoint's /v1/logs"
)


def test_a_healthy_machine_passes_and_the_doctor_only_reads(machine: Machine) -> None:
    before = tree(machine.home.parent)

    result = machine.report()

    assert result["passed"] is True, [c for c in result["checks"] if c["status"] == "fail"]
    assert result["summary"]["fail"] == 0
    assert sum(result["summary"].values()) == len(result["checks"])
    assert {item["status"] for item in result["checks"]} <= {"pass", "off"}
    assert tree(machine.home.parent) == before
    assert machine.posted == []
    assert all(sql.split()[0] in ("SELECT", "SHOW", "CHECK") for sql in machine.executed)
    telemetry = [sql for sql in machine.executed if "rows_24h" in sql]
    assert len(telemetry) == 1
    assert all(f"'{service}'" in telemetry[0] for service in SERVICES)
    assert [item.get("harness") for item in find(result, "telemetry", "codex")] == ["codex"]


def test_secret_values_never_appear_in_the_report(
    machine: Machine,
    monkeypatch: pytest.MonkeyPatch,
    capsys: pytest.CaptureFixture[str],
    relay_state: Path,
) -> None:
    endpoint = f"https://user:{SECRET}@collector.example:4318/?t={SECRET}"
    replace_settings(machine, {**CLAUDE_ENV, "OTEL_EXPORTER_OTLP_ENDPOINT": endpoint})
    (machine.home / ".codex/config.toml").write_text(
        "[otel]\nexporter = { otlp-http = { endpoint = "
        f'"https://collector.example/v1/logs", protocol = "binary", headers = {{ k = "{SECRET}" }} '
        "} }\n"
    )
    monkeypatch.setenv("TYPESAFE_API_KEY", SECRET)
    scheduler, access = through_seams(machine)

    code = main(
        ["--config", str(machine.config), "doctor", "--live", "--drift"],
        scheduler=scheduler,
        machine=access,
    )

    output = capsys.readouterr().out
    assert code == EXIT_FACTS
    assert SECRET not in output
    claude = settings_of(one(json.loads(output), "export_settings", "claude-code"))
    assert claude["OTEL_EXPORTER_OTLP_ENDPOINT"] == (
        "fail",
        "is 'https://collector.example:4318/', expected 'http://127.0.0.1:4318'",
    )
    codex = settings_of(find(json.loads(output), "export_settings", "codex")[0])
    assert codex["exporter"][1].startswith("is otlp-http https://collector.example/v1/logs,")


def test_a_check_that_raises_reports_only_its_error_class(machine: Machine) -> None:
    def broken() -> dict[str, Any]:
        raise RuntimeError(f"launchctl said {SECRET}")

    def no_which(_binary: str) -> str | None:
        raise PermissionError(SECRET)

    probes = replace(
        machine.probes,
        schedule_status=broken,
        harness=replace(machine.probes.harness, which=no_which),
    )

    result = machine.report(probes)

    schedule = one(result, "schedule")
    assert (schedule["status"], schedule["detail"]) == (
        "fail",
        "the check raised RuntimeError",
    )
    assert one(result, "binary", "omp")["detail"] == "the check raised PermissionError"
    assert SECRET not in json.dumps(result)
    assert one(result, "dashboard")["status"] == "pass"
    assert result["summary"]["fail"] == 4


def _unreachable(_config: config.AppConfig) -> facts.SqlRunner:
    def run(_sql: str) -> str:
        raise facts.FactsError("Error response from daemon: No such container")

    return run


@pytest.mark.parametrize(
    ("present", "fix"),
    [
        (False, "SigNoz seems absent: only if the user asks for a new one, run the onboarding"),
        (True, "SigNoz is present but its ClickHouse HTTP interface does not answer"),
    ],
)
def test_an_unreachable_clickhouse_asks_signoz_detect_what_to_fix(
    machine: Machine, present: bool, fix: str
) -> None:
    probes = replace(
        machine.probes,
        connect=_unreachable,
        detect=lambda: {"signoz_present": present},
        schedule_status=lambda: {"scheduler": "launchd", "label": "x", "installed": False},
    )

    result = machine.report(probes, drift=True)

    signoz = one(result, "signoz")
    assert signoz["status"] == "fail"
    assert signoz["detail"] == (
        "ClickHouse is unreachable: Error response from daemon: No such container"
    )
    assert signoz["fix"].startswith(fix)
    assert one(result, "telemetry", "omp")["status"] == "info"
    assert one(result, "schedule")["status"] == "info"
    assert one(result, "drift")["status"] == "info"


def test_a_failing_signoz_detect_still_gives_a_fix(machine: Machine) -> None:
    def broken() -> dict[str, Any]:
        raise OSError("docker")

    probes = replace(machine.probes, connect=_unreachable, detect=broken)

    signoz = one(machine.report(probes), "signoz")

    assert signoz["fix"].startswith("`signoz detect` raised OSError")


def test_failing_preflight_checks_are_named(machine: Machine) -> None:
    probes = replace(machine.probes, connect=lambda _config: machine.run_sql({"INSERT": "0"}))

    result = machine.report(probes)

    signoz = one(result, "signoz")
    assert signoz["status"] == "fail"
    assert signoz["detail"].startswith("failing preflight checks: facts_database_grants: missing ")
    assert "INSERT" in signoz["detail"]
    assert signoz["failing"] == ["facts_database_grants"]
    assert "never weaken a check" in signoz["fix"]
    assert one(result, "telemetry", "omp")["status"] == "pass"


def test_closed_collector_ports_and_a_missing_hooks_endpoint(machine: Machine) -> None:
    probes = replace(machine.probes, tcp_open=lambda _host, _port: False)

    result = machine.report(probes)

    assert one(result, "collector_http")["status"] == "fail"
    grpc = one(result, "collector_grpc")
    assert grpc["status"] == "warn"
    assert "export over OTLP/gRPC" in grpc["fix"]
    hooks_endpoint = one(result, "hooks_endpoint")
    assert hooks_endpoint["status"] == "fail"
    assert "otlp_endpoint" in hooks_endpoint["fix"]


def test_the_collector_checks_dial_the_configured_otlp_http_port(machine: Machine) -> None:
    machine.config.write_text(
        machine.config.read_text() + '[signoz]\notlp_endpoint = "http://127.0.0.1:14318"\n'
    )
    dialled: list[tuple[str, int]] = []

    def tcp_open(host: str, port: int) -> bool:
        dialled.append((host, port))
        return True

    result = machine.report(replace(machine.probes, tcp_open=tcp_open))

    assert {("127.0.0.1", 14318), ("127.0.0.1", 4317)} <= set(dialled)
    details = {name: one(result, name)["detail"] for name in ("collector_http", "collector_grpc")}
    assert details == {
        "collector_http": "OTLP/HTTP 127.0.0.1:14318 accepts connections",
        "collector_grpc": "OTLP/gRPC 127.0.0.1:4317 accepts connections",
    }


def test_a_partly_enabled_profile_counts_only_its_enabled_surfaces(machine: Machine) -> None:
    machine.config.write_text(machine.config.read_text().replace('"codex"]', '"codex_exec"]'))

    result = machine.report()

    codex = one(result, "telemetry", "codex")
    assert codex["status"] == "pass"
    assert set(codex["services"]) == {"codex_exec"}
    disabled = one(result, "disabled_harnesses")
    assert disabled["status"] == "warn"
    assert disabled["harnesses"] == ["codex-app-server", "codex_cli_rs"]
    assert "harness impact" in disabled["fix"]


def test_without_a_hooks_endpoint_records_go_to_the_collectors_logs_url(
    machine: Machine,
) -> None:
    machine.config.write_text(
        machine.config.read_text().replace(
            '[hooks]\notlp_logs_endpoint = "http://127.0.0.1:4318/v1/logs"\n', ""
        )
    )
    environ = {"OTEL_EXPORTER_OTLP_ENDPOINT": "http://elsewhere.example:4318"}
    probes = replace(machine.probes, harness=replace(machine.probes.harness, environ=environ))

    hooks_endpoint = one(machine.report(probes), "hooks_endpoint")

    assert (hooks_endpoint["status"], hooks_endpoint["detail"]) == (
        "pass",
        "127.0.0.1:4318 accepts connections",
    )
    unreachable = replace(probes, tcp_open=lambda _host, port: port != 4318)
    assert one(machine.report(unreachable), "hooks_endpoint")["status"] == "fail"


def test_live_reports_a_collector_that_does_not_answer(machine: Machine) -> None:
    def refused(_url: str, _body: bytes) -> int:
        raise ConnectionRefusedError

    result = machine.report(replace(machine.probes, post_json=refused), live=True)

    live = one(result, "collector_live")
    assert (live["status"], live["detail"]) == (
        "fail",
        "an empty OTLP/HTTP logs request got no answer (ConnectionRefusedError)",
    )


def test_an_unknown_enabled_harness_fails_the_harness_block(machine: Machine) -> None:
    machine.config.write_text(machine.config.read_text().replace('"codex"]', '"cursor"]'))

    result = machine.report()

    harnesses = one(result, "harnesses")
    assert harnesses["status"] == "fail"
    assert "unknown harness cursor" in harnesses["detail"]
    assert find(result, "binary", "omp") == []


def test_the_spool_warns_on_rejections_and_reports_last_error(machine: Machine) -> None:
    write(machine.relay_state / "spool/rejected/a.json", "{}")
    write(machine.relay_state / "spool/b.json", "{}")
    write(
        machine.relay_state / "spool-state.json",
        json.dumps({"sent_total": {}, "last_error_class": "http_400"}),
    )

    spool = one(machine.report(), "spool")

    assert spool["status"] == "warn"
    assert spool["detail"] == "1 pending, 1 rejected; last send error http_400"
    assert "move them back" in spool["fix"]
    assert "relay flush" in spool["fix"]


@pytest.mark.parametrize(
    ("status", "expected"),
    [
        (
            {"scheduler": "launchd", "label": "dev", "installed": True, "loaded": False},
            {"schedule": "fail"},
        ),
        (
            {"scheduler": "launchd", "label": "dev", "installed": False, "loaded": False},
            {"schedule": "fail"},
        ),
        (
            {
                "scheduler": "launchd",
                "label": "dev",
                "installed": False,
                "loaded": False,
                "legacy": {"label": "com.old", "installed": True, "loaded": True},
            },
            {"schedule": "warn"},
        ),
        (
            {
                "scheduler": "launchd",
                "label": "dev",
                "installed": True,
                "loaded": True,
                "legacy": {"label": "com.old", "installed": True, "loaded": True},
            },
            {"schedule": "pass", "schedule_legacy": "warn"},
        ),
        (
            {
                "scheduler": "launchd",
                "label": "dev",
                "installed": False,
                "loaded": False,
                "legacy": {"label": "com.old", "installed": True, "loaded": False},
            },
            {"schedule": "fail", "schedule_legacy": "warn"},
        ),
        (
            {
                "scheduler": "systemd",
                "unit": "t",
                "installed": True,
                "loaded": True,
                "linger": False,
            },
            {"schedule": "pass", "schedule_linger": "warn"},
        ),
        (
            {
                "scheduler": "systemd",
                "unit": "t",
                "installed": True,
                "loaded": True,
                "linger": True,
            },
            {"schedule": "pass", "schedule_linger": "pass"},
        ),
    ],
)
def test_the_schedule_on_the_signoz_host(
    machine: Machine, status: dict[str, Any], expected: dict[str, str]
) -> None:
    result = machine.report(replace(machine.probes, schedule_status=lambda: status))

    names = {item["name"] for item in result["checks"] if item["name"].startswith("schedule")}
    assert names == set(expected)
    assert {name: one(result, name)["status"] for name in expected} == expected


@pytest.mark.parametrize(
    ("command", "environ", "omp", "expected"),
    [
        (True, {}, None, "pass"),
        (False, {"TYPESAFE_API_KEY": SECRET}, None, "off"),
        (False, {}, "/bin/omp", "off"),
        (False, {}, None, "off"),
    ],
)
def test_prompt_labels_check_presence_only(
    machine: Machine, command: bool, environ: dict[str, str], omp: str | None, expected: str
) -> None:
    if not command:
        machine.config.write_text(
            machine.config.read_text().replace(
                '[labels]\ntypesafe_key_command = ["security", "find-generic-password", "-w"]\n',
                "",
            )
        )
    harness = replace(
        machine.probes.harness,
        environ=environ,
        which=lambda binary: omp if binary == "omp" else f"/bin/{binary}",
    )

    labels = one(machine.report(replace(machine.probes, harness=harness)), "prompt_labels")

    assert labels["status"] == expected
    assert SECRET not in json.dumps(labels)


@pytest.mark.parametrize(
    ("environ", "answer", "expected", "detail"),
    [
        ({}, (200, b"Ok.\n"), "pass", "ClickHouse at [signoz] clickhouse_url answers /ping"),
        (
            {},
            (404, b""),
            "warn",
            "ClickHouse at [signoz] clickhouse_url answered /ping with HTTP 404",
        ),
        (
            {"INTROSPECTION_CLICKHOUSE_URL": "http://clickhouse.example:8123"},
            (200, b"Ok.\n"),
            "warn",
            "the URL in INTROSPECTION_CLICKHOUSE_URL is not on this machine, so the dashboard "
            "refuses it",
        ),
    ],
)
def test_the_dashboard_url_must_be_local_and_answer_ping(
    machine: Machine,
    environ: dict[str, str],
    answer: tuple[int, bytes],
    expected: str,
    detail: str,
) -> None:
    probes = replace(
        machine.probes,
        http_get=lambda _url: answer,
        harness=replace(machine.probes.harness, environ=environ),
        dashboard_status=lambda: {"scheduler": "launchd", "installed": False},
    )

    dashboard = one(machine.report(probes), "dashboard")

    assert (dashboard["status"], dashboard["detail"]) == (expected, detail)
    assert "clickhouse.example" not in json.dumps(dashboard)


def test_an_installed_dashboard_service_is_checked_at_the_config_url(machine: Machine) -> None:
    asked: list[str] = []

    def http_get(url: str) -> tuple[int, bytes]:
        asked.append(url)
        return 200, b"Ok.\n"

    probes = replace(
        machine.probes,
        http_get=http_get,
        harness=replace(
            machine.probes.harness,
            environ={"INTROSPECTION_CLICKHOUSE_URL": "http://clickhouse.example:8123"},
        ),
    )

    dashboard = one(machine.report(probes), "dashboard")

    assert dashboard["detail"] == "ClickHouse at [signoz] clickhouse_url answers /ping"
    assert not any("clickhouse.example" in url for url in asked)


def test_a_raising_dashboard_service_probe_keeps_the_url_check(machine: Machine) -> None:
    def no_systemctl() -> dict[str, Any]:
        raise FileNotFoundError("systemctl")

    result = machine.report(replace(machine.probes, dashboard_status=no_systemctl))

    assert one(result, "dashboard_service")["status"] == "fail"
    assert one(result, "dashboard")["status"] == "pass"


def test_a_closed_grpc_port_is_info_when_no_harness_exports_over_grpc(machine: Machine) -> None:
    replace_settings(
        machine,
        {
            **CLAUDE_ENV,
            "OTEL_EXPORTER_OTLP_ENDPOINT": "http://127.0.0.1:4318",
            "OTEL_EXPORTER_OTLP_PROTOCOL": "http/protobuf",
        },
    )
    write(machine.home / ".codex/config.toml", CODEX_HTTP)
    probes = replace(machine.probes, tcp_open=lambda _host, port: port != 4317)

    result = machine.report(probes)

    assert result["passed"] is True
    grpc = one(result, "collector_grpc")
    assert grpc["status"] == "info"
    assert grpc["fix"].startswith("only if a harness exports over OTLP/gRPC")


def test_an_unanswered_dashboard_ping_warns_with_the_compose_note(machine: Machine) -> None:
    def timed_out(_url: str) -> tuple[int, bytes]:
        raise TimeoutError

    dashboard = one(machine.report(replace(machine.probes, http_get=timed_out)), "dashboard")

    assert dashboard["status"] == "warn"
    assert dashboard["detail"].endswith("does not answer /ping (TimeoutError)")
    assert "does not publish port 8123" in dashboard["fix"]


def test_drift_warns_per_drifted_or_unreadable_service_and_unregistered_or_unnamed_producer(
    machine: Machine,
) -> None:
    calls: list[tuple[Path | None, Sequence[str]]] = []

    def drift(_run: facts.SqlRunner, saved: Path | None, services: Sequence[str]) -> dict[str, Any]:
        calls.append((saved, services))
        return {
            "services": [
                {
                    "service": "claude-code",
                    "status": "drifted",
                    "added": {"span_names": ["a", "b"], "event_names": []},
                    "removed": {"attribute_keys": ["c"]},
                },
                {"service": "oh-my-pi", "status": "unchanged"},
                {"service": "codex_exec", "status": "invalid_baseline"},
                {"service": "codex_cli_rs", "status": "no_baseline"},
            ],
            "unregistered": ["opencode"],
            "unnamed_rows": 12,
            "drifted": True,
        }

    result = machine.report(replace(machine.probes, drift_report=drift), drift=True)

    drift_checks = {item["service"]: item for item in find(result, "drift")}
    assert {service: item["status"] for service, item in drift_checks.items()} == {
        "claude-code": "warn",
        "oh-my-pi": "pass",
        "codex_exec": "warn",
        "codex_cli_rs": "info",
        "opencode": "warn",
    }
    assert drift_checks["claude-code"]["detail"].startswith("claude-code gained 2 and lost 1")
    assert "producers profile opencode" in drift_checks["opencode"]["fix"]
    unnamed = one(result, "drift_unnamed")
    assert (unnamed["status"], unnamed["unnamed_rows"]) == ("info", 12)
    assert unnamed["detail"].startswith("12 rows have an empty service.name")
    assert "set OTEL_SERVICE_NAME on the producer" in unnamed["fix"]
    assert calls == [(None, facts.enabled_harnesses(facts.load_registry(), ENABLED))]


def test_drift_without_any_baseline_is_one_info(machine: Machine) -> None:
    probes = replace(
        machine.probes,
        drift_report=lambda _run, _saved, services: {
            "services": [{"service": service, "status": "no_baseline"} for service in services],
            "unregistered": [],
            "unnamed_rows": 0,
            "drifted": False,
        },
    )

    result = machine.report(probes, drift=True)

    drift = one(result, "drift")
    assert (drift["status"], drift["detail"]) == ("info", "no baseline: no fingerprint is saved")
    assert "producers fingerprint --save" in drift["fix"]
    assert find(result, "drift_unnamed") == []
    assert find(machine.report(), "drift") == []


def test_a_config_that_does_not_load_fails_and_the_defaults_carry_on(
    machine: Machine,
) -> None:
    missing = machine.config.with_name("missing.toml")

    result = doctor.report(
        doctor.Options(config_path=missing, relay_state=machine.relay_state), machine.probes
    )

    config_check = one(result, "config")
    assert config_check["status"] == "fail"
    assert "configuration file does not exist" in config_check["detail"]
    assert find(result, "binary", "codex")


def test_an_absent_default_config_means_the_defaults(machine: Machine) -> None:
    assert not config.default_config_path().exists()

    result = doctor.report(doctor.Options(relay_state=machine.relay_state), machine.probes)

    assert one(result, "config")["status"] == "info"
    assert one(result, "hooks_endpoint")["detail"] == "127.0.0.1:4318 accepts connections"


def test_the_command_prints_one_json_report_and_exits_by_its_result(
    machine: Machine,
    capsys: pytest.CaptureFixture[str],
    relay_state: Path,
) -> None:
    scheduler, access = through_seams(machine)
    argv = ["--config", str(machine.config), "doctor"]

    assert main(argv, scheduler=scheduler, machine=access) == 0
    report = json.loads(capsys.readouterr().out)
    assert report["passed"] is True, [c for c in report["checks"] if c["status"] == "fail"]
    assert set(report["summary"]) == {"pass", "warn", "fail", "off", "info"}

    def refused(_host: str, _port: int) -> socket.socket:
        raise ConnectionRefusedError

    closed = replace(access, network=replace(access.network, connect=refused))
    assert main(argv, scheduler=scheduler, machine=closed) == EXIT_FACTS
    assert json.loads(capsys.readouterr().out)["passed"] is False


def test_the_command_wires_the_probes_that_touch_this_machine(tmp_path: Path) -> None:
    access, posted = fake_machine_access()
    run = FakeClickHouse({"claude-code": FakeService(spans={"claude_code.interaction": 5})})
    baseline = producers.fingerprint(run, ["claude-code"], 7)["claude-code"]
    producers.save_fingerprint(baseline, producers.fingerprint_dir())
    probes = doctor.default_probes(machine=access)

    assert probes.connect(config.AppConfig())("SELECT version()") == "25.5.6.14"
    additional = config.parse_config({
        "machine": {"role": "additional", "export_endpoint": "http://signoz-host.example:4318"}
    })
    with pytest.raises(config.ConfigurationError, match='role = "additional"'):
        probes.connect(additional)
    assert probes.tcp_open("127.0.0.1", 4318) is True
    assert probes.post_json("http://127.0.0.1:4318/v1/logs", b"{}") == 200
    assert posted == [("http://127.0.0.1:4318/v1/logs", b"{}")]
    assert probes.http_get("http://127.0.0.1:8123/ping") == (200, b"Ok.\n")
    assert probes.harness.home == Path.home()
    assert probes.detect()["signoz_present"] is False
    saved = probes.drift_report(run, None, ["claude-code"])["services"]
    chosen = probes.drift_report(run, tmp_path, ["claude-code"])["services"]
    assert [entry["status"] for entry in saved] == ["unchanged"]
    assert [entry["status"] for entry in chosen] == ["no_baseline"]


@pytest.mark.parametrize(
    ("status", "http_response", "expected", "expected_state"),
    [
        ({"installed": False, "loaded": False}, (200, b""), "off", None),
        ({"installed": True, "loaded": False}, (200, b""), "warn", None),
        ({"installed": True, "loaded": True}, None, "warn", "unreachable"),
        (
            {"installed": True, "loaded": True},
            (503, b'{"error":"ClickHouse down"}'),
            "warn",
            "backend_error",
        ),
        (
            {"installed": True, "loaded": True},
            (200, b"<html>not dashboard</html>"),
            "warn",
            "non_dashboard",
        ),
        (
            {"installed": True, "loaded": True},
            (200, b'{"signals":[],"harnesses":[]}'),
            "pass",
            None,
        ),
    ],
)
def test_doctor_checks_the_dashboard_service_and_its_port(
    machine: Machine,
    status: dict[str, bool],
    http_response: tuple[int, bytes] | None,
    expected: str,
    expected_state: str | None,
) -> None:
    def http_get(url: str) -> tuple[int, bytes]:
        if "/api/registry" in url:
            if http_response is None:
                raise ConnectionRefusedError
            return http_response
        return 200, b"Ok.\n"

    probes = replace(
        machine.probes,
        dashboard_status=lambda: status,
        http_get=http_get,
    )

    service = one(machine.report(probes), "dashboard_service")

    assert service["status"] == expected
    if expected_state is not None:
        assert service["readiness_state"] == expected_state
    if expected != "pass":
        assert "dashboard install --repo <checkout>" in service["fix"]
        assert f"--config {machine.config.resolve()}" in service["fix"]


def test_an_additional_machine_checks_the_host_collector_and_leaves_signoz_to_the_host(
    additional_machine: Machine,
) -> None:
    dialled: list[tuple[str, int]] = []

    def tcp_open(host: str, port: int) -> bool:
        dialled.append((host, port))
        return True

    before = tree(additional_machine.home.parent)

    result = additional_machine.report(
        replace(additional_machine.probes, tcp_open=tcp_open), drift=True
    )

    assert result["passed"] is True, [c for c in result["checks"] if c["status"] == "fail"]
    assert [item["name"] for item in result["checks"] if "harness" not in item] == [
        "config",
        "signoz",
        "host_collector",
        "hooks_endpoint",
        "disabled_harnesses",
        "spool",
        "schedule",
        "prompt_labels",
        "dashboard",
        "daily_anchor_rollups",
        "drift",
    ]
    for name in _LEFT_TO_THE_HOST:
        item = one(result, name)
        assert (item["status"], item["fix"]) == (
            "info",
            "run `agent-introspection doctor` on the host",
        )
        assert item["detail"].startswith("not checked on an additional machine: ")
    assert one(result, "drift")["detail"] == f"not checked: {_NO_CLICKHOUSE}"
    assert {item["detail"] for item in result["checks"] if item["name"] == "telemetry"} == {
        f"not counted: {_NO_CLICKHOUSE}"
    }
    exports = [item for item in result["checks"] if item["name"] == "export_settings"]
    assert {item["status"] for item in exports} == {"pass"}
    claude = settings_of(one(result, "export_settings", "claude-code"))
    assert claude["OTEL_EXPORTER_OTLP_ENDPOINT"] == ("pass", "satisfied (grpc)")
    assert one(result, "host_collector")["detail"] == (
        f"the host's collector {HOST}:4318 accepts connections"
    )
    assert one(result, "hooks_endpoint")["detail"] == f"{HOST}:4318 accepts connections"
    assert {host for host, _ in dialled} == {HOST}
    assert tree(additional_machine.home.parent) == before


def test_live_posts_the_empty_request_to_the_hosts_collector(
    additional_machine: Machine,
) -> None:
    result = additional_machine.report(live=True)

    assert one(result, "collector_live")["status"] == "pass"
    assert additional_machine.posted == [(_HOST_LOGS, doctor.EMPTY_LOGS_REQUEST)]


def test_records_and_exports_that_miss_the_host_are_named(additional_machine: Machine) -> None:
    replace_settings(additional_machine, CLAUDE_ENV)
    probes = replace(additional_machine.probes, tcp_open=lambda host, _port: host != HOST)

    result = additional_machine.report(probes)

    assert result["passed"] is False
    collector = one(result, "host_collector")
    assert collector["status"] == "fail"
    assert "[machine] export_endpoint" in collector["fix"]
    hooks = one(result, "hooks_endpoint")
    assert hooks["status"] == "fail"
    claude = settings_of(one(result, "export_settings", "claude-code"))
    assert claude["OTEL_EXPORTER_OTLP_ENDPOINT"] == (
        "fail",
        f"is 'http://localhost:4317', expected 'http://{HOST}:4318'",
    )


def test_without_a_hooks_endpoint_records_go_to_the_hosts_logs_url(
    additional_machine: Machine,
) -> None:
    result = additional_machine.report(live=True)

    assert one(result, "hooks_endpoint")["status"] == "pass"
    assert additional_machine.posted == [(_HOST_LOGS, doctor.EMPTY_LOGS_REQUEST)]


def _rollup_doctor(
    machine: Machine,
    *,
    rollup: dict[str, Any] | Exception | None,
    snapshot: dict[str, Any] | Exception | None,
    refreshers: Sequence[dict[str, Any]] | Exception = (),
) -> dict[str, Any]:
    base_run = machine.run_sql()

    def run(sql: str) -> str:
        if "FROM introspection.daily_anchor_rollups FINAL" in sql:
            if isinstance(rollup, Exception):
                raise rollup
            return json.dumps(rollup) if rollup is not None else ""
        if "FROM introspection.task_diagnostics_snapshot" in sql:
            if isinstance(snapshot, Exception):
                raise snapshot
            return json.dumps(snapshot) if snapshot is not None else ""
        if "FROM system.view_refreshes" in sql:
            if isinstance(refreshers, Exception):
                raise refreshers
            return "\n".join(json.dumps(row) for row in refreshers)
        return base_run(sql)

    return one(
        machine.report(replace(machine.probes, connect=lambda _cfg: run)),
        "daily_anchor_rollups",
    )


def _scheduled_rollup_refreshers() -> list[dict[str, str]]:
    return [
        {
            "view": facts.ROLLUP_TODAY_REFRESHER,
            "status": "Scheduled",
            "last_success_time": "2026-12-07 20:39:00",
            "last_refresh_time": "2026-12-07 20:39:00",
            "exception": "",
        },
        {
            "view": facts.ROLLUP_HISTORY_REFRESHER,
            "status": "Scheduled",
            "last_success_time": "2026-12-07 01:00:00",
            "last_refresh_time": "2026-12-07 01:00:00",
            "exception": "",
        },
    ]


def test_doctor_daily_anchor_rollups_passes_when_fresh_or_idle(machine: Machine) -> None:
    fresh = _rollup_doctor(
        machine,
        rollup={
            "rows": "120",
            "active_days": "45",
            "min_date": "2026-09-01",
            "max_date": "2026-12-07",
        },
        snapshot={"rows": "500", "max_date": "2026-12-07"},
        refreshers=_scheduled_rollup_refreshers(),
    )
    assert fresh["status"] == "pass"
    assert fresh["rows"] == 120
    assert fresh["active_days"] == 45
    assert fresh["min_date"] == "2026-09-01"
    assert fresh["max_date"] == "2026-12-07"
    assert "120 rows across 45 active days" in fresh["detail"]

    # Idle host: last task was 10 days ago, but rollups match snapshot max_date.
    idle = _rollup_doctor(
        machine,
        rollup={
            "rows": "80",
            "active_days": "30",
            "min_date": "2026-09-01",
            "max_date": "2026-11-27",
        },
        snapshot={"rows": "200", "max_date": "2026-11-27"},
        refreshers=_scheduled_rollup_refreshers(),
    )
    assert idle["status"] == "pass"


def test_doctor_daily_anchor_rollups_warns_when_stale_or_refresher_failing(
    machine: Machine,
) -> None:
    stale = _rollup_doctor(
        machine,
        rollup={
            "rows": "100",
            "active_days": "40",
            "min_date": "2026-09-01",
            "max_date": "2026-12-03",
        },
        snapshot={"rows": "500", "max_date": "2026-12-07"},
        refreshers=_scheduled_rollup_refreshers(),
    )
    assert stale["status"] == "warn"
    assert "lags task_diagnostics_snapshot (2026-12-07) by 4 day(s)" in stale["detail"]
    assert "refresh_daily_anchor_rollups_today" in stale["fix"]

    failing_refreshers = _scheduled_rollup_refreshers()
    failing_refreshers[0]["exception"] = f"MEMORY_LIMIT_EXCEEDED token={SECRET}"
    failing = _rollup_doctor(
        machine,
        rollup={
            "rows": "120",
            "active_days": "45",
            "min_date": "2026-09-01",
            "max_date": "2026-12-07",
        },
        snapshot={"rows": "500", "max_date": "2026-12-07"},
        refreshers=failing_refreshers,
    )
    assert failing["status"] == "warn"
    assert f"{facts.ROLLUP_TODAY_REFRESHER} reported a refresh error" in failing["detail"]
    assert SECRET not in json.dumps(failing)

    disabled_refreshers = _scheduled_rollup_refreshers()
    disabled_refreshers[1]["status"] = "Disabled"
    disabled = _rollup_doctor(
        machine,
        rollup={
            "rows": "120",
            "active_days": "45",
            "min_date": "2026-09-01",
            "max_date": "2026-12-07",
        },
        snapshot={"rows": "500", "max_date": "2026-12-07"},
        refreshers=disabled_refreshers,
    )
    assert disabled["status"] == "warn"
    assert f"{facts.ROLLUP_HISTORY_REFRESHER} is Disabled" in disabled["detail"]

    missing_refresher = _rollup_doctor(
        machine,
        rollup={
            "rows": "120",
            "active_days": "45",
            "min_date": "2026-09-01",
            "max_date": "2026-12-07",
        },
        snapshot={"rows": "500", "max_date": "2026-12-07"},
        refreshers=[_scheduled_rollup_refreshers()[0]],
    )
    assert missing_refresher["status"] == "warn"
    assert f"{facts.ROLLUP_HISTORY_REFRESHER} missing" in missing_refresher["detail"]


def test_doctor_daily_anchor_rollups_fails_when_empty_or_missing_with_snapshot_rows(
    machine: Machine,
) -> None:
    empty = _rollup_doctor(
        machine,
        rollup={"rows": "0", "active_days": "0", "min_date": "", "max_date": ""},
        snapshot={"rows": "250", "max_date": "2026-12-07"},
        refreshers=_scheduled_rollup_refreshers(),
    )
    assert empty["status"] == "fail"
    assert (
        "daily_anchor_rollups is empty while task_diagnostics_snapshot has 250 rows"
        in empty["detail"]
    )
    assert "refresh_daily_anchor_rollups_history" in empty["fix"]

    missing = _rollup_doctor(
        machine,
        rollup=facts.FactsError("UNKNOWN_TABLE"),
        snapshot={"rows": "250", "max_date": "2026-12-07"},
    )
    assert missing["status"] == "fail"
    assert "introspection.daily_anchor_rollups is missing or unreadable" in missing["detail"]
    assert "facts install" in missing["fix"]
    assert f"--config {machine.config.resolve()}" in missing["fix"]

    not_installed = _rollup_doctor(
        machine,
        rollup=facts.FactsError("Database introspection does not exist"),
        snapshot=facts.FactsError("Database introspection does not exist"),
    )
    assert not_installed["status"] == "info"
    assert not_installed["detail"] == "not checked: FactsError"

    unreachable = one(
        machine.report(
            replace(
                machine.probes,
                connect=_unreachable,
                detect=lambda: {"signoz_present": False},
            )
        ),
        "daily_anchor_rollups",
    )
    assert unreachable["status"] == "info"
    assert "ClickHouse is unreachable" in unreachable["detail"]


def test_doctor_fails_when_facts_store_tables_or_refreshers_are_missing(machine: Machine) -> None:
    base_run = machine.run_sql()

    def empty_facts_store(sql: str) -> str:
        if "FROM system.tables WHERE database = 'introspection'" in sql:
            return ""
        return base_run(sql)

    report = machine.report(replace(machine.probes, connect=lambda _cfg: empty_facts_store))
    assert report["passed"] is False
    fs = one(report, "facts_store")
    assert fs["status"] == "fail"
    assert "spans" in fs["missing_tables"]
    assert "load_hook_events" in fs["missing_refreshers"]
    assert f"--config {machine.config.resolve()}" in fs["fix"]
    assert "facts install" in fs["fix"]


def test_host_collector_http_uses_scheme_default_ports(machine: Machine) -> None:
    machine.config.write_text(
        machine.config.read_text() + '[signoz]\notlp_endpoint = "https://localhost"\n'
    )
    dialled: list[tuple[str, int]] = []

    def tcp_open(host: str, port: int) -> bool:
        dialled.append((host, port))
        return True

    result = machine.report(replace(machine.probes, tcp_open=tcp_open))
    assert ("localhost", 443) in dialled
    assert one(result, "collector_http")["detail"] == "OTLP/HTTP localhost:443 accepts connections"


def test_doctor_fails_when_view_refreshers_oom_wait_or_never_succeed(machine: Machine) -> None:
    base_run = machine.run_sql()
    oom_rows = [
        {
            "view": "refresh_task_outcomes_history",
            "status": "Scheduled",
            "last_success_time": None,
            "last_refresh_time": "2026-12-10 01:00:00",
            "exception": f"Code: 241. DB::Exception: MEMORY_LIMIT_EXCEEDED secret={SECRET}",
        },
        {
            "view": "refresh_task_diagnostics_history",
            "status": "WaitingForDependencies",
            "last_success_time": None,
            "last_refresh_time": "1970-01-01 00:00:00",
            "exception": "",
        },
        {
            "view": facts.ROLLUP_HISTORY_REFRESHER,
            "status": "WaitingForDependencies",
            "last_success_time": None,
            "last_refresh_time": "1970-01-01 00:00:00",
            "exception": "",
        },
        {
            "view": facts.ROLLUP_TODAY_REFRESHER,
            "status": "Scheduled",
            "last_success_time": "2026-12-10 10:00:00",
            "last_refresh_time": "2026-12-10 10:00:00",
            "exception": "",
        },
    ]

    def run_oom(sql: str) -> str:
        if "FROM introspection.daily_anchor_rollups FINAL" in sql:
            return json.dumps({
                "rows": "120",
                "active_days": "45",
                "min_date": "2026-09-01",
                "max_date": "2026-12-10",
            })
        if "FROM introspection.task_diagnostics_snapshot" in sql:
            return json.dumps({"rows": "500", "max_date": "2026-12-10"})
        if "FROM system.view_refreshes" in sql:
            return "\n".join(json.dumps(r) for r in oom_rows)
        return base_run(sql)

    report = machine.report(replace(machine.probes, connect=lambda _cfg: run_oom))
    assert report["passed"] is False
    assert SECRET not in json.dumps(report)
    fs = one(report, "facts_store")
    assert fs["status"] == "fail"
    assert fs["failed_refreshers"] == ["refresh_task_outcomes_history"]
    assert set(fs["waiting_refreshers"]) == {
        "refresh_task_diagnostics_history",
        facts.ROLLUP_HISTORY_REFRESHER,
    }
    assert "Code: 241 MEMORY_LIMIT_EXCEEDED" in fs["detail"]
    rollups = one(report, "daily_anchor_rollups")
    assert rollups["status"] == "warn"
    assert f"{facts.ROLLUP_HISTORY_REFRESHER} is WaitingForDependencies" in rollups["detail"]

    never_rows = [
        {
            "view": "refresh_task_outcomes_history",
            "status": "Scheduled",
            "last_success_time": None,
            "last_refresh_time": "1970-01-01 00:00:00",
            "exception": "",
        }
    ]

    def run_never(sql: str) -> str:
        if "FROM system.view_refreshes" in sql:
            return "\n".join(json.dumps(r) for r in never_rows)
        return base_run(sql)

    never_report = machine.report(replace(machine.probes, connect=lambda _cfg: run_never))
    assert never_report["passed"] is False
    fs_never = one(never_report, "facts_store")
    assert fs_never["status"] == "fail"
    assert fs_never["never_succeeded_refreshers"] == ["refresh_task_outcomes_history"]


def test_doctor_clickhouse_rbac_check_reports_isolation_status(machine: Machine) -> None:
    base_run = machine.run_sql()

    def isolated_run(sql: str) -> str:
        if "FROM signoz_logs.distributed_logs_v2 LIMIT 1" in sql:
            raise facts.FactsError("Code: 497. DB::Exception: ACCESS_DENIED")
        return base_run(sql)

    isolated_report = machine.report(replace(machine.probes, connect=lambda _cfg: isolated_run))
    assert one(isolated_report, "clickhouse_rbac")["status"] == "pass"

    def privileged_run(sql: str) -> str:
        if "FROM signoz_logs.distributed_logs_v2 LIMIT 1" in sql:
            return "1\n"
        return base_run(sql)

    priv_report = machine.report(replace(machine.probes, connect=lambda _cfg: privileged_run))
    rbac = one(priv_report, "clickhouse_rbac")
    assert rbac["status"] == "warn"
    assert "introspection_reader" in rbac["fix"]
    assert priv_report["passed"] is True

    def missing_table_run(sql: str) -> str:
        if "FROM signoz_logs.distributed_logs_v2 LIMIT 1" in sql:
            raise facts.FactsError("Code: 60. DB::Exception: UNKNOWN_TABLE")
        return base_run(sql)

    missing_report = machine.report(replace(machine.probes, connect=lambda _cfg: missing_table_run))
    assert one(missing_report, "clickhouse_rbac")["status"] == "off"


def test_doctor_reader_mode_distinguishes_isolated_reader_from_admin_preflight_failures(
    machine: Machine,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    base_run = machine.run_sql()

    def reader_run(sql: str) -> str:
        if "FROM signoz_logs.distributed_logs_v2 LIMIT 1" in sql:
            raise facts.FactsError("Code: 497. DB::Exception: ACCESS_DENIED")
        if "FROM signoz_logs.distributed_logs_v2" in sql or "FROM signoz_traces." in sql:
            raise facts.FactsError("Code: 497. DB::Exception: ACCESS_DENIED")
        if "SHOW GRANTS FOR CURRENT_USER" in sql or "system.grants" in sql:
            return "GRANT SELECT ON introspection.*\nGRANT SELECT ON system.view_refreshes\n"
        if "CREATE TABLE" in sql or "DROP DATABASE" in sql or "INSERT INTO" in sql:
            raise facts.FactsError("Code: 497. DB::Exception: ACCESS_DENIED")
        return base_run(sql)

    def reader_preflight(load_config: Any, connect: Any) -> dict[str, Any]:
        connect(load_config())
        return {
            "passed": False,
            "version": "25.5.6.14",
            "checks": [
                {
                    "name": "clickhouse_version",
                    "status": "pass",
                    "detail": "25.5.6.14",
                    "version": "25.5.6.14",
                },
                {"name": "view_refreshes_readable", "status": "pass", "detail": "ok"},
                {
                    "name": "signoz_traces.distributed_signoz_index_v3",
                    "status": "fail",
                    "detail": "Code: 497. DB::Exception: ACCESS_DENIED",
                },
                {
                    "name": "signoz_logs.distributed_logs_v2",
                    "status": "fail",
                    "detail": "Code: 497. DB::Exception: ACCESS_DENIED",
                },
                {
                    "name": "facts_database_grants",
                    "status": "fail",
                    "detail": "missing write grants",
                    "missing": ["CREATE TABLE", "INSERT", "ALTER"],
                },
            ],
        }

    probes = replace(machine.probes, connect=lambda _cfg: reader_run)
    monkeypatch.setattr(preflight, "report", reader_preflight)
    report = machine.report(probes)
    sig = one(report, "signoz")
    assert sig["status"] == "pass"
    assert sig["mode"] == "reader"
    assert set(sig["skipped_admin_checks"]) == {
        "signoz_traces.distributed_signoz_index_v3",
        "signoz_logs.distributed_logs_v2",
        "facts_database_grants",
    }
    assert one(report, "clickhouse_rbac")["status"] == "pass"

    # If a reader-required check (view_refreshes_readable or SELECT grant) fails, signoz fails!
    def broken_reader_preflight(load_config: Any, connect: Any) -> dict[str, Any]:
        connect(load_config())
        return {
            "passed": False,
            "version": "25.5.6.14",
            "checks": [
                {
                    "name": "clickhouse_version",
                    "status": "pass",
                    "detail": "25.5.6.14",
                    "version": "25.5.6.14",
                },
                {"name": "view_refreshes_readable", "status": "fail", "detail": "denied"},
                {
                    "name": "signoz_logs.distributed_logs_v2",
                    "status": "fail",
                    "detail": "ACCESS_DENIED",
                },
            ],
        }

    monkeypatch.setattr(preflight, "report", broken_reader_preflight)
    broken_report = machine.report(probes)
    assert one(broken_report, "signoz")["status"] == "fail"

    def missing_select_preflight(load_config: Any, connect: Any) -> dict[str, Any]:
        connect(load_config())
        return {
            "passed": False,
            "version": "25.5.6.14",
            "checks": [
                {
                    "name": "clickhouse_version",
                    "status": "pass",
                    "detail": "25.5.6.14",
                    "version": "25.5.6.14",
                },
                {"name": "view_refreshes_readable", "status": "pass", "detail": "ok"},
                {
                    "name": "facts_database_grants",
                    "status": "fail",
                    "detail": "missing SELECT",
                    "missing": ["SELECT", "CREATE TABLE"],
                },
            ],
        }

    monkeypatch.setattr(preflight, "report", missing_select_preflight)
    missing_select_report = machine.report(probes)
    assert one(missing_select_report, "signoz")["status"] == "fail"


def test_doctor_spool_surfaces_cross_host_pipeline_raw_spool_exceptions_and_legacy_versions(
    machine: Machine,
) -> None:
    base_run = machine.run_sql()
    fleet_rows = [
        {
            "host": "host-mac",
            "reported_at": "2026-12-12 17:20:00",
            "age_seconds": 45,
            "state": "reporting",
            "pending": 0,
            "rejected": 0,
            "oldest_pending_seconds": 0,
            "last_error_class": "",
            "cli_version": "0.1.0",
            "hooks_sent": 100,
            "hooks_received": 100,
            "hooks_loaded": 100,
        },
        {
            "host": "host-linux",
            "reported_at": "2026-12-12 17:19:00",
            "age_seconds": 120,
            "state": "reporting",
            "pending": 0,
            "rejected": 2,
            "oldest_pending_seconds": 0,
            "last_error_class": "http_400",
            "cli_version": "edge-0.1.0",
            "hooks_sent": 200,
            "hooks_received": 150,
            "hooks_loaded": 150,
        },
        {
            "host": "host-stale",
            "reported_at": "2026-12-12 16:00:00",
            "age_seconds": 4800,
            "state": "unknown",
            "pending": None,
            "rejected": None,
            "oldest_pending_seconds": None,
            "last_error_class": "",
            "cli_version": "relay-0.1.0",
            "hooks_sent": None,
            "hooks_received": None,
            "hooks_loaded": None,
        },
    ]

    def run_with_fleet(sql: str) -> str:
        if "FROM introspection.pipeline_raw_spool" in sql:
            return "\n".join(json.dumps(row) for row in fleet_rows)
        return base_run(sql)

    report = machine.report(replace(machine.probes, connect=lambda _cfg: run_with_fleet))
    spool = one(report, "spool")
    assert spool["status"] == "warn"
    assert "host-mac" in spool["detail"]
    assert "legacy cli_version 0.1.0" in spool["detail"]
    assert "host-linux" in spool["detail"]
    assert "delivery_gap (signoz)" in spool["detail"]
    assert "2 rejected" in spool["detail"]
    assert "last error http_400" in spool["detail"]
    assert "legacy cli_version edge-0.1.0" in spool["detail"]
    assert "host-stale" in spool["detail"]
    assert "heartbeat stale (unknown)" in spool["detail"]
    assert "relay install" in spool["fix"]
    assert "relay doctor" in spool["fix"]
    assert len(spool["fleet_exceptions"]) == 3

    healthy_fleet = [
        {
            "host": "host-new",
            "reported_at": "2026-12-12 17:20:00",
            "age_seconds": 20,
            "state": "reporting",
            "pending": 0,
            "rejected": 0,
            "oldest_pending_seconds": 0,
            "last_error_class": "",
            "cli_version": "relay-0.1.0",
            "hooks_sent": 100,
            "hooks_received": 100,
            "hooks_loaded": 100,
        }
    ]

    def run_healthy_fleet(sql: str) -> str:
        if "FROM introspection.pipeline_raw_spool" in sql:
            return "\n".join(json.dumps(row) for row in healthy_fleet)
        return base_run(sql)

    healthy_spool = one(
        machine.report(replace(machine.probes, connect=lambda _cfg: run_healthy_fleet)), "spool"
    )
    assert healthy_spool["status"] == "pass"
    assert "1 fleet host(s) reporting" in healthy_spool["detail"]
    assert "fleet_exceptions" not in healthy_spool

    def run_spool_error(sql: str) -> str:
        if "FROM introspection.pipeline_raw_spool" in sql:
            raise facts.FactsError("Code: 60. DB::Exception: UNKNOWN_TABLE")
        return base_run(sql)

    skipped_spool = one(
        machine.report(replace(machine.probes, connect=lambda _cfg: run_spool_error)), "spool"
    )
    assert skipped_spool["status"] == "pass"
    assert skipped_spool["detail"] == "0 pending, 0 rejected"


def test_doctor_hook_freshness_flags_active_hook_harness_outage_and_handles_healthy_or_error(
    machine: Machine,
) -> None:
    base_run = machine.run_sql()
    span_epoch = 1_797_092_007
    stale_hook_epoch = span_epoch - 9 * 86_400

    def run_omp_outage(sql: str) -> str:
        if "FROM introspection.hook_events FINAL" in sql and "count_24h" in sql:
            return "\n".join(
                map(
                    json.dumps,
                    [
                        {
                            "source": "spans",
                            "key": "oh-my-pi",
                            "count_24h": "1260",
                            "count_7d": "19756",
                            "latest_epoch": str(span_epoch),
                            "latest": "2026-12-12 16:13:27.000000000",
                        },
                        {
                            "source": "spans",
                            "key": "claude-code",
                            "count_24h": "400",
                            "count_7d": "2800",
                            "latest_epoch": str(span_epoch),
                            "latest": "2026-12-12 16:13:27.000000000",
                        },
                        {
                            "source": "hook_events",
                            "key": "omp",
                            "count_24h": "0",
                            "count_7d": "0",
                            "latest_epoch": str(stale_hook_epoch),
                            "latest": "2026-12-03 10:45:36.000000",
                        },
                        {
                            "source": "hook_events",
                            "key": "claude-code",
                            "count_24h": "350",
                            "count_7d": "2400",
                            "latest_epoch": str(span_epoch - 60),
                            "latest": "2026-12-12 16:12:27.000000",
                        },
                    ],
                )
            )
        return base_run(sql)

    outage_check = one(
        machine.report(replace(machine.probes, connect=lambda _cfg: run_omp_outage)),
        "hook_freshness",
    )
    assert outage_check["status"] == "warn"
    assert "oh-my-pi (omp)" in outage_check["detail"]
    assert "1260 spans in 24h" in outage_check["detail"]
    assert "9 d behind latest span" in outage_check["detail"]
    assert "harness configure omp" in outage_check["fix"]
    assert len(outage_check["outages"]) == 1
    assert outage_check["outages"][0]["producer"] == "omp"

    def run_all_fresh(sql: str) -> str:
        if "FROM introspection.hook_events FINAL" in sql and "count_24h" in sql:
            return "\n".join(
                map(
                    json.dumps,
                    [
                        {
                            "source": "spans",
                            "key": "oh-my-pi",
                            "count_24h": "100",
                            "count_7d": "500",
                            "latest_epoch": str(span_epoch),
                            "latest": "2026-12-12 16:13:27.000000000",
                        },
                        {
                            "source": "hook_events",
                            "key": "omp",
                            "count_24h": "95",
                            "count_7d": "480",
                            "latest_epoch": str(span_epoch - 30),
                            "latest": "2026-12-12 16:12:57.000000",
                        },
                    ],
                )
            )
        return base_run(sql)

    fresh_check = one(
        machine.report(replace(machine.probes, connect=lambda _cfg: run_all_fresh)),
        "hook_freshness",
    )
    assert fresh_check["status"] == "pass"
    assert "oh-my-pi" in fresh_check["detail"]

    def run_hook_query_error(sql: str) -> str:
        if "FROM introspection.hook_events FINAL" in sql and "count_24h" in sql:
            raise facts.FactsError("Code: 60. DB::Exception: UNKNOWN_TABLE")
        return base_run(sql)

    errored_check = one(
        machine.report(replace(machine.probes, connect=lambda _cfg: run_hook_query_error)),
        "hook_freshness",
    )
    assert errored_check["status"] == "info"
    assert errored_check["detail"] == "not checked: FactsError"


def test_doctor_config_check_uses_tilde_for_home_config_path(machine: Machine) -> None:
    home_cfg = write(
        machine.home / ".config/agent-introspection/config.toml",
        machine.config.read_text(),
    )
    result = doctor.report(
        doctor.Options(config_path=home_cfg, relay_state=machine.relay_state),
        machine.probes,
    )
    cfg = one(result, "config")
    assert cfg["status"] == "pass"
    assert cfg["path"] == "~/.config/agent-introspection/config.toml"
    assert cfg["detail"] == "loaded ~/.config/agent-introspection/config.toml"
