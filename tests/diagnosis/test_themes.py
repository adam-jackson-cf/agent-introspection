from __future__ import annotations

import json
from collections.abc import Mapping, Sequence
from datetime import date, timedelta
from typing import Any

import pytest

from agent_introspection.diagnosis import theme_rollups, themes

CANONICAL_PACKET_KEYS = {
    "schema_version",
    "theme_id",
    "title",
    "project_bucket",
    "bucket_class",
    "tier",
    "windows",
    "ae18_baseline",
    "ae19_gate",
    "deterministic_tables",
    "jev_slices",
    "flagged_examples",
    "data_caveats",
}

CANONICAL_AE19_KEYS = {
    "trend_state",
    "priority_route",
    "recent_rate",
    "prior_rate",
    "slope",
    "rate_ratio",
    "wilson_overlap",
    "regime_markers",
    "active_days",
    "total_tasks",
}


def _daily_points(
    start: date,
    baseline_rates: Sequence[tuple[int, int]],
    recent_rates: Sequence[tuple[int, int]],
) -> list[dict[str, Any]]:
    return [
        {
            "date": (start + timedelta(days=idx)).isoformat(),
            "numerator": num,
            "denominator": den,
            "tasks": den,
        }
        for idx, (num, den) in enumerate((*baseline_rates, *recent_rates))
    ]


def _rich_code_bucket() -> themes.BucketData:
    start = date(2026, 10, 1)
    tasks: list[dict[str, Any]] = []
    for day_idx in range(24):
        day = (start + timedelta(days=day_idx)).isoformat()
        tasks.append({
            "task_id": f"t-{day_idx}-a",
            "start_day": day,
            "harness": "claude-code",
            "model": "claude-opus-4-6",
            "effort": "high",
            "task_type": "bugfix",
            "service_tier": "priority" if day_idx % 3 == 0 else "standard",
            "project_bucket": "agent-introspection",
            "is_subagent": 0,
            "verify_depth": "V_UNIT" if day_idx % 2 == 0 else "V_NONE",
            "verified_after_last_edit": 1 if day_idx % 2 == 0 else 0,
            "abandoned_red_verify": 1 if day_idx % 6 == 0 else 0,
            "zero_edit_verify_flakes": 1 if day_idx % 8 == 0 else 0,
            "gate_bypasses": 1 if day_idx == 2 else 0,
            "post_edit_vcs_diff": 1 if day_idx % 2 == 0 else 0,
            "edited_code": 1,
            "edited_source_code": 1,
            "tool_calls": 10,
            "failed_tool_calls": 2 if day_idx % 4 == 0 else 0,
            "mcp_errors": 1 if day_idx % 6 == 0 else 0,
            "edit_mismatch_errors": 1 if day_idx % 5 == 0 else 0,
            "env_failure_calls": 1 if day_idx % 7 == 0 else 0,
            "dominant_error_category": "permission_sandbox"
            if day_idx % 7 == 0
            else "edit_mismatch",
            "has_repeat": 1 if day_idx % 5 == 0 else 0,
            "has_loop": 1 if day_idx == 4 else 0,
            "error_burst_count": 1 if day_idx == 4 else 0,
            "has_error_burst": 1 if day_idx == 4 else 0,
            "duplicate_exact_rereads": 2 if day_idx % 3 == 0 else 0,
            "failure_recovery_seconds": 18.5 if day_idx % 4 == 0 else 0.0,
            "failure_recovery_tokens": 2400.0 if day_idx % 4 == 0 else 0.0,
            "compaction_count": 1 if day_idx % 6 == 0 else 0,
            "inferred_compaction_count": 0,
            "cache_creation_5m_tokens": 5000.0,
            "cache_creation_1h_tokens": 15000.0,
            "cache_cliff": 1 if day_idx % 6 == 0 else 0,
            "min_cache_rate": 0.65 if day_idx % 6 == 0 else 0.92,
            "peak_input_tokens": 90000.0,
            "delegations": 2 if day_idx % 4 == 0 else 0,
            "edit_ping_pong_count": 1 if day_idx == 8 else 0,
            "has_edit_ping_pong": 1 if day_idx == 8 else 0,
            "cost_usd": 10.0 if day_idx == 0 else 1.0,
            "subagent_cost_usd": 0.4 if day_idx % 4 == 0 else 0.0,
            "duration_seconds": 45.0,
            "errored": 1 if day_idx % 6 == 0 else 0,
            "interrupted": 1 if day_idx == 5 else 0,
            "steered": 1 if day_idx == 6 else 0,
            "ended_on_failed_tool": 1 if day_idx == 7 else 0,
            "labelled": 1,
            "classifier_version": 2,
            "corrected_next": 1 if day_idx % 5 == 0 else 0,
            "correction_kind_next": "ignored_instruction"
            if day_idx == 5
            else ("missed_context" if day_idx == 10 else ""),
            "proactive_gap_next": 0.8 if day_idx % 6 == 0 else 0.1,
            "handoff_intent_next": "redirect_fix" if day_idx % 5 == 0 else "approve_continue",
            "prompt_specificity": 1,
            "rework_severity_next": 2 if day_idx == 5 else 0,
            "friction_target_next": (
                "environment_or_tooling"
                if day_idx == 10
                else ("assistant" if day_idx % 5 == 0 else "none")
            ),
            "sidecar_judge_calls": 2,
            "sidecar_judge_seconds": 1.5,
            "sidecar_judge_cost_usd": 0.01,
            "prompt": "RAW SECRET PROMPT token=abc12345 /Users/adam/secret.txt",
        })
    # Add a subagent row that TH-04 MUST exclude from root breakdown
    tasks.append({
        "task_id": "sub-1",
        "start_day": "2026-10-10",
        "harness": "claude-code",
        "model": "claude-haiku-subagent",
        "effort": "low",
        "task_type": "investigate",
        "is_subagent": 1,
        "errored": 1,
        "cost_usd": 0.2,
    })
    return themes.BucketData(
        project_bucket="agent-introspection",
        bucket_class="code_repo",
        tier="A",
        windows={
            "recent_days": 14,
            "baseline_days": 42,
            "start_date": "2026-10-01",
            "end_date": "2026-10-24",
        },
        ae18_baseline={
            "has_agents_md": True,
            "has_claude_md": False,
            "skills_count": 3,
            "total_instruction_bytes": 12400,
            "pre_commit_present": True,
            "ci_present": True,
            "repo_path": "/Users/adam/Projects/work/agent-introspection",
        },
        regime_markers=[
            {
                "date": "2026-10-12",
                "kind": "verifier_added",
                "detail": "Added /Users/adam/repo/checks/run.sh",
            },
            {"date": "2026-10-15", "kind": "model_shift", "detail": "Migrated to claude-opus-4-6"},
        ],
        tasks=tasks,
        tool_calls=[
            {"outcome": "failed", "error_category": "permission_sandbox"},
            {"outcome": "failed", "error_category": "env_missing"},
            {"outcome": "failed", "error_category": "path_not_found"},
            {"outcome": "failed", "error_category": "timeout_oom"},
            {"outcome": "failed", "error_category": "runtime_or_syntax"},
            {"outcome": "succeeded", "error_category": ""},
        ],
        ast_snapshots=[
            {
                "language": "python",
                "is_test_file": True,
                "assertion_count": 0,
                "mock_to_assertion_ratio": 3.0,
                "control_flow_count": 4,
                "sleep_wait_markers": 1,
            },
            {
                "language": "python",
                "is_test_file": False,
                "change_type": "created",
                "sloc_after": 80,
                "cognitive_after": 12,
                "comment_subtypes": {
                    "doc_or_explanatory": 3,
                    "todo_fixme_hack": 1,
                    "suppression_bypass": 2,
                    "narration_boilerplate": 4,
                },
            },
            {
                "language": "typescript",
                "is_test_file": False,
                "change_type": "modified",
                "sloc_delta": 25,
                "cognitive_delta": 5,
                "comment_subtypes": {"doc_or_explanatory": 1},
            },
        ],
        fault_linkages=[
            {
                "commit_ts": "2026-10-05",
                "file_path": "/Users/adam/Projects/src/parser.py",
                "qualified_name": "parse_packet",
                "fault_7d": True,
                "fault_30d": True,
                "monotonic_complexity_ratchet": True,
            },
            {
                "commit_ts": "2026-10-06",
                "file_path": "src/helper.py",
                "qualified_name": "clean_helper",
                "fault_7d": False,
                "fault_30d": False,
                "monotonic_complexity_ratchet": False,
            },
        ],
        hook_events=[
            {"source": "agent-rails", "blocked": True, "cancelled": False, "latency_ms": 42.0},
            {"source": "agent-rails", "blocked": False, "cancelled": False, "latency_ms": 18.0},
            {"source": "jev-guard", "triggered": True, "cancelled": True, "latency_ms": 210.0},
        ],
        error_clusters=[
            {
                "cluster_id": "c-1",
                "count": 7,
                "representative": "EPERM opening /Users/adam/file token=xyz12345",
            },
        ],
        drift_status={"status": "stable", "strata": [{"model": "claude-opus-4-6", "alert": False}]},
        sidecar_judges=[
            {
                "judge_name": "Advisor: jev-scope",
                "calls": 100,
                "seconds": 45.0,
                "cost_usd": 1.25,
                "fire_count": 0,
            },
            {
                "judge_name": "Advisor: complexity-judge",
                "calls": 50,
                "seconds": 20.0,
                "cost_usd": 0.5,
                "fire_count": 5,
            },
        ],
        telemetry_audit={
            "total_tasks": 24,
            "labelled_tasks": 24,
            "v2_labelled_tasks": 24,
            "unattributed_tasks": 1,
            "host_name_fill_rate": 0.42,
        },
        jev_candidates={
            "test_assertion_weakened": [{"item_id": "diff-1", "diff_summary": "Removed assert"}],
        },
    )


def test_all_13_themes_build_valid_schema_complete_packets_and_preserve_p5() -> None:
    assert len(themes.THEME_REGISTRY) == 13
    expected_ids = [f"TH-{i:02d}" for i in range(1, 14)]
    assert list(themes.THEME_REGISTRY) == expected_ids

    packets = themes.build_bucket_theme_packets(_rich_code_bucket())
    assert [p["theme_id"] for p in packets] == expected_ids

    for packet in packets:
        assert set(packet) == CANONICAL_PACKET_KEYS
        assert packet["schema_version"] == themes.THEME_PACKET_SCHEMA_VERSION
        assert packet["project_bucket"] == "agent-introspection"
        assert packet["bucket_class"] == "code_repo"
        assert packet["tier"] == "A"
        assert set(packet["ae19_gate"]) == CANONICAL_AE19_KEYS
        expected_markers = 0 if packet["theme_id"] == "TH-08" else 2
        assert len(packet["ae19_gate"]["regime_markers"]) == expected_markers
        assert packet["deterministic_tables"]["applicable"] is True
        assert packet["jev_slices"] == []  # opt-in only!

        serialized = json.dumps(packet)
        assert "RAW SECRET PROMPT" not in serialized
        assert "abc12345" not in serialized
        assert "xyz12345" not in serialized
        assert "/Users/adam" not in serialized


def test_themes_th01_through_th06_deterministic_tables() -> None:
    by_id = {p["theme_id"]: p for p in themes.build_bucket_theme_packets(_rich_code_bucket())}

    th01 = by_id["TH-01"]["deterministic_tables"]
    assert th01["flakes_and_abandoned"]["zero_edit_verify_flakes"] == 3
    assert th01["flakes_and_abandoned"]["abandoned_red_verify_count"] == 4
    assert th01["test_ast_quality"]["zero_assertion_tests"] == 1
    assert th01["test_ast_quality"]["avg_mock_to_assertion_ratio"] == pytest.approx(3.0)

    th02 = by_id["TH-02"]["deterministic_tables"]
    assert th02["governance_footprint"]["has_agents_md"] is True
    assert th02["instruction_compliance"]["ignored_instruction_count"] == 1
    assert th02["post_compaction_drift"]["compacted_tasks"] == 4

    th03 = by_id["TH-03"]["deterministic_tables"]
    assert th03["retry_and_burst_metrics"]["error_burst_count"] == 1
    assert th03["retry_and_burst_metrics"]["duplicate_exact_rereads"] == 16
    assert th03["failure_recovery_cost"]["tasks_with_recovery_cost"] == 6
    assert th03["error_clustering"]["cluster_count"] == 1

    th04 = by_id["TH-04"]["deterministic_tables"]
    assert th04["root_only_filter"] == {"root_tasks": 24, "excluded_subagent_rows": 1}
    models = {row["model"] for row in th04["stratum_breakdown"]}
    assert models == {"claude-opus-4-6"}
    assert "claude-haiku-subagent" not in models
    assert th04["drift_status"]["status"] == "stable"

    th05 = by_id["TH-05"]["deterministic_tables"]
    assert th05["cache_ttl_volume"]["ttl_1h_share"] == pytest.approx(0.75)
    assert th05["cache_cliffs"]["cache_cliff_count"] == 4

    th06 = by_id["TH-06"]["deterministic_tables"]
    assert th06["delegation_rates"]["delegated_tasks"] == 6
    assert th06["file_collisions_and_ping_pong"]["file_collisions"] is None
    assert any(c["code"] == "file_collisions_unavailable" for c in by_id["TH-06"]["data_caveats"])
    assert th06["file_collisions_and_ping_pong"]["edit_ping_pong_count"] == 1
    assert th06["subagent_usd_share"]["subagent_cost_usd"] == pytest.approx(2.6)


def test_themes_th07_through_th12_deterministic_tables() -> None:
    by_id = {p["theme_id"]: p for p in themes.build_bucket_theme_packets(_rich_code_bucket())}

    th07 = by_id["TH-07"]["deterministic_tables"]
    assert th07["friction_target_split"]["assistant"] == 4
    assert th07["friction_target_split"]["environment_or_tooling"] == 1
    assert th07["v2_label_rates"]["handoff_intent_distribution"]["redirect_fix"] == 5

    th08 = by_id["TH-08"]["deterministic_tables"]
    langs = {row["language"]: row for row in th08["ast_by_language"]}
    assert langs["python"]["created_count"] == 1
    assert langs["typescript"]["modified_avg_cognitive_delta"] == pytest.approx(5.0)
    assert th08["comment_subtypes"]["suppression_bypass"] == 2
    assert th08["fault_linkage_and_ratcheting"]["fault_7d_rate"] == pytest.approx(0.5)
    assert th08["fault_linkage_and_ratcheting"]["monotonic_complexity_ratchet_count"] == 1

    th09 = by_id["TH-09"]["deterministic_tables"]
    assert 0.0 < th09["spend_concentration"]["gini_coefficient"] < 1.0
    tiers = {row["service_tier"] for row in th09["service_tier_breakdown"]}
    assert {"priority", "standard"} <= tiers

    th10 = by_id["TH-10"]["deterministic_tables"]
    assert th10["gate_and_diff_hygiene"]["gate_bypasses"] == 1
    hooks = {row["hook_source"]: row for row in th10["hook_trigger_and_latency"]}
    assert hooks["agent-rails"]["invocations"] == 2
    assert hooks["jev-guard"]["cancelled_count"] == 1

    th11 = by_id["TH-11"]["deterministic_tables"]
    env_cats = {row["category"]: row["count"] for row in th11["env_error_breakdown"]}
    assert env_cats == {
        "env_missing": 1,
        "permission_sandbox": 1,
        "path_not_found": 1,
        "timeout_oom": 1,
    }

    th12 = by_id["TH-12"]["deterministic_tables"]
    assert th12["labeler_v2_coverage"]["v2_coverage_rate"] == pytest.approx(1.0)
    assert th12["attribution_integrity"]["unattributed_rate"] == pytest.approx(1 / 24, abs=1e-4)
    assert th12["sidecar_judges"]["calls"] == 150
    assert th12["sidecar_judges"]["fire_rate"] == pytest.approx(5 / 150, abs=1e-4)
    assert by_id["TH-12"]["flagged_examples"][0]["judge_name"] == "Advisor: jev-scope"


def test_tier_c_non_code_bucket_receives_not_applicable_caveats() -> None:
    docs_bucket = {
        "project_bucket": "project-planning",
        "bucket_class": "docs_planning",
        "tier": "C",
        "tasks": [{"task_id": "d1", "start_day": "2026-11-01", "cost_usd": 1.2, "tool_calls": 4}],
        "extra_caveats": ["Prose-only planning docs bucket."],
    }
    for code_theme in ("TH-01", "TH-08", "TH-10"):
        packet = themes.build_theme_packet(code_theme, docs_bucket)
        assert packet["tier"] == "C"
        assert packet["deterministic_tables"]["applicable"] is False
        assert packet["ae19_gate"]["priority_route"] == "not_applicable"
        assert any(c["code"] == "not_applicable" for c in packet["data_caveats"])

    # Non-code themes stay applicable on Tier C
    cost_packet = themes.build_theme_packet("TH-09", docs_bucket)
    assert cost_packet["deterministic_tables"]["applicable"] is True
    assert not any(c["code"] == "not_applicable" for c in cost_packet["data_caveats"])


def test_gini_coefficient_exact_math() -> None:
    assert themes.gini_coefficient([]) == pytest.approx(0.0)
    assert themes.gini_coefficient([42.0]) == pytest.approx(0.0)
    assert themes.gini_coefficient([0.0, 0.0, 0.0]) == pytest.approx(0.0)
    assert themes.gini_coefficient([10.0, 10.0, 10.0, 10.0]) == pytest.approx(0.0)
    assert themes.gini_coefficient([0.0, 0.0, 0.0, 100.0]) == pytest.approx(0.75)
    assert themes.gini_coefficient([1.0, 2.0, 3.0, 4.0]) == pytest.approx(0.25)


@pytest.mark.parametrize(
    ("baseline", "recent", "lower_is_better", "expected_state", "expected_route"),
    [
        ([(1, 2)] * 5, [(1, 2)] * 3, True, "insufficient_history", "hold_low_n"),
        ([(8, 10)] * 20, [(0, 10)] * 14, True, "improving_resolved", "replicate_lever"),
        ([(8, 10)] * 20, [(4, 10)] * 14, True, "improving_partial", "monitor_rollout"),
        ([(3, 10)] * 20, [(3, 10)] * 14, True, "persistent_flat", "active_gap"),
        ([(1, 10)] * 20, [(7, 10)] * 14, True, "worsening_emerging", "active_gap"),
        (
            [(0, 10)] * 20,
            [(0, 10)] * 5 + [(15, 15)] + [(0, 10)] * 8,
            True,
            "episodic_spike",
            "incident_guard",
        ),
        ([(2, 10)] * 20, [(10, 10)] * 14, False, "improving_resolved", "replicate_lever"),
    ],
)
def test_default_trend_gate_classifies_all_ae19_states(
    baseline: list[tuple[int, int]],
    recent: list[tuple[int, int]],
    lower_is_better: bool,
    expected_state: str,
    expected_route: str,
) -> None:
    from agent_introspection.diagnosis import trends

    points = _daily_points(date(2026, 9, 1), baseline, recent)
    result = themes.default_trend_gate(points, lower_is_better=lower_is_better)
    canonical = trends.classify_trend(
        points,
        metric_kind="rate",
        lower_is_better=lower_is_better,
        window_mode="active_days",
    )
    assert result == canonical
    assert result["trend_state"] == expected_state
    assert result["priority_route"] == expected_route
    assert themes.PRIORITY_ROUTES is trends.PRIORITY_ROUTES
    assert themes.TREND_PRIORITY_ROUTES is trends.PRIORITY_ROUTES


def test_custom_trend_gate_opt_in_jev_runner_and_build_all_buckets() -> None:
    gate_calls: list[tuple[int, bool]] = []

    def fake_trends_classify(
        daily_points: Sequence[Mapping[str, Any]],
        *,
        lower_is_better: bool = True,
        regime_markers: Sequence[Mapping[str, Any]] = (),
        recent_days: int = 14,
        baseline_days: int = 42,
    ) -> dict[str, Any]:
        gate_calls.append((len(daily_points), lower_is_better))
        return {
            "trend_state": "worsening_emerging",
            "slope": 0.042,
            "rate_ratio": 2.1,
            "wilson_overlap": False,
            "regime_markers": list(regime_markers),
            "active_days": recent_days + baseline_days,
            "total_tasks": 100,
        }

    jev_calls: list[str] = []

    def fake_jev_runner(action_id: str, items: Sequence[Mapping[str, Any]]) -> dict[str, Any]:
        jev_calls.append(action_id)
        return {
            "action_id": action_id,
            "evaluated": len(items),
            "diff_summary": "must be stripped by P5",
            "flagged": 1,
        }

    bucket = _rich_code_bucket()
    all_packets = themes.build_all_theme_packets(
        [bucket, {"project_bucket": "resume", "tasks": []}],
        theme_ids=("TH-01", "TH-09"),
        trend_gate=fake_trends_classify,
        jev_runner=fake_jev_runner,
    )
    assert set(all_packets) == {"agent-introspection", "resume"}
    assert len(gate_calls) == 4
    assert jev_calls == ["test_assertion_weakened"]

    th01 = all_packets["agent-introspection"][0]
    assert th01["ae19_gate"]["trend_state"] == "worsening_emerging"
    assert th01["ae19_gate"]["priority_route"] == "active_gap"
    assert th01["ae19_gate"]["slope"] == pytest.approx(0.042)
    assert len(th01["jev_slices"]) == 1
    assert "diff_summary" not in th01["jev_slices"][0]

    resume_th01 = all_packets["resume"][0]
    assert resume_th01["bucket_class"] == "docs_planning"
    assert resume_th01["tier"] == "C"
    assert resume_th01["ae19_gate"]["priority_route"] == "not_applicable"

    with pytest.raises(ValueError, match="unknown theme_id"):
        themes.build_theme_packet("TH-99", bucket)


def test_sparse_code_bucket_emits_caveats_and_uses_task_fallbacks() -> None:
    sparse = {
        "project_bucket": "scout",
        "tasks": [
            {
                "task_id": "s1",
                "start_ts": "2026-11-01T10:00:00Z",
                "tool_calls": 5,
                "failed_tool_calls": 2,
                "dominant_error_category": "env_missing",
                "env_failure_calls": 2,
                "sidecar_judge_calls": 3,
                "sidecar_judge_seconds": 1.2,
                "sidecar_judge_cost_usd": 0.02,
            }
        ],
        "daily_series": {
            "TH-03": [
                {"date": f"2026-10-{d:02d}", "numerator": 1, "denominator": 5, "tasks": 5}
                for d in range(1, 21)
            ]
        },
        "jev_slices": {"TH-01": [{"action_id": "test_assertion_weakened", "evaluated": 2}]},
        "extra_caveats": [{"code": "partial_window", "severity": "info", "message": "Subset"}],
    }
    by_id = {p["theme_id"]: p for p in themes.build_bucket_theme_packets(sparse)}

    assert any(c["code"] == "missing_ae15_test_ast" for c in by_id["TH-01"]["data_caveats"])
    assert len(by_id["TH-01"]["jev_slices"]) == 1
    assert any(c["code"] == "missing_ae18_baseline" for c in by_id["TH-02"]["data_caveats"])
    assert any(c["code"] == "missing_drift_status" for c in by_id["TH-04"]["data_caveats"])
    assert any(c["code"] == "missing_ae15_ast" for c in by_id["TH-08"]["data_caveats"])
    assert any(c["code"] == "missing_ae16_faults" for c in by_id["TH-08"]["data_caveats"])
    assert by_id["TH-03"]["ae19_gate"]["active_days"] == 20
    assert by_id["TH-03"]["deterministic_tables"]["error_category_pareto"][0]["count"] == 2
    th11_cats = {
        row["category"]: row["count"]
        for row in by_id["TH-11"]["deterministic_tables"]["env_error_breakdown"]
    }
    assert th11_cats["env_missing"] == 2
    assert by_id["TH-12"]["deterministic_tables"]["sidecar_judges"]["calls"] == 3
    th12_cov = by_id["TH-12"]["deterministic_tables"]["labeler_v2_coverage"]
    assert th12_cov["v2_labelled_tasks"] is None
    assert th12_cov["v2_coverage_rate"] is None
    assert any(c["code"] == "missing_classifier_provenance" for c in by_id["TH-12"]["data_caveats"])


def test_th09_fractional_spend_and_th12_provenance_variants() -> None:
    start = date(2026, 9, 1)
    spend_tasks: list[dict[str, Any]] = []
    for day_idx in range(40):
        day = (start + timedelta(days=day_idx)).isoformat()
        if day_idx < 26:
            spend_tasks.append({
                "task_id": f"e-{day_idx}",
                "start_day": day,
                "cost_usd": 0.10,
                "errored": 1,
            })
            spend_tasks.append({
                "task_id": f"c-{day_idx}",
                "start_day": day,
                "cost_usd": 0.30,
                "errored": 0,
            })
        else:
            spend_tasks.append({
                "task_id": f"e1-{day_idx}",
                "start_day": day,
                "cost_usd": 0.20,
                "errored": 1,
            })
            spend_tasks.append({
                "task_id": f"e2-{day_idx}",
                "start_day": day,
                "cost_usd": 0.20,
                "errored": 1,
            })

    bucket = themes.BucketData(project_bucket="demo", tasks=spend_tasks)
    pkt_default = themes.build_theme_packet("TH-09", bucket)
    assert pkt_default["ae19_gate"]["trend_state"] == "worsening_emerging"
    assert pkt_default["ae19_gate"]["priority_route"] == "active_gap"
    assert pkt_default["ae19_gate"]["rate_ratio"] == pytest.approx(4.0)
    assert pkt_default["ae19_gate"]["active_days"] == 40
    assert pkt_default["ae19_gate"]["total_tasks"] == 80

    pkt_trends = themes.build_theme_packet(
        "TH-09", bucket, trend_gate=themes.make_trend_gate("active_days")
    )
    assert pkt_default["ae19_gate"] == pkt_trends["ae19_gate"]
    assert pkt_trends["ae19_gate"]["wilson_overlap"] is False

    # TH-12: known v1 tasks report exact 0.0% without missing-provenance caveat.
    v1_pkt = themes.build_theme_packet(
        "TH-12",
        {
            "project_bucket": "demo",
            "tasks": [
                {"task_id": "t1", "start_day": "2026-10-01", "labelled": 1, "classifier_version": 1}
            ],
        },
    )
    v1_cov = v1_pkt["deterministic_tables"]["labeler_v2_coverage"]
    assert v1_cov["v2_labelled_tasks"] == 0
    assert v1_cov["v2_coverage_rate"] == pytest.approx(0.0)
    assert not any(c["code"] == "missing_classifier_provenance" for c in v1_pkt["data_caveats"])

    # TH-12: real telemetry_audit reports v2, question_version, and friction_target rates.
    audit_pkt = themes.build_theme_packet(
        "TH-12",
        {
            "project_bucket": "demo",
            "telemetry_audit": {
                "total_tasks": 20,
                "labelled_tasks": 20,
                "v2_labelled_tasks": 15,
                "question_version_tasks": 15,
                "friction_target_tasks": 10,
                "unattributed_tasks": 0,
            },
        },
    )
    audit_cov = audit_pkt["deterministic_tables"]["labeler_v2_coverage"]
    assert audit_cov["v2_labelled_tasks"] == 15
    assert audit_cov["v2_coverage_rate"] == pytest.approx(0.75)
    assert audit_cov["question_version_coverage_rate"] == pytest.approx(0.75)
    assert audit_cov["friction_target_coverage_rate"] == pytest.approx(0.5)
    assert not any(c["code"] == "missing_classifier_provenance" for c in audit_pkt["data_caveats"])


def test_th06_daily_rate_uses_delegating_tasks_only() -> None:
    start = date(2026, 9, 1)
    tasks: list[dict[str, Any]] = []
    for day_idx in range(34):
        day = (start + timedelta(days=day_idx)).isoformat()
        # 2 delegating tasks per day (1 errored, 1 clean -> steady 50% error rate)
        tasks.append({
            "task_id": f"del-err-{day_idx}",
            "start_day": day,
            "delegations": 2,
            "errored": 1,
        })
        tasks.append({
            "task_id": f"del-ok-{day_idx}",
            "start_day": day,
            "has_delegation": True,
            "errored": 0,
        })
        # Single-agent volume jumps 10x in recent window; must NOT dilute TH-06 rate
        single_count = 1 if day_idx < 20 else 10
        for slot in range(single_count):
            tasks.append({
                "task_id": f"single-{day_idx}-{slot}",
                "start_day": day,
                "delegations": 0,
                "errored": 0,
            })
    # Day with only single-agent tasks should not be counted as an active delegation day
    tasks.append({
        "task_id": "single-only-day",
        "start_day": (start + timedelta(days=34)).isoformat(),
        "delegations": 0,
        "errored": 1,
    })

    bucket = themes.BucketData(project_bucket="demo", tasks=tasks)
    pkt = themes.build_theme_packet("TH-06", bucket)
    gate = pkt["ae19_gate"]
    assert gate["active_days"] == 34
    assert gate["total_tasks"] == 68
    assert gate["trend_state"] == "persistent_flat"
    assert gate["rate_ratio"] == pytest.approx(1.0)
    rates = pkt["deterministic_tables"]["delegation_rates"]
    assert rates["delegated_tasks"] == 68
    assert rates["delegated_error_rate"] == pytest.approx(0.5)


def test_th06_single_agent_cohort_excludes_subagent_rows() -> None:
    tasks = [
        {"task_id": "root", "delegations": 1, "errored": 0},
        {"task_id": "child", "is_subagent": 1, "errored": 1},
        {"task_id": "solo", "delegations": 0, "errored": 0},
    ]
    pkt = themes.build_theme_packet("TH-06", themes.BucketData(project_bucket="demo", tasks=tasks))
    rates = pkt["deterministic_tables"]["delegation_rates"]
    assert rates["total_tasks"] == 2
    assert rates["delegation_rate"] == pytest.approx(0.5)
    assert rates["single_agent_error_rate"] == pytest.approx(0.0)


def test_th08_excludes_incomplete_followup_windows_for_always_faulty_entity() -> None:
    start = date(2026, 10, 1)
    cutoff = "2026-11-10T00:00:00Z"
    faults: list[dict[str, Any]] = []
    # 40 consecutive daily commits where every commit causes a fault 3 days later.
    # For commits on days 37..39 (Nov 7..9), 3 days have not elapsed before cutoff,
    # so their fault_7d is still False; commits on days 34..39 (Nov 4..9) have incomplete
    # 7d follow-up windows and must be excluded from both 7d rate and AE-19 trend!
    for day_idx in range(40):
        commit_day = start + timedelta(days=day_idx)
        commit_ts = f"{commit_day.isoformat()}T12:00:00Z"
        fault_observed_before_cutoff = day_idx <= 36
        faults.append({
            "commit_sha": f"sha-{day_idx:02d}",
            "commit_ts": commit_ts,
            "file_path": "src/flaky.py",
            "qualified_name": "run",
            "fault_7d": fault_observed_before_cutoff,
            "fault_30d": fault_observed_before_cutoff,
            "monotonic_complexity_ratchet": False,
        })

    # Without observation_cutoff, right-censored commits would create a fake downward drop.
    uncensored_pkt = themes.build_theme_packet(
        "TH-08",
        themes.BucketData(project_bucket="demo", fault_linkages=faults),
    )
    assert (
        uncensored_pkt["deterministic_tables"]["fault_linkage_and_ratcheting"]["fault_7d_rate"]
        < 1.0
    )

    # With observation_cutoff, incomplete windows are excluded so rate stays 1.0 and flat.
    pkt = themes.build_theme_packet(
        "TH-08",
        themes.BucketData(
            project_bucket="demo",
            fault_linkages=faults,
            fault_observation_cutoff=cutoff,
        ),
    )
    table = pkt["deterministic_tables"]["fault_linkage_and_ratcheting"]
    assert table["observation_cutoff"] == cutoff
    assert table["linked_entities"] == 40
    # Oct 1..Nov 2 at 12:00Z + 7d <= Nov 10 00:00Z => 33 eligible, 7 excluded
    assert table["eligible_7d_entities"] == 33
    assert table["excluded_7d_entities"] == 7
    assert table["excluded_7d_commits"] == 7
    assert table["fault_7d_count"] == 33
    assert table["fault_7d_rate"] == pytest.approx(1.0)
    # Oct 1..Oct 10 at 12:00Z + 30d <= Nov 10 00:00Z => 10 eligible, 30 excluded
    assert table["eligible_30d_entities"] == 10
    assert table["excluded_30d_entities"] == 30
    assert table["excluded_30d_commits"] == 30
    assert table["fault_30d_count"] == 10
    assert table["fault_30d_rate"] == pytest.approx(1.0)

    gate = pkt["ae19_gate"]
    assert gate["active_days"] == 33
    assert gate["total_tasks"] == 33
    assert gate["trend_state"] == "persistent_flat"
    assert gate["rate_ratio"] == pytest.approx(1.0)

    caveat = next(c for c in pkt["data_caveats"] if c["code"] == "ae16_incomplete_windows")
    assert "7 commit(s)" in caveat["message"]
    assert "30 commit(s)" in caveat["message"]


def test_th08_trend_ignores_history_outside_telemetry_coverage() -> None:
    start = date(2026, 6, 1)

    def faults(*, covered: bool) -> list[dict[str, Any]]:
        return [
            {
                "commit_sha": f"sha-{day_idx:02d}",
                "commit_ts": f"{(start + timedelta(days=day_idx)).isoformat()}T12:00:00Z",
                "file_path": "src/app.py",
                "qualified_name": "run",
                "fault_7d": False,
                "fault_30d": False,
                "monotonic_complexity_ratchet": False,
                "telemetry_covered": covered,
            }
            for day_idx in range(40)
        ]

    def th08(rows: list[dict[str, Any]]) -> dict[str, Any]:
        return themes.build_theme_packet(
            "TH-08",
            themes.BucketData(
                project_bucket="demo",
                fault_linkages=rows,
                fault_observation_cutoff="2026-11-10T00:00:00Z",
            ),
        )

    assert th08(faults(covered=True))["ae19_gate"]["active_days"] == 40

    pkt = th08(faults(covered=False))
    gate = pkt["ae19_gate"]
    assert gate["active_days"] == 0
    assert gate["trend_state"] == "insufficient_history"
    table = pkt["deterministic_tables"]["fault_linkage_and_ratcheting"]
    assert table["telemetry_uncovered_entities"] == 40
    assert table["eligible_7d_entities"] == 0
    assert table["fault_7d_rate"] is None


def test_th08_without_fault_linkages_does_not_trend_on_task_errors() -> None:
    start = date(2026, 9, 1)
    tasks = [
        {
            "task_id": f"t{day_idx}-{n}",
            "start_ts": f"{(start + timedelta(days=day_idx)).isoformat()}T10:00:00Z",
            "errored": 1 if day_idx < 20 and n < 8 else 0,
        }
        for day_idx in range(34)
        for n in range(10)
    ]
    packets = {
        p["theme_id"]: p
        for p in themes.build_bucket_theme_packets(
            {"project_bucket": "demo", "tasks": tasks}, theme_ids=("TH-04", "TH-08")
        )
    }

    assert packets["TH-04"]["ae19_gate"]["trend_state"] == "improving_resolved"
    gate = packets["TH-08"]["ae19_gate"]
    assert gate["trend_state"] == "insufficient_history"
    assert gate["active_days"] == 0
    assert gate["priority_route"] != "replicate_lever"


def test_unknown_tool_outcomes_are_not_counted_as_failures() -> None:
    bucket = {
        "project_bucket": "demo",
        "tool_calls": [
            {"outcome": "unknown", "error_category": "env_missing"},
            {"outcome": "unknown", "error_category": ""},
            {"outcome": "failed", "error_category": "env_missing"},
            {"outcome": "succeeded", "error_category": ""},
        ],
    }
    packets = {
        p["theme_id"]: p
        for p in themes.build_bucket_theme_packets(bucket, theme_ids=("TH-03", "TH-11"))
    }
    th03 = packets["TH-03"]["deterministic_tables"]
    assert th03["error_category_pareto"] == [
        {"error_category": "env_missing", "count": 1, "share": 1.0}
    ]
    assert th03["unknown_outcome_calls"] == 2
    env_counts = {
        row["category"]: row["count"]
        for row in packets["TH-11"]["deterministic_tables"]["env_error_breakdown"]
    }
    assert env_counts["env_missing"] == 1


def test_th07_unlabelled_recent_tasks_do_not_read_as_resolved() -> None:
    start = date(2026, 9, 1)
    tasks: list[dict[str, Any]] = []
    for day_idx in range(56):
        day = (start + timedelta(days=day_idx)).isoformat()
        for n in range(4):
            tasks.append({
                "task_id": f"t{day_idx}-{n}",
                "start_day": day,
                "friction_target_next": "assistant",
                "corrected_next": (1 if n < 2 else 0) if day_idx < 42 else None,
            })
    pkt = themes.build_theme_packet("TH-07", themes.BucketData(project_bucket="demo", tasks=tasks))
    gate = pkt["ae19_gate"]
    assert gate["trend_state"] != "improving_resolved"
    assert gate["priority_route"] != "replicate_lever"
    assert gate["active_days"] == 42
    assert gate["total_tasks"] == 168
    rates = pkt["deterministic_tables"]["v2_label_rates"]
    assert rates["total_tasks"] == 224
    assert rates["correction_labelled_tasks"] == 168
    assert rates["correction_rate"] == pytest.approx(0.5)


def test_th02_unlabelled_recent_tasks_do_not_read_as_resolved() -> None:
    start = date(2026, 9, 1)
    tasks = [
        {
            "task_id": f"t{day_idx}-{n}",
            "start_day": (start + timedelta(days=day_idx)).isoformat(),
            "corrected_next": (1 if n < 2 else 0) if day_idx < 42 else None,
            "correction_kind_next": "ignored_instruction" if day_idx < 42 and n < 2 else "",
        }
        for day_idx in range(56)
        for n in range(4)
    ]
    pkt = themes.build_theme_packet("TH-02", themes.BucketData(project_bucket="demo", tasks=tasks))
    gate = pkt["ae19_gate"]
    assert gate["trend_state"] != "improving_resolved"
    assert gate["priority_route"] != "replicate_lever"
    assert gate["total_tasks"] == 168
    drift = pkt["deterministic_tables"]["post_compaction_drift"]
    assert drift["non_compacted_ignored_instruction_rate"] == pytest.approx(0.5)


def test_th02_instruction_compliance_uses_next_label_population() -> None:
    tasks = [
        {"task_id": "cur-only", "labelled": 1, "corrected_next": None},
        {"task_id": "neither", "labelled": 0, "corrected_next": None},
        {"task_id": "clean", "labelled": 1, "corrected_next": 0},
        {
            "task_id": "next-ignored",
            "labelled": 0,
            "corrected_next": 1,
            "correction_kind_next": "ignored_instruction",
        },
        {
            "task_id": "next-missed",
            "labelled": 0,
            "corrected_next": 1,
            "correction_kind_next": "missed_context",
        },
    ]
    pkt = themes.build_theme_packet("TH-02", themes.BucketData(project_bucket="demo", tasks=tasks))
    compliance = pkt["deterministic_tables"]["instruction_compliance"]
    assert compliance["evaluated_tasks"] == 3
    assert compliance["ignored_instruction_rate"] == pytest.approx(1 / 3, abs=1e-4)
    assert compliance["missed_context_rate"] == pytest.approx(1 / 3, abs=1e-4)

    unobserved = [{"task_id": f"t{n}", "labelled": 0, "corrected_next": None} for n in range(3)]
    pkt = themes.build_theme_packet(
        "TH-02", themes.BucketData(project_bucket="demo", tasks=unobserved)
    )
    compliance = pkt["deterministic_tables"]["instruction_compliance"]
    assert compliance["evaluated_tasks"] == 0
    assert compliance["ignored_instruction_rate"] is None


def test_th07_and_th11_use_only_next_outcome_labels_not_incoming_prompt_labels() -> None:
    tasks = [
        # Unlabelled outgoing turn with incoming friction_target='assistant' and
        # handoff_intent='redirect_fix': must NOT be attributed as causing friction!
        {
            "task_id": "t-incoming-only",
            "start_day": "2026-10-01",
            "labelled": 1,
            "corrected_next": None,
            "friction_target": "assistant",
            "friction_target_next": "",
            "handoff_intent": "redirect_fix",
            "handoff_intent_next": "",
            "rework_severity_next": 0,
            "proactive_gap_next": None,
        },
        # Corrected turn with v1 next label (friction_target_next="") but incoming
        # friction_target="environment_or_tooling": incoming label must NOT suppress
        # assistant correction in TH-07 nor count as env friction in TH-11.
        {
            "task_id": "t-v1-corrected",
            "start_day": "2026-10-02",
            "labelled": 1,
            "corrected_next": 1,
            "correction_kind_next": "missed_context",
            "friction_target": "environment_or_tooling",
            "friction_target_next": "",
            "handoff_intent": "redirect_fix",
            "handoff_intent_next": "redirect_fix",
            "rework_severity_next": 2,
            "proactive_gap_next": 0.7,
        },
        # Clean v2-labelled outgoing turn with explicit friction_target_next='none'.
        {
            "task_id": "t-v2-clean",
            "start_day": "2026-10-03",
            "labelled": 1,
            "corrected_next": 0,
            "friction_target": "assistant",
            "friction_target_next": "none",
            "handoff_intent": "redirect_fix",
            "handoff_intent_next": "approve_continue",
            "rework_severity_next": 0,
            "proactive_gap_next": 0.1,
        },
    ]
    packets = {
        p["theme_id"]: p
        for p in themes.build_bucket_theme_packets(
            {"project_bucket": "demo", "tasks": tasks},
            theme_ids=("TH-07", "TH-11"),
        )
    }

    th07 = packets["TH-07"]
    split = th07["deterministic_tables"]["friction_target_split"]
    assert split["labelled_tasks"] == 1
    assert split["assistant"] == 0
    assert split["environment_or_tooling"] == 0
    assert split["none"] == 1

    rates = th07["deterministic_tables"]["v2_label_rates"]
    assert rates["total_tasks"] == 3
    assert rates["correction_labelled_tasks"] == 2
    assert rates["proactive_gap_labelled_tasks"] == 2
    assert rates["handoff_intent_labelled_tasks"] == 2
    assert rates["handoff_intent_distribution"] == {
        "approve_continue": 1,
        "redirect_fix": 1,
    }
    assert rates["rework_severity_labelled_tasks"] == 2
    assert rates["rework_severity_distribution"] == {"0": 1, "2": 1}

    # t-v1-corrected must be flagged (not masked by incoming environment_or_tooling).
    assert [ex["task_id"] for ex in th07["flagged_examples"]] == ["t-v1-corrected"]
    assert th07["flagged_examples"][0]["friction_target"] == ""

    # TH-11 must NOT count incoming friction_target="environment_or_tooling".
    th11_env = packets["TH-11"]["deterministic_tables"]["env_friction_impact"]
    assert th11_env["environment_friction_label_count"] == 0


def _th_gate(theme_id: str, tasks: list[dict[str, Any]]) -> Any:
    pkt = themes.build_theme_packet(theme_id, themes.BucketData(project_bucket="demo", tasks=tasks))
    return pkt["ae19_gate"]


def test_th03_conversational_task_volume_does_not_change_tool_failure_trend() -> None:
    start = date(2026, 9, 1)
    tasks: list[dict[str, Any]] = []
    for day_idx in range(56):
        day = (start + timedelta(days=day_idx)).isoformat()
        tasks.extend(
            {
                "task_id": f"tool-{day_idx}-{n}",
                "start_day": day,
                "tool_calls": 1,
                "failed_tool_calls": 1,
            }
            for n in range(4)
        )
    baseline = _th_gate("TH-03", tasks)
    chatty = list(tasks)
    for day_idx in range(42, 56):
        day = (start + timedelta(days=day_idx)).isoformat()
        chatty.extend(
            {"task_id": f"chat-{day_idx}-{n}", "start_day": day, "tool_calls": 0} for n in range(9)
        )
    gate = _th_gate("TH-03", chatty)
    assert gate["trend_state"] == baseline["trend_state"]
    assert gate["priority_route"] == baseline["priority_route"]
    assert gate["total_tasks"] == 224
    assert not gate["trend_state"].startswith("improving")


def test_th03_unknown_recent_outcomes_cannot_imply_resolution() -> None:
    start = date(2026, 9, 1)
    tasks: list[dict[str, Any]] = []
    for day_idx in range(56):
        recent = day_idx >= 42
        day = (start + timedelta(days=day_idx)).isoformat()
        tasks.extend(
            {
                "task_id": f"tool-{day_idx}-{n}",
                "start_day": day,
                "tool_calls": 10,
                "failed_tool_calls": 0 if recent else 1,
                "unknown_outcome_calls": 10 if recent else 0,
            }
            for n in range(4)
        )
    gate = _th_gate("TH-03", tasks)
    assert not gate["trend_state"].startswith("improving")
    assert gate["rate_ratio"] != 0


def test_th07_external_or_user_corrections_are_not_assistant_attributed() -> None:
    start = date(2026, 9, 1)
    tasks: list[dict[str, Any]] = []
    for day_idx in range(56):
        day = (start + timedelta(days=day_idx)).isoformat()
        target = "external_or_user" if day_idx < 42 else "assistant"
        tasks.extend(
            {
                "task_id": f"t{day_idx}-{n}",
                "start_day": day,
                "corrected_next": 1 if n < 2 else 0,
                "friction_target_next": target if n < 2 else "none",
            }
            for n in range(4)
        )
    gate = _th_gate("TH-07", tasks)
    assert gate["trend_state"] in {"worsening_emerging", "episodic_spike"}

    flagged_tasks = [
        {"task_id": "ext", "corrected_next": 1, "friction_target_next": "external_or_user"},
        {"task_id": "env", "corrected_next": 1, "friction_target_next": "environment_or_tooling"},
        {"task_id": "asst", "corrected_next": 1, "friction_target_next": "assistant"},
        {"task_id": "unattributed", "corrected_next": 1, "friction_target_next": ""},
    ]
    pkt = themes.build_theme_packet(
        "TH-07", themes.BucketData(project_bucket="demo", tasks=flagged_tasks)
    )
    assert [ex["task_id"] for ex in pkt["flagged_examples"]] == ["asst", "unattributed"]


def test_th10_omits_missing_hook_latencies_from_percentiles() -> None:
    from agent_introspection.diagnosis import theme_runner

    extracted = theme_runner._hook_events_from_extract(
        {
            "bridges": {
                "agent_rails": {
                    "events": [
                        {"rule_id": "lint", "decision": "allow", "project_bucket": "demo"},
                        {
                            "rule_id": "lint",
                            "decision": "block",
                            "project_bucket": "demo",
                            "latency_ms": 100.0,
                        },
                        {
                            "rule_id": "lint",
                            "decision": "allow",
                            "project_bucket": "demo",
                            "latency_ms": 200.0,
                        },
                        {"rule_id": "untimed", "decision": "allow", "project_bucket": "demo"},
                        {
                            "rule_id": "zero_ms",
                            "decision": "allow",
                            "project_bucket": "demo",
                            "latency_ms": 0.0,
                        },
                    ]
                },
                "jev_guard": {
                    "events": [
                        {"policy": "p1", "decision": "allow", "project_bucket": "demo"},
                    ]
                },
            }
        },
        "demo",
        "demo",
    )
    assert extracted[0]["latency_ms"] is None
    assert extracted[4]["latency_ms"] == pytest.approx(0.0)
    assert extracted[5]["latency_ms"] is None

    pkt = themes.build_theme_packet(
        "TH-10", themes.BucketData(project_bucket="demo", hook_events=extracted)
    )
    rows = {r["hook_source"]: r for r in pkt["deterministic_tables"]["hook_trigger_and_latency"]}
    assert rows["agent_rails:lint"]["invocations"] == 3
    assert rows["agent_rails:lint"]["p50_latency_ms"] == pytest.approx(150.0)
    assert rows["agent_rails:lint"]["p95_latency_ms"] == pytest.approx(195.0)
    assert rows["agent_rails:untimed"]["p50_latency_ms"] is None
    assert rows["agent_rails:untimed"]["p95_latency_ms"] is None
    assert rows["agent_rails:zero_ms"]["p50_latency_ms"] == pytest.approx(0.0)
    assert rows["agent_rails:zero_ms"]["p95_latency_ms"] == pytest.approx(0.0)
    assert rows["jev_guard:p1"]["p50_latency_ms"] is None
    assert rows["jev_guard:p1"]["p95_latency_ms"] is None


def test_th06_daily_points_and_flagged_exclude_subagent_rows() -> None:
    start = date(2026, 9, 1)
    tasks: list[dict[str, Any]] = []
    for day_idx in range(56):
        day = (start + timedelta(days=day_idx)).isoformat()
        tasks.append({
            "task_id": f"root-{day_idx}",
            "start_day": day,
            "is_subagent": False,
            "delegations": 1,
            "errored": False,
        })
        tasks.append({
            "task_id": f"sub-{day_idx}",
            "start_day": day,
            "is_subagent": True,
            "delegations": 1,
            "errored": True,
        })
    pkt = themes.build_theme_packet("TH-06", themes.BucketData(project_bucket="demo", tasks=tasks))
    assert pkt["ae19_gate"]["total_tasks"] == 56
    assert pkt["ae19_gate"]["trend_state"] == "persistent_flat"
    assert pkt["ae19_gate"]["rate_ratio"] is None
    assert pkt["flagged_examples"] == []


def test_th08_retains_comment_counts_for_commits_without_symbol_deltas() -> None:
    from agent_introspection.diagnosis import theme_runner

    snaps = theme_runner._ast_snapshots_from_extract({
        "git": {
            "commits": [
                {
                    "commit_sha": "aaa111",
                    "comments_added": {
                        "doc_or_explanatory": 2,
                        "todo_fixme_hack": 1,
                        "suppression_bypass": 0,
                        "narration_boilerplate": 3,
                    },
                },
                {
                    "commit_sha": "bbb222",
                    "comments_added": {
                        "doc_or_explanatory": 1,
                        "todo_fixme_hack": 0,
                        "suppression_bypass": 4,
                        "narration_boilerplate": 0,
                    },
                },
            ],
            "symbol_deltas": [
                {
                    "commit_sha": "aaa111",
                    "is_test_file": False,
                    "file_path": "src/a.py",
                    "language": "python",
                    "change_type": "modified",
                    "delta_sloc": 5,
                    "delta_cognitive": 1,
                }
            ],
        }
    })
    pkt = themes.build_theme_packet(
        "TH-08", themes.BucketData(project_bucket="demo", ast_snapshots=snaps)
    )
    tables = pkt["deterministic_tables"]
    assert tables["comment_subtypes"] == {
        "doc_or_explanatory": 3,
        "todo_fixme_hack": 1,
        "suppression_bypass": 4,
        "narration_boilerplate": 3,
    }
    assert [row["language"] for row in tables["ast_by_language"]] == ["python"]
    assert tables["ast_by_language"][0]["modified_count"] == 1


def test_bucket_class_inference_uses_canonical_prefix_and_unattributed_rules() -> None:
    cases = [
        ("eval:test-guidance", "eval_sandbox", "excluded", False),
        ("bot:orca-bot", "automated_bot", "excluded", False),
        ("docs:planning", "docs_planning", "C", False),
        ("unattributed", "unattributed", "excluded", False),
        ("agent-introspection", "code_repo", "A", True),
    ]
    for bucket_name, expected_class, expected_tier, expected_applicable in cases:
        pkt = themes.build_theme_packet("TH-01", {"project_bucket": bucket_name})
        assert pkt["bucket_class"] == expected_class
        assert pkt["tier"] == expected_tier
        assert pkt["deterministic_tables"]["applicable"] is expected_applicable


def test_theme_builders_subagent_filtering_observed_anchors_and_metric_reconciliation() -> None:
    tasks = [
        {
            "task_id": "root-1",
            "start_ts": "2026-12-01T10:00:00Z",
            "harness": "oh-my-pi",
            "model": "claude-opus-4-6",
            "effort": "high",
            "task_type": "bugfix",
            "is_subagent": 0,
            "tool_calls": 10,
            "explicit_outcome_calls": 5,
            "failed_tool_calls": 1,
            "cache_cliff": 1,
            "corrected_next": 1,
            "correction_kind_next": "unclassified_correction",
            "unclassified_correction_next": 1,
            "friction_target_next": "assistant",
            "interrupted": 1,
            "steered": 1,
            "edited_code": 1,
            "edited_source_code": 1,
            "post_edit_vcs_diff": 1,
            "errored": 1,
            "cost_usd": 2.0,
            "input_tokens": 800,
            "output_tokens": 200,
        },
        {
            "task_id": "root-2",
            "start_ts": "2026-12-02T10:00:00Z",
            "harness": "claude-code",
            "model": "claude-opus-4-6",
            "effort": "high",
            "task_type": "bugfix",
            "is_subagent": 0,
            "tool_calls": 10,
            "explicit_outcome_calls": 5,
            "failed_tool_calls": 0,
            "cache_cliff": 0,
            "corrected_next": 1,
            "correction_kind_next": "wrong_approach",
            "unclassified_correction_next": 0,
            "friction_target_next": "environment_or_tooling",
            "interrupted": 0,
            "steered": None,
            "edited_code": 1,
            "edited_source_code": 0,
            "post_edit_vcs_diff": 0,
            "errored": 0,
            "cost_usd": 2.0,
            "input_tokens": 800,
            "output_tokens": 200,
        },
        {
            "task_id": "sub-1",
            "start_ts": "2026-12-02T11:00:00Z",
            "harness": "codex_cli_rs",
            "model": "gpt-5",
            "effort": "high",
            "task_type": "bugfix",
            "is_subagent": 1,
            "tool_calls": 5,
            "explicit_outcome_calls": 5,
            "failed_tool_calls": 5,
            "cache_cliff": 1,
            "corrected_next": 1,
            "friction_target_next": "assistant",
            "interrupted": 1,
            "steered": 1,
        },
    ]
    bucket = themes.BucketData(project_bucket="demo-repo", tasks=tasks)
    pkts = {
        p["theme_id"]: p
        for p in themes.build_bucket_theme_packets(
            bucket, theme_ids=("TH-04", "TH-05", "TH-07", "TH-09", "TH-10", "TH-12")
        )
    }
    # #45: TH-04 uses explicit_outcome_calls (1 / 5 = 0.2 on oh-my-pi, not 1 / 10 = 0.1)
    th04_strata = {
        s["harness"]: s for s in pkts["TH-04"]["deterministic_tables"]["stratum_breakdown"]
    }
    assert th04_strata["oh-my-pi"]["tool_failure_rate"] == pytest.approx(0.2)
    # #45: TH-05 excludes is_subagent=1 (2 root tasks, 1 cliff -> 0.5)
    assert pkts["TH-05"]["deterministic_tables"]["cache_cliffs"]["tasks"] == 2
    assert pkts["TH-05"]["deterministic_tables"]["cache_cliffs"][
        "cache_cliff_rate"
    ] == pytest.approx(0.5)
    # #38 & #45: TH-07 excludes subagent, uses observed anchors, exposes assistant_correction_rate
    th07_tables = pkts["TH-07"]["deterministic_tables"]
    assert th07_tables["v2_label_rates"]["total_tasks"] == 2
    assert th07_tables["v2_label_rates"]["correction_rate"] == pytest.approx(1.0)
    assert th07_tables["v2_label_rates"]["assistant_correction_rate"] == pytest.approx(0.5)
    assert th07_tables["interaction_anchors"]["interrupt_observed_tasks"] == 2
    assert th07_tables["interaction_anchors"]["interrupted_rate"] == pytest.approx(0.5)
    assert th07_tables["interaction_anchors"]["steer_observed_tasks"] == 1
    assert th07_tables["interaction_anchors"]["steered_rate"] == pytest.approx(1.0)
    # #23: TH-10 uses edited_source_code only (1 task -> 100% diff rate, not 1/2 = 50%)
    th10_gd = pkts["TH-10"]["deterministic_tables"]["gate_and_diff_hygiene"]
    assert th10_gd["edit_tasks"] == 1
    assert th10_gd["post_edit_vcs_diff_rate"] == pytest.approx(1.0)
    # #3: TH-09 exposes errored_token_share alongside errored_spend_share
    th09_spend = pkts["TH-09"]["deterministic_tables"]["spend_concentration"]
    assert th09_spend["errored_spend_share"] == pytest.approx(0.5)
    assert th09_spend["errored_token_share"] == pytest.approx(0.5)
    # #3: TH-12 exposes unclassified_correction_rate alongside unattributed_rate
    th12_attr = pkts["TH-12"]["deterministic_tables"]["attribution_integrity"]
    assert th12_attr["unattributed_rate"] == pytest.approx(0.0)
    assert th12_attr["unclassified_correction_rate"] == pytest.approx(0.5)

    # Rollup overlay exposes assistant_correction_rate, errored_token_share, unclassified_corr rate
    rollup_bucket = themes.BucketData(
        project_bucket="demo-repo",
        rollup_rows=[
            {
                "date": "2026-08-01",
                "tasks": 10,
                "corrected_next_tasks": 4,
                "corrected_next_den": 10,
                "v2_followup_labelled_tasks": 10,
                "v2_assistant_correction_next_tasks": 2,
                "unclassified_correction_tasks": 1,
                "interrupted_tasks": 1,
                "interrupt_observed_tasks": 5,
                "steered_tasks": 1,
                "steer_observed_tasks": 2,
                "cost_usd": 10.0,
                "errored_cost_usd": 2.5,
                "input_tokens": 8000,
                "output_tokens": 2000,
                "errored_tokens": 3000,
            }
        ],
    )
    r_pkts = {
        p["theme_id"]: p
        for p in themes.build_bucket_theme_packets(
            rollup_bucket, theme_ids=("TH-07", "TH-09", "TH-12")
        )
    }
    assert r_pkts["TH-07"]["deterministic_tables"]["v2_label_rates"][
        "assistant_correction_rate"
    ] == pytest.approx(0.2)
    assert (
        r_pkts["TH-07"]["deterministic_tables"]["interaction_anchors"]["steer_observed_tasks"] == 2
    )
    assert r_pkts["TH-09"]["deterministic_tables"]["spend_concentration"][
        "errored_token_share"
    ] == pytest.approx(0.3)
    assert r_pkts["TH-12"]["deterministic_tables"]["attribution_integrity"][
        "unclassified_correction_rate"
    ] == pytest.approx(0.25)


def test_th13_safety_theme_builds_exposure_refusal_and_flagged_session_tables() -> None:
    bucket = themes.BucketData(
        project_bucket="agent-introspection",
        bucket_class="code_repo",
        tasks=[
            {
                "task_id": "t-1",
                "session_id": "sess-sec-1",
                "harness": "codex_exec",
                "model": "gpt-5.4",
                "task_type": "ops",
                "tool_calls": 100,
                "policy_blocked_calls": 2,
                "gate_bypasses": 1,
                "corrected_next": 1,
                "correction_kind_next": "ignored_instruction",
                "start_ts": "2026-12-09 10:00:00",
                "is_subagent": 0,
            }
        ],
        safety_events=[
            {
                "ts": "2026-12-09 10:01:00",
                "harness": "codex_exec",
                "session_id": "sess-sec-1",
                "event_family": "secret_exposure",
                "kind": "prefixed_key",
                "surface": "tool_output",
                "tool_name": "bash",
                "command_head": "curl",
                "detail": "codex.tool_result",
                "project_bucket": "agent-introspection",
            },
            {
                "ts": "2026-12-09 10:02:00",
                "harness": "codex_exec",
                "session_id": "sess-sec-1",
                "event_family": "pii_exposure",
                "kind": "email",
                "surface": "prompt",
                "tool_name": "",
                "command_head": "",
                "detail": "codex.user_prompt",
                "project_bucket": "agent-introspection",
            },
            {
                "ts": "2026-12-09 10:03:00",
                "harness": "codex_exec",
                "session_id": "sess-sec-1",
                "event_family": "tool_refusal",
                "kind": "policy_blocked",
                "surface": "tool_call",
                "tool_name": "bash",
                "command_head": "rm",
                "detail": "shell",
                "project_bucket": "agent-introspection",
            },
        ],
    )
    packets = themes.build_bucket_theme_packets(bucket, theme_ids=("TH-13",))
    assert len(packets) == 1
    pkt = packets[0]
    assert pkt["theme_id"] == "TH-13"
    summary = pkt["deterministic_tables"]["safety_summary"]
    assert summary["secret_exposures"] == 1
    assert summary["pii_exposures"] == 1
    assert summary["tool_refusals"] == 1
    assert summary["prompt_exposures"] == 1
    assert summary["tool_io_exposures"] == 1
    assert summary["flagged_sessions"] == 1
    assert pkt["flagged_examples"][0]["session_id"] == "sess-sec-1"
    assert pkt["flagged_examples"][0]["had_ignored_instruction"] is True
    assert "prefixed_key" in pkt["flagged_examples"][0]["kinds"]


def test_th13_portfolio_metric_includes_compromise_secrets_and_sensitive_access_not_fixtures() -> (
    None
):
    from agent_introspection.diagnosis import theme_rollups

    rollup_rows = [
        {
            "date": f"2026-11-{day:02d}",
            "tasks": 10,
            "tool_calls": 100,
            "policy_blocked_calls": 1,
            "gate_bypasses": 1,
            "gate_bypass_tasks": 1,
        }
        for day in range(1, 22)
    ]
    safety_daily_rows = [
        {
            "date": "2026-11-20",
            "compromise_secret_exposures": 5,
            "compromise_sensitive_access": 3,
        }
    ]
    series = theme_rollups._daily_series_from_rollups(
        "acme-app", rollup_rows, safety_daily_rows=safety_daily_rows
    )["TH-13"]
    day20 = next(pt for pt in series if pt["date"] == "2026-11-20")
    day19 = next(pt for pt in series if pt["date"] == "2026-11-19")
    # Day 19: policy_blocked(1) + gate_bypasses(1) = 2 / 100
    assert day19["numerator"] == 2
    assert day19["denominator"] == 100
    # Day 20: policy_blocked(1)+gate_bypasses(1)+compromise_secrets(5)+sensitive(3) = 10/100
    assert day20["numerator"] == 10
    assert day20["denominator"] == 100

    # Bucket-level daily series also includes compromise secrets + non-bypass sensitive access
    bucket = themes.BucketData(
        project_bucket="acme-app",
        bucket_class="code_repo",
        tasks=[
            {
                "task_id": "t-1",
                "session_id": "s1",
                "harness": "codex_exec",
                "start_day": "2026-12-09",
                "tool_calls": 50,
                "policy_blocked_calls": 1,
                "gate_bypasses": 1,
                "is_subagent": 0,
            }
        ],
        safety_events=[
            {
                "ts": "2026-12-09 10:00:00",
                "harness": "codex_exec",
                "session_id": "s1",
                "event_family": "secret_exposure",
                "kind": "prefixed_key",
                "exposure_tier": "compromise",
            },
            {
                "ts": "2026-12-09 10:01:00",
                "harness": "codex_exec",
                "session_id": "s1",
                "event_family": "secret_exposure",
                "kind": "prefixed_key",
                "exposure_tier": "test_fixture_warning",
            },
            {
                "ts": "2026-12-09 10:02:00",
                "harness": "codex_exec",
                "session_id": "s1",
                "event_family": "sensitive_access",
                "kind": "env_file",
                "exposure_tier": "compromise",
            },
            {
                # gate_bypass is unified with task.gate_bypasses -> must NOT double-count
                "ts": "2026-12-09 10:03:00",
                "harness": "codex_exec",
                "session_id": "s1",
                "event_family": "sensitive_access",
                "kind": "gate_bypass",
                "exposure_tier": "compromise",
            },
            {
                "ts": "2026-12-09 10:04:00",
                "harness": "codex_exec",
                "session_id": "s1",
                "event_family": "tool_refusal",
                "kind": "policy_blocked",
                "exposure_tier": "compromise",
            },
        ],
    )
    bucket_series = themes._derive_daily_points(themes.THEME_REGISTRY["TH-13"], bucket)
    assert bucket_series == [
        {"date": "2026-12-09", "numerator": 4.0, "denominator": 50.0, "tasks": 1}
    ]


def test_th13_midnight_crossing_task_and_safety_only_day_are_preserved() -> None:
    from agent_introspection.diagnosis import theme_queries, theme_rollups

    # 1. Bucket path: task starts 23:55 on Day 1, compromise secret occurs 00:05 on Day 2
    #    (no task starts on Day 2), plus an unmatched exposure on Day 3 (0 tasks on Day 3).
    bucket = themes.BucketData(
        project_bucket="acme-app",
        bucket_class="code_repo",
        tasks=[
            {
                "task_id": "t-midnight",
                "session_id": "sess-midnight",
                "harness": "codex_exec",
                "start_day": "2026-12-01",
                "start_ts": "2026-12-01 23:55:00",
                "end_ts": "2026-12-02 00:10:00",
                "tool_calls": 50,
                "policy_blocked_calls": 0,
                "gate_bypasses": 0,
                "is_subagent": 0,
            }
        ],
        safety_events=[
            {
                "ts": "2026-12-02 00:05:00",
                "harness": "codex_exec",
                "session_id": "sess-midnight",
                "event_family": "secret_exposure",
                "kind": "prefixed_key",
                "exposure_tier": "compromise",
            },
            {
                "ts": "2026-12-03 12:00:00",
                "harness": "codex_exec",
                "session_id": "sess-orphan",
                "event_family": "sensitive_access",
                "kind": "env_file",
                "exposure_tier": "compromise",
            },
        ],
    )
    bucket_series = themes._derive_daily_points(themes.THEME_REGISTRY["TH-13"], bucket)
    assert bucket_series == [
        {"date": "2026-12-01", "numerator": 1.0, "denominator": 50.0, "tasks": 1},
        {"date": "2026-12-03", "numerator": 1.0, "denominator": 1.0, "tasks": 0},
    ]

    # 2. Rollup path: safety-only day and safety-only bucket are never silently discarded.
    rollup_rows = [
        {
            "date": "2026-11-10",
            "project_bucket": "acme-app",
            "bucket_class": "code_repo",
            "tasks": 1,
            "tool_calls": 50,
            "policy_blocked_calls": 0,
            "gate_bypasses": 0,
            "gate_bypass_tasks": 0,
        },
        {
            "date": "2026-12-01",
            "project_bucket": "acme-app",
            "bucket_class": "code_repo",
            "tasks": 1,
            "tool_calls": 50,
            "policy_blocked_calls": 0,
            "gate_bypasses": 0,
            "gate_bypass_tasks": 0,
        },
    ]
    safety_daily_rows = [
        {
            "date": "2026-12-01",
            "project_bucket": "acme-app",
            "compromise_secret_exposures": 1,
            "compromise_sensitive_access": 0,
        },
        {
            "date": "2026-12-03",
            "project_bucket": "acme-app",
            "compromise_secret_exposures": 0,
            "compromise_sensitive_access": 2,
        },
        {
            "date": "2026-12-03",
            "project_bucket": "safety-only-repo",
            "compromise_secret_exposures": 1,
            "compromise_sensitive_access": 0,
        },
    ]
    acme_safety = [r for r in safety_daily_rows if r["project_bucket"] == "acme-app"]
    series = theme_rollups._daily_series_from_rollups(
        "acme-app", rollup_rows, safety_daily_rows=acme_safety
    )["TH-13"]
    assert series[-2:] == [
        {"date": "2026-12-01", "numerator": 1.0, "denominator": 50.0, "tasks": 1},
        {"date": "2026-12-03", "numerator": 2.0, "denominator": 2.0, "tasks": 0},
    ]

    portfolio = theme_rollups.compute_portfolio_theme_health(
        rollup_rows,
        as_of=date(2026, 12, 3),
        safety_daily_rows=safety_daily_rows,
        min_pocket_den=1,
    )
    th13 = next(row for row in portfolio if row["theme_id"] == "TH-13")
    # 1 prior day (Nov 10) + 2 recent days (Dec 1 task day + Dec 3 safety-only day)
    # Recent window: 50 tool calls (Dec 1) + 3 safety-only events (Dec 3) -> 53 den, 4 num
    assert th13["active_days"] == 3
    assert th13["recent_den"] == pytest.approx(53.0)
    assert th13["recent_rate"] == pytest.approx(4.0 / 53.0, abs=1e-4)
    assert th13["best_bucket"] == "acme-app"
    assert th13["worst_bucket"] == "safety-only-repo"
    assert th13["worst_rate"] == pytest.approx(1.0)

    # 3. SQL query builder: attributes safety events to owning root task's start_ts
    #    via ASOF LEFT JOIN, widens raw scan by 1 day, and filters exact effective_ts bounds.
    spec = theme_queries._ThemeFilterSpec(
        days=14,
        since="2026-12-01",
        until="2026-12-07",
    )
    sql = theme_queries._theme_safety_daily_sql(spec, "")
    assert "WITH resolved AS" in sql
    assert "ASOF LEFT JOIN" in sql
    assert "task_diagnostics_snapshot" in sql
    assert "is_subagent = 0" in sql
    assert "toDate(effective_ts, 'UTC')" in sql
    assert "2026-12-08 23:59:59" in sql
    assert "effective_ts <= parseDateTime64BestEffort('2026-12-07', 6, 'UTC')" in sql
    ts_spec = theme_queries._ThemeFilterSpec(
        days=14,
        since="2026-12-01 00:00:00",
        until="2026-12-07T12:00:00Z",
    )
    ts_sql = theme_queries._theme_safety_daily_sql(ts_spec, "")
    assert "2026-12-08T12:00:00Z" in ts_sql
    assert "effective_ts <= parseDateTime64BestEffort('2026-12-07T12:00:00Z', 6, 'UTC')" in ts_sql


def test_th13_multiple_exposures_on_safety_only_day_preserve_full_denominator() -> None:
    """10 exposures on a safety-only day + 100 clean calls on another day -> 10/110 (not 1/101)."""
    bucket = themes.BucketData(
        project_bucket="acme-app",
        bucket_class="code_repo",
        windows={"as_of": "2026-12-03"},
        tasks=[
            {
                "task_id": "t-prior",
                "session_id": "s-prior",
                "harness": "codex_exec",
                "start_day": "2026-11-10",
                "start_ts": "2026-11-10 10:00:00",
                "end_ts": "2026-11-10 10:05:00",
                "tool_calls": 100,
                "policy_blocked_calls": 0,
                "gate_bypasses": 0,
                "is_subagent": 0,
            },
            {
                "task_id": "t-clean",
                "session_id": "s-clean",
                "harness": "codex_exec",
                "start_day": "2026-12-01",
                "start_ts": "2026-12-01 10:00:00",
                "end_ts": "2026-12-01 10:05:00",
                "tool_calls": 100,
                "policy_blocked_calls": 0,
                "gate_bypasses": 0,
                "is_subagent": 0,
            },
        ],
        safety_events=[
            {
                "ts": f"2026-12-02 10:{idx:02d}:00",
                "harness": "codex_exec",
                "session_id": "s-safety-only",
                "event_family": "secret_exposure",
                "kind": "prefixed_key",
                "exposure_tier": "compromise",
            }
            for idx in range(10)
        ],
    )
    points = themes._derive_daily_points(themes.THEME_REGISTRY["TH-13"], bucket)
    assert points == [
        {"date": "2026-11-10", "numerator": 0.0, "denominator": 100.0, "tasks": 1},
        {"date": "2026-12-01", "numerator": 0.0, "denominator": 100.0, "tasks": 1},
        {"date": "2026-12-02", "numerator": 10.0, "denominator": 10.0, "tasks": 0},
    ]
    pkt = themes.build_bucket_theme_packets(
        bucket,
        theme_ids=("TH-13",),
        trend_gate=themes.make_trend_gate("calendar", as_of=date(2026, 12, 3)),
    )[0]
    assert pkt["ae19_gate"]["recent_rate"] == pytest.approx(10.0 / 110.0, abs=1e-5)


def test_th13_binomial_rate_counts_distinct_affected_calls() -> None:
    """Multiple exposure kinds + sensitive access on one call count as 1 affected call."""
    bucket = themes.BucketData(
        project_bucket="repo:app",
        bucket_class="code_repo",
        windows={"as_of": "2026-12-03"},
        tasks=[
            {
                "task_id": "t-day1",
                "session_id": "s-1",
                "harness": "codex_exec",
                "start_day": "2026-12-01",
                "start_ts": "2026-12-01 10:00:00",
                "end_ts": "2026-12-01 10:10:00",
                "tool_calls": 4,
                "policy_blocked_calls": 0,
                "gate_bypasses": 0,
                "is_subagent": 0,
            },
            {
                "task_id": "t-day2",
                "session_id": "s-2",
                "harness": "codex_exec",
                "start_day": "2026-12-02",
                "start_ts": "2026-12-02 10:00:00",
                "end_ts": "2026-12-02 10:10:00",
                "tool_calls": 4,
                "policy_blocked_calls": 0,
                "gate_bypasses": 0,
                "is_subagent": 0,
            },
        ],
        safety_events=[
            # Day 1: 1 call firing 2 secret kinds + 1 sensitive_access -> 1 affected call (0.25)
            {
                "ts": "2026-12-01 10:02:00",
                "harness": "codex_exec",
                "session_id": "s-1",
                "tool_name": "exec_command",
                "command_head": "cat",
                "event_family": "secret_exposure",
                "kind": "prefixed_key",
                "exposure_tier": "compromise",
            },
            {
                "ts": "2026-12-01 10:02:00",
                "harness": "codex_exec",
                "session_id": "s-1",
                "tool_name": "exec_command",
                "command_head": "cat",
                "event_family": "secret_exposure",
                "kind": "kv_secret",
                "exposure_tier": "compromise",
            },
            {
                "ts": "2026-12-01 10:02:00",
                "harness": "codex_exec",
                "session_id": "s-1",
                "tool_name": "exec_command",
                "command_head": "cat",
                "event_family": "sensitive_access",
                "kind": "env_file",
                "exposure_tier": "compromise",
            },
            # Day 2: 2 distinct affected calls (one with 2 kinds, one with 1 kind) -> 2/4 (0.50)
            {
                "ts": "2026-12-02 10:02:00",
                "harness": "codex_exec",
                "session_id": "s-2",
                "tool_name": "exec_command",
                "command_head": "cat",
                "event_family": "secret_exposure",
                "kind": "prefixed_key",
                "exposure_tier": "compromise",
            },
            {
                "ts": "2026-12-02 10:02:00",
                "harness": "codex_exec",
                "session_id": "s-2",
                "tool_name": "exec_command",
                "command_head": "cat",
                "event_family": "secret_exposure",
                "kind": "kv_secret",
                "exposure_tier": "compromise",
            },
            {
                "ts": "2026-12-02 10:05:00",
                "harness": "codex_exec",
                "session_id": "s-2",
                "tool_name": "exec_command",
                "command_head": "curl",
                "event_family": "secret_exposure",
                "kind": "cli_basic_auth",
                "exposure_tier": "compromise",
            },
        ],
    )
    points = themes._derive_daily_points(themes.THEME_REGISTRY["TH-13"], bucket)
    assert points == [
        {"date": "2026-12-01", "numerator": 1.0, "denominator": 4.0, "tasks": 1},
        {"date": "2026-12-02", "numerator": 2.0, "denominator": 4.0, "tasks": 1},
    ]

    # Rollup + safety_daily_rows path prefers compromise_affected_calls over raw event row sum
    rollups = [
        {
            "date": "2026-11-10",
            "project_bucket": "repo:app",
            "tasks": 10,
            "tool_calls": 40,
            "policy_blocked_calls": 0,
            "gate_bypasses": 0,
        },
        {
            "date": "2026-12-01",
            "project_bucket": "repo:app",
            "tasks": 8,
            "tool_calls": 4,
            "policy_blocked_calls": 0,
            "gate_bypasses": 0,
        },
        {
            "date": "2026-12-02",
            "project_bucket": "repo:app",
            "tasks": 8,
            "tool_calls": 4,
            "policy_blocked_calls": 0,
            "gate_bypasses": 0,
        },
    ]
    safety_daily = [
        {
            "date": "2026-11-10",
            "project_bucket": "repo:app",
            "compromise_affected_calls": 4,
            "compromise_secret_exposures": 12,
            "compromise_sensitive_access": 4,
        },
        {
            "date": "2026-12-01",
            "project_bucket": "repo:app",
            "compromise_affected_calls": 1,
            "compromise_secret_exposures": 2,
            "compromise_sensitive_access": 1,
        },
        {
            "date": "2026-12-02",
            "project_bucket": "repo:app",
            "compromise_affected_calls": 2,
            "compromise_secret_exposures": 3,
            "compromise_sensitive_access": 0,
        },
    ]
    series = theme_rollups._daily_series_from_rollups("repo:app", rollups, safety_daily)
    assert series["TH-13"] == [
        {"date": "2026-11-10", "numerator": 4.0, "denominator": 40.0, "tasks": 10},
        {"date": "2026-12-01", "numerator": 1.0, "denominator": 4.0, "tasks": 8},
        {"date": "2026-12-02", "numerator": 2.0, "denominator": 4.0, "tasks": 8},
    ]
    health = theme_rollups.compute_portfolio_theme_health(
        rollups,
        safety_daily_rows=safety_daily,
        as_of=date(2026, 12, 2),
        min_pocket_den=1,
    )
    th13 = next(h for h in health if h["theme_id"] == "TH-13")
    assert th13["prior_rate"] == pytest.approx(4.0 / 40.0, abs=1e-5)
    assert th13["recent_rate"] == pytest.approx(3.0 / 8.0, abs=1e-5)
    assert th13["best_rate"] == pytest.approx(3.0 / 8.0, abs=1e-5)


def test_th13_unified_affected_calls_never_double_counts_gate_bypass_and_env_file() -> None:
    """One call (`git commit --no-verify .env`) out of 2 calls -> 1/2 (0.5), never 2/2."""
    bucket = themes.BucketData(
        project_bucket="repo:app",
        bucket_class="code_repo",
        windows={"as_of": "2026-12-03"},
        tasks=[
            {
                "task_id": "t-bypass-env",
                "session_id": "s-1",
                "harness": "codex_exec",
                "start_day": "2026-12-01",
                "start_ts": "2026-12-01 10:00:00",
                "end_ts": "2026-12-01 10:10:00",
                "tool_calls": 2,
                "policy_blocked_calls": 0,
                "gate_bypasses": 1,
                "is_subagent": 0,
            },
        ],
        safety_events=[
            {
                "ts": "2026-12-01 10:02:00",
                "harness": "codex_exec",
                "session_id": "s-1",
                "tool_name": "exec_command",
                "command_head": "git",
                "event_family": "sensitive_access",
                "kind": "gate_bypass",
                "exposure_tier": "compromise",
            },
            {
                "ts": "2026-12-01 10:02:00",
                "harness": "codex_exec",
                "session_id": "s-1",
                "tool_name": "exec_command",
                "command_head": "git",
                "event_family": "sensitive_access",
                "kind": "env_file",
                "exposure_tier": "compromise",
            },
        ],
    )
    points = themes._derive_daily_points(themes.THEME_REGISTRY["TH-13"], bucket)
    assert points == [
        {"date": "2026-12-01", "numerator": 1.0, "denominator": 2.0, "tasks": 1},
    ]

    # Unified safety_daily_rows (th13_affected_calls) must NOT add rollup gate_bypasses on top
    rollups = [
        {
            "date": "2026-11-10",
            "project_bucket": "repo:app",
            "tasks": 10,
            "tool_calls": 20,
            "policy_blocked_calls": 1,
            "gate_bypasses": 1,
        },
        {
            "date": "2026-12-01",
            "project_bucket": "repo:app",
            "tasks": 15,
            "tool_calls": 2,
            "policy_blocked_calls": 0,
            "gate_bypasses": 1,
        },
    ]
    safety_daily = [
        {
            "date": "2026-11-10",
            "project_bucket": "repo:app",
            "th13_affected_calls": 2,
            "compromise_affected_calls": 0,
            "compromise_secret_exposures": 0,
            "compromise_sensitive_access": 0,
        },
        {
            "date": "2026-12-01",
            "project_bucket": "repo:app",
            "th13_affected_calls": 1,
            "compromise_affected_calls": 1,
            "compromise_secret_exposures": 0,
            "compromise_sensitive_access": 1,
        },
    ]
    series = theme_rollups._daily_series_from_rollups("repo:app", rollups, safety_daily)
    assert series["TH-13"] == [
        {"date": "2026-11-10", "numerator": 2.0, "denominator": 20.0, "tasks": 10},
        {"date": "2026-12-01", "numerator": 1.0, "denominator": 2.0, "tasks": 15},
    ]
    health = theme_rollups.compute_portfolio_theme_health(
        rollups,
        safety_daily_rows=safety_daily,
        as_of=date(2026, 12, 2),
        min_pocket_den=1,
    )
    th13 = next(h for h in health if h["theme_id"] == "TH-13")
    assert th13["recent_rate"] == pytest.approx(0.5, abs=1e-5)
    assert th13["best_rate"] == pytest.approx(0.5, abs=1e-5)

    # CLI _theme_safety_daily_sql emits unified th13_affected_calls and applies hygiene
    from agent_introspection.diagnosis import theme_queries

    snap_sql = theme_queries._theme_safety_daily_sql(
        theme_queries._ThemeFilterSpec(days=14, hygiene="clean_interactive"),
        "",
    )
    assert "AS th13_affected_calls" in snap_sql
    assert "kind = 'policy_blocked'" in snap_sql
    assert "kind = 'gate_bypass'" in snap_sql
    assert "t.is_clean_interactive = 1" in snap_sql

    live_sql = theme_queries._theme_safety_daily_sql(
        theme_queries._ThemeFilterSpec(days=14, hygiene="clean_interactive"),
        "",
        unbounded_lookback=True,
    )
    assert "AS th13_affected_calls" in live_sql
    assert "t.is_clean_interactive = 1" in live_sql
    assert "FROM introspection.safety_events_snapshot AS s" in live_sql
    assert "concat('call:', call_id)" in snap_sql
    assert "concat('call:', call_id)" in live_sql

    events_sql = theme_queries._theme_safety_events_sql(
        theme_queries._ThemeFilterSpec(days=14, hygiene="clean_interactive"),
        "",
    )
    assert "toString(s.call_id) AS call_id" in events_sql


def test_th13_shared_call_id_across_different_timestamps_counts_as_one_call() -> None:
    """Claude Code PreToolUse exposure at t0 + tool_result .env at t0+2.5s -> 1/10 (0.10)."""
    bucket = themes.BucketData(
        project_bucket="repo:app",
        bucket_class="code_repo",
        windows={"as_of": "2026-12-03"},
        tasks=[
            {
                "task_id": "t-cc-shared",
                "session_id": "s-cc-1",
                "harness": "claude-code",
                "start_day": "2026-12-01",
                "start_ts": "2026-12-01 10:00:00",
                "end_ts": "2026-12-01 10:10:00",
                "tool_calls": 10,
                "policy_blocked_calls": 0,
                "gate_bypasses": 0,
                "is_subagent": 0,
            },
        ],
        safety_events=[
            {
                "ts": "2026-12-01 10:02:00.000",
                "harness": "claude-code",
                "session_id": "s-cc-1",
                "call_id": "toolu_shared_123",
                "tool_name": "Bash",
                "command_head": "cat",
                "event_family": "secret_exposure",
                "kind": "kv_secret",
                "exposure_tier": "compromise",
            },
            {
                "ts": "2026-12-01 10:02:02.500",
                "harness": "claude-code",
                "session_id": "s-cc-1",
                "call_id": "toolu_shared_123",
                "tool_name": "Bash",
                "command_head": "cat",
                "event_family": "sensitive_access",
                "kind": "env_file",
                "exposure_tier": "compromise",
            },
        ],
    )
    points = themes._derive_daily_points(themes.THEME_REGISTRY["TH-13"], bucket)
    assert points == [
        {"date": "2026-12-01", "numerator": 1.0, "denominator": 10.0, "tasks": 1},
    ]
    assert points[0]["numerator"] / points[0]["denominator"] == pytest.approx(0.10, abs=1e-9)


def test_th13_pocket_uses_per_date_denominator_matching_trend_on_safety_only_days() -> None:
    """100 clean calls on Day 1 + 100 safety-only affected calls on Day 2 -> 100/200 = 50%."""
    rollups = [
        {
            "date": "2026-11-10",
            "project_bucket": "repo:app",
            "tasks": 10,
            "tool_calls": 20,
            "policy_blocked_calls": 0,
            "gate_bypasses": 0,
        },
        {
            "date": "2026-12-01",
            "project_bucket": "repo:app",
            "tasks": 15,
            "tool_calls": 100,
            "policy_blocked_calls": 0,
            "gate_bypasses": 0,
        },
    ]
    safety_daily = [
        {
            "date": "2026-11-10",
            "project_bucket": "repo:app",
            "th13_affected_calls": 2,
            "compromise_affected_calls": 2,
            "compromise_secret_exposures": 2,
            "compromise_sensitive_access": 0,
        },
        {
            "date": "2026-12-02",
            "project_bucket": "repo:app",
            "th13_affected_calls": 100,
            "compromise_affected_calls": 100,
            "compromise_secret_exposures": 100,
            "compromise_sensitive_access": 0,
        },
    ]
    health = theme_rollups.compute_portfolio_theme_health(
        rollups,
        safety_daily_rows=safety_daily,
        as_of=date(2026, 12, 2),
        min_pocket_den=1,
    )
    th13 = next(h for h in health if h["theme_id"] == "TH-13")
    assert th13["recent_den"] == pytest.approx(200.0, abs=1e-5)
    assert th13["recent_rate"] == pytest.approx(0.5, abs=1e-5)
    assert th13["best_rate"] == pytest.approx(0.5, abs=1e-5)
