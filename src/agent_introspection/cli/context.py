from __future__ import annotations

import argparse
import sys
from collections.abc import Callable
from pathlib import Path
from typing import Any

from agent_introspection.foundation.config import AppConfig, load_config
from agent_introspection.host.doctor import (
    SYSTEM_MACHINE as SYSTEM_MACHINE,
    DashboardOpener as DashboardOpener,
    MachineAccess as MachineAccess,
)

type Handler = Callable[[argparse.Namespace], dict[str, Any]]


def diagnostic(message: str) -> None:
    print(message, file=sys.stderr)


def app_config(args: argparse.Namespace) -> AppConfig:
    return load_config(Path(args.config) if args.config is not None else None)
