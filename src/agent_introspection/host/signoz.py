from __future__ import annotations

import http.client
import json
import shutil
import socket
import subprocess
import urllib.request
from collections.abc import Callable, Sequence
from contextlib import AbstractContextManager
from dataclasses import dataclass
from typing import Any, Final, cast
from urllib.parse import urlsplit

from agent_introspection.foundation.config import ConfigurationError, parse_config

LOOPBACK: Final = "127.0.0.1"
CLICKHOUSE_HTTP_PORT: Final = 8123
PORTS: Final = (4317, 4318, CLICKHOUSE_HTTP_PORT, 8080)
INSTALL_SCRIPT: Final = ".agents/skills/introspection-onboarding/scripts/signoz/install-signoz.sh"
_MARKERS: Final = ("signoz", "clickhouse")
_CLICKHOUSE_SERVER_IMAGE: Final = "clickhouse-server"
_DOCKER_TIMEOUT_SECONDS: Final = 10
_CONNECT_TIMEOUT_SECONDS: Final = 0.5
_PING_TIMEOUT_SECONDS: Final = 2

type Container = dict[str, Any]


_LOCAL_OPENER: Final = urllib.request.build_opener(urllib.request.ProxyHandler({}))


def _run_docker(command: Sequence[str]) -> subprocess.CompletedProcess[str]:
    return subprocess.run(
        command, capture_output=True, text=True, timeout=_DOCKER_TIMEOUT_SECONDS, check=False
    )


def _connect(host: str, port: int) -> socket.socket:
    return socket.create_connection((host, port), timeout=_CONNECT_TIMEOUT_SECONDS)


def _open_local(url: str) -> http.client.HTTPResponse:
    return cast(http.client.HTTPResponse, _LOCAL_OPENER.open(url, timeout=_PING_TIMEOUT_SECONDS))


type BinaryLocator = Callable[[str], str | None]
type DockerRunner = Callable[[Sequence[str]], subprocess.CompletedProcess[str]]
type Connector = Callable[[str, int], AbstractContextManager[object]]
type LocalOpener = Callable[[str], AbstractContextManager[Any]]


@dataclass(frozen=True, slots=True)
class DetectAccess:
    locate: BinaryLocator = shutil.which
    run_docker: DockerRunner = _run_docker
    connect: Connector = _connect
    open_local: LocalOpener = _open_local


SYSTEM_DETECT: Final = DetectAccess()


def _docker_output(access: DetectAccess, docker: str, *args: str) -> str | None:
    try:
        completed = access.run_docker((docker, *args))
    except (OSError, subprocess.TimeoutExpired):
        return None
    return completed.stdout if completed.returncode == 0 else None


def _container(row: dict[str, Any]) -> Container:
    ports = str(row.get("Ports") or "")
    return {
        "name": str(row.get("Names") or ""),
        "image": str(row.get("Image") or ""),
        "ports": [port for port in ports.split(", ") if port],
    }


def signoz_containers(listing: str) -> list[Container]:
    rows: list[Any] = []
    for line in listing.splitlines():
        try:
            rows.append(json.loads(line))
        except json.JSONDecodeError:
            continue
    containers = [_container(row) for row in rows if isinstance(row, dict)]
    return [
        container
        for container in containers
        if any(marker in f"{container['name']} {container['image']}".lower() for marker in _MARKERS)
    ]


def port_open(port: int, host: str = LOOPBACK, access: DetectAccess = SYSTEM_DETECT) -> bool:
    try:
        with access.connect(host, port):
            return True
    except OSError:
        return False


def default_clickhouse_url() -> str:
    return f"http://{LOOPBACK}:{CLICKHOUSE_HTTP_PORT}"


def clickhouse_answers(url: str | None = None, access: DetectAccess = SYSTEM_DETECT) -> bool:
    base = (url or default_clickhouse_url()).rstrip("/")
    try:
        with access.open_local(f"{base}/ping") as response:
            return cast(bytes, response.read(64)).strip() == b"Ok."
    except (OSError, ValueError, http.client.HTTPException):
        return False


def endpoint_open(url: str, access: DetectAccess = SYSTEM_DETECT) -> bool:
    try:
        parts = urlsplit(url if "://" in url else f"http://{url}")
        port = parts.port or (443 if parts.scheme == "https" else 80)
    except ValueError:
        return False
    return port_open(port, parts.hostname or LOOPBACK, access)


def _docker_state(access: DetectAccess) -> tuple[dict[str, Any], list[Container]]:
    docker = access.locate("docker")
    runtime = "docker"
    if docker is None:
        docker = access.locate("podman")
        runtime = "podman"
    if docker is None:
        return {"cli": False, "context": None, "reachable": False}, []
    context = (
        (_docker_output(access, docker, "context", "show") or "").strip() or None
        if runtime == "docker"
        else "podman"
    )
    listing = _docker_output(access, docker, "ps", "--format", "{{json .}}")
    state: dict[str, Any] = {"cli": True, "context": context, "reachable": listing is not None}
    if runtime != "docker":
        state["runtime"] = runtime
    return state, signoz_containers(listing or "")


def _docker_notes(docker: dict[str, Any]) -> list[str]:
    if not docker["cli"]:
        return ["Docker CLI not found: container checks were skipped."]
    if not docker["reachable"]:
        context = docker["context"] or "the current context"
        cli_name = docker.get("runtime", "docker")
        return [
            f"The {cli_name.capitalize()} daemon ({context}) did not answer `{cli_name} ps`: "
            "container checks were skipped."
        ]
    return []


def setup_refusal(clickhouse_url: str | None, otlp_endpoint: str | None) -> str | None:
    signoz = {
        key: value
        for key, value in (("clickhouse_url", clickhouse_url), ("otlp_endpoint", otlp_endpoint))
        if value
    }
    try:
        parse_config({"signoz": signoz})
    except ConfigurationError as exc:
        return str(exc)
    return None


def _clickhouse_notes(containers: list[Container], ping: bool, url: str | None) -> list[str]:
    if ping and url:
        return [f"ClickHouse answers at {url}: pass it to `setup` as --clickhouse-url."]
    if ping:
        return [
            f"ClickHouse answers on {default_clickhouse_url()}, the default "
            "[signoz] clickhouse_url."
        ]
    if url:
        return [
            f"ClickHouse does not answer /ping at {url}: check the URL, and that it is "
            "SigNoz's ClickHouse HTTP interface, not its native port."
        ]
    return [
        f"ClickHouse container {container['name']} does not answer on "
        f"{LOOPBACK}:{CLICKHOUSE_HTTP_PORT}: publish its HTTP port on loopback with the "
        "opt-in Compose override in the onboarding skill's "
        "scripts/signoz/docker-compose.clickhouse-http.yaml, or set [signoz] clickhouse_url "
        f"to a local name your container runtime resolves (such as OrbStack's "
        f"http://{container['name']}.orb.local:{CLICKHOUSE_HTTP_PORT})."
        for container in containers
        if _CLICKHOUSE_SERVER_IMAGE in container["image"].lower()
    ]


def _endpoint_notes(endpoint: str | None, open_: bool | None) -> list[str]:
    if endpoint is None:
        return []
    if open_:
        return [
            f"The collector accepts connections at {endpoint}: pass it to `setup` as "
            "--otlp-endpoint."
        ]
    return [
        f"Nothing accepts connections at {endpoint}: check the collector's OTLP/HTTP "
        "endpoint (SigNoz's default port is 4318)."
    ]


def _install_notes(present: bool, ports: dict[str, bool], searched: bool) -> list[str]:
    if present:
        scope = (
            " `ports` covers only SigNoz's default ports on 127.0.0.1, so closed ones there "
            "are expected for a SigNoz at the addresses given."
            if searched
            else ""
        )
        return [
            "A SigNoz or ClickHouse is present: connect to it and never reconfigure it "
            f"(`agent-introspection doctor` checks it); the guided install refuses.{scope}"
        ]
    busy = [port for port, used in ports.items() if used]
    if busy:
        return [
            f"Ports in use: {', '.join(busy)}. A new SigNoz needs ports "
            f"{', '.join(ports)} free; the guided install refuses."
        ]
    elsewhere = (
        ""
        if searched
        else " A SigNoz on other ports is not found this way: rerun with --clickhouse-url "
        "and --otlp-endpoint."
    )
    return [
        "No SigNoz or ClickHouse found and every SigNoz port is free: the opt-in guided "
        f"install ({INSTALL_SCRIPT}) can run.{elsewhere}"
    ]


def detect(
    clickhouse_url: str | None = None,
    otlp_endpoint: str | None = None,
    access: DetectAccess = SYSTEM_DETECT,
) -> dict[str, Any]:
    docker, containers = _docker_state(access)
    ports = {str(port): port_open(port, LOOPBACK, access) for port in PORTS}
    if clickhouse_url:
        ping = clickhouse_answers(clickhouse_url, access)
    else:
        ping = ports[str(CLICKHOUSE_HTTP_PORT)] and clickhouse_answers(None, access)
    otlp_open = endpoint_open(otlp_endpoint, access) if otlp_endpoint else None
    refusal = setup_refusal(clickhouse_url, otlp_endpoint)
    present = bool(containers) or ping
    return {
        "docker": docker,
        "containers": containers,
        "ports": ports,
        "clickhouse_url": clickhouse_url or default_clickhouse_url(),
        "clickhouse_ping": ping,
        "otlp_endpoint": otlp_endpoint,
        "otlp_open": otlp_open,
        "setup_refusal": refusal,
        "signoz_present": present,
        "notes": [
            *_docker_notes(docker),
            *_clickhouse_notes(containers, ping, clickhouse_url),
            *_endpoint_notes(otlp_endpoint, otlp_open),
            *([f"`setup` would refuse these addresses: {refusal}"] if refusal else []),
            *_install_notes(present, ports, bool(clickhouse_url or otlp_endpoint)),
        ],
    }
