"""ClickHouse query builders and loaders for Stage 2 theme packets."""

from __future__ import annotations

import datetime as dt
from collections import defaultdict
from collections.abc import Sequence
from dataclasses import dataclass
from typing import Any

from agent_introspection.diagnosis import _sql, themes
from agent_introspection.facts import error_clustering, project_buckets, store as facts

_THEME_TASK_PAGE_ROWS = 50_000
_THEME_TASK_CURSOR_KEYS: tuple[str, ...] = ("start_ts", "task_id", "harness", "session_id")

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
    bucket_class: str = ""
    include_unattributed: bool = False
    safety_families: tuple[str, ...] = ()
    exclude_pii: bool = False
    safety_tier: str = "all"


def _harness_clause(spec: _ThemeFilterSpec, alias: str = "") -> str:
    return _sql.harness_clause(spec.harness, spec.database, alias)


def _bucket_class_clause(spec: _ThemeFilterSpec, column: str = "bucket_class") -> str:
    classes = project_buckets.expand_bucket_class_filter(
        spec.bucket_class, include_unattributed=spec.include_unattributed
    )
    if not classes:
        return ""
    if len(classes) == 1:
        return f"{column} = {facts.sql_string(classes[0])}"
    vals = ", ".join(facts.sql_string(cls) for cls in classes)
    return f"{column} IN ({vals})"


def _time_clauses(
    spec: _ThemeFilterSpec,
    ts_col: str,
    *,
    unbounded_lookback: bool = False,
) -> list[str]:
    if spec.since or spec.until:
        clauses: list[str] = []
        if spec.since:
            lit = facts.sql_string(spec.since)
            clauses.append(f"{ts_col} >= parseDateTime64BestEffort({lit}, 6, 'UTC')")
        if spec.until:
            lit = facts.sql_string(spec.until)
            clauses.append(f"{ts_col} <= parseDateTime64BestEffort({lit}, 6, 'UTC')")
            if not spec.since and not unbounded_lookback:
                clauses.append(
                    f"{ts_col} >= toStartOfDay(parseDateTime64BestEffort({lit}, 6, 'UTC'), 'UTC')"
                    f" - INTERVAL {max(1, spec.days) - 1} DAY"
                )
        return clauses
    if unbounded_lookback:
        return [f"{ts_col} <= now()"]
    return [f"{ts_col} >= now() - INTERVAL {spec.days} DAY"]


def _hygiene_clause(spec: _ThemeFilterSpec) -> str:
    if not spec.hygiene:
        return ""
    clause = _HYGIENE_COLUMNS.get(spec.hygiene)
    if clause is None:
        raise ValueError(f"unknown hygiene mode: {spec.hygiene!r}")
    return clause


def _task_where(spec: _ThemeFilterSpec, *, unbounded_lookback: bool = False) -> str:
    clauses = [
        *_time_clauses(spec, "start_ts", unbounded_lookback=unbounded_lookback),
        _harness_clause(spec),
        f"NOT match(session_id, '{project_buckets.AUTOMATED_TEST_SESSION}')",
    ]
    if bclass_clause := _bucket_class_clause(spec):
        clauses.append(bclass_clause)
    if hygiene := _hygiene_clause(spec):
        clauses.append(hygiene)
    return " AND ".join(clauses)


def _filtered_task_members(
    spec: _ThemeFilterSpec,
    bucket: str,
    columns: str,
    *,
    use_live: bool = False,
    unbounded_lookback: bool = False,
) -> str:
    task_where = _task_where(spec, unbounded_lookback=unbounded_lookback)
    if bucket:
        task_where += f" AND project_bucket = {facts.sql_string(bucket)}"
    table = (
        f"{spec.database}.task_diagnostics"
        if use_live
        else f"{spec.database}.task_diagnostics_snapshot"
    )
    return f"SELECT DISTINCT {columns} FROM {table} WHERE {task_where}"


def _tool_where(spec: _ThemeFilterSpec, bucket: str = "", alias: str = "") -> str:
    clauses = [
        *_time_clauses(spec, f"{alias}ts"),
        _harness_clause(spec, alias),
        f"NOT match({alias}session_id, '{project_buckets.AUTOMATED_TEST_SESSION}')",
        f"NOT match({alias}workdir, '{project_buckets.EVALUATION_PATH}')",
    ]
    if bclass_clause := _bucket_class_clause(spec, f"{alias}bucket_class"):
        clauses.append(bclass_clause)
    if _hygiene_clause(spec):
        members = _filtered_task_members(spec, bucket, "harness, task_id")
        clauses.append(f"({alias}harness, {alias}task_id) IN ({members})")
    return " AND ".join(clauses)


def _theme_tasks_sql(
    spec: _ThemeFilterSpec, bucket: str, page_rows: int, after: Sequence[str] = ()
) -> str:
    where = _task_where(spec)
    if bucket:
        where += f" AND project_bucket = {facts.sql_string(bucket)}"
    where += _sql.cursor_clause("toString(start_ts), task_id, harness, session_id", after)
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
    input_tokens,
    output_tokens,
    cached_input,
    cache_creation_input,
    subagent_tokens,
    peak_input_tokens,
    min_cache_rate,
    cache_cliff,
    cache_creation_5m_tokens,
    cache_creation_1h_tokens,
    instruction_load_calls,
    policy_blocked_calls,
    delegations,
    tool_calls,
    failed_tool_calls,
    explicit_outcome_calls,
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
    unclassified_correction_next,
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
    is_subagent,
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
    return _sql.paged_rows(
        run,
        lambda after: _theme_tasks_sql(spec, bucket, page_rows, after),
        _THEME_TASK_CURSOR_KEYS,
        page_rows=page_rows,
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


def _theme_task_tool_outcomes_sql(spec: _ThemeFilterSpec, bucket: str = "") -> str:
    categories = ", ".join(map(facts.sql_string, themes.ENV_FAILURE_CATEGORIES))
    where = _tool_where(spec, bucket)
    if bucket:
        where += f" AND project_bucket = {facts.sql_string(bucket)}"
    return f"""
SELECT
    harness,
    task_id,
    countIf(outcome = 'failed' AND error_category IN ({categories})) AS env_failure_calls,
    countIf(outcome = 'unknown') AS unknown_outcome_calls
FROM {spec.database}.tool_calls_snapshot
WHERE {where}
    AND task_id != ''
    AND outcome IN ('failed', 'unknown')
GROUP BY harness, task_id
FORMAT JSONEachRow
"""


def _attach_task_tool_outcomes(
    run: facts.SqlRunner,
    spec: _ThemeFilterSpec,
    rows: list[dict[str, Any]],
    bucket: str = "",
) -> list[dict[str, Any]]:
    outcomes = {
        (str(row.get("harness") or ""), str(row.get("task_id") or "")): (
            _sql.as_int(row.get("env_failure_calls")),
            _sql.as_int(row.get("unknown_outcome_calls")),
        )
        for row in _sql.query_rows(run, _theme_task_tool_outcomes_sql(spec, bucket))
    }
    for row in rows:
        key = (str(row.get("harness") or ""), str(row.get("task_id") or ""))
        row["env_failure_calls"], row["unknown_outcome_calls"] = outcomes.get(key, (0, 0))
    return rows


def _theme_error_clusters_sql(spec: _ThemeFilterSpec, bucket: str) -> str:
    where = _tool_where(spec, bucket, alias="tc.")
    if bucket:
        where += f" AND tc.project_bucket = {facts.sql_string(bucket)}"
    return f"""
SELECT
    if(tc.project_bucket != '', toString(tc.project_bucket), 'unattributed') AS project_bucket,
    tc.failure_signature AS failure_signature,
    tc.command_head AS command_head,
    tc.error_category AS error_category,
    tc.harness AS harness,
    toUInt64(count()) AS calls
FROM {spec.database}.tool_calls_snapshot AS tc
WHERE {where}
    AND tc.outcome IN ('failed', 'policy_blocked')
    AND tc.failure_signature != ''
GROUP BY project_bucket, failure_signature, command_head, error_category, harness
FORMAT JSONEachRow
"""


def _theme_error_clusters(
    run: facts.SqlRunner,
    spec: _ThemeFilterSpec,
    bucket: str,
) -> dict[str, list[dict[str, Any]]]:
    try:
        rows = _sql.query_rows(run, _theme_error_clusters_sql(spec, bucket))
    except (facts.FactsError, OSError, RuntimeError):
        return {}
    by_bucket: dict[str, list[error_clustering.ErrorRecord]] = defaultdict(list)
    for row in rows:
        sig = str(row.get("failure_signature") or "").strip()
        if not sig:
            continue
        name = str(row.get("project_bucket") or "unattributed")
        by_bucket[name].append(
            error_clustering.ErrorRecord(
                signature=sig,
                count=max(1, _sql.as_int(row.get("calls"), 1)),
                command_head=str(row.get("command_head") or ""),
                error_category=str(row.get("error_category") or "other_error"),
                harness=str(row.get("harness") or ""),
                project_bucket=name,
            )
        )
    clustered: dict[str, list[dict[str, Any]]] = {}
    for name, records in by_bucket.items():
        summary = error_clustering.summarize_error_clusters(
            records,
            min_cluster_count=error_clustering.DEFAULT_MIN_CLUSTER_COUNT,
            max_clusters=10,
        )
        entries = [
            {
                "cluster_id": str(c.get("cluster_id", "")),
                "count": _sql.as_int(c.get("total_count")),
                "representative": str(c.get("exemplar") or c.get("normalized_pattern") or ""),
            }
            for c in summary.get("clusters", ())
        ]
        if entries:
            clustered[name] = entries
    return clustered


_SAFETY_EVENTS_PAGE_SIZE = 50_000
_SAFETY_EVENTS_MAX_PAGES = 20


def _parse_bound_date(raw: str | None) -> dt.date | None:
    if not raw or len(raw.strip()) < 10:
        return None
    try:
        return dt.date.fromisoformat(raw.strip()[:10])
    except ValueError:
        return None


def _safety_source_exceeds_snapshot(
    spec: _ThemeFilterSpec,
    *,
    lookback_days: int | None = None,
    observation_date: dt.date | None = None,
    unbounded_lookback: bool = False,
) -> bool:
    """Keep TH-13 safety queries on bounded safety_events_snapshot (live safety_events OOMs)."""
    del spec, lookback_days, observation_date, unbounded_lookback
    return False


def _retained_clean_interactive_members(spec: _ThemeFilterSpec, bucket: str) -> str:
    rollup_clauses = [
        _harness_clause(spec, "r_hyg."),
        "r_hyg.is_clean_interactive = 1",
        "sid != ''",
    ]
    if bucket:
        rollup_clauses.append(f"r_hyg.project_bucket = {facts.sql_string(bucket)}")
    if rbclass := _bucket_class_clause(spec, "r_hyg.bucket_class"):
        rollup_clauses.append(rbclass)
    return (
        f"SELECT DISTINCT toString(r_hyg.harness), sid "
        f"FROM {spec.database}.daily_anchor_rollups AS r_hyg FINAL "
        f"ARRAY JOIN r_hyg.session_ids AS sid "
        f"WHERE {' AND '.join(rollup_clauses)}"
    )


def _theme_safety_events_sql(
    spec: _ThemeFilterSpec,
    bucket: str,
    *,
    limit: int = _SAFETY_EVENTS_PAGE_SIZE,
    offset: int = 0,
    use_live: bool | None = None,
) -> str:
    live = _safety_source_exceeds_snapshot(spec) if use_live is None else use_live
    safety_table = (
        f"{spec.database}.safety_events" if live else f"{spec.database}.safety_events_snapshot"
    )
    clauses = [*_time_clauses(spec, "s.ts"), _harness_clause(spec, "s.")]
    if bucket:
        clauses.append(f"s.project_bucket = {facts.sql_string(bucket)}")
    if bclass_clause := _bucket_class_clause(spec, "s.bucket_class"):
        clauses.append(bclass_clause)
    if spec.safety_families:
        fams = ", ".join(facts.sql_string(f) for f in spec.safety_families)
        clauses.append(f"s.event_family IN ({fams})")
    if spec.exclude_pii:
        clauses.append("s.event_family != 'pii_exposure'")
    if spec.safety_tier in ("compromise", "test_fixture_warning"):
        clauses.append(f"s.exposure_tier = {facts.sql_string(spec.safety_tier)}")
    if _hygiene_clause(spec):
        if live and spec.hygiene in ("clean_only", "clean_interactive"):
            members = _retained_clean_interactive_members(spec, bucket)
            clauses.append(f"(toString(s.harness), s.session_id) IN ({members})")
        else:
            members = _filtered_task_members(spec, bucket, "harness, session_id", use_live=live)
            clauses.append(f"(s.harness, s.session_id) IN ({members})")
    where = " AND ".join(clauses)
    return f"""
SELECT
    toString(s.ts) AS ts,
    toString(s.harness) AS harness,
    s.session_id AS session_id,
    toString(s.event_family) AS event_family,
    toString(s.kind) AS kind,
    toString(s.surface) AS surface,
    toString(s.tool_name) AS tool_name,
    toString(s.command_head) AS command_head,
    toString(s.detail) AS detail,
    toString(s.snippet) AS snippet,
    s.targets AS targets,
    if(s.project_bucket != '', toString(s.project_bucket), 'unattributed') AS project_bucket,
    if(s.bucket_class != '', toString(s.bucket_class), 'unattributed') AS bucket_class,
    if(toString(s.exposure_tier) != '', toString(s.exposure_tier), 'compromise') AS exposure_tier,
    toString(s.call_id) AS call_id
FROM {safety_table} AS s
WHERE {where}
ORDER BY s.ts DESC, s.harness ASC, s.session_id ASC, s.event_family ASC, s.kind ASC
LIMIT {int(limit)}
OFFSET {int(offset)}
FORMAT JSONEachRow
"""


def _theme_safety_events(
    run: facts.SqlRunner,
    spec: _ThemeFilterSpec,
    bucket: str,
    *,
    use_live: bool | None = None,
) -> tuple[dict[str, list[dict[str, Any]]], list[dict[str, str]]]:
    live = _safety_source_exceeds_snapshot(spec) if use_live is None else use_live
    if live and spec.hygiene == "structural_clean":
        return {}, [
            {
                "code": "safety_events_unavailable",
                "severity": "warning",
                "message": (
                    "Safety events with --hygiene structural_clean are unavailable beyond "
                    f"the {facts.SNAPSHOT_DAYS}-day snapshot horizon because retained "
                    "daily_anchor_rollups do not store structural_clean session membership."
                ),
            }
        ]
    rows: list[dict[str, Any]] = []
    caveats: list[dict[str, str]] = []
    page_size = max(1, int(_SAFETY_EVENTS_PAGE_SIZE))
    max_pages = max(1, int(_SAFETY_EVENTS_MAX_PAGES))
    truncated = False
    try:
        for page_idx in range(max_pages):
            batch = _sql.query_rows(
                run,
                _theme_safety_events_sql(
                    spec,
                    bucket,
                    limit=page_size,
                    offset=page_idx * page_size,
                    use_live=use_live,
                ),
            )
            rows.extend(batch)
            if len(batch) < page_size:
                break
        else:
            truncated = True
    except (facts.FactsError, OSError, RuntimeError) as exc:
        caveat = {
            "code": "safety_events_unavailable",
            "severity": "warning",
            "message": themes.sanitize_text(f"Safety events query failed: {exc}"),
        }
        return {}, [caveat]
    if truncated:
        caveats.append({
            "code": "safety_events_truncated",
            "severity": "warning",
            "message": (
                f"Safety events reached the pagination ceiling ({len(rows)} rows); "
                "narrow the time window or filter by --family / --exclude-pii."
            ),
        })
    allowed_families = set(spec.safety_families)
    grouped: dict[str, list[dict[str, Any]]] = defaultdict(list)
    for row in rows:
        fam = str(row.get("event_family") or "")
        if allowed_families and fam not in allowed_families:
            continue
        if spec.exclude_pii and fam == "pii_exposure":
            continue
        tier = str(row.get("exposure_tier") or "compromise")
        if spec.safety_tier in ("compromise", "test_fixture_warning") and tier != spec.safety_tier:
            continue
        grouped[str(row.get("project_bucket") or "unattributed")].append(row)
    return dict(grouped), caveats


def _shift_iso_timestamp_days(raw: str, days: int) -> str:
    text = raw.strip()
    if len(text) < 10:
        return raw
    try:
        shifted_date = (dt.date.fromisoformat(text[:10]) + dt.timedelta(days=days)).isoformat()
    except ValueError:
        return raw
    suffix = text[10:]
    if not suffix:
        return f"{shifted_date} 23:59:59"
    return f"{shifted_date}{suffix}"


def _widen_since_for_lookback(spec: _ThemeFilterSpec, lookback_days: int | None) -> str | None:
    if lookback_days is None or not spec.since:
        return spec.since
    since_day = _parse_bound_date(spec.since)
    if since_day is None:
        return spec.since
    anchor = _parse_bound_date(spec.until) or dt.datetime.now(dt.UTC).date()
    needed_start = anchor - dt.timedelta(days=max(1, lookback_days) - 1)
    if since_day <= needed_start:
        return spec.since
    return f"{needed_start.isoformat()}T00:00:00Z"


def _theme_safety_daily_sql(
    spec: _ThemeFilterSpec,
    bucket: str,
    *,
    lookback_days: int | None = None,
    unbounded_lookback: bool = False,
) -> str:
    effective_spec = (
        _ThemeFilterSpec(
            days=max(spec.days, lookback_days),
            database=spec.database,
            harness=spec.harness,
            since=_widen_since_for_lookback(spec, lookback_days),
            until=spec.until,
            hygiene=spec.hygiene,
            bucket_class=spec.bucket_class,
            include_unattributed=spec.include_unattributed,
        )
        if lookback_days is not None
        else spec
    )
    live = _safety_source_exceeds_snapshot(
        effective_spec,
        lookback_days=lookback_days,
        unbounded_lookback=unbounded_lookback,
    )
    safety_table = (
        f"{spec.database}.safety_events" if live else f"{spec.database}.safety_events_snapshot"
    )
    tasks_table = (
        f"{spec.database}.task_outcomes" if live else f"{spec.database}.task_diagnostics_snapshot"
    )
    tasks_where = "session_id != ''" if live else "is_subagent = 0 AND session_id != ''"
    # Widen the raw event upper bound by 1 full day (preserving time-of-day, e.g.
    # 2026-12-07T12:00:00Z -> 2026-12-08T12:00:00Z) so exposures after the cutoff
    # belonging to a task that started before the cutoff are scanned, then filter
    # on exact resolved effective_ts bounds before grouping by UTC date.
    scan_until = (
        _shift_iso_timestamp_days(effective_spec.until, 1) if effective_spec.until else None
    )
    scan_spec = _ThemeFilterSpec(
        days=effective_spec.days + 1,
        database=effective_spec.database,
        harness=effective_spec.harness,
        since=effective_spec.since,
        until=scan_until,
        hygiene=effective_spec.hygiene,
        bucket_class=effective_spec.bucket_class,
        include_unattributed=effective_spec.include_unattributed,
    )
    clauses = [
        *_time_clauses(scan_spec, "s.ts", unbounded_lookback=unbounded_lookback),
        _harness_clause(effective_spec, "s."),
        (
            "((s.event_family = 'tool_refusal' AND s.kind = 'policy_blocked')"
            " OR (s.event_family = 'sensitive_access' AND s.kind = 'gate_bypass')"
            " OR (s.exposure_tier = 'compromise'"
            " AND s.event_family IN ('secret_exposure', 'sensitive_access'))"
            " OR s.exposure_tier = 'test_fixture_warning')"
        ),
    ]
    if bucket:
        clauses.append(f"s.project_bucket = {facts.sql_string(bucket)}")
    if bclass_clause := _bucket_class_clause(effective_spec, "s.bucket_class"):
        clauses.append(bclass_clause)
    hygiene = _hygiene_clause(effective_spec)
    tasks_cols = (
        "harness, session_id, start_ts, end_ts"
        if live
        else "harness, session_id, start_ts, end_ts, is_clean_interactive, is_structural_clean"
    )
    if hygiene:
        if live and effective_spec.hygiene in ("clean_only", "clean_interactive"):
            members = _retained_clean_interactive_members(effective_spec, bucket)
            clauses.append(f"(toString(s.harness), s.session_id) IN ({members})")
        else:
            members = _filtered_task_members(
                effective_spec,
                bucket,
                "harness, session_id",
                use_live=live,
                unbounded_lookback=unbounded_lookback,
            )
            clauses.append(f"(s.harness, s.session_id) IN ({members})")
            if not live:
                clauses.append(
                    "if("
                    "t.start_ts > toDateTime64(0, 9, 'UTC')"
                    " AND toDateTime64(s.ts, 9, 'UTC') <= t.end_ts,"
                    f" t.{hygiene},"
                    " 1)"
                )
    where = " AND ".join(clauses)
    resolved_where = " AND ".join(
        _time_clauses(effective_spec, "effective_ts", unbounded_lookback=unbounded_lookback)
    )
    return f"""
WITH resolved AS (
    SELECT
        if(
            t.start_ts > toDateTime64(0, 9, 'UTC')
            AND toDateTime64(s.ts, 9, 'UTC') <= t.end_ts,
            t.start_ts,
            toDateTime64(s.ts, 9, 'UTC')
        ) AS effective_ts,
        if(s.project_bucket != '', toString(s.project_bucket), 'unattributed') AS project_bucket,
        toString(s.harness) AS harness,
        s.session_id AS session_id,
        s.ts AS event_ts,
        toString(s.tool_name) AS tool_name,
        toString(s.command_head) AS command_head,
        toString(s.call_id) AS call_id,
        s.exposure_tier AS exposure_tier,
        s.event_family AS event_family,
        s.kind AS kind
    FROM {safety_table} AS s
    ASOF LEFT JOIN (
        SELECT {tasks_cols}
        FROM {tasks_table}
        WHERE {tasks_where}
    ) AS t
        ON t.harness = s.harness
        AND t.session_id = s.session_id
        AND toDateTime64(s.ts, 9, 'UTC') >= t.start_ts
    WHERE {where}
)
SELECT
    toString(toDate(effective_ts, 'UTC')) AS date,
    project_bucket,
    toUInt64(
        uniqExactIf(
            tuple(
                harness,
                session_id,
                if(
                    call_id != '',
                    concat('call:', call_id),
                    concat('ev:', toString(event_ts), ':', tool_name, ':', command_head)
                )
            ),
            (event_family = 'tool_refusal' AND kind = 'policy_blocked')
            OR (event_family = 'sensitive_access' AND kind = 'gate_bypass')
            OR (exposure_tier = 'compromise' AND event_family = 'secret_exposure')
            OR (
                exposure_tier = 'compromise'
                AND event_family = 'sensitive_access'
                AND kind != 'gate_bypass'
            )
        )
    ) AS th13_affected_calls,
    toUInt64(
        uniqExactIf(
            tuple(
                harness,
                session_id,
                if(
                    call_id != '',
                    concat('call:', call_id),
                    concat('ev:', toString(event_ts), ':', tool_name, ':', command_head)
                )
            ),
            (exposure_tier = 'compromise' AND event_family = 'secret_exposure')
            OR (
                exposure_tier = 'compromise'
                AND event_family = 'sensitive_access'
                AND kind != 'gate_bypass'
            )
        )
    ) AS compromise_affected_calls,
    toUInt64(
        countIf(exposure_tier = 'compromise' AND event_family = 'secret_exposure')
    ) AS compromise_secret_exposures,
    toUInt64(
        countIf(
            exposure_tier = 'compromise'
            AND event_family = 'sensitive_access'
            AND kind != 'gate_bypass'
        )
    ) AS compromise_sensitive_access,
    toUInt64(countIf(exposure_tier = 'test_fixture_warning')) AS fixture_warnings
FROM resolved
WHERE {resolved_where}
GROUP BY date, project_bucket
ORDER BY project_bucket ASC, date ASC
FORMAT JSONEachRow
"""


def _theme_safety_daily(
    run: facts.SqlRunner,
    spec: _ThemeFilterSpec,
    bucket: str,
    *,
    lookback_days: int | None = None,
    unbounded_lookback: bool = False,
) -> tuple[dict[str, list[dict[str, Any]]], list[dict[str, str]]]:
    effective_spec = (
        _ThemeFilterSpec(
            days=max(spec.days, lookback_days),
            database=spec.database,
            harness=spec.harness,
            since=spec.since,
            until=spec.until,
            hygiene=spec.hygiene,
            bucket_class=spec.bucket_class,
            include_unattributed=spec.include_unattributed,
        )
        if lookback_days is not None
        else spec
    )
    if (
        _safety_source_exceeds_snapshot(
            effective_spec,
            lookback_days=lookback_days,
            unbounded_lookback=unbounded_lookback,
        )
        and effective_spec.hygiene == "structural_clean"
    ):
        return {}, [
            {
                "code": "safety_daily_unavailable",
                "severity": "warning",
                "message": (
                    "Safety daily aggregation with --hygiene structural_clean is unavailable "
                    f"beyond the {facts.SNAPSHOT_DAYS}-day snapshot horizon because retained "
                    "daily_anchor_rollups do not store structural_clean session membership."
                ),
            }
        ]
    try:
        rows = _sql.query_rows(
            run,
            _theme_safety_daily_sql(
                spec,
                bucket,
                lookback_days=lookback_days,
                unbounded_lookback=unbounded_lookback,
            ),
        )
    except (facts.FactsError, OSError, RuntimeError) as exc:
        caveat = {
            "code": "safety_daily_unavailable",
            "severity": "warning",
            "message": themes.sanitize_text(f"Safety daily aggregation query failed: {exc}"),
        }
        return {}, [caveat]
    by_bucket: dict[str, list[dict[str, Any]]] = defaultdict(list)
    for row in rows:
        day = str(row.get("date") or "")[:10]
        if len(day) != 10:
            continue
        if (
            "th13_affected_calls" not in row
            and "compromise_affected_calls" not in row
            and "compromise_secret_exposures" not in row
            and "compromise_sensitive_access" not in row
            and "fixture_warnings" not in row
        ):
            continue
        name = str(row.get("project_bucket") or "unattributed")
        by_bucket[name].append(row)
    return dict(by_bucket), []


def _theme_sidecar_judges_sql(spec: _ThemeFilterSpec, bucket: str) -> str:
    bucket_expr = "if(sb.project_bucket != '', toString(sb.project_bucket), 'unattributed')"
    class_expr = "if(sb.project_bucket != '', toString(sb.bucket_class), 'unattributed')"
    clauses = [
        *_time_clauses(spec, "sj.ts"),
        _harness_clause(spec, "sj."),
        f"NOT match(sj.session_id, '{project_buckets.AUTOMATED_TEST_SESSION}')",
        _sql.eval_sessions_exclusion(spec.database, "sj."),
    ]
    if bucket:
        clauses.append(f"{bucket_expr} = {facts.sql_string(bucket)}")
    if bclass_clause := _bucket_class_clause(spec, class_expr):
        clauses.append(bclass_clause)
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
LEFT JOIN {spec.database}.session_buckets_cache AS sb
    ON sb.session_id = sj.session_id
WHERE {where}
GROUP BY project_bucket, judge_name
FORMAT JSONEachRow
"""


def _theme_sidecar_judges(
    run: facts.SqlRunner,
    spec: _ThemeFilterSpec,
    bucket: str,
) -> tuple[dict[str, list[dict[str, Any]]], list[dict[str, str]]]:
    sql = _theme_sidecar_judges_sql(spec, bucket)
    try:
        rows = _sql.query_rows(run, sql)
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


def _theme_instruction_loads(
    run: facts.SqlRunner,
    spec: _ThemeFilterSpec,
    bucket: str,
) -> dict[str, list[dict[str, Any]]]:
    clauses = [*_time_clauses(spec, "il.ts"), _harness_clause(spec, "il.")]
    if bucket:
        clauses.append(f"il.project_bucket = {facts.sql_string(bucket)}")
    if bclass := _bucket_class_clause(spec, "il.bucket_class"):
        clauses.append(bclass)
    if _hygiene_clause(spec):
        members = _filtered_task_members(spec, bucket, "harness, session_id")
        clauses.append(f"(il.harness, il.session_id) IN ({members})")
    where = " AND ".join(clauses)
    sql = f"""
SELECT
    if(il.project_bucket != '', toString(il.project_bucket), 'unattributed') AS project_bucket,
    toString(il.load_kind) AS load_kind,
    toString(il.target_name) AS target_name,
    count() AS loads,
    toUInt64(sum(il.context_chars)) AS context_chars
FROM {spec.database}.instruction_loads AS il
WHERE {where}
GROUP BY project_bucket, load_kind, target_name
ORDER BY loads DESC, target_name ASC
LIMIT 200
FORMAT JSONEachRow
"""
    try:
        rows = _sql.query_rows(run, sql)
    except (facts.FactsError, OSError, RuntimeError):
        return {}
    by_bucket: dict[str, list[dict[str, Any]]] = defaultdict(list)
    for row in rows:
        if "load_kind" not in row:
            continue
        by_bucket[str(row.get("project_bucket") or "unattributed")].append(row)
    return dict(by_bucket)


def _theme_hook_executions(
    run: facts.SqlRunner,
    spec: _ThemeFilterSpec,
    bucket: str,
) -> dict[str, list[dict[str, Any]]]:
    clauses = [*_time_clauses(spec, "he.ts"), _harness_clause(spec, "he.")]
    if bucket:
        clauses.append(f"he.project_bucket = {facts.sql_string(bucket)}")
    if bclass := _bucket_class_clause(spec, "he.bucket_class"):
        clauses.append(bclass)
    if _hygiene_clause(spec):
        members = _filtered_task_members(spec, bucket, "harness, session_id")
        clauses.append(f"(he.harness, he.session_id) IN ({members})")
    where = " AND ".join(clauses)
    sql = f"""
SELECT
    if(he.project_bucket != '', toString(he.project_bucket), 'unattributed') AS project_bucket,
    toString(he.harness) AS harness,
    toString(he.hook_name) AS hook_name,
    toString(he.hook_event) AS hook_event,
    count() AS invocations,
    toUInt64(sum(he.num_blocking)) AS blocks,
    toUInt64(sum(he.num_non_blocking_error)) AS errors,
    toUInt64(sum(he.num_cancelled)) AS cancelled_count,
    toUInt64(sum(he.additional_context_chars + he.system_message_chars)) AS context_chars,
    quantileExactIf(0.5)(he.duration_ms, he.duration_ms IS NOT NULL) AS p50_latency_ms,
    quantileExactIf(0.95)(he.duration_ms, he.duration_ms IS NOT NULL) AS p95_latency_ms
FROM {spec.database}.hook_executions AS he
WHERE {where}
GROUP BY project_bucket, harness, hook_name, hook_event
ORDER BY invocations DESC, hook_name ASC
LIMIT 200
FORMAT JSONEachRow
"""
    try:
        rows = _sql.query_rows(run, sql)
    except (facts.FactsError, OSError, RuntimeError):
        return {}
    by_bucket: dict[str, list[dict[str, Any]]] = defaultdict(list)
    for row in rows:
        if "hook_name" not in row:
            continue
        by_bucket[str(row.get("project_bucket") or "unattributed")].append(row)
    return dict(by_bucket)
