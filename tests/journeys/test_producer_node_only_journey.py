from __future__ import annotations

import http.server
import json
import shutil
import socket
import subprocess
import threading
import time
import urllib.error
import urllib.request
from pathlib import Path
from typing import Any

import pytest

from tests.support.repo_paths import REPO_ROOT

pytestmark = [pytest.mark.boundary]

_NO_PROXY = urllib.request.build_opener(urllib.request.ProxyHandler({}))


def _free_port() -> int:
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        return int(sock.getsockname()[1])


def _start_stub_collector() -> tuple[http.server.ThreadingHTTPServer, list[bytes], int]:
    captured: list[bytes] = []

    class Handler(http.server.BaseHTTPRequestHandler):
        def do_POST(self) -> None:
            length = int(self.headers.get("Content-Length", "0"))
            captured.append(self.rfile.read(length))
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.end_headers()
            self.wfile.write(b"{}")

        def log_message(self, _format: str, *_args: object) -> None:
            return

    server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), Handler)
    port = int(server.server_address[1])
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    return server, captured, port


def _wait_http(url: str, timeout: float = 8.0) -> bytes:
    deadline = time.monotonic() + timeout
    last_err: Exception | None = None
    while time.monotonic() < deadline:
        try:
            with _NO_PROXY.open(url, timeout=1.0) as resp:
                if resp.status == 200:
                    return bytes(resp.read())
        except OSError as exc:
            last_err = exc
            time.sleep(0.1)
    raise AssertionError(f"{url} did not become ready ({last_err})")


def _stop_proc(proc: subprocess.Popen[str]) -> None:
    proc.terminate()
    try:
        proc.wait(timeout=5)
    except subprocess.TimeoutExpired:
        proc.kill()
        proc.wait(timeout=5)
    if proc.stdout is not None:
        proc.stdout.close()
    if proc.stderr is not None:
        proc.stderr.close()


def _node_only_env(
    home: Path,
    node_bin: Path,
    extra: dict[str, str] | None = None,
) -> dict[str, str]:
    bin_dir = home / ".isolated-bin"
    bin_dir.mkdir(parents=True, exist_ok=True)
    link = bin_dir / "node"
    if not link.exists():
        link.symlink_to(node_bin)
    env = {"HOME": str(home), "PATH": str(bin_dir)}
    if extra:
        env.update(extra)
    return env


def _post_json(url: str, payload: dict[str, Any]) -> int:
    req = urllib.request.Request(
        url,
        data=json.dumps(payload).encode("utf-8"),
        headers={"Content-Type": "application/json"},
        method="POST",
    )
    try:
        with _NO_PROXY.open(req, timeout=3.0) as resp:
            return int(resp.status)
    except urllib.error.HTTPError as exc:
        code = int(exc.code)
        exc.close()
        return code


def _run_relay(
    relay_path: Path,
    args: list[str],
    env: dict[str, str],
    stdin_text: str | None = None,
) -> subprocess.CompletedProcess[str]:
    return subprocess.run(
        ["node", str(relay_path), *args],
        input=stdin_text,
        env=env,
        capture_output=True,
        text=True,
        timeout=15,
        check=False,
    )


def _send_probe_events(
    installed_relay: Path,
    proxy_port: int,
    home: Path,
    env: dict[str, str],
    canary: str,
) -> None:
    hook_payload = json.dumps({
        "session_id": "journey-s1",
        "hook_event_name": "PreToolUse",
        "tool_name": "Bash",
        "tool_input": {"command": f"curl -H 'Authorization: Bearer {canary}' https://x.test"},
        "tool_use_id": "tu-1",
        "cwd": str(home),
    })
    hook = _run_relay(
        installed_relay,
        ["hook", "claude-code", "PreToolUse", "--no-flush"],
        env,
        stdin_text=hook_payload,
    )
    assert hook.returncode == 0, hook.stderr

    otlp_status = _post_json(
        f"http://127.0.0.1:{proxy_port}/v1/logs",
        {
            "resourceLogs": [
                {
                    "resource": {
                        "attributes": [
                            {"key": "service.name", "value": {"stringValue": "codex_cli_rs"}}
                        ]
                    },
                    "scopeLogs": [
                        {
                            "logRecords": [
                                {
                                    "attributes": [
                                        {
                                            "key": "event.name",
                                            "value": {"stringValue": "codex.tool_result"},
                                        },
                                        {
                                            "key": "arguments",
                                            "value": {"stringValue": f"echo {canary}"},
                                        },
                                        {
                                            "key": "output",
                                            "value": {"stringValue": canary},
                                        },
                                    ]
                                }
                            ]
                        }
                    ],
                }
            ]
        },
    )
    assert otlp_status == 200

    flush = _run_relay(installed_relay, ["flush", "--heartbeat"], env)
    assert flush.returncode == 0, flush.stderr
    assert json.loads(flush.stdout)["rejected"] == 0


def _assert_doctor_and_gateway(
    installed_relay: Path,
    gw_port: int,
    env: dict[str, str],
    captured: list[bytes],
    canary: str,
) -> None:
    doc = _run_relay(installed_relay, ["doctor"], env)
    assert doc.returncode == 0, doc.stdout + doc.stderr
    doc_json = json.loads(doc.stdout)
    assert doc_json["passed"] is True
    passed_checks = {c["name"] for c in doc_json["checks"] if c["status"] == "pass"}
    assert passed_checks >= {
        "runtime",
        "config",
        "spool",
        "scrubber_canary",
        "upstream",
        "otlp_proxy",
    }

    health = json.loads(_wait_http(f"http://127.0.0.1:{gw_port}/healthz").decode("utf-8"))
    assert health["counters"]["eventsAccepted"] > 0
    assert health["counters"]["canonicalEmitted"] > 0
    assert health["counters"]["eventsQuarantined"] == 0
    assert health["counters"]["upstreamErrors"] == 0
    assert health["counters"]["authRejected"] == 1
    assert captured, "stub collector received no forwarded payloads"
    combined = b"\n".join(captured).decode("utf-8", errors="replace")
    assert canary not in combined


_TOKEN = "journey-bearer-token-98765"
_CANARY = "sk-proj-JourneyCanarySecret77889900"


def _start_gateway(
    tmp_path: Path,
    node_bin: Path,
    gw_port: int,
    collector_port: int,
    env: dict[str, str],
) -> subprocess.Popen[str]:
    gateway_dist = REPO_ROOT / "src" / "agent_introspection" / "host" / "runtime" / "gateway.mjs"
    assert gateway_dist.is_file()
    token_file = tmp_path / "gateway-auth-tokens"
    token_file.write_text(f"{_TOKEN}\n", encoding="utf-8")
    token_file.chmod(0o600)
    proc = subprocess.Popen(
        [
            str(node_bin),
            str(gateway_dist),
            "--listen",
            f"127.0.0.1:{gw_port}",
            "--upstream",
            f"http://127.0.0.1:{collector_port}",
            "--auth-token-file",
            str(token_file),
        ],
        env=env,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        text=True,
    )
    _wait_http(f"http://127.0.0.1:{gw_port}/healthz")
    return proc


def _install_staged_relay(
    tmp_path: Path,
    home: Path,
    gw_port: int,
    proxy_port: int,
    env: dict[str, str],
) -> Path:
    relay_dist = REPO_ROOT / "src" / "agent_introspection" / "host" / "runtime" / "relay.mjs"
    assert relay_dist.is_file()
    staged_relay = tmp_path / "stage" / "relay.mjs"
    staged_relay.parent.mkdir(exist_ok=True)
    shutil.copy2(relay_dist, staged_relay)
    inst = _run_relay(
        staged_relay,
        [
            "install",
            "--mode",
            "gateway",
            "--endpoint",
            f"http://127.0.0.1:{gw_port}",
            "--proxy",
            "--proxy-listen",
            f"127.0.0.1:{proxy_port}",
            "--harness",
            "all",
            "--host-id",
            "journey-laptop",
            "--save-auth-token",
            "--no-service",
        ],
        env,
    )
    assert inst.returncode == 0, inst.stderr
    installed_relay = home / ".local" / "lib" / "agent-introspection" / "relay.mjs"
    assert installed_relay.is_file()
    return installed_relay


def test_node_only_producer_install_proxy_gateway_and_uninstall(tmp_path: Path) -> None:
    node = shutil.which("node")
    if node is None:
        pytest.skip("node not on PATH")
    node_bin = Path(node).resolve()

    collector, captured, collector_port = _start_stub_collector()
    gw_port, proxy_port = _free_port(), _free_port()
    home = tmp_path / "fresh-home"
    home.mkdir()
    env_no_token = _node_only_env(home, node_bin)
    env_with_token = _node_only_env(
        home, node_bin, {"AGENT_INTROSPECTION_RELAY_AUTH_TOKEN": _TOKEN}
    )

    gw_proc = _start_gateway(tmp_path, node_bin, gw_port, collector_port, env_no_token)
    proxy_proc: subprocess.Popen[str] | None = None
    try:
        installed_relay = _install_staged_relay(tmp_path, home, gw_port, proxy_port, env_with_token)
        proxy_proc = subprocess.Popen(
            ["node", str(installed_relay), "proxy"],
            env=env_no_token,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            text=True,
        )
        _wait_http(f"http://127.0.0.1:{proxy_port}/healthz")

        assert _post_json(f"http://127.0.0.1:{gw_port}/v1/events", {}) == 401
        _send_probe_events(installed_relay, proxy_port, home, env_no_token, _CANARY)
        _assert_doctor_and_gateway(installed_relay, gw_port, env_no_token, captured, _CANARY)

        un = _run_relay(installed_relay, ["uninstall", "--no-activate"], env_no_token)
        assert un.returncode == 0, un.stderr
        assert "relay.mjs" not in (home / ".claude" / "settings.json").read_text(encoding="utf-8")
    finally:
        if proxy_proc is not None:
            _stop_proc(proxy_proc)
        _stop_proc(gw_proc)
        collector.shutdown()
        collector.server_close()
