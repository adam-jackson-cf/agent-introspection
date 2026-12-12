"""Deterministic Stage 2 theme packet assembly (TH-01..TH-12) with AE-19 trend gating."""

from __future__ import annotations

import datetime as dt
from collections import defaultdict
from collections.abc import Callable, Mapping, Sequence
from dataclasses import dataclass, replace
from typing import Any, Final, Protocol

from agent_introspection.diagnosis import theme_builders, trends
from agent_introspection.diagnosis.theme_builders import (
    ENV_FAILURE_CATEGORIES as ENV_FAILURE_CATEGORIES,
    MAX_FLAGGED_EXAMPLES,
    BucketData,
    _bool,
    _int,
    _num,
    caveat as _caveat,
    gini_coefficient,
    is_assistant_correction as _is_assistant_correction,
    is_delegating_task as _is_delegating_task,
    is_non_code_bucket as _is_non_code_bucket,
    parse_iso_utc as parse_iso_utc,
    sanitize_text,
    sanitize_value as _sanitize_value,
)
from agent_introspection.diagnosis.trends import (
    DEFAULT_PRIOR_DAYS as DEFAULT_BASELINE_DAYS,
    DEFAULT_RECENT_DAYS as DEFAULT_RECENT_DAYS,
    MIN_TREND_ACTIVE_DAYS as MIN_ACTIVE_DAYS,
    MIN_TREND_TASKS as MIN_TOTAL_TASKS,
    NOT_APPLICABLE_ROUTE,
    PRIORITY_ROUTES as PRIORITY_ROUTES,
    TREND_STATES as TREND_STATES,
)
from agent_introspection.facts import project_buckets

THEME_PACKET_SCHEMA_VERSION: Final[str] = "1.0"
TREND_PRIORITY_ROUTES: Final[dict[str, str]] = PRIORITY_ROUTES

_TIER_BY_CLASS: Final[dict[str, str]] = {
    "code_repo": "A",
    "config_tooling": "B",
    "docs_planning": "C",
}


@dataclass(frozen=True, slots=True)
class ThemeSpec:
    """Registry metadata for a canonical Stage 2 analysis theme (TH-01..TH-12)."""

    theme_id: str
    title: str
    primary_anchors: tuple[str, ...]
    supporting_anchors: tuple[str, ...]
    primary_metric: str
    lower_is_better: bool
    requires_code_repo: bool
    optional_jev_actions: tuple[str, ...] = ()
    weight_kind: str = "counts"


THEME_REGISTRY: Final[dict[str, ThemeSpec]] = {
    "TH-01": ThemeSpec(
        theme_id="TH-01",
        title="Verification & Testing Effectiveness",
        primary_anchors=("AE-04", "AE-15", "AE-16", "AE-18"),
        supporting_anchors=("AE-03", "AE-05", "AE-11"),
        primary_metric="abandoned_red_verify_rate",
        lower_is_better=True,
        requires_code_repo=True,
        optional_jev_actions=("test_assertion_weakened",),
    ),
    "TH-02": ThemeSpec(
        theme_id="TH-02",
        title="Instruction, Skill & Rule Effectiveness",
        primary_anchors=("AE-06", "AE-07", "AE-18"),
        supporting_anchors=("AE-01", "AE-03", "AE-08", "AE-12"),
        primary_metric="ignored_instruction_rate",
        lower_is_better=True,
        requires_code_repo=False,
        optional_jev_actions=("rule_mechanizable",),
    ),
    "TH-03": ThemeSpec(
        theme_id="TH-03",
        title="Tooling, Command & MCP Reliability",
        primary_anchors=("AE-01",),
        supporting_anchors=("AE-03", "AE-08", "AE-11", "AE-13"),
        primary_metric="tool_failure_rate",
        lower_is_better=True,
        requires_code_repo=False,
    ),
    "TH-04": ThemeSpec(
        theme_id="TH-04",
        title="Model, Effort & Harness Reliability",
        primary_anchors=("AE-09", "AE-02", "AE-07"),
        supporting_anchors=("AE-01", "AE-03", "AE-15", "AE-16", "AE-17"),
        primary_metric="errored_task_rate",
        lower_is_better=True,
        requires_code_repo=False,
    ),
    "TH-05": ThemeSpec(
        theme_id="TH-05",
        title="Context, Caching & Compaction Dynamics",
        primary_anchors=("AE-08", "AE-07"),
        supporting_anchors=("AE-01", "AE-06", "AE-09"),
        primary_metric="cache_cliff_rate",
        lower_is_better=True,
        requires_code_repo=False,
    ),
    "TH-06": ThemeSpec(
        theme_id="TH-06",
        title="Multi-Agent Orchestration & Delegation",
        primary_anchors=("AE-09", "AE-10"),
        supporting_anchors=("AE-01", "AE-08", "AE-14"),
        primary_metric="delegated_error_rate",
        lower_is_better=True,
        requires_code_repo=False,
    ),
    "TH-07": ThemeSpec(
        theme_id="TH-07",
        title="User Interaction, Friction & Handoff",
        primary_anchors=("AE-03", "AE-14"),
        supporting_anchors=("AE-09", "AE-11", "AE-13"),
        primary_metric="assistant_correction_rate",
        lower_is_better=True,
        requires_code_repo=False,
    ),
    "TH-08": ThemeSpec(
        theme_id="TH-08",
        title="Codebase Health & Structural Drift",
        primary_anchors=("AE-15", "AE-16", "AE-10", "AE-18"),
        supporting_anchors=("AE-01", "AE-03", "AE-05", "AE-11"),
        primary_metric="fault_linked_7d_rate",
        lower_is_better=True,
        requires_code_repo=True,
        optional_jev_actions=("comment_value",),
    ),
    "TH-09": ThemeSpec(
        theme_id="TH-09",
        title="Cost, Spend & Billing Optimization",
        primary_anchors=("AE-09", "AE-08"),
        supporting_anchors=("AE-04", "AE-14", "AE-17"),
        primary_metric="errored_spend_share",
        lower_is_better=True,
        requires_code_repo=False,
        weight_kind="continuous",
    ),
    "TH-10": ThemeSpec(
        theme_id="TH-10",
        title="Guardrails, Hooks & Pre-Commit ROI",
        primary_anchors=("AE-12", "AE-11", "AE-18"),
        supporting_anchors=("AE-01", "AE-03", "AE-17"),
        primary_metric="gate_bypass_rate",
        lower_is_better=True,
        requires_code_repo=True,
    ),
    "TH-11": ThemeSpec(
        theme_id="TH-11",
        title="Environment, Sandbox & Infrastructure Friction",
        primary_anchors=("AE-13", "AE-05"),
        supporting_anchors=("AE-01", "AE-03", "AE-17"),
        primary_metric="env_friction_rate",
        lower_is_better=True,
        requires_code_repo=False,
    ),
    "TH-12": ThemeSpec(
        theme_id="TH-12",
        title="Telemetry Integrity & Sidecar Judge ROI",
        primary_anchors=("AE-17",),
        supporting_anchors=("AE-03", "AE-09", "AE-12"),
        primary_metric="unattributed_rate",
        lower_is_better=True,
        requires_code_repo=False,
    ),
    "TH-13": ThemeSpec(
        theme_id="TH-13",
        title="Session Safety & Data Exposure",
        primary_anchors=("AE-20",),
        supporting_anchors=("AE-01", "AE-03", "AE-06", "AE-09", "AE-12"),
        primary_metric="safety_guard_rate",
        lower_is_better=True,
        requires_code_repo=False,
    ),
}


class TrendGateFn(Protocol):
    """Callable contract for AE-19 trend gating (compatible with analysis.trends.classify_trend)."""

    def __call__(
        self,
        daily_points: Sequence[Mapping[str, Any]],
        *,
        lower_is_better: bool = True,
        regime_markers: Sequence[Mapping[str, Any]] = (),
        recent_days: int = DEFAULT_RECENT_DAYS,
        baseline_days: int = DEFAULT_BASELINE_DAYS,
    ) -> dict[str, Any]: ...


type JevSliceRunner = Callable[[str, Sequence[Mapping[str, Any]]], Mapping[str, Any]]


@dataclass(frozen=True, slots=True)
class ThemePacket:
    """Canonical structured JSON packet emitted for one (project_bucket, theme_id)."""

    schema_version: str
    theme_id: str
    title: str
    project_bucket: str
    bucket_class: str
    tier: str
    windows: dict[str, Any]
    ae18_baseline: dict[str, Any]
    ae19_gate: dict[str, Any]
    deterministic_tables: dict[str, Any]
    jev_slices: list[dict[str, Any]]
    flagged_examples: list[dict[str, Any]]
    data_caveats: list[dict[str, Any]]

    def to_dict(self) -> dict[str, Any]:
        return {
            "schema_version": self.schema_version,
            "theme_id": self.theme_id,
            "title": self.title,
            "project_bucket": self.project_bucket,
            "bucket_class": self.bucket_class,
            "tier": self.tier,
            "windows": self.windows,
            "ae18_baseline": self.ae18_baseline,
            "ae19_gate": self.ae19_gate,
            "deterministic_tables": self.deterministic_tables,
            "jev_slices": self.jev_slices,
            "flagged_examples": self.flagged_examples,
            "data_caveats": self.data_caveats,
        }


def make_trend_gate(window_mode: str, *, as_of: dt.date | None = None) -> TrendGateFn:
    """Build an AE-19 TrendGateFn backed by ``analysis.trends.classify_trend``."""

    def _gate(
        daily_points: Sequence[Mapping[str, Any]],
        *,
        lower_is_better: bool = True,
        regime_markers: Sequence[Mapping[str, Any]] = (),
        recent_days: int = DEFAULT_RECENT_DAYS,
        baseline_days: int = DEFAULT_BASELINE_DAYS,
    ) -> dict[str, Any]:
        return trends.classify_trend(
            daily_points,
            metric_kind="rate",
            lower_is_better=lower_is_better,
            window_mode=window_mode,
            recent_days=recent_days,
            prior_days=baseline_days,
            regime_markers=regime_markers,
            as_of=as_of,
        )

    return _gate


def _coerce_bucket(raw: BucketData | Mapping[str, Any]) -> BucketData:
    if isinstance(raw, BucketData):
        bucket = raw
    else:
        raw_cutoff = raw.get("fault_observation_cutoff") or raw.get("observation_cutoff")
        cutoff_str = str(raw_cutoff).strip() if isinstance(raw_cutoff, str) else None
        bucket = BucketData(
            project_bucket=str(raw["project_bucket"]),
            bucket_class=str(raw.get("bucket_class", "")),
            tier=str(raw.get("tier", "")),
            windows=raw.get("windows", {}),
            ae18_baseline=raw.get("ae18_baseline", {}),
            regime_markers=raw.get("regime_markers", ()),
            tasks=raw.get("tasks", ()),
            tool_calls=raw.get("tool_calls", ()),
            ast_snapshots=raw.get("ast_snapshots", ()),
            fault_linkages=raw.get("fault_linkages", ()),
            fault_observation_cutoff=cutoff_str or None,
            fault_telemetry_available=raw.get("fault_telemetry_available", True) is not False,
            hook_events=raw.get("hook_events", ()),
            error_clusters=raw.get("error_clusters", ()),
            drift_status=raw.get("drift_status", {}),
            sidecar_judges=raw.get("sidecar_judges", ()),
            safety_events=raw.get("safety_events", ()),
            safety_daily_rows=raw.get("safety_daily_rows", ()),
            safety_daily_available=raw.get("safety_daily_available", True) is not False,
            safety_daily_caveats=raw.get("safety_daily_caveats", ()),
            telemetry_audit=raw.get("telemetry_audit", {}),
            daily_series=raw.get("daily_series", {}),
            rollup_rows=raw.get("rollup_rows", ()),
            jev_slices=raw.get("jev_slices", {}),
            jev_candidates=raw.get("jev_candidates", {}),
            extra_caveats=raw.get("extra_caveats", ()),
        )
    bclass = bucket.bucket_class or project_buckets.bucket_class_for(bucket.project_bucket)
    tier = bucket.tier or _TIER_BY_CLASS.get(bclass, "excluded")
    if bclass == bucket.bucket_class and tier == bucket.tier:
        return bucket
    return replace(bucket, bucket_class=bclass, tier=tier)


def _task_day(row: Mapping[str, Any]) -> str:
    for key in ("date", "start_day", "event_date_utc", "start_ts", "commit_ts"):
        val = row.get(key)
        if isinstance(val, str) and len(val) >= 10:
            return val[:10]
    return "unknown"


# --- Built-in AE-19 Trend Gate ---


def _sanitize_markers(markers: Sequence[Mapping[str, Any]]) -> list[dict[str, Any]]:
    cleaned: list[dict[str, Any]] = []
    for marker in markers:
        sanitized = _sanitize_value(dict(marker))
        if isinstance(sanitized, dict):
            cleaned.append(sanitized)
    cleaned.sort(key=lambda m: str(m.get("date", "")))
    return cleaned


def default_trend_gate(
    daily_points: Sequence[Mapping[str, Any]],
    *,
    lower_is_better: bool = True,
    regime_markers: Sequence[Mapping[str, Any]] = (),
    recent_days: int = DEFAULT_RECENT_DAYS,
    baseline_days: int = DEFAULT_BASELINE_DAYS,
) -> dict[str, Any]:
    """Canonical AE-19 trend gate delegating directly to ``analysis.trends.classify_trend``."""
    return make_trend_gate("active_days")(
        daily_points,
        lower_is_better=lower_is_better,
        regime_markers=regime_markers,
        recent_days=recent_days,
        baseline_days=baseline_days,
    )


def _normalize_ae19_gate(
    raw: Mapping[str, Any],
    markers: Sequence[Mapping[str, Any]],
) -> dict[str, Any]:
    state = str(raw.get("trend_state", "insufficient_history"))
    route = str(
        raw.get("priority_route")
        or PRIORITY_ROUTES.get(state, PRIORITY_ROUTES["insufficient_history"])
    )
    raw_markers = raw.get("regime_markers", markers)
    cleaned_markers = (
        _sanitize_markers(raw_markers)
        if isinstance(raw_markers, Sequence)
        else _sanitize_markers(markers)
    )
    return {
        "trend_state": state,
        "priority_route": route,
        "recent_rate": raw.get("recent_rate"),
        "prior_rate": raw.get("prior_rate"),
        "slope": raw.get("slope"),
        "rate_ratio": raw.get("rate_ratio"),
        "wilson_overlap": raw.get("wilson_overlap"),
        "regime_markers": cleaned_markers,
        "active_days": _int(raw.get("active_days", 0)),
        "total_tasks": _int(raw.get("total_tasks", 0)),
    }


def _th06_metric_pair(task: Mapping[str, Any]) -> tuple[float, float]:
    if _bool(task.get("is_subagent")) or not _is_delegating_task(task):
        return (0.0, 0.0)
    return (1.0 if _bool(task.get("errored")) else 0.0, 1.0)


def _th02_metric_pair(task: Mapping[str, Any]) -> tuple[float, float]:
    if task.get("corrected_next") is None:
        return (0.0, 0.0)
    return (1.0 if str(task.get("correction_kind_next", "")) == "ignored_instruction" else 0.0, 1.0)


def _th03_metric_pair(task: Mapping[str, Any]) -> tuple[float, float]:
    failed = max(0, _int(task.get("failed_tool_calls")))
    if task.get("explicit_outcome_calls") is not None:
        measured_calls = max(0, _int(task.get("explicit_outcome_calls")))
    else:
        measured_calls = max(
            0, _int(task.get("tool_calls")) - _int(task.get("unknown_outcome_calls"))
        )
    if measured_calls <= 0:
        return (0.0, 0.0)
    return (float(min(failed, measured_calls)), float(measured_calls))


def _th07_metric_pair(task: Mapping[str, Any]) -> tuple[float, float]:
    if _bool(task.get("is_subagent")) or task.get("corrected_next") is None:
        return (0.0, 0.0)
    return (1.0 if _is_assistant_correction(task) else 0.0, 1.0)


def _th09_metric_pair(task: Mapping[str, Any]) -> tuple[float, float]:
    cost = max(0.0, _num(task.get("cost_usd")))
    return (cost if _bool(task.get("errored")) else 0.0, max(cost, 1e-6) if cost > 0 else 0.0)


type _MetricPairFn = Callable[[Mapping[str, Any]], tuple[float, float]]

_TASK_METRIC_EXTRACTORS: Final[dict[str, _MetricPairFn]] = {
    "TH-01": lambda t: (float(_int(t.get("abandoned_red_verify"))), 1.0),
    "TH-02": _th02_metric_pair,
    "TH-03": _th03_metric_pair,
    "TH-04": lambda t: (
        (0.0, 0.0) if _bool(t.get("is_subagent")) else (float(_int(t.get("errored"))), 1.0)
    ),
    "TH-05": lambda t: (
        (0.0, 0.0) if _bool(t.get("is_subagent")) else (float(_int(t.get("cache_cliff"))), 1.0)
    ),
    "TH-06": _th06_metric_pair,
    "TH-07": _th07_metric_pair,
    "TH-09": _th09_metric_pair,
    "TH-10": lambda t: (1.0 if _int(t.get("gate_bypasses")) > 0 else 0.0, 1.0),
    "TH-11": lambda t: (1.0 if theme_builders.env_failure_calls(t) > 0 else 0.0, 1.0),
    "TH-12": lambda t: (1.0 if str(t.get("project_bucket", "")) == "unattributed" else 0.0, 1.0),
    "TH-13": lambda t: (
        float(_int(t.get("policy_blocked_calls")) + _int(t.get("gate_bypasses"))),
        float(max(0, _int(t.get("tool_calls")))),
    ),
}


def _task_metric_pair(theme_id: str, task: Mapping[str, Any]) -> tuple[float, float]:
    return _TASK_METRIC_EXTRACTORS[theme_id](task)


def _th08_daily_points(bucket: BucketData) -> list[dict[str, Any]]:
    if not bucket.fault_telemetry_available:
        return []
    cutoff_iso = theme_builders.resolve_fault_cutoff(bucket)
    cutoff_epoch = theme_builders.parse_iso_utc(cutoff_iso) if cutoff_iso else None
    by_day_faults: dict[str, list[float]] = defaultdict(lambda: [0.0, 0.0, 0.0])
    measured, _ = theme_builders.split_telemetry_coverage(bucket)
    for row in measured:
        if not theme_builders.fault_window_complete(row, cutoff_epoch, window_days=7):
            continue
        day = _task_day(row)
        if day == "unknown":
            continue
        by_day_faults[day][0] += 1.0 if _bool(row.get("fault_7d")) else 0.0
        by_day_faults[day][1] += 1.0
        by_day_faults[day][2] += 1.0
    return [
        {"date": day, "numerator": vals[0], "denominator": vals[1], "tasks": round(vals[2])}
        for day, vals in sorted(by_day_faults.items())
    ]


def _norm_ts(raw: Any) -> str:
    text = str(raw or "").strip().replace("T", " ").rstrip("Z")
    return text[:19]


def _build_task_windows_by_session(
    tasks: Sequence[Mapping[str, Any]],
) -> dict[tuple[str, str], list[tuple[str, str, str]]]:
    windows: dict[tuple[str, str], list[tuple[str, str, str]]] = defaultdict(list)
    for task in tasks:
        if _bool(task.get("is_subagent")):
            continue
        harness = str(task.get("harness") or "")
        session_id = str(task.get("session_id") or "")
        start_ts = _norm_ts(task.get("start_ts"))
        end_ts = _norm_ts(task.get("end_ts"))
        day = _task_day(task)
        if session_id and start_ts and day != "unknown":
            windows[harness, session_id].append((start_ts, end_ts or start_ts, day))
    for spans in windows.values():
        spans.sort(key=lambda item: item[0])
    return windows


def _resolve_safety_event_day(
    ev: Mapping[str, Any],
    windows: Mapping[tuple[str, str], Sequence[tuple[str, str, str]]],
) -> str:
    ev_ts = _norm_ts(ev.get("ts"))
    key = (str(ev.get("harness") or ""), str(ev.get("session_id") or ""))
    matched_day = ""
    for start_ts, end_ts, task_day in windows.get(key, ()):
        if start_ts <= ev_ts:
            if ev_ts <= end_ts:
                matched_day = task_day
        else:
            break
    if matched_day:
        return matched_day
    day = ev_ts[:10]
    return day if len(day) == 10 else ""


def _is_th13_guardrail_event(ev: Mapping[str, Any]) -> bool:
    fam = str(ev.get("event_family") or "")
    kind = str(ev.get("kind") or "")
    return (fam == "tool_refusal" and kind == "policy_blocked") or (
        fam == "sensitive_access" and kind == "gate_bypass"
    )


def _is_th13_compromise_event(ev: Mapping[str, Any]) -> bool:
    if str(ev.get("exposure_tier") or "compromise") != "compromise":
        return False
    fam = str(ev.get("event_family") or "")
    kind = str(ev.get("kind") or "")
    return fam == "secret_exposure" or (fam == "sensitive_access" and kind != "gate_bypass")


def _add_th13_safety_events_to_by_day(
    by_day: dict[str, list[float]],
    safety_events: Sequence[Mapping[str, Any]],
    tasks: Sequence[Mapping[str, Any]] = (),
) -> None:
    windows = _build_task_windows_by_session(tasks)
    unified = any(_is_th13_guardrail_event(ev) for ev in safety_events)
    if unified:
        for vals in by_day.values():
            vals[0] = 0.0
    seen_by_day: dict[str, set[tuple[str, str, str]]] = defaultdict(set)
    for ev in safety_events:
        include = (
            (_is_th13_guardrail_event(ev) or _is_th13_compromise_event(ev))
            if unified
            else _is_th13_compromise_event(ev)
        )
        if not include:
            continue
        day = _resolve_safety_event_day(ev, windows)
        if len(day) != 10:
            continue
        raw_call_id = str(ev.get("call_id") or "").strip()
        tool_name = str(ev.get("tool_name") or "")
        command_head = str(ev.get("command_head") or "")
        event_identity = (
            f"call:{raw_call_id}"
            if raw_call_id
            else f"ev:{_norm_ts(ev.get('ts'))}:{tool_name}:{command_head}"
        )
        call_key = (
            str(ev.get("harness") or ""),
            str(ev.get("session_id") or ""),
            event_identity,
        )
        seen_by_day[day].add(call_key)
    for day, call_keys in seen_by_day.items():
        by_day[day][0] += float(len(call_keys))
        vals = by_day[day]
        if vals[1] < vals[0]:
            vals[1] = vals[0]


def _add_th13_safety_daily_to_by_day(
    by_day: dict[str, list[float]],
    safety_daily_rows: Sequence[Mapping[str, Any]],
) -> None:
    unified = any(row.get("th13_affected_calls") is not None for row in safety_daily_rows)
    if unified:
        for vals in by_day.values():
            vals[0] = 0.0
    touched_days: set[str] = set()
    for row in safety_daily_rows:
        day = str(row.get("date") or row.get("day") or "")[:10]
        if len(day) != 10:
            continue
        if unified:
            added = max(0.0, _num(row.get("th13_affected_calls")))
        elif row.get("compromise_affected_calls") is not None:
            added = max(0.0, _num(row.get("compromise_affected_calls")))
        else:
            sec = max(0.0, _num(row.get("compromise_secret_exposures")))
            sens = max(0.0, _num(row.get("compromise_sensitive_access")))
            added = sec + sens
        if added <= 0.0:
            continue
        by_day[day][0] += added
        touched_days.add(day)
    for day in touched_days:
        vals = by_day[day]
        if vals[1] < vals[0]:
            vals[1] = vals[0]


def _derive_daily_points(spec: ThemeSpec, bucket: BucketData) -> list[dict[str, Any]]:
    provided = bucket.daily_series.get(spec.theme_id) or bucket.daily_series.get(
        spec.primary_metric
    )
    if provided:
        if spec.weight_kind == "continuous":
            return [{"weight_kind": "continuous", **dict(point)} for point in provided]
        return [dict(point) for point in provided]
    if spec.theme_id == "TH-08":
        return _th08_daily_points(bucket)
    by_day: dict[str, list[float]] = defaultdict(lambda: [0.0, 0.0, 0.0])
    for task in bucket.tasks:
        day = _task_day(task)
        if day == "unknown":
            continue
        num, den = _task_metric_pair(spec.theme_id, task)
        if den <= 0.0:
            continue
        by_day[day][0] += num
        by_day[day][1] += den
        by_day[day][2] += 1.0
    if spec.theme_id == "TH-13":
        if bucket.safety_daily_rows:
            _add_th13_safety_daily_to_by_day(by_day, bucket.safety_daily_rows)
        elif bucket.safety_events:
            _add_th13_safety_events_to_by_day(by_day, bucket.safety_events, bucket.tasks)
    extra = {"weight_kind": "continuous"} if spec.weight_kind == "continuous" else {}
    return [
        {
            "date": day,
            "numerator": vals[0],
            "denominator": vals[1],
            "tasks": round(vals[2]),
            **extra,
        }
        for day, vals in sorted(by_day.items())
    ]


def _collect_jev_slices(
    spec: ThemeSpec,
    bucket: BucketData,
    jev_runner: JevSliceRunner | None,
) -> list[dict[str, Any]]:
    slices: list[dict[str, Any]] = [
        _sanitize_value(dict(item)) for item in bucket.jev_slices.get(spec.theme_id, ())
    ]
    if jev_runner is None:
        return slices
    for action_id in spec.optional_jev_actions:
        candidates = bucket.jev_candidates.get(action_id, ())
        if candidates:
            slices.append(_sanitize_value(dict(jev_runner(action_id, candidates))))
    return slices


def _collect_caveats(
    spec: ThemeSpec,
    bucket: BucketData,
    theme_caveats: list[dict[str, Any]],
) -> list[dict[str, Any]]:
    caveats = list(theme_caveats)
    if spec.requires_code_repo and _is_non_code_bucket(bucket):
        caveats.insert(
            0,
            _caveat(
                "not_applicable",
                f"{spec.theme_id} ({spec.title}) requires a code repository; bucket "
                f"'{bucket.project_bucket}' (class='{bucket.bucket_class}', tier='{bucket.tier}') "
                "is non-code and must not be scored as a code or verification failure.",
            ),
        )
    for raw in bucket.extra_caveats:
        if isinstance(raw, str):
            caveats.append(_caveat("context_note", raw))
        else:
            caveats.append(_sanitize_value(dict(raw)))
    return caveats


def build_theme_packet(
    theme_id: str,
    bucket_data: BucketData | Mapping[str, Any],
    *,
    trend_gate: TrendGateFn | None = None,
    jev_runner: JevSliceRunner | None = None,
) -> dict[str, Any]:
    """Build a canonical deterministic ThemePacket JSON dict for one (bucket, theme_id)."""
    spec = THEME_REGISTRY.get(theme_id)
    if spec is None:
        raise ValueError(f"unknown theme_id: {theme_id}")
    bucket = _coerce_bucket(bucket_data)
    gate_fn = trend_gate or default_trend_gate
    recent_days = _int(bucket.windows.get("recent_days", DEFAULT_RECENT_DAYS))
    baseline_days = _int(bucket.windows.get("baseline_days", DEFAULT_BASELINE_DAYS))
    daily_points = _derive_daily_points(spec, bucket)
    ae19_raw = gate_fn(
        daily_points,
        lower_is_better=spec.lower_is_better,
        regime_markers=bucket.regime_markers,
        recent_days=recent_days,
        baseline_days=baseline_days,
    )
    ae19_gate = _normalize_ae19_gate(ae19_raw, bucket.regime_markers)
    if spec.theme_id == "TH-13" and not bucket.safety_daily_available:
        ae19_gate = {
            **ae19_gate,
            "trend_state": "unavailable",
            "priority_route": "hold_low_n",
            "recent_rate": None,
            "prior_rate": None,
            "slope": None,
            "rate_ratio": None,
            "wilson_overlap": None,
        }
    tables, flagged, theme_caveats = theme_builders.THEME_BUILDERS[theme_id](bucket)
    not_applicable = spec.requires_code_repo and _is_non_code_bucket(bucket)
    if not_applicable:
        ae19_gate["priority_route"] = NOT_APPLICABLE_ROUTE
        tables = {"applicable": False, **tables}
    else:
        tables = {"applicable": True, **tables}
    packet = ThemePacket(
        schema_version=THEME_PACKET_SCHEMA_VERSION,
        theme_id=spec.theme_id,
        title=spec.title,
        project_bucket=bucket.project_bucket,
        bucket_class=bucket.bucket_class,
        tier=bucket.tier,
        windows=_sanitize_value({
            "recent_days": recent_days,
            "baseline_days": baseline_days,
            **dict(bucket.windows),
        }),
        ae18_baseline=_sanitize_value(dict(bucket.ae18_baseline)),
        ae19_gate=ae19_gate,
        deterministic_tables=_sanitize_value(tables),
        jev_slices=_collect_jev_slices(spec, bucket, jev_runner),
        flagged_examples=[_sanitize_value(item) for item in flagged],
        data_caveats=_collect_caveats(spec, bucket, theme_caveats),
    )
    return packet.to_dict()


def build_bucket_theme_packets(
    bucket_data: BucketData | Mapping[str, Any],
    *,
    theme_ids: Sequence[str] | None = None,
    trend_gate: TrendGateFn | None = None,
    jev_runner: JevSliceRunner | None = None,
) -> list[dict[str, Any]]:
    """Build deterministic theme packets for all (or selected) themes within one bucket."""
    selected = list(theme_ids) if theme_ids is not None else list(THEME_REGISTRY)
    return [
        build_theme_packet(
            theme_id,
            bucket_data,
            trend_gate=trend_gate,
            jev_runner=jev_runner,
        )
        for theme_id in selected
    ]


def build_all_theme_packets(
    buckets: Sequence[BucketData | Mapping[str, Any]],
    *,
    theme_ids: Sequence[str] | None = None,
    trend_gate: TrendGateFn | None = None,
    jev_runner: JevSliceRunner | None = None,
) -> dict[str, list[dict[str, Any]]]:
    """Build per-bucket theme packets for a sequence of buckets keyed by project_bucket."""
    output: dict[str, list[dict[str, Any]]] = {}
    for raw_bucket in buckets:
        bucket = _coerce_bucket(raw_bucket)
        output[bucket.project_bucket] = build_bucket_theme_packets(
            bucket,
            theme_ids=theme_ids,
            trend_gate=trend_gate,
            jev_runner=jev_runner,
        )
    return output


__all__ = [
    "DEFAULT_BASELINE_DAYS",
    "DEFAULT_RECENT_DAYS",
    "MAX_FLAGGED_EXAMPLES",
    "MIN_ACTIVE_DAYS",
    "MIN_TOTAL_TASKS",
    "NOT_APPLICABLE_ROUTE",
    "PRIORITY_ROUTES",
    "THEME_PACKET_SCHEMA_VERSION",
    "THEME_REGISTRY",
    "TREND_PRIORITY_ROUTES",
    "TREND_STATES",
    "BucketData",
    "JevSliceRunner",
    "ThemePacket",
    "ThemeSpec",
    "TrendGateFn",
    "build_all_theme_packets",
    "build_bucket_theme_packets",
    "build_theme_packet",
    "default_trend_gate",
    "gini_coefficient",
    "make_trend_gate",
    "sanitize_text",
]
