from __future__ import annotations

import plistlib
import shutil
import subprocess
from collections.abc import Callable, Sequence
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Final

from agent_introspection import schedule
from agent_introspection.config import AppConfig, require_host

LABEL: Final = "dev.agent-introspection.dashboard"
UNIT: Final = "agent-introspection-dashboard"
BUILD_TIMEOUT_SECONDS: Final = 600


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


def _bun(program: BunProgram) -> Path:
    found = program.locate("bun")
    if found is None:
        raise RuntimeError("bun not found on PATH: install Bun (https://bun.sh) first")
    return Path(found)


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
        "INTROSPECTION_WORKFLOW_DB": str(settings.database.path.expanduser()),
    }
    if settings.signoz.clickhouse_user != "default":
        environment["INTROSPECTION_CLICKHOUSE_USER"] = settings.signoz.clickhouse_user
    if config is not None:
        environment["AGENT_INTROSPECTION_CONFIG"] = str(config)
    return environment


def plist(settings: AppConfig, directory: Path, bun: Path, config: Path | None = None) -> bytes:
    return plistlib.dumps({
        "Label": LABEL,
        "ProgramArguments": [str(bun), "server.ts"],
        "WorkingDirectory": str(directory),
        "RunAtLoad": True,
        "KeepAlive": True,
        "EnvironmentVariables": _environment(settings, bun, config),
        "StandardOutPath": str(log_file()),
        "StandardErrorPath": str(log_file()),
    })


def service_unit(
    settings: AppConfig, directory: Path, bun: Path, config: Path | None = None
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
        f"ExecStart={quote(str(bun)).replace('$', '$$')} server.ts\n"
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


def check(
    config: AppConfig, repo: Path, host: schedule.SchedulerHost, program: BunProgram
) -> tuple[str, Path, Path]:
    require_host(config, "the dashboard reads the host's ClickHouse")
    _require_no_password(config)
    return schedule.platform_scheduler(host), dashboard_directory(repo), _bun(program)


def install(
    config: AppConfig,
    repo: Path,
    config_path: Path | None = None,
    host: schedule.SchedulerHost = schedule.SYSTEM_HOST,
    program: BunProgram = SYSTEM_BUN,
) -> dict[str, Any]:
    scheduler, directory, bun = check(config, repo, host, program)
    build(directory, bun, program)
    if scheduler == "launchd":
        _start_launchd(plist(config, directory, bun, config_path), host)
    else:
        _start_systemd(service_unit(config, directory, bun, config_path), host)
    return {
        "installed": True,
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


def status(host: schedule.SchedulerHost = schedule.SYSTEM_HOST) -> dict[str, Any]:
    scheduler = schedule.SCHEDULERS.get(host.platform)
    if scheduler == "launchd":
        return {
            "scheduler": scheduler,
            "installed": plist_file().exists(),
            "loaded": schedule.launchd_loaded(LABEL, host),
        }
    if scheduler == "systemd":
        service = service_file()
        active = host.systemctl("is-active", service.name).stdout.strip() == "active"
        return {"scheduler": scheduler, "installed": service.exists(), "loaded": active}
    return {"scheduler": None, "installed": False, "loaded": False}
