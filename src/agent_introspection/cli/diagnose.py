from __future__ import annotations

import argparse
import datetime as dt
import json
from collections.abc import Callable, Mapping, Sequence
from pathlib import Path
from typing import Any

from agent_introspection.cli.context import app_config
from agent_introspection.diagnosis import (
    _sql,
    extract_bridges,
    jev_actions,
    study,
    summary as diagnose,
    themes,
)
from agent_introspection.facts import classify, project_buckets, store as facts
from agent_introspection.foundation import egress

_HYGIENE_CHOICES: tuple[str, ...] = ("structural_clean", "clean_interactive")
_WINDOW_MODE_CHOICES: tuple[str, ...] = ("calendar", "active", "active_days")
_SAFETY_FAMILY_CHOICES: tuple[str, ...] = (
    "secret_exposure",
    "pii_exposure",
    "tool_refusal",
    "sensitive_access",
)
_SAFETY_TIER_CHOICES: tuple[str, ...] = (
    "compromise",
    "test_fixture_warning",
    "all",
)


def _normalize_themes_window_mode(mode: str) -> str:
    return "active_days" if mode == "active" else mode


def _write_output(path: Path | None, payload: dict[str, Any]) -> None:
    if path is None:
        return
    resolved = path.expanduser()
    resolved.parent.mkdir(parents=True, exist_ok=True)
    serialized, _ = egress.sanitize_json(payload, indent=2, sort_keys=True)
    resolved.write_text(serialized + "\n", encoding="utf-8")


def _scope_output_summary(path: Path, result: Mapping[str, Any]) -> dict[str, Any]:
    raw_buckets = result.get("buckets")
    bucket_list = raw_buckets if isinstance(raw_buckets, list) else []
    return {
        "output": str(path.expanduser()),
        "manifest_version": result.get("manifest_version"),
        "bucket_count": len(bucket_list),
        "buckets": [
            str(item.get("project_bucket", "")) for item in bucket_list if isinstance(item, Mapping)
        ],
    }


def _extract_output_summary(path: Path, result: Mapping[str, Any]) -> dict[str, Any]:
    raw_git = result.get("git")
    git_map: Mapping[str, Any] = raw_git if isinstance(raw_git, Mapping) else {}
    raw_caveats = result.get("caveats")
    raw_bridges = result.get("bridges")
    return {
        "output": str(path.expanduser()),
        "project_bucket": str(result.get("project_bucket", "")),
        "clickhouse_enriched": bool(result.get("clickhouse_enriched", False)),
        "commit_count": git_map.get("commit_count", 0),
        "bridges": sorted(str(name) for name in raw_bridges)
        if isinstance(raw_bridges, Mapping)
        else [],
        "caveat_count": len(raw_caveats) if isinstance(raw_caveats, list) else 0,
    }


def _themes_output_summary(path: Path, result: Mapping[str, Any]) -> dict[str, Any]:
    raw_packets = result.get("packets")
    packets_map: Mapping[str, Any] = raw_packets if isinstance(raw_packets, Mapping) else {}
    return {
        "output": str(path.expanduser()),
        "schema_version": result.get("schema_version"),
        "bucket_count": result.get("bucket_count", len(packets_map)),
        "buckets": sorted(str(name) for name in packets_map),
        "packet_count": sum(
            len(items) for items in packets_map.values() if isinstance(items, list)
        ),
        "jev_enabled": bool(result.get("jev_enabled", False)),
        "windows": result.get("windows", {}),
    }


def _load_extract_json(path: Path) -> dict[str, Any]:
    try:
        raw = json.loads(path.expanduser().read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError) as exc:
        raise ValueError(f"failed to read --extract-json: {exc}") from exc
    if not isinstance(raw, dict):
        raise ValueError("--extract-json must contain a JSON object")
    return raw


def _load_extract_jsons(paths: Sequence[Path]) -> list[dict[str, Any]]:
    payloads: list[dict[str, Any]] = []
    for entry in paths:
        resolved = entry.expanduser()
        candidates = (
            sorted(p for p in resolved.glob("*.json") if p.is_file())
            if resolved.is_dir()
            else [resolved]
        )
        for path in candidates:
            payloads.append(_load_extract_json(path))
    return payloads


def _extract_window_bounds(extract_data: Mapping[str, Any]) -> tuple[str | None, str | None]:
    raw_window = extract_data.get("window")
    window: Mapping[str, Any] = raw_window if isinstance(raw_window, Mapping) else {}
    since = window.get("since")
    until = window.get("until")
    if not until:
        block = extract_data.get("fault_linkage")
        if isinstance(block, Mapping):
            until = block.get("observation_cutoff")
    return (
        since if isinstance(since, str) and since.strip() else None,
        until if isinstance(until, str) and until.strip() else None,
    )


def _merge_window_bound(
    name: str,
    cli_value: str | None,
    extract_values: Sequence[str],
    *,
    pick_max: bool,
) -> str | None:
    end_of_day = name == "until"
    if cli_value is not None:
        try:
            canon_cli = extract_bridges.canonicalize_iso_bound(
                cli_value, end_of_day=end_of_day, field_name=f"--{name}"
            )
        except ValueError as exc:
            raise ValueError(f"--{name} must be an ISO-8601 timestamp: {cli_value!r}") from exc
        cli_epoch = themes.parse_iso_utc(canon_cli)
        for extract_value in extract_values:
            try:
                canon_ext = extract_bridges.canonicalize_iso_bound(
                    extract_value, end_of_day=end_of_day, field_name=name
                )
                ext_epoch = themes.parse_iso_utc(canon_ext)
            except ValueError:
                ext_epoch = themes.parse_iso_utc(extract_value)
            if ext_epoch != cli_epoch:
                raise ValueError(
                    f"--{name} {cli_value!r} does not match --extract-json window "
                    f"{name} {extract_value!r}"
                )
        return canon_cli
    parsed = []
    for val in extract_values:
        try:
            canon = extract_bridges.canonicalize_iso_bound(
                val, end_of_day=end_of_day, field_name=name
            )
            epoch = themes.parse_iso_utc(canon)
        except ValueError:
            epoch = themes.parse_iso_utc(val)
            canon = val
        if epoch is not None:
            parsed.append((epoch, canon))
    if not parsed:
        return extract_values[0] if extract_values else None
    chosen = max(parsed, key=lambda item: item[0]) if pick_max else min(parsed, key=lambda i: i[0])
    return chosen[1]


def _resolve_themes_window(
    args: argparse.Namespace, extract_payloads: Sequence[Mapping[str, Any]]
) -> tuple[str | None, str | None]:
    sinces: list[str] = []
    untils: list[str] = []
    for payload in extract_payloads:
        ext_since, ext_until = _extract_window_bounds(payload)
        if ext_since is not None:
            sinces.append(ext_since)
        if ext_until is not None:
            untils.append(ext_until)
    return (
        _merge_window_bound("since", args.since, sinces, pick_max=False),
        _merge_window_bound("until", args.until, untils, pick_max=True),
    )


def _parse_as_of(raw: str | None) -> dt.date | None:
    if raw is None:
        return None
    try:
        return dt.date.fromisoformat(raw.strip())
    except ValueError as exc:
        raise ValueError(f"--as-of must be an ISO date (YYYY-MM-DD): {raw!r}") from exc


def _jev_unavailable_caveat(message: str) -> dict[str, str]:
    return {"code": "jev_unavailable", "severity": "warning", "message": message}


def _build_jev_runner(
    args: argparse.Namespace,
) -> tuple[themes.JevSliceRunner | None, list[dict[str, str]], list[str]]:
    if not args.run_jev:
        return None, [], []
    config = app_config(args)
    access = getattr(args, "typesafe", classify.SYSTEM_TYPESAFE)
    try:
        key = classify.api_key(config.labels_typesafe_key_command, access=access)
    except classify.JevUnavailableError as exc:
        return None, [_jev_unavailable_caveat(str(exc))], []

    evaluator = getattr(args, "jev_evaluator", jev_actions.evaluate_flagged_slice)
    rejected_key_reasons: list[str] = []

    def _runner(action_id: str, items: Sequence[Mapping[str, Any]]) -> Mapping[str, Any]:
        if not rejected_key_reasons:
            try:
                return evaluator(action_id, items, key=key)
            except classify.JevUnavailableError as exc:
                rejected_key_reasons.append(str(exc))
        return {"action_id": action_id, "status": "unavailable", "reason": rejected_key_reasons[0]}

    return _runner, [], rejected_key_reasons


def _run_scope(args: argparse.Namespace) -> dict[str, Any]:
    config = app_config(args)
    run = facts.runner(config, args.machine.clickhouse)
    result = study.scope_study(
        run,
        search_roots=tuple(args.search_root or ()),
        overrides_path=args.overrides,
        days=args.days,
        include_history=not args.no_history,
    )
    if args.output is not None:
        _write_output(args.output, result)
        return _scope_output_summary(args.output, result)
    return result


def _run_extract(args: argparse.Namespace) -> dict[str, Any]:
    run: facts.SqlRunner | None = None
    if not args.offline:
        config = app_config(args)
        run = facts.runner(config, args.machine.clickhouse)
    result = study.extract(
        args.repo,
        bucket=args.bucket,
        since=args.since,
        until=args.until,
        max_commits=args.max_commits,
        run=run,
        agent_rails_logs=tuple(args.agent_rails_log or ()),
        jev_audit_dir=args.jev_audit_dir,
        session_jsonls=tuple(args.session_jsonl or ()),
        session_harness=args.session_harness,
        include_gh=args.include_gh,
        gh_repo=args.gh_repo,
    )
    if args.output is not None:
        _write_output(args.output, result)
        return _extract_output_summary(args.output, result)
    return result


def _run_themes(args: argparse.Namespace) -> dict[str, Any]:
    config = app_config(args)
    run = facts.runner(config, args.machine.clickhouse)
    extract_paths = [Path(p) for p in (args.extract_json or ())]
    extract_payloads = _load_extract_jsons(extract_paths)
    since, until = _resolve_themes_window(args, extract_payloads)
    as_of = _parse_as_of(args.as_of)
    jev_runner, caveats, jev_unavailable = _build_jev_runner(args)
    result = study.theme_packets(
        run,
        bucket=args.bucket,
        bucket_class=args.bucket_class or "",
        include_unattributed=args.include_unattributed,
        theme_ids=tuple(args.theme or ()),
        days=args.days,
        recent_days=args.recent_days,
        prior_days=args.prior_days,
        window_mode=_normalize_themes_window_mode(args.window_mode),
        harness=args.harness,
        since=since,
        until=until,
        hygiene=args.hygiene or "",
        extract_jsons=extract_paths or None,
        as_of=as_of,
        jev_runner=jev_runner,
        extra_caveats=caveats,
        portfolio=bool(getattr(args, "portfolio", False)),
        safety_families=tuple(getattr(args, "family", None) or ()),
        exclude_pii=bool(getattr(args, "exclude_pii", False)),
        safety_tier=str(getattr(args, "tier", "all") or "all"),
    )
    if jev_unavailable:
        caveat = _jev_unavailable_caveat(f"Jev stopped mid-run: {jev_unavailable[0]}")
        for bucket_packets in result["packets"].values():
            for packet in bucket_packets:
                packet["data_caveats"].append(dict(caveat))
    if args.output is not None:
        _write_output(args.output, result)
        return _themes_output_summary(args.output, result)
    return result


def diagnose_command(args: argparse.Namespace) -> dict[str, Any]:
    v2_handlers: dict[str, Callable[[argparse.Namespace], dict[str, Any]]] = {
        "scope": _run_scope,
        "extract": _run_extract,
        "themes": _run_themes,
    }
    v2_handler = v2_handlers.get(args.diagnose_command)
    if v2_handler is not None:
        return v2_handler(args)

    config = app_config(args)
    run = facts.runner(config, args.machine.clickhouse)
    handlers: dict[str, Callable[[], dict[str, Any]]] = {
        "summary": lambda: diagnose.summary(
            run,
            days=args.days,
            harness=args.harness,
            bucket=args.bucket,
            bucket_class=args.bucket_class or "",
            include_unattributed=args.include_unattributed,
            include_all_classes=args.include_all_classes,
            window_mode=_normalize_themes_window_mode(
                getattr(args, "window_mode", "calendar") or "calendar"
            ),
        ),
        "drift": lambda: diagnose.drift(
            run,
            model=args.model,
            harness=args.harness,
            bucket=args.bucket,
            bucket_class=args.bucket_class or "",
            include_unattributed=args.include_unattributed,
            include_all_classes=args.include_all_classes,
            baseline_days=args.baseline_days,
            recent_days=args.recent_days,
            by_effort=args.by_effort,
        ),
        "session": lambda: diagnose.session(
            run,
            harness=args.harness,
            session_id=args.session_id,
            safety_page=diagnose.SafetyPage(
                limit=args.safety_limit,
                offset=args.safety_offset,
                family=args.safety_family,
                tier=getattr(args, "safety_tier", ""),
            ),
        ),
    }
    return handlers[args.diagnose_command]()


def _add_bucket_filter_args(parser: Any) -> None:
    parser.add_argument("--bucket", default="", help="filter by project_bucket")
    parser.add_argument(
        "--bucket-class",
        choices=project_buckets.BUCKET_CLASS_FILTER_CHOICES,
        default=None,
        help=(
            "filter by activity category "
            "(code_generation, prose_generation, sandbox_automation, all) or bucket_class"
        ),
    )
    parser.add_argument(
        "--include-unattributed",
        action="store_true",
        help="include unattributed buckets alongside the selected class or category filter",
    )
    parser.add_argument(
        "--include-all-classes",
        action="store_true",
        help=(
            "include non-interactive bucket classes "
            f"({', '.join(_sql.NON_INTERACTIVE_BUCKET_CLASSES)})"
        ),
    )


def _add_v2_parsers(parser: Any) -> None:
    scope_parser = parser.add_parser(
        "scope",
        help="Stage 0 scoping: inventory project buckets, tiers, and AE-18 baselines",
    )
    scope_parser.add_argument("--search-root", action="append", type=Path, default=[])
    scope_parser.add_argument("--overrides", type=Path, default=None)
    scope_parser.add_argument("--days", type=int, default=None)
    scope_parser.add_argument("--no-history", action="store_true")
    scope_parser.add_argument("--output", type=Path, default=None)

    extract_parser = parser.add_parser(
        "extract",
        help="Stage 1 external anchor extraction: git/AST, AE-18, AE-16 fault linkage, and bridges",
    )
    extract_parser.add_argument("--repo", type=Path, required=True)
    extract_parser.add_argument("--bucket", default="")
    extract_parser.add_argument("--since", default=None)
    extract_parser.add_argument("--until", default=None)
    extract_parser.add_argument("--max-commits", type=int, default=200)
    extract_parser.add_argument("--agent-rails-log", action="append", type=Path, default=[])
    extract_parser.add_argument("--jev-audit-dir", type=Path, default=None)
    extract_parser.add_argument("--session-jsonl", action="append", type=Path, default=[])
    extract_parser.add_argument("--session-harness", default="claude-code")
    extract_parser.add_argument("--include-gh", action="store_true")
    extract_parser.add_argument("--gh-repo", default=None)
    extract_parser.add_argument("--offline", action="store_true")
    extract_parser.add_argument("--output", type=Path, default=None)

    themes_parser = parser.add_parser(
        "themes",
        help="Stage 2 deterministic TH-01..TH-13 theme packets with AE-19 trend gating",
    )
    themes_parser.add_argument("--bucket", default="")
    themes_parser.add_argument(
        "--bucket-class",
        choices=project_buckets.BUCKET_CLASS_FILTER_CHOICES,
        default=None,
        help=(
            "filter by activity category "
            "(code_generation, prose_generation, sandbox_automation, all) or bucket_class"
        ),
    )
    themes_parser.add_argument(
        "--include-unattributed",
        action="store_true",
        help="include unattributed buckets alongside the selected class or category filter",
    )
    themes_parser.add_argument("--theme", action="append", default=[])
    themes_parser.add_argument("--harness", default="")
    themes_parser.add_argument("--hygiene", choices=_HYGIENE_CHOICES, default=None)
    themes_parser.add_argument("--as-of", default=None)
    themes_parser.add_argument("--days", type=int, default=90)
    themes_parser.add_argument("--recent-days", type=int, default=14)
    themes_parser.add_argument("--prior-days", type=int, default=42)
    themes_parser.add_argument("--window-mode", choices=_WINDOW_MODE_CHOICES, default="calendar")
    themes_parser.add_argument("--since", default=None)
    themes_parser.add_argument("--until", default=None)
    themes_parser.add_argument("--extract-json", action="append", type=Path, default=[])
    themes_parser.add_argument("--run-jev", action="store_true")
    themes_parser.add_argument(
        "--portfolio",
        action="store_true",
        help="include portfolio-wide 11-theme health trends and Best/Worst project pockets",
    )
    themes_parser.add_argument(
        "--family",
        action="append",
        choices=_SAFETY_FAMILY_CHOICES,
        default=[],
        help="filter TH-13 safety events to specific event_family value(s)",
    )
    themes_parser.add_argument(
        "--exclude-pii",
        action="store_true",
        help="exclude pii_exposure events from TH-13 safety tables",
    )
    themes_parser.add_argument(
        "--tier",
        choices=_SAFETY_TIER_CHOICES,
        default="all",
        help="filter TH-13 safety events by exposure_tier (compromise, test_fixture_warning, all)",
    )
    themes_parser.add_argument("--output", type=Path, default=None)


def add_diagnose_parser(commands: Any) -> None:
    parser = commands.add_parser(
        "diagnose",
        help="run rollup summaries, PCA Q + MEWMA drift checks, session trajectories, and studies",
    ).add_subparsers(dest="diagnose_command", required=True)

    summary_parser = parser.add_parser(
        "summary",
        help="rollup-backed diagnostic summary with AE-19 bucket trends and PCA Q + MEWMA alerts",
    )
    summary_parser.add_argument("--days", type=int, default=30)
    summary_parser.add_argument("--harness", default="")
    summary_parser.add_argument(
        "--window-mode",
        choices=_WINDOW_MODE_CHOICES,
        default="calendar",
        help="trend window mode (calendar or active/active_days)",
    )
    _add_bucket_filter_args(summary_parser)

    drift_parser = parser.add_parser(
        "drift",
        help="PCA Q + MEWMA and Stop-hook drift analysis with structural-clean filters",
    )
    drift_parser.add_argument("--model", default="")
    drift_parser.add_argument("--harness", default="")
    _add_bucket_filter_args(drift_parser)
    drift_parser.add_argument("--baseline-days", type=int, default=60)
    drift_parser.add_argument("--recent-days", type=int, default=14)
    drift_parser.add_argument("--by-effort", action="store_true")

    session_parser = parser.add_parser(
        "session", help="annotated Facts v2 per-task trajectory for a single session"
    )
    session_parser.add_argument("harness", help="harness name, e.g. claude-code")
    session_parser.add_argument("session_id", help="session identifier")
    session_parser.add_argument(
        "--safety-limit",
        type=int,
        default=100,
        help="maximum safety events returned per page (full counts always computed)",
    )
    session_parser.add_argument(
        "--safety-offset",
        type=int,
        default=0,
        help="offset into the session's chronological safety events for pagination",
    )
    session_parser.add_argument(
        "--safety-family",
        choices=_SAFETY_FAMILY_CHOICES,
        default="",
        help="filter returned safety events to a single event_family",
    )
    session_parser.add_argument(
        "--safety-tier",
        choices=_SAFETY_TIER_CHOICES,
        default="",
        help=(
            "filter returned safety events by exposure_tier (compromise, test_fixture_warning, all)"
        ),
    )

    _add_v2_parsers(parser)
