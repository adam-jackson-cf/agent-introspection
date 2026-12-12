"""Deterministic per-theme table builders (TH-01..TH-12) and shared helpers."""

from __future__ import annotations

import statistics
from collections import Counter, defaultdict
from collections.abc import Callable, Mapping
from typing import Any, Final

from agent_introspection.diagnosis import jev_actions, theme_builders_ops, theme_builders_rollup
from agent_introspection.diagnosis.theme_builders_core import (
    ENV_FAILURE_CATEGORIES as ENV_FAILURE_CATEGORIES,
    MAX_FLAGGED_EXAMPLES as MAX_FLAGGED_EXAMPLES,
    BucketData as BucketData,
    _bool as _bool,
    _call_weight as _call_weight,
    _correction_kind_rate as _correction_kind_rate,
    _correction_rate as _correction_rate,
    _count_commits as _count_commits,
    _int as _int,
    _median as _median,
    _num as _num,
    _opt_int as _opt_int,
    _opt_num as _opt_num,
    _percentile as _percentile,
    _rate as _rate,
    caveat as caveat,
    env_failure_calls as env_failure_calls,
    fault_window_complete as fault_window_complete,
    gini_coefficient as gini_coefficient,
    is_assistant_correction as is_assistant_correction,
    is_delegating_task as is_delegating_task,
    is_non_code_bucket as is_non_code_bucket,
    parse_iso_utc as parse_iso_utc,
    resolve_fault_cutoff as resolve_fault_cutoff,
    sanitize_text as sanitize_text,
    sanitize_value as sanitize_value,
    split_telemetry_coverage as split_telemetry_coverage,
    subagent_spend_usd as subagent_spend_usd,
)


def _build_th01(
    bucket: BucketData,
) -> tuple[dict[str, Any], list[dict[str, Any]], list[dict[str, Any]]]:
    root_tasks = [t for t in bucket.tasks if not _bool(t.get("is_subagent"))]
    edited_tasks = [t for t in root_tasks if _bool(t.get("edited_source_code"))]
    depth_tasks = edited_tasks if edited_tasks else root_tasks
    by_depth: dict[str, list[Mapping[str, Any]]] = defaultdict(list)
    for task in depth_tasks:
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
    flakes = sum(_int(t.get("zero_edit_verify_flakes")) for t in root_tasks)
    abandoned = sum(_int(t.get("abandoned_red_verify")) for t in root_tasks)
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
            "total_tasks": len(root_tasks),
            "edited_source_tasks": len(edited_tasks),
            "verified_tasks": sum(
                1 for t in edited_tasks if _bool(t.get("verified_after_last_edit"))
            ),
            "verified_edit_rate": _rate(
                sum(1 for t in edited_tasks if _bool(t.get("verified_after_last_edit"))),
                len(edited_tasks),
            ),
            "zero_edit_verify_flakes": flakes,
            "abandoned_red_verify_count": abandoned,
            "abandoned_red_verify_rate": _rate(abandoned, len(root_tasks)),
            "gate_bypasses": sum(_int(t.get("gate_bypasses")) for t in root_tasks),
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
        for t in root_tasks
        if _bool(t.get("abandoned_red_verify")) or _int(t.get("zero_edit_verify_flakes")) > 0
    ][:MAX_FLAGGED_EXAMPLES]
    return tables, flagged, caveats


def _th02_instruction_loads_table(
    bucket: BucketData,
    root_tasks: list[Mapping[str, Any]],
) -> dict[str, Any]:
    by_kind: dict[str, dict[str, int]] = defaultdict(lambda: {"loads": 0, "context_chars": 0})
    top_targets: list[dict[str, Any]] = []
    for row in bucket.instruction_loads:
        kind = str(row.get("load_kind") or "unknown")
        loads = _int(row.get("loads"), 1)
        chars = _int(row.get("context_chars"))
        by_kind[kind]["loads"] += loads
        by_kind[kind]["context_chars"] += chars
        top_targets.append({
            "load_kind": kind,
            "target_name": sanitize_text(str(row.get("target_name") or "")),
            "loads": loads,
            "context_chars": chars,
        })
    top_targets.sort(key=lambda r: (-r["loads"], r["target_name"]))
    return {
        "instruction_load_calls": sum(_int(t.get("instruction_load_calls")) for t in root_tasks),
        "loads_by_kind": [
            {"load_kind": k, "loads": v["loads"], "context_chars": v["context_chars"]}
            for k, v in sorted(by_kind.items(), key=lambda kv: (-kv[1]["loads"], kv[0]))
        ],
        "top_targets": top_targets[:15],
    }


def _build_th02(
    bucket: BucketData,
) -> tuple[dict[str, Any], list[dict[str, Any]], list[dict[str, Any]]]:
    root_tasks = [t for t in bucket.tasks if not _bool(t.get("is_subagent"))]
    base = bucket.ae18_baseline
    compact = [t for t in root_tasks if _int(t.get("compaction_count")) > 0]
    non_compact = [t for t in root_tasks if _int(t.get("compaction_count")) == 0]
    evaluated = [t for t in root_tasks if t.get("corrected_next") is not None]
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
        "instruction_loads": _th02_instruction_loads_table(bucket, root_tasks),
    }
    flagged = [
        {
            "task_id": str(t.get("task_id", "")),
            "correction_kind_next": str(t.get("correction_kind_next", "")),
            "compaction_count": _int(t.get("compaction_count")),
        }
        for t in root_tasks
        if str(t.get("correction_kind_next", "")) in {"ignored_instruction", "missed_context"}
    ][:MAX_FLAGGED_EXAMPLES]
    return tables, flagged, caveats


def _task_explicit_calls(task: Mapping[str, Any]) -> int:
    if task.get("explicit_outcome_calls") is not None:
        explicit = max(0, _int(task.get("explicit_outcome_calls")))
        if explicit > 0 or _int(task.get("policy_blocked_calls")) > 0:
            return explicit
    return max(0, _int(task.get("tool_calls")))


def _build_th03(
    bucket: BucketData,
) -> tuple[dict[str, Any], list[dict[str, Any]], list[dict[str, Any]]]:
    root_tasks = [t for t in bucket.tasks if not _bool(t.get("is_subagent"))]
    err_counts: Counter[str] = Counter()
    if bucket.tool_calls:
        for call in bucket.tool_calls:
            if str(call.get("outcome", "")) == "failed":
                err_counts[str(call.get("error_category") or "other_error")] += _call_weight(call)
    else:
        for task in root_tasks:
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
        for t in root_tasks
        if _num(t.get("failure_recovery_seconds")) > 0
    ]
    rec_toks = [
        _num(t.get("failure_recovery_tokens"))
        for t in root_tasks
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
    total_calls = sum(_int(t.get("tool_calls")) for t in root_tasks)
    explicit_calls = sum(_task_explicit_calls(t) for t in root_tasks)
    failed_calls = sum(_int(t.get("failed_tool_calls")) for t in root_tasks)
    tables = {
        "error_category_pareto": pareto,
        "unknown_outcome_calls": sum(
            _call_weight(call)
            for call in bucket.tool_calls
            if str(call.get("outcome", "")) == "unknown"
        ),
        "retry_and_burst_metrics": {
            "total_tool_calls": total_calls,
            "explicit_outcome_calls": explicit_calls,
            "failed_tool_calls": failed_calls,
            "tool_failure_rate": _rate(failed_calls, explicit_calls),
            "mcp_errors": sum(_int(t.get("mcp_errors")) for t in root_tasks),
            "edit_mismatch_errors": sum(_int(t.get("edit_mismatch_errors")) for t in root_tasks),
            "repeat_task_rate": _rate(
                sum(1 for t in root_tasks if _bool(t.get("has_repeat"))), len(root_tasks)
            ),
            "loop_task_rate": _rate(
                sum(1 for t in root_tasks if _bool(t.get("has_loop"))), len(root_tasks)
            ),
            "error_burst_count": sum(_int(t.get("error_burst_count")) for t in root_tasks),
            "error_burst_task_rate": _rate(
                sum(1 for t in root_tasks if _bool(t.get("has_error_burst"))), len(root_tasks)
            ),
            "duplicate_exact_rereads": sum(
                _int(t.get("duplicate_exact_rereads")) for t in root_tasks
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
            (t for t in root_tasks if _bool(t.get("has_error_burst")) or _bool(t.get("has_loop"))),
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
                sum(
                    max(0, _int(r.get("explicit_outcome_calls")))
                    if r.get("explicit_outcome_calls") is not None
                    else max(0, _int(r.get("tool_calls")))
                    for r in rows
                ),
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


_CACHE_WRITE_UNEMITTED_HARNESSES: Final[frozenset[str]] = frozenset({
    "antigravity-cli",
    "codex-app-server",
    "codex_cli_rs",
    "codex_exec",
})


def _th05_harness_cache_row(harness: str, rows: list[Mapping[str, Any]]) -> dict[str, Any]:
    in_tok = sum(_int(r.get("input_tokens")) for r in rows)
    cached_tok = sum(_int(r.get("cached_input")) for r in rows)
    write_tok = sum(_int(r.get("cache_creation_input")) for r in rows)
    write_obs = sum(
        1
        for r in rows
        if _int(r.get("cache_creation_input")) > 0 or _bool(r.get("cache_write_observed"))
    )
    return {
        "harness": harness,
        "tasks": len(rows),
        "input_tokens": in_tok,
        "cached_input": cached_tok,
        "uncached_input": max(0, in_tok - cached_tok),
        "cache_hit_rate": _rate(cached_tok, in_tok),
        "cache_creation_input": write_tok,
        "cache_write_observed_tasks": write_obs,
        "cache_creation_5m_tokens": round(
            sum(_num(r.get("cache_creation_5m_tokens")) for r in rows), 2
        ),
        "cache_creation_1h_tokens": round(
            sum(_num(r.get("cache_creation_1h_tokens")) for r in rows), 2
        ),
        "cache_cliff_rate": _rate(sum(1 for r in rows if _bool(r.get("cache_cliff"))), len(rows)),
    }


def _th05_cache_caveats(by_harness: Mapping[str, Any]) -> list[dict[str, Any]]:
    caveats: list[dict[str, Any]] = []
    unemitted = sorted(h for h in by_harness if h in _CACHE_WRITE_UNEMITTED_HARNESSES)
    if unemitted:
        caveats.append(
            caveat(
                "cache_write_unmeasured_harnesses",
                f"Cache-creation token counts are not emitted by {', '.join(unemitted)}; "
                "zeros for those harnesses indicate unmeasured writes rather than zero writes.",
            )
        )
    if "oh-my-pi" in by_harness:
        caveats.append(
            caveat(
                "cache_ttl_unsplit_omp",
                "oh-my-pi reports aggregate cache_creation_input without a 5m/1h TTL split.",
            )
        )
    return caveats


def _build_th05(
    bucket: BucketData,
) -> tuple[dict[str, Any], list[dict[str, Any]], list[dict[str, Any]]]:
    root_tasks = [t for t in bucket.tasks if not _bool(t.get("is_subagent"))]
    in_tok = sum(_int(t.get("input_tokens")) for t in bucket.tasks)
    cached_tok = sum(_int(t.get("cached_input")) for t in bucket.tasks)
    write_tok = sum(_int(t.get("cache_creation_input")) for t in bucket.tasks)
    write_obs = sum(
        1
        for t in root_tasks
        if _int(t.get("cache_creation_input")) > 0 or _bool(t.get("cache_write_observed"))
    )
    tok_5m = sum(_num(t.get("cache_creation_5m_tokens")) for t in root_tasks)
    tok_1h = sum(_num(t.get("cache_creation_1h_tokens")) for t in root_tasks)
    ttl_total = tok_5m + tok_1h
    cliffs = sum(1 for t in root_tasks if _bool(t.get("cache_cliff")))
    min_rates = [
        _num(t.get("min_cache_rate")) for t in root_tasks if t.get("min_cache_rate") is not None
    ]
    peaks = [
        _num(t.get("peak_input_tokens"))
        for t in root_tasks
        if t.get("peak_input_tokens") is not None
    ]
    by_harness: dict[str, list[Mapping[str, Any]]] = defaultdict(list)
    for task in root_tasks:
        by_harness[str(task.get("harness") or "unknown")].append(task)
    harness_ttl = [_th05_harness_cache_row(h, rows) for h, rows in sorted(by_harness.items())]
    tables = {
        "cache_ttl_volume": {
            "input_tokens": in_tok,
            "cached_input": cached_tok,
            "uncached_input": max(0, in_tok - cached_tok),
            "cache_hit_rate": _rate(cached_tok, in_tok),
            "cache_creation_input": write_tok,
            "cache_write_observed_tasks": write_obs,
            "cache_creation_5m_tokens": round(tok_5m, 2),
            "cache_creation_1h_tokens": round(tok_1h, 2),
            "ttl_1h_share": _rate(tok_1h, ttl_total),
            "by_harness": harness_ttl,
        },
        "cache_cliffs": {
            "tasks": len(root_tasks),
            "cache_cliff_count": cliffs,
            "cache_cliff_rate": _rate(cliffs, len(root_tasks)),
            "median_min_cache_rate": _median(min_rates),
            "median_peak_input_tokens": _median(peaks),
        },
        "compaction_counts": {
            "total_compactions": sum(_int(t.get("compaction_count")) for t in root_tasks),
            "inferred_compactions": sum(
                _int(t.get("inferred_compaction_count")) for t in root_tasks
            ),
            "tasks_with_compaction": sum(
                1 for t in root_tasks if _int(t.get("compaction_count")) > 0
            ),
            "duplicate_exact_rereads": sum(
                _int(t.get("duplicate_exact_rereads")) for t in root_tasks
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
        for t in root_tasks
        if _bool(t.get("cache_cliff")) or _int(t.get("compaction_count")) >= 2
    ][:MAX_FLAGGED_EXAMPLES]
    return tables, flagged, _th05_cache_caveats(by_harness)


type ThemeBuilderFn = Callable[
    [BucketData], tuple[dict[str, Any], list[dict[str, Any]], list[dict[str, Any]]]
]


def _with_rollup_fallback(theme_id: str, builder: ThemeBuilderFn) -> ThemeBuilderFn:
    def _wrapped(
        bucket: BucketData,
    ) -> tuple[dict[str, Any], list[dict[str, Any]], list[dict[str, Any]]]:
        tables, flagged, caveats = builder(bucket)
        updated, updated_caveats = theme_builders_rollup.apply_rollup_overlay(
            theme_id, bucket, tables, caveats
        )
        return updated, flagged, updated_caveats

    return _wrapped


_RAW_BUILDERS: Final[dict[str, ThemeBuilderFn]] = {
    "TH-01": _build_th01,
    "TH-02": _build_th02,
    "TH-03": _build_th03,
    "TH-04": _build_th04,
    "TH-05": _build_th05,
    "TH-06": theme_builders_ops._build_th06,
    "TH-07": theme_builders_ops._build_th07,
    "TH-08": theme_builders_ops._build_th08,
    "TH-09": theme_builders_ops._build_th09,
    "TH-10": theme_builders_ops._build_th10,
    "TH-11": theme_builders_ops._build_th11,
    "TH-12": theme_builders_ops._build_th12,
    "TH-13": theme_builders_ops._build_th13,
}

THEME_BUILDERS: Final[dict[str, ThemeBuilderFn]] = {
    theme_id: _with_rollup_fallback(theme_id, builder)
    for theme_id, builder in _RAW_BUILDERS.items()
}
