from __future__ import annotations

from agent_introspection.facts import store as facts
from agent_introspection.host import profiles


def _view_sql(filename: str, view_name: str) -> str:
    prefix = f"CREATE OR REPLACE VIEW {facts.DATABASE}.{view_name} AS"
    for stmt in facts.split_statements(facts.render_view_sql(filename)):
        if stmt.startswith(prefix):
            return stmt
    raise AssertionError(f"view {view_name!r} not found in {filename}")


def test_agy_tool_calls_projects_exit_code_and_marks_nonzero_failed() -> None:
    sql = _view_sql("003_views.sql", "tool_calls")
    agy_branch = sql.rsplit("UNION ALL", 1)[-1]

    assert "harness = 'antigravity-cli'" in agy_branch
    assert (
        "mapContains(attrs_number, 'agy.command.exit_code') "
        "AND attrs_number['agy.command.exit_code'] != 0"
    ) in agy_branch
    assert (
        "if(mapContains(attrs_number, 'agy.command.exit_code'), "
        "toNullable(toFloat64(attrs_number['agy.command.exit_code'])), "
        "CAST(NULL, 'Nullable(Float64)'))"
    ) in agy_branch
    assert (
        "concat('exit_code=', toString(toInt64(attrs_number['agy.command.exit_code'])))"
    ) in agy_branch


def test_codex_spawn_sessions_unions_antigravity_parent_conversation_edges() -> None:
    sql = _view_sql("003_views.sql", "codex_spawn_sessions")

    assert "UNION ALL" in sql
    assert "harness = 'antigravity-cli'" in sql
    assert "attrs_string['agy.parent_conversation_id']" in sql
    assert "attrs_string['agy.parent_conversation.id']" in sql
    assert "attrs_string['gen_ai.conversation.id'] AS child_thread_id" in sql


def test_delegation_views_avoid_double_counting_antigravity_calls_and_events() -> None:
    topology = _view_sql("004_derived.sql", "delegation_topology")
    codex_del_agg = topology.split("codex_del_agg AS (")[1].split("subagent_usage AS (")[0]
    assert "toUInt64(if(harness = 'antigravity-cli', 0, count())) AS delegation_calls" in (
        codex_del_agg
    )

    combined = topology.split("combined AS (")[1].split("GROUP BY harness, session_id")[0]
    assert (
        "if(sum(linked_child_sessions) > 0, sum(linked_child_sessions), sum(span_child_sessions))"
        in combined
    )
    assert "sum(span_child_sessions) + sum(linked_child_sessions)" in combined
    assert "spawned_child_sessions AS span_child_sessions" in combined
    assert "spawned_child_sessions AS linked_child_sessions" in combined

    events = _view_sql("004_derived.sql", "delegation_events")
    codex_edges = events.split("codex_edges AS (")[1].split("codex_del_events AS (")[0]
    assert "WHERE harness != 'antigravity-cli'" in codex_edges


def test_task_diagnostics_marks_antigravity_is_subagent_sessions() -> None:
    diag = _view_sql("005_diagnostics.sql", "task_diagnostics")
    subagents = diag.split("codex_subagent_sessions AS (")[1].split(
        "codex_spawn_parent_bucket AS ("
    )[0]

    assert "UNION DISTINCT" in subagents
    assert "harness = 'antigravity-cli'" in subagents
    assert "attrs_bool['agy.is_subagent']" in subagents
    assert "attrs_string['gen_ai.conversation.id'] AS child_session_id" in subagents


def test_agy_profile_evidence_reflects_exit_codes_and_resolved_chat_durations() -> None:
    profile = profiles.resolve("agy")
    caps = profile.capabilities
    assert "0s" not in caps["model_outcome"].evidence
    assert "agy.command.exit_code" in caps["tool_calls"].evidence
    assert "currently emits" not in caps["tool_calls"].evidence
    assert "agy.command.exit_code" in caps["tool_failure"].evidence
    assert "agy.tool.status = 'error'" in caps["tool_failure"].evidence
    assert "currently omits" not in caps["tool_failure"].evidence
