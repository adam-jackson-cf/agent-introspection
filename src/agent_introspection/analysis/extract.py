"""Stage 1 external anchor extraction: git/AST, AE-18, AE-16 fault linkage, and bridges."""

from __future__ import annotations

import re
import time
from collections.abc import Callable, Mapping, Sequence
from pathlib import Path, PurePosixPath
from typing import Any

from agent_introspection import facts, project_buckets
from agent_introspection.analysis import (
    _sql,
    ast_metrics,
    extract_bridges,
    extract_sources,
    fault_linkage,
    git_extract,
    jev_actions,
)

_EXTRACT_PAGE_ROWS = 20_000
_STALE_CAPTURE_SECONDS = 86_400
_MAX_JEV_CANDIDATES = jev_actions.DEFAULT_MAX_SLICE_ITEMS
_GOVERNANCE_RULE_FILES = frozenset({"AGENTS.md", "CLAUDE.md", "SKILL.md"})
_BULLET_RULE_RE = re.compile(r"^\s*(?:[-*+]|\d+\.)\s+(.+)$")
_CODE_FENCE_RE = re.compile(r"^\s*(?:```|~~~)")
_MIN_RULE_CHARS = 15
_MIN_COMMENT_CHARS = 4
_MAX_EXCERPT_CHARS = 500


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


_TASK_CURSOR_KEYS = ("cursor_ts", "task_id", "harness", "session_id")
_WINDOW_CURSOR_KEYS = ("session_id",)
_FAILURE_CURSOR_KEYS = ("cursor_ts", "session_id", "call_id", "file_path")


def _task_provenance_sql(
    db: str,
    bucket_lit: str,
    since: str | None,
    until: str | None,
    after: Sequence[str],
) -> str:
    clauses: list[str] = []
    if since:
        lit = facts.sql_string(since)
        clauses.append(f"t.end_ts >= parseDateTime64BestEffort({lit}, 6, 'UTC')")
    if until:
        lit = facts.sql_string(until)
        clauses.append(f"t.start_ts <= parseDateTime64BestEffort({lit}, 6, 'UTC')")
    bounds = "".join(f" AND {clause}" for clause in clauses)
    bounds += _sql.cursor_clause("toString(t.start_ts), t.task_id, t.harness, t.session_id", after)
    return f"""
SELECT
    t.session_id AS session_id,
    t.task_id AS task_id,
    toString(t.start_ts) AS cursor_ts,
    formatDateTime(t.start_ts, '%Y-%m-%dT%H:%i:%SZ', 'UTC') AS start_ts,
    formatDateTime(t.end_ts, '%Y-%m-%dT%H:%i:%SZ', 'UTC') AS end_ts,
    t.harness AS harness,
    t.model AS model,
    t.effort AS effort,
    t.compaction_count AS compactions,
    t.corrected_next AS corrected_next
FROM {db}.task_diagnostics_snapshot AS t
WHERE t.project_bucket = {bucket_lit} AND t.session_id != ''{bounds}
ORDER BY cursor_ts ASC, task_id ASC, harness ASC, session_id ASC
LIMIT {_EXTRACT_PAGE_ROWS}
FORMAT JSONEachRow
"""


def _session_edited_files(win_rows: Sequence[Mapping[str, Any]]) -> dict[str, tuple[str, ...]]:
    by_session: dict[str, tuple[str, ...]] = {}
    for row in win_rows:
        session_id = str(row.get("session_id") or "")
        raw_files = row.get("edited_files", ())
        if not session_id or not isinstance(raw_files, Sequence) or isinstance(raw_files, str):
            continue
        files = tuple(dict.fromkeys(str(item) for item in raw_files if item))
        if files:
            by_session[session_id] = files
    return by_session


def _is_corrected(value: Any) -> bool:
    if isinstance(value, bool):
        return value
    if isinstance(value, (int, float)):
        return bool(value)
    if isinstance(value, str):
        return value.strip().lower() in {"1", "true", "yes"}
    return False


def _build_failure_telemetry(
    fail_rows: Sequence[Mapping[str, Any]],
    edited_by_session: Mapping[str, tuple[str, ...]],
    project_bucket: str,
) -> tuple[list[dict[str, Any]], int, int]:
    events: list[dict[str, Any]] = []
    seen: set[tuple[str, str, str, str, str]] = set()
    unknown_outcomes = 0
    unattributed_targetless = 0
    for row in fail_rows:
        outcome = row.get("outcome")
        if outcome == "unknown":
            unknown_outcomes += 1
            continue
        ts = str(row.get("ts") or "")
        if outcome != "failed" or not ts:
            continue
        session_id = str(row.get("session_id") or "")
        call_id = str(row.get("call_id") or "")
        event_kind = _map_tool_failure_kind(
            str(row.get("action_kind") or ""), str(row.get("error_category") or "")
        )
        file_path = str(row.get("file_path") or "")
        if file_path:
            seen.add((session_id, call_id, ts, event_kind, file_path))
            events.append({
                "project_bucket": project_bucket,
                "file_path": file_path,
                "ts": ts,
                "event_kind": event_kind,
                "session_id": session_id,
            })
            continue
        session_files = edited_by_session.get(session_id, ())
        if not session_files:
            unattributed_targetless += 1
            continue
        for edited_path in session_files:
            key = (session_id, call_id, ts, event_kind, edited_path)
            if key in seen:
                continue
            seen.add(key)
            events.append({
                "project_bucket": project_bucket,
                "file_path": edited_path,
                "ts": ts,
                "event_kind": event_kind,
                "session_id": session_id,
            })
    return events, unknown_outcomes, unattributed_targetless


def _build_correction_telemetry(
    task_rows: Sequence[Mapping[str, Any]],
    edited_by_session: Mapping[str, tuple[str, ...]],
    project_bucket: str,
) -> list[dict[str, Any]]:
    events: list[dict[str, Any]] = []
    seen: set[tuple[str, str, str]] = set()
    for row in task_rows:
        if not _is_corrected(row.get("corrected_next")):
            continue
        session_id = str(row.get("session_id") or "")
        ts = str(row.get("end_ts") or row.get("start_ts") or "")
        session_files = edited_by_session.get(session_id, ())
        if not session_id or not ts or not session_files:
            continue
        for edited_path in session_files:
            key = (session_id, ts, edited_path)
            if key in seen:
                continue
            seen.add(key)
            events.append({
                "project_bucket": project_bucket,
                "file_path": edited_path,
                "ts": ts,
                "event_kind": "user_correction",
                "session_id": session_id,
            })
    return events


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
    db = _sql.validate_db(database)
    bucket_lit = facts.sql_string(project_bucket)
    bounds = _date_bounds_clause("ts", since, until)
    failure_bounds = _date_bounds_clause("t.ts", since, until)

    def window_sql(after: Sequence[str]) -> str:
        cursor = _sql.cursor_clause("session_id", after)
        return f"""
SELECT
    session_id,
    formatDateTime(min(ts), '%Y-%m-%dT%H:%i:%SZ', 'UTC') AS start_ts,
    formatDateTime(max(ts), '%Y-%m-%dT%H:%i:%SZ', 'UTC') AS end_ts,
    groupUniqArrayIf(target, action_kind = 'mutate_edit' AND target != '') AS edited_files
FROM {db}.tool_calls_snapshot
LEFT ARRAY JOIN targets AS target
WHERE project_bucket = {bucket_lit} AND session_id != ''{bounds}{cursor}
GROUP BY session_id
ORDER BY session_id ASC
LIMIT {_EXTRACT_PAGE_ROWS}
FORMAT JSONEachRow
"""

    def failure_sql(after: Sequence[str]) -> str:
        cursor = _sql.cursor_clause(
            "toString(t.ts), t.session_id, toString(t.call_id), target", after
        )
        return f"""
SELECT
    t.session_id AS session_id,
    toString(t.ts) AS cursor_ts,
    toString(t.call_id) AS call_id,
    formatDateTime(t.ts, '%Y-%m-%dT%H:%i:%SZ', 'UTC') AS ts,
    target AS file_path,
    t.action_kind AS action_kind,
    t.error_category AS error_category,
    t.outcome AS outcome
FROM {db}.tool_calls_snapshot AS t
LEFT ARRAY JOIN targets AS target
WHERE t.project_bucket = {bucket_lit}
    AND t.outcome != 'succeeded'{failure_bounds}{cursor}
ORDER BY cursor_ts ASC, session_id ASC, call_id ASC, file_path ASC
LIMIT {_EXTRACT_PAGE_ROWS}
FORMAT JSONEachRow
"""

    try:
        win_rows = _sql.paged_rows(
            run, window_sql, _WINDOW_CURSOR_KEYS, page_rows=_EXTRACT_PAGE_ROWS
        )
        fail_rows = _sql.paged_rows(
            run, failure_sql, _FAILURE_CURSOR_KEYS, page_rows=_EXTRACT_PAGE_ROWS
        )
        task_rows = _sql.paged_rows(
            run,
            lambda after: _task_provenance_sql(db, bucket_lit, since, until, after),
            _TASK_CURSOR_KEYS,
            page_rows=_EXTRACT_PAGE_ROWS,
        )
    except (facts.FactsError, OSError, RuntimeError) as exc:
        caveat = {
            "code": "clickhouse_unavailable",
            "message": extract_sources.sanitize_text(f"ClickHouse enrichment skipped: {exc}"),
        }
        return [], [], [], False, [caveat]
    win_rows.sort(key=lambda row: (str(row.get("start_ts") or ""), str(row.get("session_id"))))
    edited_by_session = _session_edited_files(win_rows)
    telemetry_events, unknown_outcomes, unattributed_targetless = _build_failure_telemetry(
        fail_rows, edited_by_session, project_bucket
    )
    telemetry_events.extend(
        _build_correction_telemetry(task_rows, edited_by_session, project_bucket)
    )
    caveats: list[dict[str, str]] = []
    if unknown_outcomes:
        caveats.append({
            "code": "unknown_tool_outcomes",
            "message": (
                f"{unknown_outcomes} tool call target(s) had no recorded outcome "
                "and were not counted as failures."
            ),
        })
    if unattributed_targetless:
        caveats.append({
            "code": "unattributed_targetless_failures",
            "message": (
                f"{unattributed_targetless} targetless failed tool call(s) occurred in sessions "
                "with no recorded edited files and could not be linked to files."
            ),
        })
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


def _default_project_bucket(repo: Path, home_dir: Path | None) -> str:
    home = (home_dir if home_dir is not None else Path.home()).expanduser().resolve()
    raw = f"~/{repo.relative_to(home).as_posix()}" if repo.is_relative_to(home) else str(repo)
    normalized = project_buckets.normalize_path(raw)
    if normalized and normalized[1] != "scratch_tmp":
        return normalized[0]
    return project_buckets.canon_repo_token(repo.name)


def _parse_capture_window_row(row: Mapping[str, Any]) -> tuple[float, float] | None:
    raw_count = row.get("row_count")
    first_raw = str(row.get("first_ts") or "").strip()
    last_raw = str(row.get("last_ts") or "").strip()
    if (raw_count is not None and str(raw_count).strip() == "0") or not first_raw or not last_raw:
        return None
    try:
        first_epoch = fault_linkage.parse_timestamp_utc(first_raw)
        last_epoch = fault_linkage.parse_timestamp_utc(last_raw)
    except (TypeError, ValueError):
        return None
    return (first_epoch, last_epoch) if first_epoch <= last_epoch else None


def _telemetry_capture_window(
    run: facts.SqlRunner,
    database: str,
) -> tuple[float, float] | None:
    db = _sql.validate_db(database)
    sql = f"""
SELECT
    count() AS row_count,
    if(count() > 0, formatDateTime(min(ts), '%Y-%m-%dT%H:%i:%SZ', 'UTC'), '') AS first_ts,
    if(count() > 0, formatDateTime(max(ts), '%Y-%m-%dT%H:%i:%SZ', 'UTC'), '') AS last_ts
FROM {db}.tool_calls_snapshot
FORMAT JSONEachRow
"""
    try:
        rows = _sql.query_rows(run, sql)
    except (facts.FactsError, OSError, RuntimeError):
        return None
    return _parse_capture_window_row(rows[0]) if rows else None


def _resolve_telemetry_coverage(
    run: facts.SqlRunner | None,
    database: str,
    *,
    ch_enriched: bool,
    now_epoch: float,
    caveats: list[dict[str, str]],
) -> tuple[str | None, str | None]:
    if run is None or not ch_enriched:
        return None, None
    window = _telemetry_capture_window(run, database)
    if window is None:
        caveats.append({
            "code": "telemetry_capture_empty",
            "message": (
                "ClickHouse tool_calls_snapshot has no captured telemetry rows; "
                "fault linkage is reported as git_only."
            ),
        })
        return None, None
    first_capture, last_capture = window
    start_epoch = max(first_capture, now_epoch - facts.SNAPSHOT_DAYS * 86_400)
    if start_epoch > last_capture:
        caveats.append({
            "code": "telemetry_capture_empty",
            "message": (
                "ClickHouse tool_calls_snapshot has no retained telemetry within the "
                f"{facts.SNAPSHOT_DAYS}-day snapshot window; fault linkage is reported as git_only."
            ),
        })
        return None, None
    return (
        fault_linkage.format_timestamp_utc(start_epoch),
        fault_linkage.format_timestamp_utc(last_capture),
    )


def _fault_linkage_block(
    git_data: Mapping[str, Any],
    telemetry_events: Sequence[Mapping[str, Any]],
    *,
    observation_cutoff: str,
    coverage_window: tuple[str | None, str | None],
    caveats: list[dict[str, str]],
) -> dict[str, Any]:
    coverage_start, coverage_end = coverage_window
    block = extract_bridges.build_fault_linkage(
        git_data,
        telemetry_events,
        observation_cutoff=observation_cutoff,
        telemetry_coverage_start=coverage_start,
        telemetry_coverage_end=coverage_end,
    )
    if coverage_start is not None and coverage_end is not None:
        uncovered = [rec for rec in block["records"] if not rec["telemetry_covered"]]
        if uncovered:
            uncovered_commits = len({rec["commit_sha"] for rec in uncovered})
            caveats.append({
                "code": "telemetry_coverage_gap",
                "message": (
                    f"{len(uncovered)} linked entit(ies) from {uncovered_commits} commit(s) "
                    f"fall outside retained telemetry ({coverage_start} to {coverage_end}); "
                    "their telemetry fault counts are unmeasured."
                ),
            })
        cutoff_epoch = fault_linkage.parse_timestamp_utc(observation_cutoff)
        end_epoch = fault_linkage.parse_timestamp_utc(coverage_end)
        if cutoff_epoch - end_epoch > _STALE_CAPTURE_SECONDS:
            caveats.append({
                "code": "telemetry_capture_stale",
                "message": (
                    f"Captured telemetry ends at {coverage_end}, more than 24h before "
                    f"observation cutoff {observation_cutoff}; measured fault windows are "
                    f"clamped to {coverage_end}."
                ),
            })
    return block


def _test_assertion_weakened_candidates(git_data: Mapping[str, Any]) -> list[dict[str, str]]:
    out: list[dict[str, str]] = []
    for td in git_data.get("test_deltas", ()):
        if not isinstance(td, Mapping):
            continue
        delta_assert = _sql.as_int(td.get("delta_assertion_count"))
        delta_skips = _sql.as_int(td.get("delta_skip_xfail_count"))
        if delta_assert < 0 or delta_skips > 0:
            file_path = extract_sources.sanitize_text(str(td.get("file_path", "")))
            sha = str(td.get("commit_sha", ""))
            summary = (
                f"test_file={file_path} delta_assertions={delta_assert} "
                f"delta_skips={delta_skips} delta_mocks={_sql.as_int(td.get('delta_mock_count'))}"
            )
            out.append({
                "item_id": f"{sha}:{file_path}",
                "diff_summary": extract_sources.sanitize_text(summary)[:_MAX_EXCERPT_CHARS],
            })
            if len(out) >= _MAX_JEV_CANDIDATES:
                break
    return out


def _extract_bullet_rules(text: str, rel_path: str, limit: int) -> list[dict[str, str]]:
    if limit <= 0:
        return []
    out: list[dict[str, str]] = []
    in_fence = False
    for lineno, raw_line in enumerate(text.splitlines(), start=1):
        if _CODE_FENCE_RE.match(raw_line):
            in_fence = not in_fence
            continue
        if in_fence:
            continue
        match = _BULLET_RULE_RE.match(raw_line)
        if match is None:
            continue
        cleaned = extract_sources.sanitize_text(match.group(1)).strip()
        if len(cleaned) < _MIN_RULE_CHARS:
            continue
        out.append({
            "item_id": f"{rel_path}:L{lineno}",
            "rule_text": cleaned[:_MAX_EXCERPT_CHARS],
        })
        if len(out) >= limit:
            break
    return out


def _governance_rule_paths(ae18_block: Mapping[str, Any]) -> list[str]:
    paths: list[str] = []
    seen: set[str] = set()
    latest = ae18_block.get("latest_baseline")
    if isinstance(latest, Mapping):
        gov_files = latest.get("governance_files")
        if isinstance(gov_files, Mapping):
            for raw_path in sorted(str(p) for p in gov_files):
                if PurePosixPath(raw_path).name in _GOVERNANCE_RULE_FILES and raw_path not in seen:
                    seen.add(raw_path)
                    paths.append(raw_path)
    for fallback in ("AGENTS.md", "CLAUDE.md"):
        if fallback not in seen:
            seen.add(fallback)
            paths.append(fallback)
    return paths


def _rule_mechanizable_candidates(
    resolved_repo: Path,
    ae18_block: Mapping[str, Any],
) -> list[dict[str, str]]:
    out: list[dict[str, str]] = []
    for rel_path in _governance_rule_paths(ae18_block):
        if len(out) >= _MAX_JEV_CANDIDATES:
            break
        candidate = (resolved_repo / rel_path).resolve()
        if not candidate.is_relative_to(resolved_repo) or not candidate.is_file():
            continue
        try:
            text = candidate.read_text(encoding="utf-8", errors="replace")
        except OSError:
            continue
        out.extend(_extract_bullet_rules(text, rel_path, _MAX_JEV_CANDIDATES - len(out)))
    return out


def _extract_comment_candidates_from_diff(
    commit_sha: str,
    diff_map: Mapping[str, Any],
    limit: int,
) -> list[dict[str, str]]:
    if limit <= 0:
        return []
    out: list[dict[str, str]] = []
    sha_prefix = commit_sha[:12] if commit_sha else "commit"
    for file_path in sorted(diff_map):
        lang = ast_metrics.detect_language(file_path)
        if lang == "unknown":
            continue
        added_lines = getattr(diff_map[file_path], "added", ())
        for idx, line in enumerate(added_lines):
            comment = git_extract._extract_comment_text(str(line), lang)
            if not comment:
                continue
            cleaned = extract_sources.sanitize_text(comment).strip()
            if len(cleaned) < _MIN_COMMENT_CHARS:
                continue
            out.append({
                "item_id": f"{sha_prefix}:{file_path}:{idx}",
                "comment_excerpt": cleaned[:_MAX_EXCERPT_CHARS],
            })
            if len(out) >= limit:
                return out
    return out


def _prepopulated_comment_candidates(git_data: Mapping[str, Any]) -> list[dict[str, str]]:
    out: list[dict[str, str]] = []
    sources: list[Any] = [git_data.get("comment_excerpts")]
    for commit in git_data.get("commits", ()):
        if isinstance(commit, Mapping):
            sources.append(commit.get("comment_excerpts") or commit.get("added_comments"))
    for block in sources:
        if not isinstance(block, Sequence) or isinstance(block, str | bytes):
            continue
        for idx, item in enumerate(block):
            if len(out) >= _MAX_JEV_CANDIDATES:
                return out
            if isinstance(item, Mapping):
                raw_text = str(item.get("comment_excerpt") or item.get("text") or "").strip()
                item_id = str(item.get("item_id") or f"comment-{idx}")
            else:
                raw_text = str(item).strip()
                item_id = f"comment-{idx}"
            cleaned = extract_sources.sanitize_text(raw_text).strip()
            if len(cleaned) < _MIN_COMMENT_CHARS:
                continue
            out.append({
                "item_id": extract_sources.sanitize_text(item_id),
                "comment_excerpt": cleaned[:_MAX_EXCERPT_CHARS],
            })
    return out


def _commit_has_added_comments(commit: Mapping[str, Any]) -> bool:
    counts = commit.get("comments_added")
    return isinstance(counts, Mapping) and any(_sql.as_int(v) > 0 for v in counts.values())


def _comment_value_candidates(
    resolved_repo: Path,
    git_data: Mapping[str, Any],
    *,
    allow_git_subprocess: bool,
) -> list[dict[str, str]]:
    out = _prepopulated_comment_candidates(git_data)
    if (
        len(out) >= _MAX_JEV_CANDIDATES
        or not allow_git_subprocess
        or not (resolved_repo / ".git").exists()
    ):
        return out
    for commit in git_data.get("commits", ()):
        if len(out) >= _MAX_JEV_CANDIDATES:
            break
        if not isinstance(commit, Mapping) or not _commit_has_added_comments(commit):
            continue
        sha = str(commit.get("commit_sha") or "").strip()
        if not sha:
            continue
        parent = commit.get("parent_sha")
        header = git_extract._CommitHeader(
            sha=sha,
            parent_sha=str(parent).strip() if isinstance(parent, str) and parent.strip() else None,
            commit_ts=str(commit.get("commit_ts") or ""),
            commit_epoch=0,
            subject="",
        )
        diff_map = git_extract._commit_diff_lines(resolved_repo, header)
        out.extend(
            _extract_comment_candidates_from_diff(sha, diff_map, _MAX_JEV_CANDIDATES - len(out))
        )
    return out


def _build_jev_candidates(
    resolved_repo: Path,
    git_data: Mapping[str, Any],
    ae18_block: Mapping[str, Any],
    *,
    allow_git_subprocess: bool,
) -> dict[str, list[dict[str, str]]]:
    candidates: dict[str, list[dict[str, str]]] = {}
    if weakened := _test_assertion_weakened_candidates(git_data):
        candidates["test_assertion_weakened"] = weakened
    if rules := _rule_mechanizable_candidates(resolved_repo, ae18_block):
        candidates["rule_mechanizable"] = rules
    if comments := _comment_value_candidates(
        resolved_repo, git_data, allow_git_subprocess=allow_git_subprocess
    ):
        candidates["comment_value"] = comments
    return candidates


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
    _sql.validate_positive("max_commits", max_commits)
    resolved_deps = deps or extract_sources.ExtractDeps()
    now_epoch = resolved_deps.now_fn() if resolved_deps.now_fn is not None else time.time()
    observation_cutoff = extract_bridges.resolve_observation_cutoff(until, now_epoch=now_epoch)

    resolved_repo = Path(repo).expanduser().resolve()
    if not resolved_repo.is_dir():
        safe_path = extract_sources.sanitize_text(str(resolved_repo))
        raise ValueError(f"repository directory does not exist: {safe_path}")
    project_bucket = bucket.strip() or _default_project_bucket(
        resolved_repo, resolved_deps.home_dir
    )

    session_windows, telemetry_events, task_rows, ch_enriched, caveats = _fetch_extract_clickhouse(
        run, project_bucket, since, until, database
    )
    coverage_window = _resolve_telemetry_coverage(
        run,
        database,
        ch_enriched=ch_enriched,
        now_epoch=now_epoch,
        caveats=caveats,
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
    ae18_block = _format_ae18_block(
        *resolved_deps.ae18_extractor(
            resolved_repo,
            since=since,
            until=until,
            project_bucket=project_bucket,
        )
    )
    return {
        "schema_version": "1.0",
        "project_bucket": project_bucket,
        "repo_path": extract_sources.sanitize_text(str(resolved_repo)),
        "window": {"since": since, "until": until, "max_commits": max_commits},
        "clickhouse_enriched": ch_enriched,
        "session_windows_matched": len(session_windows),
        "ae18": ae18_block,
        "git": {
            "commit_count": git_data["commit_count"],
            "cochange_edges": git_data["cochange_edges"],
            "commits": git_data["commits"],
            "symbol_deltas": git_data["symbol_deltas"],
            "test_deltas": git_data["test_deltas"],
        },
        "fault_linkage": _fault_linkage_block(
            git_data,
            telemetry_events,
            observation_cutoff=observation_cutoff,
            coverage_window=coverage_window,
            caveats=caveats,
        ),
        "bridges": extract_bridges.run_extract_bridges(
            extract_bridges.ExtractBridgeConfig(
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
        ),
        "jev_candidates": _build_jev_candidates(
            resolved_repo,
            git_data,
            ae18_block,
            allow_git_subprocess=resolved_deps.git_extractor is git_extract.extract_repo_commits,
        ),
        "caveats": caveats,
    }
