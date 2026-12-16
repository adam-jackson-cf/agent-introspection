"""Tests for checks.sql_schema ClickHouse SQL schema-catalog validator."""

from __future__ import annotations

from pathlib import Path

from checks import sql_schema


def test_catalog_contains_core_tables_views_and_snapshots() -> None:
    catalog = sql_schema.build_catalog()
    assert catalog["session_buckets_cache"] == frozenset({
        "session_id",
        "project_bucket",
        "bucket_class",
    })
    assert "harness" not in catalog["session_buckets_cache"]
    assert "is_clean_interactive" in catalog["daily_anchor_rollups"]
    assert "is_structural_clean" not in catalog["daily_anchor_rollups"]
    for table in (
        "task_diagnostics_snapshot",
        "tool_calls_snapshot",
        "safety_events_snapshot",
        "usage_events_snapshot",
        "hook_events",
        "spans",
        "logs",
        "canonical_events",
    ):
        assert table in catalog
        assert len(catalog[table]) >= 3


def test_sql_schema_passes_on_repository() -> None:
    assert sql_schema.main([]) == 0


def test_sql_schema_catches_invalid_unqualified_and_qualified_columns() -> None:
    catalog = sql_schema.build_catalog()

    bad_cache = "SELECT harness, session_id FROM introspection.session_buckets_cache"
    cache_issues = sql_schema.check_sql_text(bad_cache, catalog, source="synthetic.sql", line=10)
    assert len(cache_issues) == 1
    assert "unknown column harness on introspection.session_buckets_cache" in cache_issues[0]

    bad_rollup = (
        "SELECT r.is_structural_clean FROM introspection.daily_anchor_rollups AS r FINAL "
        "WHERE r.date >= toDate({start:DateTime64(3, 'UTC')})"
    )
    rollup_issues = sql_schema.check_sql_text(bad_rollup, catalog, source="synthetic.sql", line=20)
    assert len(rollup_issues) == 1
    assert (
        "unknown column r.is_structural_clean on introspection.daily_anchor_rollups"
        in (rollup_issues[0])
    )


def test_sql_schema_catches_invalid_columns_in_ts_and_python_files(tmp_path: Path) -> None:
    catalog = sql_schema.build_catalog()

    ts_file = tmp_path / "bad_views.ts"
    ts_file.write_text(
        'const ROLLUPS = "introspection.daily_anchor_rollups";\n'
        "export const Q = `SELECT r.is_structural_clean FROM ${ROLLUPS} AS r FINAL "
        "WHERE r.harness = {harness:String}`;\n"
        "export const Q2 = `WITH raw AS (SELECT harness, log_id FROM introspection.logs) "
        "SELECT r.harness FROM raw AS r WHERE r.log_id IN ("
        "SELECT harness, session_id FROM introspection.session_buckets_cache)`;\n",
        encoding="utf-8",
    )
    ts_issues = sql_schema.check_paths([ts_file], catalog)
    assert any("r.is_structural_clean" in issue for issue in ts_issues)
    assert any(
        "unknown column harness on introspection.session_buckets_cache" in issue
        for issue in ts_issues
    )

    py_file = tmp_path / "bad_diag.py"
    py_file.write_text(
        "def q(db: str) -> str:\n"
        '    return f"SELECT r.nonexistent_metric FROM {db}.daily_anchor_rollups AS r FINAL"\n',
        encoding="utf-8",
    )
    py_issues = sql_schema.check_paths([py_file], catalog)
    assert len(py_issues) == 1
    assert "r.nonexistent_metric" in py_issues[0]


def test_sql_schema_accepts_valid_aliases_ctes_and_lambdas() -> None:
    catalog = sql_schema.build_catalog()
    valid = """
    WITH
        scoped AS (
            SELECT td.harness AS h, td.session_id AS sid
            FROM introspection.task_diagnostics_snapshot AS td
            WHERE td.is_structural_clean = 1
        )
    SELECT
        r.harness AS harness,
        arrayCount(x -> x != '', r.session_ids) AS n_sessions,
        sum(r.tasks) AS total_tasks
    FROM introspection.daily_anchor_rollups AS r FINAL
    WHERE r.is_clean_interactive = 1
        AND r.date >= toDate({start:DateTime64(3, 'UTC')})
        AND r.session_ids[1] IN (SELECT session_id FROM introspection.session_buckets_cache)
    GROUP BY harness
    ORDER BY total_tasks DESC
    """
    assert sql_schema.check_sql_text(valid, catalog) == []
