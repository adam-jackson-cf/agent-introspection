"""CLI subcommands for `relay` (`relay.mjs`) and `gateway` (`gateway.mjs`)."""

from __future__ import annotations

import argparse
import json
import subprocess
from pathlib import Path
from typing import Any

from agent_introspection.cli.context import app_config
from agent_introspection.host import telemetry_install


def add_relay_parser(commands: Any) -> None:
    relay_cmd = commands.add_parser(
        "relay", help="install and inspect the zero-dep host telemetry relay (`relay.mjs`)"
    )
    sub = relay_cmd.add_subparsers(dest="relay_command", required=True)

    inst = sub.add_parser("install", help="install relay.mjs, relay.toml, and harness hook wiring")
    inst.add_argument("--endpoint", default=None, help="Telemetry Gateway or SigNoz base URL")
    inst.add_argument(
        "--mode",
        choices=("gateway", "direct_otlp"),
        default=None,
        help="delivery mode (defaults to direct_otlp for :4318 collectors, gateway otherwise)",
    )
    inst.add_argument("--prompt-export", action="store_true")
    inst.add_argument("--proxy", action="store_true", help="enable opt-in loopback OTLP scrubber")
    inst.add_argument("--proxy-listen", default=telemetry_install.DEFAULT_PROXY_LISTEN)
    inst.add_argument("--proxy-upstream", default="")
    inst.add_argument(
        "--harness",
        action="append",
        dest="harnesses",
        help="harness to wire (repeatable: claude-code, agy, omp)",
    )
    inst.add_argument("--dry-run", action="store_true")

    doc = sub.add_parser("doctor", help="run relay.mjs self-diagnostics")
    doc.add_argument("--offline", action="store_true")

    fl = sub.add_parser("flush", help="flush the local relay spool")
    fl.add_argument("--heartbeat", action="store_true")

    sub.add_parser("status", help="report pending and rejected relay spool counts (read-only)")


def add_gateway_parser(commands: Any) -> None:
    gw = commands.add_parser("gateway", help="manage the central Telemetry Gateway service")
    sub = gw.add_subparsers(dest="gateway_command", required=True)

    inst = sub.add_parser(
        "install", help="install gateway.mjs bundle for the Telemetry Gateway service"
    )
    inst.add_argument("--dry-run", action="store_true")
    inst.add_argument("--service", action="store_true", help="install LaunchAgent/systemd unit")
    inst.add_argument("--listen", default=telemetry_install.DEFAULT_GATEWAY_LISTEN)
    inst.add_argument("--upstream", default=telemetry_install.DEFAULT_SIGNOZ_UPSTREAM)
    inst.add_argument("--auth-token-file", type=Path, default=None)
    inst.add_argument(
        "--disable-auth",
        action="store_true",
        help="explicitly omit --auth-token-file even when a managed token file exists",
    )

    serve = sub.add_parser("serve", help="run the Telemetry Gateway service in the foreground")
    serve.add_argument("--listen", default=telemetry_install.DEFAULT_GATEWAY_LISTEN)
    serve.add_argument("--upstream", default=telemetry_install.DEFAULT_SIGNOZ_UPSTREAM)
    serve.add_argument("--no-prompt-export", action="store_true")
    serve.add_argument("--no-canonical-v1", action="store_true")


def _run_relay_cli(home: Path, argv: list[str]) -> dict[str, Any]:
    runtime = telemetry_install.resolve_js_runtime()
    relay_path = home / telemetry_install.RELAY_REL_PATH
    if not relay_path.is_file():
        raise ValueError(
            f"{relay_path} is not installed; run `agent-introspection relay install` first"
        )
    completed = subprocess.run(
        [runtime, str(relay_path), *argv],
        capture_output=True,
        text=True,
        timeout=30,
        check=False,
    )
    output = completed.stdout.strip()
    if output:
        try:
            parsed = json.loads(output)
            if isinstance(parsed, dict):
                if completed.returncode != 0 and "passed" not in parsed:
                    parsed["passed"] = False
                return parsed
        except ValueError:
            pass
    return {
        "passed": completed.returncode == 0,
        "returncode": completed.returncode,
        "stdout": output,
        "stderr": completed.stderr.strip(),
    }


def _looks_like_direct_otlp_endpoint(endpoint: str) -> bool:
    cleaned = endpoint.strip().rstrip("/").lower()
    if cleaned.endswith(("/v1/logs", "/v1/traces", "/v1/metrics")):
        return True
    return ":4318" in cleaned


def _resolve_install_endpoint_and_mode(
    args_endpoint: str | None,
    args_mode: str | None,
    collector_endpoint: str | None,
) -> tuple[str, str]:
    default_gateway = f"http://{telemetry_install.DEFAULT_GATEWAY_LISTEN}"
    if args_mode is not None:
        fallback = (
            default_gateway if args_mode == "gateway" else telemetry_install.DEFAULT_SIGNOZ_UPSTREAM
        )
        return args_endpoint or collector_endpoint or fallback, args_mode
    endpoint = args_endpoint or collector_endpoint or default_gateway
    mode = "direct_otlp" if _looks_like_direct_otlp_endpoint(endpoint) else "gateway"
    return endpoint, mode


def relay_command(args: argparse.Namespace) -> dict[str, Any]:
    home = Path.home()
    if args.relay_command == "install":
        app_cfg = app_config(args)
        endpoint, mode = _resolve_install_endpoint_and_mode(
            args.endpoint,
            args.mode,
            app_cfg.collector_endpoint,
        )
        harnesses = tuple(args.harnesses) if args.harnesses else ("claude-code", "agy")
        opts = telemetry_install.RelayInstallOptions(
            home=home,
            endpoint=endpoint,
            mode=mode,
            prompt_export=bool(args.prompt_export),
            proxy_enabled=bool(args.proxy),
            proxy_listen=args.proxy_listen,
            proxy_upstream=args.proxy_upstream,
            dry_run=bool(args.dry_run),
        )
        return telemetry_install.install_relay(opts, harnesses=harnesses)
    if args.relay_command == "doctor":
        cli_args = ["doctor"]
        if args.offline:
            cli_args.append("--offline")
        return _run_relay_cli(home, cli_args)
    if args.relay_command == "flush":
        cli_args = ["flush"]
        if args.heartbeat:
            cli_args.append("--heartbeat")
        return _run_relay_cli(home, cli_args)
    if args.relay_command == "status":
        return telemetry_install.relay_spool_summary()
    raise ValueError(f"unsupported relay subcommand: {args.relay_command}")


def gateway_command(args: argparse.Namespace) -> dict[str, Any]:
    home = Path.home()
    if args.gateway_command == "install":
        return telemetry_install.install_gateway_bundle(
            home,
            options=telemetry_install.GatewayInstallOptions(
                home=home,
                dry_run=bool(args.dry_run),
                install_service=bool(args.service),
                listen=args.listen,
                upstream=args.upstream,
                auth_token_file=args.auth_token_file,
                disable_auth=bool(args.disable_auth),
            ),
        )
    if args.gateway_command == "serve":
        runtime = telemetry_install.resolve_js_runtime()
        gateway_path = home / telemetry_install.GATEWAY_REL_PATH
        if not gateway_path.is_file():
            telemetry_install.install_gateway_bundle(home)
        cmd = [
            runtime,
            str(gateway_path),
            "--listen",
            args.listen,
            "--upstream",
            args.upstream,
        ]
        if args.no_prompt_export:
            cmd.append("--no-prompt-export")
        if args.no_canonical_v1:
            cmd.append("--no-canonical-v1")
        completed = subprocess.run(cmd, check=False)
        return {
            "returncode": completed.returncode,
            "config_path": str(args.config or ""),
        }
    raise ValueError(f"unsupported gateway subcommand: {args.gateway_command}")
