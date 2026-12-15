from __future__ import annotations

from agent_introspection.diagnosis import filters, study, summary


def test_task_where_falls_back_to_structural_clean_for_unattributed_scopes() -> None:
    for spec in (
        filters._FilterSpec(days=30, bucket_class="code_generation", include_unattributed=True),
        filters._FilterSpec(days=30, bucket_class="", include_unattributed=True),
        filters._FilterSpec(days=30, bucket="unattributed", bucket_class="code_generation"),
        filters._FilterSpec(days=30, bucket="unattributed"),
    ):
        where = filters._task_where(spec)
        assert "is_structural_clean = 1" in where
        assert "is_clean_interactive = 1" not in where

    # No duplicate is_structural_clean when structural_clean=True is already requested.
    drift_where = filters._task_where(
        filters._FilterSpec(days=30, bucket_class="code_generation", include_unattributed=True),
        structural_clean=True,
    )
    assert drift_where.count("is_structural_clean = 1") == 1


def test_rollup_where_keeps_clean_interactive_on_attributed_rows_when_including_unattributed() -> (
    None
):
    where = filters._rollup_where(
        filters._FilterSpec(days=30, bucket_class="code_generation", include_unattributed=True),
        alias="r.",
    )
    assert "(r.is_clean_interactive = 1 OR r.bucket_class = 'unattributed')" in where
    assert "r.is_structural_clean = 1" not in where


def test_theme_packets_defaults_to_structural_clean_when_including_unattributed() -> None:
    captured: list[str] = []

    def fake_run(sql: str) -> str:
        captured.append(sql)
        return ""

    out = study.theme_packets(
        fake_run,
        theme_ids=("TH-04",),
        days=90,
        bucket_class="code_generation",
        include_unattributed=True,
    )
    assert out["filters"]["hygiene"] == "structural_clean"
    task_sql = next(q for q in captured if "FROM introspection.task_diagnostics_snapshot" in q)
    assert "is_structural_clean = 1" in task_sql
    assert "is_clean_interactive = 1" not in task_sql
    assert "bucket_class IN ('code_repo', 'config_tooling', 'unattributed')" in task_sql


def test_summary_safety_daily_falls_back_to_structural_clean_for_unattributed() -> None:
    captured: list[str] = []

    def fake_run(sql: str) -> str:
        captured.append(sql)
        return ""

    spec = filters._FilterSpec(days=30, bucket_class="code_generation", include_unattributed=True)
    _rows, available, caveats = summary._summary_safety_daily(
        fake_run, spec, window_mode="calendar"
    )
    assert available is True
    assert caveats == []
    safety_sql = next(q for q in captured if "FROM introspection.safety_events_snapshot" in q)
    assert "t.is_structural_clean = 1" in safety_sql
    assert "t.is_clean_interactive = 1" not in safety_sql
