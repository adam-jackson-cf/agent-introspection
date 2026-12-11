"""Installer, config generator, and service templates for `edge.mjs` and `introspection-ingest`."""

from __future__ import annotations

import hashlib
import json
import shlex
import shutil
from collections.abc import Callable, Mapping, Sequence
from dataclasses import dataclass
from importlib.resources import files
from pathlib import Path
from typing import Any, Final

from agent_introspection import config_writers
from agent_introspection.doctor_harness import (
    AGY_OTEL_HOOK_EVENTS,
    AGY_OTEL_PLUGIN_DIR,
    AGY_OTEL_SETTINGS,
    CLAUDE_HOOK_EVENTS,
    SHIM,
)

EDGE_REL_PATH: Final = Path(".local/lib/agent-introspection/edge.mjs")
INGEST_REL_PATH: Final = Path(".local/lib/agent-introspection/ingest.mjs")
EDGE_CONFIG_REL_PATH: Final = Path(".config/agent-introspection/edge.toml")
EDGE_PROXY_PLIST_LABEL: Final = "dev.agent-introspection.edge-proxy"
INGEST_PLIST_LABEL: Final = "dev.agent-introspection.ingest"
DEFAULT_PROXY_LISTEN: Final = "127.0.0.1:4319"
DEFAULT_INGEST_LISTEN: Final = "127.0.0.1:4320"
DEFAULT_SIGNOZ_UPSTREAM: Final = "http://127.0.0.1:4318"
HOOK_TIMEOUT_SECONDS: Final = 10

type Locator = Callable[[str], str | None]


@dataclass(frozen=True, slots=True)
class EdgeInstallOptions:
    home: Path
    endpoint: str
    mode: str = "ingest"
    prompt_export: bool = False
    proxy_enabled: bool = False
    proxy_listen: str = DEFAULT_PROXY_LISTEN
    proxy_upstream: str = ""
    dry_run: bool = False
    runtime_binary: str | None = None


def packaged_bundle(name: str) -> str:
    return files("agent_introspection").joinpath("hook_runtime", name).read_text("utf-8")


def resolve_js_runtime(locate: Locator = shutil.which) -> str:
    """Find Node 18+ or Bun for executing `edge.mjs` / `ingest.mjs`."""
    for candidate in ("node", "bun"):
        found = locate(candidate)
        if found:
            return found
    for fallback in ("/opt/homebrew/bin/node", "/opt/homebrew/bin/bun", "/usr/local/bin/node"):
        if Path(fallback).is_file():
            return fallback
    raise ValueError("neither `node` (>=18) nor `bun` was found on PATH")


def render_edge_toml(options: EdgeInstallOptions) -> str:
    upstream = (options.proxy_upstream or options.endpoint).rstrip("/")
    endpoint = options.endpoint.rstrip("/")
    lines = [
        "[edge]",
        f'endpoint = "{endpoint}"',
        f'mode = "{options.mode}"',
        f"prompt_export = {'true' if options.prompt_export else 'false'}",
        "",
        "[edge.otlp_proxy]",
        f"enabled = {'true' if options.proxy_enabled else 'false'}",
        f'listen = "{options.proxy_listen}"',
        f'upstream = "{upstream}"',
        'producers = ["codex", "claude-code", "oh-my-pi"]',
        f"prompt_export = {'true' if options.prompt_export else 'false'}",
        "fail_closed = true",
        "",
    ]
    return "\n".join(lines)


def edge_claude_command(runtime: str, edge_path: Path, event: str) -> str:
    return f"{shlex.quote(runtime)} {shlex.quote(str(edge_path))} hook claude-code {event}"


def edge_agy_command(runtime: str, edge_path: Path, event: str) -> str:
    return f"{shlex.quote(runtime)} {shlex.quote(str(edge_path))} hook agy {event}"


def edge_agy_statusline_command(runtime: str, edge_path: Path) -> str:
    return f"{shlex.quote(runtime)} {shlex.quote(str(edge_path))} statusline agy"


def is_managed_claude_entry(entry: object) -> bool:
    if not isinstance(entry, Mapping) or not isinstance(entry.get("hooks"), list):
        return False
    commands = [hook.get("command") for hook in entry["hooks"] if isinstance(hook, Mapping)]
    return bool(commands) and all(
        isinstance(text, str)
        and (
            (f"/{SHIM}" in text and " claude-code " in text)
            or ("edge.mjs" in text and " hook claude-code " in text)
        )
        for text in commands
    )


def _write_managed_file(target: Path, content: str, mode: int, *, dry_run: bool) -> dict[str, Any]:
    current = target.read_text("utf-8") if target.is_file() else None
    stale_mode = target.is_file() and (target.stat().st_mode & 0o777) != mode
    if current == content and not stale_mode:
        return {"path": str(target), "action": "unchanged", "backup": None}
    action = "add" if current is None else "change"
    backup: Path | None = None
    if not dry_run:
        target.parent.mkdir(parents=True, exist_ok=True)
        backup = config_writers.backup(target) if current is not None else None
        config_writers.atomic_write(target, content, mode)
    return {
        "path": str(target),
        "action": action,
        "backup": str(backup) if backup else None,
        "sha256": hashlib.sha256(content.encode("utf-8")).hexdigest()[:16],
    }


def install_edge_bundle(options: EdgeInstallOptions) -> dict[str, Any]:
    target = options.home / EDGE_REL_PATH
    content = packaged_bundle("edge.mjs")
    return _write_managed_file(target, content, 0o755, dry_run=options.dry_run)


def install_ingest_bundle(home: Path, *, dry_run: bool = False) -> dict[str, Any]:
    target = home / INGEST_REL_PATH
    content = packaged_bundle("ingest.mjs")
    return _write_managed_file(target, content, 0o755, dry_run=dry_run)


def write_edge_config(options: EdgeInstallOptions) -> dict[str, Any]:
    target = options.home / EDGE_CONFIG_REL_PATH
    content = render_edge_toml(options)
    return _write_managed_file(target, content, 0o600, dry_run=options.dry_run)


def wire_claude_edge_hooks(
    settings_path: Path,
    runtime: str,
    edge_path: Path,
    *,
    dry_run: bool = False,
) -> dict[str, Any]:
    before = settings_path.read_text("utf-8") if settings_path.is_file() else None
    settings: dict[str, Any] = json.loads(before) if before and before.strip() else {}
    hooks_table = settings.setdefault("hooks", {})
    if not isinstance(hooks_table, dict):
        raise ValueError("settings.hooks must be an object")

    for event in list(hooks_table):
        entries = hooks_table[event]
        if isinstance(entries, list):
            kept = [entry for entry in entries if not is_managed_claude_entry(entry)]
            if kept:
                hooks_table[event] = kept
            else:
                del hooks_table[event]

    for event, matcher in CLAUDE_HOOK_EVENTS.items():
        entry: dict[str, Any] = {
            "hooks": [
                {
                    "type": "command",
                    "command": edge_claude_command(runtime, edge_path, event),
                    "timeout": HOOK_TIMEOUT_SECONDS,
                }
            ]
        }
        if matcher is not None:
            entry = {"matcher": matcher, **entry}
        hooks_table.setdefault(event, []).append(entry)

    after = config_writers.render_json(settings, before or "")
    if after == (before or ""):
        return {"path": str(settings_path), "action": "unchanged", "backup": None}
    backup: Path | None = None
    if not dry_run:
        mode = (
            settings_path.stat().st_mode & 0o777
            if before is not None
            else config_writers.NEW_FILE_MODE
        )
        backup = config_writers.backup(settings_path) if before is not None else None
        config_writers.atomic_write(settings_path, after, mode)
    return {
        "path": str(settings_path),
        "action": "add" if before is None else "change",
        "backup": str(backup) if backup else None,
    }


def wire_agy_edge_hooks(
    home: Path,
    runtime: str,
    edge_path: Path,
    *,
    with_statusline: bool = True,
    dry_run: bool = False,
) -> list[dict[str, Any]]:
    plugin_dir = home / AGY_OTEL_PLUGIN_DIR
    plugin_json = json.dumps({"name": "agy-otel"}, indent=2) + "\n"

    def cmd(event: str) -> dict[str, Any]:
        return {
            "type": "command",
            "command": edge_agy_command(runtime, edge_path, event),
            "timeout": HOOK_TIMEOUT_SECONDS,
        }

    hooks_doc: dict[str, Any] = {
        "agy-otel": {
            event: (
                [{"matcher": "*", "hooks": [cmd(event)]}]
                if event in ("PreToolUse", "PostToolUse")
                else [cmd(event)]
            )
            for event in AGY_OTEL_HOOK_EVENTS
        }
    }
    results = [
        _write_managed_file(plugin_dir / "plugin.json", plugin_json, 0o644, dry_run=dry_run),
        _write_managed_file(
            plugin_dir / "hooks.json",
            json.dumps(hooks_doc, indent=2) + "\n",
            0o644,
            dry_run=dry_run,
        ),
    ]
    if with_statusline:
        settings_path = home / AGY_OTEL_SETTINGS
        before = settings_path.read_text("utf-8") if settings_path.is_file() else None
        doc: dict[str, Any] = json.loads(before) if before and before.strip() else {}
        doc["statusLine"] = {
            "type": "command",
            "command": edge_agy_statusline_command(runtime, edge_path),
            "stack_with_default": True,
        }
        after = json.dumps(doc, indent=2) + "\n"
        results.append(_write_managed_file(settings_path, after, 0o600, dry_run=dry_run))
    return results


def render_launchd_plist(
    label: str,
    program_args: Sequence[str],
    log_dir: Path,
    env: Mapping[str, str] | None = None,
) -> str:
    args_xml = "\n".join(f"        <string>{arg}</string>" for arg in program_args)
    env_block = ""
    if env:
        pairs = "\n".join(
            f"        <key>{k}</key>\n        <string>{v}</string>" for k, v in sorted(env.items())
        )
        env_block = f"    <key>EnvironmentVariables</key>\n    <dict>\n{pairs}\n    </dict>\n"
    return (
        '<?xml version="1.0" encoding="UTF-8"?>\n'
        '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" '
        '"http://www.apple.com/DTDs/PropertyList-1.0.dtd">\n'
        '<plist version="1.0">\n'
        "<dict>\n"
        f"    <key>Label</key>\n    <string>{label}</string>\n"
        f"{env_block}"
        f"    <key>ProgramArguments</key>\n    <array>\n{args_xml}\n    </array>\n"
        "    <key>RunAtLoad</key>\n    <true/>\n"
        "    <key>KeepAlive</key>\n    <true/>\n"
        "    <key>ThrottleInterval</key>\n    <integer>5</integer>\n"
        f"    <key>StandardOutPath</key>\n    <string>{log_dir / f'{label}.out.log'}</string>\n"
        f"    <key>StandardErrorPath</key>\n    <string>{log_dir / f'{label}.err.log'}</string>\n"
        "</dict>\n"
        "</plist>\n"
    )


def render_systemd_unit(
    description: str,
    exec_start: Sequence[str],
    env: Mapping[str, str] | None = None,
) -> str:
    cmd = " ".join(shlex.quote(part) for part in exec_start)
    env_lines = [f'Environment="{k}={v}"' for k, v in sorted((env or {}).items())]
    lines = [
        "[Unit]",
        f"Description={description}",
        "After=network-online.target",
        "",
        "[Service]",
        "Type=simple",
        *env_lines,
        f"ExecStart={cmd}",
        "Restart=on-failure",
        "RestartSec=3",
        "",
        "[Install]",
        "WantedBy=default.target",
        "",
    ]
    return "\n".join(lines)


def install_edge(
    options: EdgeInstallOptions,
    *,
    harnesses: Sequence[str] = ("claude-code", "agy"),
    locate: Locator = shutil.which,
) -> dict[str, Any]:
    runtime = options.runtime_binary or resolve_js_runtime(locate)
    edge_path = options.home / EDGE_REL_PATH
    bundle_res = install_edge_bundle(options)
    config_res = write_edge_config(options)
    harness_results: dict[str, Any] = {}

    if "claude-code" in harnesses:
        claude_settings = options.home / ".claude/settings.json"
        harness_results["claude-code"] = wire_claude_edge_hooks(
            claude_settings, runtime, edge_path, dry_run=options.dry_run
        )
    if "agy" in harnesses or "antigravity-cli" in harnesses:
        harness_results["agy"] = wire_agy_edge_hooks(
            options.home, runtime, edge_path, dry_run=options.dry_run
        )

    return {
        "dry_run": options.dry_run,
        "runtime": runtime,
        "edge_path": str(edge_path),
        "bundle": bundle_res,
        "config": config_res,
        "harnesses": harness_results,
    }
