"""Shared models and pure helpers for deterministic Stage 2 theme builders."""

from __future__ import annotations

import math
import statistics
from collections.abc import Mapping, Sequence
from dataclasses import dataclass, field
from datetime import UTC, datetime
from typing import Any, Final

from agent_introspection.diagnosis import jev_actions
from agent_introspection.diagnosis._sql import ENV_FAILURE_CATEGORIES as ENV_FAILURE_CATEGORIES
from agent_introspection.foundation import egress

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

_NON_ASSISTANT_FRICTION_TARGETS: Final[frozenset[str]] = frozenset({
    "environment_or_tooling",
    "external_or_user",
})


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
    fault_observation_cutoff: str | None = None
    fault_telemetry_available: bool = True
    hook_events: Sequence[Mapping[str, Any]] = ()
    hook_executions: Sequence[Mapping[str, Any]] = ()
    instruction_loads: Sequence[Mapping[str, Any]] = ()
    error_clusters: Sequence[Mapping[str, Any]] = ()
    drift_status: Mapping[str, Any] = field(default_factory=dict)
    sidecar_judges: Sequence[Mapping[str, Any]] = ()
    safety_events: Sequence[Mapping[str, Any]] = ()
    safety_daily_rows: Sequence[Mapping[str, Any]] = ()
    safety_telemetry_available: bool = True
    safety_daily_available: bool = True
    safety_caveats: Sequence[Mapping[str, Any]] = ()
    safety_daily_caveats: Sequence[Mapping[str, Any]] = ()
    telemetry_audit: Mapping[str, Any] = field(default_factory=dict)
    daily_series: Mapping[str, Sequence[Mapping[str, Any]]] = field(default_factory=dict)
    rollup_rows: Sequence[Mapping[str, Any]] = ()
    jev_slices: Mapping[str, Sequence[Mapping[str, Any]]] = field(default_factory=dict)
    jev_candidates: Mapping[str, Sequence[Mapping[str, Any]]] = field(default_factory=dict)
    extra_caveats: Sequence[str | Mapping[str, Any]] = ()


def sanitize_text(value: str) -> str:
    return jev_actions.sanitize_text(value)


def _opt_num(value: Any) -> float | None:
    if isinstance(value, bool) or value is None:
        return None
    try:
        parsed = float(value)
    except (TypeError, ValueError):
        return None
    return parsed if math.isfinite(parsed) else None


def _num(value: Any, default: float = 0.0) -> float:
    parsed = _opt_num(value)
    return default if parsed is None else parsed


def _int(value: Any, default: int = 0) -> int:
    if isinstance(value, bool):
        return int(value)
    return round(_num(value, float(default)))


def _opt_int(value: Any) -> int | None:
    if value is None or isinstance(value, bool):
        return None
    parsed = _opt_num(value)
    return round(parsed) if parsed is not None else None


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


def _correction_rate(rows: Sequence[Mapping[str, Any]]) -> float | None:
    known = [r for r in rows if r.get("corrected_next") is not None]
    return _rate(sum(1 for r in known if _bool(r.get("corrected_next"))), len(known))


def _correction_kind_rate(rows: Sequence[Mapping[str, Any]], kind: str) -> float | None:
    known = [r for r in rows if r.get("corrected_next") is not None]
    return _rate(
        sum(1 for r in known if str(r.get("correction_kind_next", "")) == kind), len(known)
    )


def _call_weight(call: Mapping[str, Any]) -> int:
    return _int(call.get("calls"), 1)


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


def sanitize_value(value: Any, *, _key: str | None = None) -> Any:
    if isinstance(value, str):
        if _key is not None and _key in egress.SAFE_EXACT_KEYS:
            cleaned, _ = egress.sanitize_field_value(_key, value, include_emails=True)
            return cleaned
        return jev_actions.sanitize_text(value)
    if isinstance(value, Mapping):
        return {
            str(k): sanitize_value(v, _key=str(k))
            for k, v in value.items()
            if str(k).lower() not in _FORBIDDEN_RAW_KEYS
        }
    if isinstance(value, list | tuple):
        return [sanitize_value(item, _key=_key) for item in value]
    return value


def caveat(code: str, message: str, severity: str = "info") -> dict[str, str]:
    return {"code": code, "severity": severity, "message": jev_actions.sanitize_text(message)}


def is_non_code_bucket(bucket: BucketData) -> bool:
    return bucket.tier.upper() == "C" or bucket.bucket_class not in _CODE_ELIGIBLE_CLASSES


def is_delegating_task(task: Mapping[str, Any]) -> bool:
    return _int(task.get("delegations")) > 0 or _bool(task.get("has_delegation"))


def subagent_spend_usd(task: Mapping[str, Any]) -> float:
    if _bool(task.get("is_subagent")):
        return max(0.0, _num(task.get("cost_usd")))
    return max(0.0, _num(task.get("subagent_cost_usd")))


def is_assistant_correction(task: Mapping[str, Any]) -> bool:
    return _bool(task.get("corrected_next")) and (
        str(task.get("friction_target_next") or "") not in _NON_ASSISTANT_FRICTION_TARGETS
    )


def parse_iso_utc(value: Any) -> float | None:
    if not isinstance(value, str):
        return None
    text = value.strip()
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


def resolve_fault_cutoff(bucket: BucketData) -> str | None:
    for candidate in (
        bucket.fault_observation_cutoff,
        bucket.windows.get("fault_observation_cutoff"),
        bucket.windows.get("observation_cutoff"),
    ):
        if isinstance(candidate, str) and candidate.strip():
            return candidate.strip()
    return None


def fault_window_complete(
    row: Mapping[str, Any],
    cutoff_epoch: float | None,
    *,
    window_days: int,
) -> bool:
    explicit_key = f"window_{window_days}d_complete"
    if row.get(explicit_key) is not None:
        return _bool(row.get(explicit_key))
    effective_cutoff = cutoff_epoch
    if effective_cutoff is None:
        effective_cutoff = parse_iso_utc(row.get("observation_cutoff"))
    if effective_cutoff is None:
        return True
    commit_epoch = parse_iso_utc(row.get("commit_ts") or row.get("ts") or row.get("date"))
    if commit_epoch is None:
        return True
    return commit_epoch + window_days * 86_400 <= effective_cutoff


def split_telemetry_coverage(
    bucket: BucketData,
) -> tuple[list[Mapping[str, Any]], list[Mapping[str, Any]]]:
    measured: list[Mapping[str, Any]] = []
    uncovered: list[Mapping[str, Any]] = []
    for row in bucket.fault_linkages:
        unmeasured = bucket.fault_telemetry_available and row.get("telemetry_covered") is False
        (uncovered if unmeasured else measured).append(row)
    return measured, uncovered


def _count_commits(rows: Sequence[Mapping[str, Any]]) -> int:
    shas = {str(r.get("commit_sha") or "").strip() for r in rows}
    shas.discard("")
    return len(shas) if shas else len(rows)


def env_failure_calls(task: Mapping[str, Any]) -> int:
    return _int(task.get("env_failure_calls"))
