"""Historical rollup-backed deterministic table overlays for ranges beyond the snapshot horizon."""

from __future__ import annotations

from collections import defaultdict
from collections.abc import Callable, Mapping, Sequence
from typing import Any

from agent_introspection.diagnosis.theme_builders_core import (
    ENV_FAILURE_CATEGORIES,
    BucketData,
    _bool,
    _int,
    _num,
    _rate,
    caveat,
)


def _rsum_int(rows: Sequence[Mapping[str, Any]], key: str) -> int:
    return sum(max(0, _int(r.get(key))) for r in rows)


def _rsum_float(rows: Sequence[Mapping[str, Any]], key: str) -> float:
    return sum(max(0.0, _num(r.get(key))) for r in rows)


def _rsum_explicit_calls(rows: Sequence[Mapping[str, Any]]) -> int:
    total = 0
    for row in rows:
        explicit = max(0, _int(row.get("explicit_outcome_calls")))
        if explicit > 0 or max(0, _int(row.get("policy_blocked_calls"))) > 0:
            total += explicit
        else:
            total += max(0, _int(row.get("tool_calls")))
    return total


def should_use_rollup_tables(bucket: BucketData) -> bool:
    if not bucket.rollup_rows:
        return False
    rollup_tasks = _rsum_int(bucket.rollup_rows, "tasks")
    if rollup_tasks <= 0:
        return False
    if not bucket.tasks:
        return True
    root_snapshot_tasks = sum(1 for t in bucket.tasks if not _bool(t.get("is_subagent")))
    return rollup_tasks > root_snapshot_tasks


def _overlay_th01(bucket: BucketData, tables: dict[str, Any], *, has_snapshot: bool) -> None:
    rows = bucket.rollup_rows
    tasks = _rsum_int(rows, "tasks")
    abandoned = _rsum_int(rows, "abandoned_red_verify_tasks")
    edited = _rsum_int(rows, "edited_source_tasks")
    verified = _rsum_int(rows, "verified_tasks")
    tables["flakes_and_abandoned"] = {
        "total_tasks": tasks,
        "edited_source_tasks": edited,
        "verified_tasks": verified,
        "verified_edit_rate": _rate(verified, edited),
        "zero_edit_verify_flakes": _rsum_int(rows, "zero_edit_verify_flakes"),
        "abandoned_red_verify_count": abandoned,
        "abandoned_red_verify_rate": _rate(abandoned, tasks),
        "gate_bypasses": _rsum_int(rows, "gate_bypasses"),
    }
    if not has_snapshot:
        tables["verify_depth_offset"] = []


def _overlay_th02(bucket: BucketData, tables: dict[str, Any], *, has_snapshot: bool) -> None:
    rows = bucket.rollup_rows
    denom = _rsum_int(rows, "corrected_next_den")
    ignored = _rsum_int(rows, "ignored_instruction_tasks")
    missed = _rsum_int(rows, "missed_context_tasks")
    tables["instruction_compliance"] = {
        "evaluated_tasks": denom,
        "ignored_instruction_count": ignored,
        "ignored_instruction_rate": _rate(ignored, denom),
        "missed_context_count": missed,
        "missed_context_rate": _rate(missed, denom),
    }
    prev_loads = dict(tables.get("instruction_loads", {}))
    tables["instruction_loads"] = {
        "instruction_load_calls": _rsum_int(rows, "instruction_load_calls"),
        "loads_by_kind": prev_loads.get("loads_by_kind", []) if has_snapshot else [],
        "top_targets": prev_loads.get("top_targets", []) if has_snapshot else [],
    }
    if not has_snapshot:
        tables["post_compaction_drift"] = {
            "compacted_tasks": None,
            "non_compacted_tasks": None,
            "compacted_ignored_instruction_rate": None,
            "non_compacted_ignored_instruction_rate": None,
            "compacted_avg_failed_tools": None,
            "non_compacted_avg_failed_tools": None,
        }


def _overlay_th03(bucket: BucketData, tables: dict[str, Any], *, has_snapshot: bool) -> None:
    rows = bucket.rollup_rows
    tasks = _rsum_int(rows, "tasks")
    tool_calls = _rsum_int(rows, "tool_calls")
    explicit_calls = _rsum_explicit_calls(rows)
    failed_calls = _rsum_int(rows, "failed_tool_calls")
    burst_tasks = _rsum_int(rows, "error_burst_tasks")
    prev_retry = dict(tables.get("retry_and_burst_metrics", {}))
    tables["retry_and_burst_metrics"] = {
        "total_tool_calls": tool_calls,
        "explicit_outcome_calls": explicit_calls,
        "failed_tool_calls": failed_calls,
        "tool_failure_rate": _rate(failed_calls, explicit_calls),
        "mcp_errors": prev_retry.get("mcp_errors") if has_snapshot else None,
        "edit_mismatch_errors": prev_retry.get("edit_mismatch_errors") if has_snapshot else None,
        "repeat_task_rate": prev_retry.get("repeat_task_rate") if has_snapshot else None,
        "loop_task_rate": prev_retry.get("loop_task_rate") if has_snapshot else None,
        "error_burst_count": prev_retry.get("error_burst_count") if has_snapshot else None,
        "error_burst_task_rate": _rate(burst_tasks, tasks),
        "duplicate_exact_rereads": _rsum_int(rows, "duplicate_exact_rereads"),
    }
    prev_rec = dict(tables.get("failure_recovery_cost", {}))
    tables["failure_recovery_cost"] = {
        "tasks_with_recovery_cost": prev_rec.get("tasks_with_recovery_cost")
        if has_snapshot
        else None,
        "total_recovery_seconds": round(_rsum_float(rows, "failure_recovery_seconds"), 2),
        "median_recovery_seconds": prev_rec.get("median_recovery_seconds")
        if has_snapshot
        else None,
        "total_recovery_tokens": round(_rsum_float(rows, "failure_recovery_tokens"), 2),
        "median_recovery_tokens": prev_rec.get("median_recovery_tokens") if has_snapshot else None,
    }
    if not has_snapshot and not bucket.tool_calls:
        tables["unknown_outcome_calls"] = None


def _overlay_th04(bucket: BucketData, tables: dict[str, Any], *, has_snapshot: bool) -> None:
    rows = bucket.rollup_rows
    total_tasks = _rsum_int(rows, "tasks")
    grouped: dict[tuple[str, str, str], list[Mapping[str, Any]]] = defaultdict(list)
    for row in rows:
        key = (
            str(row.get("harness") or "unknown"),
            str(row.get("model") or "unknown"),
            str(row.get("effort") or "default"),
        )
        grouped[key].append(row)
    strata = [
        {
            "harness": h,
            "model": m,
            "effort": e,
            "task_type": "all_rollup",
            "tasks": (n := _rsum_int(grp, "tasks")),
            "errored_rate": _rate(_rsum_int(grp, "errored_tasks"), n),
            "tool_failure_rate": _rate(
                _rsum_int(grp, "failed_tool_calls"), _rsum_explicit_calls(grp)
            ),
            "correction_rate": _rate(
                _rsum_int(grp, "corrected_next_tasks"), _rsum_int(grp, "corrected_next_den")
            ),
            "median_duration_s": None,
            "total_cost_usd": round(_rsum_float(grp, "cost_usd"), 4),
        }
        for (h, m, e), grp in sorted(grouped.items())
    ]
    tables["root_only_filter"] = {
        "root_tasks": total_tasks,
        "excluded_subagent_rows": (
            tables.get("root_only_filter", {}).get("excluded_subagent_rows")
            if has_snapshot
            else None
        ),
    }
    tables["stratum_breakdown"] = strata
    tables["compaction_drops"] = {
        "total_compactions": _rsum_int(rows, "compaction_count"),
        "inferred_compactions": _rsum_int(rows, "inferred_compaction_count"),
        "distribution": (
            tables.get("compaction_drops", {}).get("distribution") if has_snapshot else None
        ),
    }


def _overlay_th05(bucket: BucketData, tables: dict[str, Any], *, has_snapshot: bool) -> None:
    rows = bucket.rollup_rows
    tasks = _rsum_int(rows, "tasks")
    in_tok = _rsum_int(rows, "input_tokens")
    cached_tok = _rsum_int(rows, "cached_input")
    write_tok = _rsum_int(rows, "cache_creation_input")
    write_obs = _rsum_int(rows, "cache_write_observed_tasks")
    tok_5m = _rsum_float(rows, "cache_creation_5m_tokens")
    tok_1h = _rsum_float(rows, "cache_creation_1h_tokens")
    cliffs = _rsum_int(rows, "cache_cliff_tasks")
    by_harness: dict[str, list[Mapping[str, Any]]] = defaultdict(list)
    for row in rows:
        by_harness[str(row.get("harness") or "unknown")].append(row)
    tables["cache_ttl_volume"] = {
        "input_tokens": in_tok,
        "cached_input": cached_tok,
        "uncached_input": max(0, in_tok - cached_tok),
        "cache_hit_rate": _rate(cached_tok, in_tok),
        "cache_creation_input": write_tok,
        "cache_write_observed_tasks": write_obs,
        "cache_creation_5m_tokens": round(tok_5m, 2),
        "cache_creation_1h_tokens": round(tok_1h, 2),
        "ttl_1h_share": _rate(tok_1h, tok_5m + tok_1h),
        "by_harness": [
            {
                "harness": h,
                "tasks": (n := _rsum_int(grp, "tasks")),
                "input_tokens": (hi := _rsum_int(grp, "input_tokens")),
                "cached_input": (hc := _rsum_int(grp, "cached_input")),
                "uncached_input": max(0, hi - hc),
                "cache_hit_rate": _rate(hc, hi),
                "cache_creation_input": _rsum_int(grp, "cache_creation_input"),
                "cache_write_observed_tasks": _rsum_int(grp, "cache_write_observed_tasks"),
                "cache_creation_5m_tokens": round(_rsum_float(grp, "cache_creation_5m_tokens"), 2),
                "cache_creation_1h_tokens": round(_rsum_float(grp, "cache_creation_1h_tokens"), 2),
                "cache_cliff_rate": _rate(_rsum_int(grp, "cache_cliff_tasks"), n),
            }
            for h, grp in sorted(by_harness.items())
        ],
    }
    prev_cliffs = dict(tables.get("cache_cliffs", {}))
    tables["cache_cliffs"] = {
        "tasks": tasks,
        "cache_cliff_count": cliffs,
        "cache_cliff_rate": _rate(cliffs, tasks),
        "median_min_cache_rate": prev_cliffs.get("median_min_cache_rate") if has_snapshot else None,
        "median_peak_input_tokens": prev_cliffs.get("median_peak_input_tokens")
        if has_snapshot
        else None,
    }
    tables["compaction_counts"] = {
        "total_compactions": _rsum_int(rows, "compaction_count"),
        "inferred_compactions": _rsum_int(rows, "inferred_compaction_count"),
        "tasks_with_compaction": (
            tables.get("compaction_counts", {}).get("tasks_with_compaction")
            if has_snapshot
            else None
        ),
        "duplicate_exact_rereads": _rsum_int(rows, "duplicate_exact_rereads"),
    }


def _overlay_th06(bucket: BucketData, tables: dict[str, Any], *, has_snapshot: bool) -> None:
    rows = bucket.rollup_rows
    tasks = _rsum_int(rows, "tasks")
    delegated = _rsum_int(rows, "delegated_tasks")
    del_err = _rsum_int(rows, "delegated_errored_tasks")
    total_err = _rsum_int(rows, "errored_tasks")
    single_tasks = max(0, tasks - delegated)
    single_err = max(0, total_err - del_err)
    total_usd = _rsum_float(rows, "cost_usd")
    sub_usd = _rsum_float(rows, "subagent_cost_usd")
    pp_tasks = _rsum_int(rows, "edit_ping_pong_tasks")
    tables["delegation_rates"] = {
        "total_tasks": tasks,
        "delegated_tasks": delegated,
        "delegation_rate": _rate(delegated, tasks),
        "total_delegations": _rsum_int(rows, "delegations"),
        "delegated_error_rate": _rate(del_err, delegated),
        "single_agent_error_rate": _rate(single_err, single_tasks),
    }
    tables["subagent_usd_share"] = {
        "total_cost_usd": round(total_usd, 4),
        "subagent_cost_usd": round(sub_usd, 4),
        "subagent_cost_share": _rate(sub_usd, total_usd),
    }
    tables["file_collisions_and_ping_pong"] = {
        "file_collisions": None,
        "edit_ping_pong_count": (
            tables.get("file_collisions_and_ping_pong", {}).get("edit_ping_pong_count")
            if has_snapshot
            else None
        ),
        "tasks_with_edit_ping_pong": pp_tasks,
        "edit_ping_pong_rate": _rate(pp_tasks, tasks),
    }


def _overlay_th07(bucket: BucketData, tables: dict[str, Any], *, has_snapshot: bool) -> None:
    rows = bucket.rollup_rows
    tasks = _rsum_int(rows, "tasks")
    corr_den = _rsum_int(rows, "corrected_next_den")
    corr_n = _rsum_int(rows, "corrected_next_tasks")
    v2_fu_den = _rsum_int(rows, "v2_followup_labelled_tasks")
    if v2_fu_den > 0:
        asst_corr_n = _rsum_int(rows, "v2_assistant_correction_next_tasks")
        asst_corr_den = v2_fu_den
    else:
        asst_corr_n = sum(
            max(0, _int(r.get("assistant_correction_next_tasks")))
            if _int(r.get("v2_labelled_tasks")) > 0
            else max(0, _int(r.get("corrected_next_tasks")))
            for r in rows
        )
        asst_corr_den = corr_den
    pg_den = _rsum_int(rows, "proactive_gap_next_den")
    pg_n = _rsum_int(rows, "proactive_gap_next_tasks")
    prev_v2 = dict(tables.get("v2_label_rates", {}))
    tables["v2_label_rates"] = {
        "total_tasks": tasks,
        "correction_labelled_tasks": corr_den,
        "correction_count": corr_n,
        "correction_rate": _rate(corr_n, corr_den),
        "assistant_correction_count": asst_corr_n,
        "assistant_correction_labelled_tasks": asst_corr_den,
        "assistant_correction_rate": _rate(asst_corr_n, asst_corr_den),
        "proactive_gap_labelled_tasks": pg_den,
        "proactive_gap_flagged_rate": _rate(pg_n, pg_den),
        "proactive_gap_mean": prev_v2.get("proactive_gap_mean") if has_snapshot else None,
        "handoff_intent_labelled_tasks": (
            prev_v2.get("handoff_intent_labelled_tasks") if has_snapshot else None
        ),
        "handoff_intent_distribution": (
            prev_v2.get("handoff_intent_distribution", {}) if has_snapshot else {}
        ),
        "prompt_specificity_distribution": (
            prev_v2.get("prompt_specificity_distribution", {}) if has_snapshot else {}
        ),
        "rework_severity_labelled_tasks": (
            prev_v2.get("rework_severity_labelled_tasks") if has_snapshot else None
        ),
        "rework_severity_distribution": (
            prev_v2.get("rework_severity_distribution", {}) if has_snapshot else {}
        ),
    }
    prev_ft = dict(tables.get("friction_target_split", {}))
    tables["friction_target_split"] = {
        "labelled_tasks": prev_ft.get("labelled_tasks") if has_snapshot else None,
        "assistant": _rsum_int(rows, "assistant_friction_next_tasks"),
        "environment_or_tooling": _rsum_int(rows, "env_friction_next_tasks"),
        "external_or_user": prev_ft.get("external_or_user") if has_snapshot else None,
        "none": prev_ft.get("none") if has_snapshot else None,
        "assistant_share_of_friction": (
            prev_ft.get("assistant_share_of_friction") if has_snapshot else None
        ),
        "environment_share_of_friction": (
            prev_ft.get("environment_share_of_friction") if has_snapshot else None
        ),
    }
    int_den = sum(
        obs
        if (obs := max(0, _int(r.get("interrupt_observed_tasks")))) > 0
        else (max(0, _int(r.get("tasks"))) if _int(r.get("interrupted_tasks")) > 0 else 0)
        for r in rows
    )
    steer_den = sum(
        obs
        if (obs := max(0, _int(r.get("steer_observed_tasks")))) > 0
        else (max(0, _int(r.get("tasks"))) if _int(r.get("steered_tasks")) > 0 else 0)
        for r in rows
    )
    tables["interaction_anchors"] = {
        "interrupt_observed_tasks": int_den,
        "interrupted_rate": _rate(_rsum_int(rows, "interrupted_tasks"), int_den),
        "steer_observed_tasks": steer_den,
        "steered_rate": _rate(_rsum_int(rows, "steered_tasks"), steer_den),
        "ended_on_failed_tool_rate": _rate(_rsum_int(rows, "ended_on_failed_tool_tasks"), tasks),
    }


def _overlay_th09_tiers(
    rows: Sequence[Mapping[str, Any]], total_usd: float
) -> list[dict[str, Any]]:
    by_tier: dict[str, list[Mapping[str, Any]]] = defaultdict(list)
    for row in rows:
        raw_tier = str(row.get("service_tier") or "").strip().lower()
        by_tier["standard" if raw_tier in ("", "normal", "default") else raw_tier].append(row)
    return [
        {
            "service_tier": tier,
            "tasks": _rsum_int(grp, "tasks"),
            "total_cost_usd": round((tier_usd := _rsum_float(grp, "cost_usd")), 4),
            "cost_share": _rate(tier_usd, total_usd),
        }
        for tier, grp in sorted(by_tier.items())
    ]


def _overlay_th09(bucket: BucketData, tables: dict[str, Any], *, has_snapshot: bool) -> None:
    rows = bucket.rollup_rows
    tasks = _rsum_int(rows, "tasks")
    total_usd = _rsum_float(rows, "cost_usd")
    sub_usd = _rsum_float(rows, "subagent_cost_usd")
    err_usd = _rsum_float(rows, "errored_cost_usd")
    in_tok = _rsum_int(rows, "input_tokens")
    out_tok = _rsum_int(rows, "output_tokens")
    sub_tok = _rsum_int(rows, "subagent_tokens")
    total_tok = in_tok + out_tok
    err_tok = _rsum_int(rows, "errored_tokens")
    verified_edits = _rsum_int(rows, "verified_tasks")
    prev_spend = dict(tables.get("spend_concentration", {}))
    tables["spend_concentration"] = {
        "tasks": tasks,
        "total_cost_usd": round(total_usd, 4),
        "input_tokens": in_tok,
        "output_tokens": out_tok,
        "cached_input": _rsum_int(rows, "cached_input"),
        "subagent_tokens": sub_tok,
        "root_tokens": max(0, total_tok - sub_tok),
        "total_tokens": total_tok,
        "tokens_per_task": round(total_tok / tasks, 1) if tasks > 0 else None,
        "tokens_per_verified_edit": (
            round(total_tok / verified_edits, 1) if verified_edits > 0 else None
        ),
        "mean_cost_usd": round(total_usd / tasks, 4) if tasks > 0 else None,
        "median_cost_usd": prev_spend.get("median_cost_usd") if has_snapshot else None,
        "p95_cost_usd": prev_spend.get("p95_cost_usd") if has_snapshot else None,
        "gini_coefficient": prev_spend.get("gini_coefficient") if has_snapshot else None,
        "top_10pct_spend_share": prev_spend.get("top_10pct_spend_share") if has_snapshot else None,
        "errored_spend_usd": round(err_usd, 4),
        "errored_spend_share": _rate(err_usd, total_usd),
        "errored_tokens": err_tok,
        "errored_token_share": _rate(err_tok, total_tok),
    }
    tables["subagent_share"] = {
        "subagent_cost_usd": round(sub_usd, 4),
        "root_cost_usd": round(max(0.0, total_usd - sub_usd), 4),
        "subagent_cost_share": _rate(sub_usd, total_usd),
        "subagent_tokens": sub_tok,
        "subagent_token_share": _rate(sub_tok, total_tok),
    }
    tables["service_tier_breakdown"] = _overlay_th09_tiers(rows, total_usd)
    tok_5m = _rsum_float(rows, "cache_creation_5m_tokens")
    tok_1h = _rsum_float(rows, "cache_creation_1h_tokens")
    tables["ttl_spend"] = {
        "cache_creation_5m_tokens": round(tok_5m, 2),
        "cache_creation_1h_tokens": round(tok_1h, 2),
        "ttl_1h_share": _rate(tok_1h, tok_5m + tok_1h),
    }


def _overlay_th10(bucket: BucketData, tables: dict[str, Any], *, has_snapshot: bool) -> None:
    rows = bucket.rollup_rows
    tasks = _rsum_int(rows, "tasks")
    edit_tasks = _rsum_int(rows, "edited_source_tasks") or tasks
    bypass_tasks = _rsum_int(rows, "gate_bypass_tasks")
    prev_gd = dict(tables.get("gate_and_diff_hygiene", {}))
    tables["gate_and_diff_hygiene"] = {
        "total_tasks": tasks,
        "edit_tasks": edit_tasks,
        "gate_bypasses": _rsum_int(rows, "gate_bypasses"),
        "gate_bypass_tasks": bypass_tasks,
        "gate_bypass_task_rate": _rate(bypass_tasks, tasks),
        "post_edit_vcs_diff_rate": _rate(_rsum_int(rows, "post_edit_vcs_diff_tasks"), edit_tasks),
        "with_diff_correction_rate": (
            prev_gd.get("with_diff_correction_rate") if has_snapshot else None
        ),
        "without_diff_correction_rate": (
            prev_gd.get("without_diff_correction_rate") if has_snapshot else None
        ),
    }


def _overlay_th11(bucket: BucketData, tables: dict[str, Any], *, has_snapshot: bool) -> None:
    rows = bucket.rollup_rows
    tasks = _rsum_int(rows, "tasks")
    env_tasks = _rsum_int(rows, "env_failure_tasks")
    prev_imp = dict(tables.get("env_friction_impact", {}))
    tables["env_friction_impact"] = {
        "tasks_with_env_errors": env_tasks,
        "env_friction_rate": _rate(env_tasks, tasks),
        "total_env_errors": _rsum_int(rows, "env_failure_calls"),
        "environment_friction_label_count": _rsum_int(rows, "env_friction_next_tasks"),
        "recovery_seconds_lost": prev_imp.get("recovery_seconds_lost") if has_snapshot else None,
    }
    if not has_snapshot and not bucket.tool_calls:
        tables["env_error_breakdown"] = [
            {"category": cat, "count": None, "rate_per_tool_call": None}
            for cat in ENV_FAILURE_CATEGORIES
        ]


def _overlay_th12(bucket: BucketData, tables: dict[str, Any], *, has_snapshot: bool) -> None:
    rows = bucket.rollup_rows
    tasks = _rsum_int(rows, "tasks")
    labelled = _rsum_int(rows, "labelled_tasks")
    v2_labelled = _rsum_int(rows, "v2_labelled_tasks")
    unattr = tasks if bucket.project_bucket == "unattributed" else 0
    prev_cov = dict(tables.get("labeler_v2_coverage", {}))
    tables["labeler_v2_coverage"] = {
        "total_tasks": tasks,
        "labelled_tasks": labelled,
        "labelled_rate": _rate(labelled, tasks),
        "v2_labelled_tasks": v2_labelled,
        "v2_coverage_rate": _rate(v2_labelled, tasks),
        "question_version_coverage_rate": (
            prev_cov.get("question_version_coverage_rate") if has_snapshot else None
        ),
        "friction_target_coverage_rate": (
            prev_cov.get("friction_target_coverage_rate") if has_snapshot else None
        ),
    }
    corr_n = _rsum_int(rows, "corrected_next_tasks")
    unclass_n = _rsum_int(rows, "unclassified_correction_tasks")
    attr = dict(tables.get("attribution_integrity", {}))
    attr["unattributed_tasks"] = unattr
    attr["unattributed_rate"] = _rate(unattr, tasks)
    attr["corrected_next_tasks"] = corr_n
    attr["unclassified_correction_tasks"] = unclass_n
    attr["unclassified_correction_rate"] = _rate(unclass_n, corr_n)
    tables["attribution_integrity"] = attr
    if not bucket.sidecar_judges:
        sj_calls = _rsum_int(rows, "sidecar_judge_calls")
        sj_fires = _rsum_int(rows, "sidecar_judge_fired")
        tables["sidecar_judges"] = {
            "calls": sj_calls,
            "total_seconds": round(_rsum_float(rows, "sidecar_judge_seconds"), 2),
            "total_cost_usd": round(_rsum_float(rows, "sidecar_judge_cost_usd"), 4),
            "fire_count": sj_fires,
            "fire_rate": _rate(sj_fires, sj_calls),
        }


_ROLLUP_OVERLAYS: dict[str, Callable[..., None]] = {
    "TH-01": _overlay_th01,
    "TH-02": _overlay_th02,
    "TH-03": _overlay_th03,
    "TH-04": _overlay_th04,
    "TH-05": _overlay_th05,
    "TH-06": _overlay_th06,
    "TH-07": _overlay_th07,
    "TH-09": _overlay_th09,
    "TH-10": _overlay_th10,
    "TH-11": _overlay_th11,
    "TH-12": _overlay_th12,
}


def apply_rollup_overlay(
    theme_id: str,
    bucket: BucketData,
    tables: dict[str, Any],
    caveats: list[dict[str, Any]],
) -> tuple[dict[str, Any], list[dict[str, Any]]]:
    overlay = _ROLLUP_OVERLAYS.get(theme_id)
    if overlay is None or not should_use_rollup_tables(bucket):
        return tables, caveats
    has_snapshot = bool(bucket.tasks)
    updated = dict(tables)
    overlay(bucket, updated, has_snapshot=has_snapshot)
    updated["data_coverage"] = "rollup_plus_partial_snapshot" if has_snapshot else "rollup_only"
    out_caveats = list(caveats)
    if has_snapshot:
        out_caveats.append(
            caveat(
                "partial_snapshot_coverage",
                "Requested window straddles the 90-day snapshot horizon; totals and rates are "
                "populated from daily_anchor_rollups across the full range while per-task "
                "distributions and flagged examples reflect only the retained snapshot subset.",
                severity="warning",
            )
        )
    else:
        out_caveats.append(
            caveat(
                "historical_rollup_backed",
                "Requested window predates the 90-day snapshot horizon; supported totals and "
                "rates are populated from daily_anchor_rollups while snapshot-only per-task "
                "detail metrics are reported as unavailable (null).",
                severity="warning",
            )
        )
    return updated, out_caveats
