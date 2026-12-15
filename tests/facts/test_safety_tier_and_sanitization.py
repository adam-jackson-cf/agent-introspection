from __future__ import annotations

from agent_introspection.facts import store as facts


def _view_stmt(sql_file: str, view_name: str) -> str:
    views_sql = facts.view_file_statements(sql_file)[0]
    return next(
        s
        for s in facts.split_statements(views_sql)
        if f"CREATE OR REPLACE VIEW introspection.{view_name}" in s
    )


def test_pipeline_raw_sanitization_computes_real_long_status() -> None:
    sanit = _view_stmt("003_views.sql", "pipeline_raw_sanitization")
    assert "toUInt64(0) AS long_status" not in sanit
    assert "lengthUTF8(JSONExtractString(body, 'failure_signature')) > 160" in sanit
    assert "lengthUTF8(JSONExtractString(body, 'error_signature')) > 160" in sanit
    assert "lengthUTF8(JSONExtractString(body, 'status_message')) > 160" in sanit
    assert "lengthUTF8(JSONExtractString(body, 'payload', 'failure_signature')) > 160" in sanit
    assert "k NOT IN ('targets', 'prompt_text')" in sanit
    assert "lengthUTF8(JSONExtractString(body, 'attrs', k)) > 512" in sanit
    assert "AS long_status" in sanit


def test_safety_events_exposure_tier_decoupled_from_eval_bucket_shortcut() -> None:
    safety = _view_stmt("004_safety.sql", "safety_events")
    tier_idx = safety.index("AS exposure_tier")
    tier_expr = safety[safety.rindex("toLowCardinality(if(", 0, tier_idx) : tier_idx]
    assert "bucket_class = 'eval_sandbox'" not in tier_expr
    assert "startsWith(toString(project_bucket), 'eval:')" not in tier_expr
    # Fixture-path, test-runner, and fixture-marker rules remain intact.
    assert "segment_count <= 1" in tier_expr
    assert "is_fixture_match = 1" in tier_expr
