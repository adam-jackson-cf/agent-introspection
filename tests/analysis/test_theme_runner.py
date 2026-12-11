from __future__ import annotations

import datetime as dt
import json
from collections.abc import Mapping, Sequence
from pathlib import Path
from types import SimpleNamespace
from typing import Any

import pytest

from agent_introspection import facts
from agent_introspection.analysis import (
    _sql,
    extract,
    scope,
    study,
    theme_extracts,
    theme_rollups,
    theme_runner,
)


def _jsonl(rows: Sequence[Mapping[str, Any]]) -> str:
    return "\n".join(json.dumps(row) for row in rows)


def _task_row(
    bucket: str,
    day: str,
    idx: int,
    **overrides: Any,
) -> dict[str, Any]:
    base: dict[str, Any] = {
        "harness": "claude-code",
        "session_id": f"sess-{day}-{idx}",
        "task_id": f"task-{day}-{idx}",
        "start_ts": f"{day} 10:{idx:02d}:00",
        "model": "claude-sonnet-4-5",
        "effort": "high",
        "service_tier": "standard",
        "project_bucket": bucket,
        "bucket_class": "code_repo",
        "task_type": "bugfix",
        "duration_seconds": 30.0 + (idx % 3) * 2.0,
        "cost_usd": 0.40 + (idx % 2) * 0.05,
        "subagent_cost_usd": 0.0,
        "peak_input_tokens": 25_000.0 + idx * 500.0,
        "min_cache_rate": 0.90,
        "cache_cliff": 0,
        "cache_creation_5m_tokens": 1000.0,
        "cache_creation_1h_tokens": 0.0,
        "delegations": 0,
        "tool_calls": 8,
        "failed_tool_calls": 0,
        "edit_mismatch_errors": 0,
        "env_errors": 0,
        "mcp_errors": 0,
        "verify_calls": 1,
        "verify_depth": "V_GREEN_UNIT",
        "edited_code": 1,
        "edited_source_code": 1,
        "verified_after_last_edit": 1,
        "abandoned_red_verify": 0,
        "gate_bypasses": 0,
        "has_repeat": 0,
        "has_loop": 0,
        "has_error_burst": 0,
        "error_burst_count": 0,
        "duplicate_exact_rereads": 0,
        "edit_ping_pong_count": 0,
        "has_edit_ping_pong": 0,
        "zero_edit_verify_flakes": 0,
        "post_edit_vcs_diff": 1,
        "ended_on_failed_tool": 0,
        "failure_recovery_seconds": 0.0,
        "failure_recovery_tokens": 0.0,
        "dominant_error_category": "",
        "interrupted": 0,
        "steered": 0,
        "errored": 0,
        "labelled": 1,
        "corrected_next": 0,
        "correction_kind_next": "",
        "proactive_gap_next": 0.1,
        "handoff_intent_next": "approve_continue",
        "prompt_specificity": 2,
        "rework_severity_next": 0,
        "friction_target": "none",
        "friction_target_next": "none",
        "compaction_count": 0,
        "inferred_compaction_count": 0,
        "sidecar_judge_calls": 0,
        "sidecar_judge_seconds": 0.0,
        "sidecar_judge_cost_usd": 0.0,
        "is_structural_clean": 1,
        "is_clean_interactive": 1,
        "behavioral_regime": "verified_clean_edit",
        "outcome_state": "clean_accepted",
    }
    base.update(overrides)
    return base


def test_th03_wires_error_clusters_per_bucket_and_sanitizes() -> None:
    tasks = [_task_row("alpha", "2026-11-10", 0, failed_tool_calls=3)]
    sig_rows = [
        {
            "project_bucket": "alpha",
            "failure_signature": (
                "PermissionError: [Errno 13] Permission denied: '/Users/alice/app/a.py' "
                "token=sk-1234567890abcdef"
            ),
            "command_head": "pytest",
            "error_category": "permission_sandbox",
            "harness": "claude-code",
            "calls": 4,
        },
        {
            "project_bucket": "alpha",
            "failure_signature": (
                "PermissionError: [Errno 13] Permission denied: '/Users/alice/app/b.py' "
                "token=sk-fedcba0987654321"
            ),
            "command_head": "pytest",
            "error_category": "permission_sandbox",
            "harness": "claude-code",
            "calls": 3,
        },
        {
            "project_bucket": "alpha",
            "failure_signature": "one-off singleton failure",
            "command_head": "ls",
            "error_category": "other_error",
            "harness": "claude-code",
            "calls": 1,
        },
    ]

    def fake_run(sql: str) -> str:
        if "tc.failure_signature AS failure_signature" in sql:
            return _jsonl(sig_rows)
        if "FROM introspection.task_diagnostics_snapshot" in sql and "LIMIT" in sql:
            return _jsonl(tasks)
        return ""

    out = study.theme_packets(fake_run, bucket="alpha", theme_ids=("TH-03",))
    th03 = out["packets"]["alpha"][0]["deterministic_tables"]
    clustering = th03["error_clustering"]
    assert clustering["cluster_count"] == 1
    top = clustering["top_clusters"][0]
    assert top["count"] == 7
    assert top["cluster_id"].startswith("err_")
    assert "/Users/alice" not in top["representative"]
    assert "sk-1234567890abcdef" not in top["representative"]


def test_th04_wires_pca_mewma_drift_and_probe_runs() -> None:
    origin = dt.date(2026, 9, 1)
    tasks: list[dict[str, Any]] = []
    # 20 baseline days with stable low cost/duration + 14 recent days with strong shift
    for day_idx in range(34):
        day = (origin + dt.timedelta(days=day_idx)).isoformat()
        shifted = day_idx >= 20
        tasks.append(
            _task_row(
                "alpha",
                day,
                0,
                duration_seconds=220.0 + day_idx if shifted else 30.0 + (day_idx % 4) * 3.0,
                tool_calls=45 if shifted else 8 + (day_idx % 3),
                failed_tool_calls=12 if shifted else (day_idx % 2),
                errored=1 if shifted else (1 if day_idx % 7 == 0 else 0),
                cost_usd=3.50 if shifted else 0.35 + (day_idx % 3) * 0.05,
                peak_input_tokens=160_000.0 if shifted else 28_000.0 + (day_idx % 5) * 1_000.0,
                min_cache_rate=0.20 if shifted else 0.90 - (day_idx % 3) * 0.02,
            )
        )

    probe_rows = [
        {
            "harness": "claude-code",
            "model": "claude-sonnet-4-5",
            "effort": "high",
            "probe_id": "verify-after-edit",
            "runs": 10,
            "pass_rate": 0.7,
            "proactive_pass_rate": 0.6,
            "mean_score": 0.72,
            "recent_runs": 4,
            "recent_pass_rate": 0.5,
            "baseline_runs": 6,
            "baseline_pass_rate": 0.8333,
            "last_run_ts": "2026-10-04 12:00:00",
        },
        {
            "harness": "codex-app-server",
            "model": "gpt-5",
            "effort": "medium",
            "probe_id": "unrelated",
            "runs": 5,
            "pass_rate": 1.0,
            "recent_runs": 5,
            "recent_pass_rate": 1.0,
            "baseline_runs": 0,
            "baseline_pass_rate": None,
            "last_run_ts": "2026-10-04 12:00:00",
        },
    ]

    def fake_run(sql: str) -> str:
        if "FROM introspection.probe_runs" in sql:
            return _jsonl(probe_rows)
        if "FROM introspection.task_diagnostics_snapshot" in sql and "LIMIT" in sql:
            return _jsonl(tasks)
        return ""

    out = study.theme_packets(
        fake_run,
        bucket="alpha",
        theme_ids=("TH-04",),
        window_mode="active_days",
        recent_days=14,
        prior_days=20,
        as_of="2026-10-04",
    )
    th04 = out["packets"]["alpha"][0]
    drift = th04["deterministic_tables"]["drift_status"]
    assert drift["status"] == "drift_detected"
    assert len(drift["strata"]) == 1
    stratum = drift["strata"][0]
    assert stratum["status"] == "ok"
    assert stratum["alert"] is True
    assert stratum["first_alert_day"] is not None
    assert stratum["dominant_features"]
    assert drift["probe_runs"]["available"] is True
    assert drift["probe_runs"]["total_runs"] == 10
    assert len(drift["probe_runs"]["probes"]) == 1
    assert drift["probe_runs"]["probes"][0]["probe_id"] == "verify-after-edit"
    assert drift["probe_runs"]["probes"][0]["pass_rate_delta"] == pytest.approx(-0.3333)
    assert not any(c["code"] == "missing_drift_status" for c in th04["data_caveats"])

    # Empty bucket gracefully emits insufficient_data (never not_evaluated)
    empty = study.theme_packets(lambda _sql: "", bucket="empty-repo", theme_ids=("TH-04",))
    empty_drift = empty["packets"]["empty-repo"][0]["deterministic_tables"]["drift_status"]
    assert empty_drift["status"] == "insufficient_data"
    assert empty_drift["strata"] == []
    assert empty_drift["probe_runs"]["available"] is False


def test_th12_telemetry_audit_populates_host_fill_parity_and_output_length() -> None:
    tasks = [_task_row("alpha", "2026-11-10", 0)]

    def fake_run(sql: str) -> str:
        if "FROM introspection.task_diagnostics_snapshot" in sql and "LIMIT" in sql:
            return _jsonl(tasks)
        if "AS v2_labelled_tasks" in sql:
            return _jsonl([
                {
                    "project_bucket": "alpha",
                    "total_tasks": 10,
                    "labelled_tasks": 10,
                    "v2_labelled_tasks": 8,
                    "question_version_tasks": 8,
                    "friction_target_tasks": 6,
                    "unattributed_tasks": 0,
                }
            ])
        if "AS host_name_filled_rows" in sql:
            return _jsonl([
                {
                    "project_bucket": "alpha",
                    "tool_call_rows": 20,
                    "host_name_filled_rows": 15,
                    "output_length_null_rows": 10,
                    "output_length_truncated_rows": 3,
                }
            ])
        if "AS hook_otel_matched_sessions" in sql:
            return _jsonl([
                {
                    "project_bucket": "alpha",
                    "hook_sessions": 8,
                    "otel_sessions": 10,
                    "hook_otel_matched_sessions": 6,
                }
            ])
        return ""

    out = study.theme_packets(fake_run, bucket="alpha", theme_ids=("TH-12",))
    integ = out["packets"]["alpha"][0]["deterministic_tables"]["attribution_integrity"]
    assert integ["host_name_fill_rate"] == pytest.approx(0.75)
    assert integ["output_length_null_rate"] == pytest.approx(0.5)
    assert integ["output_length_truncation_rate"] == pytest.approx(0.3)
    assert integ["hook_sessions"] == 8
    assert integ["otel_sessions"] == 10
    assert integ["hook_otel_matched_sessions"] == 6
    # Jaccard parity = 6 / (8 + 10 - 6) = 6 / 12 = 0.5
    assert integ["hook_otel_parity_rate"] == pytest.approx(0.5)


def test_telemetry_side_regime_markers_emitted_without_extract_json() -> None:
    origin = dt.date(2026, 10, 1)
    tasks: list[dict[str, Any]] = []
    for day_idx in range(20):
        day = (origin + dt.timedelta(days=day_idx)).isoformat()
        # Days 0..9: claude-code / sonnet / medium; Days 10..19: codex-app-server / gpt-5 / high
        switched = day_idx >= 10
        tasks.append(
            _task_row(
                "alpha",
                day,
                0,
                harness="codex-app-server" if switched else "claude-code",
                model="gpt-5" if switched else "claude-sonnet-4-5",
                effort="high" if switched else "medium",
            )
        )
    label_rows = [
        {
            "project_bucket": "alpha",
            "day": "2026-10-05",
            "classifier_version": 1,
            "question_version": "q-v1",
            "label_rows": 5,
        },
        {
            "project_bucket": "alpha",
            "day": "2026-10-14",
            "classifier_version": 2,
            "question_version": "q-v2",
            "label_rows": 6,
        },
    ]

    def fake_run(sql: str) -> str:
        if "AS label_rows" in sql:
            return _jsonl(label_rows)
        if "FROM introspection.task_diagnostics_snapshot" in sql and "LIMIT" in sql:
            return _jsonl(tasks)
        return ""

    out = study.theme_packets(
        fake_run,
        bucket="alpha",
        theme_ids=("TH-04",),
        window_mode="active_days",
        recent_days=10,
        prior_days=10,
    )
    markers = out["packets"]["alpha"][0]["ae19_gate"]["regime_markers"]
    kinds_by_date = {(m["date"], m["kind"]): m["label"] for m in markers}
    assert ("2026-10-11", "model_shift") in kinds_by_date
    assert ("2026-10-11", "harness_shift") in kinds_by_date
    assert ("2026-10-11", "effort_shift") in kinds_by_date
    assert ("2026-10-14", "classifier_version_shift") in kinds_by_date
    assert ("2026-10-14", "question_version_shift") in kinds_by_date


def test_longitudinal_rollups_used_when_days_exceeds_90() -> None:
    origin = dt.date(2026, 4, 1)
    rollup_rows: list[dict[str, Any]] = []
    # 160 active days: days 0..145 high errored rate (40%), days 146..159 resolved (0%)
    for day_idx in range(160):
        day = (origin + dt.timedelta(days=day_idx)).isoformat()
        recent = day_idx >= 146
        rollup_rows.append({
            "date": day,
            "project_bucket": "long-repo",
            "bucket_class": "code_repo",
            "harness": "claude-code",
            "model": "claude-opus-4-6",
            "effort": "high",
            "tasks": 10,
            "abandoned_red_verify_tasks": 0 if recent else 4,
            "ignored_instruction_tasks": 0 if recent else 3,
            "corrected_next_tasks": 0 if recent else 5,
            "corrected_next_den": 10,
            "assistant_friction_next_tasks": 0 if recent else 4,
            "v2_labelled_tasks": 10,
            "tool_calls": 50,
            "failed_tool_calls": 1 if recent else 15,
            "errored_tasks": 0 if recent else 4,
            "cache_cliff_tasks": 0 if recent else 3,
            "delegated_tasks": 4,
            "delegated_errored_tasks": 0 if recent else 2,
            "cost_usd": 10.0,
            "errored_cost_usd": 0.0 if recent else 4.0,
            "gate_bypass_tasks": 0 if recent else 2,
            "env_failure_tasks": 0 if recent else 3,
        })

    captured: list[str] = []

    def fake_run(sql: str) -> str:
        captured.append(sql)
        if "FROM introspection.daily_anchor_rollups AS r FINAL" in sql:
            return _jsonl(rollup_rows)
        return ""

    out = study.theme_packets(
        fake_run,
        bucket="long-repo",
        theme_ids=("TH-01", "TH-04", "TH-06", "TH-07", "TH-09", "TH-10", "TH-11"),
        days=180,
        recent_days=14,
        prior_days=120,
        window_mode="calendar",
        as_of="2026-09-07",
    )
    assert any("FROM introspection.daily_anchor_rollups AS r FINAL" in q for q in captured)
    by_id = {p["theme_id"]: p for p in out["packets"]["long-repo"]}
    assert by_id["TH-04"]["ae19_gate"]["active_days"] == 134
    assert by_id["TH-04"]["ae19_gate"]["trend_state"] == "improving_resolved"
    assert by_id["TH-09"]["ae19_gate"]["trend_state"] == "improving_resolved"
    assert by_id["TH-06"]["ae19_gate"]["trend_state"] == "improving_resolved"
    assert by_id["TH-11"]["ae19_gate"]["trend_state"] == "improving_resolved"

    # Default days=90 does NOT query daily_anchor_rollups FINAL
    captured_90: list[str] = []

    def capture_90(sql: str) -> str:
        captured_90.append(sql)
        return ""

    study.theme_packets(
        capture_90,
        bucket="long-repo",
        theme_ids=("TH-04",),
        days=90,
    )
    assert not any("daily_anchor_rollups" in q for q in captured_90)


def test_task_tool_outcomes_sql_filters_by_project_bucket() -> None:
    spec = theme_runner._ThemeFilterSpec(days=30)
    scoped = theme_runner._theme_task_tool_outcomes_sql(spec, "acme-app")
    assert "project_bucket = 'acme-app'" in scoped
    unscoped = theme_runner._theme_task_tool_outcomes_sql(spec, "")
    assert "project_bucket =" not in unscoped

    captured: list[str] = []

    def capture_outcomes(sql: str) -> str:
        captured.append(sql)
        return ""

    study.theme_packets(
        capture_outcomes,
        bucket="acme-app",
        theme_ids=("TH-11",),
    )
    outcome_sql = next(q for q in captured if "AS env_failure_calls" in q)
    assert "project_bucket = 'acme-app'" in outcome_sql


def test_all_three_w3_jev_actions_extracted_and_wired_with_p5_safety(tmp_path: Path) -> None:
    repo = tmp_path / "demo-repo"
    repo.mkdir()
    (repo / "AGENTS.md").write_text(
        "\n".join([
            "# Rules",
            "- Never run pip directly; always use uv run for Python commands.",
            "- Short",
            "```bash",
            "- This bullet inside a fenced block must be ignored.",
            "```",
            "1. Keep secrets out of /Users/alice/config token=sk-secret99999999.",
        ]),
        encoding="utf-8",
    )

    def fake_git(  # noqa: PLR0913
        repo_path: Path,
        project_bucket: str,
        *,
        since: str | None = None,
        until: str | None = None,
        session_windows: Sequence[Mapping[str, Any]] = (),
        max_commits: int = 200,
    ) -> dict[str, Any]:
        del repo_path, since, until, session_windows, max_commits
        return {
            "project_bucket": project_bucket,
            "commit_count": 1,
            "cochange_edges": 0,
            "commits": [
                {
                    "commit_sha": "abc123456789",
                    "commit_ts": "2026-11-10T10:00:00Z",
                    "comments_added": {
                        "doc_or_explanatory": 1,
                        "todo_fixme_hack": 0,
                        "suppression_bypass": 0,
                        "narration_boilerplate": 1,
                    },
                    "comment_excerpts": [
                        {
                            "item_id": "abc123456789:src/app.py:0",
                            "comment_excerpt": "increment counter for /Users/alice/app",
                        }
                    ],
                }
            ],
            "symbol_deltas": [],
            "test_deltas": [
                {
                    "commit_sha": "abc123456789",
                    "file_path": "tests/test_app.py",
                    "language": "python",
                    "delta_assertion_count": -2,
                    "delta_skip_xfail_count": 1,
                    "delta_mock_count": 0,
                    "after": {"assertion_count": 1},
                }
            ],
        }

    baseline = scope.RepoBaselineSnapshot(
        project_bucket="demo-repo",
        commit_sha="abc123456789",
        commit_ts="2026-11-10T10:00:00Z",
        languages={"python": 100},
        gates={"agents_md": True},
        governance_files={"AGENTS.md": 200},
        total_governance_bytes=200,
    )
    extracted = extract.extract(
        repo,
        bucket="demo-repo",
        until="2026-11-15T00:00:00Z",
        deps=study.ExtractDeps(
            git_extractor=fake_git,
            ae18_extractor=lambda *_a, **_kw: ((baseline,), ()),
            home_dir=tmp_path,
        ),
    )
    cands = extracted["jev_candidates"]
    assert set(cands) == {"test_assertion_weakened", "rule_mechanizable", "comment_value"}
    assert len(cands["rule_mechanizable"]) == 2
    assert all("/Users/alice" not in r["rule_text"] for r in cands["rule_mechanizable"])
    assert all("sk-secret99999999" not in r["rule_text"] for r in cands["rule_mechanizable"])
    assert "fenced block" not in json.dumps(cands["rule_mechanizable"])
    assert "/Users/alice" not in cands["comment_value"][0]["comment_excerpt"]

    # Also verify pure diff-line comment extraction helper directly
    diff_comments = extract._extract_comment_candidates_from_diff(
        "deadbeef12345678",
        {
            "src/mod.py": SimpleNamespace(
                added=("# Keep keys sorted for ClickHouse merge", "x = 1")
            ),
            "src/web.ts": SimpleNamespace(added=("// TODO: remove fallback",)),
        },
        limit=10,
    )
    assert len(diff_comments) == 2
    assert diff_comments[0]["comment_excerpt"] == "Keep keys sorted for ClickHouse merge"
    assert diff_comments[1]["comment_excerpt"] == "TODO: remove fallback"

    # Wire through theme_packets with jev_runner and confirm all 3 actions execute & P5-strip
    seen_actions: list[str] = []

    def fake_jev_runner(action_id: str, items: Sequence[Mapping[str, Any]]) -> dict[str, Any]:
        seen_actions.append(action_id)
        return {
            "action_id": action_id,
            "evaluated": len(items),
            "rule_text": "RAW MUST BE STRIPPED",
            "comment_excerpt": "RAW MUST BE STRIPPED",
            "diff_summary": "RAW MUST BE STRIPPED",
        }

    themed = study.theme_packets(
        lambda _sql: "",
        bucket="demo-repo",
        theme_ids=("TH-01", "TH-02", "TH-08"),
        extract_data=extracted,
        jev_runner=fake_jev_runner,
    )
    assert seen_actions == ["test_assertion_weakened", "rule_mechanizable", "comment_value"]
    serialized = json.dumps(themed)
    assert "RAW MUST BE STRIPPED" not in serialized


def test_study_theme_packets_loads_extract_json_and_extract_jsons_files_and_dirs(
    tmp_path: Path,
) -> None:
    single_file = tmp_path / "alpha.json"
    single_file.write_text(
        json.dumps({
            "project_bucket": "alpha",
            "ae18": {
                "latest_baseline": {
                    "gates": {"agents_md": True, "pre_commit": True, "ci": True},
                    "governance_files": {"AGENTS.md": 500},
                    "total_governance_bytes": 500,
                }
            },
        }),
        encoding="utf-8",
    )
    extract_dir = tmp_path / "extracts"
    extract_dir.mkdir()
    (extract_dir / "beta.json").write_text(
        json.dumps({
            "project_bucket": "beta",
            "ae18": {
                "latest_baseline": {
                    "gates": {"agents_md": False, "pre_commit": False, "ci": True},
                    "governance_files": {"CLAUDE.md": 300},
                    "total_governance_bytes": 300,
                }
            },
        }),
        encoding="utf-8",
    )
    (extract_dir / "ignored.txt").write_text("not json", encoding="utf-8")

    captured: list[str] = []

    def fake_run(sql: str) -> str:
        captured.append(sql)
        return ""

    out = study.theme_packets(
        fake_run,
        theme_ids=("TH-02",),
        extract_json=single_file,
        extract_jsons=[extract_dir],
        harness="claude-code",
        hygiene="clean_only",
        as_of="2026-11-20",
    )
    assert out["windows"]["as_of"] == "2026-11-20"
    assert out["filters"]["harness"] == "claude-code"
    assert out["filters"]["hygiene"] == "clean_only"
    assert set(out["packets"]) == {"alpha", "beta"}
    alpha_gov = out["packets"]["alpha"][0]["deterministic_tables"]["governance_footprint"]
    beta_gov = out["packets"]["beta"][0]["deterministic_tables"]["governance_footprint"]
    assert alpha_gov["has_agents_md"] is True
    assert beta_gov["has_claude_md"] is True
    assert any("harness = 'claude-code'" in q and "is_clean_interactive = 1" in q for q in captured)

    # Validation errors on missing path / invalid as_of
    with pytest.raises(ValueError, match="does not exist"):
        study.theme_packets(fake_run, extract_json=tmp_path / "missing.json")
    with pytest.raises(ValueError, match="invalid as_of"):
        study.theme_packets(fake_run, as_of="not-a-date")


def test_longitudinal_rollups_error_emits_caveat() -> None:
    def failing_run(sql: str) -> str:
        if "daily_anchor_rollups" in sql:
            raise facts.FactsError("table missing")
        return ""

    out = study.theme_packets(
        failing_run,
        bucket="alpha",
        theme_ids=("TH-04",),
        days=180,
    )
    caveats = out["packets"]["alpha"][0]["data_caveats"]
    assert any(c["code"] == "daily_anchor_rollups_unavailable" for c in caveats)


def test_shared_sql_helpers_and_regression_fixes() -> None:
    assert _sql.validate_db("introspection_v2") == "introspection_v2"
    with pytest.raises(ValueError, match="invalid database identifier"):
        _sql.validate_db("bad-db;")
    assert _sql.validate_positive("days", 1) == 1
    with pytest.raises(ValueError, match="days must be >= 1"):
        _sql.validate_positive("days", 0)
    assert _sql.as_int("3.6") == 4
    assert _sql.as_int("nan", default=7) == 7
    assert _sql.as_float("1.5") == pytest.approx(1.5)
    assert _sql.as_float(None, default=2.5) == pytest.approx(2.5)
    assert _sql.as_opt_float("") is None
    assert _sql.harness_clause("codex", "introspection", "t.") == (
        "t.harness IN ('codex-app-server', 'codex_cli_rs', 'codex_exec')"
    )
    assert _sql.harness_clause("claude-code", "introspection") == "harness = 'claude-code'"
    assert _sql.ENV_FAILURE_CATEGORIES == (
        "env_missing",
        "permission_sandbox",
        "path_not_found",
        "timeout_oom",
    )

    # extract._task_provenance_sql must not double-count inferred_compaction_count
    prov_sql = extract._task_provenance_sql("introspection", "'demo'", None, None, ())
    assert "t.compaction_count AS compactions" in prov_sql
    assert "inferred_compaction_count" not in prov_sql

    # theme_runner rollup SQL uses valid toDate(now(), 'UTC') and filters is_clean_interactive = 1
    rollup_sql = theme_runner._theme_rollup_rows_sql(
        theme_runner._ThemeFilterSpec(days=180, hygiene="clean_interactive"),
        "demo",
    )
    assert "toDate(now(), 'UTC')" in rollup_sql
    assert "now('UTC')" not in rollup_sql
    assert "r.is_clean_interactive = 1" in rollup_sql
    assert "structural_clean_tasks > 0" not in rollup_sql

    def _no_query(_sql_text: str) -> str:
        raise AssertionError("structural_clean must not query daily_anchor_rollups")

    by_bucket, caveats = theme_rollups._theme_rollup_rows(
        _no_query, theme_runner._ThemeFilterSpec(days=180, hygiene="structural_clean"), "demo"
    )
    assert by_bucket == {}
    assert [c["code"] for c in caveats] == ["daily_anchor_rollups_hygiene_unsupported"]

    # task tool outcomes SQL aligns with canonical 4 env failure categories
    outcome_sql = theme_runner._theme_task_tool_outcomes_sql(
        theme_runner._ThemeFilterSpec(days=30), "demo"
    )
    for cat in ("env_missing", "permission_sandbox", "path_not_found", "timeout_oom"):
        assert f"'{cat}'" in outcome_sql
    assert "'build_compile'" not in outcome_sql
    assert "'runtime_or_syntax'" not in outcome_sql

    # _theme_tasks_sql selects is_subagent directly
    tasks_sql = theme_runner._theme_tasks_sql(theme_runner._ThemeFilterSpec(days=30), "demo", 100)
    assert "is_subagent," in tasks_sql


def test_rollup_query_and_daily_series_support_assistant_corrections_and_tokens() -> None:
    sql = theme_runner._theme_rollup_rows_sql(theme_runner._ThemeFilterSpec(days=180), "demo")
    for col in (
        "assistant_correction_next_tasks",
        "subagent_cost_usd",
        "input_tokens",
        "output_tokens",
        "subagent_tokens",
        "errored_tokens",
        "structural_clean_tokens",
        "verified_edit_tokens",
    ):
        assert f"sum(r.{col}) AS {col}" in sql
    assert facts.rollup_non_empty_predicate("r.") in sql

    # Mixed legacy + v2 rows on same day, plus pre-upgrade legacy fallback & subagent-only row
    rows = [
        # Pre-upgrade legacy row (assistant_correction_next_tasks defaulted to 0, v2=0 -> fallback)
        {
            "date": "2026-06-01",
            "project_bucket": "demo",
            "harness": "claude-code",
            "model": "claude-opus-4-6",
            "effort": "high",
            "tasks": 4,
            "corrected_next_tasks": 3,
            "corrected_next_den": 4,
            "assistant_friction_next_tasks": 0,
            "assistant_correction_next_tasks": 0,
            "v2_labelled_tasks": 0,
            "cost_usd": 4.0,
            "errored_cost_usd": 1.0,
            "input_tokens": 10_000,
            "output_tokens": 2_000,
            "subagent_tokens": 1_500,
            "errored_tokens": 3_000,
            "structural_clean_tokens": 12_000,
            "verified_edit_tokens": 8_000,
        },
        # Mixed v1+v2 row (3 legacy corrections + 2 v2 assistant + 1 v2 env -> ac=5, af=2)
        {
            "date": "2026-06-01",
            "project_bucket": "demo",
            "harness": "codex-app-server",
            "model": "gpt-5.4",
            "effort": "medium",
            "tasks": 6,
            "corrected_next_tasks": 6,
            "corrected_next_den": 6,
            "assistant_friction_next_tasks": 2,
            "assistant_correction_next_tasks": 5,
            "v2_labelled_tasks": 3,
            "cost_usd": 6.0,
            "errored_cost_usd": 0.0,
            "input_tokens": 20_000,
            "output_tokens": 4_000,
            "subagent_tokens": 0,
            "errored_tokens": 0,
            "structural_clean_tokens": 24_000,
            "verified_edit_tokens": 12_000,
        },
        # Pure v2 row where all corrections were env/external (ac=0 MUST stay 0)
        {
            "date": "2026-06-02",
            "project_bucket": "demo",
            "harness": "claude-code",
            "model": "claude-opus-4-6",
            "effort": "high",
            "tasks": 5,
            "corrected_next_tasks": 2,
            "corrected_next_den": 5,
            "assistant_friction_next_tasks": 0,
            "assistant_correction_next_tasks": 0,
            "v2_labelled_tasks": 5,
            "cost_usd": 5.0,
            "errored_cost_usd": 0.0,
        },
        # Subagent-only row (tasks=0, spend & tokens > 0)
        {
            "date": "2026-06-02",
            "project_bucket": "demo",
            "harness": "codex-app-server",
            "model": "gpt-5.4",
            "effort": "medium",
            "tasks": 0,
            "cost_usd": 2.0,
            "subagent_cost_usd": 2.0,
            "errored_cost_usd": 2.0,
            "input_tokens": 4_000,
            "output_tokens": 1_000,
            "subagent_tokens": 5_000,
            "errored_tokens": 5_000,
        },
    ]
    by_day = theme_runner._aggregate_rollups_by_day(rows)
    assert by_day["2026-06-01"]["assistant_correction_next_tasks"] == pytest.approx(8.0)
    assert by_day["2026-06-01"]["input_tokens"] == pytest.approx(30_000.0)
    assert by_day["2026-06-01"]["output_tokens"] == pytest.approx(6_000.0)
    assert by_day["2026-06-01"]["subagent_tokens"] == pytest.approx(1_500.0)
    assert by_day["2026-06-02"]["assistant_correction_next_tasks"] == pytest.approx(0.0)
    assert by_day["2026-06-02"]["subagent_cost_usd"] == pytest.approx(2.0)
    assert by_day["2026-06-02"]["subagent_tokens"] == pytest.approx(5_000.0)

    series = theme_runner._daily_series_from_rollups("demo", rows)
    th07 = {pt["date"]: pt for pt in series["TH-07"]}
    assert (th07["2026-06-01"]["numerator"], th07["2026-06-01"]["denominator"]) == (8.0, 10.0)
    assert (th07["2026-06-02"]["numerator"], th07["2026-06-02"]["denominator"]) == (0.0, 5.0)
    th09 = {pt["date"]: pt for pt in series["TH-09"]}
    assert (th09["2026-06-02"]["numerator"], th09["2026-06-02"]["denominator"]) == (2.0, 7.0)


def test_short_historical_ranges_outside_snapshot_window_use_rollups() -> None:
    today = dt.date(2026, 12, 8)
    # 30-day historical window (Jun 1 - Jun 30) is outside the current 90-day snapshot window.
    hist_spec = theme_runner._ThemeFilterSpec(
        days=30,
        since="2026-06-01T00:00:00Z",
        until="2026-06-30T23:59:59Z",
    )
    assert theme_rollups._uses_longitudinal_rollups(hist_spec, dt.date(2026, 6, 30), today=today)

    # Historical until-only window (no since) also reaches outside current snapshot window.
    until_only_spec = theme_runner._ThemeFilterSpec(
        days=30,
        until="2026-06-30T23:59:59Z",
    )
    assert theme_rollups._uses_longitudinal_rollups(
        until_only_spec, dt.date(2026, 6, 30), today=today
    )

    # Recent 30-day window (no since) uses rollups so 14d+42d AE-19 history isn't starved.
    recent_30_spec = theme_runner._ThemeFilterSpec(days=30)
    assert theme_rollups._uses_longitudinal_rollups(recent_30_spec, today, today=today)

    # Default 90-day current window stays on task_diagnostics_snapshot.
    current_90_spec = theme_runner._ThemeFilterSpec(days=90)
    assert not theme_rollups._uses_longitudinal_rollups(current_90_spec, today, today=today)


def test_themes_30d_fetches_56d_rollups_filters_zero_task_buckets_and_applies_categories() -> None:
    today = dt.datetime.now(dt.UTC).date()
    origin = today - dt.timedelta(days=55)
    rollup_rows: list[dict[str, Any]] = []
    for day_idx in range(56):
        day = (origin + dt.timedelta(days=day_idx)).isoformat()
        recent = day_idx >= 42
        rollup_rows.append({
            "date": day,
            "project_bucket": "active-repo",
            "bucket_class": "code_repo",
            "harness": "claude-code",
            "model": "claude-opus-4-6",
            "effort": "high",
            "tasks": 5,
            "tool_calls": 20,
            "failed_tool_calls": 0 if recent else 8,
            "errored_tasks": 0 if recent else 2,
            "cost_usd": 5.0,
            "errored_cost_usd": 0.0 if recent else 2.0,
        })
    # Stale bucket only in prior 56d rollup (0 tasks in 30d task_diagnostics_snapshot)
    rollup_rows.append({
        "date": origin.isoformat(),
        "project_bucket": "stale-prior-only",
        "bucket_class": "code_repo",
        "harness": "claude-code",
        "model": "claude-opus-4-6",
        "effort": "high",
        "tasks": 10,
        "tool_calls": 40,
        "failed_tool_calls": 4,
        "errored_tasks": 1,
        "cost_usd": 4.0,
        "errored_cost_usd": 0.5,
    })
    active_task = _task_row("active-repo", today.isoformat(), 0)
    subagent_only_task = _task_row("subagent-only-repo", today.isoformat(), 1, is_subagent=1)
    orphan_tool = {
        "project_bucket": "orphan-tools-only",
        "outcome": "succeeded",
        "error_category": "",
        "calls": 3,
    }
    captured: list[str] = []

    def fake_run(sql: str) -> str:
        captured.append(sql)
        if "FROM introspection.daily_anchor_rollups AS r FINAL" in sql:
            return _jsonl(rollup_rows)
        if "FROM introspection.task_diagnostics_snapshot" in sql and "LIMIT" in sql:
            return _jsonl([active_task, subagent_only_task])
        if "GROUP BY project_bucket, outcome, error_category" in sql:
            return _jsonl([orphan_tool])
        return ""

    out = study.theme_packets(
        fake_run,
        theme_ids=("TH-04",),
        days=30,
        bucket_class="code_generation",
        include_unattributed=True,
    )
    # Only active-repo has root tasks in the 30-day window; 0-task buckets are excluded.
    assert list(out["packets"]) == ["active-repo"]
    assert out["bucket_count"] == 1
    assert out["filters"]["bucket_class"] == "code_generation"
    assert out["filters"]["include_unattributed"] is True

    # Rollup SQL fetched 56 days so AE-19 classified active-repo instead of insufficient_history.
    rollup_sql = next(
        q for q in captured if "FROM introspection.daily_anchor_rollups AS r FINAL" in q
    )
    assert "INTERVAL 56 DAY" in rollup_sql
    assert "r.bucket_class IN ('code_repo', 'config_tooling', 'unattributed')" in rollup_sql
    assert out["packets"]["active-repo"][0]["ae19_gate"]["trend_state"] == "improving_resolved"

    task_sql = next(q for q in captured if "FROM introspection.task_diagnostics_snapshot" in q)
    assert "bucket_class IN ('code_repo', 'config_tooling', 'unattributed')" in task_sql


def test_themes_active_days_as_of_bounds_sql_and_prevents_future_leakage() -> None:
    origin = dt.date(2026, 10, 1)
    # 30 calm days (Oct 1..Oct 30) + 14 post-cutoff regression days (Oct 31..Nov 13).
    rows = [
        _task_row(
            "alpha",
            (origin + dt.timedelta(days=offset)).isoformat(),
            slot,
            errored=1 if offset >= 30 else 0,
            duration_seconds=300.0 if offset >= 30 else 10.0,
        )
        for offset in range(44)
        for slot in range(2)
    ]
    captured: list[str] = []

    def fake_run(sql: str) -> str:
        captured.append(sql)
        if "FROM introspection.task_diagnostics_snapshot" in sql and "LIMIT" in sql:
            # Return all rows (including future ones) to verify in-memory gating too.
            return _jsonl(rows)
        return ""

    out = study.theme_packets(
        fake_run,
        bucket="alpha",
        theme_ids=("TH-04",),
        window_mode="active_days",
        recent_days=14,
        prior_days=16,
        as_of="2026-10-30",
    )
    task_sql = next(
        q for q in captured if "FROM introspection.task_diagnostics_snapshot" in q and "LIMIT" in q
    )
    assert "start_ts <= parseDateTime64BestEffort('2026-10-30T23:59:59Z', 6, 'UTC')" in task_sql
    th04 = out["packets"]["alpha"][0]
    assert th04["ae19_gate"]["active_days"] == 30
    assert th04["ae19_gate"]["trend_state"] == "persistent_flat"
    drift_stratum = th04["deterministic_tables"]["drift_status"]["strata"][0]
    assert drift_stratum["alert"] is False
    assert drift_stratum["observed_days"] == 14
    assert drift_stratum["baseline_days"] == 16


def test_historical_theme_tables_populate_from_rollups_and_mark_snapshot_details_unavailable() -> (
    None
):
    origin = dt.date(2026, 1, 1)
    rollup_rows = [
        {
            "date": (origin + dt.timedelta(days=offset)).isoformat(),
            "project_bucket": "hist-repo",
            "bucket_class": "code_repo",
            "harness": "claude-code",
            "model": "claude-sonnet-4-6",
            "effort": "high",
            "service_tier": "standard",
            "tasks": 5,
            "edited_source_tasks": 4,
            "verified_tasks": 3,
            "abandoned_red_verify_tasks": 1,
            "ended_on_failed_tool_tasks": 1,
            "post_edit_vcs_diff_tasks": 2,
            "error_burst_tasks": 1,
            "edit_ping_pong_tasks": 1,
            "ignored_instruction_tasks": 1,
            "missed_context_tasks": 1,
            "labelled_tasks": 4,
            "corrected_next_tasks": 1,
            "corrected_next_den": 4,
            "assistant_friction_next_tasks": 1,
            "env_friction_next_tasks": 1,
            "proactive_gap_next_tasks": 1,
            "proactive_gap_next_den": 4,
            "assistant_correction_next_tasks": 1,
            "v2_labelled_tasks": 3,
            "tool_calls": 20,
            "explicit_outcome_calls": 16,
            "failed_tool_calls": 4,
            "zero_edit_verify_flakes": 1,
            "duplicate_exact_rereads": 2,
            "compaction_count": 2,
            "inferred_compaction_count": 1,
            "sidecar_judge_calls": 2,
            "sidecar_judge_seconds": 3.5,
            "sidecar_judge_cost_usd": 0.05,
            "sidecar_judge_fired": 1,
            "errored_tasks": 1,
            "interrupted_tasks": 1,
            "steered_tasks": 1,
            "interrupt_observed_tasks": 5,
            "steer_observed_tasks": 5,
            "cache_cliff_tasks": 1,
            "delegated_tasks": 2,
            "delegated_errored_tasks": 1,
            "delegations": 3,
            "cost_usd": 10.0,
            "subagent_cost_usd": 2.5,
            "errored_cost_usd": 2.0,
            "failure_recovery_seconds": 30.0,
            "failure_recovery_tokens": 1500.0,
            "cache_creation_5m_tokens": 1000.0,
            "cache_creation_1h_tokens": 3000.0,
            "input_tokens": 10000,
            "output_tokens": 2000,
            "gate_bypasses": 1,
            "gate_bypass_tasks": 1,
            "env_failure_calls": 2,
            "env_failure_tasks": 1,
        }
        for offset in range(20)
    ]

    def fake_run(sql: str) -> str:
        if "FROM introspection.daily_anchor_rollups AS r FINAL" in sql:
            return _jsonl(rollup_rows)
        return ""

    out = study.theme_packets(
        fake_run,
        bucket="hist-repo",
        theme_ids=(
            "TH-01",
            "TH-03",
            "TH-04",
            "TH-05",
            "TH-06",
            "TH-07",
            "TH-09",
            "TH-10",
            "TH-11",
            "TH-12",
        ),
        since="2026-01-01",
        until="2026-01-20",
        as_of="2026-01-20",
    )
    by_id = {p["theme_id"]: p for p in out["packets"]["hist-repo"]}

    th09 = by_id["TH-09"]["deterministic_tables"]
    assert th09["data_coverage"] == "rollup_only"
    assert th09["spend_concentration"]["tasks"] == 100
    assert th09["spend_concentration"]["total_cost_usd"] == pytest.approx(200.0)
    assert th09["spend_concentration"]["total_tokens"] == 240_000
    assert th09["spend_concentration"]["mean_cost_usd"] == pytest.approx(2.0)
    assert th09["spend_concentration"]["errored_spend_usd"] == pytest.approx(40.0)
    assert th09["spend_concentration"]["median_cost_usd"] is None
    assert th09["spend_concentration"]["p95_cost_usd"] is None
    assert th09["spend_concentration"]["gini_coefficient"] is None
    assert th09["spend_concentration"]["top_10pct_spend_share"] is None
    assert th09["subagent_share"]["subagent_cost_usd"] == pytest.approx(50.0)
    assert th09["service_tier_breakdown"][0]["service_tier"] == "standard"
    assert th09["service_tier_breakdown"][0]["total_cost_usd"] == pytest.approx(200.0)
    assert any(c["code"] == "historical_rollup_backed" for c in by_id["TH-09"]["data_caveats"])

    th01 = by_id["TH-01"]["deterministic_tables"]
    assert th01["flakes_and_abandoned"]["total_tasks"] == 100
    assert th01["flakes_and_abandoned"]["verified_edit_rate"] == pytest.approx(0.75)

    th03 = by_id["TH-03"]["deterministic_tables"]
    assert th03["retry_and_burst_metrics"]["total_tool_calls"] == 400
    assert th03["retry_and_burst_metrics"]["explicit_outcome_calls"] == 320
    assert th03["retry_and_burst_metrics"]["tool_failure_rate"] == pytest.approx(0.25)
    assert th03["retry_and_burst_metrics"]["mcp_errors"] is None
    assert th03["unknown_outcome_calls"] is None


def test_themes_extract_buckets_respect_bucket_class_and_include_unattributed() -> None:
    code_extract = {
        "project_bucket": "my-code-repo",
        "ae18": {"latest_baseline": {"gates": {"agents_md": True}}, "changepoints": []},
        "bridges": {
            "jev_guard": {
                "events": [{"project_bucket": "unattributed", "policy": "p1", "decision": "block"}]
            }
        },
    }
    docs_extract = {
        "project_bucket": "docs:planning",
        "ae18": {"latest_baseline": {"gates": {"agents_md": False}}, "changepoints": []},
    }

    prose_only = study.theme_packets(
        lambda _sql: "",
        bucket_class="prose_generation",
        theme_ids=("TH-02",),
        extract_by_bucket={"my-code-repo": code_extract, "docs:planning": docs_extract},
    )
    assert list(prose_only["packets"]) == ["docs:planning"]

    code_no_unattr = study.theme_packets(
        lambda _sql: "",
        bucket_class="code_generation",
        include_unattributed=False,
        theme_ids=("TH-02",),
        extract_data=code_extract,
    )
    assert list(code_no_unattr["packets"]) == ["my-code-repo"]

    code_with_unattr = study.theme_packets(
        lambda _sql: "",
        bucket_class="code_generation",
        include_unattributed=True,
        theme_ids=("TH-02",),
        extract_data=code_extract,
    )
    assert sorted(code_with_unattr["packets"]) == ["my-code-repo", "unattributed"]


def test_th03_explicit_outcome_denominator_aligned_between_snapshot_and_rollups() -> None:
    from agent_introspection.analysis import themes

    # 10 total tool calls: 6 succeeded, 2 failed, 1 policy_blocked, 1 unknown => 8 explicit outcomes
    snap_task = {
        "date": "2026-10-01",
        "tool_calls": 10,
        "explicit_outcome_calls": 8,
        "failed_tool_calls": 2,
        "unknown_outcome_calls": 1,
    }
    snap_points = themes._derive_daily_points(
        themes.THEME_REGISTRY["TH-03"],
        themes.BucketData(project_bucket="demo", tasks=[snap_task]),
    )
    rollup_points = theme_runner._daily_series_from_rollups(
        "demo",
        [
            {
                "date": "2026-10-01",
                "tasks": 1,
                "tool_calls": 10,
                "explicit_outcome_calls": 8,
                "failed_tool_calls": 2,
            }
        ],
    )["TH-03"]
    assert snap_points[0]["numerator"] == pytest.approx(2.0)
    assert rollup_points[0]["numerator"] == pytest.approx(2.0)
    assert snap_points[0]["denominator"] == pytest.approx(8.0)
    assert rollup_points[0]["denominator"] == pytest.approx(8.0)

    # Pre-migration rollup row (explicit_outcome_calls=0, tool_calls>0) falls back to tool_calls.
    legacy_points = theme_runner._daily_series_from_rollups(
        "demo",
        [
            {
                "date": "2026-09-01",
                "tasks": 1,
                "tool_calls": 10,
                "explicit_outcome_calls": 0,
                "failed_tool_calls": 2,
            }
        ],
    )["TH-03"]
    assert legacy_points[0]["denominator"] == pytest.approx(10.0)

    # Migrated snapshot task with 0 explicit outcomes (all unknown/policy_blocked) is excluded.
    zero_explicit = {
        "date": "2026-10-02",
        "tool_calls": 5,
        "explicit_outcome_calls": 0,
        "failed_tool_calls": 0,
    }
    assert themes._th03_metric_pair(zero_explicit) == (0.0, 0.0)


def test_th07_rollup_series_prefers_v2_followup_labelled_columns_for_dashboard_parity() -> None:
    v2_row = {
        "date": "2026-10-10",
        "tasks": 20,
        "corrected_next_tasks": 10,
        "corrected_next_den": 20,
        "v2_labelled_tasks": 12,
        "assistant_correction_next_tasks": 6,
        "v2_followup_labelled_tasks": 8,
        "v2_assistant_correction_next_tasks": 2,
    }
    assert theme_runner._row_assistant_corrections(v2_row) == pytest.approx(2.0)
    th07_v2 = theme_runner._daily_series_from_rollups("demo", [v2_row])["TH-07"][0]
    assert th07_v2["numerator"] == pytest.approx(2.0)
    assert th07_v2["denominator"] == pytest.approx(8.0)
    assert th07_v2["tasks"] == 8

    legacy_row = {
        "date": "2026-09-10",
        "tasks": 20,
        "corrected_next_tasks": 5,
        "corrected_next_den": 15,
        "v2_labelled_tasks": 10,
        "assistant_correction_next_tasks": 3,
        "v2_followup_labelled_tasks": 0,
        "v2_assistant_correction_next_tasks": 0,
    }
    th07_legacy = theme_runner._daily_series_from_rollups("demo", [legacy_row])["TH-07"][0]
    assert th07_legacy["numerator"] == pytest.approx(3.0)
    assert th07_legacy["denominator"] == pytest.approx(15.0)
    assert th07_legacy["tasks"] == 15


def test_th04_probe_query_and_summary_align_effective_model_and_completed_runs_only() -> None:
    from agent_introspection.analysis import theme_drift

    spec = theme_runner._ThemeFilterSpec(days=90, database="introspection", until="2026-10-04")
    sql = theme_runner._probe_runs_sql(spec, recent_days=14)
    assert "coalesce(nullIf(model, ''), response_model) AS model" in sql
    assert "exec_status = 'completed'" in sql
    assert "JSONExtractString(details_json, 'status')" in sql
    assert "avgIf(passed_f, exec_status = 'completed') AS pass_rate" in sql

    root_tasks = [
        {"harness": "claude-code", "model": "claude-sonnet-4-5", "is_subagent": 0},
    ]
    # Recent runs all timed out (recent_runs=0 completed) -> must NOT trigger probe_regression
    probe_rows = [
        {
            "harness": "claude-code",
            "model": "",
            "response_model": "claude-sonnet-4-5",
            "effort": "high",
            "probe_id": "verify-after-edit",
            "runs": 8,
            "completed_runs": 4,
            "timeout_runs": 4,
            "error_runs": 0,
            "pass_rate": 1.0,
            "proactive_pass_rate": 1.0,
            "recent_runs": 0,
            "recent_pass_rate": None,
            "baseline_runs": 4,
            "baseline_pass_rate": 1.0,
            "last_run_ts": "2026-10-04 12:00:00",
        }
    ]
    summary = theme_drift._summarize_bucket_probes(root_tasks, probe_rows)
    assert summary["available"] is True
    assert summary["total_runs"] == 8
    assert summary["completed_runs"] == 4
    assert summary["pass_rate"] == pytest.approx(1.0)
    assert summary["probes"][0]["model"] == "claude-sonnet-4-5"
    assert summary["probes"][0]["pass_rate_delta"] is None
    assert theme_drift._resolve_drift_overall_status([], summary) == "probe_only"

    # When zero runs completed at all, probe summary is unavailable (no false regression)
    all_timeout = [
        {
            "harness": "claude-code",
            "model": "claude-sonnet-4-5",
            "effort": "high",
            "probe_id": "verify-after-edit",
            "runs": 4,
            "completed_runs": 0,
            "timeout_runs": 4,
            "error_runs": 0,
            "pass_rate": 0.0,
            "recent_runs": 0,
            "recent_pass_rate": None,
            "baseline_runs": 0,
            "baseline_pass_rate": None,
            "last_run_ts": "2026-10-04 12:00:00",
        }
    ]
    timeout_summary = theme_drift._summarize_bucket_probes(root_tasks, all_timeout)
    assert timeout_summary["available"] is False
    assert timeout_summary["pass_rate"] is None
    assert timeout_summary["probes"][0]["pass_rate"] is None
    assert theme_drift._resolve_drift_overall_status([], timeout_summary) == "insufficient_data"


def test_retrospective_as_of_filters_future_extract_baselines_faults_and_jev_candidates() -> None:
    extract_payload: dict[str, Any] = {
        "project_bucket": "alpha",
        "bucket_class": "code_repo",
        "window": {"since": "2026-09-01", "until": "2026-11-30"},
        "ae18": {
            "latest_baseline": {
                "commit_sha": "future00000001",
                "commit_ts": "2026-11-20T12:00:00Z",
                "gates": {"agents_md": True, "ci": True, "pre_commit": True},
                "governance_files": {"AGENTS.md": 500, "CLAUDE.md": 200},
                "total_governance_bytes": 700,
            },
            "baseline_history": [
                {
                    "commit_sha": "past0000000001",
                    "commit_ts": "2026-10-01T12:00:00Z",
                    "gates": {"agents_md": False, "ci": True, "pre_commit": False},
                    "governance_files": {"CLAUDE.md": 200},
                    "total_governance_bytes": 200,
                },
                {
                    "commit_sha": "future00000001",
                    "commit_ts": "2026-11-20T12:00:00Z",
                    "gates": {"agents_md": True, "ci": True, "pre_commit": True},
                    "governance_files": {"AGENTS.md": 500, "CLAUDE.md": 200},
                    "total_governance_bytes": 700,
                },
            ],
            "changepoints": [
                {
                    "commit_sha": "past0000000001",
                    "commit_ts": "2026-10-01T12:00:00Z",
                    "categories": ["governance"],
                    "subject": "add CLAUDE.md",
                },
                {
                    "commit_sha": "future00000001",
                    "commit_ts": "2026-11-20T12:00:00Z",
                    "categories": ["governance"],
                    "subject": "add AGENTS.md later",
                },
            ],
        },
        "git": {
            "commits": [
                {
                    "commit_sha": "past0000000001",
                    "commit_ts": "2026-10-05T10:00:00Z",
                    "comments_added": {"why": 1},
                },
                {
                    "commit_sha": "future00000002",
                    "commit_ts": "2026-11-25T10:00:00Z",
                    "comments_added": {"todo": 2},
                },
            ],
            "test_deltas": [
                {
                    "commit_sha": "past0000000001",
                    "commit_ts": "2026-10-05T10:00:00Z",
                    "file_path": "tests/test_a.py",
                    "language": "python",
                    "delta_assertion_count": -1,
                    "after": {"assertion_count": 3},
                },
                {
                    "commit_sha": "future00000002",
                    "commit_ts": "2026-11-25T10:00:00Z",
                    "file_path": "tests/test_b.py",
                    "language": "python",
                    "delta_assertion_count": -4,
                    "after": {"assertion_count": 1},
                },
            ],
            "symbol_deltas": [],
        },
        "fault_linkage": {
            "observation_cutoff": "2026-11-30T23:59:59Z",
            "records": [
                {
                    "commit_sha": "past0000000001",
                    "commit_ts": "2026-10-05T10:00:00Z",
                    "file_path": "src/a.py",
                    "qualified_name": "a.run",
                    "windows": {"7d": {"tool_failures": 1}, "30d": {"tool_failures": 1}},
                },
                {
                    "commit_sha": "future00000002",
                    "commit_ts": "2026-11-25T10:00:00Z",
                    "file_path": "src/b.py",
                    "qualified_name": "b.run",
                    "windows": {"7d": {"tool_failures": 3}, "30d": {"tool_failures": 3}},
                },
            ],
        },
        "bridges": {
            "agent_rails": {
                "events": [
                    {
                        "ts": "2026-10-06T09:00:00Z",
                        "project_bucket": "alpha",
                        "rule_id": "past-rule",
                        "decision": "block",
                    },
                    {
                        "ts": "2026-11-26T09:00:00Z",
                        "project_bucket": "alpha",
                        "rule_id": "future-rule",
                        "decision": "block",
                    },
                ]
            }
        },
        "jev_candidates": {
            "test_assertion_weakened": [
                {"item_id": "past0000000001:tests/test_a.py", "diff_summary": "past"},
                {"item_id": "future00000002:tests/test_b.py", "diff_summary": "future"},
            ],
            "rule_mechanizable": [
                {"item_id": "CLAUDE.md:L1", "rule_text": "Keep unit tests deterministic"},
                {"item_id": "AGENTS.md:L1", "rule_text": "Added after cutoff"},
            ],
            "comment_value": [
                {
                    "item_id": "past00000000:src/a.py:0",
                    "commit_ts": "2026-10-05T10:00:00Z",
                    "comment_excerpt": "Past comment",
                },
                {
                    "item_id": "future000000:src/b.py:0",
                    "commit_ts": "2026-11-25T10:00:00Z",
                    "comment_excerpt": "Future comment",
                },
            ],
        },
    }
    as_of = dt.date(2026, 10, 31)
    (
        ae18_base,
        markers,
        ast_snaps,
        faults,
        fault_cutoff,
        jev_cands,
        _telemetry_ok,
        _caveats,
    ) = theme_extracts._extract_fields_for_bucket(extract_payload, observation_date=as_of)

    assert ae18_base["has_agents_md"] is False
    assert ae18_base["has_claude_md"] is True
    assert ae18_base["total_instruction_bytes"] == 200
    assert [m["date"] for m in markers] == ["2026-10-01"]
    assert [s.get("file_path") for s in ast_snaps if s.get("is_test_file")] == ["tests/test_a.py"]
    assert [f["commit_sha"] for f in faults] == ["past0000000001"]
    assert fault_cutoff == "2026-10-31T23:59:59Z"
    assert [i["item_id"] for i in jev_cands["test_assertion_weakened"]] == [
        "past0000000001:tests/test_a.py"
    ]
    assert [i["item_id"] for i in jev_cands["rule_mechanizable"]] == ["CLAUDE.md:L1"]
    assert [i["item_id"] for i in jev_cands["comment_value"]] == ["past00000000:src/a.py:0"]

    hook_events = theme_extracts._collect_hook_events(
        [("alpha", extract_payload)], "alpha", observation_date=as_of
    )
    assert [e["source"] for e in hook_events] == ["agent_rails:past-rule"]


def test_themes_active_days_uses_unbounded_rollup_lookback_and_portfolio_health() -> None:
    as_of = dt.date(2026, 12, 10)
    # 27 active days spaced every 4 days -> spans 104 calendar days (>56 calendar days!)
    rollup_rows: list[dict[str, Any]] = []
    for idx in range(27):
        day = (as_of - dt.timedelta(days=(26 - idx) * 4)).isoformat()
        recent = idx >= 13
        rollup_rows.append({
            "date": day,
            "project_bucket": "repo-good",
            "bucket_class": "code_repo",
            "harness": "claude-code",
            "model": "claude-opus-4-6",
            "effort": "high",
            "tasks": 10,
            "errored_tasks": 0,
            "tool_calls": 20,
            "explicit_outcome_calls": 20,
            "failed_tool_calls": 1,
            "corrected_next_tasks": 2,
            "corrected_next_den": 10,
            "v2_followup_labelled_tasks": 10,
            "v2_assistant_correction_next_tasks": 1 if recent else 0,
            "unclassified_correction_tasks": 0,
            "input_tokens": 1000,
            "output_tokens": 200,
            "errored_tokens": 0,
            "cost_usd": 1.0,
            "errored_cost_usd": 0.0,
            "env_failure_tasks": 0,
        })
        rollup_rows.append({
            "date": day,
            "project_bucket": "repo-bad",
            "bucket_class": "code_repo",
            "harness": "claude-code",
            "model": "claude-opus-4-6",
            "effort": "high",
            "tasks": 10,
            "errored_tasks": 4 if recent else 1,
            "tool_calls": 20,
            "explicit_outcome_calls": 20,
            "failed_tool_calls": 6 if recent else 1,
            "corrected_next_tasks": 5,
            "corrected_next_den": 10,
            "v2_followup_labelled_tasks": 10,
            "v2_assistant_correction_next_tasks": 5 if recent else 1,
            "unclassified_correction_tasks": 1,
            "input_tokens": 1000,
            "output_tokens": 200,
            "errored_tokens": 400 if recent else 100,
            "cost_usd": 1.0,
            "errored_cost_usd": 0.4 if recent else 0.1,
            "env_failure_tasks": 3 if recent else 0,
        })
    captured: list[str] = []

    def fake_run(sql: str) -> str:
        captured.append(sql)
        if "FROM introspection.daily_anchor_rollups AS r FINAL" in sql:
            return _jsonl(rollup_rows)
        if "FROM introspection.task_diagnostics_snapshot" in sql and "LIMIT" in sql:
            return _jsonl([_task_row("repo-good", as_of.isoformat(), 0)])
        return ""

    out = study.theme_packets(
        fake_run,
        days=14,
        window_mode="active_days",
        as_of=as_of,
        theme_ids=("TH-04",),
        portfolio=True,
    )
    rollup_sql = next(
        q for q in captured if "FROM introspection.daily_anchor_rollups AS r FINAL" in q
    )
    assert "INTERVAL 56 DAY" not in rollup_sql
    assert "INTERVAL 14 DAY" not in rollup_sql
    th04_gate = out["packets"]["repo-good"][0]["ae19_gate"]
    assert th04_gate["active_days"] == 27
    assert th04_gate["recent_rate"] == pytest.approx(0.0)
    assert th04_gate["prior_rate"] == pytest.approx(0.0)

    portfolio = {row["theme_id"]: row for row in out["portfolio_theme_health"]}
    assert len(portfolio) == 12
    assert "TH-13" in portfolio
    assert portfolio["TH-04"]["best_bucket"] == "repo-good"
    assert portfolio["TH-04"]["worst_bucket"] == "repo-bad"
    assert portfolio["TH-07"]["best_bucket"] == "repo-good"
    assert portfolio["TH-07"]["worst_bucket"] == "repo-bad"
    assert portfolio["TH-09"]["errored_spend_share"] is not None
    assert portfolio["TH-11"]["metric"] == "env_friction_rate"
    assert portfolio["TH-12"]["unattributed_rate"] == pytest.approx(0.0)


def test_theme_packets_non_portfolio_calendar_merges_safety_into_task_points() -> None:
    """Default non-portfolio calendar path without rollups must merge safety into task points."""
    captured: list[str] = []
    task_rows = [
        {
            **_task_row("acme-app", "2026-11-10", 0),
            "tool_calls": 100,
            "policy_blocked_calls": 0,
            "gate_bypasses": 0,
        },
        {
            **_task_row("acme-app", "2026-12-01", 1),
            "tool_calls": 100,
            "policy_blocked_calls": 2,
            "gate_bypasses": 0,
        },
        {
            **_task_row("acme-app", "2026-12-02", 2),
            "tool_calls": 50,
            "policy_blocked_calls": 0,
            "gate_bypasses": 0,
        },
    ]
    safety_events = [
        {
            "ts": "2026-12-01 10:05:00",
            "harness": "claude-code",
            "session_id": "s-1",
            "event_family": "secret_exposure",
            "kind": "prefixed_key",
            "surface": "tool_output",
            "tool_name": "exec_command",
            "command_head": "curl",
            "detail": "",
            "snippet": "",
            "targets": [],
            "project_bucket": "acme-app",
            "bucket_class": "code_repo",
            "exposure_tier": "compromise",
        }
    ]
    safety_daily = [
        {
            "date": "2026-12-01",
            "project_bucket": "acme-app",
            "compromise_secret_exposures": 1,
            "compromise_sensitive_access": 0,
        }
    ]

    def fake_run(sql: str) -> str:
        captured.append(sql)
        if "FROM introspection.task_diagnostics_snapshot" in sql and "LIMIT" in sql:
            return _jsonl(task_rows)
        if "FROM introspection.safety_events_snapshot AS s" in sql and "ASOF LEFT JOIN" in sql:
            return _jsonl(safety_daily)
        if "FROM introspection.safety_events_snapshot AS s" in sql and "LIMIT" in sql:
            return _jsonl(safety_events)
        return ""

    out = study.theme_packets(
        fake_run,
        days=60,
        window_mode="calendar",
        as_of=dt.date(2026, 12, 3),
        theme_ids=("TH-13",),
        portfolio=False,
    )
    assert not any("FROM introspection.daily_anchor_rollups" in q for q in captured)
    gate = out["packets"]["acme-app"][0]["ae19_gate"]
    # Recent window: Dec 1 (2 policy blocks + 1 exposure = 3/100, 1 task)
    # plus Dec 2 clean day (0/50, 1 task) -> 3/150 across 2 recent tasks.
    # Prior window: Nov 10 (0/100, 1 task). Total: 3 active days, 3 tasks.
    assert gate["active_days"] == 3
    assert gate["total_tasks"] == 3
    assert gate["recent_rate"] == pytest.approx(3.0 / 150.0, abs=1e-5)
    assert gate["prior_rate"] == pytest.approx(0.0)


def test_theme_packets_until_date_preserves_post_midnight_safety_scan_cushion() -> None:
    """Public --until YYYY-MM-DD must scan s.ts through YYYY-MM-(DD+1) 23:59:59, not 00:00:00."""
    captured: list[str] = []
    task_rows = [
        {
            **_task_row("acme-app", "2026-12-07", 0),
            "start_ts": "2026-12-07 23:55:00",
            "end_ts": "2026-12-08 00:10:00",
            "tool_calls": 100,
            "policy_blocked_calls": 2,
            "gate_bypasses": 0,
        }
    ]
    safety_daily = [
        {
            "date": "2026-12-07",
            "project_bucket": "acme-app",
            "compromise_secret_exposures": 1,
            "compromise_sensitive_access": 0,
        }
    ]

    def fake_run(sql: str) -> str:
        captured.append(sql)
        if "FROM introspection.task_diagnostics_snapshot" in sql and "LIMIT" in sql:
            return _jsonl(task_rows)
        if "FROM introspection.safety_events_snapshot AS s" in sql and "ASOF LEFT JOIN" in sql:
            # Verify scan upper bound preserves full end-of-day time (+1d -> 2026-12-08T23:59:59Z)
            # and resolved effective_ts is filtered by the exact normalized until cutoff.
            assert "parseDateTime64BestEffort('2026-12-08T23:59:59Z', 6, 'UTC')" in sql
            assert (
                "effective_ts >= parseDateTime64BestEffort('2026-12-01T00:00:00Z', 6, 'UTC')" in sql
            )
            assert (
                "effective_ts <= parseDateTime64BestEffort('2026-12-07T23:59:59Z', 6, 'UTC')" in sql
            )
            return _jsonl(safety_daily)
        return ""

    out = study.theme_packets(
        fake_run,
        since="2026-12-01",
        until="2026-12-07",
        window_mode="calendar",
        theme_ids=("TH-13",),
        portfolio=False,
    )
    safety_daily_queries = [
        q
        for q in captured
        if "FROM introspection.safety_events_snapshot AS s" in q and "ASOF LEFT JOIN" in q
    ]
    assert len(safety_daily_queries) == 1
    assert "acme-app" in out["packets"]
    # Also verify single-day BucketData: 2 policy blocks + 1 exposure over 100 calls -> 3/100.
    from agent_introspection.analysis import themes

    single_bucket = themes.BucketData(
        project_bucket="acme-app",
        bucket_class="code_repo",
        tasks=task_rows,
        safety_daily_rows=safety_daily,
    )
    assert themes._derive_daily_points(themes.THEME_REGISTRY["TH-13"], single_bucket) == [
        {"date": "2026-12-07", "numerator": 3.0, "denominator": 100.0, "tasks": 1}
    ]


def test_theme_packets_days14_fixture_spike_uses_full_56d_baseline() -> None:
    """--days 14 must evaluate fixture spike against full 56d baseline (1/day -> stable)."""
    as_of = dt.date(2026, 12, 10)
    captured: list[str] = []
    # Display-window events only cover the requested 14 days (1 fixture warning/day).
    recent_events = [
        {
            "ts": f"{(as_of - dt.timedelta(days=offset)).isoformat()} 10:00:00",
            "harness": "codex_exec",
            "session_id": f"s-{offset}",
            "event_family": "secret_exposure",
            "kind": "prefixed_key",
            "surface": "tool_output",
            "tool_name": "exec_command",
            "command_head": "pytest",
            "detail": "",
            "snippet": "",
            "targets": ["tests/fixtures/canaries.py"],
            "project_bucket": "acme-app",
            "bucket_class": "code_repo",
            "exposure_tier": "test_fixture_warning",
        }
        for offset in range(14)
    ]
    # Longitudinal 56-day safety daily rows have a flat 1 fixture warning/day stream.
    safety_daily_56d = [
        {
            "date": (as_of - dt.timedelta(days=offset)).isoformat(),
            "project_bucket": "acme-app",
            "compromise_secret_exposures": 0,
            "compromise_sensitive_access": 0,
            "fixture_warnings": 1,
        }
        for offset in range(56)
    ]
    task_rows = [_task_row("acme-app", as_of.isoformat(), 0)]

    def fake_run(sql: str) -> str:
        captured.append(sql)
        if "FROM introspection.task_diagnostics_snapshot" in sql and "LIMIT" in sql:
            return _jsonl(task_rows)
        if "FROM introspection.safety_events_snapshot AS s" in sql and "ASOF LEFT JOIN" in sql:
            assert "AS fixture_warnings" in sql
            return _jsonl(safety_daily_56d)
        if "FROM introspection.safety_events_snapshot AS s" in sql and "LIMIT" in sql:
            return _jsonl(recent_events)
        return ""

    out = study.theme_packets(
        fake_run,
        days=14,
        window_mode="calendar",
        as_of=as_of,
        theme_ids=("TH-13",),
        portfolio=False,
    )
    pkt = out["packets"]["acme-app"][0]
    spike = pkt["deterministic_tables"]["safety_summary"]["fixture_warning_spike"]
    assert spike["status"] == "stable"
    assert spike["state"] == "stable"
    assert spike["spike_detected"] is False
    assert spike["recent_14d"] == 14
    assert spike["prior_42d"] == 42
    assert spike["prior_14d_equiv"] == pytest.approx(14.0)
    assert spike["ratio"] == pytest.approx(1.0)
    assert not any(c["code"] == "fixture_warning_spike" for c in pkt["data_caveats"])


def test_theme_packets_safety_daily_failure_propagates_unavailable_caveat_and_trends() -> None:
    """FactsError in safety daily query must mark TH-13 trends unavailable, not zero."""
    from agent_introspection import facts as facts_mod

    as_of = dt.date(2026, 12, 10)
    rollup_rows = [
        {
            "date": (as_of - dt.timedelta(days=offset)).isoformat(),
            "project_bucket": "acme-app",
            "bucket_class": "code_repo",
            "harness": "claude-code",
            "model": "claude-opus-4-6",
            "effort": "high",
            "tasks": 10,
            "errored_tasks": 1,
            "tool_calls": 100,
            "explicit_outcome_calls": 100,
            "failed_tool_calls": 2,
            "policy_blocked_calls": 0,
            "gate_bypasses": 0,
            "gate_bypass_tasks": 0,
            "input_tokens": 1000,
            "output_tokens": 200,
            "errored_tokens": 100,
            "cost_usd": 1.0,
            "errored_cost_usd": 0.1,
        }
        for offset in range(56)
    ]
    safety_events = [
        {
            "ts": f"{as_of.isoformat()} 10:00:00",
            "harness": "codex_exec",
            "session_id": "sess-real-leak",
            "event_family": "secret_exposure",
            "kind": "prefixed_key",
            "surface": "tool_output",
            "tool_name": "exec_command",
            "command_head": "curl",
            "detail": "",
            "snippet": "",
            "targets": [],
            "project_bucket": "acme-app",
            "bucket_class": "code_repo",
            "exposure_tier": "compromise",
        }
    ]
    task_rows = [_task_row("acme-app", as_of.isoformat(), 0)]

    def fake_run(sql: str) -> str:
        if "FROM introspection.daily_anchor_rollups AS r FINAL" in sql:
            return _jsonl(rollup_rows)
        if "FROM introspection.task_diagnostics_snapshot" in sql and "LIMIT" in sql:
            return _jsonl(task_rows)
        if "FROM introspection.safety_events_snapshot AS s" in sql and "ASOF LEFT JOIN" in sql:
            raise facts_mod.FactsError("Code: 241. Memory limit exceeded for /Users/alice")
        if "FROM introspection.safety_events_snapshot AS s" in sql and "LIMIT" in sql:
            return _jsonl(safety_events)
        return ""

    out = study.theme_packets(
        fake_run,
        days=14,
        window_mode="calendar",
        as_of=as_of,
        theme_ids=("TH-13",),
        portfolio=True,
    )
    top_caveats = out.get("data_caveats", [])
    assert any(c["code"] == "safety_daily_unavailable" for c in top_caveats)
    assert "/Users/alice" not in json.dumps(out)

    pkt = out["packets"]["acme-app"][0]
    assert any(c["code"] == "safety_daily_unavailable" for c in pkt["data_caveats"])
    assert pkt["ae19_gate"]["trend_state"] == "unavailable"
    assert pkt["ae19_gate"]["recent_rate"] is None
    assert pkt["ae19_gate"]["prior_rate"] is None
    assert pkt["ae19_gate"]["rate_ratio"] is None

    summary = pkt["deterministic_tables"]["safety_summary"]
    assert summary["status"] == "ok"
    assert summary["trend_status"] == "unavailable"
    assert summary["compromise_secret_exposures"] == 1
    assert summary["fixture_warning_spike"]["status"] == "insufficient_baseline"
    assert summary["fixture_warning_spike"]["spike_detected"] is False

    portfolio = {row["theme_id"]: row for row in out["portfolio_theme_health"]}
    th13_port = portfolio["TH-13"]
    assert th13_port["status"] == "unavailable"
    assert th13_port["state"] == "unavailable"
    assert th13_port["recent_rate"] is None
    assert th13_port["prior_rate"] is None
    assert th13_port["best_bucket"] is None
    assert th13_port["worst_bucket"] is None
    assert any(c["code"] == "safety_daily_unavailable" for c in th13_port["data_caveats"])
    # Unrelated portfolio themes still compute normally from rollups.
    assert portfolio["TH-04"]["recent_rate"] == pytest.approx(0.1)


def test_theme_packets_intraday_until_and_historical_as_of_safety_queries() -> None:
    """Intraday --until filters exact effective_ts; >90d --as-of queries retained live views."""
    # 1. Intraday --until 2026-12-07T12:00:00Z scans +1d cushion for 11:55->12:05 tasks
    #    while excluding 17:00 tasks via exact effective_ts <= 2026-12-07T12:00:00Z.
    intraday_sqls: list[str] = []

    def record_intraday(sql: str) -> str:
        intraday_sqls.append(sql)
        return ""

    study.theme_packets(
        record_intraday,
        since="2026-12-01T00:00:00Z",
        until="2026-12-07T12:00:00Z",
        window_mode="calendar",
        theme_ids=("TH-13",),
        portfolio=False,
    )
    daily_sql = next(q for q in intraday_sqls if "AS fixture_warnings" in q)
    assert "s.ts <= parseDateTime64BestEffort('2026-12-08T12:00:00Z', 6, 'UTC')" in daily_sql
    assert (
        "effective_ts <= parseDateTime64BestEffort('2026-12-07T12:00:00Z', 6, 'UTC')" in daily_sql
    )

    # 2. Historical --as-of older than SNAPSHOT_DAYS (90d) switches safety queries to live views.
    old_as_of = dt.datetime.now(dt.UTC).date() - dt.timedelta(days=120)
    hist_sqls: list[str] = []

    def record_hist(sql: str) -> str:
        hist_sqls.append(sql)
        return ""

    study.theme_packets(
        record_hist,
        days=14,
        as_of=old_as_of,
        window_mode="calendar",
        theme_ids=("TH-13",),
        portfolio=True,
    )
    hist_events_sql = next(q for q in hist_sqls if "AS exposure_tier" in q and "LIMIT" in q)
    hist_daily_sql = next(q for q in hist_sqls if "AS fixture_warnings" in q)
    assert "FROM introspection.safety_events AS s" in hist_events_sql
    assert "safety_events_snapshot" not in hist_events_sql
    assert "FROM introspection.safety_events AS s" in hist_daily_sql
    assert "FROM introspection.task_outcomes\n" in hist_daily_sql
    assert "safety_events_snapshot" not in hist_daily_sql
    assert "task_outcomes_snapshot" not in hist_daily_sql
    assert "task_diagnostics_snapshot" not in hist_daily_sql


def test_theme_packets_active_days_unbounded_safety_daily_covers_older_rollup_days() -> None:
    """Active-day safety lookback stays unbounded, including pre-rollup safety-only days."""
    as_of = dt.datetime.now(dt.UTC).date()
    # Exclusively recent task rollups (last 14 calendar days) + 6 older safety-only days
    # preceding the earliest task rollup (>120 days ago, older than SNAPSHOT_DAYS=90d).
    recent_dates = [as_of - dt.timedelta(days=i) for i in range(14)]
    older_safety_only_dates = [as_of - dt.timedelta(days=120 + i * 5) for i in range(6)]
    rollup_rows = [
        {
            "date": day.isoformat(),
            "project_bucket": "sparse-app",
            "bucket_class": "code_repo",
            "harness": "codex_exec",
            "model": "gpt-5.4",
            "effort": "high",
            "tasks": 2,
            "errored_tasks": 0,
            "tool_calls": 50,
            "explicit_outcome_calls": 50,
            "failed_tool_calls": 0,
            "policy_blocked_calls": 0,
            "gate_bypasses": 0,
            "gate_bypass_tasks": 0,
            "input_tokens": 1000,
            "output_tokens": 200,
            "errored_tokens": 0,
            "cost_usd": 0.5,
            "errored_cost_usd": 0.0,
        }
        for day in recent_dates
    ]
    # 1 exposure on each of the 6 older pre-rollup safety-only days (rate 6/6 = 1.0 in prior)
    # and 1 exposure on as_of in the recent 14 rollup days (rate 1/700 in recent).
    safety_daily_rows = [
        *[
            {
                "date": day.isoformat(),
                "project_bucket": "sparse-app",
                "compromise_secret_exposures": 1,
                "compromise_sensitive_access": 0,
                "fixture_warnings": 0,
            }
            for day in reversed(older_safety_only_dates)
        ],
        {
            "date": as_of.isoformat(),
            "project_bucket": "sparse-app",
            "compromise_secret_exposures": 1,
            "compromise_sensitive_access": 0,
            "fixture_warnings": 0,
        },
    ]
    task_rows = [_task_row("sparse-app", as_of.isoformat(), 0)]
    captured_sqls: list[str] = []

    def fake_run(sql: str) -> str:
        captured_sqls.append(sql)
        if "FROM introspection.daily_anchor_rollups AS r FINAL" in sql:
            return _jsonl(rollup_rows)
        if "FROM introspection.task_diagnostics_snapshot" in sql and "LIMIT" in sql:
            return _jsonl(task_rows)
        if "AS fixture_warnings" in sql:
            return _jsonl(safety_daily_rows)
        return ""

    out = study.theme_packets(
        fake_run,
        days=14,
        recent_days=14,
        prior_days=6,
        window_mode="active_days",
        as_of=as_of,
        theme_ids=("TH-13",),
        portfolio=True,
    )
    daily_sql = next(q for q in captured_sqls if "AS fixture_warnings" in q)
    # Must be genuinely unbounded (no lower bound clamped to earliest rollup date or - INTERVAL)
    assert "s.ts >=" not in daily_sql
    assert "effective_ts >=" not in daily_sql
    assert "- INTERVAL" not in daily_sql
    assert "FROM introspection.safety_events AS s" in daily_sql
    assert "FROM introspection.task_outcomes\n" in daily_sql
    assert "safety_events_snapshot" not in daily_sql
    assert "task_outcomes_snapshot" not in daily_sql
    assert "task_diagnostics_snapshot" not in daily_sql

    pkt = out["packets"]["sparse-app"][0]
    # Recent 14 active days (task rollups): 1 exposure / (14 * 50 = 700 calls)
    # Prior 6 active days (pre-rollup safety-only days >120d ago): 6 exposures / 6 = 1.0
    assert pkt["ae19_gate"]["recent_rate"] == pytest.approx(1 / 700, abs=1e-6)
    assert pkt["ae19_gate"]["prior_rate"] == pytest.approx(1.0, abs=1e-6)

    portfolio = {row["theme_id"]: row for row in out["portfolio_theme_health"]}
    assert portfolio["TH-13"]["recent_rate"] == pytest.approx(1 / 700, abs=1e-6)
    assert portfolio["TH-13"]["prior_rate"] == pytest.approx(1.0, abs=1e-6)

    # Active-day mode with hygiene filter also stays unbounded against retained live views.
    no_rollup_sqls: list[str] = []

    def record_no_rollups(sql: str) -> str:
        no_rollup_sqls.append(sql)
        return ""

    study.theme_packets(
        record_no_rollups,
        days=14,
        window_mode="active_days",
        as_of=as_of,
        hygiene="clean_interactive",
        theme_ids=("TH-13",),
        portfolio=False,
    )
    unbounded_sql = next(q for q in no_rollup_sqls if "AS fixture_warnings" in q)
    assert "FROM introspection.safety_events AS s" in unbounded_sql
    assert "FROM introspection.task_outcomes\n" in unbounded_sql
    assert "safety_events_snapshot" not in unbounded_sql
    assert "task_outcomes_snapshot" not in unbounded_sql
    assert "task_diagnostics_snapshot" not in unbounded_sql
    assert "- INTERVAL" not in unbounded_sql


def _historical_hygiene_rollup_rows(as_of: dt.date) -> list[dict[str, Any]]:
    days = [as_of - dt.timedelta(days=i) for i in range(28)]
    return [
        {
            "date": day.isoformat(),
            "project_bucket": "hist-app",
            "bucket_class": "code_repo",
            "harness": "codex_exec",
            "model": "gpt-5.4",
            "effort": "medium",
            "service_tier": "normal",
            "tasks": 2,
            "tool_calls": 50,
            "explicit_outcome_calls": 50,
            "failed_tool_calls": 0,
            "policy_blocked_calls": 0,
            "gate_bypasses": 0,
            "gate_bypass_tasks": 0,
            "input_tokens": 1000,
            "output_tokens": 200,
            "errored_tokens": 0,
            "cost_usd": 0.5,
            "errored_cost_usd": 0.0,
        }
        for day in days
    ]


def test_theme_packets_historical_as_of_clean_interactive_uses_retained_rollups() -> None:
    """Historical >90d --as-of with --hygiene clean_interactive uses retained rollups."""
    as_of = dt.datetime.now(dt.UTC).date() - dt.timedelta(days=120)
    rollup_rows = _historical_hygiene_rollup_rows(as_of)
    safety_events_rows = [
        {
            "ts": f"{as_of.isoformat()} 10:05:00",
            "harness": "codex_exec",
            "session_id": "sess-hist-clean",
            "event_family": "secret_exposure",
            "kind": "prefixed_key",
            "surface": "tool_output",
            "tool_name": "exec_command",
            "command_head": "cat",
            "detail": "codex.tool_result",
            "snippet": "prod_key [REDACTED]",
            "targets": [],
            "project_bucket": "hist-app",
            "bucket_class": "code_repo",
            "exposure_tier": "compromise",
        },
    ]
    safety_daily_rows = [
        {
            "date": as_of.isoformat(),
            "project_bucket": "hist-app",
            "th13_affected_calls": 1,
            "compromise_affected_calls": 1,
            "compromise_secret_exposures": 1,
            "compromise_sensitive_access": 0,
            "fixture_warnings": 0,
        },
    ]

    clean_sqls: list[str] = []

    def fake_run_clean(sql: str) -> str:
        clean_sqls.append(sql)
        if "FROM introspection.daily_anchor_rollups AS r FINAL" in sql:
            return _jsonl(rollup_rows)
        if "AS fixture_warnings" in sql:
            return _jsonl(safety_daily_rows)
        if "FROM introspection.safety_events AS s" in sql:
            return _jsonl(safety_events_rows)
        return ""

    out = study.theme_packets(
        fake_run_clean,
        days=14,
        as_of=as_of,
        hygiene="clean_interactive",
        theme_ids=("TH-13",),
        portfolio=True,
    )
    events_sql = next(
        q
        for q in clean_sqls
        if "FROM introspection.safety_events AS s" in q and "AS fixture_warnings" not in q
    )
    daily_sql = next(q for q in clean_sqls if "AS fixture_warnings" in q)
    for q in (events_sql, daily_sql):
        assert "daily_anchor_rollups AS r_hyg FINAL" in q
        assert "r_hyg.is_clean_interactive = 1" in q
        assert "task_diagnostics" not in q

    pkt = out["packets"]["hist-app"][0]
    summary = pkt["deterministic_tables"]["safety_summary"]
    assert summary["compromise_secret_exposures"] == 1
    assert summary["flagged_sessions"] == 1
    assert [row["session_id"] for row in pkt["flagged_examples"]] == ["sess-hist-clean"]
    assert pkt["ae19_gate"]["recent_rate"] == pytest.approx(1 / 700, abs=1e-6)
    portfolio = {row["theme_id"]: row for row in out["portfolio_theme_health"]}
    assert portfolio["TH-13"]["recent_rate"] == pytest.approx(1 / 700, abs=1e-6)


def test_theme_packets_historical_as_of_structural_clean_flags_unavailable() -> None:
    """Historical >90d --hygiene structural_clean returns explicit unavailable caveats."""
    as_of = dt.datetime.now(dt.UTC).date() - dt.timedelta(days=120)
    rollup_rows = _historical_hygiene_rollup_rows(as_of)
    struct_sqls: list[str] = []

    def fake_run_structural(sql: str) -> str:
        struct_sqls.append(sql)
        if "FROM introspection.daily_anchor_rollups AS r FINAL" in sql:
            return _jsonl(rollup_rows)
        return ""

    out_struct = study.theme_packets(
        fake_run_structural,
        bucket="hist-app",
        days=14,
        as_of=as_of,
        hygiene="structural_clean",
        theme_ids=("TH-13",),
        portfolio=True,
    )
    assert not any("FROM introspection.safety_events" in q for q in struct_sqls)
    assert not any("FROM introspection.task_diagnostics\n" in q for q in struct_sqls)
    struct_portfolio = {row["theme_id"]: row for row in out_struct["portfolio_theme_health"]}
    assert struct_portfolio["TH-13"]["status"] == "unavailable"
    assert any(
        c["code"] == "safety_daily_unavailable"
        for c in struct_portfolio["TH-13"].get("data_caveats", [])
    )
    pkt = out_struct["packets"]["hist-app"][0]
    assert pkt["deterministic_tables"]["safety_summary"]["status"] == "unavailable"
    top_codes = {c["code"] for c in out_struct.get("data_caveats", [])}
    assert "safety_events_unavailable" in top_codes
    assert "safety_daily_unavailable" in top_codes
