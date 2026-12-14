"""Annotated per-task Facts v2 trajectory and compressed phase summary for `diagnose session`."""

from __future__ import annotations

from collections import Counter, defaultdict
from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from datetime import UTC, datetime
from typing import Any

from agent_introspection.diagnosis import _sql
from agent_introspection.diagnosis.filters import _round_opt
from agent_introspection.facts import store as facts
from agent_introspection.foundation import redact

_PHASE_ALIAS = {
    "explore_read": "explore",
    "explore_search": "explore",
    "mutate_edit": "edit",
}


def _phase_token(call: dict[str, Any]) -> str:
    raw = str(call.get("action_kind") or call.get("tool_family") or call.get("tool") or "other")
    kind = _PHASE_ALIAS.get(raw, raw)
    outcome = str(call.get("outcome", ""))
    if kind == "verify":
        if outcome == "succeeded":
            return "verify:ok"
        if outcome == "failed":
            return "verify:fail"
        return "verify"
    if outcome == "failed":
        return f"{kind}:fail"
    if outcome == "policy_blocked":
        return f"{kind}:blocked"
    return kind


def _compress_phases(calls: list[dict[str, Any]]) -> tuple[str, list[dict[str, Any]]]:
    runs: list[dict[str, Any]] = []
    for call in calls:
        token = _phase_token(call)
        if runs and runs[-1]["phase"] == token:
            runs[-1]["count"] += 1
        else:
            runs.append({"phase": token, "count": 1})
    summary_text = " -> ".join(f"{r['phase']}({r['count']})" for r in runs)
    return summary_text, runs


def _tool_error_entry(call: dict[str, Any]) -> dict[str, Any]:
    return {
        "tool": str(call.get("tool", "")),
        "action_kind": str(call.get("action_kind", "")),
        "command_head": str(call.get("command_head", "")),
        "command_sub": str(call.get("command_sub", "")),
        "error_category": str(call.get("error_category", "")),
        "failure_class": str(call.get("failure_class", "")),
        "exit_code": _sql.as_int(call.get("exit_code"))
        if call.get("exit_code") is not None
        else None,
        "duration_ms": _round_opt(_sql.as_opt_float(call.get("duration_ms"))),
    }


def _unassigned_call_entry(call: dict[str, Any]) -> dict[str, Any]:
    return {
        "ts": str(call.get("ts", "")),
        "task_id": str(call.get("task_id", "")),
        "outcome": str(call.get("outcome", "")),
        **_tool_error_entry(call),
    }


def _parse_ts_seconds(raw: Any) -> float | None:
    if not isinstance(raw, str):
        return None
    text = raw.strip()
    if not text:
        return None
    normalized = f"{text[:-1]}+00:00" if text.endswith(("Z", "z")) else text
    try:
        parsed = datetime.fromisoformat(normalized)
    except ValueError:
        return None
    if parsed.tzinfo is None:
        parsed = parsed.replace(tzinfo=UTC)
    return parsed.astimezone(UTC).timestamp()


@dataclass(frozen=True, slots=True)
class _TaskWindow:
    task_id: str
    start_s: float
    end_s: float | None
    next_start_s: float | None


def _build_task_windows(task_rows: Sequence[Mapping[str, Any]]) -> list[_TaskWindow]:
    starts = [_parse_ts_seconds(task.get("start_ts")) for task in task_rows]
    windows: list[_TaskWindow] = []
    for idx, task in enumerate(task_rows):
        start_s = starts[idx]
        tid = str(task.get("task_id") or "")
        if not tid or start_s is None:
            continue
        end_s = _parse_ts_seconds(task.get("end_ts"))
        if end_s is None:
            dur = _sql.as_opt_float(task.get("duration_seconds"))
            if dur is not None and dur >= 0.0:
                end_s = start_s + dur
        next_start_s = next((s for s in starts[idx + 1 :] if s is not None), None)
        windows.append(
            _TaskWindow(task_id=tid, start_s=start_s, end_s=end_s, next_start_s=next_start_s)
        )
    return windows


_FALLBACK_GRACE_SECONDS = 60.0


def _match_call_window(call_s: float, windows: Sequence[_TaskWindow]) -> str | None:
    enclosed = [
        win for win in windows if win.end_s is not None and win.start_s <= call_s <= win.end_s
    ]
    if enclosed:
        return enclosed[-1].task_id
    for win in windows:
        if call_s < win.start_s:
            continue
        if win.next_start_s is not None and call_s >= win.next_start_s:
            continue
        bound_s = win.end_s if win.end_s is not None else win.start_s
        if call_s <= bound_s + _FALLBACK_GRACE_SECONDS:
            return win.task_id
    return None


def _attribute_session_calls(
    task_rows: Sequence[Mapping[str, Any]],
    call_rows: Sequence[dict[str, Any]],
) -> tuple[dict[str, list[dict[str, Any]]], list[dict[str, Any]]]:
    known_ids = {str(task["task_id"]) for task in task_rows if task.get("task_id")}
    windows = _build_task_windows(task_rows)
    calls_by_task: dict[str, list[dict[str, Any]]] = defaultdict(list)
    unassigned: list[dict[str, Any]] = []
    for call in call_rows:
        tid = str(call.get("task_id") or "")
        if tid in known_ids:
            calls_by_task[tid].append(call)
            continue
        if not tid:
            call_s = _parse_ts_seconds(call.get("ts"))
            matched = _match_call_window(call_s, windows) if call_s is not None else None
            if matched is not None:
                calls_by_task[matched].append(call)
                continue
        unassigned.append(call)
    return calls_by_task, unassigned


@dataclass(frozen=True, slots=True)
class _SessionScope:
    db: str
    h_lit: str
    s_lit: str
    use_live: bool = False
    ts_prefix: str = ""

    def table(self, base: str) -> str:
        suffix = "" if self.use_live else "_snapshot"
        return f"{self.db}.{base}{suffix}"


@dataclass(frozen=True, slots=True)
class _SessionBounds:
    found: bool
    min_ts: str = ""
    max_ts: str = ""


def _clean_command_head(raw: Any) -> str:
    value = str(raw or "")
    if not value or value.startswith("-") or value == "_" or value.endswith(")"):
        return ""
    return value


def _session_pre_horizon_sql(db: str, h_lit: str, s_lit: str) -> str:
    cutoff = facts.SNAPSHOT_DAYS
    return f"""
SELECT toUInt8(
    exists(
        SELECT 1 FROM {db}.spans
        WHERE harness = {h_lit}
            AND ts < now64(9) - INTERVAL {cutoff} DAY
            AND (
                attrs_string['gen_ai.conversation.id'] = {s_lit}
                OR attrs_string['session.id'] = {s_lit}
                OR attrs_string['conversation.id'] = {s_lit}
                OR attrs_string['thread.id'] = {s_lit}
            )
        LIMIT 1
    )
    OR exists(
        SELECT 1 FROM {db}.logs
        WHERE harness = {h_lit}
            AND ts < now64(9) - INTERVAL {cutoff} DAY
            AND (
                attrs_string['session.id'] = {s_lit}
                OR attrs_string['conversation.id'] = {s_lit}
                OR attrs_string['gen_ai.conversation.id'] = {s_lit}
                OR attrs_string['thread.id'] = {s_lit}
            )
        LIMIT 1
    )
    OR exists(
        SELECT 1 FROM {db}.hook_rows
        WHERE harness = {h_lit}
            AND ts < now64(6) - INTERVAL {cutoff} DAY
            AND session_id = {s_lit}
        LIMIT 1
    )
) AS has_pre_horizon_data
FORMAT JSONEachRow
"""


def _session_has_pre_horizon_data(
    run: facts.SqlRunner,
    db: str,
    h_lit: str,
    s_lit: str,
) -> bool:
    try:
        rows = _sql.query_rows(run, _session_pre_horizon_sql(db, h_lit, s_lit))
    except (facts.FactsError, ValueError, RuntimeError):
        return False
    return bool(rows and _sql.as_int(rows[0].get("has_pre_horizon_data")) > 0)


def _session_bounds_sql(db: str, h_lit: str, s_lit: str) -> str:
    return f"""
SELECT
    toUInt8(count() > 0) AS found,
    if(count() > 0, toString(min(min_ts) - INTERVAL 1 HOUR), '') AS min_ts,
    if(count() > 0, toString(max(max_ts) + INTERVAL 1 HOUR), '') AS max_ts
FROM (
    SELECT min(ts) AS min_ts, max(ts) AS max_ts
    FROM {db}.spans
    WHERE harness = {h_lit}
        AND (
            attrs_string['gen_ai.conversation.id'] = {s_lit}
            OR attrs_string['session.id'] = {s_lit}
            OR attrs_string['conversation.id'] = {s_lit}
            OR attrs_string['thread.id'] = {s_lit}
        )
    HAVING count() > 0
    UNION ALL
    SELECT min(ts) AS min_ts, max(ts) AS max_ts
    FROM {db}.logs
    WHERE harness = {h_lit}
        AND (
            attrs_string['session.id'] = {s_lit}
            OR attrs_string['conversation.id'] = {s_lit}
            OR attrs_string['gen_ai.conversation.id'] = {s_lit}
            OR attrs_string['thread.id'] = {s_lit}
        )
    HAVING count() > 0
    UNION ALL
    SELECT
        toDateTime64(min(ts), 9, 'UTC') AS min_ts,
        toDateTime64(max(ts), 9, 'UTC') AS max_ts
    FROM {db}.hook_rows
    WHERE harness = {h_lit}
        AND session_id = {s_lit}
    HAVING count() > 0
)
FORMAT JSONEachRow
"""


def _session_bounds(
    run: facts.SqlRunner,
    db: str,
    h_lit: str,
    s_lit: str,
) -> _SessionBounds | None:
    try:
        rows = _sql.query_rows(run, _session_bounds_sql(db, h_lit, s_lit))
    except (facts.FactsError, ValueError, RuntimeError):
        return None
    if not rows or "found" not in rows[0]:
        return None
    row = rows[0]
    if _sql.as_int(row.get("found")) == 0:
        return _SessionBounds(found=False)
    min_ts = str(row.get("min_ts") or "").strip()
    max_ts = str(row.get("max_ts") or "").strip()
    if not min_ts or not max_ts:
        return None
    return _SessionBounds(found=True, min_ts=min_ts, max_ts=max_ts)


def _ts_bounds_prefix(bounds: _SessionBounds | None) -> str:
    if bounds is None or not bounds.found or not bounds.min_ts or not bounds.max_ts:
        return ""
    return (
        f"ts >= toDateTime64({facts.sql_string(bounds.min_ts)}, 9, 'UTC') "
        f"AND ts <= toDateTime64({facts.sql_string(bounds.max_ts)}, 9, 'UTC') AND "
    )


def _session_horizon_metadata(
    *, has_pre_horizon: bool, task_count: int
) -> tuple[bool, bool, str | None]:
    if not has_pre_horizon:
        return (False, False, None)
    days = facts.SNAPSHOT_DAYS
    if task_count == 0:
        return (
            True,
            False,
            f"Session telemetry predates the {days}-day snapshot horizon; "
            "tool_calls, usage_events, and user_signals were loaded from retained live views, "
            "while task_diagnostics_snapshot and safety_events_snapshot remain bounded to the "
            f"last {days} days (pre-horizon tasks and safety events are excluded).",
        )
    return (
        False,
        True,
        f"Session straddles the {days}-day snapshot horizon; "
        "tool_calls, usage_events, and user_signals were loaded from retained live views, "
        "while task_diagnostics_snapshot and safety_events_snapshot remain bounded to the "
        f"last {days} days (earlier turns and safety events beyond {days} days are excluded).",
    )


def _session_tasks(run: facts.SqlRunner, scope: _SessionScope) -> list[dict[str, Any]]:
    return _sql.query_rows(
        run,
        f"""
SELECT
    task_id,
    turn_index,
    start_ts,
    end_ts,
    model,
    effort,
    repo_key,
    project_bucket,
    bucket_class,
    task_type,
    duration_seconds,
    post_first_error_s,
    cost_usd,
    subagent_cost_usd,
    input_tokens,
    cached_input,
    cache_creation_input,
    output_tokens,
    reasoning_tokens,
    read_edit_ratio,
    blind_edited_files,
    edited_code,
    verify_depth,
    verified_after_last_edit,
    cache_cliff,
    behavioral_regime,
    outcome_state,
    is_structural_clean,
    is_clean_interactive,
    corrected_next,
    correction_kind_next,
    friction_target_next,
    proactive_gap_next,
    sentiment_next
FROM {scope.db}.task_diagnostics_snapshot
WHERE harness = {scope.h_lit} AND session_id = {scope.s_lit}
ORDER BY start_ts ASC, task_id ASC
FORMAT JSONEachRow
""",
    )


def _session_tool_calls(
    run: facts.SqlRunner,
    scope: _SessionScope,
    task_rows: Sequence[Mapping[str, Any]],
) -> list[dict[str, Any]]:
    task_ids = [str(row["task_id"]) for row in task_rows if row.get("task_id")]
    task_id_clause = (
        " OR (session_id = '' AND task_id IN "
        f"({', '.join(facts.sql_string(tid) for tid in task_ids)}))"
        if task_ids
        else ""
    )
    return _sql.query_rows(
        run,
        f"""
SELECT
    toString(tc.ts) AS ts,
    task_id,
    tool,
    tool_family,
    action_kind,
    outcome,
    command_head,
    command_sub,
    error_category,
    failure_class,
    exit_code,
    duration_ms
FROM {scope.table("tool_calls")} AS tc
WHERE {scope.ts_prefix.replace("ts ", "tc.ts ")}harness = {scope.h_lit}
    AND (root_session_id = {scope.s_lit} OR session_id = {scope.s_lit}{task_id_clause})
ORDER BY tc.ts ASC
FORMAT JSONEachRow
""",
    )


def _session_usage_rows(
    run: facts.SqlRunner,
    scope: _SessionScope,
) -> list[dict[str, Any]]:
    usage_table = scope.table("usage_events")
    calls_table = scope.table("tool_calls")
    return _sql.query_rows(
        run,
        f"""
SELECT
    toString(model) AS model,
    toString(effort) AS effort,
    toUInt64(count()) AS operations,
    toUInt64(sum(greatest(0.0, coalesce(input_tokens, 0.0)))) AS input_tokens,
    toUInt64(sum(greatest(0.0, coalesce(cached_input, 0.0)))) AS cached_input,
    toUInt64(sum(greatest(0.0, coalesce(cache_creation_input, 0.0)))) AS cache_creation_input,
    toUInt64(sum(greatest(0.0, coalesce(output_tokens, 0.0)))) AS output_tokens,
    toUInt64(sum(greatest(0.0, coalesce(reasoning_tokens, 0.0)))) AS reasoning_tokens
FROM {usage_table}
WHERE {scope.ts_prefix}harness = {scope.h_lit}
    AND (
        session_id = {scope.s_lit}
        OR session_id IN (
            SELECT DISTINCT session_id
            FROM {calls_table}
            WHERE {scope.ts_prefix}harness = {scope.h_lit}
                AND root_session_id = {scope.s_lit}
                AND session_id != ''
        )
        OR (
            session_id = ''
            AND trace_id != ''
            AND trace_id IN (
                SELECT DISTINCT trace_id
                FROM {usage_table}
                WHERE {scope.ts_prefix}harness = {scope.h_lit}
                    AND session_id = {scope.s_lit}
                    AND trace_id != ''
            )
        )
    )
GROUP BY model, effort
ORDER BY input_tokens DESC, model ASC, effort ASC
FORMAT JSONEachRow
""",
    )


def _session_user_signals(
    run: facts.SqlRunner,
    scope: _SessionScope,
) -> dict[str, Any]:
    rows = _sql.query_rows(
        run,
        f"""
SELECT
    toString(signal) AS signal,
    toUInt64(count()) AS n
FROM {scope.table("user_signals")}
WHERE {scope.ts_prefix}harness = {scope.h_lit}
    AND session_id = {scope.s_lit}
    AND signal != 'prompt'
    AND signal != ''
GROUP BY signal
ORDER BY n DESC, signal ASC
FORMAT JSONEachRow
""",
    )
    by_type: Counter[str] = Counter()
    for row in rows:
        sig = str(row.get("signal") or "").strip()
        if sig:
            by_type[sig] += _sql.as_int(row.get("n"))
    return {
        "total_signals": sum(by_type.values()),
        "by_type": dict(sorted(by_type.items())),
    }


def _apply_reasoning_fallback(
    entries: list[dict[str, Any]],
    task_rows: Sequence[Mapping[str, Any]],
) -> int:
    by_key: Counter[tuple[str, str]] = Counter()
    by_model: Counter[str] = Counter()
    for task in task_rows:
        model = str(task.get("model") or "")
        effort = str(task.get("effort") or "")
        reasoning = _sql.as_int(task.get("reasoning_tokens"))
        if reasoning > 0:
            by_key[model, effort] += reasoning
            by_model[model] += reasoning
    task_total = sum(by_model.values())
    usage_total = sum(int(entry["reasoning_tokens"]) for entry in entries)
    if usage_total > 0 or task_total == 0:
        return usage_total
    model_counts = Counter(str(entry["model"]) for entry in entries)
    for entry in entries:
        fallback = by_key.get((str(entry["model"]), str(entry["effort"])), 0)
        if fallback == 0 and model_counts[str(entry["model"])] == 1:
            fallback = by_model.get(str(entry["model"]), 0)
        if fallback > 0:
            entry["reasoning_tokens"] = fallback
    return sum(int(entry["reasoning_tokens"]) for entry in entries) or task_total


def _summarize_session_usage(
    usage_rows: Sequence[Mapping[str, Any]],
    task_rows: Sequence[Mapping[str, Any]],
) -> tuple[list[dict[str, Any]], dict[str, int]]:
    entries: list[dict[str, Any]] = []
    for row in usage_rows:
        inp = _sql.as_int(row.get("input_tokens"))
        out = _sql.as_int(row.get("output_tokens"))
        entries.append({
            "model": str(row.get("model") or ""),
            "effort": str(row.get("effort") or ""),
            "operations": _sql.as_int(row.get("operations")),
            "input_tokens": inp,
            "cached_input": _sql.as_int(row.get("cached_input")),
            "cache_creation_input": _sql.as_int(row.get("cache_creation_input")),
            "output_tokens": out,
            "reasoning_tokens": _sql.as_int(row.get("reasoning_tokens")),
            "total_tokens": inp + out,
        })

    if not entries:
        input_tokens = sum(_sql.as_int(t.get("input_tokens")) for t in task_rows)
        cached_input = sum(_sql.as_int(t.get("cached_input")) for t in task_rows)
        cache_creation_input = sum(_sql.as_int(t.get("cache_creation_input")) for t in task_rows)
        output_tokens = sum(_sql.as_int(t.get("output_tokens")) for t in task_rows)
        reasoning_tokens = sum(_sql.as_int(t.get("reasoning_tokens")) for t in task_rows)
        return [], {
            "input_tokens": input_tokens,
            "output_tokens": output_tokens,
            "cached_input": cached_input,
            "cache_creation_input": cache_creation_input,
            "reasoning_tokens": reasoning_tokens,
            "total_tokens": input_tokens + output_tokens,
        }

    usage_reasoning = _apply_reasoning_fallback(entries, task_rows)
    input_tokens = sum(entry["input_tokens"] for entry in entries)
    output_tokens = sum(entry["output_tokens"] for entry in entries)
    return entries, {
        "input_tokens": input_tokens,
        "output_tokens": output_tokens,
        "cached_input": sum(entry["cached_input"] for entry in entries),
        "cache_creation_input": sum(entry["cache_creation_input"] for entry in entries),
        "reasoning_tokens": usage_reasoning,
        "total_tokens": input_tokens + output_tokens,
    }


@dataclass(frozen=True, slots=True)
class _SessionTelemetry:
    source: str
    calls: list[dict[str, Any]]
    usage_rows: list[dict[str, Any]]
    user_signals: dict[str, Any]


def _load_session_telemetry(
    run: facts.SqlRunner,
    base_scope: _SessionScope,
    task_rows: Sequence[Mapping[str, Any]],
    *,
    has_pre_horizon: bool,
) -> _SessionTelemetry:
    empty_signals: dict[str, Any] = {"total_signals": 0, "by_type": {}}
    if has_pre_horizon:
        bounds = _session_bounds(run, base_scope.db, base_scope.h_lit, base_scope.s_lit)
        if bounds is not None and not bounds.found:
            return _SessionTelemetry("live", [], [], empty_signals)
        live_scope = _SessionScope(
            base_scope.db,
            base_scope.h_lit,
            base_scope.s_lit,
            use_live=True,
            ts_prefix=_ts_bounds_prefix(bounds),
        )
        return _SessionTelemetry(
            "live",
            _session_tool_calls(run, live_scope, task_rows),
            _session_usage_rows(run, live_scope),
            _session_user_signals(run, live_scope),
        )

    call_rows = _session_tool_calls(run, base_scope, task_rows)
    usage_rows = _session_usage_rows(run, base_scope)
    user_signals = _session_user_signals(run, base_scope)
    if not task_rows and not call_rows and not usage_rows and user_signals["total_signals"] == 0:
        bounds = _session_bounds(run, base_scope.db, base_scope.h_lit, base_scope.s_lit)
        if bounds is not None and bounds.found:
            live_scope = _SessionScope(
                base_scope.db,
                base_scope.h_lit,
                base_scope.s_lit,
                use_live=True,
                ts_prefix=_ts_bounds_prefix(bounds),
            )
            return _SessionTelemetry(
                "live",
                _session_tool_calls(run, live_scope, task_rows),
                _session_usage_rows(run, live_scope),
                _session_user_signals(run, live_scope),
            )
    return _SessionTelemetry("snapshot", call_rows, usage_rows, user_signals)


@dataclass(frozen=True)
class SafetyPage:
    """Pagination and optional family/tier filters for session safety events."""

    limit: int = 100
    offset: int = 0
    family: str = ""
    tier: str = ""

    def __post_init__(self) -> None:
        if self.limit < 1:
            raise ValueError("safety_limit must be >= 1")
        if self.offset < 0:
            raise ValueError("safety_offset must be >= 0")
        if self.tier not in ("", "all", "compromise", "test_fixture_warning"):
            raise ValueError(f"unknown safety_tier: {self.tier!r}")


def _session_safety_summary(
    run: facts.SqlRunner,
    db: str,
    h_lit: str,
    s_lit: str,
) -> tuple[list[dict[str, Any]], str | None]:
    try:
        rows = _sql.query_rows(
            run,
            f"""
SELECT
    toString(s.event_family) AS event_family,
    toString(s.kind) AS kind,
    if(toString(s.exposure_tier) != '', toString(s.exposure_tier), 'compromise') AS exposure_tier,
    toUInt64(count()) AS n,
    anyIf(
        toString(s.project_bucket),
        s.project_bucket != '' AND s.project_bucket != 'unattributed'
    ) AS project_bucket,
    anyIf(
        toString(s.bucket_class),
        s.project_bucket != '' AND s.project_bucket != 'unattributed'
    ) AS bucket_class
FROM {db}.safety_events_snapshot AS s
WHERE s.harness = {h_lit} AND s.session_id = {s_lit}
GROUP BY s.event_family, s.kind, s.exposure_tier
ORDER BY event_family ASC, kind ASC, exposure_tier ASC
FORMAT JSONEachRow
""",
        )
    except (facts.FactsError, OSError, RuntimeError) as exc:
        return [], redact.redact_egress(f"Safety summary query failed: {exc}")
    return rows, None


def _session_safety_events(
    run: facts.SqlRunner,
    db: str,
    h_lit: str,
    s_lit: str,
    page: SafetyPage,
) -> tuple[list[dict[str, Any]], str | None]:
    family = page.family.strip()
    tier = page.tier.strip()
    family_clause = f" AND event_family = {facts.sql_string(family)}" if family else ""
    tier_clause = (
        f" AND exposure_tier = {facts.sql_string(tier)}"
        if tier in ("compromise", "test_fixture_warning")
        else ""
    )
    try:
        rows = _sql.query_rows(
            run,
            f"""
SELECT
    toString(ts) AS ts,
    toString(event_family) AS event_family,
    toString(kind) AS kind,
    toString(surface) AS surface,
    toString(tool_name) AS tool_name,
    if(
        command_head != ''
        AND NOT startsWith(toString(command_head), '-')
        AND toString(command_head) != '_'
        AND NOT endsWith(toString(command_head), ')'),
        toString(command_head),
        ''
    ) AS command_head,
    toString(detail) AS detail,
    toString(snippet) AS snippet,
    targets,
    toString(project_bucket) AS project_bucket,
    toString(bucket_class) AS bucket_class,
    if(toString(exposure_tier) != '', toString(exposure_tier), 'compromise') AS exposure_tier,
    toString(rule_id) AS rule_id
FROM {db}.safety_events_snapshot
WHERE harness = {h_lit} AND session_id = {s_lit}{family_clause}{tier_clause}
ORDER BY ts ASC, event_family ASC, kind ASC
LIMIT {int(page.limit)}
OFFSET {int(page.offset)}
FORMAT JSONEachRow
""",
        )
    except (facts.FactsError, OSError, RuntimeError) as exc:
        return [], redact.redact_egress(f"Safety events query failed: {exc}")
    return rows, None


def _coerce_targets(raw: Any) -> list[str]:
    if isinstance(raw, list | tuple):
        return [str(item) for item in raw if str(item)]
    return []


def _session_bucket_attribution(
    task_rows: Sequence[Mapping[str, Any]],
    safety_rows: Sequence[Mapping[str, Any]],
    summary_rows: Sequence[Mapping[str, Any]] = (),
) -> tuple[str, str]:
    fallback: tuple[str, str] | None = None
    for rows in (task_rows, safety_rows, summary_rows):
        for row in rows:
            pb = str(row.get("project_bucket") or "").strip()
            bc = str(row.get("bucket_class") or "").strip()
            if pb and pb != "unattributed":
                return pb, bc
            if pb and fallback is None:
                fallback = (pb, bc)
    return fallback or ("", "")


def _summarize_session_safety(
    summary_rows: Sequence[Mapping[str, Any]],
    event_rows: Sequence[Mapping[str, Any]],
    *,
    page: SafetyPage,
    error: str | None = None,
) -> dict[str, Any]:
    family = page.family.strip()
    tier_filter = page.tier.strip()
    effective_tier = tier_filter if tier_filter in ("compromise", "test_fixture_warning") else ""
    if error is not None:
        return {
            "status": "unavailable",
            "error": error,
            "total_events": None,
            "matched_events": None,
            "shown_events": 0,
            "limit": page.limit,
            "offset": page.offset,
            "truncated": False,
            "next_offset": None,
            "family_filter": family,
            "tier_filter": effective_tier,
            "by_family": {},
            "by_kind": {},
            "by_tier": {},
            "events": [],
        }
    by_family: Counter[str] = Counter()
    by_kind: Counter[str] = Counter()
    by_tier: Counter[str] = Counter()
    matched_events = 0
    source_rows = summary_rows if summary_rows else event_rows
    for row in source_rows:
        count = int(row["n"]) if row.get("n") is not None else 1
        row_fam = str(row.get("event_family") or "")
        row_tier = (
            "test_fixture_warning"
            if str(row.get("exposure_tier") or "") == "test_fixture_warning"
            else "compromise"
        )
        by_family[row_fam] += count
        by_kind[str(row.get("kind") or "")] += count
        by_tier[row_tier] += count
        if (not family or row_fam == family) and (not effective_tier or row_tier == effective_tier):
            matched_events += count
    total_events = sum(by_family.values())
    events = [
        {
            "ts": str(r.get("ts") or ""),
            "event_family": str(r.get("event_family") or ""),
            "kind": str(r.get("kind") or ""),
            "surface": str(r.get("surface") or ""),
            "tool_name": str(r.get("tool_name") or ""),
            "command_head": _clean_command_head(r.get("command_head")),
            "detail": str(r.get("detail") or ""),
            "snippet": str(r.get("snippet") or ""),
            "targets": _coerce_targets(r.get("targets")),
            "exposure_tier": (
                "test_fixture_warning"
                if str(r.get("exposure_tier") or "") == "test_fixture_warning"
                else "compromise"
            ),
            "rule_id": str(r.get("rule_id") or ""),
        }
        for r in event_rows[: page.limit]
    ]
    shown_events = len(events)
    truncated = (page.offset + shown_events) < matched_events
    return {
        "status": "ok",
        "error": None,
        "total_events": total_events,
        "matched_events": matched_events,
        "shown_events": shown_events,
        "limit": page.limit,
        "offset": page.offset,
        "truncated": truncated,
        "next_offset": (page.offset + shown_events) if truncated else None,
        "family_filter": family,
        "tier_filter": effective_tier,
        "by_family": dict(sorted(by_family.items())),
        "by_kind": dict(sorted(by_kind.items())),
        "by_tier": dict(sorted(by_tier.items())),
        "events": events,
    }


def _session_task_entry(
    task: Mapping[str, Any], task_calls: list[dict[str, Any]]
) -> dict[str, Any]:
    phases_text, phase_runs = _compress_phases(task_calls)
    errors = [_tool_error_entry(c) for c in task_calls if str(c.get("outcome")) == "failed"]
    blocked = [
        _tool_error_entry(c) for c in task_calls if str(c.get("outcome")) == "policy_blocked"
    ]
    input_tokens = _sql.as_int(task.get("input_tokens"))
    output_tokens = _sql.as_int(task.get("output_tokens"))
    return {
        "task_id": str(task["task_id"]),
        "turn_index": _sql.as_int(task.get("turn_index")),
        "start_ts": str(task.get("start_ts", "")),
        "model": str(task.get("model", "")),
        "effort": str(task.get("effort", "")),
        "repo_key": str(task.get("repo_key", "")),
        "project_bucket": str(task.get("project_bucket", "")),
        "bucket_class": str(task.get("bucket_class", "")),
        "task_type": str(task.get("task_type", "")),
        "duration_seconds": _round_opt(_sql.as_opt_float(task.get("duration_seconds"))),
        "post_first_error_s": _round_opt(_sql.as_opt_float(task.get("post_first_error_s"))),
        "cost_usd": _round_opt(_sql.as_opt_float(task.get("cost_usd")), 6),
        "subagent_cost_usd": _round_opt(_sql.as_opt_float(task.get("subagent_cost_usd")), 6),
        "input_tokens": input_tokens,
        "cached_input": _sql.as_int(task.get("cached_input")),
        "cache_creation_input": _sql.as_int(task.get("cache_creation_input")),
        "output_tokens": output_tokens,
        "reasoning_tokens": _sql.as_int(task.get("reasoning_tokens")),
        "total_tokens": input_tokens + output_tokens,
        "phases": phases_text,
        "phase_runs": phase_runs,
        "read_edit_ratio": _round_opt(_sql.as_opt_float(task.get("read_edit_ratio"))),
        "blind_edited_files": _sql.as_int(task.get("blind_edited_files")),
        "verify_depth": str(task.get("verify_depth", "")),
        "verified_after_last_edit": _sql.as_int(task.get("verified_after_last_edit"))
        if _sql.as_int(task.get("edited_code")) == 1
        else None,
        "cache_cliff": bool(_sql.as_int(task.get("cache_cliff"))),
        "behavioral_regime": str(task.get("behavioral_regime", "")),
        "outcome_state": str(task.get("outcome_state", "")),
        "is_structural_clean": bool(_sql.as_int(task.get("is_structural_clean"))),
        "is_clean_interactive": bool(_sql.as_int(task.get("is_clean_interactive"))),
        "corrected_next": _sql.as_int(task.get("corrected_next"))
        if task.get("corrected_next") is not None
        else None,
        "correction_kind_next": str(task.get("correction_kind_next", "")),
        "friction_target_next": str(task.get("friction_target_next", "")),
        "proactive_gap_next": _round_opt(_sql.as_opt_float(task.get("proactive_gap_next")), 4),
        "frustrated": str(task.get("sentiment_next", "")) == "frustrated",
        "tool_errors": errors,
        "policy_blocked_calls": blocked,
    }


def _load_session_safety(
    run: facts.SqlRunner,
    scope: _SessionScope,
    page: SafetyPage,
    task_rows: Sequence[Mapping[str, Any]],
) -> tuple[dict[str, Any], tuple[str, str]]:
    summary_rows, summary_err = _session_safety_summary(run, scope.db, scope.h_lit, scope.s_lit)
    event_rows, events_err = _session_safety_events(run, scope.db, scope.h_lit, scope.s_lit, page)
    error = summary_err or events_err
    summary = _summarize_session_safety(summary_rows, event_rows, page=page, error=error)
    bucket_info = _session_bucket_attribution(task_rows, event_rows, summary_rows)
    return summary, bucket_info


def _build_unassigned_section(unassigned_calls: list[dict[str, Any]]) -> dict[str, Any]:
    phases, runs = _compress_phases(unassigned_calls)
    errors = [_tool_error_entry(c) for c in unassigned_calls if str(c.get("outcome")) == "failed"]
    blocked = [
        _tool_error_entry(c) for c in unassigned_calls if str(c.get("outcome")) == "policy_blocked"
    ]
    return {
        "count": len(unassigned_calls),
        "phases": phases,
        "phase_runs": runs,
        "tool_errors": errors,
        "policy_blocked_calls": blocked,
        "calls": [_unassigned_call_entry(c) for c in unassigned_calls],
    }


def _build_session_summary(
    annotated: Sequence[Mapping[str, Any]],
    unassigned: Mapping[str, Any],
    token_totals: Mapping[str, int],
    *,
    safety_events: int | None,
    user_signals: int,
) -> dict[str, Any]:
    task_blocked = sum(len(t["policy_blocked_calls"]) for t in annotated)
    unassigned_blocked = len(unassigned["policy_blocked_calls"])
    return {
        "total_duration_s": round(sum((t["duration_seconds"] or 0.0) for t in annotated), 2),
        "total_wasted_post_error_s": round(
            sum((t["post_first_error_s"] or 0.0) for t in annotated), 2
        ),
        "total_cost_usd": round(sum((t["cost_usd"] or 0.0) for t in annotated), 6),
        "total_subagent_cost_usd": round(
            sum((t["subagent_cost_usd"] or 0.0) for t in annotated), 6
        ),
        "input_tokens": token_totals["input_tokens"],
        "output_tokens": token_totals["output_tokens"],
        "cached_input": token_totals["cached_input"],
        "cache_creation_input": token_totals["cache_creation_input"],
        "reasoning_tokens": token_totals["reasoning_tokens"],
        "total_tokens": token_totals["total_tokens"],
        "corrected_tasks": sum(1 for t in annotated if t["corrected_next"] == 1),
        "frustrated_tasks": sum(1 for t in annotated if t["frustrated"]),
        "cache_cliff_tasks": sum(1 for t in annotated if t["cache_cliff"]),
        "blind_edit_tasks": sum(1 for t in annotated if t["blind_edited_files"] > 0),
        "unassigned_tool_calls": unassigned["count"],
        "unassigned_tool_errors": len(unassigned["tool_errors"]),
        "policy_blocked_calls": task_blocked + unassigned_blocked,
        "user_signals": user_signals,
        "safety_events": safety_events,
    }


def session(
    run: facts.SqlRunner,
    *,
    harness: str,
    session_id: str,
    database: str = facts.DATABASE,
    safety_page: SafetyPage | None = None,
) -> dict[str, Any]:
    """Annotated per-task Facts v2 trajectory and compressed phase summary for one session."""
    db = _sql.validate_db(database)
    if not harness.strip() or not session_id.strip():
        raise ValueError("harness and session_id must be non-empty")
    page = safety_page if safety_page is not None else SafetyPage()
    base_scope = _SessionScope(
        db=db,
        h_lit=facts.sql_string(harness),
        s_lit=facts.sql_string(session_id),
    )

    task_rows = _session_tasks(run, base_scope)
    has_pre_horizon = _session_has_pre_horizon_data(
        run, base_scope.db, base_scope.h_lit, base_scope.s_lit
    )
    telemetry = _load_session_telemetry(run, base_scope, task_rows, has_pre_horizon=has_pre_horizon)
    safety_summary, bucket_info = _load_session_safety(run, base_scope, page, task_rows)
    calls_by_task, unassigned_calls = _attribute_session_calls(task_rows, telemetry.calls)
    annotated = [
        _session_task_entry(task, calls_by_task.get(str(task["task_id"]), [])) for task in task_rows
    ]
    horizon = _session_horizon_metadata(
        has_pre_horizon=has_pre_horizon,
        task_count=len(annotated),
    )
    usage, token_totals = _summarize_session_usage(telemetry.usage_rows, task_rows)
    unassigned = _build_unassigned_section(unassigned_calls)
    return {
        "harness": harness,
        "session_id": session_id,
        "source": telemetry.source,
        "project_bucket": bucket_info[0],
        "bucket_class": bucket_info[1],
        "snapshot_horizon_days": facts.SNAPSHOT_DAYS,
        "predates_snapshot": horizon[0],
        "straddles_snapshot": horizon[1],
        "horizon_note": horizon[2],
        "task_count": len(annotated),
        "summary": _build_session_summary(
            annotated,
            unassigned,
            token_totals,
            safety_events=safety_summary["total_events"],
            user_signals=telemetry.user_signals["total_signals"],
        ),
        "usage": usage,
        "user_signals": telemetry.user_signals,
        "safety_events": safety_summary,
        "tasks": annotated,
        "unassigned_tool_calls": unassigned,
    }
