from __future__ import annotations

import json
import os
import subprocess
import threading
import time
from collections.abc import Callable
from pathlib import Path

import pytest

from agent_introspection import doctor_harness, hook_install, hooks, spool
from agent_introspection.config import AppConfig
from agent_introspection.hook_install import HookOptions
from tests.support.otlp_collector import Collector, names, spool_records
from tests.support.repo_paths import REPO_ROOT

pytestmark = pytest.mark.boundary

SESSION = "sess-1"
RUNTIME = REPO_ROOT / "src/agent_introspection/hook_runtime"
WAIT_DEADLINE_SECONDS = 30.0
POLL_INTERVAL_SECONDS = 0.05


def _hook_config(tmp_path: Path, endpoint: str | None) -> Path:
    config = tmp_path / "config.toml"
    config.write_text("" if endpoint is None else f'[hooks]\notlp_logs_endpoint = "{endpoint}"\n')
    return config


def _envelope(**fields: object) -> Callable[[], str]:
    sent = {"session_id": SESSION, "tool_name": "Bash", "tool_input": {"command": "ls"}}
    return lambda: json.dumps(sent | fields)


def test_a_hook_drains_one_batch_of_the_spool_and_leaves_the_rest(
    tmp_path: Path, inbox: Path, collector: Collector
) -> None:
    spool_records(inbox, 60)
    config = _hook_config(tmp_path, collector.url)

    assert hooks.main("claude-code", "PreToolUse", config, _envelope()) == 0

    assert len(collector.bodies) == 1
    assert len(collector.records) == spool.BATCH_SIZE
    assert len(names(inbox)) == 61 - spool.BATCH_SIZE


def test_a_hook_without_hooks_config_sends_to_the_collectors_logs_url(
    tmp_path: Path, inbox: Path, collector: Collector
) -> None:
    config = tmp_path / "config.toml"
    config.write_text(f'[signoz]\notlp_endpoint = "{collector.base}"\n')

    assert hooks.main("claude-code", "PreToolUse", config, _envelope()) == 0

    assert len(collector.records) == 1
    assert names(inbox) == set()


def test_the_otel_environment_never_redirects_records(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path, inbox: Path, collector: Collector
) -> None:
    monkeypatch.setenv("OTEL_EXPORTER_OTLP_PROTOCOL", "http/protobuf")
    monkeypatch.setenv("OTEL_EXPORTER_OTLP_ENDPOINT", collector.base)
    config = _hook_config(tmp_path, "http://127.0.0.1:9/v1/logs")

    assert hooks.main("claude-code", "PreToolUse", config, _envelope()) == 0

    assert collector.bodies == []
    assert len(names(inbox)) == 1


def test_a_hook_survives_an_unreachable_collector_and_an_invalid_config(
    tmp_path: Path, inbox: Path
) -> None:
    config = _hook_config(tmp_path, "http://127.0.0.1:9/v1/logs")
    assert hooks.main("claude-code", "PreToolUse", config, _envelope()) == 0
    assert len(names(inbox)) == 1
    assert " spool ConnectionRefusedError 1" in hooks.log_file().read_text()

    config.write_text("[hooks\n")
    assert hooks.main("claude-code", "PreToolUse", config, _envelope(tool_name="Read")) == 0
    assert " spool ConfigurationError 0" in hooks.log_file().read_text()
    assert len(names(inbox)) == 2


def _run_activity_shim(fake: Path) -> subprocess.CompletedProcess[str]:
    return subprocess.run(
        ["/bin/sh", str(RUNTIME / "activity-shim.sh"), "claude-code", "PreToolUse"],
        input='{"session_id": "s"}',
        capture_output=True,
        text=True,
        env={**os.environ, "AGENT_INTROSPECTION_BIN": str(fake)},
        timeout=30,
        check=False,
    )


def _wait_until(
    predicate: Callable[[], bool], deadline_seconds: float = WAIT_DEADLINE_SECONDS
) -> bool:
    deadline = time.monotonic() + deadline_seconds
    while not predicate():
        if time.monotonic() >= deadline:
            return False
        time.sleep(POLL_INTERVAL_SECONDS)
    return True


def _run_bun_probe(probe: Path, env: dict[str, str]) -> subprocess.CompletedProcess[str]:
    return subprocess.run(
        ["bun", str(probe)], env=env, capture_output=True, text=True, timeout=60, check=True
    )


def test_shim_hands_stdin_to_a_detached_cli_and_prints_nothing(tmp_path: Path) -> None:
    received = tmp_path / "received"
    fake = tmp_path / "fake-cli"
    fake.write_text(f'#!/bin/sh\ncat > "{received}.part"; mv "{received}.part" "{received}"\n')
    fake.chmod(0o755)
    result = _run_activity_shim(fake)
    assert (result.returncode, result.stdout, result.stderr) == (0, "", "")
    assert _wait_until(received.exists)
    assert received.read_text() == '{"session_id": "s"}'


OMP_PROBE = """
import register from "%s";
let sent = 0;
globalThis.fetch = (() => { sent += 1; return Promise.resolve(new Response("")); }) as any;
const handlers: Record<string, any> = {};
register({ on: (name: string, fn: any) => { handlers[name] = fn; } } as any);
handlers.before_agent_start(
  { prompt: "secret prompt" },
  { sessionManager: { getSessionId: () => "s1" } },
);
console.log(sent);
"""


OMP_RESULT_PROBE = """
import { existsSync } from "node:fs";
import register from "%s";
const handlers: Record<string, any> = {};
register({ on: (name: string, fn: any) => { handlers[name] = fn; } } as any);
const context = { sessionManager: { getSessionId: () => "s1" }, cwd: "/Users/me/p" };
handlers.tool_result({ toolCallId: "c0", toolName: "bash", isError: false, content: [] }, context);
handlers.tool_result(
  { toolCallId: "c1", toolName: "bash", isError: undefined, content: [] },
  context,
);
handlers.tool_result(
  {
    toolCallId: "c2",
    toolName: "bash",
    isError: true,
    content: [{ type: "text", text: "boom: ModuleNotFoundError" }, { type: "image" }],
    details: { exitCode: 2 },
  },
  context,
);
const deadline = Date.now() + 30_000;
while (!existsSync("%s") && Date.now() < deadline) {
  await new Promise((resolve) => setTimeout(resolve, 25));
}
"""


def test_omp_tool_result_spawns_the_shim_only_for_errors(tmp_path: Path) -> None:
    shim = tmp_path / "shim.sh"
    sink = tmp_path / "sink"
    done = tmp_path / "done"
    shim.write_text(f'body=$(cat)\nprintf "%s\\n%s\\n" "$2" "$body" >> "{sink}"\n: > "{done}"\n')
    probe = tmp_path / "probe.ts"
    probe.write_text(OMP_RESULT_PROBE % (RUNTIME / "omp/activity.ts", done))
    env = {**os.environ, "AGENT_INTROSPECTION_SHIM": str(shim)}
    _run_bun_probe(probe, env)

    assert done.exists()
    lines = sink.read_text().split()
    assert lines.count("tool_result") == 1
    (envelope,) = [
        json.loads(line) for line in sink.read_text().splitlines() if line.startswith("{")
    ]
    assert envelope["tool_use_id"] == "c2"
    assert envelope["error"] == "boom: ModuleNotFoundError\n"
    assert envelope["exit_code"] == 2


OMP_FAILURE_PROBE = """
import register from "%s";
let rejected: Promise<unknown> | undefined;
globalThis.fetch = (() => {
  rejected = Promise.reject(new TypeError("fetch failed"));
  return rejected;
}) as any;
const handlers: Record<string, any> = {};
register({ on: (name: string, fn: any) => { handlers[name] = fn; } } as any);
const broken = { sessionManager: { getSessionId: () => { throw new RangeError("no session"); } } };
handlers.tool_call({ toolCallId: "c1", toolName: "bash", input: {} }, broken);
handlers.before_agent_start(
  { prompt: "secret prompt" },
  { sessionManager: { getSessionId: () => "s1" } },
);
await rejected?.catch(() => undefined);
await new Promise((resolve) => setTimeout(resolve, 0));
"""


def test_omp_emit_and_prompt_export_failures_reach_the_hook_log(tmp_path: Path) -> None:
    probe = tmp_path / "probe.ts"
    probe.write_text(OMP_FAILURE_PROBE % (RUNTIME / "omp/activity.ts"))
    env = {
        **os.environ,
        "HOME": str(tmp_path),
        "OTEL_EXPORTER_OTLP_ENDPOINT": "http://127.0.0.1:9",
        "AGENT_INTROSPECTION_OMP_PROMPT_EXPORT": "1",
        "AGENT_INTROSPECTION_SHIM": str(probe),
    }
    _run_bun_probe(probe, env)

    log = (tmp_path / ".local/share/agent-introspection/hooks.log").read_text()
    events = [line.split(" ", 1)[1] for line in log.splitlines()]
    assert events == ["omp tool_call emit RangeError", "omp before_agent_start otlp TypeError"]
    assert "secret prompt" not in log


@pytest.mark.parametrize(("opt_in", "expected"), [(None, "0"), ("1", "1")])
def test_omp_prompt_is_exported_only_after_opt_in(
    tmp_path: Path, opt_in: str | None, expected: str
) -> None:
    probe = tmp_path / "probe.ts"
    probe.write_text(OMP_PROBE % (RUNTIME / "omp/activity.ts"))
    env = {
        **os.environ,
        "OTEL_EXPORTER_OTLP_ENDPOINT": "http://127.0.0.1:9",
        "AGENT_INTROSPECTION_SHIM": "/nonexistent",
    }
    env.pop("AGENT_INTROSPECTION_OMP_PROMPT_EXPORT", None)
    if opt_in is not None:
        env["AGENT_INTROSPECTION_OMP_PROMPT_EXPORT"] = opt_in
    result = _run_bun_probe(probe, env)
    assert result.stdout.strip() == expected


def _run_shim(shim: Path, environment: dict[str, str]) -> None:
    subprocess.run(
        ["/bin/sh", str(shim), "omp", "tool_call"],
        input="{}",
        env=environment,
        text=True,
        timeout=30,
        check=True,
    )


def test_the_shim_exports_the_pointed_config_unless_one_is_set(tmp_path: Path) -> None:
    hook_install.install_runtime(
        HookOptions(home=tmp_path, config_path=tmp_path / "c.toml"), "claude-code"
    )
    shim = tmp_path / doctor_harness.MANAGED_RUNTIME / doctor_harness.SHIM
    seen = tmp_path / "seen"
    fake = tmp_path / "bin/agent-introspection"
    fake.parent.mkdir()
    fake.write_text(
        f'#!/bin/sh\nprintf %s "$AGENT_INTROSPECTION_CONFIG" > "{seen}.part"'
        f' && mv "{seen}.part" "{seen}"\n'
    )
    fake.chmod(0o755)

    for preset, expected in ((None, str((tmp_path / "c.toml").resolve())), ("/x.toml", "/x.toml")):
        seen.unlink(missing_ok=True)
        environment = {
            "PATH": "/usr/bin:/bin",
            "HOME": str(tmp_path),
            "AGENT_INTROSPECTION_BIN": str(fake),
        }
        if preset is not None:
            environment["AGENT_INTROSPECTION_CONFIG"] = preset
        _run_shim(shim, environment)
        assert _wait_until(seen.exists)
        assert seen.read_text() == expected


def test_a_dead_endpoint_and_a_timeout_keep_the_files_with_their_class(
    collector: Collector,
) -> None:
    url = collector.url
    release = threading.Event()
    collector.block = release
    try:
        slow = spool.send(url, b"{}", timeout=0.2)
    finally:
        release.set()
    collector.close()
    refused = spool.send(url, b"{}", timeout=0.5)

    assert slow.action == "keep"
    assert slow.error_class == "TimeoutError"
    assert refused == spool.Outcome("keep", "ConnectionRefusedError")


def test_sync_ships_spooled_records_and_heartbeat_over_http(
    collector: Collector, inbox: Path
) -> None:
    spool_records(inbox, 2)

    result = spool.sync(AppConfig(hooks_otlp_logs_endpoint=collector.url))

    assert result["drain"]["sent"] == 3
    assert result["status"]["pending"] == 0
    assert names(inbox) == set()
    assert {record["schema"] for record in collector.records} == {hooks.SCHEMA, spool.STATUS_SCHEMA}


def test_sync_keeps_the_spool_when_the_collector_is_unreachable(
    collector: Collector, inbox: Path
) -> None:
    url = collector.url
    collector.close()
    spool_records(inbox, 1)

    result = spool.sync(AppConfig(hooks_otlp_logs_endpoint=url))

    assert result["drain"]["sent"] == 0
    assert hooks.SCHEMA in {json.loads(path.read_text())["schema"] for path in inbox.glob("*.json")}


OMP_FALLBACK_PROBE = """
import register, { otlpLogsUrl } from "%s";
const posted: string[] = [];
globalThis.fetch = ((url: string) => {
  posted.push(url);
  return Promise.resolve(new Response("ok", { status: 200 }));
}) as any;
const handlers: Record<string, any> = {};
register({ on: (name: string, fn: any) => { handlers[name] = fn; } } as any);
const resolved = {
  override: otlpLogsUrl(
    {
      AGENT_INTROSPECTION_OTLP_LOGS_ENDPOINT: "http://override:4318/v1/logs",
      OTEL_EXPORTER_OTLP_LOGS_ENDPOINT: "http://otel:4318/v1/logs",
    },
    process.env.HOME!,
  ),
  otelLogs: otlpLogsUrl(
    { OTEL_EXPORTER_OTLP_LOGS_ENDPOINT: "http://otel:4318/v1/logs" },
    process.env.HOME!,
  ),
  otelBase: otlpLogsUrl(
    { OTEL_EXPORTER_OTLP_ENDPOINT: "http://otel-base:4318/" },
    process.env.HOME!,
  ),
  configFallback: otlpLogsUrl({}, process.env.HOME!),
  xdgFallback: otlpLogsUrl({ XDG_CONFIG_HOME: process.env.CUSTOM_XDG }, process.env.HOME!),
};
handlers.before_agent_start(
  { prompt: "hello from omp 19.4" },
  { sessionManager: { getSessionId: () => "sess-194" } },
);
await new Promise((resolve) => setTimeout(resolve, 0));
console.log(JSON.stringify({ resolved, posted }));
"""


def test_omp_otlp_logs_url_falls_back_to_override_and_config_when_otel_env_stripped(
    tmp_path: Path,
) -> None:
    cfg = tmp_path / ".config/agent-introspection/config.toml"
    cfg.parent.mkdir(parents=True)
    cfg.write_text(
        '[signoz]\nclickhouse_url = "http://127.0.0.1:8123"\n'
        '[hooks]\notlp_logs_endpoint = "http://127.0.0.1:4318/v1/logs"\n',
        encoding="utf-8",
    )
    xdg = tmp_path / "custom-xdg"
    xdg_cfg = xdg / "agent-introspection/config.toml"
    xdg_cfg.parent.mkdir(parents=True)
    xdg_cfg.write_text(
        "[hooks]\notlp_logs_endpoint = 'http://xdg-host:4318/v1/logs'\n",
        encoding="utf-8",
    )
    probe = tmp_path / "fallback_probe.ts"
    probe.write_text(OMP_FALLBACK_PROBE % (RUNTIME / "omp/activity.ts"))
    env = {
        k: v
        for k, v in os.environ.items()
        if not k.startswith("OTEL_") and k != "AGENT_INTROSPECTION_OTLP_LOGS_ENDPOINT"
    }
    env["HOME"] = str(tmp_path)
    env["CUSTOM_XDG"] = str(xdg)
    env["AGENT_INTROSPECTION_OMP_PROMPT_EXPORT"] = "1"
    env["AGENT_INTROSPECTION_SHIM"] = "/nonexistent"
    env.pop("XDG_CONFIG_HOME", None)

    result = _run_bun_probe(probe, env)
    data = json.loads(result.stdout.strip())
    assert data["resolved"] == {
        "override": "http://override:4318/v1/logs",
        "otelLogs": "http://otel:4318/v1/logs",
        "otelBase": "http://otel-base:4318/v1/logs",
        "configFallback": "http://127.0.0.1:4318/v1/logs",
        "xdgFallback": "http://xdg-host:4318/v1/logs",
    }
    assert data["posted"] == ["http://127.0.0.1:4318/v1/logs"]
