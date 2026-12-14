from __future__ import annotations

import http.client
import json
import plistlib
import shlex
import shutil
import subprocess
import time
import urllib.error
import urllib.request
from collections.abc import Callable, Sequence
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Final

from agent_introspection.foundation.config import (
    AppConfig,
    ConfigurationError,
    DashboardConfig,
    default_config_path,
    load_config,
    require_host,
)
from agent_introspection.host import schedule

LABEL: Final = "dev.agent-introspection.dashboard"
UNIT: Final = "agent-introspection-dashboard"
BUILD_TIMEOUT_SECONDS: Final = 600
READINESS_PATH: Final = "/api/registry"
READINESS_TIMEOUT_SECONDS: Final = 2.0
READINESS_MAX_BYTES: Final = 1_048_576
INSTALL_READY_WAIT_SECONDS: Final = 5.0
INSTALL_READY_POLL_SECONDS: Final = 0.25
_LOCAL_OPENER = urllib.request.build_opener(urllib.request.ProxyHandler({}))

type HttpGet = Callable[[str], tuple[int, bytes]]


def plist_file() -> Path:
    return schedule.launch_agents_dir() / f"{LABEL}.plist"


def service_file() -> Path:
    return schedule.systemd_units_dir() / f"{UNIT}.service"


def log_file() -> Path:
    return schedule.log_file().with_name("dashboard.log")


def _run_bun(command: Sequence[str], cwd: Path) -> subprocess.CompletedProcess[str]:
    return subprocess.run(
        command, cwd=cwd, capture_output=True, text=True, timeout=BUILD_TIMEOUT_SECONDS, check=False
    )


type BinaryLocator = Callable[[str], str | None]
type BunRunner = Callable[[Sequence[str], Path], subprocess.CompletedProcess[str]]


@dataclass(frozen=True, slots=True)
class BunProgram:
    locate: BinaryLocator = shutil.which
    run: BunRunner = _run_bun


SYSTEM_BUN: Final = BunProgram()


def dashboard_directory(repo: Path) -> Path:
    directory = repo.expanduser().resolve() / "dashboard"
    if not (directory / "package.json").is_file() or not (directory / "server.ts").is_file():
        raise ValueError(
            f"{repo} is not an agent-introspection checkout (no dashboard/package.json "
            "and server.ts): pass --repo <checkout>"
        )
    return directory


def _runtime(directory: Path, program: BunProgram) -> tuple[Path, str, bool]:
    """Return `(executable, entry_arg, needs_build)` for the dashboard service.

    Uses `bun` + source build when Bun is on PATH; falls back cleanly to
    `node` + pre-built `dist/server.mjs` when Bun is absent.
    """
    bun = program.locate("bun")
    if bun is not None:
        return Path(bun), "server.ts", True
    prebuilt = directory / "dist" / "server.mjs"
    node = program.locate("node")
    if prebuilt.is_file() and (directory / "dist" / "index.html").is_file() and node is not None:
        return Path(node), "dist/server.mjs", False
    raise RuntimeError(
        "bun not found on PATH and no pre-built dashboard/dist/server.mjs + node available: "
        "install Node.js >=18 with a pre-built dashboard bundle or install Bun (https://bun.sh)"
    )


def _require_no_password(config: AppConfig) -> None:
    signoz = config.signoz
    if signoz.clickhouse_password_command is not None or signoz.clickhouse_password_env:
        raise RuntimeError(
            "the dashboard service cannot run a ClickHouse password command; run the "
            "dashboard by hand (`bun run --cwd dashboard start`) with "
            "INTROSPECTION_CLICKHOUSE_USER and INTROSPECTION_CLICKHOUSE_PASSWORD set"
        )


def build(directory: Path, bun: Path, program: BunProgram) -> None:
    for step in (("install", "--frozen-lockfile"), ("run", "build")):
        result = program.run((str(bun), *step), directory)
        if result.returncode != 0:
            lines = (result.stderr or result.stdout).strip().splitlines()
            raise RuntimeError(f"bun {' '.join(step)} failed: {lines[-1] if lines else ''}")


def _environment(settings: AppConfig, bun: Path, config: Path | None) -> dict[str, str]:
    environment = {
        "PATH": ":".join(dict.fromkeys((str(bun.parent), *schedule.SYSTEM_PATH))),
    }
    if settings.signoz.clickhouse_user != "default":
        environment["INTROSPECTION_CLICKHOUSE_USER"] = settings.signoz.clickhouse_user
    if config is not None:
        environment["AGENT_INTROSPECTION_CONFIG"] = str(config)
    return environment


def plist(
    settings: AppConfig,
    directory: Path,
    bun: Path,
    config: Path | None = None,
    *,
    entry: str = "server.ts",
) -> bytes:
    return plistlib.dumps({
        "Label": LABEL,
        "ProgramArguments": [str(bun), entry],
        "WorkingDirectory": str(directory),
        "RunAtLoad": True,
        "KeepAlive": True,
        "EnvironmentVariables": _environment(settings, bun, config),
        "StandardOutPath": str(log_file()),
        "StandardErrorPath": str(log_file()),
    })


def service_unit(
    settings: AppConfig,
    directory: Path,
    bun: Path,
    config: Path | None = None,
    *,
    entry: str = "server.ts",
) -> str:
    quote = schedule.unit_quote
    environment = "".join(
        f"Environment={quote(f'{name}={value}')}\n"
        for name, value in _environment(settings, bun, config).items()
    )
    return (
        "[Unit]\n"
        "Description=Agent Introspection dashboard\n"
        "\n"
        "[Service]\n"
        "Type=simple\n"
        f"WorkingDirectory={str(directory).replace('%', '%%')}\n"
        f"{environment}"
        f"ExecStart={quote(str(bun)).replace('$', '$$')} {entry}\n"
        "Restart=on-failure\n"
        "\n"
        "[Install]\n"
        "WantedBy=default.target\n"
    )


def _start_launchd(content: bytes, host: schedule.SchedulerHost) -> None:
    domain = schedule.launchd_domain()
    agent = plist_file()
    previous: bytes | None = None
    if schedule.launchd_loaded(LABEL, host):
        previous = agent.read_bytes() if agent.exists() else None
        stopped = host.launchctl("bootout", f"{domain}/{LABEL}")
        if stopped.returncode != 0:
            raise RuntimeError(f"could not stop {LABEL}: {stopped.stderr.strip()}")
    agent.parent.mkdir(parents=True, exist_ok=True)
    log_file().parent.mkdir(parents=True, exist_ok=True)
    agent.write_bytes(content)
    started = host.launchctl("bootstrap", domain, str(agent))
    if started.returncode != 0:
        restored = ""
        if previous is not None:
            agent.write_bytes(previous)
            back = host.launchctl("bootstrap", domain, str(agent)).returncode == 0
            restored = "; the previous service was restored" if back else ""
        raise RuntimeError(f"launchctl bootstrap failed: {started.stderr.strip()}{restored}")


def _start_systemd(content: str, host: schedule.SchedulerHost) -> None:
    service = service_file()
    service.parent.mkdir(parents=True, exist_ok=True)
    service.write_text(content, encoding="utf-8")
    for command in (("daemon-reload",), ("enable", service.name), ("restart", service.name)):
        result = host.systemctl(*command)
        if result.returncode != 0:
            raise RuntimeError(
                f"systemctl --user {' '.join(command)} failed: {result.stderr.strip()}"
            )


def _local_http_get(url: str) -> tuple[int, bytes]:
    try:
        with _LOCAL_OPENER.open(url, timeout=READINESS_TIMEOUT_SECONDS) as response:
            return int(response.status), response.read(READINESS_MAX_BYTES)
    except urllib.error.HTTPError as exc:
        with exc:
            body = exc.read(4096) if exc.fp is not None else b""
            return int(exc.code), body


def _parse_json_object(body: bytes) -> dict[str, Any] | None:
    try:
        parsed = json.loads(body.decode("utf-8", errors="replace"))
    except ValueError:
        return None
    return parsed if isinstance(parsed, dict) else None


def check_http_readiness(port: int, http_get: HttpGet = _local_http_get) -> dict[str, Any]:
    url = f"http://127.0.0.1:{port}{READINESS_PATH}"
    try:
        status_code, body = http_get(url)
    except (OSError, http.client.HTTPException) as exc:
        return {
            "ready": False,
            "state": "unreachable",
            "status_code": None,
            "detail": f"nothing answers on 127.0.0.1:{port} ({type(exc).__name__})",
        }
    parsed = _parse_json_object(body)
    if status_code == 200:
        if (
            parsed is not None
            and isinstance(parsed.get("signals"), list)
            and isinstance(parsed.get("harnesses"), list)
        ):
            return {
                "ready": True,
                "state": "ready",
                "status_code": 200,
                "detail": f"the dashboard answers on http://127.0.0.1:{port}",
            }
        return {
            "ready": False,
            "state": "non_dashboard",
            "status_code": 200,
            "detail": (
                f"127.0.0.1:{port} answered HTTP 200 on {READINESS_PATH} but is not the "
                "Agent Introspection dashboard"
            ),
        }
    if status_code == 503:
        backend_error = (
            str(parsed.get("error")).strip()
            if parsed is not None and isinstance(parsed.get("error"), str)
            else ""
        )
        suffix = f" ({backend_error[:120]})" if backend_error else ""
        return {
            "ready": False,
            "state": "backend_error",
            "status_code": 503,
            "detail": f"the dashboard backend returned HTTP 503 on 127.0.0.1:{port}{suffix}",
        }
    return {
        "ready": False,
        "state": "non_dashboard",
        "status_code": status_code,
        "detail": (
            f"127.0.0.1:{port} answered HTTP {status_code} on {READINESS_PATH} "
            "(not a healthy dashboard)"
        ),
    }


def wait_http_ready(
    port: int,
    http_get: HttpGet = _local_http_get,
    *,
    timeout: float = INSTALL_READY_WAIT_SECONDS,
    interval: float = INSTALL_READY_POLL_SECONDS,
    sleep: Callable[[float], None] = time.sleep,
) -> dict[str, Any]:
    deadline = time.monotonic() + max(0.0, timeout)
    readiness = check_http_readiness(port, http_get)
    while (
        not readiness["ready"]
        and readiness["state"] == "unreachable"
        and time.monotonic() < deadline
    ):
        remaining = deadline - time.monotonic()
        if remaining <= 0:
            break
        sleep(min(interval, remaining))
        readiness = check_http_readiness(port, http_get)
    return readiness


def prepare_build(config: AppConfig, repo: Path, program: BunProgram) -> tuple[Path, Path]:
    require_host(config, "the dashboard reads the host's ClickHouse")
    directory = dashboard_directory(repo)
    runtime, _entry, _needs_build = _runtime(directory, program)
    return directory, runtime


def manual_start_command(
    config: AppConfig, directory: Path, config_path: Path | None = None
) -> str:
    env_parts: list[str] = []
    if config_path is not None:
        resolved = config_path.expanduser().resolve(strict=False)
        if resolved != default_config_path().resolve(strict=False):
            env_parts.append(f"AGENT_INTROSPECTION_CONFIG={shlex.quote(str(resolved))}")
    env_parts.append(f"INTROSPECTION_CLICKHOUSE_USER={shlex.quote(config.signoz.clickhouse_user)}")
    env_parts.append("INTROSPECTION_CLICKHOUSE_PASSWORD=<password>")
    return f"{' '.join(env_parts)} bun run --cwd {shlex.quote(str(directory))} start"


def check(
    config: AppConfig, repo: Path, host: schedule.SchedulerHost, program: BunProgram
) -> tuple[str, Path, Path]:
    directory, bun = prepare_build(config, repo, program)
    _require_no_password(config)
    return schedule.platform_scheduler(host), directory, bun


def install(  # ruff: ignore[too-many-parameters]
    config: AppConfig,
    repo: Path,
    config_path: Path | None = None,
    host: schedule.SchedulerHost = schedule.SYSTEM_HOST,
    program: BunProgram = SYSTEM_BUN,
    *,
    http_get: HttpGet = _local_http_get,
    ready_timeout: float = INSTALL_READY_WAIT_SECONDS,
    sleep: Callable[[float], None] = time.sleep,
) -> dict[str, Any]:
    scheduler, directory, _runtime_path = check(config, repo, host, program)
    runtime, entry, needs_build = _runtime(directory, program)
    if needs_build:
        build(directory, runtime, program)
    if scheduler == "launchd":
        _start_launchd(plist(config, directory, runtime, config_path, entry=entry), host)
    else:
        _start_systemd(service_unit(config, directory, runtime, config_path, entry=entry), host)
    readiness = wait_http_ready(config.dashboard.port, http_get, timeout=ready_timeout, sleep=sleep)
    if not readiness["ready"]:
        raise RuntimeError(
            f"dashboard service started but is not ready: {readiness['detail']}; read {log_file()}"
        )
    return {
        "installed": True,
        "ready": True,
        "scheduler": scheduler,
        "directory": str(directory),
        "url": f"http://127.0.0.1:{config.dashboard.port}",
    }


def remove(host: schedule.SchedulerHost = schedule.SYSTEM_HOST) -> dict[str, Any]:
    if schedule.platform_scheduler(host) == "launchd":
        if schedule.launchd_loaded(LABEL, host):
            host.launchctl("bootout", f"{schedule.launchd_domain()}/{LABEL}")
        agent = plist_file()
        existed = agent.exists()
        agent.unlink(missing_ok=True)
        return {"removed": existed, "scheduler": "launchd"}
    service = service_file()
    existed = service.exists()
    if existed:
        host.systemctl("disable", "--now", service.name)
        service.unlink()
        host.systemctl("daemon-reload")
    return {"removed": existed, "scheduler": "systemd"}


def _configured_port(config_path: Path | None = None) -> int:
    try:
        return load_config(config_path).dashboard.port
    except ConfigurationError:
        return DashboardConfig().port


def status(
    host: schedule.SchedulerHost = schedule.SYSTEM_HOST,
    *,
    port: int | None = None,
    config_path: Path | None = None,
    http_get: HttpGet | None = None,
) -> dict[str, Any]:
    scheduler = schedule.SCHEDULERS.get(host.platform)
    if scheduler == "launchd":
        installed = plist_file().exists()
        loaded = schedule.launchd_loaded(LABEL, host)
    elif scheduler == "systemd":
        service = service_file()
        installed = service.exists()
        loaded = host.systemctl("is-active", service.name).stdout.strip() == "active"
    else:
        return {
            "scheduler": None,
            "installed": False,
            "loaded": False,
            "ready": False,
            "readiness": None,
        }
    resolved_port = port if port is not None else _configured_port(config_path)
    probe = http_get if http_get is not None else _local_http_get
    readiness = check_http_readiness(resolved_port, probe) if loaded else None
    return {
        "scheduler": scheduler,
        "installed": installed,
        "loaded": loaded,
        "ready": bool(readiness and readiness["ready"]),
        "readiness": readiness,
    }
