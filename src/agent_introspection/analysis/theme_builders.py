"""Deterministic per-theme table builders (TH-01..TH-12) and shared helpers."""

from __future__ import annotations

import math
import statistics
from collections import Counter, defaultdict
from collections.abc import Callable, Mapping, Sequence
from dataclasses import dataclass, field
from datetime import UTC, datetime
from typing import Any, Final

from agent_introspection.analysis import jev_actions
from agent_introspection.analysis._sql import ENV_FAILURE_CATEGORIES as ENV_FAILURE_CATEGORIES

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
    error_clusters: Sequence[Mapping[str, Any]] = ()
    drift_status: Mapping[str, Any] = field(default_factory=dict)
    sidecar_judges: Sequence[Mapping[str, Any]] = ()
    telemetry_audit: Mapping[str, Any] = field(default_factory=dict)
    daily_series: Mapping[str, Sequence[Mapping[str, Any]]] = field(default_factory=dict)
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


def sanitize_value(value: Any) -> Any:
    if isinstance(value, str):
        return jev_actions.sanitize_text(value)
    if isinstance(value, Mapping):
        return {
            str(k): sanitize_value(v)
            for k, v in value.items()
            if str(k).lower() not in _FORBIDDEN_RAW_KEYS
        }
    if isinstance(value, list | tuple):
        return [sanitize_value(item) for item in value]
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


_NON_ASSISTANT_FRICTION_TARGETS: Final[frozenset[str]] = frozenset({
    "environment_or_tooling",
    "external_or_user",
})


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


def _count_commits(rows: Sequence[Mapping[str, Any]]) -> int:
    shas = {str(r.get("commit_sha") or "").strip() for r in rows}
    shas.discard("")
    return len(shas) if shas else len(rows)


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
            "correction_rate": _correction_rate(rows),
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
    if not test_ast and not is_non_code_bucket(bucket):
        caveats.append(
            caveat("missing_ae15_test_ast", "No AE-15 test-file AST snapshots supplied.")
        )
    zero_assertion_total = sum(
        _int(s["zero_assertion_tests"])
        if s.get("zero_assertion_tests") is not None
        else (1 if _int(s.get("assertion_count", 1)) == 0 else 0)
        for s in test_ast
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
            "zero_assertion_tests": zero_assertion_total,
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
    evaluated = [t for t in bucket.tasks if t.get("corrected_next") is not None]
    ignored_all = sum(
        1 for t in evaluated if str(t.get("correction_kind_next", "")) == "ignored_instruction"
    )
    missed_all = sum(
        1 for t in evaluated if str(t.get("correction_kind_next", "")) == "missed_context"
    )
    denom = len(evaluated)
    caveats: list[dict[str, Any]] = []
    if not base:
        caveats.append(
            caveat("missing_ae18_baseline", "AE-18 governance baseline snapshot not supplied.")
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
            "compacted_ignored_instruction_rate": _correction_kind_rate(
                compact, "ignored_instruction"
            ),
            "non_compacted_ignored_instruction_rate": _correction_kind_rate(
                non_compact, "ignored_instruction"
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
            if str(call.get("outcome", "")) == "failed":
                err_counts[str(call.get("error_category") or "other_error")] += _call_weight(call)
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
            "count": _int(c.get("count", c.get("total_count"))),
            "representative": jev_actions.sanitize_text(
                str(c.get("representative") or c.get("exemplar") or c.get("normalized_pattern", ""))
            ),
        }
        for c in sorted(
            bucket.error_clusters,
            key=lambda x: -_int(x.get("count", x.get("total_count"))),
        )[:10]
    ]
    tables = {
        "error_category_pareto": pareto,
        "unknown_outcome_calls": sum(
            _call_weight(call)
            for call in bucket.tool_calls
            if str(call.get("outcome", "")) == "unknown"
        ),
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
            "correction_rate": _correction_rate(rows),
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
        caveats.append(caveat("missing_drift_status", "PCA Q + MEWMA drift summary not supplied."))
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
        "drift_status": sanitize_value(dict(bucket.drift_status))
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
    roots = [t for t in bucket.tasks if not _bool(t.get("is_subagent"))]
    delegated = [t for t in roots if is_delegating_task(t)]
    single = [t for t in roots if not is_delegating_task(t)]
    total_usd = sum(_num(t.get("cost_usd")) for t in bucket.tasks)
    sub_usd = sum(subagent_spend_usd(t) for t in bucket.tasks)
    ping_pong = sum(_int(t.get("edit_ping_pong_count")) for t in bucket.tasks)
    tables = {
        "delegation_rates": {
            "total_tasks": len(roots),
            "delegated_tasks": len(delegated),
            "delegation_rate": _rate(len(delegated), len(roots)),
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
            "file_collisions": None,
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
            "subagent_cost_usd": round(subagent_spend_usd(t), 4),
            "edit_ping_pong_count": _int(t.get("edit_ping_pong_count")),
        }
        for t in bucket.tasks
        if (not _bool(t.get("is_subagent")) and is_delegating_task(t) and _bool(t.get("errored")))
        or _bool(t.get("has_edit_ping_pong"))
    ][:MAX_FLAGGED_EXAMPLES]
    caveats = [
        caveat(
            "file_collisions_unavailable",
            "Concurrent-agent file collision telemetry is not collected; collisions are unknown.",
        )
    ]
    return tables, flagged, caveats


def _build_th07(
    bucket: BucketData,
) -> tuple[dict[str, Any], list[dict[str, Any]], list[dict[str, Any]]]:
    handoff_counts: Counter[str] = Counter()
    spec_counts: Counter[str] = Counter()
    rework_counts: Counter[str] = Counter()
    target_counts: Counter[str] = Counter()
    proactive_scores: list[float] = []
    for task in bucket.tasks:
        if hi := str(task.get("handoff_intent_next") or ""):
            handoff_counts[hi] += 1
        if task.get("prompt_specificity") is not None and _bool(task.get("labelled", True)):
            spec_counts[str(_int(task.get("prompt_specificity")))] += 1
        if task.get("corrected_next") is not None and task.get("rework_severity_next") is not None:
            rework_counts[str(_int(task.get("rework_severity_next")))] += 1
        if ft := str(task.get("friction_target_next") or ""):
            target_counts[ft] += 1
        pg = task.get("proactive_gap_next")
        if pg is not None:
            proactive_scores.append(_num(pg))
    assistant_cnt = target_counts["assistant"]
    env_cnt = target_counts["environment_or_tooling"]
    attributed_friction = assistant_cnt + env_cnt + target_counts["external_or_user"]
    correction_known = [t for t in bucket.tasks if t.get("corrected_next") is not None]
    corrected = sum(1 for t in correction_known if _bool(t.get("corrected_next")))
    tables = {
        "v2_label_rates": {
            "total_tasks": len(bucket.tasks),
            "correction_labelled_tasks": len(correction_known),
            "correction_count": corrected,
            "correction_rate": _rate(corrected, len(correction_known)),
            "proactive_gap_labelled_tasks": len(proactive_scores),
            "proactive_gap_flagged_rate": _rate(
                sum(1 for s in proactive_scores if s >= 0.5), len(proactive_scores)
            ),
            "proactive_gap_mean": round(statistics.fmean(proactive_scores), 4)
            if proactive_scores
            else None,
            "handoff_intent_labelled_tasks": sum(handoff_counts.values()),
            "handoff_intent_distribution": dict(sorted(handoff_counts.items())),
            "prompt_specificity_distribution": dict(sorted(spec_counts.items())),
            "rework_severity_labelled_tasks": sum(rework_counts.values()),
            "rework_severity_distribution": dict(sorted(rework_counts.items())),
        },
        "friction_target_split": {
            "labelled_tasks": sum(target_counts.values()),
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
            "friction_target": str(t.get("friction_target_next") or ""),
            "correction_kind_next": str(t.get("correction_kind_next", "")),
            "rework_severity_next": _int(t.get("rework_severity_next")),
        }
        for t in bucket.tasks
        if is_assistant_correction(t)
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


def _th08_telemetry_caveats(
    bucket: BucketData,
    uncovered: Sequence[Mapping[str, Any]],
) -> list[dict[str, str]]:
    caveats: list[dict[str, str]] = []
    if uncovered:
        caveats.append(
            caveat(
                "ae16_outside_telemetry_coverage",
                (
                    f"Excluded {_count_commits(uncovered)} commit(s) ({len(uncovered)} entities) "
                    "whose follow-up windows predate retained failure telemetry; their fault "
                    "counts are unmeasured."
                ),
                severity="warning",
            )
        )
    if bucket.fault_linkages and not bucket.fault_telemetry_available:
        caveats.append(
            caveat(
                "ae16_telemetry_unavailable",
                "Failure telemetry was unavailable when fault linkage was extracted; fault "
                "counts include only Git-derived reverts and fixups, so fault rates are withheld.",
                severity="warning",
            )
        )
    return caveats


def split_telemetry_coverage(
    bucket: BucketData,
) -> tuple[list[Mapping[str, Any]], list[Mapping[str, Any]]]:
    measured: list[Mapping[str, Any]] = []
    uncovered: list[Mapping[str, Any]] = []
    for row in bucket.fault_linkages:
        unmeasured = bucket.fault_telemetry_available and row.get("telemetry_covered") is False
        (uncovered if unmeasured else measured).append(row)
    return measured, uncovered


def _summarize_th08_faults(
    bucket: BucketData,
) -> tuple[dict[str, Any], list[dict[str, Any]]]:
    faults = bucket.fault_linkages
    measured, uncovered = split_telemetry_coverage(bucket)
    cutoff_iso = resolve_fault_cutoff(bucket)
    cutoff_epoch = parse_iso_utc(cutoff_iso) if cutoff_iso else None
    eligible_7d = [r for r in measured if fault_window_complete(r, cutoff_epoch, window_days=7)]
    excluded_7d_rows = [
        r for r in measured if not fault_window_complete(r, cutoff_epoch, window_days=7)
    ]
    eligible_30d = [r for r in measured if fault_window_complete(r, cutoff_epoch, window_days=30)]
    excluded_30d_rows = [
        r for r in measured if not fault_window_complete(r, cutoff_epoch, window_days=30)
    ]
    f7 = sum(1 for r in eligible_7d if _bool(r.get("fault_7d")))
    f30 = sum(1 for r in eligible_30d if _bool(r.get("fault_30d")))
    ratchets = sum(1 for r in faults if _bool(r.get("monotonic_complexity_ratchet")))
    excl_7d_commits = _count_commits(excluded_7d_rows)
    excl_30d_commits = _count_commits(excluded_30d_rows)
    caveats: list[dict[str, Any]] = []
    if not faults and not is_non_code_bucket(bucket):
        caveats.append(
            caveat("missing_ae16_faults", "No AE-16 longitudinal fault linkages supplied.")
        )
    if excluded_7d_rows or excluded_30d_rows:
        caveats.append(
            caveat(
                "ae16_incomplete_windows",
                (
                    f"Excluded commits with incomplete follow-up windows at observation_cutoff="
                    f"{cutoff_iso or 'row-level cutoff'}: {excl_7d_commits} commit(s) "
                    f"({len(excluded_7d_rows)} "
                    f"entities) excluded from 7d window, {excl_30d_commits} commit(s) "
                    f"({len(excluded_30d_rows)} entities) excluded from 30d window."
                ),
                severity="warning",
            )
        )
    caveats.extend(_th08_telemetry_caveats(bucket, uncovered))
    return {
        "linked_entities": len(faults),
        "observation_cutoff": cutoff_iso,
        "telemetry_uncovered_entities": len(uncovered),
        "eligible_7d_entities": len(eligible_7d),
        "excluded_7d_entities": len(excluded_7d_rows),
        "excluded_7d_commits": excl_7d_commits,
        "fault_evidence": "telemetry_and_git" if bucket.fault_telemetry_available else "git_only",
        "fault_7d_count": f7,
        "fault_7d_rate": (
            _rate(f7, len(eligible_7d)) if bucket.fault_telemetry_available else None
        ),
        "eligible_30d_entities": len(eligible_30d),
        "excluded_30d_entities": len(excluded_30d_rows),
        "excluded_30d_commits": excl_30d_commits,
        "fault_30d_count": f30,
        "fault_30d_rate": (
            _rate(f30, len(eligible_30d)) if bucket.fault_telemetry_available else None
        ),
        "monotonic_complexity_ratchet_count": ratchets,
        "monotonic_complexity_ratchet_rate": _rate(ratchets, len(faults)),
    }, caveats


def _build_th08(
    bucket: BucketData,
) -> tuple[dict[str, Any], list[dict[str, Any]], list[dict[str, Any]]]:
    prod_ast = [s for s in bucket.ast_snapshots if not _bool(s.get("is_test_file"))]
    by_lang: dict[str, list[Mapping[str, Any]]] = defaultdict(list)
    comments: Counter[str] = Counter()
    for snap in prod_ast:
        if not _bool(snap.get("comment_only")):
            by_lang[str(snap.get("language") or "unknown")].append(snap)
        sub = snap.get("comment_subtypes")
        if isinstance(sub, Mapping):
            for k, v in sub.items():
                comments[str(k)] += _int(v)
    fault_summary, fault_caveats = _summarize_th08_faults(bucket)
    caveats: list[dict[str, Any]] = []
    if not prod_ast and not is_non_code_bucket(bucket):
        caveats.append(caveat("missing_ae15_ast", "No AE-15 production AST snapshots supplied."))
    caveats.extend(fault_caveats)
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
        "fault_linkage_and_ratcheting": fault_summary,
    }
    flagged = [
        {
            "file_path": jev_actions.sanitize_text(str(r.get("file_path", ""))),
            "qualified_name": str(r.get("qualified_name", "")),
            "fault_7d": _bool(r.get("fault_7d")),
            "fault_30d": _bool(r.get("fault_30d")),
            "monotonic_complexity_ratchet": _bool(r.get("monotonic_complexity_ratchet")),
        }
        for r in bucket.fault_linkages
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
    sub_usd = sum(subagent_spend_usd(t) for t in bucket.tasks)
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


def _hook_latency_row(name: str, rows: Sequence[Mapping[str, Any]]) -> dict[str, Any]:
    triggers = sum(1 for r in rows if _bool(r.get("blocked")) or _bool(r.get("triggered")))
    latencies = [val for r in rows if (val := _opt_num(r.get("latency_ms"))) is not None]
    return {
        "hook_source": name,
        "invocations": len(rows),
        "triggers_or_blocks": triggers,
        "block_rate": _rate(triggers, len(rows)),
        "cancelled_count": sum(1 for r in rows if _bool(r.get("cancelled"))),
        "p50_latency_ms": _median(latencies),
        "p95_latency_ms": _percentile(latencies, 95.0),
    }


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
    hook_rows = [_hook_latency_row(name, rows) for name, rows in sorted(by_hook.items())]
    tables = {
        "gate_and_diff_hygiene": {
            "edit_tasks": len(scope_tasks),
            "gate_bypasses": bypasses,
            "gate_bypass_task_rate": _rate(
                sum(1 for t in scope_tasks if _int(t.get("gate_bypasses")) > 0), len(scope_tasks)
            ),
            "post_edit_vcs_diff_rate": _rate(len(with_diff), len(scope_tasks)),
            "with_diff_correction_rate": _correction_rate(with_diff),
            "without_diff_correction_rate": _correction_rate(no_diff),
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


def _normalize_env_category(raw: str) -> str | None:
    return raw if raw in ENV_FAILURE_CATEGORIES else None


def env_failure_calls(task: Mapping[str, Any]) -> int:
    return _int(task.get("env_failure_calls"))


def _build_th11(
    bucket: BucketData,
) -> tuple[dict[str, Any], list[dict[str, Any]], list[dict[str, Any]]]:
    counts: Counter[str] = Counter()
    denom = (
        sum(_call_weight(call) for call in bucket.tool_calls)
        if bucket.tool_calls
        else max(1, sum(_int(t.get("tool_calls")) for t in bucket.tasks))
    )
    if bucket.tool_calls:
        for call in bucket.tool_calls:
            if str(call.get("outcome", "")) == "failed":
                cat = _normalize_env_category(str(call.get("error_category") or ""))
                if cat is not None:
                    counts[cat] += _call_weight(call)
    else:
        for task in bucket.tasks:
            cat = _normalize_env_category(str(task.get("dominant_error_category") or ""))
            if cat is not None:
                counts[cat] += max(1, env_failure_calls(task))
    env_tasks = [t for t in bucket.tasks if env_failure_calls(t) > 0]
    env_friction_labels = sum(
        1
        for t in bucket.tasks
        if str(t.get("friction_target_next") or "") == "environment_or_tooling"
    )
    tables = {
        "env_error_breakdown": [
            {"category": cat, "count": counts[cat], "rate_per_tool_call": _rate(counts[cat], denom)}
            for cat in ENV_FAILURE_CATEGORIES
        ],
        "env_friction_impact": {
            "tasks_with_env_errors": len(env_tasks),
            "env_friction_rate": _rate(len(env_tasks), len(bucket.tasks)),
            "total_env_errors": sum(env_failure_calls(t) for t in bucket.tasks),
            "environment_friction_label_count": env_friction_labels,
            "recovery_seconds_lost": round(
                sum(_num(t.get("failure_recovery_seconds")) for t in env_tasks), 2
            ),
        },
    }
    flagged = [
        {
            "task_id": str(t.get("task_id", "")),
            "env_errors": env_failure_calls(t),
            "dominant_error_category": str(t.get("dominant_error_category", "")),
        }
        for t in sorted(env_tasks, key=lambda x: -env_failure_calls(x))[:MAX_FLAGGED_EXAMPLES]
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


def _opt_int(value: Any) -> int | None:
    if value is None or isinstance(value, bool):
        return None
    parsed = _opt_num(value)
    return round(parsed) if parsed is not None else None


def _attribution_integrity_table(
    audit: Mapping[str, Any], unattr: int, total_tasks: int
) -> dict[str, Any]:
    return {
        "unattributed_tasks": unattr,
        "unattributed_rate": _rate(unattr, total_tasks),
        "host_name_fill_rate": audit.get("host_name_fill_rate"),
        "hook_sessions": _opt_int(audit.get("hook_sessions")),
        "otel_sessions": _opt_int(audit.get("otel_sessions")),
        "hook_otel_matched_sessions": _opt_int(audit.get("hook_otel_matched_sessions")),
        "hook_otel_parity_rate": audit.get("hook_otel_parity_rate"),
        "output_length_null_rate": audit.get("output_length_null_rate"),
        "output_length_truncation_rate": audit.get("output_length_truncation_rate"),
    }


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
        "attribution_integrity": _attribution_integrity_table(audit, unattr, total_tasks),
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
            caveat(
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


type ThemeBuilderFn = Callable[
    [BucketData], tuple[dict[str, Any], list[dict[str, Any]], list[dict[str, Any]]]
]

THEME_BUILDERS: Final[dict[str, ThemeBuilderFn]] = {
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
