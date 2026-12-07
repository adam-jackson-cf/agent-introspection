from __future__ import annotations

import argparse
import json
from collections.abc import Callable, Mapping, Sequence
from pathlib import Path
from typing import Any

from agent_introspection import classify, diagnose, facts
from agent_introspection.analysis import jev_actions, study, themes
from agent_introspection.cli.common import app_config


def _write_output(path: Path | None, payload: dict[str, Any]) -> None:
    if path is None:
        return
    resolved = path.expanduser()
    resolved.parent.mkdir(parents=True, exist_ok=True)
    resolved.write_text(json.dumps(payload, indent=2, sort_keys=True) + "\n", encoding="utf-8")


def _load_extract_json(path: Path | None) -> dict[str, Any] | None:
    if path is None:
        return None
    try:
        raw = json.loads(path.expanduser().read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError) as exc:
        raise ValueError(f"failed to read --extract-json: {exc}") from exc
    if not isinstance(raw, dict):
        raise ValueError("--extract-json must contain a JSON object")
    return raw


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


def _merge_window_bound(name: str, cli_value: str | None, extract_value: str | None) -> str | None:
    if cli_value is None:
        return extract_value
    cli_epoch = themes.parse_iso_utc(cli_value)
    if cli_epoch is None:
        raise ValueError(f"--{name} must be an ISO-8601 timestamp: {cli_value!r}")
    if extract_value is not None and themes.parse_iso_utc(extract_value) != cli_epoch:
        raise ValueError(
            f"--{name} {cli_value!r} does not match --extract-json window {name} {extract_value!r}"
        )
    return cli_value


def _resolve_themes_window(
    args: argparse.Namespace, extract_data: Mapping[str, Any] | None
) -> tuple[str | None, str | None]:
    extract_since, extract_until = (
        _extract_window_bounds(extract_data) if extract_data is not None else (None, None)
    )
    return (
        _merge_window_bound("since", args.since, extract_since),
        _merge_window_bound("until", args.until, extract_until),
    )


def _jev_unavailable_caveat(message: str) -> dict[str, str]:
    return {"code": "jev_unavailable", "severity": "warning", "message": message}


def _build_jev_runner(
    args: argparse.Namespace,
) -> tuple[themes.JevSliceRunner | None, list[dict[str, str]], list[str]]:
    if not args.run_jev:
        return None, [], []
    config = app_config(args)
    access = getattr(args, "openrouter", classify.SYSTEM_OPENROUTER)
    try:
        key = classify.api_key(config.labels_openrouter_key_command, access=access)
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
    _write_output(args.output, result)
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
    _write_output(args.output, result)
    return result


def _run_themes(args: argparse.Namespace) -> dict[str, Any]:
    config = app_config(args)
    run = facts.runner(config, args.machine.clickhouse)
    extract_data = _load_extract_json(args.extract_json)
    since, until = _resolve_themes_window(args, extract_data)
    jev_runner, caveats, jev_unavailable = _build_jev_runner(args)
    result = study.theme_packets(
        run,
        bucket=args.bucket,
        theme_ids=tuple(args.theme or ()),
        days=args.days,
        recent_days=args.recent_days,
        prior_days=args.prior_days,
        window_mode=args.window_mode,
        since=since,
        until=until,
        extract_data=extract_data,
        jev_runner=jev_runner,
        extra_caveats=caveats,
    )
    if jev_unavailable:
        caveat = _jev_unavailable_caveat(f"Jev stopped mid-run: {jev_unavailable[0]}")
        for bucket_packets in result["packets"].values():
            for packet in bucket_packets:
                packet["data_caveats"].append(dict(caveat))
    _write_output(args.output, result)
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
        help="Stage 2 deterministic TH-01..TH-12 theme packets with AE-19 trend gating",
    )
    themes_parser.add_argument("--bucket", default="")
    themes_parser.add_argument("--theme", action="append", default=[])
    themes_parser.add_argument("--days", type=int, default=90)
    themes_parser.add_argument("--recent-days", type=int, default=14)
    themes_parser.add_argument("--prior-days", type=int, default=42)
    themes_parser.add_argument(
        "--window-mode", choices=("calendar", "active_days"), default="calendar"
    )
    themes_parser.add_argument("--since", default=None)
    themes_parser.add_argument("--until", default=None)
    themes_parser.add_argument("--extract-json", type=Path, default=None)
    themes_parser.add_argument("--run-jev", action="store_true")
    themes_parser.add_argument("--output", type=Path, default=None)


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
        "drift",
        help="mix-adjusted drift analysis with CUSUM, EWMA, PCA Q + MEWMA, and Stop-hook checks",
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

    _add_v2_parsers(parser)
