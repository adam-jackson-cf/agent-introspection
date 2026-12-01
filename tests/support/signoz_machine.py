from __future__ import annotations

import contextlib
import json
import subprocess
import urllib.error
from collections.abc import Callable, Sequence

from agent_introspection.signoz_detect import DetectAccess
from tests.support.http_response import CannedResponse

UNRELATED = {"Names": "paperclip-1", "Image": "ghcr.io/paperclip:1", "Ports": "3100/tcp"}
SIGNOZ_UI = {
    "Names": "signoz",
    "Image": "signoz/signoz:v0.145.0",
    "Ports": "0.0.0.0:8080->8080/tcp",
}
CLICKHOUSE = {
    "Names": "signoz-telemetrystore-clickhouse-0-0",
    "Image": "clickhouse/clickhouse-server:25.12.5",
    "Ports": "8123/tcp, 9000/tcp",
}

type DockerRun = Callable[[Sequence[str]], subprocess.CompletedProcess[str]]


def docker_seam(
    rows: Sequence[dict[str, str]] = (), *, ps: int = 0, context: str = "orbstack"
) -> DockerRun:
    def run(command: Sequence[str]) -> subprocess.CompletedProcess[str]:
        if command[1:] == ("context", "show"):
            return subprocess.CompletedProcess(command, 0, f"{context}\n", "")
        assert command[1:] == ("ps", "--format", "{{json .}}")
        if ps < 0:
            raise subprocess.TimeoutExpired(command, 10)
        lines = [json.dumps(row) for row in rows] + ["not json", "[1]"]
        return subprocess.CompletedProcess(command, ps, "\n".join(lines) + "\n", "")

    return run


def fake_detect_access(
    rows: Sequence[dict[str, str]] = (),
    *,
    docker: str | None = "/usr/local/bin/docker",
    ps: int = 0,
    open_ports: Sequence[int] = (),
    ping: bool = False,
) -> DetectAccess:
    def connect(_host: str, port: int) -> contextlib.nullcontext[None]:
        if port not in open_ports:
            raise ConnectionRefusedError(port)
        return contextlib.nullcontext()

    def open_local(_url: str) -> CannedResponse:
        if not ping:
            raise urllib.error.URLError(ConnectionRefusedError())
        return CannedResponse(b"Ok.\n")

    return DetectAccess(
        locate=lambda name: docker if name == "docker" else None,
        run_docker=docker_seam(rows, ps=ps),
        connect=connect,
        open_local=open_local,
    )
