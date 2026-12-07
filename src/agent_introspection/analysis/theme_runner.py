"""Stage 2 ClickHouse-to-ThemePacket runner (TH-01..TH-12 with AE-19 trend gating)."""

from __future__ import annotations

import datetime as dt
import json
import math
import re
from collections import defaultdict
from collections.abc import Mapping, Sequence
from dataclasses import dataclass, field
from pathlib import PurePosixPath
from typing import Any

from agent_introspection import facts, findings
from agent_introspection.analysis import themes

_DB_IDENTIFIER = re.compile(r"^[A-Za-z_][A-Za-z0-9_]*$")
_THEME_TASK_PAGE_ROWS = 50_000
_BLOCKED_DECISIONS = frozenset({"block", "blocked", "deny", "denied", "reject", "rejected"})
_NOOP_DECISIONS = frozenset({"allow", "allowed", "pass", "passed", "ok", "noop", "unknown", ""})
_CANCELLED_DECISIONS = frozenset({"cancel", "cancelled", "canceled"})


_HARNESS_GROUPS: dict[str, tuple[str, ...]] = {
    "codex": ("codex-app-server", "codex_cli_rs", "codex_exec"),
}
_HYGIENE_COLUMNS: dict[str, str] = {
    "structural_clean": "is_structural_clean = 1",
    "clean_only": "is_clean_interactive = 1",
    "clean_interactive": "is_clean_interactive = 1",
}


@dataclass(frozen=True)
class _ThemeFilterSpec:
    days: int
    database: str = facts.DATABASE
    harness: str = ""
    since: str | None = None
    until: str | None = None
    hygiene: str = ""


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


def _as_int(value: Any, default: int = 0) -> int:
    if value is None or value == "":
        return default
    try:
        numeric = float(value)
    except (TypeError, ValueError):
        return default
    if not math.isfinite(numeric):
        return default
    return round(numeric)


def _as_float(value: Any) -> float | None:
    if value is None or value == "":
        return None
    try:
        numeric = float(value)
    except (TypeError, ValueError):
        return None
    return numeric if math.isfinite(numeric) else None


def _harness_clause(spec: _ThemeFilterSpec, alias: str = "") -> str:
    if spec.harness:
        members = _HARNESS_GROUPS.get(spec.harness, (spec.harness,))
        if len(members) == 1:
            return f"{alias}harness = {facts.sql_string(members[0])}"
        vals = ", ".join(facts.sql_string(member) for member in members)
        return f"{alias}harness IN ({vals})"
    if spec.database == facts.DATABASE:
        return facts.enabled_filter(f"{alias}harness")
    return f"{alias}harness IN (SELECT harness FROM {spec.database}.harnesses WHERE enabled = 1)"


def _time_clauses(spec: _ThemeFilterSpec, ts_col: str) -> list[str]:
    if spec.since or spec.until:
        clauses: list[str] = []
        if spec.since:
            lit = facts.sql_string(spec.since)
            clauses.append(f"{ts_col} >= parseDateTime64BestEffort({lit}, 6, 'UTC')")
        if spec.until:
            lit = facts.sql_string(spec.until)
            clauses.append(f"{ts_col} <= parseDateTime64BestEffort({lit}, 6, 'UTC')")
            if not spec.since:
                clauses.append(
                    f"{ts_col} >= parseDateTime64BestEffort({lit}, 6, 'UTC')"
                    f" - INTERVAL {spec.days} DAY"
                )
        return clauses
    return [f"{ts_col} >= now() - INTERVAL {spec.days} DAY"]


def _hygiene_clause(spec: _ThemeFilterSpec) -> str:
    if not spec.hygiene:
        return ""
    clause = _HYGIENE_COLUMNS.get(spec.hygiene)
    if clause is None:
        raise ValueError(f"unknown hygiene mode: {spec.hygiene!r}")
    return clause


def _eval_sessions_exclusion(database: str, alias: str = "") -> str:
    return (
        f"({alias}harness, {alias}session_id) NOT IN ("
        f"SELECT harness, session_id FROM {database}.tool_calls_snapshot "
        "WHERE session_id != '' AND workdir != '' "
        "GROUP BY harness, session_id "
        f"HAVING min(match(workdir, '{findings.EVALUATION_PATH}')) = 1)"
    )


def _task_where(spec: _ThemeFilterSpec) -> str:
    clauses = [
        *_time_clauses(spec, "start_ts"),
        _harness_clause(spec),
        f"NOT match(session_id, '{findings.AUTOMATED_TEST_SESSION}')",
        _eval_sessions_exclusion(spec.database),
    ]
    if hygiene := _hygiene_clause(spec):
        clauses.append(hygiene)
    return " AND ".join(clauses)


def _filtered_task_members(spec: _ThemeFilterSpec, bucket: str, columns: str) -> str:
    task_where = _task_where(spec)
    if bucket:
        task_where += f" AND project_bucket = {facts.sql_string(bucket)}"
    return (
        f"SELECT DISTINCT {columns} FROM {spec.database}.task_diagnostics_snapshot "
        f"WHERE {task_where}"
    )


def _tool_where(spec: _ThemeFilterSpec, bucket: str = "") -> str:
    clauses = [
        *_time_clauses(spec, "ts"),
        _harness_clause(spec),
        f"NOT match(session_id, '{findings.AUTOMATED_TEST_SESSION}')",
        f"NOT match(workdir, '{findings.EVALUATION_PATH}')",
    ]
    if _hygiene_clause(spec):
        members = _filtered_task_members(spec, bucket, "harness, task_id")
        clauses.append(f"(harness, task_id) IN ({members})")
    return " AND ".join(clauses)


def _theme_tasks_sql(
    spec: _ThemeFilterSpec, bucket: str, page_rows: int, after: Sequence[str] = ()
) -> str:
    where = _task_where(spec)
    if bucket:
        where += f" AND project_bucket = {facts.sql_string(bucket)}"
    if after:
        cursor = ", ".join(facts.sql_string(value) for value in after)
        where += f" AND (toString(start_ts), task_id, harness, session_id) > ({cursor})"
    return f"""
SELECT
    harness,
    session_id,
    task_id,
    start_ts,
    model,
    effort,
    service_tier,
    project_bucket,
    bucket_class,
    task_type,
    duration_seconds,
    cost_usd,
    subagent_cost_usd,
    peak_input_tokens,
    min_cache_rate,
    cache_cliff,
    cache_creation_5m_tokens,
    cache_creation_1h_tokens,
    delegations,
    tool_calls,
    failed_tool_calls,
    edit_mismatch_errors,
    env_errors,
    mcp_errors,
    verify_calls,
    verify_depth,
    edited_code,
    edited_source_code,
    verified_after_last_edit,
    abandoned_red_verify,
    gate_bypasses,
    has_repeat,
    has_loop,
    has_error_burst,
    error_burst_count,
    duplicate_exact_rereads,
    edit_ping_pong_count,
    has_edit_ping_pong,
    zero_edit_verify_flakes,
    post_edit_vcs_diff,
    ended_on_failed_tool,
    failure_recovery_seconds,
    failure_recovery_tokens,
    dominant_error_category,
    interrupted,
    steered,
    errored,
    labelled,
    corrected_next,
    correction_kind_next,
    proactive_gap_next,
    handoff_intent_next,
    prompt_specificity,
    rework_severity_next,
    friction_target,
    friction_target_next,
    compaction_count,
    inferred_compaction_count,
    sidecar_judge_calls,
    sidecar_judge_seconds,
    sidecar_judge_cost_usd,
    is_structural_clean,
    is_clean_interactive,
    behavioral_regime,
    outcome_state
FROM {spec.database}.task_diagnostics_snapshot
WHERE {where}
ORDER BY start_ts ASC, task_id ASC, harness ASC, session_id ASC
LIMIT {page_rows}
FORMAT JSONEachRow
"""


def _theme_task_rows(
    run: facts.SqlRunner,
    spec: _ThemeFilterSpec,
    bucket: str,
    page_rows: int = _THEME_TASK_PAGE_ROWS,
) -> list[dict[str, Any]]:
    rows: list[dict[str, Any]] = []
    after: tuple[str, ...] = ()
    while True:
        page = _query_rows(run, _theme_tasks_sql(spec, bucket, page_rows, after))
        rows.extend(page)
        if len(page) < page_rows:
            return rows
        last = page[-1]
        after = tuple(
            str(last.get(key) or "") for key in ("start_ts", "task_id", "harness", "session_id")
        )


def _theme_tools_sql(spec: _ThemeFilterSpec, bucket: str) -> str:
    where = _tool_where(spec, bucket)
    if bucket:
        where += f" AND project_bucket = {facts.sql_string(bucket)}"
    return f"""
SELECT
    project_bucket,
    outcome,
    error_category,
    count() AS calls
FROM {spec.database}.tool_calls_snapshot
WHERE {where}
GROUP BY project_bucket, outcome, error_category
FORMAT JSONEachRow
"""


def _theme_task_tool_outcomes_sql(spec: _ThemeFilterSpec) -> str:
    categories = ", ".join(map(facts.sql_string, themes.ENV_FAILURE_CATEGORIES))
    return f"""
SELECT
    harness,
    task_id,
    countIf(outcome = 'failed' AND error_category IN ({categories})) AS env_failure_calls,
    countIf(outcome = 'unknown') AS unknown_outcome_calls
FROM {spec.database}.tool_calls_snapshot
WHERE {_tool_where(spec)}
    AND task_id != ''
    AND outcome IN ('failed', 'unknown')
GROUP BY harness, task_id
FORMAT JSONEachRow
"""


def _attach_task_tool_outcomes(
    run: facts.SqlRunner, spec: _ThemeFilterSpec, rows: list[dict[str, Any]]
) -> list[dict[str, Any]]:
    outcomes = {
        (str(row.get("harness") or ""), str(row.get("task_id") or "")): (
            _as_int(row.get("env_failure_calls")),
            _as_int(row.get("unknown_outcome_calls")),
        )
        for row in _query_rows(run, _theme_task_tool_outcomes_sql(spec))
    }
    for row in rows:
        key = (str(row.get("harness") or ""), str(row.get("task_id") or ""))
        row["env_failure_calls"], row["unknown_outcome_calls"] = outcomes.get(key, (0, 0))
    return rows


def _theme_sidecar_judges_sql(spec: _ThemeFilterSpec, bucket: str) -> str:
    bucket_expr = "if(sb.project_bucket != '', toString(sb.project_bucket), 'unattributed')"
    clauses = [
        *_time_clauses(spec, "sj.ts"),
        _harness_clause(spec, "sj."),
        f"NOT match(sj.session_id, '{findings.AUTOMATED_TEST_SESSION}')",
        _eval_sessions_exclusion(spec.database, "sj."),
    ]
    if bucket:
        clauses.append(f"{bucket_expr} = {facts.sql_string(bucket)}")
    if _hygiene_clause(spec):
        members = _filtered_task_members(spec, bucket, "harness, session_id")
        clauses.append(f"(sj.harness, sj.session_id) IN ({members})")
    where = " AND ".join(clauses)
    return f"""
SELECT
    {bucket_expr} AS project_bucket,
    sj.judge_kind AS judge_name,
    count() AS calls,
    sum(sj.duration_seconds) AS seconds,
    sum(sj.cost_usd) AS cost_usd,
    sum(sj.non_noop_fired) AS fire_count
FROM {spec.database}.sidecar_judges AS sj
LEFT JOIN {spec.database}.session_buckets AS sb
    ON sb.session_id = sj.session_id
WHERE {where}
GROUP BY project_bucket, judge_name
FORMAT JSONEachRow
"""


def _mark_spawned_child_tasks(
    run: facts.SqlRunner, db: str, rows: list[dict[str, Any]]
) -> list[dict[str, Any]]:
    codex = _HARNESS_GROUPS["codex"]
    if not any(row.get("harness") in codex for row in rows):
        return rows
    child = "coalesce(nullIf(attrs_string['receiver_thread_id'], ''), "
    spawns = _query_rows(
        run,
        f"SELECT DISTINCT harness, {child}attrs_string['target_thread_id']) AS child_session_id "
        f"FROM {db}.logs WHERE harness IN ({', '.join(map(facts.sql_string, codex))}) "
        "AND event_name = 'codex.agent_communication' AND attrs_string['kind'] = 'spawn' "
        "AND attrs_string['sender_thread_id'] NOT IN ('', child_session_id) "
        "AND child_session_id != '' FORMAT JSONEachRow",
    )
    children = {(s.get("harness"), s.get("child_session_id")) for s in spawns}
    for row in rows:
        if (row.get("harness"), row.get("session_id")) in children:
            row["is_subagent"] = 1
    return rows


def _observation_date(as_of: dt.date | None, until: str | None) -> dt.date:
    if as_of is not None or not until:
        return as_of or dt.datetime.now(dt.UTC).date()
    epoch = themes.parse_iso_utc(until)
    if epoch is None:
        raise ValueError(f"invalid until timestamp: {until!r}")
    return dt.datetime.fromtimestamp(epoch, dt.UTC).date()


def _theme_sidecar_judges(
    run: facts.SqlRunner,
    spec: _ThemeFilterSpec,
    bucket: str,
) -> tuple[dict[str, list[dict[str, Any]]], list[dict[str, str]]]:
    sql = _theme_sidecar_judges_sql(spec, bucket)
    try:
        rows = _query_rows(run, sql)
    except (facts.FactsError, OSError, RuntimeError) as exc:
        caveat = {
            "code": "sidecar_judges_unavailable",
            "severity": "warning",
            "message": themes.sanitize_text(f"Sidecar judge query failed: {exc}"),
        }
        return {}, [caveat]
    by_bucket: dict[str, list[dict[str, Any]]] = defaultdict(list)
    for row in rows:
        name = str(row.get("project_bucket") or "unattributed")
        by_bucket[name].append(row)
    return by_bucket, []


def _theme_telemetry_audit(
    run: facts.SqlRunner,
    spec: _ThemeFilterSpec,
    bucket: str,
) -> dict[str, dict[str, Any]]:
    where = _task_where(spec)
    if bucket:
        where += f" AND project_bucket = {facts.sql_string(bucket)}"
    sql = f"""
WITH
    labels AS (
        SELECT
            session_id,
            ts AS label_ts,
            classifier_version,
            question_version,
            friction_target
        FROM {spec.database}.prompt_labels FINAL
        WHERE status = 'labelled' AND session_id != ''
    ),
    scoped_tasks AS (
        SELECT
            session_id,
            start_ts,
            least(start_ts + INTERVAL 5 SECOND, end_ts) AS label_before,
            project_bucket,
            labelled
        FROM {spec.database}.task_diagnostics_snapshot
        WHERE {where}
    )
SELECT
    if(t.project_bucket != '', toString(t.project_bucket), 'unattributed') AS project_bucket,
    count() AS total_tasks,
    countIf(t.labelled = 1) AS labelled_tasks,
    countIf(
        o.session_id != ''
        AND o.label_ts >= t.start_ts - INTERVAL 5 SECOND
        AND o.classifier_version >= 2
    ) AS v2_labelled_tasks,
    countIf(
        o.session_id != ''
        AND o.label_ts >= t.start_ts - INTERVAL 5 SECOND
        AND o.question_version != ''
    ) AS question_version_tasks,
    countIf(
        o.session_id != ''
        AND o.label_ts >= t.start_ts - INTERVAL 5 SECOND
        AND o.friction_target != ''
    ) AS friction_target_tasks,
    countIf(toString(t.project_bucket) IN ('', 'unattributed')) AS unattributed_tasks
FROM scoped_tasks AS t
ASOF LEFT JOIN labels AS o
    ON o.session_id = t.session_id AND t.label_before >= o.label_ts
GROUP BY project_bucket
FORMAT JSONEachRow
"""
    try:
        rows = _query_rows(run, sql)
    except facts.FactsError:
        return {}
    by_bucket: dict[str, dict[str, Any]] = {}
    for row in rows:
        if "v2_labelled_tasks" not in row:
            continue
        name = str(row.get("project_bucket") or "unattributed")
        by_bucket[name] = row
    return by_bucket


def _ae18_baseline_for_themes(extract_data: Mapping[str, Any]) -> dict[str, Any]:
    ae18 = extract_data.get("ae18")
    if not isinstance(ae18, Mapping):
        return {}
    latest = ae18.get("latest_baseline")
    if not isinstance(latest, Mapping):
        return {}
    raw_gates = latest.get("gates")
    gates: Mapping[str, Any] = raw_gates if isinstance(raw_gates, Mapping) else {}
    raw_gov = latest.get("governance_files")
    gov: Mapping[str, Any] = raw_gov if isinstance(raw_gov, Mapping) else {}
    gov_paths = [str(path) for path in gov]
    has_agents_md = any(PurePosixPath(p).name == "AGENTS.md" for p in gov_paths)
    has_claude_md = any(PurePosixPath(p).name == "CLAUDE.md" for p in gov_paths)
    skills_count = sum(
        1
        for p in gov_paths
        if PurePosixPath(p).name == "SKILL.md"
        or p.startswith((".agents/skills/", ".claude/skills/"))
    )
    return {
        "has_agents_md": has_agents_md or bool(gates.get("agents_md")),
        "has_claude_md": has_claude_md,
        "skills_count": skills_count,
        "total_instruction_bytes": _as_int(latest.get("total_governance_bytes")),
        "pre_commit_present": bool(gates.get("pre_commit")),
        "ci_present": bool(gates.get("ci")),
    }


def _regime_markers_from_extract(extract_data: Mapping[str, Any]) -> list[dict[str, Any]]:
    ae18 = extract_data.get("ae18")
    if not isinstance(ae18, Mapping):
        return []
    raw_cps = ae18.get("changepoints", ())
    if not isinstance(raw_cps, Sequence):
        return []
    markers: list[dict[str, Any]] = []
    for cp in raw_cps:
        if not isinstance(cp, Mapping):
            continue
        date = str(cp.get("commit_ts", ""))[:10]
        if len(date) != 10:
            continue
        cats = cp.get("categories", ())
        kind = ",".join(str(c) for c in cats) if isinstance(cats, Sequence) else "governance"
        markers.append({
            "date": date,
            "kind": kind or "governance",
            "label": themes.sanitize_text(str(cp.get("subject", "")))[:80],
            "commit_sha": str(cp.get("commit_sha", ""))[:12],
        })
    return markers


def _commit_epoch(delta: Mapping[str, Any]) -> float:
    epoch = themes.parse_iso_utc(delta.get("commit_ts"))
    return -math.inf if epoch is None else epoch


def _current_test_deltas(test_deltas: Any) -> list[Mapping[str, Any]]:
    latest: dict[str, tuple[float, Mapping[str, Any]]] = {}
    for td in test_deltas:
        if not isinstance(td, Mapping):
            continue
        path = str(td.get("file_path", ""))
        epoch = _commit_epoch(td)
        current = latest.get(path)
        if current is None or epoch > current[0]:
            latest[path] = (epoch, td)
    return [td for _, td in latest.values() if isinstance(td.get("after"), Mapping)]


def _comment_only_snapshots(
    commits: Any,
    attached_shas: set[str],
) -> list[dict[str, Any]]:
    if not isinstance(commits, Sequence) or isinstance(commits, str | bytes):
        return []
    out: list[dict[str, Any]] = []
    seen_shas = set(attached_shas)
    for commit in commits:
        if not isinstance(commit, Mapping):
            continue
        comments = commit.get("comments_added")
        if not isinstance(comments, Mapping):
            continue
        sha = str(commit.get("commit_sha", ""))
        if sha and sha in seen_shas:
            continue
        if sha:
            seen_shas.add(sha)
        if any(_as_int(v) > 0 for v in comments.values()):
            out.append({
                "is_test_file": False,
                "comment_only": True,
                "comment_subtypes": dict(comments),
            })
    return out


def _ast_snapshots_from_extract(extract_data: Mapping[str, Any]) -> list[dict[str, Any]]:
    git_block = extract_data.get("git")
    if not isinstance(git_block, Mapping):
        return []
    snapshots: list[dict[str, Any]] = []
    for td in _current_test_deltas(git_block.get("test_deltas", ())):
        after = td["after"]
        test_entry: dict[str, Any] = {
            "is_test_file": True,
            "file_path": str(td.get("file_path", "")),
            "language": str(td.get("language", "unknown")),
            "assertion_count": _as_int(after.get("assertion_count")),
            "mock_to_assertion_ratio": _as_float(after.get("mock_to_assertion_ratio")),
            "control_flow_count": _as_int(after.get("in_test_control_flow")),
            "sleep_wait_markers": _as_int(after.get("sleep_wait_markers")),
        }
        if after.get("zero_assertion_tests") is not None:
            test_entry["zero_assertion_tests"] = _as_int(after.get("zero_assertion_tests"))
        if after.get("test_count") is not None:
            test_entry["test_count"] = _as_int(after.get("test_count"))
        snapshots.append(test_entry)
    comments_by_sha = {
        str(c.get("commit_sha", "")): c.get("comments_added")
        for c in git_block.get("commits", ())
        if isinstance(c, Mapping) and isinstance(c.get("comments_added"), Mapping)
    }
    attached_comments: set[str] = set()
    for sd in git_block.get("symbol_deltas", ()):
        if not isinstance(sd, Mapping) or bool(sd.get("is_test_file")):
            continue
        sha = str(sd.get("commit_sha", ""))
        entry: dict[str, Any] = {
            "is_test_file": False,
            "file_path": str(sd.get("file_path", "")),
            "language": str(sd.get("language", "unknown")),
            "change_type": str(sd.get("change_type", "modified")),
            "sloc_after": sd.get("after_sloc", sd.get("sloc_after")),
            "cognitive_after": sd.get("after_cognitive", sd.get("cognitive_after")),
            "sloc_delta": _as_int(sd.get("delta_sloc", sd.get("sloc_delta"))),
            "cognitive_delta": _as_int(sd.get("delta_cognitive", sd.get("cognitive_delta"))),
        }
        if sha and sha in comments_by_sha and sha not in attached_comments:
            entry["comment_subtypes"] = comments_by_sha[sha]
            attached_comments.add(sha)
        snapshots.append(entry)
    snapshots.extend(_comment_only_snapshots(git_block.get("commits", ()), attached_comments))
    return snapshots


def _window_has_fault(window: Any) -> bool:
    if not isinstance(window, Mapping):
        return False
    return (
        _as_int(window.get("tool_failures"))
        + _as_int(window.get("user_corrections"))
        + _as_int(window.get("verify_failures"))
        + _as_int(window.get("build_errors"))
        + _as_int(window.get("reverts_or_fixups"))
    ) > 0


def _fault_linkages_from_extract(
    extract_data: Mapping[str, Any],
) -> tuple[list[dict[str, Any]], str | None]:
    block = extract_data.get("fault_linkage")
    if not isinstance(block, Mapping):
        return [], None
    raw_cutoff = block.get("observation_cutoff")
    if not (isinstance(raw_cutoff, str) and raw_cutoff.strip()):
        raw_window = extract_data.get("window")
        if isinstance(raw_window, Mapping):
            raw_cutoff = raw_window.get("until")
    cutoff = raw_cutoff.strip() if isinstance(raw_cutoff, str) and raw_cutoff.strip() else None
    coverage_end = block.get("telemetry_coverage_end")
    end_epoch = themes.parse_iso_utc(coverage_end)
    cutoff_epoch = themes.parse_iso_utc(cutoff)
    if end_epoch is not None and (cutoff_epoch is None or end_epoch < cutoff_epoch):
        cutoff = str(coverage_end).strip()
    out: list[dict[str, Any]] = []
    for rec in block.get("records", ()):
        if not isinstance(rec, Mapping):
            continue
        raw_windows = rec.get("windows")
        windows: Mapping[str, Any] = raw_windows if isinstance(raw_windows, Mapping) else {}
        out.append({
            "commit_sha": str(rec.get("commit_sha", "")),
            "commit_ts": str(rec.get("commit_ts", "")),
            "file_path": str(rec.get("file_path", "")),
            "qualified_name": str(rec.get("qualified_name", "")),
            "fault_7d": _window_has_fault(windows.get("7d")),
            "fault_30d": _window_has_fault(windows.get("30d")),
            "monotonic_complexity_ratchet": _as_int(rec.get("complexity_ratchet_streak")) > 0,
            "telemetry_covered": rec.get("telemetry_covered") is not False,
        })
    return out, cutoff


def _event_matches_bucket(ev: Mapping[str, Any], target_bucket: str, extract_bucket: str) -> bool:
    ev_bucket = str(ev.get("project_bucket") or "").strip()
    if ev_bucket:
        return ev_bucket == target_bucket
    return target_bucket == extract_bucket


def _extract_bridge_buckets(extract_data: Mapping[str, Any] | None) -> set[str]:
    if not isinstance(extract_data, Mapping):
        return set()
    block = extract_data.get("bridges")
    if not isinstance(block, Mapping):
        return set()
    buckets: set[str] = set()
    for key in ("agent_rails", "jev_guard"):
        bridge = block.get(key)
        if not isinstance(bridge, Mapping):
            continue
        for ev in bridge.get("events", ()):
            if isinstance(ev, Mapping):
                ev_bucket = str(ev.get("project_bucket") or "").strip()
                if ev_bucket:
                    buckets.add(ev_bucket)
    return buckets


def _hook_events_from_extract(
    extract_data: Mapping[str, Any],
    target_bucket: str,
    extract_bucket: str,
) -> list[dict[str, Any]]:
    block = extract_data.get("bridges")
    if not isinstance(block, Mapping):
        return []
    events: list[dict[str, Any]] = []
    rails = block.get("agent_rails")
    if isinstance(rails, Mapping):
        for ev in rails.get("events", ()):
            if not isinstance(ev, Mapping) or not _event_matches_bucket(
                ev, target_bucket, extract_bucket
            ):
                continue
            dec = str(ev.get("decision", "")).lower()
            src = str(ev.get("rule_id") or ev.get("hook_event") or "unknown")
            events.append({
                "source": f"agent_rails:{src}",
                "blocked": dec in _BLOCKED_DECISIONS,
                "triggered": dec not in _NOOP_DECISIONS,
                "cancelled": dec in _CANCELLED_DECISIONS,
                "latency_ms": _as_float(ev.get("latency_ms")),
            })
    jev = block.get("jev_guard")
    if isinstance(jev, Mapping):
        for ev in jev.get("events", ()):
            if not isinstance(ev, Mapping) or not _event_matches_bucket(
                ev, target_bucket, extract_bucket
            ):
                continue
            dec = str(ev.get("decision", "")).lower()
            events.append({
                "source": f"jev_guard:{ev.get('policy') or 'unknown'}",
                "blocked": dec in _BLOCKED_DECISIONS,
                "triggered": dec not in _NOOP_DECISIONS,
                "cancelled": False,
                "latency_ms": _as_float(ev.get("latency_ms")),
            })
    return events


def _jev_candidates_from_extract(
    extract_data: Mapping[str, Any],
) -> dict[str, list[dict[str, Any]]]:
    explicit = extract_data.get("jev_candidates")
    if isinstance(explicit, Mapping):
        return {
            str(k): [dict(item) for item in v if isinstance(item, Mapping)]
            for k, v in explicit.items()
            if isinstance(v, Sequence)
        }
    git_block = extract_data.get("git")
    if not isinstance(git_block, Mapping):
        return {}
    weakened: list[dict[str, Any]] = []
    for td in git_block.get("test_deltas", ()):
        if not isinstance(td, Mapping):
            continue
        if (
            _as_int(td.get("delta_assertion_count")) < 0
            or _as_int(td.get("delta_skip_xfail_count")) > 0
        ):
            weakened.append({
                "item_id": f"{td.get('commit_sha', '')}:{td.get('file_path', '')}",
                "diff_summary": (
                    f"test_file={td.get('file_path', '')} "
                    f"delta_assertions={_as_int(td.get('delta_assertion_count'))} "
                    f"delta_skips={_as_int(td.get('delta_skip_xfail_count'))} "
                    f"delta_mocks={_as_int(td.get('delta_mock_count'))}"
                ),
            })
    return {"test_assertion_weakened": weakened} if weakened else {}


@dataclass(frozen=True)
class _ThemeBuildContext:
    windows_meta: Mapping[str, Any]
    extract_bucket: str
    extract_data: Mapping[str, Any] | None
    extra_caveats: Sequence[dict[str, str]]
    telemetry_audits: Mapping[str, Mapping[str, Any]] = field(default_factory=dict)


def _fault_telemetry_available(extract_data: Mapping[str, Any]) -> bool:
    if extract_data.get("clickhouse_enriched") is False:
        return False
    block = extract_data.get("fault_linkage")
    if isinstance(block, Mapping):
        summary = block.get("summary")
        if isinstance(summary, Mapping) and summary.get("fault_evidence") == "git_only":
            return False
        if "telemetry_coverage_start" in block or "telemetry_coverage_end" in block:
            return bool(block.get("telemetry_coverage_start")) and bool(
                block.get("telemetry_coverage_end")
            )
    return True


def _build_bucket_data(
    name: str,
    task_rows: Sequence[Mapping[str, Any]],
    tool_rows: Sequence[Mapping[str, Any]],
    judge_rows: Sequence[Mapping[str, Any]],
    ctx: _ThemeBuildContext,
) -> themes.BucketData:
    bucket_class = next(
        (str(t["bucket_class"]) for t in task_rows if t.get("bucket_class")),
        "",
    )
    extract_for_bucket = ctx.extract_data if name == ctx.extract_bucket else None
    if extract_for_bucket is not None:
        ae18_base = _ae18_baseline_for_themes(extract_for_bucket)
        markers = _regime_markers_from_extract(extract_for_bucket)
        ast_snaps = _ast_snapshots_from_extract(extract_for_bucket)
        faults, fault_cutoff = _fault_linkages_from_extract(extract_for_bucket)
        jev_cands = _jev_candidates_from_extract(extract_for_bucket)
        telemetry_available = _fault_telemetry_available(extract_for_bucket)
        raw_extract_caveats = extract_for_bucket.get("caveats")
        extract_caveats = [
            dict(item)
            for item in (raw_extract_caveats if isinstance(raw_extract_caveats, list) else ())
            if isinstance(item, Mapping)
        ]
    else:
        ae18_base, markers, ast_snaps, faults, fault_cutoff, jev_cands = {}, [], [], [], None, {}
        telemetry_available, extract_caveats = True, []
    hook_evs = (
        _hook_events_from_extract(ctx.extract_data, name, ctx.extract_bucket)
        if ctx.extract_data is not None
        else []
    )
    return themes.BucketData(
        project_bucket=name,
        bucket_class=bucket_class,
        windows=dict(ctx.windows_meta),
        ae18_baseline=ae18_base,
        regime_markers=markers,
        tasks=task_rows,
        tool_calls=tool_rows,
        ast_snapshots=ast_snaps,
        fault_linkages=faults,
        fault_observation_cutoff=fault_cutoff,
        fault_telemetry_available=telemetry_available,
        hook_events=hook_evs,
        sidecar_judges=judge_rows,
        telemetry_audit=dict(ctx.telemetry_audits.get(name, {})),
        jev_candidates=jev_cands,
        extra_caveats=[*ctx.extra_caveats, *extract_caveats],
    )


def _group_rows_by_bucket(rows: Sequence[dict[str, Any]]) -> dict[str, list[dict[str, Any]]]:
    grouped: dict[str, list[dict[str, Any]]] = defaultdict(list)
    for row in rows:
        grouped[str(row.get("project_bucket") or "unattributed")].append(row)
    return grouped


def theme_packets(  # noqa: PLR0913
    run: facts.SqlRunner,
    *,
    bucket: str = "",
    theme_ids: Sequence[str] = (),
    days: int = 90,
    recent_days: int = 14,
    prior_days: int = 42,
    window_mode: str = "calendar",
    harness: str = "",
    since: str | None = None,
    until: str | None = None,
    hygiene: str = "",
    extract_data: Mapping[str, Any] | None = None,
    jev_runner: themes.JevSliceRunner | None = None,
    extra_caveats: Sequence[dict[str, str]] = (),
    database: str = facts.DATABASE,
    as_of: dt.date | None = None,
) -> dict[str, Any]:
    """Stage 2 deterministic TH-01..TH-12 theme packets with AE-19 trend gating."""
    db = _validate_db(database)
    _validate_positive("days", days)
    _validate_positive("recent_days", recent_days)
    _validate_positive("prior_days", prior_days)
    if window_mode not in {"calendar", "active_days"}:
        raise ValueError("window_mode must be 'calendar' or 'active_days'")
    selected_themes = list(theme_ids) if theme_ids else list(themes.THEME_REGISTRY)
    unknown = [tid for tid in selected_themes if tid not in themes.THEME_REGISTRY]
    if unknown:
        raise ValueError(f"unknown theme_id(s): {', '.join(unknown)}")

    spec = _ThemeFilterSpec(
        days=days,
        database=db,
        harness=harness,
        since=since,
        until=until,
        hygiene=hygiene,
    )
    _hygiene_clause(spec)
    tasks_by_bucket = _group_rows_by_bucket(
        _attach_task_tool_outcomes(
            run, spec, _mark_spawned_child_tasks(run, db, _theme_task_rows(run, spec, bucket))
        )
    )
    tools_by_bucket = _group_rows_by_bucket(_query_rows(run, _theme_tools_sql(spec, bucket)))
    judges_by_bucket, judge_caveats = _theme_sidecar_judges(run, spec, bucket)
    audits_by_bucket = _theme_telemetry_audit(run, spec, bucket)

    extract_bucket = (
        str(extract_data.get("project_bucket", "")).strip()
        if isinstance(extract_data, Mapping)
        else ""
    )
    bucket_names = (
        set(tasks_by_bucket) | set(tools_by_bucket) | set(judges_by_bucket) | set(audits_by_bucket)
    )
    if extract_bucket and (not bucket or bucket == extract_bucket):
        bucket_names.add(extract_bucket)
    for bridge_bucket in _extract_bridge_buckets(extract_data):
        if not bucket or bucket == bridge_bucket:
            bucket_names.add(bridge_bucket)
    if bucket and not bucket_names:
        bucket_names.add(bucket)

    observation_date = _observation_date(as_of, until)
    ctx = _ThemeBuildContext(
        windows_meta={
            "days": days,
            "recent_days": recent_days,
            "baseline_days": prior_days,
            "prior_days": prior_days,
            "window_mode": window_mode,
            "as_of": observation_date.isoformat(),
        },
        extract_bucket=extract_bucket,
        extract_data=extract_data,
        extra_caveats=[*extra_caveats, *judge_caveats],
        telemetry_audits=audits_by_bucket,
    )
    bucket_models = [
        _build_bucket_data(
            name,
            tasks_by_bucket.get(name, []),
            tools_by_bucket.get(name, []),
            judges_by_bucket.get(name, []),
            ctx,
        )
        for name in sorted(bucket_names)
    ]
    packets = themes.build_all_theme_packets(
        bucket_models,
        theme_ids=selected_themes,
        trend_gate=themes.make_trend_gate(window_mode, as_of=observation_date),
        jev_runner=jev_runner,
    )
    return {
        "schema_version": themes.THEME_PACKET_SCHEMA_VERSION,
        "window_days": days,
        "windows": {
            "recent_days": recent_days,
            "prior_days": prior_days,
            "window_mode": window_mode,
            "as_of": observation_date.isoformat(),
        },
        "filters": {
            "bucket": bucket,
            "themes": selected_themes,
            "harness": harness,
            "since": since,
            "until": until,
            "hygiene": hygiene,
        },
        "jev_enabled": jev_runner is not None,
        "bucket_count": len(packets),
        "packets": packets,
    }
