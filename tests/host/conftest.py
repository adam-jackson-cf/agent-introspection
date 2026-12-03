from __future__ import annotations

from pathlib import Path

import pytest

from tests.support.doctor_machine import Machine, build_machine, make_additional


@pytest.fixture
def machine(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Machine:
    return build_machine(tmp_path, monkeypatch)


@pytest.fixture
def additional_machine(machine: Machine) -> Machine:
    make_additional(machine)
    return machine
