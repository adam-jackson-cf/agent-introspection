from __future__ import annotations

import argparse
import http.client
import json
import os
import sqlite3
import subprocess
from pathlib import Path
from typing import Any, NoReturn

from agent_introspection import facts, hooks
from agent_introspection.classify import SYSTEM_OPENROUTER, OpenRouterAccess
from agent_introspection.cli.common import SYSTEM_MACHINE, Handler, MachineAccess, diagnostic
from agent_introspection.cli.diagnose import add_diagnose_parser, diagnose_command
from agent_introspection.cli.facts import (
    add_facts_parser,
    add_spool_parser,
    facts_command,
    spool_command,
)
from agent_introspection.cli.onboarding import ONBOARDING_HANDLERS, add_onboarding_parsers
from agent_introspection.cli.probe import add_probe_parser, probe_command
from agent_introspection.cli.proposals import (
    PROPOSAL_HANDLERS,
    add_candidates_parser,
    add_proposal_parser,
    candidates_export,
)
from agent_introspection.config import ConfigurationError
from agent_introspection.hook_install import SYSTEM_OMP, OmpProgram
from agent_introspection.schedule import SYSTEM_HOST, SchedulerHost, log_line

EXIT_CONFIG = 10
EXIT_FACTS = 30
EXIT_DATABASE = 40
EXIT_VALIDATION = 50
EXIT_CONFLICT = 60
EXIT_INTERNAL = 70


def _emit(value: object, log: bool = False) -> None:
    line = json.dumps(value, sort_keys=True, separators=(",", ":"))
    if log:
        log_line(line)
    else:
        print(line)


def _parser(
    omp: OmpProgram, scheduler: SchedulerHost, openrouter: OpenRouterAccess, machine: MachineAccess
) -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(prog="agent-introspection")
    parser.set_defaults(omp=omp, scheduler=scheduler, openrouter=openrouter, machine=machine)
    parser.add_argument("--config", default=os.environ.get("AGENT_INTROSPECTION_CONFIG"))
    commands = parser.add_subparsers(dest="command", required=True)
    add_facts_parser(commands)
    add_spool_parser(commands)
    add_diagnose_parser(commands)
    add_probe_parser(commands)
    add_candidates_parser(commands)
    add_proposal_parser(commands)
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
        "candidates": candidates_export,
        **ONBOARDING_HANDLERS,
    }
    handler = commands.get(args.command)
    if handler is not None:
        return handler(args)
    return PROPOSAL_HANDLERS[args.proposal_command](args)


def _fail(code: int, exc: BaseException, log: bool = False) -> NoReturn:
    message = f"{type(exc).__name__}: {exc}"
    if log:
        log_line(message)
    else:
        diagnostic(message)
    raise SystemExit(code)


def main(
    argv: list[str] | None = None,
    omp: OmpProgram = SYSTEM_OMP,
    scheduler: SchedulerHost = SYSTEM_HOST,
    openrouter: OpenRouterAccess = SYSTEM_OPENROUTER,
    machine: MachineAccess = SYSTEM_MACHINE,
) -> int:
    args = _parser(omp, scheduler, openrouter, machine).parse_args(argv)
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
    except sqlite3.Error as exc:
        _fail(EXIT_DATABASE, exc, log)
    except (ValueError, KeyError, PermissionError) as exc:
        _fail(EXIT_VALIDATION, exc, log)
    except RuntimeError as exc:
        _fail(EXIT_CONFLICT, exc, log)
    except (OSError, subprocess.SubprocessError, http.client.HTTPException) as exc:
        _fail(EXIT_INTERNAL, exc, log)
    _emit(result, log)
    checked = args.command in ("doctor", "setup") or (
        getattr(args, "facts_command", None) == "verify"
    )
    failed = checked and not result["passed"]
    return EXIT_FACTS if failed else 0
