from __future__ import annotations

import argparse
import os
import shutil
from collections.abc import Sequence
from functools import partial
from pathlib import Path
from typing import Any

from agent_introspection import (
    cli_common,
    dashboard_service,
    doctor,
    doctor_harness,
    facts,
    producers,
    report_summary,
    schedule,
    signoz_detect,
)
from agent_introspection.cli_common import diagnostic

MachineAccess = cli_common.MachineAccess
SYSTEM_MACHINE = cli_common.SYSTEM_MACHINE


def _drift_report(
    run: facts.SqlRunner, saved_dir: Path | None, services: Sequence[str]
) -> dict[str, Any]:
    return producers.drift_report(run, saved_dir or producers.fingerprint_dir(), services)


def default_probes(
    scheduler: schedule.SchedulerHost = schedule.SYSTEM_HOST,
    machine: MachineAccess = SYSTEM_MACHINE,
) -> doctor.Probes:
    return doctor.Probes(
        connect=partial(facts.runner, access=machine.clickhouse),
        tcp_open=partial(doctor.tcp_open, network=machine.network),
        post_json=partial(doctor.post_json, network=machine.network),
        http_get=partial(doctor.http_get, network=machine.network),
        schedule_status=lambda: schedule.schedule_status(scheduler),
        spool_sync_status=lambda: schedule.spool_sync_status(scheduler),
        dashboard_status=lambda: dashboard_service.status(scheduler),
        detect=partial(signoz_detect.detect, access=machine.signoz),
        drift_report=_drift_report,
        harness=doctor_harness.HarnessProbes(
            which=shutil.which,
            version=machine.version,
            environ=os.environ,
            home=Path.home(),
        ),
    )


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
    report = doctor.report(options, default_probes(args.scheduler, args.machine))
    for line in report_summary.doctor_lines(report):
        diagnostic(line)
    return report
