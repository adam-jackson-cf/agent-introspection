"""Installer, config generator, and service templates for `edge.mjs` and `introspection-ingest`."""

from __future__ import annotations

import hashlib
import json
import os
import shlex
import shutil
import subprocess
import sys
import tomllib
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
    MANAGED_RUNTIME,
    OMP_PLUGIN_LINK,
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
class ServiceUnitSpec:
    home: Path
    label: str
    unit_name: str
    description: str
    program_args: tuple[str, ...]
    platform_name: str | None = None
    dry_run: bool = False
    activate: bool = True


@dataclass(frozen=True, slots=True)
class IngestInstallOptions:
    home: Path
    dry_run: bool = False
    install_service: bool = False
    listen: str = DEFAULT_INGEST_LISTEN
    upstream: str = DEFAULT_SIGNOZ_UPSTREAM
    activate_service: bool = True
    runtime_binary: str | None = None
    platform_name: str | None = None
    auth_token_file: Path | None = None
    disable_auth: bool = False
    env: Mapping[str, str] | None = None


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
    activate_service: bool = True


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


def resolve_edge_config_path(
    home: Path,
    env: Mapping[str, str] | None = None,
) -> Path:
    """Resolve `edge.toml` consistently with `edge/src/config.ts`."""
    if env is None and home.resolve() != Path.home().resolve():
        return home / EDGE_CONFIG_REL_PATH
    environ = env if env is not None else os.environ
    explicit = environ.get("AGENT_INTROSPECTION_EDGE_CONFIG", "").strip()
    if explicit:
        return Path(explicit).expanduser()
    xdg_config = environ.get("XDG_CONFIG_HOME", "").strip()
    if xdg_config:
        return Path(xdg_config).expanduser() / "agent-introspection/edge.toml"
    return home / EDGE_CONFIG_REL_PATH


def _config_flag(config_path: Path | None) -> str:
    if config_path is None:
        return ""
    return f" --config {shlex.quote(str(config_path))}"


def edge_claude_command(
    runtime: str,
    edge_path: Path,
    event: str,
    *,
    config_path: Path | None = None,
) -> str:
    return (
        f"{shlex.quote(runtime)} {shlex.quote(str(edge_path))} "
        f"hook claude-code {event}{_config_flag(config_path)}"
    )


def edge_agy_command(
    runtime: str,
    edge_path: Path,
    event: str,
    *,
    config_path: Path | None = None,
) -> str:
    return (
        f"{shlex.quote(runtime)} {shlex.quote(str(edge_path))} "
        f"hook agy {event}{_config_flag(config_path)}"
    )


def edge_agy_statusline_command(
    runtime: str,
    edge_path: Path,
    *,
    config_path: Path | None = None,
) -> str:
    return (
        f"{shlex.quote(runtime)} {shlex.quote(str(edge_path))} "
        f"statusline agy{_config_flag(config_path)}"
    )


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


def _resolve_ingest_auth_token_file(
    opts: IngestInstallOptions,
) -> tuple[Path | None, dict[str, Any] | None]:
    if opts.disable_auth:
        return None, None
    if opts.auth_token_file is not None:
        return opts.auth_token_file, None
    environ = (
        opts.env
        if opts.env is not None
        else (os.environ if opts.home.resolve() == Path.home().resolve() else {})
    )
    explicit_file = environ.get("INTROSPECTION_INGEST_AUTH_TOKEN_FILE", "").strip()
    if explicit_file:
        return Path(explicit_file).expanduser(), None
    token_path = resolve_edge_config_path(opts.home, env=opts.env).parent / "ingest-auth-tokens"
    raw_tokens = environ.get("INTROSPECTION_INGEST_AUTH_TOKENS", "").strip()
    if raw_tokens:
        tokens = [t.strip() for t in raw_tokens.replace("\n", ",").split(",") if t.strip()]
        if not tokens:
            raise ValueError("INTROSPECTION_INGEST_AUTH_TOKENS did not contain any valid tokens")
        file_res = _write_managed_file(
            token_path, "\n".join(tokens) + "\n", 0o600, dry_run=opts.dry_run
        )
        return token_path, file_res
    if token_path.is_file() and token_path.read_text("utf-8").strip():
        return token_path, {"path": str(token_path), "action": "keep", "backup": None}
    return None, None


def install_ingest_bundle(
    home: Path,
    *,
    dry_run: bool = False,
    options: IngestInstallOptions | None = None,
    locate: Locator = shutil.which,
) -> dict[str, Any]:
    opts = options or IngestInstallOptions(home=home, dry_run=dry_run)
    target = opts.home / INGEST_REL_PATH
    content = packaged_bundle("ingest.mjs")
    bundle_res = _write_managed_file(target, content, 0o755, dry_run=opts.dry_run)
    if not opts.install_service:
        return bundle_res
    runtime = opts.runtime_binary or resolve_js_runtime(locate)
    token_file, token_res = _resolve_ingest_auth_token_file(opts)
    program_args: list[str] = [
        runtime,
        str(target),
        "--listen",
        opts.listen,
        "--upstream",
        opts.upstream,
    ]
    if token_file is not None:
        program_args.extend(["--auth-token-file", str(token_file)])
    service = install_service_unit(
        ServiceUnitSpec(
            home=opts.home,
            label=INGEST_PLIST_LABEL,
            unit_name="agent-introspection-ingest",
            description="Agent Introspection Central Ingest Service",
            program_args=tuple(program_args),
            platform_name=opts.platform_name,
            dry_run=opts.dry_run,
            activate=opts.activate_service,
        )
    )
    result: dict[str, Any] = {**bundle_res, "service": service}
    if token_res is not None:
        result["auth_token_file"] = token_res
    return result


def _toml_scalar(value: Any) -> str:
    if isinstance(value, bool):
        return "true" if value else "false"
    if isinstance(value, (int, float)):
        return str(value)
    if isinstance(value, list):
        return "[" + ", ".join(_toml_scalar(v) for v in value) + "]"
    return json.dumps(str(value))


def _render_toml_table(prefix: str, table: Mapping[str, Any], out: list[str]) -> None:
    scalars = [(k, v) for k, v in table.items() if not isinstance(v, Mapping)]
    subtables = [(k, v) for k, v in table.items() if isinstance(v, Mapping)]
    if prefix and (scalars or not subtables):
        out.append(f"[{prefix}]")
    for k, v in scalars:
        out.append(f"{k} = {_toml_scalar(v)}")
    if scalars and subtables:
        out.append("")
    for idx, (k, sub) in enumerate(subtables):
        sub_prefix = f"{prefix}.{k}" if prefix else k
        _render_toml_table(sub_prefix, sub, out)
        if idx + 1 < len(subtables):
            out.append("")


def _merge_edge_toml(before: str, options: EdgeInstallOptions) -> str:
    doc: dict[str, Any] = tomllib.loads(before) if before.strip() else {}
    edge = doc.setdefault("edge", {})
    if not isinstance(edge, dict):
        edge = {}
        doc["edge"] = edge
    upstream = (options.proxy_upstream or options.endpoint).rstrip("/")
    edge["endpoint"] = options.endpoint.rstrip("/")
    edge["mode"] = options.mode
    edge["prompt_export"] = options.prompt_export

    proxy = edge.setdefault("otlp_proxy", {})
    if not isinstance(proxy, dict):
        proxy = {}
        edge["otlp_proxy"] = proxy
    proxy["enabled"] = options.proxy_enabled
    proxy["listen"] = options.proxy_listen
    proxy["upstream"] = upstream
    proxy.setdefault("producers", ["codex", "claude-code", "oh-my-pi"])
    proxy["prompt_export"] = options.prompt_export
    proxy["fail_closed"] = True

    lines: list[str] = []
    _render_toml_table("", doc, lines)
    return "\n".join(lines).rstrip() + "\n"


def write_edge_config(
    options: EdgeInstallOptions,
    *,
    config_path: Path | None = None,
) -> dict[str, Any]:
    target = config_path or (options.home / EDGE_CONFIG_REL_PATH)
    if not target.is_file():
        return _write_managed_file(
            target, render_edge_toml(options), 0o600, dry_run=options.dry_run
        )
    merged = _merge_edge_toml(target.read_text("utf-8"), options)
    return _write_managed_file(target, merged, 0o600, dry_run=options.dry_run)


def wire_claude_edge_hooks(
    settings_path: Path,
    runtime: str,
    edge_path: Path,
    *,
    config_path: Path | None = None,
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
                    "command": edge_claude_command(
                        runtime, edge_path, event, config_path=config_path
                    ),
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
    config_path: Path | None = None,
    dry_run: bool = False,
) -> list[dict[str, Any]]:
    plugin_dir = home / AGY_OTEL_PLUGIN_DIR
    plugin_json = json.dumps({"name": "agy-otel"}, indent=2) + "\n"

    def cmd(event: str) -> dict[str, Any]:
        return {
            "type": "command",
            "command": edge_agy_command(runtime, edge_path, event, config_path=config_path),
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
    settings_path = home / AGY_OTEL_SETTINGS
    before = settings_path.read_text("utf-8") if settings_path.is_file() else None
    doc: dict[str, Any] = json.loads(before) if before and before.strip() else {}
    doc["statusLine"] = {
        "type": "command",
        "command": edge_agy_statusline_command(runtime, edge_path, config_path=config_path),
        "stack_with_default": True,
    }
    after = json.dumps(doc, indent=2) + "\n"
    return [
        _write_managed_file(plugin_dir / "plugin.json", plugin_json, 0o644, dry_run=dry_run),
        _write_managed_file(
            plugin_dir / "hooks.json",
            json.dumps(hooks_doc, indent=2) + "\n",
            0o644,
            dry_run=dry_run,
        ),
        _write_managed_file(settings_path, after, 0o600, dry_run=dry_run),
    ]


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


def wire_claude_proxy_endpoint(
    settings_path: Path,
    proxy_listen: str,
    *,
    dry_run: bool = False,
) -> dict[str, Any]:
    before = settings_path.read_text("utf-8") if settings_path.is_file() else "{}\n"
    existing = config_writers.read_table(before, "json", "env") if before else {}
    base = f"http://{proxy_listen}"
    values: dict[str, object] = {
        "OTEL_EXPORTER_OTLP_ENDPOINT": base,
        "OTEL_EXPORTER_OTLP_PROTOCOL": "http/protobuf",
    }
    if "OTEL_EXPORTER_OTLP_LOGS_ENDPOINT" in existing:
        values["OTEL_EXPORTER_OTLP_LOGS_ENDPOINT"] = f"{base}/v1/logs"
    if "OTEL_EXPORTER_OTLP_TRACES_ENDPOINT" in existing:
        values["OTEL_EXPORTER_OTLP_TRACES_ENDPOINT"] = f"{base}/v1/traces"
    if "OTEL_EXPORTER_OTLP_METRICS_ENDPOINT" in existing:
        values["OTEL_EXPORTER_OTLP_METRICS_ENDPOINT"] = f"{base}/v1/metrics"
    for proto_key in (
        "OTEL_EXPORTER_OTLP_LOGS_PROTOCOL",
        "OTEL_EXPORTER_OTLP_TRACES_PROTOCOL",
        "OTEL_EXPORTER_OTLP_METRICS_PROTOCOL",
    ):
        if proto_key in existing:
            values[proto_key] = "http/protobuf"
    update = config_writers.update_table(before, "json", "env", values)
    return _write_managed_file(settings_path, update.text, 0o600, dry_run=dry_run)


def wire_omp_edge_extension(
    home: Path,
    *,
    locate: Locator = shutil.which,
    dry_run: bool = False,
    activate: bool = True,
) -> dict[str, Any]:
    """Install/refresh managed OMP `activity.ts` + `package.json` and link the plugin."""
    managed_dir = home / MANAGED_RUNTIME / "omp"
    files_res = [
        _write_managed_file(
            managed_dir / "activity.ts",
            packaged_bundle("omp/activity.ts"),
            0o644,
            dry_run=dry_run,
        ),
        _write_managed_file(
            managed_dir / "package.json",
            packaged_bundle("omp/package.json"),
            0o644,
            dry_run=dry_run,
        ),
    ]
    link = home / OMP_PLUGIN_LINK
    linked = link.exists() and managed_dir.exists() and link.resolve() == managed_dir.resolve()
    link_action = "unchanged" if linked else "link"
    if not linked and not dry_run:
        omp_bin = locate("omp") if activate and home.resolve() == Path.home().resolve() else None
        linked_via_cli = False
        if omp_bin:
            try:
                proc = subprocess.run(
                    [omp_bin, "plugin", "link", str(managed_dir)],
                    capture_output=True,
                    check=False,
                    timeout=30,
                )
                linked_via_cli = proc.returncode == 0
            except OSError:
                linked_via_cli = False
        if not linked_via_cli:
            link.parent.mkdir(parents=True, exist_ok=True)
            if link.is_symlink():
                link.unlink()
            if not link.exists():
                link.symlink_to(managed_dir)
    return {"files": files_res, "link": {"path": str(link), "action": link_action}}


def wire_omp_proxy_endpoint(
    omp_env_path: Path,
    proxy_listen: str,
    *,
    config_path: Path | None = None,
    dry_run: bool = False,
) -> dict[str, Any]:
    before = omp_env_path.read_text("utf-8") if omp_env_path.is_file() else ""
    existing = config_writers.read_table(before, "dotenv", "") if before else {}
    base = f"http://{proxy_listen}"
    values: dict[str, object] = {"OTEL_EXPORTER_OTLP_ENDPOINT": base}
    if config_path is not None:
        values["AGENT_INTROSPECTION_EDGE_CONFIG"] = str(config_path)
    if "OTEL_EXPORTER_OTLP_LOGS_ENDPOINT" in existing:
        values["OTEL_EXPORTER_OTLP_LOGS_ENDPOINT"] = f"{base}/v1/logs"
    if "OTEL_EXPORTER_OTLP_TRACES_ENDPOINT" in existing:
        values["OTEL_EXPORTER_OTLP_TRACES_ENDPOINT"] = f"{base}/v1/traces"
    if "OTEL_EXPORTER_OTLP_METRICS_ENDPOINT" in existing:
        values["OTEL_EXPORTER_OTLP_METRICS_ENDPOINT"] = f"{base}/v1/metrics"
    update = config_writers.update_table(before, "dotenv", "", values)
    return _write_managed_file(omp_env_path, update.text, 0o600, dry_run=dry_run)


def wire_codex_proxy_endpoint(
    codex_config_path: Path,
    proxy_listen: str,
    *,
    dry_run: bool = False,
) -> dict[str, Any]:
    before = codex_config_path.read_text("utf-8") if codex_config_path.is_file() else ""
    base = f"http://{proxy_listen}"
    update = config_writers.update_table(
        before,
        "toml",
        "otel",
        {
            "exporter": {"otlp-http": {"endpoint": f"{base}/v1/logs", "protocol": "binary"}},
            "trace_exporter": {
                "otlp-http": {"endpoint": f"{base}/v1/traces", "protocol": "binary"}
            },
            "metrics_exporter": {
                "otlp-http": {"endpoint": f"{base}/v1/metrics", "protocol": "binary"}
            },
        },
    )
    return _write_managed_file(codex_config_path, update.text, 0o600, dry_run=dry_run)


def install_service_unit(spec: ServiceUnitSpec) -> dict[str, Any]:
    plat = spec.platform_name or sys.platform
    if plat == "darwin":
        service_path = spec.home / "Library/LaunchAgents" / f"{spec.label}.plist"
        log_dir = spec.home / ".local/state/introspection-edge/logs"
        if not spec.dry_run:
            log_dir.mkdir(parents=True, exist_ok=True)
        content = render_launchd_plist(spec.label, spec.program_args, log_dir)
    else:
        service_path = spec.home / ".config/systemd/user" / f"{spec.unit_name}.service"
        content = render_systemd_unit(spec.description, spec.program_args)
    file_result = _write_managed_file(service_path, content, 0o644, dry_run=spec.dry_run)
    state = "dry_run" if spec.dry_run else "installed"
    if not spec.dry_run and spec.activate:
        state = _activate_service_unit(plat, spec.label, spec.unit_name, service_path)
    return {"path": str(service_path), "platform": plat, "file": file_result, "state": state}


def discover_claude_settings_paths(
    home: Path,
    env: Mapping[str, str] | None = None,
) -> list[Path]:
    environ = env if env is not None else os.environ
    candidates: list[Path] = []
    override = environ.get("CLAUDE_CONFIG_DIR", "").strip()
    if override:
        candidates.append(Path(override).expanduser() / "settings.json")
    candidates.append(home / ".claude/settings.json")
    seen: list[Path] = []
    for path in candidates:
        if path not in seen:
            seen.append(path)
    return seen


def discover_codex_config_paths(
    home: Path,
    env: Mapping[str, str] | None = None,
) -> list[Path]:
    environ = env if env is not None else os.environ
    candidates: list[Path] = []
    codex_home = environ.get("CODEX_HOME", "").strip()
    if codex_home:
        candidates.append(Path(codex_home).expanduser() / "config.toml")
    default_cfg = home / ".codex/config.toml"
    if default_cfg.is_file() or not codex_home:
        candidates.append(default_cfg)
    orca_root = home / "Library/Application Support/orca/codex-accounts"
    if orca_root.is_dir():
        for cfg in sorted(orca_root.glob("*/home/config.toml")):
            candidates.append(cfg)
    seen: list[Path] = []
    for path in candidates:
        if path not in seen:
            seen.append(path)
    return seen


def _activate_service_unit(
    plat: str,
    label: str,
    unit_name: str,
    service_path: Path,
) -> str:
    try:
        if plat == "darwin":
            uid = os.getuid()
            subprocess.run(
                ["launchctl", "bootout", f"gui/{uid}/{label}"],
                capture_output=True,
                check=False,
                timeout=10,
            )
            boot = subprocess.run(
                ["launchctl", "bootstrap", f"gui/{uid}", str(service_path)],
                capture_output=True,
                check=False,
                timeout=10,
            )
            return "active" if boot.returncode == 0 else f"activation_failed({boot.returncode})"
        subprocess.run(
            ["systemctl", "--user", "daemon-reload"],
            capture_output=True,
            check=False,
            timeout=10,
        )
        en = subprocess.run(
            ["systemctl", "--user", "enable", f"{unit_name}.service"],
            capture_output=True,
            check=False,
            timeout=10,
        )
        if en.returncode != 0:
            return f"activation_failed({en.returncode})"
        restarted = subprocess.run(
            ["systemctl", "--user", "restart", f"{unit_name}.service"],
            capture_output=True,
            check=False,
            timeout=10,
        )
        return "active" if restarted.returncode == 0 else f"restart_failed({restarted.returncode})"
    except OSError:
        return "activation_unavailable"


def install_edge(
    options: EdgeInstallOptions,
    *,
    harnesses: Sequence[str] = ("claude-code", "agy"),
    locate: Locator = shutil.which,
    platform_name: str | None = None,
    env: Mapping[str, str] | None = None,
) -> dict[str, Any]:
    runtime = options.runtime_binary or resolve_js_runtime(locate)
    edge_path = options.home / EDGE_REL_PATH
    config_path = resolve_edge_config_path(options.home, env=env)
    bundle_res = install_edge_bundle(options)
    config_res = write_edge_config(options, config_path=config_path)
    harness_results: dict[str, Any] = {}
    proxy_service: dict[str, Any] | None = None

    if "claude-code" in harnesses:
        claude_paths = discover_claude_settings_paths(options.home, env=env)
        claude_hook_results = [
            wire_claude_edge_hooks(
                p, runtime, edge_path, config_path=config_path, dry_run=options.dry_run
            )
            for p in claude_paths
        ]
        harness_results["claude-code"] = (
            claude_hook_results[0] if len(claude_hook_results) == 1 else claude_hook_results
        )
        if options.proxy_enabled:
            claude_proxy_results = [
                wire_claude_proxy_endpoint(p, options.proxy_listen, dry_run=options.dry_run)
                for p in claude_paths
            ]
            harness_results["claude-code-proxy"] = (
                claude_proxy_results[0] if len(claude_proxy_results) == 1 else claude_proxy_results
            )
    if "agy" in harnesses or "antigravity-cli" in harnesses:
        harness_results["agy"] = wire_agy_edge_hooks(
            options.home, runtime, edge_path, config_path=config_path, dry_run=options.dry_run
        )
    if "omp" in harnesses or "oh-my-pi" in harnesses:
        harness_results["omp"] = wire_omp_edge_extension(
            options.home,
            locate=locate,
            dry_run=options.dry_run,
            activate=options.activate_service,
        )
    if options.proxy_enabled:
        codex_paths = discover_codex_config_paths(options.home, env=env)
        active_codex = [p for p in codex_paths if "codex" in harnesses or p.is_file()]
        if active_codex:
            codex_results = [
                wire_codex_proxy_endpoint(p, options.proxy_listen, dry_run=options.dry_run)
                for p in active_codex
            ]
            harness_results["codex-proxy"] = (
                codex_results[0] if len(codex_results) == 1 else codex_results
            )
        omp_env = options.home / ".omp/.env"
        if "omp" in harnesses or "oh-my-pi" in harnesses or omp_env.is_file():
            harness_results["omp-proxy"] = wire_omp_proxy_endpoint(
                omp_env,
                options.proxy_listen,
                config_path=config_path,
                dry_run=options.dry_run,
            )
        proxy_service = install_service_unit(
            ServiceUnitSpec(
                home=options.home,
                label=EDGE_PROXY_PLIST_LABEL,
                unit_name="agent-introspection-edge-proxy",
                description="Agent Introspection Edge OTLP Scrubber Proxy",
                program_args=(
                    runtime,
                    str(edge_path),
                    "proxy",
                    "--config",
                    str(config_path),
                ),
                platform_name=platform_name,
                dry_run=options.dry_run,
                activate=options.activate_service,
            )
        )

    return {
        "dry_run": options.dry_run,
        "runtime": runtime,
        "edge_path": str(edge_path),
        "bundle": bundle_res,
        "config": config_res,
        "harnesses": harness_results,
        "proxy_service": proxy_service,
    }
