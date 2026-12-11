"""CLI subcommands for `edge` (edge.mjs) and `ingest` (Central Ingest Service)."""

from __future__ import annotations

import argparse
import json
import subprocess
from pathlib import Path
from typing import Any

from agent_introspection import edge_install
from agent_introspection.cli.common import app_config


def add_edge_parser(commands: Any) -> None:
    edge_cmd = commands.add_parser("edge", help="install and inspect the zero-dep edge.mjs layer")
    sub = edge_cmd.add_subparsers(dest="edge_command", required=True)

    inst = sub.add_parser("install", help="install edge.mjs, edge.toml, and harness hook wiring")
    inst.add_argument("--endpoint", default=None, help="Central Ingest or SigNoz base URL")
    inst.add_argument(
        "--mode",
        choices=("ingest", "direct_otlp"),
        default=None,
        help="delivery mode (defaults to direct_otlp for :4318 collectors, ingest otherwise)",
    )
    inst.add_argument("--prompt-export", action="store_true")
    inst.add_argument("--proxy", action="store_true", help="enable opt-in loopback OTLP scrubber")
    inst.add_argument("--proxy-listen", default=edge_install.DEFAULT_PROXY_LISTEN)
    inst.add_argument("--proxy-upstream", default="")
    inst.add_argument(
        "--harness",
        action="append",
        dest="harnesses",
        help="harness to wire (repeatable: claude-code, agy)",
    )
    inst.add_argument("--dry-run", action="store_true")

    doc = sub.add_parser("doctor", help="run edge.mjs self-diagnostics")
    doc.add_argument("--offline", action="store_true")

    fl = sub.add_parser("flush", help="flush the local edge spool")
    fl.add_argument("--heartbeat", action="store_true")


def add_ingest_parser(commands: Any) -> None:
    ing = commands.add_parser("ingest", help="manage the Central Ingest Service")
    sub = ing.add_subparsers(dest="ingest_command", required=True)

    inst = sub.add_parser(
        "install", help="install ingest.mjs bundle for the Central Ingest Service"
    )
    inst.add_argument("--dry-run", action="store_true")
    inst.add_argument("--service", action="store_true", help="install LaunchAgent/systemd unit")
    inst.add_argument("--listen", default=edge_install.DEFAULT_INGEST_LISTEN)
    inst.add_argument("--upstream", default=edge_install.DEFAULT_SIGNOZ_UPSTREAM)
    inst.add_argument("--auth-token-file", type=Path, default=None)
    inst.add_argument(
        "--disable-auth",
        action="store_true",
        help="explicitly omit --auth-token-file even when a managed token file exists",
    )

    serve = sub.add_parser("serve", help="run the Central Ingest Service in the foreground")
    serve.add_argument("--listen", default=edge_install.DEFAULT_INGEST_LISTEN)
    serve.add_argument("--upstream", default=edge_install.DEFAULT_SIGNOZ_UPSTREAM)
    serve.add_argument("--no-prompt-export", action="store_true")
    serve.add_argument("--no-canonical-v1", action="store_true")


def _run_edge_cli(home: Path, argv: list[str]) -> dict[str, Any]:
    runtime = edge_install.resolve_js_runtime()
    edge_path = home / edge_install.EDGE_REL_PATH
    if not edge_path.is_file():
        raise ValueError(
            f"{edge_path} is not installed; run `agent-introspection edge install` first"
        )
    completed = subprocess.run(
        [runtime, str(edge_path), *argv],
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
    default_ingest = f"http://{edge_install.DEFAULT_INGEST_LISTEN}"
    if args_mode is not None:
        fallback = default_ingest if args_mode == "ingest" else edge_install.DEFAULT_SIGNOZ_UPSTREAM
        return args_endpoint or collector_endpoint or fallback, args_mode
    endpoint = args_endpoint or collector_endpoint or default_ingest
    mode = "direct_otlp" if _looks_like_direct_otlp_endpoint(endpoint) else "ingest"
    return endpoint, mode


def edge_command(args: argparse.Namespace) -> dict[str, Any]:
    home = Path.home()
    if args.edge_command == "install":
        app_cfg = app_config(args)
        endpoint, mode = _resolve_install_endpoint_and_mode(
            args.endpoint,
            args.mode,
            app_cfg.collector_endpoint,
        )
        harnesses = tuple(args.harnesses) if args.harnesses else ("claude-code", "agy")
        opts = edge_install.EdgeInstallOptions(
            home=home,
            endpoint=endpoint,
            mode=mode,
            prompt_export=bool(args.prompt_export),
            proxy_enabled=bool(args.proxy),
            proxy_listen=args.proxy_listen,
            proxy_upstream=args.proxy_upstream,
            dry_run=bool(args.dry_run),
        )
        return edge_install.install_edge(opts, harnesses=harnesses)
    if args.edge_command == "doctor":
        cli_args = ["doctor"]
        if args.offline:
            cli_args.append("--offline")
        return _run_edge_cli(home, cli_args)
    if args.edge_command == "flush":
        cli_args = ["flush"]
        if args.heartbeat:
            cli_args.append("--heartbeat")
        return _run_edge_cli(home, cli_args)
    raise ValueError(f"unsupported edge subcommand: {args.edge_command}")


def ingest_command(args: argparse.Namespace) -> dict[str, Any]:
    home = Path.home()
    if args.ingest_command == "install":
        return edge_install.install_ingest_bundle(
            home,
            options=edge_install.IngestInstallOptions(
                home=home,
                dry_run=bool(args.dry_run),
                install_service=bool(args.service),
                listen=args.listen,
                upstream=args.upstream,
                auth_token_file=args.auth_token_file,
                disable_auth=bool(args.disable_auth),
            ),
        )
    if args.ingest_command == "serve":
        runtime = edge_install.resolve_js_runtime()
        ingest_path = home / edge_install.INGEST_REL_PATH
        if not ingest_path.is_file():
            edge_install.install_ingest_bundle(home)
        cmd = [
            runtime,
            str(ingest_path),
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
    raise ValueError(f"unsupported ingest subcommand: {args.ingest_command}")
