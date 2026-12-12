from __future__ import annotations

from typing import Any

from agent_introspection.cli.context import Handler
from agent_introspection.cli.dashboard import add_dashboard_parser, dashboard_command
from agent_introspection.cli.doctor import add_doctor_parser, doctor_command
from agent_introspection.cli.harness import add_harness_parser, harness_command
from agent_introspection.cli.producers import add_producers_parser, producers_command
from agent_introspection.cli.setup import add_setup_parser, setup_command
from agent_introspection.cli.signoz import add_signoz_parser, signoz_command

ONBOARDING_HANDLERS: dict[str, Handler] = {
    "signoz": signoz_command,
    "producers": producers_command,
    "harness": harness_command,
    "dashboard": dashboard_command,
    "doctor": doctor_command,
    "setup": setup_command,
}


def add_onboarding_parsers(commands: Any) -> None:
    add_signoz_parser(commands)
    add_producers_parser(commands)
    add_harness_parser(commands)
    add_dashboard_parser(commands)
    add_doctor_parser(commands)
    add_setup_parser(commands)
