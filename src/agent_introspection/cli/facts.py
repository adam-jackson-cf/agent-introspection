from __future__ import annotations

import argparse
import json
from collections.abc import Callable
from pathlib import Path
from typing import Any

from agent_introspection.cli.context import app_config, diagnostic
from agent_introspection.facts import (
    backup as facts_backup,
    classify,
    error_clustering,
    invariants as facts_invariants,
    store as facts,
    trace_import,
    trace_import_rows,
)
from agent_introspection.foundation import egress
from agent_introspection.foundation.config import AppConfig, load_config
from agent_introspection.host import schedule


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


def _build_import_options(args: argparse.Namespace) -> trace_import.ImportOptions:
    raw_harnesses: list[str] = list(args.harness or [])
    sources = tuple(trace_import.parse_source_arg(item) for item in (args.source or []))
    if raw_harnesses:
        harnesses = tuple(
            dict.fromkeys(trace_import_rows.normalize_harness_name(h) for h in raw_harnesses)
        )
    elif sources and args.no_defaults:
        harnesses = tuple(dict.fromkeys(src.harness for src in sources))
    else:
        harnesses = trace_import_rows.SUPPORTED_HARNESSES
    return trace_import.ImportOptions(
        harnesses=harnesses,
        sources=sources,
        use_defaults=not bool(args.no_defaults),
        days=args.days,
        since=args.since,
        until=args.until,
        max_files_per_harness=max(0, int(args.max_files)),
        host_name=args.host,
        dry_run=bool(args.dry_run),
        include_existing=bool(args.include_existing),
        refresh=not bool(args.no_refresh),
    )


def _import_command(args: argparse.Namespace) -> dict[str, Any]:
    options = _build_import_options(args)
    if args.discover:
        return trace_import.discover_sources(options)
    config = app_config(args)
    run = facts.runner(config, args.machine.clickhouse)
    return trace_import.import_traces(run, options, progress=diagnostic)


def facts_command(args: argparse.Namespace) -> dict[str, Any]:
    if args.facts_command == "schedule":
        return _schedule_command(args)
    if args.facts_command == "import":
        return _import_command(args)
    config = app_config(args)
    run = facts.runner(config, args.machine.clickhouse)
    handlers: dict[str, Callable[[], dict[str, Any]]] = {
        "verify": lambda: (
            facts_invariants.verify_invariants(run, days=args.days)
            if args.invariants
            else (
                facts.compare(run) if args.compare else facts.verify(run, config.harnesses_enabled)
            )
        ),
        "install": lambda: facts.install(run, config.harnesses_enabled),
        "refresh": lambda: facts.refresh_named(run, args.refresher),
        "backfill": lambda: facts.backfill(run, days=args.days, progress=diagnostic),
        "sync": lambda: _sync(args, run),
        "classify": lambda: _labels(
            run,
            config,
            args.typesafe,
            options=(args.days, args.limit, args.relabel),
            retry_failed=bool(args.retry_failed),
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
    access: classify.TypeSafeAccess,
    *,
    options: tuple[int, int, bool] = (2, 60, False),
    retry_failed: bool = False,
) -> dict[str, Any]:
    days, limit, relabel = options
    command = config.labels_typesafe_key_command
    if command is None:
        return {"status": "off", "reason": "no [labels] typesafe_key_command (optional)"}
    try:
        return classify.run(
            run,
            days=days,
            limit=limit,
            key=lambda: classify.api_key(command, access),
            post=lambda body, key: classify.http_poster(body, key, access),
            relabel=relabel,
            retry_failed=retry_failed,
        )
    except classify.JevUnavailableError as exc:
        diagnostic(egress.redact_error_text(f"prompt labels skipped: {exc}"))
        return {"status": "skipped", "reason": str(exc)}


_LOADER = "load_hook_events"


def _load_spooled(run: facts.SqlRunner) -> None:
    run(f"SYSTEM REFRESH VIEW {facts.DATABASE}.{_LOADER}")
    run(f"SYSTEM WAIT VIEW {facts.DATABASE}.{_LOADER}")


def _sync(args: argparse.Namespace, run: facts.SqlRunner) -> dict[str, Any]:
    config = app_config(args)
    _load_spooled(run)
    labels = _labels(
        run, config, args.typesafe, retry_failed=bool(getattr(args, "retry_failed", False))
    )
    return {
        "labels": labels,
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
    verify.add_argument(
        "--invariants",
        action="store_true",
        help="run read-only live data-invariant checks across snapshots and rollups",
    )
    verify.add_argument("--days", type=int, default=facts_invariants.DEFAULT_INVARIANT_DAYS)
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
    sync = facts_parser.add_parser("sync")
    sync.add_argument(
        "--log",
        action="store_true",
        help="log the summary and errors to the rotated, timestamped sync log (scheduled job)",
    )
    sync.add_argument(
        "--retry-failed",
        action="store_true",
        help="retry prompts exhausted with request_failed at the current rubric version",
    )
    classify_parser = facts_parser.add_parser("classify", help="label exported prompts now")
    classify_parser.add_argument("--days", type=int, default=2)
    classify_parser.add_argument("--limit", type=int, default=60)
    classify_parser.add_argument(
        "--relabel",
        action="store_true",
        help="relabel prompts classified under older classifier or question versions",
    )
    classify_parser.add_argument(
        "--retry-failed",
        action="store_true",
        help="retry prompts exhausted with request_failed at the current rubric version",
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
    _add_import_parser(facts_parser)


def _add_import_parser(facts_parser: Any) -> None:
    imp = facts_parser.add_parser(
        "import",
        help="discover, preview, or import existing local harness trace files into ClickHouse",
    )
    imp.add_argument(
        "--discover",
        action="store_true",
        help="inspect candidate trace directories and report file counts and date spans only",
    )
    imp.add_argument(
        "--dry-run",
        action="store_true",
        help="parse selected trace files and report import counts without writing to ClickHouse",
    )
    imp.add_argument(
        "--harness",
        action="append",
        default=[],
        help="harness to include (repeatable: claude-code, codex, oh-my-pi, antigravity-cli)",
    )
    imp.add_argument(
        "--source",
        action="append",
        default=[],
        help=(
            "agreed source path as <harness>=<path> (repeatable; overrides defaults for harness)"
        ),
    )
    imp.add_argument(
        "--no-defaults",
        action="store_true",
        help="only use explicit --source paths and never fall back to default harness directories",
    )
    imp.add_argument(
        "--days",
        type=int,
        default=trace_import.DEFAULT_DAYS,
        help="lookback window in UTC days (default: 30; pass 0 for all history)",
    )
    imp.add_argument(
        "--since", default=None, help="inclusive UTC start date (YYYY-MM-DD or ISO-8601)"
    )
    imp.add_argument(
        "--until", default=None, help="inclusive UTC end date (YYYY-MM-DD or ISO-8601)"
    )
    imp.add_argument(
        "--max-files",
        type=int,
        default=0,
        help="optional cap on newest files imported per harness (0 = unlimited)",
    )
    imp.add_argument(
        "--host", default=None, help="override host attribution tag (default: local host)"
    )
    imp.add_argument(
        "--include-existing",
        action="store_true",
        help=("also re-import sessions already present in introspection.spans/logs (idempotent)"),
    )
    imp.add_argument(
        "--no-refresh",
        action="store_true",
        help="skip snapshot and daily rollup refreshes after importing rows",
    )
