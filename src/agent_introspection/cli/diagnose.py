from __future__ import annotations

import argparse
from collections.abc import Callable
from typing import Any

from agent_introspection import diagnose, facts
from agent_introspection.cli.common import app_config


def diagnose_command(args: argparse.Namespace) -> dict[str, Any]:
    config = app_config(args)
    run = facts.runner(config, args.machine.clickhouse)
    handlers: dict[str, Callable[[], dict[str, Any]]] = {
        "summary": lambda: diagnose.summary(
            run, days=args.days, harness=args.harness, repo=args.repo
        ),
        "drift": lambda: diagnose.drift(
            run,
            model=args.model,
            harness=args.harness,
            baseline_days=args.baseline_days,
            recent_days=args.recent_days,
            by_effort=args.by_effort,
        ),
        "friction": lambda: diagnose.friction(
            run, days=args.days, harness=args.harness, repo=args.repo, model=args.model
        ),
        "workflows": lambda: diagnose.workflows(
            run, days=args.days, harness=args.harness, repo=args.repo
        ),
        "session": lambda: diagnose.session(run, harness=args.harness, session_id=args.session_id),
    }
    return handlers[args.diagnose_command]()


def add_diagnose_parser(commands: Any) -> None:
    parser = commands.add_parser(
        "diagnose", help="run statistical drift, friction, workflow, and session diagnostics"
    ).add_subparsers(dest="diagnose_command", required=True)

    summary_parser = parser.add_parser(
        "summary", help="high-level diagnostic summary with archetypes, errors, repos, and alerts"
    )
    summary_parser.add_argument("--days", type=int, default=30)
    summary_parser.add_argument("--harness", default="")
    summary_parser.add_argument("--repo", default="")

    drift_parser = parser.add_parser(
        "drift", help="mix-adjusted baseline vs recent drift analysis with CUSUM and EWMA charts"
    )
    drift_parser.add_argument("--model", default="")
    drift_parser.add_argument("--harness", default="")
    drift_parser.add_argument("--baseline-days", type=int, default=60)
    drift_parser.add_argument("--recent-days", type=int, default=14)
    drift_parser.add_argument("--by-effort", action="store_true")

    friction_parser = parser.add_parser(
        "friction", help="root-cause lift tables, correction kinds, chains, and wasted burn"
    )
    friction_parser.add_argument("--days", type=int, default=30)
    friction_parser.add_argument("--harness", default="")
    friction_parser.add_argument("--repo", default="")
    friction_parser.add_argument("--model", default="")

    workflows_parser = parser.add_parser(
        "workflows", help="effort payoff, wall-clock split, tool/MCP scorecards, and n-grams"
    )
    workflows_parser.add_argument("--days", type=int, default=30)
    workflows_parser.add_argument("--harness", default="")
    workflows_parser.add_argument("--repo", default="")

    session_parser = parser.add_parser(
        "session", help="annotated per-task trajectory for a single session"
    )
    session_parser.add_argument("harness", help="harness name, e.g. claude-code")
    session_parser.add_argument("session_id", help="session identifier")
