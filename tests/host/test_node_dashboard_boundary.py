from __future__ import annotations

import os
import shutil
import socket
import subprocess
import time
import urllib.error
import urllib.request
from pathlib import Path

import pytest

from tests.support.repo_paths import REPO_ROOT

_NO_PROXY_OPENER = urllib.request.build_opener(urllib.request.ProxyHandler({}))


def _free_port() -> int:
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        return int(sock.getsockname()[1])


@pytest.mark.boundary
def test_prebuilt_dashboard_server_mjs_runs_under_node_without_bun(tmp_path: Path) -> None:
    node = shutil.which("node")
    if node is None:
        pytest.skip("node not on PATH")
    server_mjs = REPO_ROOT / "dashboard" / "dist" / "server.mjs"
    assert server_mjs.is_file(), "run `bun run --cwd dashboard build` first"

    port = _free_port()
    cfg = tmp_path / "config.toml"
    cfg.write_text(f"[dashboard]\nport = {port}\n", encoding="utf-8")
    env = {
        k: v
        for k, v in os.environ.items()
        if not k.startswith("GIT_") and not k.startswith("INTROSPECTION_")
    }
    env["AGENT_INTROSPECTION_CONFIG"] = str(cfg)

    proc = subprocess.Popen(
        [node, str(server_mjs)],
        env=env,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        text=True,
    )
    try:
        deadline = time.monotonic() + 8.0
        status = 0
        body = ""
        while time.monotonic() < deadline:
            try:
                with _NO_PROXY_OPENER.open(f"http://127.0.0.1:{port}/", timeout=1.0) as resp:
                    status = int(resp.status)
                    body = resp.read().decode("utf-8")
                    break
            except OSError:
                time.sleep(0.1)
        assert status == 200, f"server stderr={proc.stderr.read() if proc.stderr else ''}"
        assert "<html" in body.lower()

        req = urllib.request.Request(
            f"http://127.0.0.1:{port}/",
            headers={"Origin": "https://evil.example"},
        )
        with pytest.raises(urllib.error.HTTPError) as exc:
            _NO_PROXY_OPENER.open(req, timeout=2.0)
        assert exc.value.code == 403
        exc.value.close()
    finally:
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
