"""Stage 1 external anchor extraction: git/AST, AE-18, AE-16 fault linkage, and bridges."""

from __future__ import annotations

import json
import re
from collections.abc import Callable, Mapping, Sequence
from pathlib import Path
from typing import Any

from agent_introspection import facts
from agent_introspection.analysis import extract_bridges, extract_sources

_DB_IDENTIFIER = re.compile(r"^[A-Za-z_][A-Za-z0-9_]*$")
_EXTRACT_ROW_LIMIT = 20_000


def _validate_db(database: str) -> str:
    if not _DB_IDENTIFIER.fullmatch(database):
        raise ValueError(f"invalid database identifier: {database!r}")
    return database


def _validate_positive(name: str, value: int) -> int:
    if value < 1:
        raise ValueError(f"{name} must be >= 1, got {value}")
    return value


def _query_rows(run: facts.SqlRunner, sql: str) -> list[dict[str, Any]]:
    raw = run(sql)
    return [json.loads(line) for line in raw.splitlines() if line.strip()]


def _date_bounds_clause(ts_col: str, since: str | None, until: str | None) -> str:
    clauses: list[str] = []
    if since:
        lit = facts.sql_string(since)
        clauses.append(f"{ts_col} >= parseDateTime64BestEffort({lit}, 6, 'UTC')")
    if until:
        lit = facts.sql_string(until)
        clauses.append(f"{ts_col} <= parseDateTime64BestEffort({lit}, 6, 'UTC')")
    return (" AND " + " AND ".join(clauses)) if clauses else ""


def _map_tool_failure_kind(action_kind: str, error_category: str) -> str:
    if action_kind == "verify":
        return "verify_failure"
    if error_category in {"build_compile", "runtime_or_syntax"}:
        return "build_error"
    return "tool_failure"


def _task_provenance_sql(db: str, bucket_lit: str, since: str | None, until: str | None) -> str:
    clauses: list[str] = []
    if since:
        lit = facts.sql_string(since)
        clauses.append(f"end_ts >= parseDateTime64BestEffort({lit}, 6, 'UTC')")
    if until:
        lit = facts.sql_string(until)
        clauses.append(f"start_ts <= parseDateTime64BestEffort({lit}, 6, 'UTC')")
    bounds = "".join(f" AND {clause}" for clause in clauses)
    return f"""
SELECT
    session_id,
    formatDateTime(start_ts, '%Y-%m-%dT%H:%i:%SZ', 'UTC') AS start_ts,
    harness,
    model,
    effort,
    compaction_count + inferred_compaction_count AS compactions
FROM {db}.task_diagnostics_snapshot
WHERE project_bucket = {bucket_lit} AND session_id != ''{bounds}
ORDER BY start_ts ASC
LIMIT {_EXTRACT_ROW_LIMIT}
FORMAT JSONEachRow
"""


def _fetch_extract_clickhouse(
    run: facts.SqlRunner | None,
    project_bucket: str,
    since: str | None,
    until: str | None,
    database: str,
) -> tuple[
    list[dict[str, Any]],
    list[dict[str, Any]],
    list[dict[str, Any]],
    bool,
    list[dict[str, str]],
]:
    if run is None:
        return [], [], [], False, []
    db = _validate_db(database)
    bucket_lit = facts.sql_string(project_bucket)
    bounds = _date_bounds_clause("ts", since, until)
    window_sql = f"""
SELECT
    session_id,
    formatDateTime(min(ts), '%Y-%m-%dT%H:%i:%SZ', 'UTC') AS start_ts,
    formatDateTime(max(ts), '%Y-%m-%dT%H:%i:%SZ', 'UTC') AS end_ts,
    groupUniqArrayIf(target, action_kind = 'mutate_edit' AND target != '') AS edited_files
FROM {db}.tool_calls_snapshot
LEFT ARRAY JOIN targets AS target
WHERE project_bucket = {bucket_lit} AND session_id != ''{bounds}
GROUP BY session_id
ORDER BY start_ts ASC
LIMIT {_EXTRACT_ROW_LIMIT}
FORMAT JSONEachRow
"""
    failure_sql = f"""
SELECT
    session_id,
    formatDateTime(ts, '%Y-%m-%dT%H:%i:%SZ', 'UTC') AS ts,
    target AS file_path,
    action_kind,
    error_category,
    outcome
FROM {db}.tool_calls_snapshot
ARRAY JOIN targets AS target
WHERE project_bucket = {bucket_lit}
    AND outcome != 'succeeded'
    AND target != ''{bounds}
ORDER BY ts ASC
LIMIT {_EXTRACT_ROW_LIMIT}
FORMAT JSONEachRow
"""
    try:
        win_rows = _query_rows(run, window_sql)
        fail_rows = _query_rows(run, failure_sql)
        task_rows = _query_rows(run, _task_provenance_sql(db, bucket_lit, since, until))
    except (facts.FactsError, OSError, RuntimeError) as exc:
        caveat = {
            "code": "clickhouse_unavailable",
            "message": extract_sources.sanitize_text(f"ClickHouse enrichment skipped: {exc}"),
        }
        return [], [], [], False, [caveat]
    telemetry_events = [
        {
            "project_bucket": project_bucket,
            "file_path": str(row.get("file_path", "")),
            "ts": str(row.get("ts", "")),
            "event_kind": _map_tool_failure_kind(
                str(row.get("action_kind", "")), str(row.get("error_category", ""))
            ),
            "session_id": str(row.get("session_id", "")),
        }
        for row in fail_rows
        if row.get("outcome") == "failed" and row.get("ts") and row.get("file_path")
    ]
    unknown_outcomes = sum(1 for row in fail_rows if row.get("outcome") == "unknown")
    caveats = (
        [
            {
                "code": "unknown_tool_outcomes",
                "message": (
                    f"{unknown_outcomes} tool call target(s) had no recorded outcome "
                    "and were not counted as failures."
                ),
            }
        ]
        if unknown_outcomes
        else []
    )
    return win_rows, telemetry_events, task_rows, True, caveats


def _format_ae18_block(
    baseline_history: Sequence[Any],
    changepoints: Sequence[Any],
) -> dict[str, Any]:
    return {
        "latest_baseline": baseline_history[-1].to_dict() if baseline_history else None,
        "baseline_history": [snap.to_dict() for snap in baseline_history],
        "changepoints": [
            {**cp.to_dict(), "subject": extract_sources.sanitize_text(cp.subject)}
            for cp in changepoints
        ],
    }


def _measured_git_data(
    git_data: Mapping[str, Any],
    task_rows: Sequence[Mapping[str, Any]],
    caveats: list[dict[str, str]],
) -> dict[str, Any]:
    test_deltas, unmeasured_tests = extract_bridges.split_measured_test_deltas(
        git_data["test_deltas"]
    )
    if unmeasured_tests:
        caveats.append({
            "code": "unmeasured_test_revisions",
            "message": (
                f"{len(unmeasured_tests)} test-file revision(s) could not be parsed or measured; "
                "their test-quality deltas were dropped."
            ),
        })
    return {
        **git_data,
        "symbol_deltas": extract_bridges.attach_task_provenance(
            git_data["symbol_deltas"], task_rows
        ),
        "test_deltas": test_deltas,
    }


def extract(  # noqa: PLR0913
    repo: Path,
    *,
    bucket: str = "",
    since: str | None = None,
    until: str | None = None,
    max_commits: int = 200,
    run: facts.SqlRunner | None = None,
    database: str = facts.DATABASE,
    agent_rails_logs: Sequence[Path] = (),
    jev_audit_dir: Path | None = None,
    session_jsonls: Sequence[Path] = (),
    session_harness: str = "claude-code",
    include_gh: bool = False,
    gh_repo: str | None = None,
    gh_runner: Callable[[Sequence[str]], str] | None = None,
    deps: extract_sources.ExtractDeps | None = None,
) -> dict[str, Any]:
    """Stage 1 external anchor extraction: git/AST/AE-18/AE-16 plus P5-safe external bridges."""
    _validate_positive("max_commits", max_commits)
    resolved_deps = deps or extract_sources.ExtractDeps()
    observation_cutoff = extract_bridges.resolve_observation_cutoff(
        until,
        now_epoch=resolved_deps.now_fn() if resolved_deps.now_fn is not None else None,
    )

    resolved_repo = Path(repo).expanduser().resolve()
    if not resolved_repo.is_dir():
        safe_path = extract_sources.sanitize_text(str(resolved_repo))
        raise ValueError(f"repository directory does not exist: {safe_path}")
    project_bucket = bucket.strip() or resolved_repo.name

    session_windows, telemetry_events, task_rows, ch_enriched, caveats = _fetch_extract_clickhouse(
        run, project_bucket, since, until, database
    )
    session_windows, telemetry_events = extract_bridges.normalize_extract_telemetry(
        session_windows,
        telemetry_events,
        extract_bridges.repo_path_prefixes(
            resolved_repo, Path(repo).expanduser(), home_dir=resolved_deps.home_dir
        ),
    )
    git_data = _measured_git_data(
        resolved_deps.git_extractor(
            resolved_repo,
            project_bucket,
            since=since,
            until=until,
            session_windows=session_windows,
            max_commits=max_commits,
        ),
        task_rows,
        caveats,
    )
    baseline_history, changepoints = resolved_deps.ae18_extractor(
        resolved_repo,
        since=since,
        until=until,
        project_bucket=project_bucket,
    )
    bridge_cfg = extract_bridges.ExtractBridgeConfig(
        project_bucket=project_bucket,
        since=since,
        until=until,
        agent_rails_logs=tuple(agent_rails_logs),
        jev_audit_dir=jev_audit_dir,
        session_jsonls=tuple(session_jsonls),
        session_harness=session_harness,
        include_gh=include_gh,
        gh_repo=gh_repo,
        gh_runner=gh_runner,
    )
    return {
        "schema_version": "1.0",
        "project_bucket": project_bucket,
        "repo_path": extract_sources.sanitize_text(str(resolved_repo)),
        "window": {"since": since, "until": until, "max_commits": max_commits},
        "clickhouse_enriched": ch_enriched,
        "session_windows_matched": len(session_windows),
        "ae18": _format_ae18_block(baseline_history, changepoints),
        "git": {
            "commit_count": git_data["commit_count"],
            "cochange_edges": git_data["cochange_edges"],
            "commits": git_data["commits"],
            "symbol_deltas": git_data["symbol_deltas"],
            "test_deltas": git_data["test_deltas"],
        },
        "fault_linkage": extract_bridges.build_fault_linkage(
            git_data, telemetry_events, observation_cutoff=observation_cutoff
        ),
        "bridges": extract_bridges.run_extract_bridges(bridge_cfg),
        "caveats": caveats,
    }
