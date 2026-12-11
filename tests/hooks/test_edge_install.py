"""T1 unit tests for `edge_install`, `cli/edge`, and `doctor_harness` edge awareness."""

from __future__ import annotations

import json
from dataclasses import replace
from pathlib import Path

from agent_introspection import doctor_harness, edge_install
from agent_introspection.cli import main
from tests.support.cli_config import config_file


def test_render_edge_toml_and_install_edge_preserves_unrelated_hooks(tmp_path: Path) -> None:
    claude_settings = tmp_path / ".claude/settings.json"
    claude_settings.parent.mkdir(parents=True)
    claude_settings.write_text(
        json.dumps({
            "hooks": {
                "PreToolUse": [
                    {
                        "matcher": "*",
                        "hooks": [{"type": "command", "command": "/usr/local/bin/orca-guard"}],
                    }
                ]
            }
        }),
        encoding="utf-8",
    )

    opts = edge_install.EdgeInstallOptions(
        home=tmp_path,
        endpoint="https://telemetry.corp",
        mode="ingest",
        prompt_export=False,
        proxy_enabled=True,
        proxy_listen="127.0.0.1:4319",
        runtime_binary="/usr/local/bin/node",
        activate_service=False,
    )
    dry = edge_install.install_edge(replace(opts, dry_run=True))
    assert dry["dry_run"] is True
    assert not (tmp_path / edge_install.EDGE_REL_PATH).exists()

    result = edge_install.install_edge(opts)
    assert result["bundle"]["action"] == "add"
    assert (tmp_path / edge_install.EDGE_REL_PATH).is_file()
    edge_toml = (tmp_path / edge_install.EDGE_CONFIG_REL_PATH).read_text("utf-8")
    assert 'endpoint = "https://telemetry.corp"' in edge_toml
    assert "enabled = true" in edge_toml
    assert "fail_closed = true" in edge_toml

    updated = json.loads(claude_settings.read_text("utf-8"))
    pre_cmds = [
        h["command"] for entry in updated["hooks"]["PreToolUse"] for h in entry.get("hooks", [])
    ]
    assert "/usr/local/bin/orca-guard" in pre_cmds
    assert any("edge.mjs" in c and "hook claude-code PreToolUse" in c for c in pre_cmds)

    # Doctor accepts edge.mjs for both Claude Code and Antigravity CLI without agy-otel binary
    assert doctor_harness.agy_otel_problems(tmp_path, locate=lambda _: None) == []
    shim_res = doctor_harness.shim_check(tmp_path, "claude-code")
    assert shim_res["status"] == "pass"

    # Re-running is idempotent
    second = edge_install.install_edge(opts)
    assert second["bundle"]["action"] == "unchanged"
    assert second["config"]["action"] == "unchanged"
    assert second["harnesses"]["claude-code"]["action"] == "unchanged"


def test_render_launchd_plist_and_systemd_unit(tmp_path: Path) -> None:
    plist = edge_install.render_launchd_plist(
        edge_install.EDGE_PROXY_PLIST_LABEL,
        ["/opt/homebrew/bin/node", "/tmp/edge.mjs", "proxy"],
        tmp_path,
        env={"HOME": str(tmp_path)},
    )
    assert "<string>dev.agent-introspection.edge-proxy</string>" in plist
    assert "<string>/tmp/edge.mjs</string>" in plist
    assert "<key>KeepAlive</key>" in plist

    unit = edge_install.render_systemd_unit(
        "Agent Introspection Edge OTLP Proxy",
        ["/usr/bin/node", "/tmp/edge.mjs", "proxy"],
        env={"NODE_EXTRA_CA_CERTS": "/etc/ssl/corp.pem"},
    )
    assert "ExecStart=/usr/bin/node /tmp/edge.mjs proxy" in unit
    assert 'Environment="NODE_EXTRA_CA_CERTS=/etc/ssl/corp.pem"' in unit


def test_cli_edge_install_and_ingest_install_dry_run(tmp_path: Path, capsys: object) -> None:
    cfg = config_file(tmp_path)
    code = main([
        "--config",
        str(cfg),
        "edge",
        "install",
        "--endpoint",
        "http://127.0.0.1:4320",
        "--dry-run",
    ])
    assert code == 0
    code2 = main(["--config", str(cfg), "ingest", "install", "--dry-run"])
    assert code2 == 0


def test_cli_edge_install_infers_direct_otlp_for_existing_collector_endpoint() -> None:
    from agent_introspection.cli.edge import _resolve_install_endpoint_and_mode

    ep1, mode1 = _resolve_install_endpoint_and_mode(None, None, "http://127.0.0.1:4318")
    assert ep1 == "http://127.0.0.1:4318"
    assert mode1 == "direct_otlp"

    ep2, mode2 = _resolve_install_endpoint_and_mode(None, None, "http://127.0.0.1:4320")
    assert ep2 == "http://127.0.0.1:4320"
    assert mode2 == "ingest"

    ep3, mode3 = _resolve_install_endpoint_and_mode(None, None, "")
    assert ep3 == "http://127.0.0.1:4320"
    assert mode3 == "ingest"

    ep4, mode4 = _resolve_install_endpoint_and_mode(
        "http://collector.corp:4318", "ingest", "http://127.0.0.1:4318"
    )
    assert ep4 == "http://collector.corp:4318"
    assert mode4 == "ingest"


def test_install_edge_with_proxy_writes_service_and_wires_native_producers(
    tmp_path: Path,
) -> None:
    codex_cfg = tmp_path / ".codex/config.toml"
    codex_cfg.parent.mkdir(parents=True, exist_ok=True)
    codex_cfg.write_text('model = "gpt-5"\n', encoding="utf-8")

    omp_env = tmp_path / ".omp/.env"
    omp_env.parent.mkdir(parents=True, exist_ok=True)
    omp_env.write_text(
        "MY_CUSTOM_FLAG=keep\n"
        "OTEL_EXPORTER_OTLP_ENDPOINT=http://old-collector:4318\n"
        "OTEL_EXPORTER_OTLP_LOGS_ENDPOINT=http://old-collector:4318/v1/logs\n",
        encoding="utf-8",
    )

    opts = edge_install.EdgeInstallOptions(
        home=tmp_path,
        endpoint="http://127.0.0.1:4320",
        proxy_enabled=True,
        proxy_listen="127.0.0.1:4319",
        runtime_binary="/usr/local/bin/node",
        activate_service=False,
    )
    res_mac = edge_install.install_edge(
        opts, harnesses=("claude-code", "codex", "omp", "agy"), platform_name="darwin"
    )
    assert res_mac["proxy_service"] is not None
    assert res_mac["proxy_service"]["state"] == "installed"
    plist = tmp_path / "Library/LaunchAgents/dev.agent-introspection.edge-proxy.plist"
    assert plist.is_file()
    assert (tmp_path / ".local/state/introspection-edge/logs").is_dir()
    assert "edge.mjs" in plist.read_text("utf-8")

    claude_doc = json.loads((tmp_path / ".claude/settings.json").read_text("utf-8"))
    assert claude_doc["env"]["OTEL_EXPORTER_OTLP_ENDPOINT"] == "http://127.0.0.1:4319"
    codex_text = codex_cfg.read_text("utf-8")
    assert "http://127.0.0.1:4319/v1/logs" in codex_text
    assert "http://127.0.0.1:4319/v1/traces" in codex_text
    omp_text = omp_env.read_text("utf-8")
    assert "MY_CUSTOM_FLAG=keep" in omp_text
    assert "OTEL_EXPORTER_OTLP_ENDPOINT=http://127.0.0.1:4319" in omp_text
    assert "OTEL_EXPORTER_OTLP_LOGS_ENDPOINT=http://127.0.0.1:4319/v1/logs" in omp_text

    res_linux = edge_install.install_edge(opts, harnesses=("claude-code",), platform_name="linux")
    assert res_linux["proxy_service"] is not None
    unit = tmp_path / ".config/systemd/user/agent-introspection-edge-proxy.service"
    assert unit.is_file()

    ingest_res = edge_install.install_ingest_bundle(
        tmp_path,
        options=edge_install.IngestInstallOptions(
            home=tmp_path,
            install_service=True,
            activate_service=False,
            runtime_binary="/usr/local/bin/node",
            platform_name="linux",
        ),
    )
    assert ingest_res["service"]["state"] == "installed"
    assert (tmp_path / ".config/systemd/user/agent-introspection-ingest.service").is_file()
