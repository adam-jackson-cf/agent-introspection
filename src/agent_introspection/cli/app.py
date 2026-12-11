from __future__ import annotations

import argparse
import http.client
import os
import subprocess
from pathlib import Path
from typing import Any, NoReturn

from agent_introspection import egress, facts, hooks
from agent_introspection.classify import SYSTEM_TYPESAFE, TypeSafeAccess
from agent_introspection.cli.common import SYSTEM_MACHINE, Handler, MachineAccess, diagnostic
from agent_introspection.cli.diagnose import add_diagnose_parser, diagnose_command
from agent_introspection.cli.edge import (
    add_edge_parser,
    add_ingest_parser,
    edge_command,
    ingest_command,
)
from agent_introspection.cli.facts import (
    add_facts_parser,
    add_spool_parser,
    facts_command,
    spool_command,
)
from agent_introspection.cli.onboarding import ONBOARDING_HANDLERS, add_onboarding_parsers
from agent_introspection.cli.probe import add_probe_parser, probe_command
from agent_introspection.config import ConfigurationError
from agent_introspection.hook_install import SYSTEM_OMP, OmpProgram
from agent_introspection.schedule import SYSTEM_HOST, SchedulerHost, log_line

EXIT_CONFIG = 10
EXIT_FACTS = 30
EXIT_VALIDATION = 50
EXIT_CONFLICT = 60
EXIT_INTERNAL = 70


def _emit(value: object, log: bool = False) -> None:
    line, _ = egress.sanitize_json(value, sort_keys=True)
    if log:
        log_line(line)
    else:
        print(line)


def _parser(
    omp: OmpProgram, scheduler: SchedulerHost, typesafe: TypeSafeAccess, machine: MachineAccess
) -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(prog="agent-introspection")
    parser.set_defaults(omp=omp, scheduler=scheduler, typesafe=typesafe, machine=machine)
    parser.add_argument("--config", default=os.environ.get("AGENT_INTROSPECTION_CONFIG"))
    commands = parser.add_subparsers(dest="command", required=True)
    add_facts_parser(commands)
    add_spool_parser(commands)
    add_diagnose_parser(commands)
    add_probe_parser(commands)
    add_edge_parser(commands)
    add_ingest_parser(commands)
    add_onboarding_parsers(commands)
    hook = commands.add_parser("hook", help="normalize one activity-hook envelope from stdin")
    hook.add_argument("producer", help=" or ".join(hooks.PRODUCERS))
    hook.add_argument("event", help="the native hook event name")
    return parser


def _dispatch(args: argparse.Namespace) -> dict[str, Any]:
    commands: dict[str, Handler] = {
        "facts": facts_command,
        "spool": spool_command,
        "diagnose": diagnose_command,
        "probe": probe_command,
        "edge": edge_command,
        "ingest": ingest_command,
        **ONBOARDING_HANDLERS,
    }
    return commands[args.command](args)


def _fail(code: int, exc: BaseException, log: bool = False) -> NoReturn:
    message = egress.redact_error_text(f"{type(exc).__name__}: {exc}")
    if log:
        log_line(message)
    else:
        diagnostic(message)
    raise SystemExit(code)


def main(
    argv: list[str] | None = None,
    omp: OmpProgram = SYSTEM_OMP,
    scheduler: SchedulerHost = SYSTEM_HOST,
    typesafe: TypeSafeAccess = SYSTEM_TYPESAFE,
    machine: MachineAccess = SYSTEM_MACHINE,
) -> int:
    args = _parser(omp, scheduler, typesafe, machine).parse_args(argv)
    if args.command == "hook":
        return hooks.main(
            args.producer, args.event, Path(args.config) if args.config is not None else None
        )
    log = bool(getattr(args, "log", False))
    try:
        result = _dispatch(args)
    except ConfigurationError as exc:
        _fail(EXIT_CONFIG, exc, log)
    except facts.FactsError as exc:
        _fail(EXIT_FACTS, exc, log)
    except (ValueError, KeyError, PermissionError) as exc:
        _fail(EXIT_VALIDATION, exc, log)
    except egress.EgressSanitizationError as exc:
        _fail(EXIT_INTERNAL, exc, log)
    except RuntimeError as exc:
        _fail(EXIT_CONFLICT, exc, log)
    except (OSError, subprocess.SubprocessError, http.client.HTTPException) as exc:
        _fail(EXIT_INTERNAL, exc, log)
    try:
        _emit(result, log)
    except egress.EgressSanitizationError as exc:
        _fail(EXIT_INTERNAL, exc, log)
    checked = (
        args.command in ("doctor", "setup")
        or getattr(args, "facts_command", None) == "verify"
        or (args.command == "edge" and getattr(args, "edge_command", None) == "doctor")
    )
    failed = checked and not result.get("passed", False)
    return EXIT_FACTS if failed else 0
