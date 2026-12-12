from __future__ import annotations

import argparse
from typing import Any

from agent_introspection.cli.context import app_config
from agent_introspection.facts import probes, store as facts


def add_probe_parser(commands: Any) -> None:
    probe_parser = commands.add_parser(
        "probe",
        help="run transparent local micro-canary probes and compare history",
    ).add_subparsers(dest="probe_command", required=True)

    probe_parser.add_parser(
        "list",
        help="list available probes, suite version, and dimensions (offline)",
    )

    run_parser = probe_parser.add_parser(
        "run",
        help="run one or all probes against a harness",
    )
    run_parser.add_argument(
        "--harness",
        required=True,
        choices=probes.HARNESSES,
        help="target harness adapter",
    )
    run_parser.add_argument("--model", default="", help="optional model override")
    run_parser.add_argument("--effort", default="", help="optional reasoning effort override")
    run_parser.add_argument("--probe", default="", help="run only a single probe by ID")
    run_parser.add_argument(
        "--dry-run",
        action="store_true",
        help="materialize fixtures and verify baseline grades without invoking a harness",
    )
    run_parser.add_argument(
        "--no-store",
        action="store_true",
        help="do not store probe run results in ClickHouse",
    )

    history_parser = probe_parser.add_parser(
        "history",
        help="summarize stored probe runs and recent vs baseline deltas",
    )
    history_parser.add_argument("--days", type=int, default=90)
    history_parser.add_argument("--harness", default="")
    history_parser.add_argument("--model", default="")
    history_parser.add_argument("--probe", default="")


def _run_command(args: argparse.Namespace) -> dict[str, Any]:
    run_config = probes.ProbeRunConfig(
        harness=args.harness,
        model=args.model,
        effort=args.effort,
        probe_id=args.probe,
        dry_run=bool(args.dry_run),
    )
    run_sql: facts.SqlRunner | None = None
    if not run_config.dry_run and not args.no_store:
        config = app_config(args)
        run_sql = facts.runner(config, args.machine.clickhouse)
    executor: probes.Executor | None = getattr(args, "probe_executor", None)
    return probes.run_probes(run_config, executor=executor, run_sql=run_sql)


def _history_command(args: argparse.Namespace) -> dict[str, Any]:
    config = app_config(args)
    run_sql = facts.runner(config, args.machine.clickhouse)
    return probes.history(
        run_sql,
        days=args.days,
        harness=args.harness,
        model=args.model,
        probe_id=args.probe,
    )


def probe_command(args: argparse.Namespace) -> dict[str, Any]:
    if args.probe_command == "list":
        return probes.list_probes()
    if args.probe_command == "run":
        return _run_command(args)
    if args.probe_command == "history":
        return _history_command(args)
    raise ValueError(f"unknown probe subcommand: {args.probe_command!r}")
