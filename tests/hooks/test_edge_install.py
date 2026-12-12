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


def test_install_edge_discovers_alternate_claude_codex_homes_and_restarts_systemd(
    tmp_path: Path, monkeypatch: object
) -> None:
    alt_claude = tmp_path / "custom-claude"
    alt_codex = tmp_path / "custom-codex"
    orca_codex = tmp_path / "Library/Application Support/orca/codex-accounts/work/home"
    for cfg_dir, fname, text in (
        (alt_claude, "settings.json", "{}\n"),
        (alt_codex, "config.toml", 'model = "gpt-5"\n'),
        (orca_codex, "config.toml", 'model = "gpt-5"\n'),
    ):
        cfg_dir.mkdir(parents=True, exist_ok=True)
        (cfg_dir / fname).write_text(text, encoding="utf-8")

    opts = edge_install.EdgeInstallOptions(
        home=tmp_path,
        endpoint="http://127.0.0.1:4320",
        proxy_enabled=True,
        proxy_listen="127.0.0.1:4319",
        runtime_binary="/usr/local/bin/node",
        activate_service=False,
    )
    edge_install.install_edge(
        opts,
        harnesses=("claude-code", "codex"),
        platform_name="darwin",
        env={"CLAUDE_CONFIG_DIR": str(alt_claude), "CODEX_HOME": str(alt_codex)},
    )
    assert "edge.mjs" in (alt_claude / "settings.json").read_text("utf-8")
    assert "http://127.0.0.1:4319" in (alt_claude / "settings.json").read_text("utf-8")
    assert "http://127.0.0.1:4319/v1/logs" in (alt_codex / "config.toml").read_text("utf-8")
    assert "http://127.0.0.1:4319/v1/logs" in (orca_codex / "config.toml").read_text("utf-8")

    called: list[list[str]] = []

    class _FakeCompleted:
        returncode = 0

    def _fake_run(cmd: list[str], **_kwargs: object) -> _FakeCompleted:
        called.append(list(cmd))
        return _FakeCompleted()

    monkeypatch.setattr(edge_install.subprocess, "run", _fake_run)  # type: ignore[attr-defined]
    state = edge_install._activate_service_unit(
        "linux",
        edge_install.EDGE_PROXY_PLIST_LABEL,
        "agent-introspection-edge-proxy",
        tmp_path / "unit.service",
    )
    assert state == "active"
    assert ["systemctl", "--user", "daemon-reload"] in called
    assert ["systemctl", "--user", "enable", "agent-introspection-edge-proxy.service"] in called
    assert ["systemctl", "--user", "restart", "agent-introspection-edge-proxy.service"] in called


def test_claude_proxy_install_rewrites_existing_signal_specific_otlp_endpoints(
    tmp_path: Path,
) -> None:
    claude_settings = tmp_path / ".claude/settings.json"
    claude_settings.parent.mkdir(parents=True, exist_ok=True)
    claude_settings.write_text(
        json.dumps({
            "env": {
                "OTEL_EXPORTER_OTLP_ENDPOINT": "http://old-collector:4318",
                "OTEL_EXPORTER_OTLP_LOGS_ENDPOINT": "http://old-collector:4318/v1/logs",
                "OTEL_EXPORTER_OTLP_TRACES_ENDPOINT": "http://old-collector:4318/v1/traces",
                "OTEL_EXPORTER_OTLP_METRICS_ENDPOINT": "http://old-collector:4318/v1/metrics",
                "CUSTOM_ENV": "keep-me",
            }
        }),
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
    edge_install.install_edge(opts, harnesses=("claude-code",), platform_name="darwin")
    env = json.loads(claude_settings.read_text("utf-8"))["env"]
    assert env["OTEL_EXPORTER_OTLP_ENDPOINT"] == "http://127.0.0.1:4319"
    assert env["OTEL_EXPORTER_OTLP_LOGS_ENDPOINT"] == "http://127.0.0.1:4319/v1/logs"
    assert env["OTEL_EXPORTER_OTLP_TRACES_ENDPOINT"] == "http://127.0.0.1:4319/v1/traces"
    assert env["OTEL_EXPORTER_OTLP_METRICS_ENDPOINT"] == "http://127.0.0.1:4319/v1/metrics"
    assert env["CUSTOM_ENV"] == "keep-me"


def test_install_edge_respects_xdg_config_home_and_propagates_config_path(
    tmp_path: Path,
) -> None:
    xdg_cfg = tmp_path / "xdg-cfg"
    opts = edge_install.EdgeInstallOptions(
        home=tmp_path,
        endpoint="http://127.0.0.1:4320",
        proxy_enabled=True,
        proxy_listen="127.0.0.1:4319",
        runtime_binary="/usr/local/bin/node",
        activate_service=False,
    )
    res = edge_install.install_edge(
        opts,
        harnesses=("claude-code", "agy", "omp"),
        platform_name="darwin",
        env={"XDG_CONFIG_HOME": str(xdg_cfg)},
    )
    expected_cfg = xdg_cfg / "agent-introspection/edge.toml"
    assert expected_cfg.is_file()
    assert res["config"]["path"] == str(expected_cfg)
    assert f"--config {expected_cfg}" in (tmp_path / ".claude/settings.json").read_text("utf-8")
    assert f"--config {expected_cfg}" in (
        tmp_path / ".gemini/config/plugins/agy-otel/hooks.json"
    ).read_text("utf-8")
    assert f"AGENT_INTROSPECTION_EDGE_CONFIG={expected_cfg}" in (tmp_path / ".omp/.env").read_text(
        "utf-8"
    )


def test_cli_edge_doctor_propagates_failed_exit_code(tmp_path: Path, monkeypatch: object) -> None:
    from agent_introspection.cli import edge as cli_edge

    cfg = config_file(tmp_path)
    monkeypatch.setattr(  # type: ignore[attr-defined]
        cli_edge,
        "_run_edge_cli",
        lambda _home, _argv: {"passed": False, "checks": [{"name": "endpoint", "status": "fail"}]},
    )
    code = main(["--config", str(cfg), "edge", "doctor", "--offline"])
    assert code != 0


def test_install_edge_preserves_custom_enterprise_edge_toml_settings(tmp_path: Path) -> None:
    edge_toml = tmp_path / edge_install.EDGE_CONFIG_REL_PATH
    edge_toml.parent.mkdir(parents=True, exist_ok=True)
    edge_toml.write_text(
        "[edge]\n"
        'endpoint = "https://old.corp:8447"\n'
        'mode = "ingest"\n'
        "prompt_export = false\n"
        'auth_token_env = "CORP_TELEMETRY_TOKEN"\n'
        'auth_token_command = "security find-generic-password -s telemetry -w"\n'
        'state_dir = "/var/tmp/custom-spool"\n'
        "spool_max_bytes = 104857600\n"
        "\n"
        "[edge.tls]\n"
        'ca_file = "/etc/ssl/corp-ca.pem"\n'
        "\n"
        "[edge.otlp_proxy]\n"
        "enabled = true\n"
        'listen = "127.0.0.1:4319"\n'
        'upstream = "https://old.corp:8447"\n'
        'producers = ["codex"]\n',
        encoding="utf-8",
    )
    opts = edge_install.EdgeInstallOptions(
        home=tmp_path,
        endpoint="https://new.corp:8447",
        mode="ingest",
        prompt_export=True,
        proxy_enabled=True,
        proxy_listen="127.0.0.1:4319",
        runtime_binary="/usr/local/bin/node",
        activate_service=False,
    )
    edge_install.install_edge(opts, harnesses=("claude-code",), platform_name="darwin", env={})
    updated = edge_toml.read_text("utf-8")
    assert 'endpoint = "https://new.corp:8447"' in updated
    assert "prompt_export = true" in updated
    assert 'auth_token_env = "CORP_TELEMETRY_TOKEN"' in updated
    assert 'auth_token_command = "security find-generic-password -s telemetry -w"' in updated
    assert 'state_dir = "/var/tmp/custom-spool"' in updated
    assert "spool_max_bytes = 104857600" in updated
    assert 'ca_file = "/etc/ssl/corp-ca.pem"' in updated
    assert 'producers = ["codex"]' in updated


def test_install_edge_installs_and_refreshes_omp_extension_without_proxy(tmp_path: Path) -> None:
    managed_activity = tmp_path / ".local/lib/agent-introspection/activity-hooks-v1/omp/activity.ts"
    managed_activity.parent.mkdir(parents=True, exist_ok=True)
    managed_activity.write_text("// legacy subprocess extension\n", encoding="utf-8")

    opts = edge_install.EdgeInstallOptions(
        home=tmp_path,
        endpoint="http://127.0.0.1:4320",
        mode="ingest",
        proxy_enabled=False,
        runtime_binary="/usr/local/bin/node",
        activate_service=False,
    )
    res = edge_install.install_edge(opts, harnesses=("omp",), platform_name="darwin", env={})
    assert res["harnesses"]["omp"]["files"][0]["action"] == "change"
    assert "emitOmpEventDirect" in managed_activity.read_text("utf-8")
    link = tmp_path / ".omp/plugins/node_modules/agent-introspection-activity"
    assert link.is_symlink()
    assert link.resolve() == managed_activity.parent.resolve()


def test_install_ingest_service_persists_auth_tokens_in_0600_file(tmp_path: Path) -> None:
    res = edge_install.install_ingest_bundle(
        tmp_path,
        options=edge_install.IngestInstallOptions(
            home=tmp_path,
            install_service=True,
            activate_service=False,
            runtime_binary="/usr/local/bin/node",
            platform_name="darwin",
            env={"INTROSPECTION_INGEST_AUTH_TOKENS": "tok-alpha, tok-beta"},
        ),
    )
    token_file = tmp_path / ".config/agent-introspection/ingest-auth-tokens"
    assert token_file.is_file()
    assert (token_file.stat().st_mode & 0o777) == 0o600
    assert token_file.read_text("utf-8").splitlines() == ["tok-alpha", "tok-beta"]
    plist = tmp_path / "Library/LaunchAgents/dev.agent-introspection.ingest.plist"
    plist_text = plist.read_text("utf-8")
    assert "--auth-token-file" in plist_text
    assert str(token_file) in plist_text
    assert res["auth_token_file"]["path"] == str(token_file)

    reinstall = edge_install.install_ingest_bundle(
        tmp_path,
        options=edge_install.IngestInstallOptions(
            home=tmp_path,
            install_service=True,
            activate_service=False,
            runtime_binary="/usr/local/bin/node",
            platform_name="darwin",
            env={},
        ),
    )
    reinstalled_plist = plist.read_text("utf-8")
    assert "--auth-token-file" in reinstalled_plist
    assert str(token_file) in reinstalled_plist
    assert reinstall["auth_token_file"]["action"] == "keep"
    assert token_file.read_text("utf-8").splitlines() == ["tok-alpha", "tok-beta"]

    disabled = edge_install.install_ingest_bundle(
        tmp_path,
        options=edge_install.IngestInstallOptions(
            home=tmp_path,
            install_service=True,
            activate_service=False,
            runtime_binary="/usr/local/bin/node",
            platform_name="darwin",
            disable_auth=True,
            env={},
        ),
    )
    assert "--auth-token-file" not in plist.read_text("utf-8")
    assert "auth_token_file" not in disabled


def test_wire_claude_proxy_endpoint_switches_grpc_protocols_to_http_protobuf(
    tmp_path: Path,
) -> None:
    settings = tmp_path / ".claude/settings.json"
    settings.parent.mkdir(parents=True, exist_ok=True)
    settings.write_text(
        json.dumps({
            "env": {
                "OTEL_EXPORTER_OTLP_ENDPOINT": "http://127.0.0.1:4317",
                "OTEL_EXPORTER_OTLP_PROTOCOL": "grpc",
                "OTEL_EXPORTER_OTLP_LOGS_ENDPOINT": "http://127.0.0.1:4317",
                "OTEL_EXPORTER_OTLP_LOGS_PROTOCOL": "grpc",
                "OTEL_EXPORTER_OTLP_METRICS_PROTOCOL": "grpc",
            }
        }),
        encoding="utf-8",
    )
    edge_install.wire_claude_proxy_endpoint(settings, "127.0.0.1:4319")
    updated = json.loads(settings.read_text("utf-8"))["env"]
    assert updated["OTEL_EXPORTER_OTLP_ENDPOINT"] == "http://127.0.0.1:4319"
    assert updated["OTEL_EXPORTER_OTLP_PROTOCOL"] == "http/protobuf"
    assert updated["OTEL_EXPORTER_OTLP_LOGS_ENDPOINT"] == "http://127.0.0.1:4319/v1/logs"
    assert updated["OTEL_EXPORTER_OTLP_LOGS_PROTOCOL"] == "http/protobuf"
    assert updated["OTEL_EXPORTER_OTLP_METRICS_PROTOCOL"] == "http/protobuf"
    assert "OTEL_EXPORTER_OTLP_TRACES_PROTOCOL" not in updated
