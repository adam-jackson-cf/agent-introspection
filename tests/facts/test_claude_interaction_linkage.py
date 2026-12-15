from __future__ import annotations

from agent_introspection.facts import store as facts


def _view_sql(filename: str, view_name: str) -> str:
    prefix = f"CREATE OR REPLACE VIEW {facts.DATABASE}.{view_name} AS"
    for stmt in facts.split_statements(facts.render_view_sql(filename)):
        if stmt.startswith(prefix):
            return stmt
    raise AssertionError(f"view {view_name!r} not found in {filename}")


def test_claude_code_tool_calls_links_by_parent_span_or_trace_asof_without_5s_cutoff() -> None:
    sql = _view_sql("003_views.sql", "tool_calls")
    cc_branch = sql.split("WHERE l.harness = 'claude-code' AND l.event_name = 'tool_result'")[0]
    cc_branch = cc_branch.rsplit("UNION ALL", 1)[-1]

    assert "any(parent_span_id) AS tool_parent_span_id" in cc_branch
    assert "ci_parent.interaction_span = s.tool_parent_span_id" in cc_branch
    assert "ASOF LEFT JOIN" in cc_branch
    assert "interaction_end + INTERVAL 5 SECOND" not in cc_branch


def test_claude_code_requests_and_prompts_drop_5s_post_interaction_cutoff() -> None:
    sql = _view_sql("003_views.sql", "task_outcomes")
    requests_block = sql.split("claude_requests AS (")[1].split("claude_subagent_spans AS (")[0]
    prompts_block = sql.split("claude_prompts AS (")[1].split("claude_hooks AS (")[0]

    assert "ci_parent.interaction_span = raw_r.parent_span_id" in requests_block
    assert "ci_asof.interaction_span != ''" in requests_block
    assert "interaction_end + INTERVAL 5 SECOND" not in requests_block
    assert "interaction_end + INTERVAL 5 SECOND" not in prompts_block
