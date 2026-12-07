"""Deterministic Stage 2 theme packet assembly (TH-01..TH-12) with AE-19 trend gating."""

from __future__ import annotations

import datetime as dt
import statistics
from collections import defaultdict
from collections.abc import Callable, Mapping, Sequence
from dataclasses import dataclass
from typing import Any, Final, Protocol

from agent_introspection import project_buckets
from agent_introspection.analysis import theme_builders, trends
from agent_introspection.analysis.theme_builders import (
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

THEME_PACKET_SCHEMA_VERSION: Final[str] = "1.0"
MIN_ACTIVE_DAYS: Final[int] = 14
MIN_TOTAL_TASKS: Final[int] = 20
DEFAULT_RECENT_DAYS: Final[int] = 14
DEFAULT_BASELINE_DAYS: Final[int] = 42

TREND_PRIORITY_ROUTES: Final[dict[str, str]] = {
    "improving_resolved": "replicate_lever_no_fix",
    "improving_partial": "verify_rollout_or_plateau",
    "persistent_flat": "active_intervention_target",
    "worsening_emerging": "urgent_active_regression",
    "episodic_spike": "incident_regression_guard",
    "insufficient_history": "monitor_collect_history",
}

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
            telemetry_audit=raw.get("telemetry_audit", {}),
            daily_series=raw.get("daily_series", {}),
            jev_slices=raw.get("jev_slices", {}),
            jev_candidates=raw.get("jev_candidates", {}),
            extra_caveats=raw.get("extra_caveats", ()),
        )
    bclass = bucket.bucket_class or project_buckets.KNOWN_BUCKET_CLASSES.get(
        bucket.project_bucket, "code_repo"
    )
    tier = bucket.tier or _TIER_BY_CLASS.get(bclass, "excluded")
    if bclass == bucket.bucket_class and tier == bucket.tier:
        return bucket
    return BucketData(
        project_bucket=bucket.project_bucket,
        bucket_class=bclass,
        tier=tier,
        windows=bucket.windows,
        ae18_baseline=bucket.ae18_baseline,
        regime_markers=bucket.regime_markers,
        tasks=bucket.tasks,
        tool_calls=bucket.tool_calls,
        ast_snapshots=bucket.ast_snapshots,
        fault_linkages=bucket.fault_linkages,
        fault_observation_cutoff=bucket.fault_observation_cutoff,
        fault_telemetry_available=bucket.fault_telemetry_available,
        hook_events=bucket.hook_events,
        error_clusters=bucket.error_clusters,
        drift_status=bucket.drift_status,
        sidecar_judges=bucket.sidecar_judges,
        telemetry_audit=bucket.telemetry_audit,
        daily_series=bucket.daily_series,
        jev_slices=bucket.jev_slices,
        jev_candidates=bucket.jev_candidates,
        extra_caveats=bucket.extra_caveats,
    )


def _task_day(row: Mapping[str, Any]) -> str:
    for key in ("date", "start_day", "event_date_utc", "start_ts", "commit_ts"):
        val = row.get(key)
        if isinstance(val, str) and len(val) >= 10:
            return val[:10]
    return "unknown"


# --- Built-in AE-19 Trend Gate ---


def _theil_sen_slope(rates: Sequence[float]) -> float | None:
    n = len(rates)
    if n < 2:
        return None
    slopes = [(rates[j] - rates[i]) / (j - i) for i in range(n) for j in range(i + 1, n)]
    return round(statistics.median(slopes), 6) if slopes else None


def _is_episodic_spike(points: Sequence[tuple[float, float]]) -> bool:
    total_num = sum(num for num, _ in points)
    if total_num <= 0 or len(points) < 6:
        return False
    top_two = sum(sorted((num for num, _ in points), reverse=True)[:2])
    rates = [num / den for num, den in points if den > 0]
    med_rate = statistics.median(rates) if rates else 0.0
    return (top_two / total_num) >= 0.65 and med_rate <= 0.02


def _wilson_overlap(
    recent_num: float, recent_den: float, base_num: float, base_den: float
) -> bool | None:
    if recent_den <= 0 or base_den <= 0:
        return None
    scale = 100.0 if (recent_den < 1.0 or base_den < 1.0) else 1.0
    r_lo, r_hi = trends.wilson_interval(round(recent_num * scale), round(recent_den * scale))
    b_lo, b_hi = trends.wilson_interval(round(base_num * scale), round(base_den * scale))
    if r_lo is None or r_hi is None or b_lo is None or b_hi is None:
        return None
    return not (r_lo > b_hi or b_lo > r_hi)


def _classify_trend_state(
    recent_rate: float,
    base_rate: float,
    rate_ratio: float | None,
    overlap: bool | None,
    lower_is_better: bool,
) -> str:
    improved = recent_rate < base_rate if lower_is_better else recent_rate > base_rate
    worsened = recent_rate > base_rate if lower_is_better else recent_rate < base_rate
    separated = overlap is False
    if improved and separated:
        resolved = (
            recent_rate <= 0.02 or (rate_ratio is not None and rate_ratio <= 0.35)
            if lower_is_better
            else recent_rate >= 0.90
        )
        return "improving_resolved" if resolved else "improving_partial"
    if worsened and (separated or (base_rate <= 0.0 and recent_rate > 0.0)):
        return "worsening_emerging"
    return "persistent_flat"


def _window_totals(points: Sequence[Mapping[str, Any]]) -> tuple[float, float, float]:
    num = sum(_num(p.get("numerator", 0.0)) for p in points)
    den = sum(_num(p.get("denominator", p.get("tasks", 0))) for p in points)
    rate = num / den if den > 0 else 0.0
    return (num, den, rate)


def _sanitize_markers(markers: Sequence[Mapping[str, Any]]) -> list[dict[str, Any]]:
    cleaned: list[dict[str, Any]] = []
    for marker in markers:
        sanitized = _sanitize_value(dict(marker))
        if isinstance(sanitized, dict):
            cleaned.append(sanitized)
    cleaned.sort(key=lambda m: str(m.get("date", "")))
    return cleaned


def _is_continuous_points(points: Sequence[Mapping[str, Any]]) -> bool:
    for point in points:
        if str(point.get("weight_kind") or "") == "continuous":
            return True
        for key in ("numerator", "denominator"):
            val = point.get(key)
            if isinstance(val, bool) or val is None:
                continue
            num = _num(val)
            if abs(num - round(num)) > 1e-9:
                return True
    return False


def _window_overlap(
    recent_pts: Sequence[Mapping[str, Any]],
    base_pts: Sequence[Mapping[str, Any]],
    *,
    continuous: bool,
) -> bool | None:
    if continuous:
        r_pairs = [
            (_num(p.get("numerator", 0.0)), _num(p.get("denominator", p.get("tasks", 0))))
            for p in recent_pts
        ]
        b_pairs = [
            (_num(p.get("numerator", 0.0)), _num(p.get("denominator", p.get("tasks", 0))))
            for p in base_pts
        ]
        r_lo, r_hi = trends.weighted_ratio_interval(r_pairs)
        b_lo, b_hi = trends.weighted_ratio_interval(b_pairs)
        if r_lo is None or r_hi is None or b_lo is None or b_hi is None:
            return None
        return not (r_lo > b_hi or b_lo > r_hi)
    r_num, r_den, _ = _window_totals(recent_pts)
    b_num, b_den, _ = _window_totals(base_pts)
    return _wilson_overlap(r_num, r_den, b_num, b_den)


def default_trend_gate(
    daily_points: Sequence[Mapping[str, Any]],
    *,
    lower_is_better: bool = True,
    regime_markers: Sequence[Mapping[str, Any]] = (),
    recent_days: int = DEFAULT_RECENT_DAYS,
    baseline_days: int = DEFAULT_BASELINE_DAYS,
) -> dict[str, Any]:
    """Deterministic fallback AE-19 trend gate over daily points and regime markers."""
    active = sorted(
        (
            p
            for p in daily_points
            if _num(p.get("denominator", p.get("tasks", 0))) > 0 or _int(p.get("tasks", 0)) > 0
        ),
        key=lambda p: str(p.get("date", "")),
    )
    active_days = len(active)
    total_tasks = sum(
        _int(p["tasks"]) if p.get("tasks") is not None else _int(p.get("denominator", 0))
        for p in active
    )
    markers = _sanitize_markers(regime_markers)
    if active_days < MIN_ACTIVE_DAYS or total_tasks < MIN_TOTAL_TASKS:
        return {
            "trend_state": "insufficient_history",
            "priority_route": TREND_PRIORITY_ROUTES["insufficient_history"],
            "slope": None,
            "rate_ratio": None,
            "wilson_overlap": None,
            "regime_markers": markers,
            "active_days": active_days,
            "total_tasks": total_tasks,
        }
    split = min(recent_days, max(4, active_days // 3))
    recent_pts = active[-split:]
    base_pts = active[max(0, active_days - split - baseline_days) : active_days - split]
    _, _, r_rate = _window_totals(recent_pts)
    _, _, b_rate = _window_totals(base_pts)
    pairs = [
        (_num(p.get("numerator", 0.0)), _num(p.get("denominator", p.get("tasks", 0))))
        for p in active
    ]
    rate_ratio = round(r_rate / b_rate, 4) if b_rate > 0 else (1.0 if r_rate <= 0.0 else None)
    overlap = _window_overlap(recent_pts, base_pts, continuous=_is_continuous_points(active))
    state = (
        "episodic_spike"
        if _is_episodic_spike(pairs)
        else _classify_trend_state(r_rate, b_rate, rate_ratio, overlap, lower_is_better)
    )
    return {
        "trend_state": state,
        "priority_route": TREND_PRIORITY_ROUTES.get(state, "monitor_collect_history"),
        "slope": _theil_sen_slope([num / den for num, den in pairs if den > 0]),
        "rate_ratio": rate_ratio,
        "wilson_overlap": overlap,
        "regime_markers": markers,
        "active_days": active_days,
        "total_tasks": total_tasks,
    }


def _normalize_ae19_gate(
    raw: Mapping[str, Any],
    markers: Sequence[Mapping[str, Any]],
) -> dict[str, Any]:
    state = str(raw.get("trend_state", "insufficient_history"))
    route = str(
        raw.get("priority_route") or TREND_PRIORITY_ROUTES.get(state, "monitor_collect_history")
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
    measured_calls = _int(task.get("tool_calls")) - _int(task.get("unknown_outcome_calls"))
    if measured_calls <= 0:
        return (0.0, 0.0)
    return (float(_int(task.get("failed_tool_calls"))), float(measured_calls))


def _th07_metric_pair(task: Mapping[str, Any]) -> tuple[float, float]:
    if task.get("corrected_next") is None:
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
    "TH-05": lambda t: (float(_int(t.get("cache_cliff"))), 1.0),
    "TH-06": _th06_metric_pair,
    "TH-07": _th07_metric_pair,
    "TH-09": _th09_metric_pair,
    "TH-10": lambda t: (1.0 if _int(t.get("gate_bypasses")) > 0 else 0.0, 1.0),
    "TH-11": lambda t: (1.0 if theme_builders.env_failure_calls(t) > 0 else 0.0, 1.0),
    "TH-12": lambda t: (1.0 if str(t.get("project_bucket", "")) == "unattributed" else 0.0, 1.0),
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
    tables, flagged, theme_caveats = theme_builders.THEME_BUILDERS[theme_id](bucket)
    not_applicable = spec.requires_code_repo and _is_non_code_bucket(bucket)
    if not_applicable:
        ae19_gate["priority_route"] = "not_applicable"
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
    "THEME_PACKET_SCHEMA_VERSION",
    "THEME_REGISTRY",
    "TREND_PRIORITY_ROUTES",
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
