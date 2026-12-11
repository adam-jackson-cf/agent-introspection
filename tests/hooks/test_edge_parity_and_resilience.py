"""T2 boundary tests proving:
1. Python <-> TS parity (`command_shape`, `gate_bypass`, `redact`, `hooks.py` vs `edge.mjs`).
2. Zero external dependencies: `edge.mjs` runs under bare `node` in an isolated temp dir.
3. Fault-tolerance & non-blocking: dead collector, TCP tarpit, 4 MB stdin, bad JSON never stall.
4. High-concurrency stress: 32 parallel hook processes + single-flight flusher deliver 100%.
"""

from __future__ import annotations

import concurrent.futures
import http.server
import json
import shutil
import socket
import subprocess
import threading
import time
from pathlib import Path
from typing import Any

import pytest

from agent_introspection import command_shape, hooks, redact
from tests.support.repo_paths import REPO_ROOT

pytestmark = pytest.mark.boundary

EDGE_BUNDLE = REPO_ROOT / "src/agent_introspection/hook_runtime/edge.mjs"
INGEST_BUNDLE = REPO_ROOT / "src/agent_introspection/hook_runtime/ingest.mjs"


def _js_runtime() -> str:
    for candidate in ("node", "bun"):
        found = shutil.which(candidate)
        if found:
            return found
    pytest.skip("neither node nor bun available on PATH")


def _bun_binary() -> str:
    found = shutil.which("bun")
    if not found:
        pytest.skip("bun not available on PATH")
    return found


COMMAND_SHAPE_PARITY_CASES: tuple[str, ...] = (
    "",
    "ls -la",
    "cd /tmp && git status",
    "git add . && git commit -m 'feat: test'",
    "git add src/a.py && git commit --no-verify -m 'bypass'",
    "HUSKY=0 git commit -m 'skip'",
    "SKIP=ruff git push origin main",
    "rg --no-verify src/",
    "echo 'HUSKY=0' && pytest -q",
    "uv run pytest -q tests/hooks/",
    "uv run pytest -m t2 tests/hooks/",
    "uv run pytest -m e2e tests/e2e/",
    "uv run pytest --smoke tests/",
    "bash checks/run.sh --tier ci",
    "bash checks/run.sh static",
    "bash checks/run.sh t1",
    "bash checks/run.sh t2",
    "bun run check",
    "bun test dashboard/",
    "npm run test:unit",
    "pnpm exec tsc --noEmit",
    "timeout 30s uv run mypy src/",
    "env FOO=1 BAR=2 python3 -m ruff check src/",
    "bash -lc 'cd repo && cargo clippy && cargo test'",
    "docker build -t app .",
    "gh pr checks 42",
    "git -C /tmp/repo status && git -C /tmp/repo push",
    "cat <<'EOF'\ngit commit --no-verify\nEOF\nls",
)


def test_python_and_typescript_command_shape_and_gate_bypass_parity() -> None:
    bun = _bun_binary()
    cmd_shape_mod = json.dumps(str(REPO_ROOT / "ingest/src/command-shape.ts"))
    script = (
        f"import {{ commandShape, detectGateBypass }} from {cmd_shape_mod};"
        "const cases = JSON.parse(process.argv[1]);"
        "const out = cases.map((c) => {"
        "  const s = commandShape(c);"
        "  return { ...s, gate_bypass: detectGateBypass(c, s.head) };"
        "});"
        "console.log(JSON.stringify(out));"
    )
    proc = subprocess.run(
        [bun, "-e", script, json.dumps(list(COMMAND_SHAPE_PARITY_CASES))],
        capture_output=True,
        text=True,
        timeout=30,
        check=True,
    )
    ts_results: list[dict[str, Any]] = json.loads(proc.stdout)
    assert len(ts_results) == len(COMMAND_SHAPE_PARITY_CASES)

    for cmd, ts_res in zip(COMMAND_SHAPE_PARITY_CASES, ts_results, strict=True):
        py_shape = command_shape.command_shape(cmd)
        py_bypass = hooks.gate_bypass(cmd, py_shape.head)
        assert ts_res["head"] == py_shape.head, f"head mismatch for {cmd!r}"
        assert ts_res["sub"] == py_shape.sub, f"sub mismatch for {cmd!r}"
        assert ts_res["segments"] == py_shape.segments, f"segments mismatch for {cmd!r}"
        assert ts_res["verification_kinds"] == list(py_shape.verification_kinds), (
            f"verification_kinds mismatch for {cmd!r}"
        )
        assert ts_res["gate_run"] == py_shape.gate_run, f"gate_run mismatch for {cmd!r}"
        assert ts_res["gate_bypass"] == py_bypass, f"gate_bypass mismatch for {cmd!r}"


def test_python_and_edge_typescript_redaction_and_exposure_parity() -> None:
    bun = _bun_binary()
    samples = [
        "token sk-proj-ParityKey1234567890 failed",
        "ghp_ParityGitHubToken1234567890",
        "postgres://admin:ParityPass99@db.internal:5432/app",
        "Authorization: Bearer ParityBearer1234567890",
        "curl -u svc:ParityBasic99 https://api.example.com",
        "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.ParityJwtSignature1234",
        'password="ParityKvPassword99"',
        "contact alice@example.com in /Users/alice/Projects/app",
    ]
    redact_mod = json.dumps(str(REPO_ROOT / "edge/src/redact-core.ts"))
    script = (
        "import { detectExposureKinds, redactCoreSecrets, redactHomePaths, "
        f"buildExposureSnippet }} from {redact_mod};"
        "const samples = JSON.parse(process.argv[1]);"
        "const out = samples.map((s) => ({"
        "  kinds: detectExposureKinds(s),"
        "  redacted: redactHomePaths(redactCoreSecrets(s, true)),"
        "  snippet: buildExposureSnippet(s),"
        "}));"
        "console.log(JSON.stringify(out));"
    )
    proc = subprocess.run(
        [bun, "-e", script, json.dumps(samples)],
        capture_output=True,
        text=True,
        timeout=30,
        check=True,
    )
    ts_rows: list[dict[str, Any]] = json.loads(proc.stdout)
    for sample, ts_row in zip(samples, ts_rows, strict=True):
        py_kinds = list(redact.detect_exposure_kinds(sample))
        assert ts_row["kinds"] == py_kinds, f"exposure_kinds mismatch for {sample!r}"
        assert len(ts_row["snippet"]) <= 96
        assert redact.detect_exposure_kinds(ts_row["snippet"]) == ()
        assert "/Users/alice" not in ts_row["redacted"]


def test_edge_hook_non_blocking_under_tcp_tarpit_and_malformed_or_oversized_inputs(
    tmp_path: Path,
) -> None:
    runtime = _js_runtime()
    isolated_edge = tmp_path / "edge.mjs"
    shutil.copy2(EDGE_BUNDLE, isolated_edge)

    # Start a TCP tarpit that accepts connections and NEVER responds.
    tarpit = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
    tarpit.bind(("127.0.0.1", 0))
    tarpit.listen(8)
    tarpit_port = tarpit.getsockname()[1]
    accepted: list[socket.socket] = []

    def accept_forever() -> None:
        tarpit.settimeout(0.2)
        while not stop_event.is_set():
            try:
                conn, _ = tarpit.accept()
                accepted.append(conn)
            except TimeoutError:
                continue
            except OSError:
                break

    stop_event = threading.Event()
    thread = threading.Thread(target=accept_forever, daemon=True)
    thread.start()

    cfg_path = tmp_path / "edge.toml"
    state_dir = tmp_path / "state"
    cfg_path.write_text(
        f'[edge]\nendpoint = "http://127.0.0.1:{tarpit_port}"\n'
        f'mode = "ingest"\nstate_dir = "{state_dir}"\nhttp_timeout_ms = 500\n',
        encoding="utf-8",
    )

    try:
        # 1. Valid hook against TCP tarpit must return fast with exit 0 and passive stdout
        t0 = time.monotonic()
        res = subprocess.run(
            [
                runtime,
                str(isolated_edge),
                "hook",
                "claude-code",
                "PreToolUse",
                "--config",
                str(cfg_path),
            ],
            input=json.dumps({
                "session_id": "tarpit-sess",
                "tool_use_id": "tu-1",
                "tool_name": "Bash",
                "tool_input": {"command": "git status"},
            }),
            capture_output=True,
            text=True,
            timeout=5,
            check=False,
        )
        elapsed = time.monotonic() - t0
        assert res.returncode == 0
        assert res.stdout == ""
        assert elapsed < 1.5, f"hook stalled for {elapsed:.2f}s under TCP tarpit"

        # 2. Oversized 4 MB file write payload -> bounded read, fast exit 0, zero stall
        huge_payload = json.dumps({
            "session_id": "huge-sess",
            "tool_use_id": "tu-huge",
            "tool_name": "Write",
            "tool_input": {"file_path": "/Users/dev/big.txt", "content": "X" * (4 * 1024 * 1024)},
        })
        res_huge = subprocess.run(
            [
                runtime,
                str(isolated_edge),
                "hook",
                "claude-code",
                "PreToolUse",
                "--config",
                str(cfg_path),
                "--no-flush",
            ],
            input=huge_payload,
            capture_output=True,
            text=True,
            timeout=5,
            check=False,
        )
        assert res_huge.returncode == 0
        assert res_huge.stdout == ""

        # 3. Malformed JSON & AGY passive stdout contract
        res_bad = subprocess.run(
            [
                runtime,
                str(isolated_edge),
                "hook",
                "agy",
                "Stop",
                "--config",
                str(cfg_path),
                "--no-flush",
            ],
            input="{not valid json!!!",
            capture_output=True,
            text=True,
            timeout=5,
            check=False,
        )
        assert res_bad.returncode == 0
        assert res_bad.stdout == '{"decision":""}\n'
    finally:
        stop_event.set()
        for conn in accepted:
            conn.close()
        tarpit.close()
        thread.join(timeout=2)


def test_edge_multiprocess_parallel_sessions_end_to_end_with_ingest_bundle(
    tmp_path: Path,
) -> None:
    runtime = _js_runtime()
    isolated_edge = tmp_path / "edge.mjs"
    shutil.copy2(EDGE_BUNDLE, isolated_edge)

    # Start mock SigNoz collector in-process
    received_logs: list[dict[str, Any]] = []
    received_traces: list[dict[str, Any]] = []
    lock = threading.Lock()

    class CollectorHandler(http.server.BaseHTTPRequestHandler):
        def do_POST(self) -> None:
            length = int(self.headers.get("Content-Length", "0"))
            raw = self.rfile.read(length)
            doc = json.loads(raw.decode("utf-8"))
            with lock:
                if self.path == "/v1/traces":
                    received_traces.append(doc)
                else:
                    received_logs.append(doc)
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.end_headers()
            self.wfile.write(b'{"partialSuccess":{}}')

        def log_message(self, format: str, *args: object) -> None:  # noqa: A002
            return

    collector = http.server.ThreadingHTTPServer(("127.0.0.1", 0), CollectorHandler)
    collector_port = collector.server_address[1]
    collector_thread = threading.Thread(target=collector.serve_forever, daemon=True)
    collector_thread.start()

    try:
        with subprocess.Popen(
            [
                runtime,
                str(INGEST_BUNDLE),
                "--listen",
                "127.0.0.1:0",
                "--upstream",
                f"http://127.0.0.1:{collector_port}",
            ],
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            text=True,
        ) as ingest_proc:
            assert ingest_proc.stdout is not None
            startup_line = ingest_proc.stdout.readline()
            ingest_url = json.loads(startup_line)["url"]

            state_dir = tmp_path / "state"
            cfg_path = tmp_path / "edge.toml"
            cfg_path.write_text(
                f'[edge]\nendpoint = "{ingest_url}"\nmode = "ingest"\n'
                f'state_dir = "{state_dir}"\nhost_id = "stress-host"\n',
                encoding="utf-8",
            )
            try:
                _run_parallel_stress_assertions(
                    runtime, isolated_edge, cfg_path, received_logs, received_traces
                )
            finally:
                ingest_proc.terminate()
                try:
                    ingest_proc.wait(timeout=5)
                except subprocess.TimeoutExpired:
                    ingest_proc.kill()
    finally:
        collector.shutdown()
        collector.server_close()


def _run_parallel_stress_assertions(
    runtime: str,
    isolated_edge: Path,
    cfg_path: Path,
    received_logs: list[dict[str, Any]],
    received_traces: list[dict[str, Any]],
) -> None:
    total = 32

    def fire_one(idx: int) -> int:
        if idx % 3 == 0:
            argv = [
                runtime,
                str(isolated_edge),
                "hook",
                "claude-code",
                "PreToolUse",
                "--config",
                str(cfg_path),
                "--no-flush",
            ]
            payload: dict[str, Any] = {
                "session_id": f"cc-stress-{idx}",
                "tool_use_id": f"tu-{idx}",
                "tool_name": "Bash",
                "tool_input": {"command": f"uv run pytest tests/test_{idx}.py"},
            }
        elif idx % 3 == 1:
            argv = [
                runtime,
                str(isolated_edge),
                "hook",
                "omp",
                "tool_call",
                "--config",
                str(cfg_path),
                "--no-flush",
            ]
            payload = {
                "session_id": f"omp-stress-{idx}",
                "tool_use_id": f"tu-{idx}",
                "tool_name": "bash",
                "tool_input": {"command": "git status && git diff"},
            }
        else:
            argv = [
                runtime,
                str(isolated_edge),
                "hook",
                "agy",
                "PostToolUse",
                "--config",
                str(cfg_path),
                "--no-flush",
            ]
            payload = {
                "conversationId": f"agy-stress-{idx}",
                "cwd": "/Users/dev/Projects/app",
                "toolCall": {
                    "id": f"tu-{idx}",
                    "name": "run_command",
                    "args": {"CommandLine": "bun test"},
                },
            }
        proc = subprocess.run(
            argv,
            input=json.dumps(payload),
            capture_output=True,
            text=True,
            timeout=10,
            check=False,
        )
        return proc.returncode

    with concurrent.futures.ThreadPoolExecutor(max_workers=16) as pool:
        codes = list(pool.map(fire_one, range(total)))
    assert all(code == 0 for code in codes)

    flush_res = subprocess.run(
        [runtime, str(isolated_edge), "flush", "--config", str(cfg_path)],
        capture_output=True,
        text=True,
        timeout=15,
        check=True,
    )
    summary = json.loads(flush_res.stdout)
    assert summary["rejected"] == 0
    assert summary["errorClass"] == ""
    assert summary["sent"] >= total

    wire = json.dumps({"logs": received_logs, "traces": received_traces})
    legacy_logs = [
        doc for doc in received_logs if "agent-introspection.canonical/1" not in json.dumps(doc)
    ]
    assert "command_preview" not in json.dumps({"logs": legacy_logs, "traces": received_traces})
    for idx in range(total):
        prefix = "cc-stress" if idx % 3 == 0 else "omp-stress" if idx % 3 == 1 else "agy-stress"
        assert f"{prefix}-{idx}" in wire

    legacy_env = {
        "session_id": "cc-stress-0",
        "tool_use_id": "tu-0",
        "tool_name": "Bash",
        "tool_input": {"command": "uv run pytest tests/test_0.py"},
    }
    legacy_rec = hooks.normalize("claude-code", "PreToolUse", legacy_env)[0]
    matching_bodies = [
        json.loads(lr["body"]["stringValue"])
        for doc in received_logs
        for rl in doc.get("resourceLogs", [])
        for sl in rl.get("scopeLogs", [])
        for lr in sl.get("logRecords", [])
        if "cc-stress-0" in lr.get("body", {}).get("stringValue", "")
        and lr.get("attributes", [{}])[0].get("value", {}).get("stringValue")
        == "agent_introspection.hook_event"
    ]
    assert len(matching_bodies) == 1
    ingested_attrs = matching_bodies[0]["attrs"]
    for key in (
        "tool_use_id",
        "tool_name",
        "arguments_hash",
        "arguments_length",
        "command_head",
        "command_sub",
        "segments",
        "verification_kinds",
        "gate_run",
        "gate_bypass",
        "targets",
    ):
        assert ingested_attrs[key] == legacy_rec["attrs"][key], f"parity mismatch on {key}"


def test_edge_and_ingest_bundles_match_source_and_bun_suites_pass() -> None:
    bun = _bun_binary()
    check_build = subprocess.run(
        [bun, str(REPO_ROOT / "checks/build_edge.ts"), "--check"],
        cwd=REPO_ROOT,
        capture_output=True,
        text=True,
        timeout=30,
        check=False,
    )
    assert check_build.returncode == 0, check_build.stderr or check_build.stdout

    bun_suite = subprocess.run(
        [bun, "test", "edge/test/", "ingest/test/"],
        cwd=REPO_ROOT,
        capture_output=True,
        text=True,
        timeout=60,
        check=False,
    )
    assert bun_suite.returncode == 0, bun_suite.stderr or bun_suite.stdout
