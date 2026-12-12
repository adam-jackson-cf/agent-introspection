from __future__ import annotations

import shutil
import socket
import stat
import subprocess
import sys
import threading
from collections.abc import Iterator, Sequence
from dataclasses import replace
from functools import partial
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path
from typing import Any

import pytest

from agent_introspection.cli import main
from agent_introspection.cli.context import MachineAccess
from agent_introspection.host import doctor, doctor_harness, signoz as signoz_detect
from tests.support.doctor_machine import Machine, one
from tests.support.harness_commands import config_file, fake_binary, run_harness
from tests.support.otlp_collector import Collector
from tests.support.repo_paths import REPO_ROOT
from tests.support.signoz_machine import CLICKHOUSE, fake_detect_access

pytestmark = pytest.mark.boundary

GENEROUS_TIMEOUT_SECONDS = 30.0
HANGING_TIMEOUT_SECONDS = 0.5
SIGNOZ_SCRIPTS = REPO_ROOT / ".agents/skills/introspection-onboarding/scripts/signoz"
INSTALL = SIGNOZ_SCRIPTS / "install-signoz.sh"

_FAKE_DOCKER = """#!/bin/sh
printf '%s\\n' "$*" >>"$FAKE_DOCKER_LOG"
case "$*" in
  "compose version" | "info") exit 0 ;;
  "compose version --short") printf '%s\\n' "$FAKE_COMPOSE_VERSION" ;;
  "context inspect --format {{.Endpoints.docker.Host}}") echo "unix:///var/run/docker.sock" ;;
  "ps -a --format {{.Names}} {{.Image}}") printf '%s' "$FAKE_CONTAINERS" ;;
  "compose ls --all --quiet") printf '%s' "$FAKE_PROJECTS" ;;
  "volume ls --quiet") printf '%s' "$FAKE_VOLUMES" ;;
  *) exit 99 ;;
esac
"""
_FAKE_CLI = """#!/bin/sh
[ "$1 $2" = "signoz detect" ] || exit 2
printf '%s\\n' "$FAKE_DETECT"
"""
_READ_ONLY_DOCKER = {
    "compose version",
    "compose version --short",
    "info",
    "context inspect --format {{.Endpoints.docker.Host}}",
    "ps -a --format {{.Names}} {{.Image}}",
    "compose ls --all --quiet",
    "volume ls --quiet",
}


def test_live_posts_one_empty_logs_request_to_the_hooks_endpoint(
    machine: Machine, collector: Collector
) -> None:
    machine.config.write_text(
        f'{machine.config.read_text()}\n[signoz]\notlp_endpoint = "{collector.base}"\n'
    )
    port = int(collector.base.rsplit(":", 1)[1])
    probes = replace(
        machine.probes,
        tcp_open=lambda host, wanted: wanted != port or doctor.tcp_open(host, wanted),
        post_json=doctor.post_json,
    )

    result = machine.report(probes, live=True)

    assert one(result, "hooks_endpoint")["status"] == "pass"
    assert one(result, "collector_live")["status"] == "pass"
    assert collector.bodies == [{"resourceLogs": []}]
    collector.default = (404, "not found")
    assert one(machine.report(probes, live=True), "collector_live")["status"] == "fail"


def test_tcp_open_and_http_get_talk_to_a_local_server(collector: Collector) -> None:
    port = int(collector.base.rsplit(":", 1)[1])
    with socket.socket() as unused:
        unused.bind(("127.0.0.1", 0))
        closed = unused.getsockname()[1]

    assert doctor.tcp_open("127.0.0.1", port) is True
    assert doctor.tcp_open("127.0.0.1", closed) is False
    assert doctor.http_get(f"{collector.base}/ping") == (501, b"")


def test_installed_version_runs_the_binary_and_reads_its_version() -> None:
    version = doctor_harness.installed_version([sys.executable, "--version"])

    assert version == ".".join(map(str, sys.version_info[:3]))


def test_harness_list_reports_status_enablement_the_binary_and_its_version(
    capsys: pytest.CaptureFixture[str], tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    binaries = tmp_path / "bin"
    binaries.mkdir()
    claude = fake_binary(binaries, "claude", "2.1.285 (Claude Code)\\n")
    fake_binary(binaries, "omp", "omp/0.0.1\\n")
    fake_binary(binaries, "opencode", "")
    monkeypatch.setenv("PATH", str(binaries))
    config = config_file(tmp_path, '[harnesses]\nenabled = ["claude-code", "codex_exec"]\n')
    access = MachineAccess(
        version=partial(doctor_harness.installed_version, timeout=GENEROUS_TIMEOUT_SECONDS)
    )

    result, _ = run_harness(capsys, config, "list", machine=access)

    listed = {item["key"]: item for item in result["harnesses"]}
    assert result["enabled"] == ["codex_exec", "claude-code"]
    assert list(listed) == ["agy", "claude-code", "codex", "omp", "opencode"]
    assert (listed["claude-code"]["binary_found"], listed["claude-code"]["binary_path"]) == (
        True,
        str(claude),
    )
    assert listed["codex"]["binary_found"] is False
    assert (listed["codex"]["enabled"], listed["codex"]["enabled_keys"]) == (True, ["codex_exec"])
    assert listed["omp"]["enabled"] is False
    assert (listed["opencode"]["status"], listed["opencode"]["enabled"]) == ("candidate", False)
    versions = {
        key: (item["installed_version"], item["version_verified"], item.get("version_note"))
        for key, item in listed.items()
    }
    assert versions == {
        "agy": (None, None, None),
        "claude-code": ("2.1.285", True, None),
        "codex": (None, None, None),
        "omp": ("0.0.1", False, None),
        "opencode": (None, None, "`opencode --version` printed no version"),
    }
    assert (binaries / "claude.ran").read_text() == "--version\n"


def test_each_version_probe_is_bounded_and_reads_no_stdin(
    capsys: pytest.CaptureFixture[str], tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    binaries = tmp_path / "bin"
    binaries.mkdir()
    hangs = binaries / "claude"
    hangs.write_text("#!/bin/sh\nexec /bin/sleep 30\n")
    reads = binaries / "codex"
    reads.write_text('#!/bin/sh\nread -r line\nprintf "1.0.%s\\n" "$?"\n')
    for binary in (hangs, reads):
        binary.chmod(0o755)
    monkeypatch.setenv("PATH", str(binaries))

    def probe_version(argv: Sequence[str]) -> str:
        timeout = (
            HANGING_TIMEOUT_SECONDS if Path(argv[0]).name == "claude" else GENEROUS_TIMEOUT_SECONDS
        )
        return doctor_harness.installed_version(argv, timeout=timeout)

    result, _ = run_harness(
        capsys, config_file(tmp_path), "list", machine=MachineAccess(version=probe_version)
    )

    listed = {item["key"]: item for item in result["harnesses"]}
    assert listed["claude-code"]["version_note"] == "`claude --version` failed (TimeoutExpired)"
    assert listed["codex"]["installed_version"] == "1.0.1"


def test_endpoint_open_reads_host_and_port() -> None:
    with socket.create_server(("127.0.0.1", 0)) as server:
        port = server.getsockname()[1]
        assert signoz_detect.endpoint_open(f"http://127.0.0.1:{port}/v1/logs") is True
        assert signoz_detect.endpoint_open(f"127.0.0.1:{port}") is True
    assert signoz_detect.endpoint_open("http://127.0.0.1:notaport") is False


def test_the_docker_seams_find_and_run_commands() -> None:
    access = signoz_detect.SYSTEM_DETECT
    completed = access.run_docker((sys.executable, "-c", "print('ok')"))

    assert (completed.returncode, completed.stdout) == (0, "ok\n")
    assert access.locate("docker") == shutil.which("docker")


def test_port_open_sees_a_listener_on_loopback() -> None:
    with socket.create_server(("127.0.0.1", 0)) as server:
        port = server.getsockname()[1]
        assert signoz_detect.port_open(port) is True
    assert signoz_detect.port_open(port) is False


class _Ping(BaseHTTPRequestHandler):
    body = b"Ok.\n"

    def do_GET(self) -> None:
        self.send_response(200 if self.path == "/ping" else 404)
        self.end_headers()
        self.wfile.write(self.body)

    def log_message(self, *_args: object) -> None:
        return


@pytest.fixture
def ping_server() -> Iterator[tuple[type[_Ping], str]]:
    handler = type("Ping", (_Ping,), {})
    server = HTTPServer(("127.0.0.1", 0), handler)
    thread = threading.Thread(
        target=server.serve_forever, kwargs={"poll_interval": 0.01}, daemon=True
    )
    thread.start()
    yield handler, f"http://127.0.0.1:{server.server_address[1]}"
    server.shutdown()
    server.server_close()


def test_clickhouse_answers_only_with_ok(ping_server: tuple[type[_Ping], str]) -> None:
    handler, url = ping_server
    assert signoz_detect.clickhouse_answers(url) is True
    assert signoz_detect.clickhouse_answers(f"{url}/") is True
    handler.body = b"<html>not ClickHouse</html>"
    assert signoz_detect.clickhouse_answers(url) is False
    assert signoz_detect.default_clickhouse_url() == "http://127.0.0.1:8123"


def test_clickhouse_answers_false_when_nothing_listens() -> None:
    with socket.create_server(("127.0.0.1", 0)) as server:
        port = server.getsockname()[1]

    assert signoz_detect.clickhouse_answers(f"http://127.0.0.1:{port}") is False


def _executable(path: Path, text: str) -> None:
    path.write_text(text)
    path.chmod(path.stat().st_mode | stat.S_IXUSR)


@pytest.fixture
def detect_output(capsys: pytest.CaptureFixture[str]) -> Any:
    def render(*args: Any, **kwargs: Any) -> str:
        access = fake_detect_access(*args, **kwargs)
        assert main(["signoz", "detect"], machine=MachineAccess(signoz=access)) == 0
        return capsys.readouterr().out.strip()

    return render


def _run_install(args: Sequence[str], env: dict[str, str]) -> subprocess.CompletedProcess[str]:
    return subprocess.run(
        [str(INSTALL), *args], capture_output=True, text=True, env=env, timeout=60, check=False
    )


def _install(
    tmp_path: Path, *args: str, detect: str | None, **docker: str
) -> tuple[subprocess.CompletedProcess[str], list[str]]:
    fake_bin = tmp_path / "bin"
    fake_bin.mkdir(exist_ok=True)
    _executable(fake_bin / "docker", _FAKE_DOCKER)
    if detect is not None:
        _executable(fake_bin / "agent-introspection", _FAKE_CLI)
    log = tmp_path / "docker.log"
    env = {
        "PATH": f"{fake_bin}:/usr/bin:/bin:/usr/sbin:/sbin",
        "HOME": str(tmp_path / "home"),
        "FAKE_DOCKER_LOG": str(log),
        "FAKE_DETECT": detect or "",
        "FAKE_CONTAINERS": docker.get("containers", ""),
        "FAKE_PROJECTS": docker.get("projects", ""),
        "FAKE_VOLUMES": docker.get("volumes", ""),
        "FAKE_COMPOSE_VERSION": docker.get("compose", "2.24.4"),
        **({"DOCKER_HOST": docker["host"]} if "host" in docker else {}),
    }
    result = _run_install(args, env)
    return result, log.read_text().splitlines() if log.exists() else []


def test_install_dry_run_prints_the_plan_and_changes_nothing(
    tmp_path: Path, detect_output: Any
) -> None:
    result, docker_commands = _install(tmp_path, "--dry-run", detect=detect_output())

    assert result.returncode == 0, result.stderr
    default_dir = tmp_path / "home/.local/share/agent-introspection/signoz"
    assert f"into {default_dir}" in result.stdout
    assert "Plan (dry run: nothing is changed)" in result.stdout
    assert "foundryctl v0.3.0" in result.stdout
    assert "docker-compose.clickhouse-http.yaml up -d" in result.stdout
    assert "needs no [signoz] table" in result.stdout
    assert not (tmp_path / "home").exists()
    assert set(docker_commands) <= _READ_ONLY_DOCKER


@pytest.mark.parametrize(
    ("found", "finding"),
    [
        ({"rows": [CLICKHOUSE]}, "a SigNoz or ClickHouse is present"),
        ({"open_ports": (8080,)}, "port 8080 on this machine is in use"),
        ({"containers": "signoz-old signoz/signoz:v0.128.0\n"}, "container signoz-old"),
        ({"projects": "other\nsignoz\n"}, "Docker Compose project signoz"),
        ({"volumes": "signoz-clickhouse\n"}, "Docker volume signoz-clickhouse"),
    ],
    ids=["running", "port", "stopped-container", "compose-project", "volume"],
)
def test_install_refuses_an_existing_signoz_even_in_a_dry_run(
    tmp_path: Path, detect_output: Any, found: dict[str, Any], finding: str
) -> None:
    detect = detect_output(found.get("rows", ()), open_ports=found.get("open_ports", ()))
    docker = {key: found[key] for key in ("containers", "projects", "volumes") if key in found}
    result, docker_commands = _install(tmp_path, "--dry-run", detect=detect, **docker)

    assert result.returncode == 3
    assert finding in result.stderr
    assert "never reconfigures an existing SigNoz" in result.stderr
    assert "Plan" not in result.stdout
    assert set(docker_commands) <= _READ_ONLY_DOCKER


def test_install_checks_docker_itself_without_signoz_detect(tmp_path: Path) -> None:
    result, _ = _install(
        tmp_path, "--dry-run", detect=None, containers="signoz-clickhouse clickhouse/x:1\n"
    )

    assert "probing ports 4317 4318 8123 8080 directly" in result.stdout
    assert result.returncode == 3
    assert "container signoz-clickhouse" in result.stderr


def test_install_stops_on_a_non_empty_dir_or_a_remote_daemon(
    tmp_path: Path, detect_output: Any
) -> None:
    used = tmp_path / "used"
    used.mkdir()
    (used / "casting.yaml").write_text("")
    clean = detect_output()

    non_empty, _ = _install(tmp_path, "--dry-run", "--dir", str(used), detect=clean)
    remote, _ = _install(tmp_path, "--dry-run", detect=clean, host="tcp://10.0.0.5:2376")

    assert (non_empty.returncode, remote.returncode) == (1, 1)
    assert "is not empty" in non_empty.stderr
    assert "not on this machine" in remote.stderr


@pytest.mark.parametrize(
    ("compose", "accepted"),
    [
        ("5.1.2", True),
        ("v2.24.6-desktop.1", True),
        ("2.24.3", False),
        ("1.29.2", False),
        ("", False),
    ],
)
def test_install_needs_a_compose_that_can_replace_the_published_ports(
    tmp_path: Path, detect_output: Any, compose: str, accepted: bool
) -> None:
    result, _ = _install(tmp_path, "--dry-run", detect=detect_output(), compose=compose)

    assert result.returncode == (0 if accepted else 1), result.stderr
    if not accepted:
        assert "Docker Compose 2.24.4 or later is required" in result.stderr
        assert "Plan" not in result.stdout


@pytest.mark.parametrize("args", [["--tag", "latest"], ["--dir"], ["--bogus"]])
def test_install_rejects_bad_arguments(tmp_path: Path, args: list[str]) -> None:
    result, docker_commands = _install(tmp_path, "--dry-run", *args, detect="")

    assert result.returncode == 2
    assert "Plan" not in result.stdout
    assert docker_commands == []
