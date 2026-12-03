import json
import threading
from collections.abc import Callable
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any

from agent_introspection import hooks

OCCURRED = "2026-09-30T12:00:00.123456Z"
_BLOCK_TIMEOUT_SECONDS = 30.0


class Collector:
    def __init__(self) -> None:
        self.bodies: list[dict[str, Any]] = []
        self.script: list[tuple[int, str]] = []
        self.default: tuple[int, str] = (200, "{}")
        self.block: threading.Event | None = None
        self.on_request: Callable[[], None] | None = None
        collector = self

        class Handler(BaseHTTPRequestHandler):
            def do_POST(self) -> None:
                length = int(self.headers["Content-Length"])
                collector.bodies.append(json.loads(self.rfile.read(length)))
                if collector.on_request is not None:
                    collector.on_request()
                if collector.block is not None:
                    collector.block.wait(timeout=_BLOCK_TIMEOUT_SECONDS)
                status, text = collector.script.pop(0) if collector.script else collector.default
                payload = text.encode()
                try:
                    self.send_response(status)
                    self.send_header("Content-Length", str(len(payload)))
                    self.end_headers()
                    self.wfile.write(payload)
                except (BrokenPipeError, ConnectionResetError):
                    return

        self.server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        self.server.daemon_threads = True
        self.thread = threading.Thread(target=self.server.serve_forever, daemon=True)
        self.thread.start()

    @property
    def base(self) -> str:
        return f"http://127.0.0.1:{self.server.server_port}"

    @property
    def url(self) -> str:
        return f"{self.base}/v1/logs"

    @property
    def records(self) -> list[dict[str, Any]]:
        return [
            json.loads(entry["body"]["stringValue"])
            for body in self.bodies
            for entry in body["resourceLogs"][0]["scopeLogs"][0]["logRecords"]
        ]

    def close(self) -> None:
        if self.block is not None:
            self.block.set()
        self.server.shutdown()
        self.server.server_close()
        self.thread.join(timeout=5)


def hook_record(index: int) -> dict[str, Any]:
    return hooks.record(("claude-code", "s1", "tool_call"), OCCURRED, f"key-{index}", {"n": index})


def spool_records(inbox: Path, count: int) -> list[dict[str, Any]]:
    items = [hook_record(index) for index in range(count)]
    for item in items:
        hooks.write(item, inbox)
    return items


def names(directory: Path) -> set[str]:
    return {path.name for path in directory.glob("*.json")}
