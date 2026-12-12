from __future__ import annotations

import io
import subprocess
import threading
import urllib.error
import urllib.request
from collections.abc import Sequence
from dataclasses import dataclass
from email.message import Message
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from typing import cast

from agent_introspection.facts import store as facts
from tests.support.http_response import CannedResponse

PRINTED_PASSWORD = "printed-password"


@dataclass(frozen=True)
class Received:
    path: str
    authorization: str
    body: bytes


class ClickHouseHttp:
    def __init__(self) -> None:
        self.received: list[Received] = []
        self.answers: list[tuple[int, bytes]] = []
        server = self

        class Handler(BaseHTTPRequestHandler):
            def do_POST(self) -> None:
                length = int(self.headers["Content-Length"])
                server.received.append(
                    Received(self.path, self.headers["Authorization"], self.rfile.read(length))
                )
                status, payload = server.answers.pop(0) if server.answers else (200, b"")
                self.send_response(status)
                self.send_header("Content-Length", str(len(payload)))
                self.end_headers()
                self.wfile.write(payload)

            def log_message(self, *_args: object) -> None:
                return

        self.server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        self.server.daemon_threads = True
        self.thread = threading.Thread(
            target=self.server.serve_forever, kwargs={"poll_interval": 0.01}, daemon=True
        )
        self.thread.start()

    @property
    def url(self) -> str:
        return f"http://127.0.0.1:{self.server.server_port}"

    def close(self) -> None:
        self.server.shutdown()
        self.server.server_close()
        self.thread.join(timeout=5)


def _printed_password(command: Sequence[str]) -> subprocess.CompletedProcess[str]:
    return subprocess.CompletedProcess(list(command), 0, f"{PRINTED_PASSWORD}\n", "")


def clickhouse_access(run: facts.SqlRunner) -> facts.ClickHouseAccess:
    def urlopen(request: urllib.request.Request, _timeout: float) -> CannedResponse:
        statement = cast(bytes, request.data).decode()
        try:
            return CannedResponse(run(statement).encode())
        except facts.StatementTimeoutError as exc:
            raise TimeoutError(str(exc)) from exc
        except facts.FactsError as exc:
            body = io.BytesIO(str(exc).encode())
            raise urllib.error.HTTPError(
                request.full_url, 500, "Internal Server Error", Message(), body
            ) from exc

    return facts.ClickHouseAccess(run_command=_printed_password, urlopen=urlopen)
