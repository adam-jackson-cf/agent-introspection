from __future__ import annotations

import argparse
from pathlib import Path
from typing import Any

from agent_introspection.cli.context import diagnostic
from agent_introspection.foundation import egress
from agent_introspection.host import doctor, report_summary


def add_doctor_parser(commands: Any) -> None:
    parser = commands.add_parser(
        "doctor",
        help="read-only checks of SigNoz, the collector, each enabled harness, the spool, "
        "the schedule, prompt labels, and the dashboard",
        description="Run read-only checks of SigNoz, the collector, each enabled harness, the "
        "spool, the schedule, prompt labels, and the dashboard. The JSON report goes to "
        "stdout; a summary of every check that is not a pass, with its fix, goes to stderr.",
    )
    parser.add_argument(
        "--live",
        action="store_true",
        help="also POST an empty OTLP/HTTP logs request to the hooks endpoint (stores nothing)",
    )
    parser.add_argument(
        "--drift",
        action="store_true",
        help="also compare each enabled producer's telemetry with its saved fingerprint",
    )


def doctor_command(args: argparse.Namespace) -> dict[str, Any]:
    options = doctor.Options(
        config_path=Path(args.config) if args.config is not None else None,
        live=args.live,
        drift=args.drift,
    )
    report = doctor.report(options, doctor.default_probes(args.scheduler, args.machine))
    for line in report_summary.doctor_lines(report):
        diagnostic(egress.redact_error_text(line))
    return report
