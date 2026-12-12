from __future__ import annotations

import contextlib
import getpass
import subprocess
import urllib.request
from collections.abc import Sequence
from functools import partial
from pathlib import Path
from typing import Any, cast

from agent_introspection.cli.context import MachineAccess
from agent_introspection.facts import store as facts
from agent_introspection.host import doctor, doctor_harness, profiles
from agent_introspection.host.schedule import SchedulerHost
from tests.support.clickhouse_http import clickhouse_access
from tests.support.http_response import CannedResponse
from tests.support.preflight_clickhouse import fake_clickhouse
from tests.support.signoz_machine import fake_detect_access


def verified_versions() -> dict[str, str]:
    return {profile.binary: profile.verified_versions[0] for profile in profiles.load_profiles()}


def _print_verified_version(argv: Sequence[str]) -> subprocess.CompletedProcess[str]:
    printed = verified_versions().get(Path(argv[0]).name, "")
    return subprocess.CompletedProcess(list(argv), 0, f"{printed}\n", "")


def fake_machine_access(
    run: facts.SqlRunner | None = None,
) -> tuple[MachineAccess, list[tuple[str, bytes]]]:
    posted: list[tuple[str, bytes]] = []

    def urlopen(request: urllib.request.Request) -> CannedResponse:
        posted.append((request.full_url, cast(bytes, request.data)))
        return CannedResponse(b"{}")

    def open_local(url: str) -> CannedResponse:
        if "/api/registry" in url:
            return CannedResponse(b'{"signals":[],"harnesses":[]}')
        return CannedResponse(b"Ok.\n")

    network = doctor.Network(
        connect=lambda _host, _port: contextlib.nullcontext(),
        urlopen=urlopen,
        open_local=open_local,
    )
    machine = MachineAccess(
        network=network,
        signoz=fake_detect_access(docker=None),
        version=partial(doctor_harness.installed_version, run=_print_verified_version),
        clickhouse=clickhouse_access(run or fake_clickhouse(grants={})[1]),
    )
    return machine, posted


def fake_systemd(
    linger_directory: Path, **overrides: Any
) -> tuple[SchedulerHost, list[tuple[str, ...]]]:
    calls: list[tuple[str, ...]] = []

    def systemctl(*args: str) -> subprocess.CompletedProcess[str]:
        calls.append(args)
        printed = {"is-enabled": "enabled\n", "is-active": "active\n"}.get(args[0], "")
        return subprocess.CompletedProcess(("systemctl", "--user", *args), 0, printed, "")

    linger_directory.mkdir(parents=True, exist_ok=True)
    (linger_directory / getpass.getuser()).touch()
    host = SchedulerHost(
        platform="linux", systemctl=systemctl, linger_directory=linger_directory, **overrides
    )
    return host, calls
