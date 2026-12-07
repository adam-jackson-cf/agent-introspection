from __future__ import annotations

import math
import statistics
from collections import Counter, defaultdict
from collections.abc import Callable, Mapping, Sequence
from dataclasses import dataclass, field
from typing import Any, Final, Protocol

from agent_introspection import diagnose_stats, project_buckets
from agent_introspection.analysis import jev_actions, trends

THEME_PACKET_SCHEMA_VERSION: Final[str] = "1.0"
MIN_ACTIVE_DAYS: Final[int] = 14
MIN_TOTAL_TASKS: Final[int] = 20
DEFAULT_RECENT_DAYS: Final[int] = 14
DEFAULT_BASELINE_DAYS: Final[int] = 42
MAX_FLAGGED_EXAMPLES: Final[int] = 10

_FORBIDDEN_RAW_KEYS: Final[frozenset[str]] = frozenset({
    "prompt",
    "raw_prompt",
    "message",
    "raw_diff",
    "source_code",
    "rule_text",
    "comment_excerpt",
    "diff_summary",
    "api_key",
    "token",
    "secret",
})

_CODE_ELIGIBLE_CLASSES: Final[frozenset[str]] = frozenset({"code_repo", "config_tooling"})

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
class BucketData:
    """Normalized per-bucket inputs consumed by deterministic TH-01..TH-12 builders."""

    project_bucket: str
    bucket_class: str = ""
    tier: str = ""
    windows: Mapping[str, Any] = field(default_factory=dict)
    ae18_baseline: Mapping[str, Any] = field(default_factory=dict)
    regime_markers: Sequence[Mapping[str, Any]] = ()
    tasks: Sequence[Mapping[str, Any]] = ()
    tool_calls: Sequence[Mapping[str, Any]] = ()
    ast_snapshots: Sequence[Mapping[str, Any]] = ()
    fault_linkages: Sequence[Mapping[str, Any]] = ()
    hook_events: Sequence[Mapping[str, Any]] = ()
    error_clusters: Sequence[Mapping[str, Any]] = ()
    drift_status: Mapping[str, Any] = field(default_factory=dict)
    sidecar_judges: Sequence[Mapping[str, Any]] = ()
    telemetry_audit: Mapping[str, Any] = field(default_factory=dict)
    daily_series: Mapping[str, Sequence[Mapping[str, Any]]] = field(default_factory=dict)
    jev_slices: Mapping[str, Sequence[Mapping[str, Any]]] = field(default_factory=dict)
    jev_candidates: Mapping[str, Sequence[Mapping[str, Any]]] = field(default_factory=dict)
    extra_caveats: Sequence[str | Mapping[str, Any]] = ()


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


# --- Numeric, statistical, and privacy helpers ---


def _num(value: Any, default: float = 0.0) -> float:
    if isinstance(value, bool) or value is None:
        return default
    try:
        parsed = float(value)
    except (TypeError, ValueError):
        return default
    return parsed if math.isfinite(parsed) else default


def _int(value: Any, default: int = 0) -> int:
    if isinstance(value, bool):
        return int(value)
    return round(_num(value, float(default)))


def _bool(value: Any) -> bool:
    if isinstance(value, bool):
        return value
    if isinstance(value, int | float):
        return value != 0
    if isinstance(value, str):
        return value.strip().lower() in {"1", "true", "yes"}
    return False


def _rate(numerator: float, denominator: float) -> float | None:
    if denominator <= 0:
        return None
    return round(numerator / denominator, 4)


def _median(values: Sequence[float]) -> float | None:
    clean = [v for v in values if math.isfinite(v)]
    if not clean:
        return None
    return round(statistics.median(clean), 4)


def _percentile(values: Sequence[float], pct: float) -> float | None:
    clean = sorted(v for v in values if math.isfinite(v))
    if not clean:
        return None
    if len(clean) == 1:
        return round(clean[0], 4)
    pos = (len(clean) - 1) * max(0.0, min(1.0, pct / 100.0))
    lo = math.floor(pos)
    hi = math.ceil(pos)
    if lo == hi:
        return round(clean[lo], 4)
    frac = pos - lo
    return round(clean[lo] * (1.0 - frac) + clean[hi] * frac, 4)


def gini_coefficient(values: Sequence[float]) -> float:
    """Compute exact Gini coefficient over non-negative values in [0.0, 1.0]."""
    clean = sorted(max(0.0, float(v)) for v in values if math.isfinite(v))
    n = len(clean)
    if n <= 1:
        return 0.0
    total = sum(clean)
    if total <= 0.0:
        return 0.0
    weighted = sum((2 * i - n - 1) * val for i, val in enumerate(clean, start=1))
    return round(max(0.0, min(1.0, weighted / (n * total))), 4)


def _sanitize_value(value: Any) -> Any:
    if isinstance(value, str):
        return jev_actions.sanitize_text(value)
    if isinstance(value, Mapping):
        return {
            str(k): _sanitize_value(v)
            for k, v in value.items()
            if str(k).lower() not in _FORBIDDEN_RAW_KEYS
        }
    if isinstance(value, list | tuple):
        return [_sanitize_value(item) for item in value]
    return value


def _caveat(code: str, message: str, severity: str = "info") -> dict[str, str]:
    return {"code": code, "severity": severity, "message": jev_actions.sanitize_text(message)}


def _coerce_bucket(raw: BucketData | Mapping[str, Any]) -> BucketData:
    if isinstance(raw, BucketData):
        bucket = raw
    else:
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


def _is_non_code_bucket(bucket: BucketData) -> bool:
    return bucket.tier.upper() == "C" or bucket.bucket_class not in _CODE_ELIGIBLE_CLASSES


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
    r_lo, r_hi = diagnose_stats.wilson_interval(
        round(recent_num * scale), round(recent_den * scale)
    )
    b_lo, b_hi = diagnose_stats.wilson_interval(round(base_num * scale), round(base_den * scale))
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


def _is_delegating_task(task: Mapping[str, Any]) -> bool:
    return _int(task.get("delegations")) > 0 or _bool(task.get("has_delegation"))


def _th06_metric_pair(task: Mapping[str, Any]) -> tuple[float, float]:
    if not _is_delegating_task(task):
        return (0.0, 0.0)
    return (1.0 if _bool(task.get("errored")) else 0.0, 1.0)


def _th07_metric_pair(task: Mapping[str, Any]) -> tuple[float, float]:
    target = str(task.get("friction_target_next") or task.get("friction_target") or "")
    hit = 1.0 if (_bool(task.get("corrected_next")) and target != "environment_or_tooling") else 0.0
    return (hit, 1.0)


def _th09_metric_pair(task: Mapping[str, Any]) -> tuple[float, float]:
    cost = max(0.0, _num(task.get("cost_usd")))
    return (cost if _bool(task.get("errored")) else 0.0, max(cost, 1e-6) if cost > 0 else 0.0)


type _MetricPairFn = Callable[[Mapping[str, Any]], tuple[float, float]]

_TASK_METRIC_EXTRACTORS: Final[dict[str, _MetricPairFn]] = {
    "TH-01": lambda t: (float(_int(t.get("abandoned_red_verify"))), 1.0),
    "TH-02": lambda t: (
        1.0 if str(t.get("correction_kind_next", "")) == "ignored_instruction" else 0.0,
        1.0,
    ),
    "TH-03": lambda t: (
        float(_int(t.get("failed_tool_calls"))),
        float(max(1, _int(t.get("tool_calls")))),
    ),
    "TH-04": lambda t: (
        (0.0, 0.0) if _bool(t.get("is_subagent")) else (float(_int(t.get("errored"))), 1.0)
    ),
    "TH-05": lambda t: (float(_int(t.get("cache_cliff"))), 1.0),
    "TH-06": _th06_metric_pair,
    "TH-07": _th07_metric_pair,
    "TH-08": lambda t: (float(_int(t.get("errored"))), 1.0),
    "TH-09": _th09_metric_pair,
    "TH-10": lambda t: (1.0 if _int(t.get("gate_bypasses")) > 0 else 0.0, 1.0),
    "TH-11": lambda t: (1.0 if _int(t.get("env_errors")) > 0 else 0.0, 1.0),
    "TH-12": lambda t: (1.0 if str(t.get("project_bucket", "")) == "unattributed" else 0.0, 1.0),
}


def _task_metric_pair(theme_id: str, task: Mapping[str, Any]) -> tuple[float, float]:
    return _TASK_METRIC_EXTRACTORS[theme_id](task)


def _derive_daily_points(spec: ThemeSpec, bucket: BucketData) -> list[dict[str, Any]]:
    provided = bucket.daily_series.get(spec.theme_id) or bucket.daily_series.get(
        spec.primary_metric
    )
    if provided:
        if spec.weight_kind == "continuous":
            return [{"weight_kind": "continuous", **dict(point)} for point in provided]
        return [dict(point) for point in provided]
    if spec.theme_id == "TH-08" and bucket.fault_linkages:
        by_day_faults: dict[str, list[float]] = defaultdict(lambda: [0.0, 0.0, 0.0])
        for row in bucket.fault_linkages:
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


# --- Deterministic per-theme builders (TH-01..TH-12) ---


def _build_th01(
    bucket: BucketData,
) -> tuple[dict[str, Any], list[dict[str, Any]], list[dict[str, Any]]]:
    by_depth: dict[str, list[Mapping[str, Any]]] = defaultdict(list)
    for task in bucket.tasks:
        by_depth[str(task.get("verify_depth") or "V_NONE")].append(task)
    offset_rows = [
        {
            "verify_depth": depth,
            "tasks": len(rows),
            "verified_after_last_edit_rate": _rate(
                sum(1 for r in rows if _bool(r.get("verified_after_last_edit"))), len(rows)
            ),
            "errored_rate": _rate(sum(1 for r in rows if _bool(r.get("errored"))), len(rows)),
            "abandoned_red_verify_count": sum(_int(r.get("abandoned_red_verify")) for r in rows),
            "correction_rate": _rate(
                sum(1 for r in rows if _bool(r.get("corrected_next"))), len(rows)
            ),
        }
        for depth, rows in sorted(by_depth.items())
    ]
    flakes = sum(_int(t.get("zero_edit_verify_flakes")) for t in bucket.tasks)
    abandoned = sum(_int(t.get("abandoned_red_verify")) for t in bucket.tasks)
    test_ast = [s for s in bucket.ast_snapshots if _bool(s.get("is_test_file"))]
    ratios = [
        _num(s.get("mock_to_assertion_ratio"))
        for s in test_ast
        if s.get("mock_to_assertion_ratio") is not None
    ]
    caveats: list[dict[str, Any]] = []
    if not test_ast and not _is_non_code_bucket(bucket):
        caveats.append(
            _caveat("missing_ae15_test_ast", "No AE-15 test-file AST snapshots supplied.")
        )
    tables = {
        "verify_depth_offset": offset_rows,
        "flakes_and_abandoned": {
            "total_tasks": len(bucket.tasks),
            "zero_edit_verify_flakes": flakes,
            "abandoned_red_verify_count": abandoned,
            "abandoned_red_verify_rate": _rate(abandoned, len(bucket.tasks)),
            "gate_bypasses": sum(_int(t.get("gate_bypasses")) for t in bucket.tasks),
        },
        "test_ast_quality": {
            "test_files_analyzed": len(test_ast),
            "avg_mock_to_assertion_ratio": round(statistics.fmean(ratios), 4) if ratios else None,
            "zero_assertion_tests": sum(
                1 for s in test_ast if _int(s.get("assertion_count", 1)) == 0
            ),
            "in_test_control_flow_count": sum(_int(s.get("control_flow_count")) for s in test_ast),
            "sleep_wait_markers": sum(_int(s.get("sleep_wait_markers")) for s in test_ast),
        },
    }
    flagged = [
        {
            "task_id": str(t.get("task_id", "")),
            "verify_depth": str(t.get("verify_depth", "V_NONE")),
            "abandoned_red_verify": _int(t.get("abandoned_red_verify")),
            "zero_edit_verify_flakes": _int(t.get("zero_edit_verify_flakes")),
        }
        for t in bucket.tasks
        if _bool(t.get("abandoned_red_verify")) or _int(t.get("zero_edit_verify_flakes")) > 0
    ][:MAX_FLAGGED_EXAMPLES]
    return tables, flagged, caveats


def _build_th02(
    bucket: BucketData,
) -> tuple[dict[str, Any], list[dict[str, Any]], list[dict[str, Any]]]:
    base = bucket.ae18_baseline
    compact = [t for t in bucket.tasks if _int(t.get("compaction_count")) > 0]
    non_compact = [t for t in bucket.tasks if _int(t.get("compaction_count")) == 0]
    ignored_all = sum(
        1 for t in bucket.tasks if str(t.get("correction_kind_next", "")) == "ignored_instruction"
    )
    missed_all = sum(
        1 for t in bucket.tasks if str(t.get("correction_kind_next", "")) == "missed_context"
    )
    labelled = [t for t in bucket.tasks if _bool(t.get("labelled"))]
    denom = len(labelled) if labelled else len(bucket.tasks)
    caveats: list[dict[str, Any]] = []
    if not base:
        caveats.append(
            _caveat("missing_ae18_baseline", "AE-18 governance baseline snapshot not supplied.")
        )
    tables = {
        "governance_footprint": {
            "has_agents_md": _bool(base.get("has_agents_md")),
            "has_claude_md": _bool(base.get("has_claude_md")),
            "skills_count": _int(base.get("skills_count")),
            "total_instruction_bytes": _int(base.get("total_instruction_bytes")),
            "pre_commit_present": _bool(base.get("pre_commit_present")),
            "ci_present": _bool(base.get("ci_present")),
        },
        "post_compaction_drift": {
            "compacted_tasks": len(compact),
            "non_compacted_tasks": len(non_compact),
            "compacted_ignored_instruction_rate": _rate(
                sum(
                    1
                    for t in compact
                    if str(t.get("correction_kind_next", "")) == "ignored_instruction"
                ),
                len(compact),
            ),
            "non_compacted_ignored_instruction_rate": _rate(
                sum(
                    1
                    for t in non_compact
                    if str(t.get("correction_kind_next", "")) == "ignored_instruction"
                ),
                len(non_compact),
            ),
            "compacted_avg_failed_tools": _rate(
                sum(_int(t.get("failed_tool_calls")) for t in compact), len(compact)
            ),
            "non_compacted_avg_failed_tools": _rate(
                sum(_int(t.get("failed_tool_calls")) for t in non_compact), len(non_compact)
            ),
        },
        "instruction_compliance": {
            "evaluated_tasks": denom,
            "ignored_instruction_count": ignored_all,
            "ignored_instruction_rate": _rate(ignored_all, denom),
            "missed_context_count": missed_all,
            "missed_context_rate": _rate(missed_all, denom),
        },
    }
    flagged = [
        {
            "task_id": str(t.get("task_id", "")),
            "correction_kind_next": str(t.get("correction_kind_next", "")),
            "compaction_count": _int(t.get("compaction_count")),
        }
        for t in bucket.tasks
        if str(t.get("correction_kind_next", "")) in {"ignored_instruction", "missed_context"}
    ][:MAX_FLAGGED_EXAMPLES]
    return tables, flagged, caveats


def _build_th03(
    bucket: BucketData,
) -> tuple[dict[str, Any], list[dict[str, Any]], list[dict[str, Any]]]:
    err_counts: Counter[str] = Counter()
    if bucket.tool_calls:
        for call in bucket.tool_calls:
            if str(call.get("outcome", "")) != "succeeded":
                err_counts[str(call.get("error_category") or "other_error")] += 1
    else:
        for task in bucket.tasks:
            cat = str(task.get("dominant_error_category") or "")
            if cat and _int(task.get("failed_tool_calls")) > 0:
                err_counts[cat] += _int(task.get("failed_tool_calls"))
    total_err = sum(err_counts.values())
    pareto = [
        {"error_category": cat, "count": cnt, "share": _rate(cnt, total_err)}
        for cat, cnt in err_counts.most_common(12)
    ]
    rec_secs = [
        _num(t.get("failure_recovery_seconds"))
        for t in bucket.tasks
        if _num(t.get("failure_recovery_seconds")) > 0
    ]
    rec_toks = [
        _num(t.get("failure_recovery_tokens"))
        for t in bucket.tasks
        if _num(t.get("failure_recovery_tokens")) > 0
    ]
    clusters = [
        {
            "cluster_id": str(c.get("cluster_id", "")),
            "count": _int(c.get("count")),
            "representative": jev_actions.sanitize_text(str(c.get("representative", ""))),
        }
        for c in sorted(bucket.error_clusters, key=lambda x: -_int(x.get("count")))[:10]
    ]
    tables = {
        "error_category_pareto": pareto,
        "retry_and_burst_metrics": {
            "total_tool_calls": sum(_int(t.get("tool_calls")) for t in bucket.tasks),
            "failed_tool_calls": sum(_int(t.get("failed_tool_calls")) for t in bucket.tasks),
            "mcp_errors": sum(_int(t.get("mcp_errors")) for t in bucket.tasks),
            "edit_mismatch_errors": sum(_int(t.get("edit_mismatch_errors")) for t in bucket.tasks),
            "repeat_task_rate": _rate(
                sum(1 for t in bucket.tasks if _bool(t.get("has_repeat"))), len(bucket.tasks)
            ),
            "loop_task_rate": _rate(
                sum(1 for t in bucket.tasks if _bool(t.get("has_loop"))), len(bucket.tasks)
            ),
            "error_burst_count": sum(_int(t.get("error_burst_count")) for t in bucket.tasks),
            "error_burst_task_rate": _rate(
                sum(1 for t in bucket.tasks if _bool(t.get("has_error_burst"))), len(bucket.tasks)
            ),
            "duplicate_exact_rereads": sum(
                _int(t.get("duplicate_exact_rereads")) for t in bucket.tasks
            ),
        },
        "failure_recovery_cost": {
            "tasks_with_recovery_cost": len(rec_secs),
            "total_recovery_seconds": round(sum(rec_secs), 2),
            "median_recovery_seconds": _median(rec_secs),
            "total_recovery_tokens": round(sum(rec_toks), 2),
            "median_recovery_tokens": _median(rec_toks),
        },
        "error_clustering": {"cluster_count": len(bucket.error_clusters), "top_clusters": clusters},
    }
    flagged = [
        {
            "task_id": str(t.get("task_id", "")),
            "dominant_error_category": str(t.get("dominant_error_category", "")),
            "error_burst_count": _int(t.get("error_burst_count")),
            "failure_recovery_seconds": round(_num(t.get("failure_recovery_seconds")), 2),
        }
        for t in sorted(
            (
                t
                for t in bucket.tasks
                if _bool(t.get("has_error_burst")) or _bool(t.get("has_loop"))
            ),
            key=lambda x: -_num(x.get("failure_recovery_seconds")),
        )[:MAX_FLAGGED_EXAMPLES]
    ]
    return tables, flagged, []


def _build_th04(
    bucket: BucketData,
) -> tuple[dict[str, Any], list[dict[str, Any]], list[dict[str, Any]]]:
    root_tasks = [t for t in bucket.tasks if not _bool(t.get("is_subagent"))]
    excluded_subagents = len(bucket.tasks) - len(root_tasks)
    grouped: dict[tuple[str, str, str, str], list[Mapping[str, Any]]] = defaultdict(list)
    for task in root_tasks:
        key = (
            str(task.get("harness") or "unknown"),
            str(task.get("model") or "unknown"),
            str(task.get("effort") or "default"),
            str(task.get("task_type") or "unlabelled"),
        )
        grouped[key].append(task)
    strata = [
        {
            "harness": k[0],
            "model": k[1],
            "effort": k[2],
            "task_type": k[3],
            "tasks": len(rows),
            "errored_rate": _rate(sum(1 for r in rows if _bool(r.get("errored"))), len(rows)),
            "tool_failure_rate": _rate(
                sum(_int(r.get("failed_tool_calls")) for r in rows),
                sum(_int(r.get("tool_calls")) for r in rows),
            ),
            "correction_rate": _rate(
                sum(1 for r in rows if _bool(r.get("corrected_next"))), len(rows)
            ),
            "median_duration_s": _median([_num(r.get("duration_seconds")) for r in rows]),
            "total_cost_usd": round(sum(_num(r.get("cost_usd")) for r in rows), 4),
        }
        for k, rows in sorted(grouped.items())
    ]
    comp_bins = Counter(
        "0"
        if _int(t.get("compaction_count")) == 0
        else ("1" if _int(t.get("compaction_count")) == 1 else "2+")
        for t in root_tasks
    )
    caveats: list[dict[str, Any]] = []
    if not bucket.drift_status:
        caveats.append(_caveat("missing_drift_status", "PCA Q + MEWMA drift summary not supplied."))
    tables = {
        "root_only_filter": {
            "root_tasks": len(root_tasks),
            "excluded_subagent_rows": excluded_subagents,
        },
        "stratum_breakdown": strata,
        "compaction_drops": {
            "total_compactions": sum(_int(t.get("compaction_count")) for t in root_tasks),
            "inferred_compactions": sum(
                _int(t.get("inferred_compaction_count")) for t in root_tasks
            ),
            "distribution": {"0": comp_bins["0"], "1": comp_bins["1"], "2+": comp_bins["2+"]},
        },
        "drift_status": _sanitize_value(dict(bucket.drift_status))
        if bucket.drift_status
        else {"status": "not_evaluated", "strata": []},
    }
    flagged = [
        {
            "harness": row["harness"],
            "model": row["model"],
            "effort": row["effort"],
            "task_type": row["task_type"],
            "errored_rate": row["errored_rate"],
            "tasks": row["tasks"],
        }
        for row in sorted(strata, key=lambda r: -(_num(r["errored_rate"])))
        if _num(row["errored_rate"]) >= 0.25
    ][:MAX_FLAGGED_EXAMPLES]
    return tables, flagged, caveats


def _build_th05(
    bucket: BucketData,
) -> tuple[dict[str, Any], list[dict[str, Any]], list[dict[str, Any]]]:
    tok_5m = sum(_num(t.get("cache_creation_5m_tokens")) for t in bucket.tasks)
    tok_1h = sum(_num(t.get("cache_creation_1h_tokens")) for t in bucket.tasks)
    ttl_total = tok_5m + tok_1h
    cliffs = sum(1 for t in bucket.tasks if _bool(t.get("cache_cliff")))
    min_rates = [
        _num(t.get("min_cache_rate")) for t in bucket.tasks if t.get("min_cache_rate") is not None
    ]
    peaks = [
        _num(t.get("peak_input_tokens"))
        for t in bucket.tasks
        if t.get("peak_input_tokens") is not None
    ]
    by_harness: dict[str, list[Mapping[str, Any]]] = defaultdict(list)
    for task in bucket.tasks:
        by_harness[str(task.get("harness") or "unknown")].append(task)
    harness_ttl = [
        {
            "harness": h,
            "tasks": len(rows),
            "cache_creation_5m_tokens": round(
                sum(_num(r.get("cache_creation_5m_tokens")) for r in rows), 2
            ),
            "cache_creation_1h_tokens": round(
                sum(_num(r.get("cache_creation_1h_tokens")) for r in rows), 2
            ),
            "cache_cliff_rate": _rate(
                sum(1 for r in rows if _bool(r.get("cache_cliff"))), len(rows)
            ),
        }
        for h, rows in sorted(by_harness.items())
    ]
    tables = {
        "cache_ttl_volume": {
            "cache_creation_5m_tokens": round(tok_5m, 2),
            "cache_creation_1h_tokens": round(tok_1h, 2),
            "ttl_1h_share": _rate(tok_1h, ttl_total),
            "by_harness": harness_ttl,
        },
        "cache_cliffs": {
            "tasks": len(bucket.tasks),
            "cache_cliff_count": cliffs,
            "cache_cliff_rate": _rate(cliffs, len(bucket.tasks)),
            "median_min_cache_rate": _median(min_rates),
            "median_peak_input_tokens": _median(peaks),
        },
        "compaction_counts": {
            "total_compactions": sum(_int(t.get("compaction_count")) for t in bucket.tasks),
            "inferred_compactions": sum(
                _int(t.get("inferred_compaction_count")) for t in bucket.tasks
            ),
            "tasks_with_compaction": sum(
                1 for t in bucket.tasks if _int(t.get("compaction_count")) > 0
            ),
            "duplicate_exact_rereads": sum(
                _int(t.get("duplicate_exact_rereads")) for t in bucket.tasks
            ),
        },
    }
    flagged = [
        {
            "task_id": str(t.get("task_id", "")),
            "harness": str(t.get("harness", "")),
            "cache_cliff": _int(t.get("cache_cliff")),
            "compaction_count": _int(t.get("compaction_count")),
            "min_cache_rate": t.get("min_cache_rate"),
        }
        for t in bucket.tasks
        if _bool(t.get("cache_cliff")) or _int(t.get("compaction_count")) >= 2
    ][:MAX_FLAGGED_EXAMPLES]
    return tables, flagged, []


def _build_th06(
    bucket: BucketData,
) -> tuple[dict[str, Any], list[dict[str, Any]], list[dict[str, Any]]]:
    delegated = [t for t in bucket.tasks if _is_delegating_task(t)]
    single = [t for t in bucket.tasks if not _is_delegating_task(t)]
    total_usd = sum(_num(t.get("cost_usd")) for t in bucket.tasks)
    sub_usd = sum(_num(t.get("subagent_cost_usd")) for t in bucket.tasks)
    ping_pong = sum(_int(t.get("edit_ping_pong_count")) for t in bucket.tasks)
    collisions = sum(_int(t.get("file_collisions")) for t in bucket.tasks)
    tables = {
        "delegation_rates": {
            "total_tasks": len(bucket.tasks),
            "delegated_tasks": len(delegated),
            "delegation_rate": _rate(len(delegated), len(bucket.tasks)),
            "total_delegations": sum(_int(t.get("delegations")) for t in bucket.tasks),
            "delegated_error_rate": _rate(
                sum(1 for t in delegated if _bool(t.get("errored"))), len(delegated)
            ),
            "single_agent_error_rate": _rate(
                sum(1 for t in single if _bool(t.get("errored"))), len(single)
            ),
        },
        "subagent_usd_share": {
            "total_cost_usd": round(total_usd, 4),
            "subagent_cost_usd": round(sub_usd, 4),
            "subagent_cost_share": _rate(sub_usd, total_usd),
        },
        "file_collisions_and_ping_pong": {
            "file_collisions": collisions,
            "edit_ping_pong_count": ping_pong,
            "tasks_with_edit_ping_pong": sum(
                1 for t in bucket.tasks if _bool(t.get("has_edit_ping_pong"))
            ),
            "edit_ping_pong_rate": _rate(
                sum(1 for t in bucket.tasks if _bool(t.get("has_edit_ping_pong"))),
                len(bucket.tasks),
            ),
        },
    }
    flagged = [
        {
            "task_id": str(t.get("task_id", "")),
            "delegations": _int(t.get("delegations")),
            "subagent_cost_usd": round(_num(t.get("subagent_cost_usd")), 4),
            "edit_ping_pong_count": _int(t.get("edit_ping_pong_count")),
            "file_collisions": _int(t.get("file_collisions")),
        }
        for t in bucket.tasks
        if (_is_delegating_task(t) and _bool(t.get("errored")))
        or _bool(t.get("has_edit_ping_pong"))
        or _int(t.get("file_collisions")) > 0
    ][:MAX_FLAGGED_EXAMPLES]
    return tables, flagged, []


def _build_th07(
    bucket: BucketData,
) -> tuple[dict[str, Any], list[dict[str, Any]], list[dict[str, Any]]]:
    handoff_counts: Counter[str] = Counter()
    spec_counts: Counter[str] = Counter()
    rework_counts: Counter[str] = Counter()
    target_counts: Counter[str] = Counter()
    proactive_scores: list[float] = []
    for task in bucket.tasks:
        if hi := str(task.get("handoff_intent_next") or task.get("handoff_intent") or ""):
            handoff_counts[hi] += 1
        if task.get("prompt_specificity") is not None and _bool(task.get("labelled", True)):
            spec_counts[str(_int(task.get("prompt_specificity")))] += 1
        if task.get("rework_severity_next") is not None:
            rework_counts[str(_int(task.get("rework_severity_next")))] += 1
        if ft := str(task.get("friction_target_next") or task.get("friction_target") or ""):
            target_counts[ft] += 1
        pg = task.get("proactive_gap_next")
        if pg is not None:
            proactive_scores.append(_num(pg))
    assistant_cnt = target_counts["assistant"]
    env_cnt = target_counts["environment_or_tooling"]
    attributed_friction = assistant_cnt + env_cnt + target_counts["external_or_user"]
    corrected = sum(1 for t in bucket.tasks if _bool(t.get("corrected_next")))
    tables = {
        "v2_label_rates": {
            "total_tasks": len(bucket.tasks),
            "correction_count": corrected,
            "correction_rate": _rate(corrected, len(bucket.tasks)),
            "proactive_gap_flagged_rate": _rate(
                sum(1 for s in proactive_scores if s >= 0.5), len(proactive_scores)
            ),
            "proactive_gap_mean": round(statistics.fmean(proactive_scores), 4)
            if proactive_scores
            else None,
            "handoff_intent_distribution": dict(sorted(handoff_counts.items())),
            "prompt_specificity_distribution": dict(sorted(spec_counts.items())),
            "rework_severity_distribution": dict(sorted(rework_counts.items())),
        },
        "friction_target_split": {
            "assistant": assistant_cnt,
            "environment_or_tooling": env_cnt,
            "external_or_user": target_counts["external_or_user"],
            "none": target_counts["none"],
            "assistant_share_of_friction": _rate(assistant_cnt, attributed_friction),
            "environment_share_of_friction": _rate(env_cnt, attributed_friction),
        },
        "interaction_anchors": {
            "interrupted_rate": _rate(
                sum(1 for t in bucket.tasks if _bool(t.get("interrupted"))), len(bucket.tasks)
            ),
            "steered_rate": _rate(
                sum(1 for t in bucket.tasks if _bool(t.get("steered"))), len(bucket.tasks)
            ),
            "ended_on_failed_tool_rate": _rate(
                sum(1 for t in bucket.tasks if _bool(t.get("ended_on_failed_tool"))),
                len(bucket.tasks),
            ),
        },
    }
    flagged = [
        {
            "task_id": str(t.get("task_id", "")),
            "friction_target": str(t.get("friction_target_next") or t.get("friction_target") or ""),
            "correction_kind_next": str(t.get("correction_kind_next", "")),
            "rework_severity_next": _int(t.get("rework_severity_next")),
        }
        for t in bucket.tasks
        if _bool(t.get("corrected_next"))
        and str(t.get("friction_target_next") or t.get("friction_target") or "")
        != "environment_or_tooling"
    ][:MAX_FLAGGED_EXAMPLES]
    return tables, flagged, []


def _summarize_lang_ast(language: str, rows: Sequence[Mapping[str, Any]]) -> dict[str, Any]:
    created = [r for r in rows if str(r.get("change_type", "")) == "created"]
    modified = [r for r in rows if str(r.get("change_type", "")) != "created"]
    cr_sloc = [_num(r.get("sloc_after", r.get("sloc"))) for r in created]
    cr_cc = [_num(r.get("cognitive_after", r.get("cognitive_complexity"))) for r in created]
    mod_sloc_d = [_num(r.get("sloc_delta")) for r in modified]
    mod_cc_d = [_num(r.get("cognitive_delta")) for r in modified]
    return {
        "language": language,
        "created_count": len(created),
        "created_avg_sloc": round(statistics.fmean(cr_sloc), 2) if cr_sloc else None,
        "created_avg_cognitive": round(statistics.fmean(cr_cc), 2) if cr_cc else None,
        "modified_count": len(modified),
        "modified_avg_sloc_delta": round(statistics.fmean(mod_sloc_d), 2) if mod_sloc_d else None,
        "modified_avg_cognitive_delta": round(statistics.fmean(mod_cc_d), 2) if mod_cc_d else None,
        "complexity_increase_rate": _rate(sum(1 for d in mod_cc_d if d > 0), len(mod_cc_d)),
    }


def _build_th08(
    bucket: BucketData,
) -> tuple[dict[str, Any], list[dict[str, Any]], list[dict[str, Any]]]:
    prod_ast = [s for s in bucket.ast_snapshots if not _bool(s.get("is_test_file"))]
    by_lang: dict[str, list[Mapping[str, Any]]] = defaultdict(list)
    comments: Counter[str] = Counter()
    for snap in prod_ast:
        by_lang[str(snap.get("language") or "unknown")].append(snap)
        sub = snap.get("comment_subtypes")
        if isinstance(sub, Mapping):
            for k, v in sub.items():
                comments[str(k)] += _int(v)
    faults = bucket.fault_linkages
    f7 = sum(1 for r in faults if _bool(r.get("fault_7d")))
    f30 = sum(1 for r in faults if _bool(r.get("fault_30d")))
    ratchets = sum(1 for r in faults if _bool(r.get("monotonic_complexity_ratchet")))
    caveats: list[dict[str, Any]] = []
    if not prod_ast and not _is_non_code_bucket(bucket):
        caveats.append(_caveat("missing_ae15_ast", "No AE-15 production AST snapshots supplied."))
    if not faults and not _is_non_code_bucket(bucket):
        caveats.append(
            _caveat("missing_ae16_faults", "No AE-16 longitudinal fault linkages supplied.")
        )
    tables = {
        "ast_by_language": [
            _summarize_lang_ast(lang, rows) for lang, rows in sorted(by_lang.items())
        ],
        "comment_subtypes": {
            "doc_or_explanatory": comments["doc_or_explanatory"],
            "todo_fixme_hack": comments["todo_fixme_hack"],
            "suppression_bypass": comments["suppression_bypass"],
            "narration_boilerplate": comments["narration_boilerplate"],
        },
        "fault_linkage_and_ratcheting": {
            "linked_entities": len(faults),
            "fault_7d_count": f7,
            "fault_7d_rate": _rate(f7, len(faults)),
            "fault_30d_count": f30,
            "fault_30d_rate": _rate(f30, len(faults)),
            "monotonic_complexity_ratchet_count": ratchets,
            "monotonic_complexity_ratchet_rate": _rate(ratchets, len(faults)),
        },
    }
    flagged = [
        {
            "file_path": jev_actions.sanitize_text(str(r.get("file_path", ""))),
            "qualified_name": str(r.get("qualified_name", "")),
            "fault_7d": _bool(r.get("fault_7d")),
            "fault_30d": _bool(r.get("fault_30d")),
            "monotonic_complexity_ratchet": _bool(r.get("monotonic_complexity_ratchet")),
        }
        for r in faults
        if _bool(r.get("fault_7d"))
        or _bool(r.get("fault_30d"))
        or _bool(r.get("monotonic_complexity_ratchet"))
    ][:MAX_FLAGGED_EXAMPLES]
    return tables, flagged, caveats


def _build_th09(
    bucket: BucketData,
) -> tuple[dict[str, Any], list[dict[str, Any]], list[dict[str, Any]]]:
    costs = [max(0.0, _num(t.get("cost_usd"))) for t in bucket.tasks]
    total_usd = sum(costs)
    sub_usd = sum(max(0.0, _num(t.get("subagent_cost_usd"))) for t in bucket.tasks)
    errored_usd = sum(
        max(0.0, _num(t.get("cost_usd"))) for t in bucket.tasks if _bool(t.get("errored"))
    )
    top_k = max(1, math.ceil(len(costs) * 0.1)) if costs else 0
    top_share = _rate(sum(sorted(costs, reverse=True)[:top_k]), total_usd) if top_k else None
    by_tier: dict[str, list[float]] = defaultdict(list)
    for task in bucket.tasks:
        by_tier[str(task.get("service_tier") or "unknown")].append(
            max(0.0, _num(task.get("cost_usd")))
        )
    tok_5m = sum(_num(t.get("cache_creation_5m_tokens")) for t in bucket.tasks)
    tok_1h = sum(_num(t.get("cache_creation_1h_tokens")) for t in bucket.tasks)
    tables = {
        "spend_concentration": {
            "tasks": len(costs),
            "total_cost_usd": round(total_usd, 4),
            "mean_cost_usd": round(statistics.fmean(costs), 4) if costs else None,
            "median_cost_usd": _median(costs),
            "p95_cost_usd": _percentile(costs, 95.0),
            "gini_coefficient": gini_coefficient(costs),
            "top_10pct_spend_share": top_share,
            "errored_spend_usd": round(errored_usd, 4),
            "errored_spend_share": _rate(errored_usd, total_usd),
        },
        "subagent_share": {
            "subagent_cost_usd": round(sub_usd, 4),
            "root_cost_usd": round(max(0.0, total_usd - sub_usd), 4),
            "subagent_cost_share": _rate(sub_usd, total_usd),
        },
        "service_tier_breakdown": [
            {
                "service_tier": tier,
                "tasks": len(vals),
                "total_cost_usd": round(sum(vals), 4),
                "cost_share": _rate(sum(vals), total_usd),
            }
            for tier, vals in sorted(by_tier.items())
        ],
        "ttl_spend": {
            "cache_creation_5m_tokens": round(tok_5m, 2),
            "cache_creation_1h_tokens": round(tok_1h, 2),
            "ttl_1h_share": _rate(tok_1h, tok_5m + tok_1h),
        },
    }
    flagged = [
        {
            "task_id": str(t.get("task_id", "")),
            "harness": str(t.get("harness", "")),
            "model": str(t.get("model", "")),
            "service_tier": str(t.get("service_tier") or "unknown"),
            "cost_usd": round(_num(t.get("cost_usd")), 4),
            "errored": _bool(t.get("errored")),
        }
        for t in sorted(bucket.tasks, key=lambda x: -_num(x.get("cost_usd")))[:MAX_FLAGGED_EXAMPLES]
        if _num(t.get("cost_usd")) > 0
    ]
    return tables, flagged, []


def _build_th10(
    bucket: BucketData,
) -> tuple[dict[str, Any], list[dict[str, Any]], list[dict[str, Any]]]:
    edit_tasks = [
        t for t in bucket.tasks if _bool(t.get("edited_code")) or _bool(t.get("edited_source_code"))
    ]
    scope_tasks = edit_tasks if edit_tasks else list(bucket.tasks)
    bypasses = sum(_int(t.get("gate_bypasses")) for t in scope_tasks)
    with_diff = [t for t in scope_tasks if _bool(t.get("post_edit_vcs_diff"))]
    no_diff = [t for t in scope_tasks if not _bool(t.get("post_edit_vcs_diff"))]
    by_hook: dict[str, list[Mapping[str, Any]]] = defaultdict(list)
    for event in bucket.hook_events:
        key = str(event.get("source") or event.get("hook_name") or "unknown")
        by_hook[key].append(event)
    hook_rows = [
        {
            "hook_source": name,
            "invocations": len(rows),
            "triggers_or_blocks": sum(
                1 for r in rows if _bool(r.get("blocked")) or _bool(r.get("triggered"))
            ),
            "block_rate": _rate(
                sum(1 for r in rows if _bool(r.get("blocked")) or _bool(r.get("triggered"))),
                len(rows),
            ),
            "cancelled_count": sum(1 for r in rows if _bool(r.get("cancelled"))),
            "p50_latency_ms": _median([_num(r.get("latency_ms")) for r in rows]),
            "p95_latency_ms": _percentile([_num(r.get("latency_ms")) for r in rows], 95.0),
        }
        for name, rows in sorted(by_hook.items())
    ]
    tables = {
        "gate_and_diff_hygiene": {
            "edit_tasks": len(scope_tasks),
            "gate_bypasses": bypasses,
            "gate_bypass_task_rate": _rate(
                sum(1 for t in scope_tasks if _int(t.get("gate_bypasses")) > 0), len(scope_tasks)
            ),
            "post_edit_vcs_diff_rate": _rate(len(with_diff), len(scope_tasks)),
            "with_diff_correction_rate": _rate(
                sum(1 for t in with_diff if _bool(t.get("corrected_next"))), len(with_diff)
            ),
            "without_diff_correction_rate": _rate(
                sum(1 for t in no_diff if _bool(t.get("corrected_next"))), len(no_diff)
            ),
        },
        "hook_trigger_and_latency": hook_rows,
    }
    flagged = [
        {
            "task_id": str(t.get("task_id", "")),
            "gate_bypasses": _int(t.get("gate_bypasses")),
            "post_edit_vcs_diff": _bool(t.get("post_edit_vcs_diff")),
        }
        for t in scope_tasks
        if _int(t.get("gate_bypasses")) > 0
    ][:MAX_FLAGGED_EXAMPLES]
    return tables, flagged, []


_ENV_CATEGORIES: Final[tuple[str, ...]] = (
    "permission_sandbox",
    "env_missing",
    "path_not_found",
    "build_compile",
)


def _normalize_env_category(raw: str) -> str | None:
    if raw in _ENV_CATEGORIES:
        return raw
    if raw == "runtime_or_syntax":
        return "build_compile"
    return None


def _build_th11(
    bucket: BucketData,
) -> tuple[dict[str, Any], list[dict[str, Any]], list[dict[str, Any]]]:
    counts: Counter[str] = Counter()
    denom = (
        len(bucket.tool_calls)
        if bucket.tool_calls
        else max(1, sum(_int(t.get("tool_calls")) for t in bucket.tasks))
    )
    if bucket.tool_calls:
        for call in bucket.tool_calls:
            if str(call.get("outcome", "")) != "succeeded":
                cat = _normalize_env_category(str(call.get("error_category") or ""))
                if cat is not None:
                    counts[cat] += 1
    else:
        for task in bucket.tasks:
            cat = _normalize_env_category(str(task.get("dominant_error_category") or ""))
            if cat is not None:
                counts[cat] += max(1, _int(task.get("env_errors")))
    env_tasks = [t for t in bucket.tasks if _int(t.get("env_errors")) > 0]
    env_friction_labels = sum(
        1
        for t in bucket.tasks
        if str(t.get("friction_target_next") or t.get("friction_target") or "")
        == "environment_or_tooling"
    )
    tables = {
        "env_error_breakdown": [
            {"category": cat, "count": counts[cat], "rate_per_tool_call": _rate(counts[cat], denom)}
            for cat in _ENV_CATEGORIES
        ],
        "env_friction_impact": {
            "tasks_with_env_errors": len(env_tasks),
            "env_friction_rate": _rate(len(env_tasks), len(bucket.tasks)),
            "total_env_errors": sum(_int(t.get("env_errors")) for t in bucket.tasks),
            "environment_friction_label_count": env_friction_labels,
            "recovery_seconds_lost": round(
                sum(_num(t.get("failure_recovery_seconds")) for t in env_tasks), 2
            ),
        },
    }
    flagged = [
        {
            "task_id": str(t.get("task_id", "")),
            "env_errors": _int(t.get("env_errors")),
            "dominant_error_category": str(t.get("dominant_error_category", "")),
        }
        for t in sorted(env_tasks, key=lambda x: -_int(x.get("env_errors")))[:MAX_FLAGGED_EXAMPLES]
    ]
    return tables, flagged, []


def _resolve_v2_labelled(
    audit: Mapping[str, Any],
    tasks: Sequence[Mapping[str, Any]],
) -> int | None:
    if audit.get("v2_labelled_tasks") is not None:
        return _int(audit["v2_labelled_tasks"])
    if any(t.get("classifier_version") is not None for t in tasks):
        return sum(1 for t in tasks if _int(t.get("classifier_version")) >= 2)
    return None


def _build_th12(
    bucket: BucketData,
) -> tuple[dict[str, Any], list[dict[str, Any]], list[dict[str, Any]]]:
    audit = bucket.telemetry_audit
    total_tasks = _int(audit.get("total_tasks", len(bucket.tasks)))
    labelled = _int(
        audit.get("labelled_tasks", sum(1 for t in bucket.tasks if _bool(t.get("labelled"))))
    )
    v2_labelled = _resolve_v2_labelled(audit, bucket.tasks)
    unattr = _int(
        audit.get(
            "unattributed_tasks",
            sum(1 for t in bucket.tasks if str(t.get("project_bucket", "")) == "unattributed"),
        )
    )
    qv_tasks = audit.get("question_version_tasks")
    ft_tasks = audit.get("friction_target_tasks")
    judges = bucket.sidecar_judges
    if judges:
        sj_calls = sum(_int(j.get("calls", 1)) for j in judges)
        sj_secs = sum(_num(j.get("seconds", j.get("duration_seconds"))) for j in judges)
        sj_usd = sum(_num(j.get("cost_usd")) for j in judges)
        sj_fires = sum(_int(j.get("fire_count", 1 if _bool(j.get("fired")) else 0)) for j in judges)
    else:
        sj_calls = sum(_int(t.get("sidecar_judge_calls")) for t in bucket.tasks)
        sj_secs = sum(_num(t.get("sidecar_judge_seconds")) for t in bucket.tasks)
        sj_usd = sum(_num(t.get("sidecar_judge_cost_usd")) for t in bucket.tasks)
        sj_fires = _int(audit.get("sidecar_judge_fires", 0))
    tables = {
        "labeler_v2_coverage": {
            "total_tasks": total_tasks,
            "labelled_tasks": labelled,
            "labelled_rate": _rate(labelled, total_tasks),
            "v2_labelled_tasks": v2_labelled,
            "v2_coverage_rate": (
                _rate(v2_labelled, total_tasks) if v2_labelled is not None else None
            ),
            "question_version_coverage_rate": (
                _rate(_int(qv_tasks), total_tasks) if qv_tasks is not None else None
            ),
            "friction_target_coverage_rate": (
                _rate(_int(ft_tasks), total_tasks) if ft_tasks is not None else None
            ),
        },
        "attribution_integrity": {
            "unattributed_tasks": unattr,
            "unattributed_rate": _rate(unattr, total_tasks),
            "host_name_fill_rate": audit.get("host_name_fill_rate"),
        },
        "sidecar_judges": {
            "calls": sj_calls,
            "total_seconds": round(sj_secs, 2),
            "total_cost_usd": round(sj_usd, 4),
            "fire_count": sj_fires,
            "fire_rate": _rate(sj_fires, sj_calls),
        },
    }
    caveats: list[dict[str, Any]] = []
    if v2_labelled is None and total_tasks > 0:
        caveats.append(
            _caveat(
                "missing_classifier_provenance",
                "Classifier version provenance was unavailable; v2 labeler coverage is unknown.",
            )
        )
    flagged = [
        {
            "judge_name": jev_actions.sanitize_text(str(j.get("judge_name", "unknown"))),
            "calls": _int(j.get("calls", 1)),
            "cost_usd": round(_num(j.get("cost_usd")), 4),
            "fire_count": _int(j.get("fire_count", 1 if _bool(j.get("fired")) else 0)),
        }
        for j in judges
        if _int(j.get("calls", 1)) > 0
        and _int(j.get("fire_count", 1 if _bool(j.get("fired")) else 0)) == 0
    ][:MAX_FLAGGED_EXAMPLES]
    return tables, flagged, caveats


type _ThemeBuilderFn = Callable[
    [BucketData], tuple[dict[str, Any], list[dict[str, Any]], list[dict[str, Any]]]
]

_THEME_BUILDERS: Final[dict[str, _ThemeBuilderFn]] = {
    "TH-01": _build_th01,
    "TH-02": _build_th02,
    "TH-03": _build_th03,
    "TH-04": _build_th04,
    "TH-05": _build_th05,
    "TH-06": _build_th06,
    "TH-07": _build_th07,
    "TH-08": _build_th08,
    "TH-09": _build_th09,
    "TH-10": _build_th10,
    "TH-11": _build_th11,
    "TH-12": _build_th12,
}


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
    tables, flagged, theme_caveats = _THEME_BUILDERS[theme_id](bucket)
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
