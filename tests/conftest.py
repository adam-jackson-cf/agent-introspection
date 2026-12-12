import os
import subprocess
from collections.abc import Iterator, Sequence
from pathlib import Path

import pytest

from agent_introspection.host.telemetry_install import OmpProgram
from tests.support import home_guard, tier_guard
from tests.support.otlp_collector import Collector


def pytest_configure(config: pytest.Config) -> None:
    config.pluginmanager.register(home_guard.GUARD, "user-data-guard")
    config.pluginmanager.register(tier_guard.GUARD, "t1-guard")


@pytest.fixture(autouse=True)
def isolated_home(
    tmp_path_factory: pytest.TempPathFactory, monkeypatch: pytest.MonkeyPatch
) -> Path:
    home = tmp_path_factory.mktemp("home")
    monkeypatch.setenv("HOME", str(home))
    for name in home_guard.REDIRECTED:
        monkeypatch.setenv(name, str(home / name.lower()))
    for name in home_guard.HOME_OVERRIDES:
        monkeypatch.delenv(name, raising=False)
    for name in [key for key in os.environ if key.startswith("GIT_")]:
        monkeypatch.delenv(name)
    return home


class FakeOmp:
    def __init__(self) -> None:
        self.calls: list[list[str]] = []

    @property
    def program(self) -> OmpProgram:
        return OmpProgram(locate=lambda name: f"/fake/bin/{name}", run=self)

    def __call__(self, command: Sequence[str]) -> subprocess.CompletedProcess[str]:
        from agent_introspection.host import doctor_harness

        self.calls.append(list(command[1:]))
        link = Path.home() / doctor_harness.OMP_PLUGIN_LINK
        if list(command[1:3]) == ["plugin", "link"]:
            link.parent.mkdir(parents=True, exist_ok=True)
            link.symlink_to(command[3])
        elif link.is_symlink():
            link.unlink()
        return subprocess.CompletedProcess(list(command), 0, "", "")


@pytest.fixture
def fake_omp() -> FakeOmp:
    return FakeOmp()


@pytest.fixture
def collector() -> Iterator[Collector]:
    server = Collector()
    yield server
    server.close()


@pytest.fixture
def relay_state(monkeypatch: pytest.MonkeyPatch) -> Path:
    from agent_introspection.host import telemetry_install

    for name in (
        "OTEL_EXPORTER_OTLP_ENDPOINT",
        "OTEL_EXPORTER_OTLP_LOGS_ENDPOINT",
        "OTEL_EXPORTER_OTLP_PROTOCOL",
        "OTEL_EXPORTER_OTLP_LOGS_PROTOCOL",
    ):
        monkeypatch.delenv(name, raising=False)
    return telemetry_install.resolve_relay_state_dir()
