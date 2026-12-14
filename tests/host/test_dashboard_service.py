from __future__ import annotations

import os
import plistlib
import subprocess
from collections.abc import Sequence
from pathlib import Path

import pytest

from agent_introspection.foundation.config import (
    AppConfig,
    ConfigurationError,
    DashboardConfig,
    MachineConfig,
    MachineRole,
    SigNozConfig,
    parse_config,
)
from agent_introspection.host import dashboard_service
from agent_introspection.host.dashboard_service import BunProgram
from agent_introspection.host.schedule import SchedulerHost
from tests.support.repo_paths import REPO_ROOT

REPO = REPO_ROOT
BUN = Path("/opt/bun/bin/bun")


class Recorder:
    def __init__(
        self,
        code: int = 0,
        http_response: tuple[int, bytes] = (200, b'{"signals":[],"harnesses":[]}'),
    ) -> None:
        self.code = code
        self.loaded = False
        self.http_response = http_response
        self.http_urls: list[str] = []
        self.bun: list[tuple[tuple[str, ...], Path]] = []
        self.scheduler: list[tuple[str, ...]] = []

    def run_bun(self, command: Sequence[str], cwd: Path) -> subprocess.CompletedProcess[str]:
        self.bun.append((tuple(command), cwd))
        return subprocess.CompletedProcess(list(command), self.code, "", "bun: lockfile changed")

    def http_get(self, url: str) -> tuple[int, bytes]:
        self.http_urls.append(url)
        return self.http_response

    def control(self, *args: str) -> subprocess.CompletedProcess[str]:
        self.scheduler.append(args)
        code = 0 if args[0] != "list" or self.loaded else 113
        return subprocess.CompletedProcess(list(args), code, "", "")

    def host(self, platform: str) -> SchedulerHost:
        return SchedulerHost(platform=platform, launchctl=self.control, systemctl=self.control)

    def program(self) -> BunProgram:
        return BunProgram(locate=lambda _name: str(BUN), run=self.run_bun)


@pytest.fixture
def recorder() -> Recorder:
    return Recorder()


def test_install_builds_in_the_checkout_then_starts_a_kept_alive_launchd_agent(
    recorder: Recorder,
) -> None:
    config = Path("/etc/ai.toml")

    result = dashboard_service.install(
        AppConfig(),
        REPO,
        config,
        recorder.host("darwin"),
        recorder.program(),
        http_get=recorder.http_get,
        ready_timeout=0.0,
    )

    directory = REPO / "dashboard"
    assert recorder.bun == [
        ((str(BUN), "install", "--frozen-lockfile"), directory),
        ((str(BUN), "run", "build"), directory),
    ]
    agent = plistlib.loads(dashboard_service.plist_file().read_bytes())
    assert agent["ProgramArguments"] == [str(BUN), "server.ts"]
    assert agent["WorkingDirectory"] == str(directory)
    assert agent["KeepAlive"] is True
    assert agent["EnvironmentVariables"] == {
        "PATH": "/opt/bun/bin:/usr/bin:/bin:/usr/sbin:/sbin",
        "AGENT_INTROSPECTION_CONFIG": str(config),
    }
    assert recorder.scheduler == [
        ("list", dashboard_service.LABEL),
        ("bootstrap", f"gui/{os.getuid()}", str(dashboard_service.plist_file())),
    ]
    assert recorder.http_urls == ["http://127.0.0.1:4173/api/registry"]
    assert result == {
        "installed": True,
        "ready": True,
        "scheduler": "launchd",
        "directory": str(directory),
        "url": "http://127.0.0.1:4173",
    }


def test_install_reports_the_configured_port(recorder: Recorder) -> None:
    settings = AppConfig(dashboard=DashboardConfig(port=5174))

    result = dashboard_service.install(
        settings,
        REPO,
        host=recorder.host("darwin"),
        program=recorder.program(),
        http_get=recorder.http_get,
        ready_timeout=0.0,
    )

    assert result["url"] == "http://127.0.0.1:5174"
    assert recorder.http_urls == ["http://127.0.0.1:5174/api/registry"]


def test_install_restarts_a_systemd_user_service(recorder: Recorder) -> None:
    settings = AppConfig(
        signoz=SigNozConfig(clickhouse_user="reader"),
    )

    dashboard_service.install(
        settings,
        REPO,
        host=recorder.host("linux"),
        program=recorder.program(),
        http_get=recorder.http_get,
        ready_timeout=0.0,
    )

    unit = dashboard_service.service_file().read_text()
    assert f"WorkingDirectory={REPO / 'dashboard'}\n" in unit
    assert "INTROSPECTION_WORKFLOW_DB" not in unit
    assert 'Environment="INTROSPECTION_CLICKHOUSE_USER=reader"\n' in unit
    assert f'ExecStart="{BUN}" server.ts\n' in unit
    assert "Restart=on-failure\n" in unit
    assert "AGENT_INTROSPECTION_CONFIG" not in unit
    name = dashboard_service.service_file().name
    assert recorder.scheduler == [("daemon-reload",), ("enable", name), ("restart", name)]


def test_a_failed_build_stops_before_the_service(recorder: Recorder) -> None:
    recorder.code = 1

    with pytest.raises(RuntimeError, match="bun install --frozen-lockfile failed: bun: lockfile"):
        dashboard_service.install(
            AppConfig(), REPO, host=recorder.host("darwin"), program=recorder.program()
        )

    assert recorder.scheduler == []
    assert not dashboard_service.plist_file().exists()


def test_a_replacement_that_will_not_start_puts_the_running_agent_back(
    recorder: Recorder,
) -> None:
    dashboard_service.plist_file().parent.mkdir(parents=True)
    dashboard_service.plist_file().write_bytes(b"previous")
    bootstraps: list[bytes] = []

    def control(*args: str) -> subprocess.CompletedProcess[str]:
        recorder.scheduler.append(args)
        if args[0] != "bootstrap":
            return subprocess.CompletedProcess(list(args), 0, "", "")
        bootstraps.append(dashboard_service.plist_file().read_bytes())
        code = 5 if len(bootstraps) == 1 else 0
        return subprocess.CompletedProcess(list(args), code, "", "Bootstrap failed: 5")

    host = SchedulerHost(platform="darwin", launchctl=control)

    with pytest.raises(RuntimeError, match="the previous service was restored"):
        dashboard_service.install(AppConfig(), REPO, host=host, program=recorder.program())

    assert bootstraps[1] == b"previous"
    assert dashboard_service.plist_file().read_bytes() == b"previous"


def test_install_refuses_a_path_that_is_not_a_checkout(recorder: Recorder, tmp_path: Path) -> None:
    with pytest.raises(ValueError, match="is not an agent-introspection checkout"):
        dashboard_service.install(
            AppConfig(), tmp_path, host=recorder.host("darwin"), program=recorder.program()
        )
    assert recorder.bun == []


def test_install_refuses_a_password_and_an_additional_machine(recorder: Recorder) -> None:
    password = AppConfig(signoz=SigNozConfig(clickhouse_password_command=("security", "-w")))
    with pytest.raises(RuntimeError, match="cannot run a ClickHouse password command"):
        dashboard_service.install(
            password, REPO, host=recorder.host("darwin"), program=recorder.program()
        )
    additional = AppConfig(
        machine=MachineConfig(role=MachineRole.ADDITIONAL, export_endpoint="http://host:4318")
    )
    with pytest.raises(ConfigurationError, match="additional machine"):
        dashboard_service.install(
            additional, REPO, host=recorder.host("darwin"), program=recorder.program()
        )
    assert recorder.bun == []


def test_remove_stops_and_deletes_the_service(recorder: Recorder) -> None:
    dashboard_service.service_file().parent.mkdir(parents=True)
    dashboard_service.service_file().write_text("[Unit]\n")

    assert dashboard_service.remove(recorder.host("linux")) == {
        "removed": True,
        "scheduler": "systemd",
    }

    assert not dashboard_service.service_file().exists()
    name = dashboard_service.service_file().name
    assert recorder.scheduler == [("disable", "--now", name), ("daemon-reload",)]


def test_the_systemd_unit_escapes_an_awkward_checkout_path(tmp_path: Path) -> None:
    directory = tmp_path / 'a b/50% $x"q'
    bun = tmp_path / "bin $HOME/bun"

    unit = dashboard_service.service_unit(parse_config({}), directory, bun)

    lines = dict(line.split("=", 1) for line in unit.splitlines() if "=" in line)
    assert lines["WorkingDirectory"] == str(directory).replace("%", "%%")
    assert lines["ExecStart"] == f'"{str(bun).replace("$", "$$")}" server.ts'


def test_http_readiness_distinguishes_ready_503_non_dashboard_and_unreachable(
    recorder: Recorder,
) -> None:
    ready = dashboard_service.check_http_readiness(
        4173, lambda _url: (200, b'{"signals":[],"harnesses":[]}')
    )
    assert ready["ready"] is True
    assert ready["state"] == "ready"

    backend_err = dashboard_service.check_http_readiness(
        4173, lambda _url: (503, b'{"error":"ClickHouse connection refused"}')
    )
    assert backend_err["ready"] is False
    assert backend_err["state"] == "backend_error"
    assert "HTTP 503" in backend_err["detail"]
    assert "ClickHouse connection refused" in backend_err["detail"]

    html_listener = dashboard_service.check_http_readiness(
        4173, lambda _url: (200, b"<html>other app</html>")
    )
    assert html_listener["ready"] is False
    assert html_listener["state"] == "non_dashboard"

    def refused(_url: str) -> tuple[int, bytes]:
        raise ConnectionRefusedError

    unreachable = dashboard_service.check_http_readiness(4173, refused)
    assert unreachable["ready"] is False
    assert unreachable["state"] == "unreachable"

    failing = Recorder(http_response=(503, b'{"error":"missing table"}'))
    with pytest.raises(RuntimeError, match="HTTP 503"):
        dashboard_service.install(
            AppConfig(),
            REPO,
            host=failing.host("darwin"),
            program=failing.program(),
            http_get=failing.http_get,
            ready_timeout=0.0,
        )

    dashboard_service.plist_file().parent.mkdir(parents=True, exist_ok=True)
    dashboard_service.plist_file().write_bytes(b"plist")
    failing.loaded = True
    st = dashboard_service.status(failing.host("darwin"), port=4173, http_get=failing.http_get)
    assert st["installed"] is True
    assert st["loaded"] is True
    assert st["ready"] is False
    assert st["readiness"]["state"] == "backend_error"


def test_dashboard_status_uses_custom_config_port(
    recorder: Recorder,
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    capsys: pytest.CaptureFixture[str],
) -> None:
    import json

    from agent_introspection import cli

    custom_cfg = tmp_path / "custom.toml"
    custom_cfg.write_text("[dashboard]\nport = 5199\n", encoding="utf-8")
    dashboard_service.plist_file().parent.mkdir(parents=True, exist_ok=True)
    dashboard_service.plist_file().write_bytes(b"plist")
    recorder.loaded = True

    st = dashboard_service.status(
        recorder.host("darwin"), config_path=custom_cfg, http_get=recorder.http_get
    )
    assert st["ready"] is True
    assert recorder.http_urls == ["http://127.0.0.1:5199/api/registry"]

    probed_urls: list[str] = []

    def fake_local_get(url: str) -> tuple[int, bytes]:
        probed_urls.append(url)
        return (200, b'{"signals":[],"harnesses":[]}')

    monkeypatch.setattr(dashboard_service, "_local_http_get", fake_local_get)
    code = cli.main(
        ["--config", str(custom_cfg), "dashboard", "status"],
        scheduler=recorder.host("darwin"),
    )
    assert code == 0
    cli_out = json.loads(capsys.readouterr().out)
    assert cli_out["ready"] is True
    assert probed_urls == ["http://127.0.0.1:5199/api/registry"]


def test_launchd_install_creates_log_directory_before_bootstrap(recorder: Recorder) -> None:
    log_dir = dashboard_service.log_file().parent
    assert not log_dir.exists()
    seen_exists: list[bool] = []
    base_host = recorder.host("darwin")

    def checked_launchctl(*args: str) -> subprocess.CompletedProcess[str]:
        if args and args[0] == "bootstrap":
            seen_exists.append(log_dir.is_dir())
        return base_host.launchctl(*args)

    host = SchedulerHost(
        platform=base_host.platform,
        launchctl=checked_launchctl,
        systemctl=base_host.systemctl,
    )
    dashboard_service.install(
        AppConfig(),
        REPO,
        host=host,
        program=recorder.program(),
        http_get=recorder.http_get,
    )
    assert seen_exists == [True]


def test_install_uses_node_prebuilt_bundle_when_bun_is_absent(
    recorder: Recorder, tmp_path: Path
) -> None:
    fake_repo = tmp_path / "repo"
    dist = fake_repo / "dashboard" / "dist"
    dist.mkdir(parents=True)
    (fake_repo / "dashboard" / "package.json").write_text("{}\n", encoding="utf-8")
    (fake_repo / "dashboard" / "server.ts").write_text("\n", encoding="utf-8")
    (dist / "server.mjs").write_text("console.log('ok');\n", encoding="utf-8")
    (dist / "index.html").write_text("<html></html>\n", encoding="utf-8")

    node_only = BunProgram(
        locate=lambda name: "/usr/bin/node" if name == "node" else None,
        run=recorder.run_bun,
    )
    result = dashboard_service.install(
        AppConfig(),
        fake_repo,
        host=recorder.host("linux"),
        program=node_only,
        http_get=recorder.http_get,
        ready_timeout=0.0,
    )

    assert result["installed"] is True
    assert recorder.bun == []
    unit = dashboard_service.service_file().read_text()
    assert 'ExecStart="/usr/bin/node" dist/server.mjs\n' in unit
