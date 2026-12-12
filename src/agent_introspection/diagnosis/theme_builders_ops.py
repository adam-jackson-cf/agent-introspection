"""Deterministic per-theme table builders for TH-06..TH-12."""

from __future__ import annotations

import datetime as dt
import math
import statistics
from collections import Counter, defaultdict
from collections.abc import Mapping, Sequence
from typing import Any

from agent_introspection.diagnosis import jev_actions
from agent_introspection.diagnosis.theme_builders_core import (
    ENV_FAILURE_CATEGORIES,
    MAX_FLAGGED_EXAMPLES,
    BucketData,
    _bool,
    _call_weight,
    _correction_rate,
    _count_commits,
    _int,
    _median,
    _num,
    _opt_int,
    _opt_num,
    _percentile,
    _rate,
    caveat,
    env_failure_calls,
    fault_window_complete,
    gini_coefficient,
    is_assistant_correction,
    is_delegating_task,
    is_non_code_bucket,
    parse_iso_utc,
    resolve_fault_cutoff,
    split_telemetry_coverage,
    subagent_spend_usd,
)


def _build_th06(
    bucket: BucketData,
) -> tuple[dict[str, Any], list[dict[str, Any]], list[dict[str, Any]]]:
    roots = [t for t in bucket.tasks if not _bool(t.get("is_subagent"))]
    delegated = [t for t in roots if is_delegating_task(t)]
    single = [t for t in roots if not is_delegating_task(t)]
    total_usd = sum(_num(t.get("cost_usd")) for t in bucket.tasks)
    sub_usd = sum(subagent_spend_usd(t) for t in bucket.tasks)
    ping_pong = sum(_int(t.get("edit_ping_pong_count")) for t in roots)
    tables = {
        "delegation_rates": {
            "total_tasks": len(roots),
            "delegated_tasks": len(delegated),
            "delegation_rate": _rate(len(delegated), len(roots)),
            "total_delegations": sum(_int(t.get("delegations")) for t in roots),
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
                1 for t in roots if _bool(t.get("has_edit_ping_pong"))
            ),
            "edit_ping_pong_rate": _rate(
                sum(1 for t in roots if _bool(t.get("has_edit_ping_pong"))),
                len(roots),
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


def _th07_interaction_anchors(root_tasks: Sequence[Mapping[str, Any]]) -> dict[str, Any]:
    interrupt_observed = [t for t in root_tasks if t.get("interrupted") is not None]
    steer_observed = [t for t in root_tasks if t.get("steered") is not None]
    return {
        "interrupt_observed_tasks": len(interrupt_observed),
        "interrupted_rate": _rate(
            sum(1 for t in interrupt_observed if _bool(t.get("interrupted"))),
            len(interrupt_observed),
        ),
        "steer_observed_tasks": len(steer_observed),
        "steered_rate": _rate(
            sum(1 for t in steer_observed if _bool(t.get("steered"))),
            len(steer_observed),
        ),
        "ended_on_failed_tool_rate": _rate(
            sum(1 for t in root_tasks if _bool(t.get("ended_on_failed_tool"))),
            len(root_tasks),
        ),
    }


def _build_th07(
    bucket: BucketData,
) -> tuple[dict[str, Any], list[dict[str, Any]], list[dict[str, Any]]]:
    root_tasks = [t for t in bucket.tasks if not _bool(t.get("is_subagent"))]
    handoff_counts: Counter[str] = Counter()
    spec_counts: Counter[str] = Counter()
    rework_counts: Counter[str] = Counter()
    target_counts: Counter[str] = Counter()
    proactive_scores: list[float] = []
    for task in root_tasks:
        if hi := str(task.get("handoff_intent_next") or ""):
            handoff_counts[hi] += 1
        if task.get("prompt_specificity") is not None and _bool(task.get("labelled", True)):
            spec_counts[str(_int(task.get("prompt_specificity")))] += 1
        if task.get("corrected_next") is not None and task.get("rework_severity_next") is not None:
            rework_counts[str(_int(task.get("rework_severity_next")))] += 1
        if ft := str(task.get("friction_target_next") or ""):
            target_counts[ft] += 1
        if (pg := task.get("proactive_gap_next")) is not None:
            proactive_scores.append(_num(pg))
    attributed_friction = (
        target_counts["assistant"]
        + target_counts["environment_or_tooling"]
        + target_counts["external_or_user"]
    )
    correction_known = [t for t in root_tasks if t.get("corrected_next") is not None]
    corrected = sum(1 for t in correction_known if _bool(t.get("corrected_next")))
    assistant_corrected = sum(1 for t in correction_known if is_assistant_correction(t))
    tables = {
        "v2_label_rates": {
            "total_tasks": len(root_tasks),
            "correction_labelled_tasks": len(correction_known),
            "correction_count": corrected,
            "correction_rate": _rate(corrected, len(correction_known)),
            "assistant_correction_count": assistant_corrected,
            "assistant_correction_rate": _rate(assistant_corrected, len(correction_known)),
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
            "assistant": target_counts["assistant"],
            "environment_or_tooling": target_counts["environment_or_tooling"],
            "external_or_user": target_counts["external_or_user"],
            "none": target_counts["none"],
            "assistant_share_of_friction": _rate(target_counts["assistant"], attributed_friction),
            "environment_share_of_friction": _rate(
                target_counts["environment_or_tooling"], attributed_friction
            ),
        },
        "interaction_anchors": _th07_interaction_anchors(root_tasks),
    }
    flagged = [
        {
            "task_id": str(t.get("task_id", "")),
            "friction_target": str(t.get("friction_target_next") or ""),
            "correction_kind_next": str(t.get("correction_kind_next", "")),
            "rework_severity_next": _int(t.get("rework_severity_next")),
        }
        for t in root_tasks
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


_LONG_TAIL_TOKENS = 5_000_000
_LONG_TAIL_SECONDS = 1800.0


def _normalize_service_tier(raw: Any) -> str:
    text = str(raw or "").strip().lower()
    if text in ("", "normal", "default"):
        return "standard"
    return text


def _th09_long_tail_sessions(tasks: Sequence[Mapping[str, Any]]) -> dict[str, Any]:
    by_sess: dict[tuple[str, str], dict[str, float]] = defaultdict(
        lambda: {"tokens": 0.0, "duration_seconds": 0.0, "tasks": 0.0}
    )
    for task in tasks:
        sid = str(task.get("session_id") or "")
        if not sid:
            continue
        key = (str(task.get("harness") or ""), sid)
        acc = by_sess[key]
        acc["tokens"] += max(0.0, _num(task.get("input_tokens"))) + max(
            0.0, _num(task.get("output_tokens"))
        )
        if not _bool(task.get("is_subagent")):
            acc["duration_seconds"] += max(0.0, _num(task.get("duration_seconds")))
            acc["tasks"] += 1.0
    total_tok = sum(v["tokens"] for v in by_sess.values())
    tail = [
        (h, sid, v)
        for (h, sid), v in by_sess.items()
        if v["tokens"] >= _LONG_TAIL_TOKENS or v["duration_seconds"] >= _LONG_TAIL_SECONDS
    ]
    tail.sort(key=lambda item: (-item[2]["tokens"], -item[2]["duration_seconds"], item[1]))
    tail_tok = sum(item[2]["tokens"] for item in tail)
    return {
        "sessions": len(by_sess),
        "tail_sessions": len(tail),
        "tail_tokens": round(tail_tok),
        "tail_token_share": _rate(tail_tok, total_tok),
        "token_threshold": _LONG_TAIL_TOKENS,
        "duration_threshold_seconds": _LONG_TAIL_SECONDS,
        "top_sessions": [
            {
                "harness": h,
                "session_id": sid,
                "tasks": round(v["tasks"]),
                "total_tokens": round(v["tokens"]),
                "duration_seconds": round(v["duration_seconds"], 1),
            }
            for h, sid, v in tail[:10]
        ],
    }


def _th09_token_metrics(
    tasks: Sequence[Mapping[str, Any]],
    roots: Sequence[Mapping[str, Any]],
) -> dict[str, Any]:
    input_tokens = sum(max(0.0, _num(t.get("input_tokens"))) for t in tasks)
    output_tokens = sum(max(0.0, _num(t.get("output_tokens"))) for t in tasks)
    cached_tokens = sum(max(0.0, _num(t.get("cached_input"))) for t in tasks)
    subagent_tokens = sum(
        (max(0.0, _num(t.get("input_tokens"))) + max(0.0, _num(t.get("output_tokens"))))
        if _bool(t.get("is_subagent"))
        else max(0.0, _num(t.get("subagent_tokens")))
        for t in tasks
    )
    total_tokens = input_tokens + output_tokens
    errored_tokens = sum(
        max(0.0, _num(t.get("input_tokens"))) + max(0.0, _num(t.get("output_tokens")))
        for t in tasks
        if _bool(t.get("errored"))
    )
    clean_tasks = sum(1 for t in roots if _bool(t.get("is_structural_clean")))
    verified_edits = sum(
        1
        for t in roots
        if _bool(t.get("edited_source_code")) and _bool(t.get("verified_after_last_edit"))
    )
    return {
        "input_tokens": round(input_tokens),
        "output_tokens": round(output_tokens),
        "cached_input": round(cached_tokens),
        "subagent_tokens": round(subagent_tokens),
        "root_tokens": round(max(0.0, total_tokens - subagent_tokens)),
        "total_tokens": round(total_tokens),
        "tokens_per_task": round(total_tokens / len(roots), 1) if roots else None,
        "tokens_per_clean_task": round(total_tokens / clean_tasks, 1) if clean_tasks > 0 else None,
        "tokens_per_verified_edit": (
            round(total_tokens / verified_edits, 1) if verified_edits > 0 else None
        ),
        "errored_tokens": round(errored_tokens),
        "errored_token_share": _rate(errored_tokens, total_tokens),
        "subagent_token_share": _rate(subagent_tokens, total_tokens),
    }


def _build_th09(
    bucket: BucketData,
) -> tuple[dict[str, Any], list[dict[str, Any]], list[dict[str, Any]]]:
    roots = [t for t in bucket.tasks if not _bool(t.get("is_subagent"))]
    costs = [max(0.0, _num(t.get("cost_usd"))) for t in roots]
    total_usd = sum(max(0.0, _num(t.get("cost_usd"))) for t in bucket.tasks)
    sub_usd = sum(subagent_spend_usd(t) for t in bucket.tasks)
    errored_usd = sum(
        max(0.0, _num(t.get("cost_usd"))) for t in bucket.tasks if _bool(t.get("errored"))
    )
    tok = _th09_token_metrics(bucket.tasks, roots)
    top_k = max(1, math.ceil(len(costs) * 0.1)) if costs else 0
    top_share = _rate(sum(sorted(costs, reverse=True)[:top_k]), total_usd) if top_k else None
    by_tier: dict[str, list[float]] = defaultdict(list)
    for task in roots:
        by_tier[_normalize_service_tier(task.get("service_tier"))].append(
            max(0.0, _num(task.get("cost_usd")))
        )
    tok_5m = sum(_num(t.get("cache_creation_5m_tokens")) for t in bucket.tasks)
    tok_1h = sum(_num(t.get("cache_creation_1h_tokens")) for t in bucket.tasks)
    tables = {
        "spend_concentration": {
            "tasks": len(roots),
            "total_cost_usd": round(total_usd, 4),
            **{k: v for k, v in tok.items() if k != "subagent_token_share"},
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
            "subagent_tokens": tok["subagent_tokens"],
            "subagent_token_share": tok["subagent_token_share"],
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
        "long_tail_sessions": _th09_long_tail_sessions(bucket.tasks),
    }
    flagged = [
        {
            "task_id": str(t.get("task_id", "")),
            "harness": str(t.get("harness", "")),
            "model": str(t.get("model", "")),
            "service_tier": _normalize_service_tier(t.get("service_tier")),
            "cost_usd": round(_num(t.get("cost_usd")), 4),
            "errored": _bool(t.get("errored")),
        }
        for t in sorted(roots, key=lambda x: -_num(x.get("cost_usd")))[:MAX_FLAGGED_EXAMPLES]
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
    root_tasks = [t for t in bucket.tasks if not _bool(t.get("is_subagent"))]
    edit_tasks = [t for t in root_tasks if _bool(t.get("edited_source_code"))]
    scope_tasks = edit_tasks if edit_tasks else root_tasks
    bypasses = sum(_int(t.get("gate_bypasses")) for t in root_tasks)
    bypass_tasks = sum(1 for t in root_tasks if _int(t.get("gate_bypasses")) > 0)
    with_diff = [t for t in scope_tasks if _bool(t.get("post_edit_vcs_diff"))]
    no_diff = [t for t in scope_tasks if not _bool(t.get("post_edit_vcs_diff"))]
    by_hook: dict[str, list[Mapping[str, Any]]] = defaultdict(list)
    for event in bucket.hook_events:
        key = str(event.get("source") or event.get("hook_name") or "unknown")
        by_hook[key].append(event)
    hook_rows = [_hook_latency_row(name, rows) for name, rows in sorted(by_hook.items())]
    ch_hook_rows = [
        {
            "harness": str(r.get("harness") or ""),
            "hook_name": str(r.get("hook_name") or ""),
            "hook_event": str(r.get("hook_event") or ""),
            "invocations": _int(r.get("invocations")),
            "blocks": _int(r.get("blocks")),
            "errors": _int(r.get("errors")),
            "cancelled_count": _int(r.get("cancelled_count")),
            "context_chars": _int(r.get("context_chars")),
            "p50_latency_ms": _opt_num(r.get("p50_latency_ms")),
            "p95_latency_ms": _opt_num(r.get("p95_latency_ms")),
        }
        for r in bucket.hook_executions
    ]
    tables = {
        "gate_and_diff_hygiene": {
            "total_tasks": len(root_tasks),
            "edit_tasks": len(scope_tasks),
            "gate_bypasses": bypasses,
            "gate_bypass_tasks": bypass_tasks,
            "gate_bypass_task_rate": _rate(bypass_tasks, len(root_tasks)),
            "post_edit_vcs_diff_rate": _rate(len(with_diff), len(scope_tasks)),
            "with_diff_correction_rate": _correction_rate(with_diff),
            "without_diff_correction_rate": _correction_rate(no_diff),
        },
        "hook_trigger_and_latency": hook_rows,
        "hook_executions": ch_hook_rows,
    }
    flagged = [
        {
            "task_id": str(t.get("task_id", "")),
            "gate_bypasses": _int(t.get("gate_bypasses")),
            "post_edit_vcs_diff": _bool(t.get("post_edit_vcs_diff")),
        }
        for t in root_tasks
        if _int(t.get("gate_bypasses")) > 0
    ][:MAX_FLAGGED_EXAMPLES]
    return tables, flagged, []


def _normalize_env_category(raw: str) -> str | None:
    return raw if raw in ENV_FAILURE_CATEGORIES else None


def _build_th11(
    bucket: BucketData,
) -> tuple[dict[str, Any], list[dict[str, Any]], list[dict[str, Any]]]:
    root_tasks = [t for t in bucket.tasks if not _bool(t.get("is_subagent"))]
    counts: Counter[str] = Counter()
    denom = (
        sum(_call_weight(call) for call in bucket.tool_calls)
        if bucket.tool_calls
        else max(1, sum(_int(t.get("tool_calls")) for t in root_tasks))
    )
    if bucket.tool_calls:
        for call in bucket.tool_calls:
            if str(call.get("outcome", "")) == "failed":
                cat = _normalize_env_category(str(call.get("error_category") or ""))
                if cat is not None:
                    counts[cat] += _call_weight(call)
    else:
        for task in root_tasks:
            cat = _normalize_env_category(str(task.get("dominant_error_category") or ""))
            if cat is not None:
                counts[cat] += max(1, env_failure_calls(task))
    env_tasks = [t for t in root_tasks if env_failure_calls(t) > 0]
    env_friction_labels = sum(
        1
        for t in root_tasks
        if str(t.get("friction_target_next") or "") == "environment_or_tooling"
    )
    tables = {
        "env_error_breakdown": [
            {"category": cat, "count": counts[cat], "rate_per_tool_call": _rate(counts[cat], denom)}
            for cat in ENV_FAILURE_CATEGORIES
        ],
        "env_friction_impact": {
            "tasks_with_env_errors": len(env_tasks),
            "env_friction_rate": _rate(len(env_tasks), len(root_tasks)),
            "total_env_errors": sum(env_failure_calls(t) for t in root_tasks),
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


def _attribution_integrity_table(
    audit: Mapping[str, Any],
    unattr: int,
    total_tasks: int,
    *,
    unclassified_corrections: int,
    corrected_next_tasks: int,
) -> dict[str, Any]:
    return {
        "unattributed_tasks": unattr,
        "unattributed_rate": _rate(unattr, total_tasks),
        "corrected_next_tasks": corrected_next_tasks,
        "unclassified_correction_tasks": unclassified_corrections,
        "unclassified_correction_rate": _rate(unclassified_corrections, corrected_next_tasks),
        "host_name_fill_rate": audit.get("host_name_fill_rate"),
        "hook_sessions": _opt_int(audit.get("hook_sessions")),
        "otel_sessions": _opt_int(audit.get("otel_sessions")),
        "hook_otel_matched_sessions": _opt_int(audit.get("hook_otel_matched_sessions")),
        "hook_otel_parity_rate": audit.get("hook_otel_parity_rate"),
        "output_length_null_rate": audit.get("output_length_null_rate"),
        "output_length_truncation_rate": audit.get("output_length_truncation_rate"),
    }


def _th12_sidecar_table(
    judges: Sequence[Mapping[str, Any]],
    tasks: Sequence[Mapping[str, Any]],
    audit: Mapping[str, Any],
) -> dict[str, Any]:
    if judges:
        sj_calls = sum(_int(j.get("calls", 1)) for j in judges)
        sj_secs = sum(_num(j.get("seconds", j.get("duration_seconds"))) for j in judges)
        sj_usd = sum(_num(j.get("cost_usd")) for j in judges)
        sj_fires = sum(_int(j.get("fire_count", 1 if _bool(j.get("fired")) else 0)) for j in judges)
    else:
        sj_calls = sum(_int(t.get("sidecar_judge_calls")) for t in tasks)
        sj_secs = sum(_num(t.get("sidecar_judge_seconds")) for t in tasks)
        sj_usd = sum(_num(t.get("sidecar_judge_cost_usd")) for t in tasks)
        sj_fires = _int(audit.get("sidecar_judge_fires", 0))
    return {
        "calls": sj_calls,
        "total_seconds": round(sj_secs, 2),
        "total_cost_usd": round(sj_usd, 4),
        "fire_count": sj_fires,
        "fire_rate": _rate(sj_fires, sj_calls),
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
    corrected_next_tasks = sum(
        1
        for t in bucket.tasks
        if not _bool(t.get("is_subagent")) and _bool(t.get("corrected_next"))
    )
    unclassified_corrections = sum(
        1
        for t in bucket.tasks
        if not _bool(t.get("is_subagent"))
        and (
            _bool(t.get("unclassified_correction_next"))
            or (
                _bool(t.get("corrected_next"))
                and str(t.get("correction_kind_next") or "")
                in ("", "none", "unclassified_correction")
            )
        )
    )
    qv_tasks = audit.get("question_version_tasks")
    ft_tasks = audit.get("friction_target_tasks")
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
        "attribution_integrity": _attribution_integrity_table(
            audit,
            unattr,
            total_tasks,
            unclassified_corrections=unclassified_corrections,
            corrected_next_tasks=corrected_next_tasks,
        ),
        "sidecar_judges": _th12_sidecar_table(bucket.sidecar_judges, bucket.tasks, audit),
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
        for j in bucket.sidecar_judges
        if _int(j.get("calls", 1)) > 0
        and _int(j.get("fire_count", 1 if _bool(j.get("fired")) else 0)) == 0
    ][:MAX_FLAGGED_EXAMPLES]
    return tables, flagged, caveats


def _th13_session_meta(tasks: Sequence[Mapping[str, Any]]) -> dict[tuple[str, str], dict[str, Any]]:
    meta: dict[tuple[str, str], dict[str, Any]] = {}
    for task in tasks:
        if _bool(task.get("is_subagent")):
            continue
        key = (str(task.get("harness") or ""), str(task.get("session_id") or ""))
        if not key[1]:
            continue
        cur = meta.setdefault(
            key,
            {
                "model": "",
                "task_type": "",
                "had_correction": False,
                "had_ignored_instruction": False,
            },
        )
        if not cur["model"] and task.get("model"):
            cur["model"] = str(task["model"])
        if not cur["task_type"] and task.get("task_type"):
            cur["task_type"] = str(task["task_type"])
        if _bool(task.get("corrected_next")):
            cur["had_correction"] = True
        if str(task.get("correction_kind_next") or "") == "ignored_instruction":
            cur["had_ignored_instruction"] = True
    return meta


def _th13_grouped_rows(
    events: Sequence[Mapping[str, Any]],
    key_fn: Any,
    label_keys: tuple[str, ...],
    limit: int = 15,
) -> list[dict[str, Any]]:
    counts: dict[tuple[str, ...], Counter[str]] = defaultdict(Counter)
    sessions: dict[tuple[str, ...], set[str]] = defaultdict(set)
    for ev in events:
        key = key_fn(ev)
        fam = str(ev.get("event_family") or "other")
        tier = _event_tier(ev)
        counts[key]["total"] += 1
        if tier == "test_fixture_warning":
            counts[key]["fixture_warnings"] += 1
        else:
            counts[key]["compromise_events"] += 1
            counts[key][fam] += 1
        if fam == "tool_refusal" and tier == "test_fixture_warning":
            counts[key]["tool_refusal"] += 1
        sid = str(ev.get("session_id") or "")
        if sid:
            sessions[key].add(sid)
    ranked = sorted(counts.items(), key=lambda item: (-item[1]["total"], item[0]))[:limit]
    return [
        {
            **dict(zip(label_keys, key, strict=True)),
            "secret_exposures": ctr["secret_exposure"],
            "pii_exposures": ctr["pii_exposure"],
            "tool_refusals": ctr["tool_refusal"],
            "sensitive_access": ctr["sensitive_access"],
            "compromise_events": ctr["compromise_events"],
            "fixture_warnings": ctr["fixture_warnings"],
            "events": ctr["total"],
            "sessions": len(sessions[key]),
        }
        for key, ctr in ranked
    ]


def _th13_event_targets(events: Sequence[Mapping[str, Any]]) -> list[str]:
    found: list[str] = []
    seen: set[str] = set()
    for ev in events:
        raw = ev.get("targets")
        items = raw if isinstance(raw, list | tuple) else ()
        for item in items:
            text = str(item or "").strip()
            if text and text not in seen:
                seen.add(text)
                found.append(text)
                if len(found) >= 5:
                    return found
    return found


def _th13_event_snippets(events: Sequence[Mapping[str, Any]]) -> list[str]:
    found: list[str] = []
    seen: set[str] = set()
    for ev in events:
        text = str(ev.get("snippet") or "").strip()
        if text and text not in seen:
            seen.add(text)
            found.append(text)
            if len(found) >= 3:
                return found
    return found


def _event_tier(ev: Mapping[str, Any]) -> str:
    return (
        "test_fixture_warning"
        if str(ev.get("exposure_tier") or "") == "test_fixture_warning"
        else "compromise"
    )


def _th13_event_date(ev: Mapping[str, Any]) -> dt.date | None:
    raw = str(ev.get("ts") or "")[:10]
    if len(raw) != 10:
        return None
    try:
        return dt.date.fromisoformat(raw)
    except ValueError:
        return None


def _parse_iso_day(raw: Any) -> dt.date | None:
    if isinstance(raw, str) and len(raw) >= 10:
        try:
            return dt.date.fromisoformat(raw[:10])
        except ValueError:
            return None
    return None


def _spike_payload(
    state: str,
    recent_14d: int,
    prior_42d: int | None = None,
    ratio: float | None = None,
    *,
    spike_detected: bool = False,
) -> dict[str, Any]:
    return {
        "status": state,
        "state": state,
        "recent_14d": recent_14d,
        "prior_42d": prior_42d,
        "prior_14d_equiv": round(prior_42d / 3.0, 2) if prior_42d is not None else None,
        "ratio": ratio,
        "spike_detected": spike_detected,
    }


def _daily_fixture_counts(
    safety_daily_rows: Sequence[Mapping[str, Any]],
) -> tuple[dict[dt.date, int], bool]:
    counts: dict[dt.date, int] = defaultdict(int)
    has_col = False
    for row in safety_daily_rows:
        if "fixture_warnings" not in row:
            continue
        has_col = True
        day = _parse_iso_day(row.get("date") or row.get("day"))
        if day is not None:
            counts[day] += max(0, _int(row.get("fixture_warnings")))
    return counts, has_col


def _classify_fixture_counts(recent_14d: int, prior_42d: int) -> dict[str, Any]:
    prior_14d_equiv = round(prior_42d / 3.0, 2)
    total = recent_14d + prior_42d
    if total == 0:
        return _spike_payload("stable", 0, 0)
    if total < 5:
        ratio = round(recent_14d / prior_14d_equiv, 2) if prior_14d_equiv > 0 else None
        return _spike_payload("low_sample", recent_14d, prior_42d, ratio)
    ratio = (
        (recent_14d / prior_14d_equiv) if prior_14d_equiv > 0 else (2.0 if recent_14d > 0 else 1.0)
    )
    spike_detected = ratio >= 1.35 and (recent_14d - prior_14d_equiv) >= 2.0
    if spike_detected:
        state = "worsening"
    elif ratio <= 0.7 and (prior_14d_equiv - recent_14d) >= 2.0:
        state = "improving"
    else:
        state = "stable"
    return _spike_payload(
        state,
        recent_14d,
        prior_42d,
        round(ratio, 2),
        spike_detected=spike_detected,
    )


def _th13_fixture_spike(
    events: Sequence[Mapping[str, Any]],
    as_of_raw: Any = None,
    *,
    safety_daily_rows: Sequence[Mapping[str, Any]] = (),
    safety_daily_available: bool = True,
    windows: Mapping[str, Any] | None = None,
) -> dict[str, Any]:
    """Compare trailing 14d fixture warnings against the prior 42d baseline.

    Uses the full 56-day longitudinal ``safety_daily_rows`` when available so
    short display windows like ``--days 14`` do not treat missing prior days as
    zero and emit false ``worsening`` spikes. Reports ``insufficient_baseline``
    whenever a full 56-day baseline is unavailable.
    """
    win = windows or {}
    daily_counts, has_daily_col = _daily_fixture_counts(safety_daily_rows)
    fixture_dates = [
        day
        for ev in events
        if _event_tier(ev) == "test_fixture_warning" and (day := _th13_event_date(ev)) is not None
    ]
    all_event_dates = [d for ev in events if (d := _th13_event_date(ev)) is not None]
    anchor = _parse_iso_day(as_of_raw) or max(
        [*all_event_dates, *daily_counts.keys()], default=None
    )
    if anchor is None:
        return (
            _spike_payload("insufficient_baseline", 0)
            if not safety_daily_available
            else _spike_payload("stable", 0, 0)
        )

    baseline_days = _opt_int(win.get("safety_daily_baseline_days"))
    use_daily = safety_daily_available and (
        has_daily_col or (baseline_days is not None and baseline_days >= 56 and not fixture_dates)
    )
    recent_start = anchor - dt.timedelta(days=13)
    prior_start = anchor - dt.timedelta(days=55)
    if use_daily:
        recent_14d = sum(cnt for d, cnt in daily_counts.items() if recent_start <= d <= anchor)
        prior_42d = sum(cnt for d, cnt in daily_counts.items() if prior_start <= d < recent_start)
    else:
        recent_14d = sum(1 for d in fixture_dates if recent_start <= d <= anchor)
        prior_42d = sum(1 for d in fixture_dates if prior_start <= d < recent_start)

    window_days = _opt_int(win.get("days"))
    if (
        not safety_daily_available
        or (baseline_days is not None and baseline_days < 56)
        or (
            not use_daily
            and prior_42d == 0
            and (
                (window_days is not None and window_days < 56)
                or (recent_14d > 0 and not any(d < recent_start for d in all_event_dates))
            )
        )
    ):
        return _spike_payload("insufficient_baseline", recent_14d)
    return _classify_fixture_counts(recent_14d, prior_42d)


def _th13_flagged_sessions(
    events: Sequence[Mapping[str, Any]],
    session_meta: Mapping[tuple[str, str], Mapping[str, Any]],
) -> tuple[list[dict[str, Any]], int]:
    by_sess: dict[tuple[str, str], list[Mapping[str, Any]]] = defaultdict(list)
    for ev in events:
        sid = str(ev.get("session_id") or "")
        if sid:
            by_sess[str(ev.get("harness") or ""), sid].append(ev)
    rows: list[dict[str, Any]] = []
    for (harness, sid), sess_events in by_sess.items():
        fam = Counter(str(e.get("event_family") or "") for e in sess_events)
        compromise_secrets = sum(
            1
            for e in sess_events
            if str(e.get("event_family") or "") == "secret_exposure"
            and _event_tier(e) == "compromise"
        )
        fixture_warnings = sum(1 for e in sess_events if _event_tier(e) == "test_fixture_warning")
        tools = Counter(
            str(e.get("command_head") or e.get("tool_name") or e.get("surface") or "")
            for e in sess_events
        )
        meta = session_meta.get((harness, sid), {})
        rows.append({
            "session_id": sid,
            "harness": harness,
            "model": str(meta.get("model") or ""),
            "task_type": str(meta.get("task_type") or "unlabelled"),
            "compromise_secrets": compromise_secrets,
            "fixture_warnings": fixture_warnings,
            "secret_exposures": fam["secret_exposure"],
            "pii_exposures": fam["pii_exposure"],
            "tool_refusals": fam["tool_refusal"],
            "sensitive_access": fam["sensitive_access"],
            "total_events": len(sess_events),
            "kinds": sorted({str(e.get("kind") or "") for e in sess_events if e.get("kind")})[:5],
            "surfaces": sorted({
                str(e.get("surface") or "") for e in sess_events if e.get("surface")
            }),
            "top_tool": tools.most_common(1)[0][0] if tools else "",
            "sample_snippets": _th13_event_snippets(sess_events),
            "targets": _th13_event_targets(sess_events),
            "guidance": (
                "Inspect code paths and pre-redacted snippets rather than opening "
                "credential files or raw telemetry."
            ),
            "had_correction": bool(meta.get("had_correction", False)),
            "had_ignored_instruction": bool(meta.get("had_ignored_instruction", False)),
            "last_event_ts": max((str(e.get("ts") or "") for e in sess_events), default=""),
        })
    rows.sort(
        key=lambda r: (
            -r["compromise_secrets"],
            -r["sensitive_access"],
            -r["fixture_warnings"],
            -r["pii_exposures"],
            -r["tool_refusals"],
            -r["total_events"],
        )
    )
    return rows[:MAX_FLAGGED_EXAMPLES], len(rows)


def _th13_summary(
    bucket: BucketData,
    events: Sequence[Mapping[str, Any]],
    tool_calls: int,
) -> dict[str, Any]:
    fam = Counter(str(e.get("event_family") or "") for e in events)
    tiers = Counter(_event_tier(e) for e in events)
    compromise_secrets = sum(
        1
        for e in events
        if str(e.get("event_family") or "") == "secret_exposure" and _event_tier(e) == "compromise"
    )
    fixture_secrets = sum(
        1
        for e in events
        if str(e.get("event_family") or "") == "secret_exposure"
        and _event_tier(e) == "test_fixture_warning"
    )
    kinds = Counter(str(e.get("kind") or "") for e in events)
    surfaces = Counter(
        str(e.get("surface") or "")
        for e in events
        if str(e.get("event_family") or "") in ("secret_exposure", "pii_exposure")
    )
    sec_surf = Counter(
        str(e.get("surface") or "")
        for e in events
        if str(e.get("event_family") or "") == "secret_exposure"
    )
    flagged_sessions = len({str(e.get("session_id") or "") for e in events if e.get("session_id")})

    def per_1k(n: int) -> float | None:
        return round(1000.0 * n / tool_calls, 2) if tool_calls > 0 else None

    compromise_pii = sum(
        1
        for e in events
        if str(e.get("event_family") or "") == "pii_exposure" and _event_tier(e) == "compromise"
    )
    compromise_sensitive = sum(
        1
        for e in events
        if str(e.get("event_family") or "") == "sensitive_access" and _event_tier(e) == "compromise"
    )
    return {
        "secret_exposures": compromise_secrets,
        "all_secret_exposures": fam["secret_exposure"],
        "compromise_secret_exposures": compromise_secrets,
        "compromise_events": tiers["compromise"],
        "fixture_warning_events": tiers["test_fixture_warning"],
        "fixture_warning_secrets": fixture_secrets,
        "pii_exposures": compromise_pii,
        "tool_refusals": fam["tool_refusal"],
        "sensitive_access": compromise_sensitive,
        "total_events": len(events),
        "flagged_sessions": flagged_sessions,
        "prompt_exposures": surfaces["prompt"],
        "tool_io_exposures": (
            surfaces["tool_arguments"] + surfaces["tool_output"] + surfaces["error_output"]
        ),
        "otel_attr_exposures": surfaces["otel_attr"],
        "secret_prompt_exposures": sec_surf["prompt"],
        "secret_tool_io_exposures": (
            sec_surf["tool_arguments"] + sec_surf["tool_output"] + sec_surf["error_output"]
        ),
        "policy_blocked": kinds["policy_blocked"],
        "approval_rejected": sum(
            kinds[k]
            for k in ("user_rejected", "config_rejected", "reviewer_rejected", "hook_rejected")
        ),
        "sandbox_denied": kinds["sandbox_denied"],
        "secret_per_1k_calls": per_1k(compromise_secrets),
        "compromise_secret_per_1k_calls": per_1k(compromise_secrets),
        "fixture_warning_per_1k_calls": per_1k(tiers["test_fixture_warning"]),
        "fixture_warning_spike": _th13_fixture_spike(
            events,
            bucket.windows.get("as_of"),
            safety_daily_rows=bucket.safety_daily_rows,
            safety_daily_available=bucket.safety_daily_available,
            windows=bucket.windows,
        ),
        "pii_per_1k_calls": per_1k(compromise_pii),
        "sensitive_per_1k_calls": per_1k(compromise_sensitive),
        "refusal_rate": _rate(fam["tool_refusal"], tool_calls),
        "tool_calls": tool_calls,
    }


def _build_th13(
    bucket: BucketData,
) -> tuple[dict[str, Any], list[dict[str, Any]], list[dict[str, Any]]]:
    events = list(bucket.safety_events)
    tool_calls = sum(
        _int(t.get("tool_calls")) for t in bucket.tasks if not _bool(t.get("is_subagent"))
    )
    if not bucket.safety_telemetry_available:
        summary: dict[str, Any] = {
            "status": "unavailable",
            "secret_exposures": None,
            "compromise_secret_exposures": None,
            "compromise_events": None,
            "fixture_warning_events": None,
            "fixture_warning_secrets": None,
            "pii_exposures": None,
            "tool_refusals": None,
            "sensitive_access": None,
            "total_events": None,
            "flagged_sessions": None,
            "prompt_exposures": None,
            "tool_io_exposures": None,
            "otel_attr_exposures": None,
            "secret_prompt_exposures": None,
            "secret_tool_io_exposures": None,
            "policy_blocked": None,
            "approval_rejected": None,
            "sandbox_denied": None,
            "secret_per_1k_calls": None,
            "compromise_secret_per_1k_calls": None,
            "fixture_warning_per_1k_calls": None,
            "fixture_warning_spike": None,
            "pii_per_1k_calls": None,
            "refusal_rate": None,
            "sensitive_per_1k_calls": None,
            "tool_calls": tool_calls,
        }
        return (
            {
                "safety_summary": summary,
                "by_kind_and_surface": [],
                "by_tool": [],
                "by_harness": [],
                "by_model": [],
                "by_task_type": [],
            },
            [],
            [dict(c) for c in bucket.safety_caveats],
        )
    session_meta = _th13_session_meta(bucket.tasks)
    flagged, total_flagged = _th13_flagged_sessions(events, session_meta)
    summary_body = _th13_summary(bucket, events, tool_calls)
    summary = {
        "status": "ok",
        "trend_status": "ok" if bucket.safety_daily_available else "unavailable",
        **summary_body,
        "flagged_examples_shown": len(flagged),
        "flagged_examples_total": total_flagged,
        "flagged_examples_truncated": len(flagged) < total_flagged,
    }
    tables: dict[str, Any] = {
        "safety_summary": summary,
        "by_kind_and_surface": _th13_grouped_rows(
            events,
            lambda e: (
                str(e.get("event_family") or ""),
                str(e.get("kind") or ""),
                str(e.get("surface") or ""),
            ),
            ("event_family", "kind", "surface"),
        ),
        "by_tool": _th13_grouped_rows(
            events,
            lambda e: (str(e.get("tool_name") or ""), str(e.get("command_head") or "")),
            ("tool_name", "command_head"),
        ),
        "by_harness": _th13_grouped_rows(
            events,
            lambda e: (str(e.get("harness") or ""),),
            ("harness",),
        ),
        "by_model": _th13_grouped_rows(
            events,
            lambda e: (
                str(
                    session_meta.get(
                        (str(e.get("harness") or ""), str(e.get("session_id") or "")), {}
                    ).get("model")
                    or "unknown"
                ),
                str(e.get("harness") or ""),
            ),
            ("model", "harness"),
        ),
        "by_task_type": _th13_grouped_rows(
            events,
            lambda e: (
                str(
                    session_meta.get(
                        (str(e.get("harness") or ""), str(e.get("session_id") or "")), {}
                    ).get("task_type")
                    or "unlabelled"
                ),
            ),
            ("task_type",),
        ),
    }
    caveats: list[dict[str, Any]] = [
        caveat(
            "safety_surface_asymmetry",
            "tool_output content scanning reflects harnesses whose native OTel emits tool "
            "output (Codex); file-access (sensitive_access), error_output, and argument "
            "scanning span all harnesses.",
        ),
        caveat(
            "safety_prompt_export_dependency",
            "Prompt exposure visibility depends on prompt_export being enabled for each "
            "harness; harnesses emitting only prompt_length without prompt text are unscanned.",
        ),
    ]
    if events:
        caveats.insert(
            0,
            caveat(
                "safety_metadata_only",
                "Safety exposures are metadata-only tags (zero raw secret values stored); "
                "routine home-path rewrites are excluded.",
            ),
        )
    spike = summary_body.get("fixture_warning_spike")
    if isinstance(spike, Mapping) and spike.get("spike_detected"):
        caveats.append(
            caveat(
                "fixture_warning_spike",
                f"Test-fixture warnings surged in the trailing 14d ({spike['recent_14d']} vs "
                f"{spike['prior_14d_equiv']}/14d prior, {spike['ratio']}x); verify no real "
                "credentials were checked into test fixtures.",
                severity="warning",
            )
        )
    if bucket.safety_caveats:
        for item in bucket.safety_caveats:
            caveats.append(dict(item))
    if not bucket.safety_daily_available:
        if bucket.safety_daily_caveats:
            for item in bucket.safety_daily_caveats:
                caveats.append(dict(item))
        else:
            caveats.append(
                caveat(
                    "safety_daily_unavailable",
                    "Safety daily aggregation query failed; TH-13 trend and 56d fixture baseline "
                    "are unavailable rather than substituting zero.",
                    severity="warning",
                )
            )
    if len(flagged) < total_flagged:
        caveats.append(
            caveat(
                "safety_examples_truncated",
                f"Showing top {len(flagged)} of {total_flagged} flagged sessions "
                "(prioritized by compromise secrets, sensitive access, fixture warnings, "
                "PII, then refusals).",
            )
        )
    return tables, flagged, caveats
