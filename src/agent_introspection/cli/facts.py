from __future__ import annotations

import argparse
import json
import sqlite3
from collections.abc import Callable
from pathlib import Path
from typing import Any

from agent_introspection import (
    classify,
    error_clustering,
    evaluation,
    facts,
    facts_backup,
    findings,
    schedule,
    spool,
)
from agent_introspection.cli.common import app_config, diagnostic, open_store
from agent_introspection.config import AppConfig, ConfigurationError, load_config


def _schedule_command(args: argparse.Namespace) -> dict[str, Any]:
    if args.schedule_command == "install":
        config = Path(args.config).expanduser().resolve() if args.config else None
        load_config(config)
        return schedule.schedule_install(config, args.scheduler)
    handlers: dict[str, Callable[[schedule.SchedulerHost], dict[str, Any]]] = {
        "remove": schedule.schedule_remove,
        "status": schedule.schedule_status,
    }
    return handlers[args.schedule_command](args.scheduler)


def facts_command(args: argparse.Namespace) -> dict[str, Any]:
    if args.facts_command == "schedule":
        return _schedule_command(args)
    config = app_config(args)
    run = facts.runner(config, args.machine.clickhouse)
    handlers: dict[str, Callable[[], dict[str, Any]]] = {
        "verify": lambda: (
            facts.compare(run) if args.compare else facts.verify(run, config.harnesses_enabled)
        ),
        "install": lambda: _install(args, config, run),
        "refresh": lambda: facts.refresh_named(run, args.refresher),
        "backfill": lambda: facts.backfill(run, days=args.days, progress=diagnostic),
        "findings": lambda: _findings(args, run),
        "sync": lambda: _sync(args, run),
        "classify": lambda: _labels(
            run, config, args.openrouter, options=(args.days, args.limit, args.relabel)
        ),
        "status": lambda: facts.status(run),
        "backup": lambda: facts_backup.backup(
            run,
            Path(args.dir).expanduser() if args.dir else facts_backup.default_backup_dir(),
            older_than_days=args.older_than_days,
        ),
        "restore": lambda: facts_backup.restore(run, Path(args.dir).expanduser()),
        "cluster-errors": lambda: _cluster_errors(args, run),
    }
    return handlers[args.facts_command]()


def _install(args: argparse.Namespace, config: AppConfig, run: facts.SqlRunner) -> dict[str, Any]:
    try:
        result = facts.install(run, config.harnesses_enabled)
    except Exception:
        try:
            open_store(args).close()
        except (ConfigurationError, sqlite3.Error, OSError) as store_error:
            diagnostic(f"workflow store setup also failed: {store_error}")
        raise
    open_store(args).close()
    return result


def _findings(args: argparse.Namespace, run: facts.SqlRunner) -> dict[str, Any]:
    connection = open_store(args)
    try:
        return findings.refresh(run, connection)
    finally:
        connection.close()


def _cluster_errors(args: argparse.Namespace, run: facts.SqlRunner) -> dict[str, Any]:
    days = max(1, int(args.days))
    category_filter = "" if args.all_categories else "AND error_category = 'other_error'"
    sql = (
        "SELECT failure_signature, command_head, error_category, harness, project_bucket, "
        "toUInt64(count()) AS n "
        f"FROM {facts.DATABASE}.tool_calls_snapshot "
        f"WHERE outcome IN ('failed', 'policy_blocked') AND failure_signature != '' "
        f"AND ts >= now64(9) - INTERVAL {days} DAY {category_filter} "
        "GROUP BY failure_signature, command_head, error_category, harness, project_bucket "
        "FORMAT JSONEachRow"
    )
    records = [
        error_clustering.ErrorRecord(
            signature=str(row.get("failure_signature") or ""),
            count=int(row.get("n") or 1),
            command_head=str(row.get("command_head") or ""),
            error_category=str(row.get("error_category") or "other_error"),
            harness=str(row.get("harness") or ""),
            project_bucket=str(row.get("project_bucket") or ""),
        )
        for line in run(sql).splitlines()
        if line.strip()
        for row in (json.loads(line),)
    ]
    return error_clustering.summarize_error_clusters(
        records,
        similarity_threshold=float(args.threshold),
        min_cluster_count=int(args.min_count),
        max_clusters=int(args.max_clusters),
    )


def _labels(
    run: facts.SqlRunner,
    config: AppConfig,
    access: classify.OpenRouterAccess,
    *,
    options: tuple[int, int, bool] = (2, 60, False),
) -> dict[str, Any]:
    days, limit, relabel = options
    command = config.labels_openrouter_key_command
    if command is None:
        return {"status": "off", "reason": "no [labels] openrouter_key_command (optional)"}
    try:
        return classify.run(
            run,
            days=days,
            limit=limit,
            key=lambda: classify.api_key(command, access),
            post=lambda body, key: classify.http_poster(body, key, access),
            relabel=relabel,
        )
    except classify.JevUnavailableError as exc:
        diagnostic(f"prompt labels skipped: {exc}")
        return {"status": "skipped", "reason": str(exc)}


_LOADER = "load_hook_events"


def _load_spooled(run: facts.SqlRunner) -> None:
    run(f"SYSTEM REFRESH VIEW {facts.DATABASE}.{_LOADER}")
    run(f"SYSTEM WAIT VIEW {facts.DATABASE}.{_LOADER}")


def _sync(args: argparse.Namespace, run: facts.SqlRunner) -> dict[str, Any]:
    config = app_config(args)
    shipped = spool.sync(config, access=args.machine.spool)
    _load_spooled(run)
    labels = _labels(run, config, args.openrouter)
    connection = open_store(args)
    try:
        refreshed = findings.refresh(run, connection)
        evaluated = evaluation.evaluate_due(run, connection)
    finally:
        connection.close()
    return {
        "spool": shipped,
        "labels": labels,
        "findings": refreshed,
        "evaluations": evaluated,
    }


def add_facts_parser(commands: Any) -> None:
    facts_parser = commands.add_parser("facts").add_subparsers(dest="facts_command", required=True)
    verify = facts_parser.add_parser(
        "verify", help="build the store in a scratch database to check every statement"
    )
    verify.add_argument(
        "--compare",
        action="store_true",
        help="rebuild the live snapshots and check each matches a full read of its view",
    )
    facts_parser.add_parser("install")
    refresh = facts_parser.add_parser(
        "refresh", help="refresh and wait for one loader or snapshot refresher now"
    )
    refresh.add_argument(
        "refresher", help="a name from `facts status`, e.g. refresh_tool_calls_recent"
    )
    backfill = facts_parser.add_parser("backfill")
    backfill.add_argument("--days", type=int, default=90)
    facts_parser.add_parser("status")
    facts_parser.add_parser("findings")
    sync = facts_parser.add_parser("sync")
    sync.add_argument(
        "--log",
        action="store_true",
        help="log the summary and errors to the rotated, timestamped sync log (scheduled job)",
    )
    classify_parser = facts_parser.add_parser("classify", help="label exported prompts now")
    classify_parser.add_argument("--days", type=int, default=2)
    classify_parser.add_argument("--limit", type=int, default=60)
    classify_parser.add_argument(
        "--relabel",
        action="store_true",
        help="relabel prompts classified under older classifier or question versions",
    )
    schedule = facts_parser.add_parser("schedule").add_subparsers(
        dest="schedule_command", required=True
    )
    for action in ("install", "remove", "status"):
        schedule.add_parser(action)
    backup_parser = facts_parser.add_parser(
        "backup", help="export raw introspection history older than a retention cutoff"
    )
    backup_parser.add_argument(
        "--dir",
        default=None,
        help="target backup directory (default: ~/.local/share/agent-introspection/backups)",
    )
    backup_parser.add_argument(
        "--older-than-days",
        type=int,
        default=facts_backup.DEFAULT_RETENTION_DAYS,
        help="export rows older than this many days (default: 90)",
    )
    restore_parser = facts_parser.add_parser(
        "restore", help="restore raw introspection tables from a backup directory"
    )
    restore_parser.add_argument(
        "--dir",
        required=True,
        help="source backup directory containing manifest.json",
    )
    cluster_parser = facts_parser.add_parser(
        "cluster-errors", help="cluster sanitized tool failure signatures locally"
    )
    cluster_parser.add_argument("--days", type=int, default=30)
    cluster_parser.add_argument(
        "--min-count", type=int, default=error_clustering.DEFAULT_MIN_CLUSTER_COUNT
    )
    cluster_parser.add_argument(
        "--max-clusters", type=int, default=error_clustering.DEFAULT_MAX_CLUSTERS
    )
    cluster_parser.add_argument(
        "--threshold", type=float, default=error_clustering.DEFAULT_SIMILARITY_THRESHOLD
    )
    cluster_parser.add_argument("--all-categories", action="store_true")


def add_spool_parser(commands: Any) -> None:
    spool_parser = commands.add_parser(
        "spool", help="ship this machine's records to the OTLP route"
    ).add_subparsers(dest="spool_command", required=True)
    spool_parser.add_parser("sync", help="record spool status and send the spool")
    spool_parser.add_parser("status", help="count pending and rejected spool files (read-only)")


def spool_command(args: argparse.Namespace) -> dict[str, Any]:
    if args.spool_command == "status":
        return {
            "pending": spool.backlog(),
            "rejected": spool.rejected_count(),
            **spool.read_state(),
        }
    return spool.sync(app_config(args), access=args.machine.spool)
