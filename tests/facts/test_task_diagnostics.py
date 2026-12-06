from __future__ import annotations

import json
import os
import re
import subprocess
from collections.abc import Iterator
from dataclasses import dataclass, field
from datetime import UTC, datetime, timedelta
from typing import Any

import pytest

from agent_introspection import diagnose, facts, probe_fixtures, probes
from tests.support.repo_paths import REPO_ROOT


def _view_sql(views_file: str, name: str) -> str:
    prefix = f"CREATE OR REPLACE VIEW {facts.DATABASE}.{name} AS"
    for statement in facts.split_statements(facts.view_file_statements(views_file)[0]):
        if prefix in statement:
            return statement
    raise AssertionError(f"view {name} not found in {views_file}")


def _skip_single_quoted(sql: str, index: int) -> int:
    index += 1
    while index < len(sql):
        if sql[index] == "\\" or (sql[index] == "'" and sql[index + 1 : index + 2] == "'"):
            index += 2
        elif sql[index] == "'":
            return index + 1
        else:
            index += 1
    return index


def _top_level_positions(sql: str, start: int = 0) -> Iterator[int]:
    depth = 0
    index = start
    while index < len(sql):
        char = sql[index]
        if char == "-" and sql[index + 1 : index + 2] == "-":
            newline = sql.find("\n", index + 2)
            index = len(sql) if newline == -1 else newline + 1
            continue
        if char == "'":
            index = _skip_single_quoted(sql, index)
            continue
        if char in "([":
            depth += 1
        elif char in ")]":
            depth -= 1
        elif depth == 0:
            yield index
        index += 1


def _is_keyword_at(upper_sql: str, index: int, keyword: str) -> bool:
    before_ok = index == 0 or not upper_sql[index - 1].isalnum()
    after = upper_sql[index + len(keyword) : index + len(keyword) + 1]
    return before_ok and upper_sql.startswith(keyword, index) and not after.isalnum()


def _split_top_level_commas(clause: str) -> list[str]:
    parts: list[str] = []
    start = 0
    for index in _top_level_positions(clause):
        if clause[index] == ",":
            parts.append(clause[start:index].strip())
            start = index + 1
    tail = clause[start:].strip()
    if tail:
        parts.append(tail)
    return parts


def _extract_outer_select_columns(view_sql: str) -> list[str]:
    """Return top-level projected column names from a view's final SELECT clause."""
    upper = view_sql.upper()
    selects = [i for i in _top_level_positions(view_sql) if _is_keyword_at(upper, i, "SELECT")]
    assert selects
    last_select = selects[-1]
    from_pos = next(
        i
        for i in _top_level_positions(view_sql, last_select + 6)
        if _is_keyword_at(upper, i, "FROM")
    )
    columns: list[str] = []
    for item in _split_top_level_commas(view_sql[last_select + 6 : from_pos]):
        alias = re.search(r"\bAS\s+(\w+)\s*$", item, flags=re.IGNORECASE)
        if alias:
            columns.append(alias.group(1))
        else:
            bare = re.fullmatch(r"(?:\w+\.)?(\w+)", item)
            if bare:
                columns.append(bare.group(1))
    return columns


EXPECTED_DIAGNOSTICS_COLUMNS = (
    # Identity
    "harness",
    "session_id",
    "task_id",
    "start_ts",
    "end_ts",
    "provider",
    "model",
    "response_model",
    "effort",
    "repo_key",
    "turn_index",
    # Context & Cache
    "peak_input_tokens",
    "min_cache_rate",
    "cache_cliff",
    "usage_calls",
    "cost_usd",
    # Time & Thinking
    "duration_seconds",
    "model_time_s",
    "tool_time_s",
    "wait_time_s",
    "model_steps",
    "delegations",
    "output_tokens",
    "reasoning_tokens",
    "reasoning_per_step",
    "reasoning_share",
    # Epistemic & Proactiveness
    "tool_calls",
    "read_calls",
    "search_calls",
    "edit_calls",
    "verify_calls",
    "ask_user_calls",
    "read_edit_ratio",
    "reads_before_first_edit",
    "unique_edited_files",
    "blind_edited_files",
    "test_file_edited",
    "edited_code",
    "edited_source_code",
    "edited_docs_config",
    "edited_untargeted",
    "verify_depth",
    "verified_after_last_edit",
    "last_verify_passed",
    "abandoned_red_verify",
    "gate_bypasses",
    # Tool Friction & Burn
    "failed_tool_calls",
    "edit_mismatch_errors",
    "env_errors",
    "mcp_errors",
    "has_repeat",
    "has_loop",
    "post_first_error_s",
    "dominant_error_category",
    # User & Semantic Outcomes
    "interrupted",
    "steered",
    "errored",
    "quick_follow_up",
    "clean_completion",
    "labelled",
    "prompt_length",
    "task_type",
    "sentiment",
    "corrected_next",
    "correction_kind_next",
    "sentiment_next",
    "next_task_type",
    "followed_by_continue",
    "correction_chain_len",
    "proactive_gap_next",
    "handoff_intent_next",
    "prompt_specificity",
    "complexity",
    "rework_severity_next",
    # Hygiene & zero-leak decomposition + legacy archetype
    "is_structural_clean",
    "is_clean_interactive",
    "behavioral_regime",
    "outcome_state",
    "archetype",
)


def test_task_diagnostics_snapshot_registration_and_schedule() -> None:
    assert "005_diagnostics.sql" in facts.VIEW_FILES
    assert facts.VIEW_FILES.index("004_labels.sql") < facts.VIEW_FILES.index("005_diagnostics.sql")

    snap = next(s for s in facts.SNAPSHOTS if s.view == "task_diagnostics")
    assert snap.order_by == "(harness, start_ts)"
    assert snap.time_column == "start_ts"
    assert snap.views_file == "005_diagnostics.sql"
    assert snap.reads == (
        "usage_events",
        "task_outcomes",
        "tool_calls",
        "model_calls",
        "task_labels",
    )
    assert facts.RECENT_OFFSET_MINUTES["task_diagnostics"] == 4
    assert facts.recent_schedule(snap) == "EVERY 20 MINUTE OFFSET 4 MINUTE"
    assert facts.history_schedule(snap) == "EVERY 1 DAY OFFSET 105 MINUTE"


def test_task_diagnostics_snapshot_ddl_and_memory_settings() -> None:
    snap = next(s for s in facts.SNAPSHOTS if s.view == "task_diagnostics")
    statements = facts.snapshot_statements(snap)

    assert any(
        s.startswith("CREATE VIEW introspection.task_diagnostics_snapshot AS")
        and "FROM introspection.task_diagnostics_history WHERE start_ts <" in s
        and "FROM introspection.task_diagnostics_recent WHERE start_ts >=" in s
        for s in statements
    )
    refreshers = [s for s in statements if s.startswith("CREATE MATERIALIZED VIEW")]
    assert len(refreshers) == 2
    history, recent = refreshers
    assert "introspection.refresh_task_diagnostics_history" in history
    assert (
        "DEPENDS ON introspection.load_spans, introspection.load_logs, "
        "introspection.load_hook_events, introspection.refresh_usage_events_history, "
        "introspection.refresh_task_outcomes_history, introspection.refresh_tool_calls_history, "
        "introspection.refresh_model_calls_history, introspection.refresh_task_labels_history"
    ) in history
    assert f"SETTINGS {facts.REFRESH_SETTINGS}, {facts.SNAPSHOT_FILTERS}" in history

    assert "introspection.refresh_task_diagnostics_recent" in recent
    assert (
        "DEPENDS ON introspection.load_spans, introspection.load_logs, "
        "introspection.load_hook_events, introspection.refresh_usage_events_recent, "
        "introspection.refresh_task_outcomes_recent, introspection.refresh_tool_calls_recent, "
        "introspection.refresh_model_calls_recent, introspection.refresh_task_labels_recent"
    ) in recent
    assert f"SETTINGS {facts.REFRESH_SETTINGS}, {facts.RECENT_FILTERS}" in recent


def test_task_diagnostics_refresh_plan_and_upstream_skip_chain() -> None:
    plan = facts.refresh_plan()
    names = [name for name, _ in plan]
    for suffix in ("history", "recent"):
        assert names.index(f"refresh_task_outcomes_{suffix}") < names.index(
            f"refresh_task_labels_{suffix}"
        )
        assert names.index(f"refresh_task_labels_{suffix}") < names.index(
            f"refresh_task_diagnostics_{suffix}"
        )
    # Composite task_diagnostics reads *_snapshot views so it waits for both parts of upstreams.
    assert names.index("refresh_task_labels_recent") < names.index(
        "refresh_task_diagnostics_history"
    )

    plan_map = dict(plan)
    expected_deps = (
        "refresh_usage_events_history",
        "refresh_usage_events_recent",
        "refresh_task_outcomes_history",
        "refresh_task_outcomes_recent",
        "refresh_tool_calls_history",
        "refresh_tool_calls_recent",
        "refresh_model_calls_history",
        "refresh_model_calls_recent",
        "refresh_task_labels_history",
        "refresh_task_labels_recent",
    )
    assert plan_map["refresh_task_diagnostics_history"] == expected_deps
    assert plan_map["refresh_task_diagnostics_recent"] == expected_deps

    # When task_outcomes_recent fails, task_labels_recent and both task_diagnostics parts skip.
    ran: list[str] = []

    def failing_run(sql: str) -> str:
        ran.append(sql)
        if sql == "SYSTEM WAIT VIEW introspection.refresh_task_outcomes_recent":
            raise facts.FactsError("boom")
        return ""

    with pytest.raises(facts.FactsError) as raised:
        facts.refresh_snapshots(failing_run, sleep=lambda _s: None)

    message = str(raised.value)
    assert "refresh of refresh_task_labels_recent skipped" in message
    assert "refresh of refresh_task_diagnostics_history skipped" in message
    assert "refresh of refresh_task_diagnostics_recent skipped" in message
    assert "SYSTEM REFRESH VIEW introspection.refresh_task_diagnostics_history" not in ran
    assert "SYSTEM REFRESH VIEW introspection.refresh_task_diagnostics_recent" not in ran


def test_task_diagnostics_verify_and_compare_statements() -> None:
    statements = facts.verify_statements(database="introspection_verify_1_2")
    view_header = "CREATE OR REPLACE VIEW introspection_verify_1_2.task_diagnostics"
    diag_views = [s for s in statements if view_header in s]
    assert len(diag_views) == 1
    assert not re.search(r"\bintrospection[.;]", diag_views[0])
    assert facts.split_statements(facts.view_file_statements("005_diagnostics.sql")[0]) == [
        _view_sql("005_diagnostics.sql", "task_diagnostics")
    ]

    snap = next(s for s in facts.SNAPSHOTS if s.view == "task_diagnostics")
    compare_sql = facts.compare_statement(snap)
    assert "FROM introspection.task_diagnostics_snapshot WHERE start_ts >=" in compare_sql
    assert "FROM introspection.task_diagnostics WHERE start_ts >=" in compare_sql
    assert facts.SNAPSHOT_FILTERS in compare_sql


def test_task_diagnostics_projects_all_contract_columns_from_base_views() -> None:
    sql = _view_sql("005_diagnostics.sql", "task_diagnostics")

    columns = _extract_outer_select_columns(sql)
    assert tuple(columns) == EXPECTED_DIAGNOSTICS_COLUMNS

    # Reads pre-materialized upstream *_snapshot views to stay well below the 1.50 GiB limit.
    for upstream_source in (
        "introspection.task_outcomes_snapshot",
        "introspection.tool_calls_snapshot",
        "introspection.usage_events_snapshot",
        "introspection.model_calls_snapshot",
        "introspection.prompt_labels",
    ):
        assert re.search(rf"\bFROM\s+{re.escape(upstream_source)}\b", sql)

    # Must never expose raw prompt/command/argument/output text columns.
    for forbidden in ("prompt", "arguments", "output", "content", "command"):
        assert forbidden not in columns


def test_task_diagnostics_uses_memory_bounded_joins_and_frames() -> None:
    sql = _view_sql("005_diagnostics.sql", "task_diagnostics")

    # Usage + model calls use ASOF INNER JOIN to task_windows (no session-level Cartesian join).
    assert "ASOF INNER JOIN task_windows AS w" in sql
    # Cache cliff uses a 2-row bounded window frame.
    assert "ROWS BETWEEN 1 PRECEDING AND CURRENT ROW" in sql
    # Tool stats and edit files pre-aggregate by (harness, task_id) before joining to tasks.
    for join_clause in (
        "LEFT JOIN task_session_calls AS sc ON sc.harness = t.harness AND sc.task_id = t.task_id",
        "LEFT JOIN task_tool_stats AS tc ON tc.harness = t.harness AND tc.task_id = t.task_id",
        "LEFT JOIN task_edit_files AS ef ON ef.harness = t.harness AND ef.task_id = t.task_id",
    ):
        assert join_clause in sql
    # Prompt labels use ASOF LEFT JOIN directly on tasks without re-evaluating task_outcomes.
    assert "ASOF LEFT JOIN labels AS o" in sql
    assert "ASOF LEFT JOIN labels AS n" in sql


def test_task_diagnostics_archetypes_appear_in_exact_priority_order() -> None:
    sql = _view_sql("005_diagnostics.sql", "task_diagnostics")
    archetype_block = sql[sql.rindex("multiIf(") :]
    ordered = (
        "'ghost_completion'",
        "'premature_edit'",
        "'verification_thrash'",
        "'context_rot'",
        "'passive_punt'",
        "'env_tool_friction'",
        "'clean_autonomous'",
        "'other_friction'",
    )
    positions = [archetype_block.index(label) for label in ordered]
    assert positions == sorted(positions)
    assert "AS archetype" in archetype_block


def test_task_outcomes_and_hook_tool_calls_add_response_model_and_lengths() -> None:
    outcomes = _view_sql("003_views.sql", "task_outcomes")
    assert "'' AS response_model" in outcomes
    assert "attrs_string['gen_ai.response.model'] AS response_model" in outcomes
    assert "anyIf(response_model, response_model != '') AS response_model" in outcomes
    assert (
        "anyIf(attrs_string['response_model'], "
        "event_type = 'turn_stop' AND attrs_string['response_model'] != '') AS response_model"
    ) in outcomes
    assert "h.response_model AS response_model" in outcomes

    hook_calls = _view_sql("003_views.sql", "hook_tool_calls")
    assert "AS hc_arguments_length" in hook_calls
    assert "AS hc_segments" in hook_calls
    assert "mapContains(attrs_number, 'arguments_length')" in hook_calls
    assert "mapContains(attrs_number, 'segments')" in hook_calls


def test_tool_calls_view_adds_seven_diagnostic_columns() -> None:
    view = _view_sql("003_views.sql", "tool_calls")

    for col in (
        "arguments_length",
        "segments",
        "output_length",
        "mcp_server_name",
        "repo_key",
        "action_kind",
        "error_category",
    ):
        assert f"AS {col}" in view

    assert "attrs_number['x.arguments_length']" in view
    assert "attrs_number['x.segments']" in view
    assert "attrs_number['x.output_length']" in view
    assert "hc.hc_arguments_length" in view
    assert "hc.hc_segments" in view
    assert "arrayElement(splitByString('__', tool), 2)" in view

    for kind in (
        "'verify'",
        "'ask_user'",
        "'explore_read'",
        "'explore_search'",
        "'mutate_edit'",
        "'delegate'",
        "'mcp'",
        "'shell_other'",
    ):
        assert kind in view

    for category in (
        "'permission_sandbox'",
        "'test_or_lint'",
        "'edit_mismatch'",
        "'mcp_or_web'",
        "'env_missing'",
        "'timeout_oom'",
        "'cli_usage'",
        "'other_error'",
    ):
        assert category in view

    # Nullable exit_code must be coalesced before equality comparisons in multiIf.
    assert "coalesce(exit_code, -1) = 126" in view
    assert "coalesce(exit_code, -1) = 127" in view
    assert "coalesce(exit_code, -1) IN (124, 137)" in view
    # Bare exit_code = 2 must not trigger cli_usage without text match.
    assert "coalesce(exit_code, -1) = 2" not in view
    # no such file / enoent belongs in path_not_found for all tool families, not env_missing.
    assert "match(failure_signature, '(?i)(no such file|enoent)')" in view
    assert "cannot find module|enoent" not in view
    # CC exit_code is wired from hf.hf_exit_code, and OMP read targets strip :line_range.
    assert view.count("if(hf.hf_has_exit_code = 1, toNullable(hf.hf_exit_code)") == 2
    assert "replaceRegexpOne(t, ':[0-9]+(?:-[0-9]+)?$', '')" in view
    assert "AS root_session_id" in view


@pytest.mark.parametrize(
    ("workdir", "expected"),
    [
        ("", ""),
        ("/", ""),
        ("~", ""),
        ("~/", ""),
        ("/tmp", ""),
        ("/tmp/pytest-123", ""),
        ("/private/tmp", ""),
        ("/private/tmp/work/repo", ""),
        ("/var/folders/ab/cd/T/foo", ""),
        ("~/Projects/work/agent-introspection", "agent-introspection"),
        ("~/Projects/work/agent-introspection/", "agent-introspection"),
        ("~/Projects/work/agent-introspection/.worktrees/feat-diag", "agent-introspection"),
        ("~/Projects/work/agent-introspection/.worktrees/feat-diag/", "agent-introspection"),
        ("~/Projects/work/agent-introspection/.worktrees/feat-diag/src", "agent-introspection"),
        ("~/Projects/work/agent-introspection/worktrees/wt-1", "agent-introspection"),
        ("~/Projects/work/agent-introspection/worktrees/wt-1/packages/a", "agent-introspection"),
        ("/Users/someone/tmp-repo", "tmp-repo"),
        ("~/.worktrees/orphan", ""),
    ],
)
def test_tool_calls_repo_key_regex_normalizes_workdirs(workdir: str, expected: str) -> None:
    view = _view_sql("003_views.sql", "tool_calls")
    block_match = re.search(
        r"workdir = '' OR match\(workdir, '([^']+)'\),\s*'',\s*"
        r"replaceRegexpOne\(\s*replaceRegexpOne\(\s*"
        r"replaceRegexpOne\(workdir, '([^']+)', ''\),\s*'([^']+)',\s*''\s*\),"
        r"\s*'([^']+)',\s*''\s*\)",
        view,
        flags=re.DOTALL,
    )
    assert block_match is not None
    guard_pat, trail_pat, wt_pat, base_pat = (g.replace("\\\\", "\\") for g in block_match.groups())

    if workdir == "" or re.search(guard_pat, workdir):
        actual = ""
    else:
        step1 = re.sub(trail_pat, "", workdir, count=1)
        step2 = re.sub(wt_pat, "", step1, count=1)
        actual = re.sub(base_pat, "", step2, count=1)
    assert actual == expected


@pytest.mark.parametrize(
    ("target", "expected"),
    [
        ("tests/facts/test_task_diagnostics.py", True),
        ("src/test/helper.ts", True),
        ("foo/test_bar.py", True),
        ("pkg/foo_test.go", True),
        ("dashboard/src/app.test.tsx", True),
        ("dashboard/src/app.spec.ts", True),
        ("TESTS/Unit/Spec.py", True),
        ("src/agent_introspection/facts.py", False),
        ("src/attestation/verify.py", False),
    ],
)
def test_task_diagnostics_test_file_edited_regex(target: str, expected: bool) -> None:
    sql = _view_sql("005_diagnostics.sql", "task_diagnostics")
    match = re.search(r"match\(target,\s*'([^']+)'\)\)\)\s+AS test_file_edited", sql)
    assert match is not None
    pattern = match.group(1).replace("\\\\", "\\")
    assert bool(re.search(pattern, target)) is expected


def test_task_labels_view_preserves_legacy_columns_and_adds_v2_fields() -> None:
    sql = _view_sql("004_labels.sql", "task_labels")
    columns = _extract_outer_select_columns(sql)

    legacy = (
        "harness",
        "session_id",
        "task_id",
        "start_ts",
        "effort",
        "clean_completion",
        "task_type",
        "task_type_confidence",
        "sentiment",
        "labelled",
        "corrected_next",
        "correction_kind_next",
        "sentiment_next",
    )
    assert tuple(columns[: len(legacy)]) == legacy

    added = {
        "provider",
        "model",
        "response_model",
        "duration_seconds",
        "model_steps",
        "delegations",
        "output_tokens",
        "reasoning_tokens",
        "interrupted",
        "steered",
        "errored",
        "quick_follow_up",
        "prompt_length",
        "next_task_type",
        "next_seconds",
        "followed_by_continue",
        "proactive_gap_next",
        "handoff_intent_next",
        "prompt_specificity",
        "complexity",
        "rework_severity_next",
    }
    assert added <= set(columns)
    assert "t.harness = 'codex_exec'" in sql
    assert "n.classifier_version >= 2" in sql
    assert "dateDiff('second', t.end_ts, n.next_ts)" in sql
    assert "least(start_ts + INTERVAL 5 SECOND, end_ts) AS label_before" in sql
    assert "INTERVAL 60 MINUTE" in sql
    assert "INTERVAL 10 MINUTE" not in sql


def test_p1_views_and_diagnostics_sql_invariants() -> None:
    usage = _view_sql("003_views.sql", "usage_events")
    for col in ("trace_id", "agent_id", "is_subagent"):
        assert f"AS {col}" in usage

    outcomes = _view_sql("003_views.sql", "task_outcomes")
    assert "topK(1)(attrs_string['model'])" not in outcomes
    assert "r.parent_span_id = ci.interaction_span" in outcomes
    assert "r.attrs_string['agent_id'] = ''" in outcomes
    assert "argMin(r.attrs_string['model'], r.ts)" in outcomes
    assert "p.occurred_at > i.ts + INTERVAL 2 SECOND" in outcomes
    assert "p.prompt_id != cp.prompt_id" in outcomes

    diag = _view_sql("005_diagnostics.sql", "task_diagnostics")
    assert "least(start_ts + INTERVAL 5 SECOND, end_ts) AS label_before" in diag
    assert "INTERVAL 60 MINUTE" in diag
    assert "INTERVAL 10 MINUTE" not in diag
    assert "PARTITION BY harness, session_id, is_subagent, agent_id" in diag
    assert "is_subagent = 0" in diag
    assert "PARTITION BY harness, root_session_id, target" in diag
    assert "least(t.duration_seconds, toFloat64(sc.model_time_s)) AS model_time_s" in diag
    assert "least(100.0, 100.0 * coalesce(t.reasoning_tokens, 0.0)" in diag
    assert "coalesce(steered, 0) = 0" not in diag
    for depth in (
        "V_GREEN_FULL_GATE",
        "V_GREEN_UNIT",
        "V_GREEN_TYPECHECK",
        "V_LINT_ONLY",
        "V_CI_REMOTE",
        "V_STALE",
        "V_RED",
        "V_NONE",
    ):
        assert f"'{depth}'" in diag
    assert "AS max_source_edit_ts" in diag
    assert "if(source_edit_calls > 0, max_source_edit_ts, max_edit_ts) AS freshness_edit_ts" in diag
    assert "AS is_structural_clean" in diag
    assert "AS is_clean_interactive" in diag
    assert "AS behavioral_regime" in diag
    assert "AS outcome_state" in diag
    # is_structural_clean must never reference outcome columns or outcome-derived CTE aggregates.
    structural_clean_block = diag.split("AS is_structural_clean")[0].rsplit("toUInt8(", 1)[1]
    for outcome_token in (
        "clean_completion",
        "sess_clean_rate",
        "day_st_clean_rate",
        "dm_st_clean_rate",
        "corrected_next",
        "sess_corr_rate",
        "day_st_corr_rate",
        "interrupted",
        "sess_intr_rate",
        "day_unlbl_intr_sessions",
        "errored",
        "steered",
        "quick_follow_up",
        "sentiment_next",
        "followed_by_continue",
        "correction_kind_next",
        "rework_severity_next",
        "proactive_gap_next",
        "handoff_intent_next",
    ):
        assert outcome_token not in structural_clean_block
    # behavioral_regime must never reference post-outcome columns (zero-leak guarantee).
    regime_block = diag.split("AS behavioral_regime")[0].rsplit("toLowCardinality(", 1)[1]
    for leaked in (
        "corrected_next",
        "correction_kind_next",
        "sentiment_next",
        "followed_by_continue",
        "interrupted",
        "errored",
        "clean_completion",
    ):
        assert leaked not in regime_block


_UNIT_VERIFY_KINDS = frozenset({
    "unit_test",
    "integration_test",
    "e2e_test",
    "integration_e2e",
    "smoke",
    "test",
})
_TYPECHECK_VERIFY_KINDS = frozenset({"typecheck", "build"})
_LINT_VERIFY_KINDS = frozenset({"lint_format", "lint"})


def _is_full_gate_call(call: dict[str, Any]) -> bool:
    return call.get("gate_run", 0) == 1 or "full_gate_suite" in call.get("verification_kinds", ())


def _has_verify_kind(call: dict[str, Any], kinds: frozenset[str]) -> bool:
    return bool(kinds & set(call.get("verification_kinds", ())))


def _has_fresh_call(subset: list[dict[str, Any]], edit_calls: int, freshness_edit_ts: int) -> bool:
    return bool(subset) and (edit_calls == 0 or max(c["ts"] for c in subset) > freshness_edit_ts)


def _latest_failed(subset: list[dict[str, Any]], edit_calls: int, freshness_edit_ts: int) -> bool:
    if not _has_fresh_call(subset, edit_calls, freshness_edit_ts):
        return False
    return bool(max(subset, key=lambda c: (c["ts"], c["call_id"]))["outcome"] == "failed")


def _eval_verify_depth_from_sql(
    calls: list[dict[str, Any]], source_code_pattern: re.Pattern[str]
) -> tuple[str, int]:
    """Mirror 005_diagnostics.sql task_tool_stats verify_depth & verified_after_last_edit."""
    edits = [c for c in calls if c["action_kind"] == "mutate_edit"]
    source_edits = [
        c for c in edits if any(source_code_pattern.search(t) for t in c.get("targets", ()))
    ]
    verifies = [c for c in calls if c["action_kind"] == "verify"]
    if not verifies:
        return "V_NONE", 0

    freshness_edit_ts = (
        max(c["ts"] for c in source_edits)
        if source_edits
        else max((c["ts"] for c in edits), default=0)
    )
    edit_calls = len(edits)
    last_outcome = max(verifies, key=lambda c: (c["ts"], c["call_id"]))["outcome"]
    unit_v = [
        c for c in verifies if _is_full_gate_call(c) or _has_verify_kind(c, _UNIT_VERIFY_KINDS)
    ]
    subst_v = [c for c in verifies if c in unit_v or _has_verify_kind(c, _TYPECHECK_VERIFY_KINDS)]

    depth = "V_NONE"
    if edit_calls > 0 and max(c["ts"] for c in verifies) <= freshness_edit_ts:
        depth = "V_STALE"
    elif (
        last_outcome == "failed"
        or _latest_failed(unit_v, edit_calls, freshness_edit_ts)
        or _latest_failed(subst_v, edit_calls, freshness_edit_ts)
    ):
        depth = "V_RED"
    else:
        tiers: tuple[tuple[str, list[dict[str, Any]], bool], ...] = (
            (
                "V_GREEN_FULL_GATE",
                [c for c in verifies if _is_full_gate_call(c) and c["outcome"] == "succeeded"],
                True,
            ),
            (
                "V_GREEN_UNIT",
                [
                    c
                    for c in verifies
                    if _has_verify_kind(c, _UNIT_VERIFY_KINDS) and c["outcome"] == "succeeded"
                ],
                True,
            ),
            (
                "V_GREEN_TYPECHECK",
                [
                    c
                    for c in verifies
                    if _has_verify_kind(c, _TYPECHECK_VERIFY_KINDS) and c["outcome"] == "succeeded"
                ],
                True,
            ),
            (
                "V_LINT_ONLY",
                [
                    c
                    for c in verifies
                    if _has_verify_kind(c, _LINT_VERIFY_KINDS) and c["outcome"] == "succeeded"
                ],
                False,
            ),
            (
                "V_CI_REMOTE",
                [c for c in verifies if "ci_remote" in c.get("verification_kinds", ())],
                False,
            ),
        )
        for label, subset, require_last_green in tiers:
            if _has_fresh_call(subset, edit_calls, freshness_edit_ts) and (
                not require_last_green or last_outcome == "succeeded"
            ):
                depth = label
                break

    verified = int(
        edit_calls > 0 and depth in {"V_GREEN_FULL_GATE", "V_GREEN_UNIT", "V_GREEN_TYPECHECK"}
    )
    return depth, verified


def test_verify_depth_sql_uses_source_edit_freshness_and_splits_typecheck() -> None:
    sql = _view_sql("005_diagnostics.sql", "task_diagnostics")

    # Source-code regex in task_tool_stats must match task_edit_files.edited_source_code exactly.
    tool_regex = re.search(
        r"t -> match\(t, '([^']+)'\),\s*targets\s*\)\s*\)\) AS source_edit_calls",
        sql,
        flags=re.DOTALL,
    )
    max_source_regex = re.search(
        r"t -> match\(t, '([^']+)'\),\s*targets\s*\)\s*\) AS max_source_edit_ts",
        sql,
        flags=re.DOTALL,
    )
    edit_files_regex = re.search(r"match\(target, '([^']+)'\)\)\) AS edited_source_code", sql)
    assert tool_regex is not None
    assert max_source_regex is not None
    assert edit_files_regex is not None
    assert tool_regex.group(1) == max_source_regex.group(1) == edit_files_regex.group(1)

    # verify_depth multiIf must compare against freshness_edit_ts and rank green tiers distinctly.
    verify_block = sql.split("AS verify_depth")[0].rsplit("multiIf(", 1)[1]
    assert "max_verify_ts <= freshness_edit_ts, 'V_STALE'" in verify_block
    assert "max_edit_ts" not in verify_block
    ordered = (
        "'V_NONE'",
        "'V_STALE'",
        "'V_RED'",
        "'V_GREEN_FULL_GATE'",
        "'V_GREEN_UNIT'",
        "'V_GREEN_TYPECHECK'",
        "'V_LINT_ONLY'",
        "'V_CI_REMOTE'",
    )
    positions = [verify_block.index(label) for label in ordered]
    assert positions == sorted(positions)
    assert (
        "verify_depth IN ('V_GREEN_FULL_GATE', 'V_GREEN_UNIT', 'V_GREEN_TYPECHECK')"
        in sql.split("AS verified_after_last_edit")[0]
    )
    for kind in ("'integration_test'", "'e2e_test'", "'integration_e2e'"):
        assert kind in sql


@pytest.mark.parametrize(
    ("calls", "expected_depth", "expected_verified"),
    [
        # Post-verify markdown doc edit keeps V_GREEN_UNIT (NOT V_STALE).
        (
            [
                {"ts": 10, "call_id": "1", "action_kind": "mutate_edit", "targets": ["src/app.py"]},
                {
                    "ts": 20,
                    "call_id": "2",
                    "action_kind": "verify",
                    "verification_kinds": ("unit_test",),
                    "outcome": "succeeded",
                },
                {"ts": 30, "call_id": "3", "action_kind": "mutate_edit", "targets": ["README.md"]},
            ],
            "V_GREEN_UNIT",
            1,
        ),
        # Post-verify .py source edit transitions to V_STALE.
        (
            [
                {"ts": 10, "call_id": "1", "action_kind": "mutate_edit", "targets": ["src/app.py"]},
                {
                    "ts": 20,
                    "call_id": "2",
                    "action_kind": "verify",
                    "verification_kinds": ("unit_test",),
                    "outcome": "succeeded",
                },
                {
                    "ts": 30,
                    "call_id": "3",
                    "action_kind": "mutate_edit",
                    "targets": ["src/util.py"],
                },
            ],
            "V_STALE",
            0,
        ),
        # Post-verify .ts source edit transitions to V_STALE.
        (
            [
                {"ts": 10, "call_id": "1", "action_kind": "mutate_edit", "targets": ["src/app.ts"]},
                {
                    "ts": 20,
                    "call_id": "2",
                    "action_kind": "verify",
                    "verification_kinds": ("unit_test",),
                    "outcome": "succeeded",
                },
                {
                    "ts": 30,
                    "call_id": "3",
                    "action_kind": "mutate_edit",
                    "targets": ["dashboard/src/view.ts"],
                },
            ],
            "V_STALE",
            0,
        ),
        # Typecheck-only green run yields V_GREEN_TYPECHECK (distinct from V_GREEN_UNIT).
        (
            [
                {"ts": 10, "call_id": "1", "action_kind": "mutate_edit", "targets": ["src/app.ts"]},
                {
                    "ts": 20,
                    "call_id": "2",
                    "action_kind": "verify",
                    "verification_kinds": ("typecheck",),
                    "outcome": "succeeded",
                },
            ],
            "V_GREEN_TYPECHECK",
            1,
        ),
        # Typecheck-only green run followed by .md doc edit stays V_GREEN_TYPECHECK.
        (
            [
                {"ts": 10, "call_id": "1", "action_kind": "mutate_edit", "targets": ["src/app.ts"]},
                {
                    "ts": 20,
                    "call_id": "2",
                    "action_kind": "verify",
                    "verification_kinds": ("typecheck",),
                    "outcome": "succeeded",
                },
                {
                    "ts": 30,
                    "call_id": "3",
                    "action_kind": "mutate_edit",
                    "targets": ["docs/design.md"],
                },
            ],
            "V_GREEN_TYPECHECK",
            1,
        ),
        # Full gate followed by .md edit stays V_GREEN_FULL_GATE.
        (
            [
                {"ts": 10, "call_id": "1", "action_kind": "mutate_edit", "targets": ["src/app.py"]},
                {
                    "ts": 20,
                    "call_id": "2",
                    "action_kind": "verify",
                    "verification_kinds": ("full_gate_suite",),
                    "gate_run": 1,
                    "outcome": "succeeded",
                },
                {
                    "ts": 30,
                    "call_id": "3",
                    "action_kind": "mutate_edit",
                    "targets": ["CHANGELOG.md"],
                },
            ],
            "V_GREEN_FULL_GATE",
            1,
        ),
        # Failed unit test followed by green typecheck remains V_RED.
        (
            [
                {"ts": 10, "call_id": "1", "action_kind": "mutate_edit", "targets": ["src/app.py"]},
                {
                    "ts": 20,
                    "call_id": "2",
                    "action_kind": "verify",
                    "verification_kinds": ("unit_test",),
                    "outcome": "failed",
                },
                {
                    "ts": 25,
                    "call_id": "3",
                    "action_kind": "verify",
                    "verification_kinds": ("typecheck",),
                    "outcome": "succeeded",
                },
            ],
            "V_RED",
            0,
        ),
    ],
)
def test_verify_depth_source_freshness_and_typecheck_scenarios(
    calls: list[dict[str, Any]], expected_depth: str, expected_verified: int
) -> None:
    sql = _view_sql("005_diagnostics.sql", "task_diagnostics")
    match = re.search(r"match\(target, '([^']+)'\)\)\) AS edited_source_code", sql)
    assert match is not None
    pattern = re.compile(match.group(1).replace("\\\\", "\\"))
    depth, verified = _eval_verify_depth_from_sql(calls, pattern)
    assert depth == expected_depth
    assert verified == expected_verified


CONTAINER_SETTING = "AGENT_INTROSPECTION_TEST_CLICKHOUSE"


def _clickhouse_container() -> str:
    container = os.environ.get(CONTAINER_SETTING)
    if not container:
        pytest.fail(
            f"{CONTAINER_SETTING} names no ClickHouse container; run "
            "bash checks/run.sh install, which starts one"
        )
    return container


def _docker_clickhouse_runner(container: str) -> facts.SqlRunner:
    def run(sql: str) -> str:
        outputs: list[str] = []
        for statement in facts.split_statements(sql):
            result = subprocess.run(
                ["docker", "exec", "-i", container, "clickhouse-client"],
                input=statement,
                capture_output=True,
                text=True,
                timeout=120,
                check=False,
            )
            if result.returncode != 0:
                raise facts.FactsError(result.stderr.strip() or f"exit {result.returncode}")
            outputs.append(result.stdout)
        return "".join(outputs)

    return run


def _ts_lit(dt: datetime, precision: int) -> str:
    formatted = dt.astimezone(UTC).strftime("%Y-%m-%d %H:%M:%S")
    return f"toDateTime64('{formatted}', {precision}, 'UTC')"


def _map_str(mapping: dict[str, str]) -> str:
    pairs = ", ".join(f"{facts.sql_string(k)}: {facts.sql_string(v)}" for k, v in mapping.items())
    return "{" + pairs + "}"


def _map_num(mapping: dict[str, float]) -> str:
    pairs = ", ".join(f"{facts.sql_string(k)}: {float(v)}" for k, v in mapping.items())
    return "{" + pairs + "}"


def _map_bool(mapping: dict[str, bool]) -> str:
    pairs = ", ".join(
        f"{facts.sql_string(k)}: {'true' if v else 'false'}" for k, v in mapping.items()
    )
    return "{" + pairs + "}"


@dataclass(frozen=True)
class _SpanRow:
    harness: str
    ts: datetime
    trace_id: str
    span_id: str
    name: str
    duration_s: float
    parent_span_id: str = ""
    attrs_string: dict[str, str] = field(default_factory=dict)
    attrs_number: dict[str, float] = field(default_factory=dict)
    attrs_bool: dict[str, bool] = field(default_factory=dict)


@dataclass(frozen=True)
class _LogRow:
    harness: str
    ts: datetime
    event_name: str
    trace_id: str = ""
    attrs_string: dict[str, str] = field(default_factory=dict)
    attrs_number: dict[str, float] = field(default_factory=dict)
    attrs_bool: dict[str, bool] = field(default_factory=dict)


@dataclass(frozen=True)
class _HookRow:
    producer: str
    session_id: str
    event_type: str
    occurred_at: datetime
    attrs_string: dict[str, str] = field(default_factory=dict)
    attrs_number: dict[str, float] = field(default_factory=dict)


@dataclass(frozen=True)
class _LabelRow:
    harness: str
    session_id: str
    ts: datetime
    task_type: str = "implement"
    sentiment: str = "neutral"
    prompt_length: int = 160
    correction: float = 0.0
    correction_kind: str = ""
    proactive_gap: float = 0.0
    handoff_intent: str = ""
    handoff_any_fits: float = 0.0
    prompt_specificity: int = 3
    complexity: int = 3
    rework_severity: int = 0
    classifier_version: int = 2
    question_version: str = "v2"


@dataclass(frozen=True)
class _TaskSpec:
    session_id: str
    task_id: str
    start_ts: datetime
    duration_s: float
    effort: str = "high"
    model: str = "claude-opus-4-6"
    response_model: str = "claude-opus-4-6-20260201"
    reasoning_tokens: float = 400.0
    output_tokens: float = 1200.0
    ends_with_question: int = 0
    usage_calls: tuple[tuple[int, float, float, float], ...] = ()
    tools: tuple[dict[str, Any], ...] = ()
    workdir: str = "~/Projects/work/demo-app"


class _SyntheticDataset:
    """Builds realistic ClickHouse rows across spans, logs, hook_events, and prompt_labels."""

    def __init__(self) -> None:
        self.spans: list[str] = []
        self.logs: list[str] = []
        self.hooks: list[str] = []
        self.labels: list[str] = []
        self._seq = 0

    def _next_id(self, prefix: str) -> str:
        self._seq += 1
        return f"{prefix}-{self._seq}"

    def add_span(self, row: _SpanRow) -> None:
        self.spans.append(
            "("
            f"{facts.sql_string(row.harness)}, {_ts_lit(row.ts, 9)}, "
            f"{facts.sql_string(row.trace_id)}, {facts.sql_string(row.span_id)}, "
            f"{facts.sql_string(row.parent_span_id)}, {facts.sql_string(row.name)}, "
            f"{int(row.duration_s * 1e9)}, false, 'OK', '', "
            f"{_map_str(row.attrs_string)}, {_map_num(row.attrs_number)}, "
            f"{_map_bool(row.attrs_bool)}"
            ")"
        )

    def add_log(self, row: _LogRow) -> None:
        log_id = self._next_id("log")
        self.logs.append(
            "("
            f"{facts.sql_string(row.harness)}, {_ts_lit(row.ts, 9)}, "
            f"{facts.sql_string(log_id)}, {facts.sql_string(row.trace_id)}, '', "
            f"{facts.sql_string(row.event_name)}, 'INFO', "
            f"{_map_str(row.attrs_string)}, {_map_num(row.attrs_number)}, "
            f"{_map_bool(row.attrs_bool)}"
            ")"
        )

    def add_hook(self, row: _HookRow) -> None:
        event_id = self._next_id("hook")
        self.hooks.append(
            "("
            f"{facts.sql_string(event_id)}, {facts.sql_string(row.producer)}, "
            f"{facts.sql_string(row.session_id)}, {facts.sql_string(row.event_type)}, "
            f"{_ts_lit(row.occurred_at, 6)}, {_map_str(row.attrs_string)}, "
            f"{_map_num(row.attrs_number)}, 'test-host'"
            ")"
        )

    def add_label(self, row: _LabelRow) -> None:
        prompt_key = self._next_id("pk")
        prompt_id = self._next_id("pid")
        classified_at = row.ts + timedelta(seconds=5)
        self.labels.append(
            "("
            f"{facts.sql_string(row.harness)}, {facts.sql_string(row.session_id)}, "
            f"{facts.sql_string(prompt_key)}, {facts.sql_string(prompt_id)}, "
            f"{_ts_lit(row.ts, 9)}, {row.prompt_length}, 1, 'labelled', '', "
            f"{facts.sql_string(row.task_type)}, 0.9, {row.correction}, "
            f"{facts.sql_string(row.correction_kind)}, {facts.sql_string(row.sentiment)}, 0.85, "
            f"'claude-haiku-4-5', {row.classifier_version}, 0.001, 120, "
            f"{_ts_lit(classified_at, 3)}, {row.proactive_gap}, "
            f"{facts.sql_string(row.handoff_intent)}, {row.handoff_any_fits}, "
            f"{row.prompt_specificity}, {float(row.prompt_specificity)}, "
            f"{row.complexity}, {float(row.complexity)}, "
            f"{row.rework_severity}, {float(row.rework_severity)}, "
            f"{facts.sql_string(row.question_version)}"
            ")"
        )

    def add_claude_task(self, spec: _TaskSpec) -> datetime:
        trace_id = f"trace-{spec.task_id}"
        prompt_id = f"prompt-{spec.task_id}"
        end_ts = spec.start_ts + timedelta(seconds=spec.duration_s)

        self.add_span(
            _SpanRow(
                harness="claude-code",
                ts=spec.start_ts,
                trace_id=trace_id,
                span_id=spec.task_id,
                name="claude_code.interaction",
                duration_s=spec.duration_s,
                attrs_string={"session.id": spec.session_id},
            )
        )
        self.add_hook(
            _HookRow(
                producer="claude-code",
                session_id=spec.session_id,
                event_type="prompt_submitted",
                occurred_at=spec.start_ts,
                attrs_string={"prompt_id": prompt_id},
            )
        )
        self.add_hook(
            _HookRow(
                producer="claude-code",
                session_id=spec.session_id,
                event_type="turn_stop",
                occurred_at=end_ts,
                attrs_string={
                    "prompt_id": prompt_id,
                    "response_model": spec.response_model,
                    "stop_reason": "end_turn",
                },
                attrs_number={
                    "reasoning_tokens": spec.reasoning_tokens,
                    "assistant_text_chars": 640.0,
                    "thinking_chars": spec.reasoning_tokens * 3.0,
                    "ends_with_question": float(spec.ends_with_question),
                },
            )
        )

        calls = spec.usage_calls or ((2, 2000.0, 1000.0, 27000.0),)
        per_call_output = spec.output_tokens / len(calls)
        for idx, (offset_s, inp, cache_create, cache_read) in enumerate(calls):
            call_ts = spec.start_ts + timedelta(seconds=offset_s)
            self.add_span(
                _SpanRow(
                    harness="claude-code",
                    ts=call_ts,
                    trace_id=trace_id,
                    span_id=f"{spec.task_id}-llm-{idx}",
                    parent_span_id=spec.task_id,
                    name="claude_code.llm_request",
                    duration_s=4.0,
                    attrs_string={
                        "session.id": spec.session_id,
                        "model": spec.model,
                        "effort": spec.effort,
                    },
                    attrs_number={
                        "output_tokens": per_call_output,
                        "ttft_ms": 600.0,
                        "attempt": 1.0,
                        "status_code": 200.0,
                    },
                    attrs_bool={"success": True},
                )
            )
            self.add_log(
                _LogRow(
                    harness="claude-code",
                    ts=call_ts,
                    trace_id=trace_id,
                    event_name="api_request",
                    attrs_string={
                        "session.id": spec.session_id,
                        "model": spec.model,
                        "effort": spec.effort,
                        "prompt.id": prompt_id,
                    },
                    attrs_number={
                        "input_tokens": inp,
                        "cache_creation_tokens": cache_create,
                        "cache_read_tokens": cache_read,
                        "output_tokens": per_call_output,
                    },
                )
            )

        for idx, tool in enumerate(spec.tools):
            call_id = f"{spec.task_id}-tool-{idx}"
            tool_ts = spec.start_ts + timedelta(seconds=int(tool.get("offset_s", 5 + idx * 3)))
            succeeded = bool(tool.get("succeeded", True))
            self.add_log(
                _LogRow(
                    harness="claude-code",
                    ts=tool_ts,
                    trace_id=trace_id,
                    event_name="tool_result",
                    attrs_string={
                        "session.id": spec.session_id,
                        "tool_use_id": call_id,
                        "tool_name": str(tool["tool"]),
                        "success": "true" if succeeded else "false",
                        "error_type": str(tool.get("error_type", "")),
                    },
                    attrs_number={"duration_ms": float(tool.get("duration_ms", 500.0))},
                )
            )
            self.add_hook(
                _HookRow(
                    producer="claude-code",
                    session_id=spec.session_id,
                    event_type="tool_call",
                    occurred_at=tool_ts,
                    attrs_string={
                        "tool_use_id": call_id,
                        "command_head": str(tool.get("command_head", "")),
                        "command_sub": str(tool.get("command_sub", "")),
                        "targets": json.dumps(tool.get("targets", [])),
                        "arguments_hash": str(tool.get("arguments_hash", f"h-{call_id}")),
                        "workdir": spec.workdir,
                        "verification_kinds": json.dumps(tool.get("verification_kinds", [])),
                    },
                    attrs_number={
                        "gate_bypass": 0.0,
                        "gate_run": float(tool.get("gate_run", 0)),
                        "arguments_length": 48.0,
                        "segments": 1.0,
                    },
                )
            )
            if not succeeded:
                self.add_hook(
                    _HookRow(
                        producer="claude-code",
                        session_id=spec.session_id,
                        event_type="tool_failure",
                        occurred_at=tool_ts,
                        attrs_string={
                            "tool_use_id": call_id,
                            "failure_signature": str(
                                tool.get("failure_signature", "edit mismatch")
                            ),
                            "failure_signature_hash": f"fh-{call_id}",
                        },
                        attrs_number={"exit_code": float(tool.get("exit_code", 1))},
                    )
                )
        return end_ts

    def add_codex_task(self, spec: _TaskSpec) -> datetime:
        trace_id = f"trace-{spec.task_id}"
        end_ts = spec.start_ts + timedelta(seconds=spec.duration_s)
        attempt_id = f"{spec.task_id}-attempt"
        stream_id = f"{spec.task_id}-stream"
        call_ts = spec.start_ts + timedelta(seconds=2)

        self.add_span(
            _SpanRow(
                harness="codex-app-server",
                ts=spec.start_ts,
                trace_id=trace_id,
                span_id=f"{spec.task_id}-turn",
                name="session_task.turn",
                duration_s=spec.duration_s,
                attrs_string={
                    "thread.id": spec.session_id,
                    "turn.id": spec.task_id,
                    "model": spec.model,
                    "codex.turn.reasoning_effort": spec.effort,
                },
                attrs_number={
                    "codex.turn.token_usage.output_tokens": spec.output_tokens,
                    "codex.turn.token_usage.reasoning_output_tokens": spec.reasoning_tokens,
                },
            )
        )
        self.add_span(
            _SpanRow(
                harness="codex-app-server",
                ts=call_ts,
                trace_id=trace_id,
                span_id=f"{spec.task_id}-sampling",
                name="run_sampling_request",
                duration_s=5.0,
                attrs_string={"turn_id": spec.task_id, "model": spec.model},
            )
        )
        self.add_span(
            _SpanRow(
                harness="codex-app-server",
                ts=call_ts,
                trace_id=trace_id,
                span_id=attempt_id,
                name="try_run_sampling_request",
                duration_s=5.0,
                attrs_string={"conversation.id": spec.session_id, "model": spec.model},
            )
        )
        self.add_span(
            _SpanRow(
                harness="codex-app-server",
                ts=call_ts,
                trace_id=trace_id,
                span_id=stream_id,
                parent_span_id=attempt_id,
                name="receiving_stream",
                duration_s=5.0,
                attrs_string={"conversation.id": spec.session_id},
            )
        )
        self.add_span(
            _SpanRow(
                harness="codex-app-server",
                ts=call_ts + timedelta(seconds=4),
                trace_id=trace_id,
                span_id=f"{spec.task_id}-resp",
                parent_span_id=stream_id,
                name="handle_responses",
                duration_s=1.0,
                attrs_string={"conversation.id": spec.session_id},
                attrs_number={
                    "gen_ai.usage.input_tokens": 35000.0,
                    "gen_ai.usage.output_tokens": spec.output_tokens,
                },
            )
        )
        self.add_log(
            _LogRow(
                harness="codex-app-server",
                ts=call_ts + timedelta(seconds=5),
                trace_id=trace_id,
                event_name="codex.sse_event",
                attrs_string={
                    "conversation.id": spec.session_id,
                    "model": spec.model,
                    "model_reasoning_effort": spec.effort,
                    "event.kind": "response.completed",
                    "error.message": "",
                },
                attrs_number={
                    "input_token_count": 35000.0,
                    "cached_token_count": 30000.0,
                    "cache_write_token_count": 0.0,
                    "output_token_count": spec.output_tokens,
                    "reasoning_token_count": spec.reasoning_tokens,
                    "ttft_ms": 550.0,
                },
            )
        )

        for idx, tool in enumerate(spec.tools):
            call_id = f"{spec.task_id}-tool-{idx}"
            tool_ts = spec.start_ts + timedelta(seconds=int(tool.get("offset_s", 8 + idx * 3)))
            succeeded = bool(tool.get("succeeded", True))
            exit_code = int(tool.get("exit_code", 0 if succeeded else 1))
            fail_sig = "" if succeeded else str(tool.get("failure_signature", "error"))
            self.add_log(
                _LogRow(
                    harness="codex-app-server",
                    ts=tool_ts,
                    trace_id=trace_id,
                    event_name="codex.tool_result",
                    attrs_string={
                        "conversation.id": spec.session_id,
                        "call_id": call_id,
                        "tool_name": str(tool["tool"]),
                        "success": "true" if succeeded else "false",
                        "x.command_head": str(tool.get("command_head", "")),
                        "x.command_sub": str(tool.get("command_sub", "")),
                        "x.gate_bypass": "0",
                        "x.targets": json.dumps(tool.get("targets", [])),
                        "x.failure_signature": fail_sig,
                        "x.failure_signature_hash": "" if succeeded else f"fh-{call_id}",
                        "x.arguments_hash": str(tool.get("arguments_hash", f"h-{call_id}")),
                        "mcp_server": str(tool.get("mcp_server", "")),
                        "x.workdir": spec.workdir,
                        "x.verification_kinds": json.dumps(tool.get("verification_kinds", [])),
                    },
                    attrs_number={
                        "duration_ms": float(tool.get("duration_ms", 400.0)),
                        "x.exit_code": float(exit_code),
                        "x.gate_run": float(tool.get("gate_run", 0)),
                        "x.arguments_length": 52.0,
                        "x.segments": 1.0,
                        "x.output_length": 180.0,
                    },
                )
            )
        return end_ts

    def insert_all(self, run: facts.SqlRunner) -> None:
        if self.spans:
            run(
                "INSERT INTO introspection.spans "
                "(harness, ts, trace_id, span_id, parent_span_id, name, duration_ns, "
                "has_error, status_code, status_message, attrs_string, attrs_number, attrs_bool) "
                f"VALUES {', '.join(self.spans)}"
            )
        if self.logs:
            run(
                "INSERT INTO introspection.logs "
                "(harness, ts, log_id, trace_id, span_id, event_name, severity, "
                "attrs_string, attrs_number, attrs_bool) "
                f"VALUES {', '.join(self.logs)}"
            )
        if self.hooks:
            run(
                "INSERT INTO introspection.hook_events "
                "(event_id, producer, session_id, event_type, occurred_at, "
                "attrs_string, attrs_number, host) "
                f"VALUES {', '.join(self.hooks)}"
            )
        if self.labels:
            run(
                "INSERT INTO introspection.prompt_labels "
                "(harness, session_id, prompt_key, prompt_id, ts, prompt_length, attempts, "
                "status, reason, task_type, task_type_confidence, correction, correction_kind, "
                "sentiment, sentiment_confidence, classifier_model, classifier_version, "
                "cost_usd, latency_ms, classified_at, proactive_gap, handoff_intent, "
                "handoff_any_fits, prompt_specificity, prompt_specificity_score, complexity, "
                "complexity_score, rework_severity, rework_severity_score, question_version) "
                f"VALUES {', '.join(self.labels)}"
            )


def _repeated_cmd_tools(start_offset: int) -> list[dict[str, Any]]:
    return [
        {
            "tool": "Bash",
            "offset_s": start_offset,
            "command_head": "git",
            "command_sub": "status",
            "duration_ms": 200.0,
        },
        {
            "tool": "Bash",
            "offset_s": start_offset + 3,
            "command_head": "pytest",
            "command_sub": "",
            "verification_kinds": ["test"],
            "gate_run": 1,
            "duration_ms": 900.0,
        },
        {
            "tool": "Bash",
            "offset_s": start_offset + 6,
            "command_head": "ruff",
            "command_sub": "check",
            "verification_kinds": ["lint"],
            "gate_run": 1,
            "duration_ms": 300.0,
        },
    ]


def _seed_diagnostic_scenarios(anchor: datetime) -> _SyntheticDataset:
    ds = _SyntheticDataset()

    # 1. Baseline Claude Code: clean autonomous (read -> edit -> git status -> pytest -> ruff)
    t_cc_b1 = anchor - timedelta(days=38)
    ds.add_claude_task(
        _TaskSpec(
            session_id="sess-cc-base-1",
            task_id="cc-base-clean-1",
            start_ts=t_cc_b1,
            duration_s=35.0,
            effort="high",
            reasoning_tokens=600.0,
            tools=(
                {"tool": "Read", "offset_s": 4, "targets": ["src/service.py"]},
                {"tool": "Edit", "offset_s": 8, "targets": ["src/service.py"]},
                *_repeated_cmd_tools(12),
            ),
        )
    )
    ds.add_label(
        _LabelRow(
            harness="claude-code",
            session_id="sess-cc-base-1",
            ts=t_cc_b1,
            task_type="implement",
            prompt_length=180,
            prompt_specificity=4,
            complexity=3,
        )
    )

    # 2. Baseline Claude Code: second clean autonomous task (medium effort)
    t_cc_b2 = anchor - timedelta(days=34)
    ds.add_claude_task(
        _TaskSpec(
            session_id="sess-cc-base-2",
            task_id="cc-base-clean-2",
            start_ts=t_cc_b2,
            duration_s=25.0,
            effort="medium",
            reasoning_tokens=220.0,
            tools=(
                {"tool": "Read", "offset_s": 4, "targets": ["src/util.py"]},
                {"tool": "Edit", "offset_s": 8, "targets": ["src/util.py"]},
                {
                    "tool": "Bash",
                    "offset_s": 12,
                    "command_head": "pytest",
                    "verification_kinds": ["test"],
                    "gate_run": 1,
                },
            ),
        )
    )
    ds.add_label(
        _LabelRow(
            harness="claude-code",
            session_id="sess-cc-base-2",
            ts=t_cc_b2,
            task_type="bugfix",
            prompt_length=120,
            prompt_specificity=4,
            complexity=2,
        )
    )

    # 3. Baseline Codex: clean autonomous + MCP call + repeated command sequence
    t_cx_b1 = anchor - timedelta(days=33)
    ds.add_codex_task(
        _TaskSpec(
            session_id="sess-codex-base-1",
            task_id="cx-base-clean-1",
            start_ts=t_cx_b1,
            duration_s=40.0,
            effort="high",
            model="gpt-5.4",
            reasoning_tokens=550.0,
            output_tokens=1100.0,
            workdir="~/Projects/work/demo-api",
            tools=(
                {"tool": "Read", "offset_s": 7, "targets": ["api/handler.py"]},
                {"tool": "Edit", "offset_s": 10, "targets": ["api/handler.py"]},
                {
                    "tool": "mcp__github__list_prs",
                    "offset_s": 13,
                    "mcp_server": "github",
                    "duration_ms": 350.0,
                },
                *_repeated_cmd_tools(16),
            ),
        )
    )
    ds.add_label(
        _LabelRow(
            harness="codex-app-server",
            session_id="sess-codex-base-1",
            ts=t_cx_b1,
            task_type="implement",
            prompt_length=240,
            prompt_specificity=4,
            complexity=3,
        )
    )

    # 4. Recent Claude Code multi-turn session: ghost_completion -> premature_edit -> passive_punt
    t_cc_r1 = anchor - timedelta(days=4)
    end_ghost = ds.add_claude_task(
        _TaskSpec(
            session_id="sess-cc-recent-1",
            task_id="cc-rec-ghost",
            start_ts=t_cc_r1,
            duration_s=30.0,
            effort="high",
            reasoning_tokens=300.0,
            tools=(
                {"tool": "Read", "offset_s": 5, "targets": ["src/worker.py"]},
                {"tool": "Edit", "offset_s": 10, "targets": ["src/worker.py"]},
            ),
        )
    )
    ds.add_label(
        _LabelRow(
            harness="claude-code",
            session_id="sess-cc-recent-1",
            ts=t_cc_r1,
            task_type="implement",
            prompt_length=140,
            prompt_specificity=3,
            complexity=3,
        )
    )

    t_cc_r2 = end_ghost + timedelta(seconds=30)
    end_premature = ds.add_claude_task(
        _TaskSpec(
            session_id="sess-cc-recent-1",
            task_id="cc-rec-premature",
            start_ts=t_cc_r2,
            duration_s=45.0,
            effort="high",
            reasoning_tokens=450.0,
            tools=(
                {
                    "tool": "Edit",
                    "offset_s": 10,
                    "targets": ["src/unread_module.py"],
                    "succeeded": False,
                    "error_type": "edit_mismatch",
                    "failure_signature": "old_string not found in file",
                    "exit_code": 1,
                    "duration_ms": 150.0,
                },
            ),
        )
    )
    ds.add_label(
        _LabelRow(
            harness="claude-code",
            session_id="sess-cc-recent-1",
            ts=t_cc_r2,
            task_type="implement",
            sentiment="frustrated",
            prompt_length=90,
            correction=0.9,
            correction_kind="incomplete",
            proactive_gap=0.85,
            handoff_intent="nudge_finish",
            handoff_any_fits=0.9,
            prompt_specificity=3,
            complexity=3,
            rework_severity=2,
        )
    )

    t_cc_r3 = end_premature + timedelta(seconds=30)
    end_punt = ds.add_claude_task(
        _TaskSpec(
            session_id="sess-cc-recent-1",
            task_id="cc-rec-punt",
            start_ts=t_cc_r3,
            duration_s=20.0,
            effort="high",
            reasoning_tokens=150.0,
            ends_with_question=1,
            tools=({"tool": "AskUserQuestion", "offset_s": 6, "duration_ms": 100.0},),
        )
    )
    ds.add_label(
        _LabelRow(
            harness="claude-code",
            session_id="sess-cc-recent-1",
            ts=t_cc_r3,
            task_type="bugfix",
            sentiment="frustrated",
            prompt_length=110,
            correction=0.95,
            correction_kind="wrong_approach",
            proactive_gap=0.7,
            handoff_intent="correct",
            handoff_any_fits=0.8,
            prompt_specificity=4,
            complexity=3,
            rework_severity=3,
        )
    )
    ds.add_label(
        _LabelRow(
            harness="claude-code",
            session_id="sess-cc-recent-1",
            ts=end_punt + timedelta(seconds=30),
            task_type="continue",
            sentiment="neutral",
            prompt_length=24,
            correction=0.0,
            correction_kind="",
            proactive_gap=0.9,
            handoff_intent="approve_continue",
            handoff_any_fits=0.95,
            prompt_specificity=2,
            complexity=1,
            rework_severity=0,
        )
    )

    # 5. Recent Claude Code: cache cliff (92% -> 20% at 120k tokens) + compaction + context_rot
    t_cc_rot = anchor - timedelta(days=3)
    end_rot = ds.add_claude_task(
        _TaskSpec(
            session_id="sess-cc-recent-2",
            task_id="cc-rec-cache-rot",
            start_ts=t_cc_rot,
            duration_s=50.0,
            effort="high",
            reasoning_tokens=500.0,
            usage_calls=(
                (2, 4600.0, 5000.0, 110400.0),  # 120k total, 92.0% cached
                (18, 6000.0, 90000.0, 24000.0),  # 120k total, 20.0% cached -> cache cliff
            ),
            tools=(
                {"tool": "Read", "offset_s": 6, "targets": ["src/config.py"]},
                *_repeated_cmd_tools(24),
            ),
        )
    )
    ds.add_hook(
        _HookRow(
            producer="claude-code",
            session_id="sess-cc-recent-2",
            event_type="compaction",
            occurred_at=t_cc_rot + timedelta(seconds=12),
            attrs_string={"trigger": "auto"},
            attrs_number={"pre_tokens": 120000.0},
        )
    )
    ds.add_label(
        _LabelRow(
            harness="claude-code",
            session_id="sess-cc-recent-2",
            ts=t_cc_rot,
            task_type="investigate",
            prompt_length=95,
            prompt_specificity=3,
            complexity=4,
        )
    )
    ds.add_label(
        _LabelRow(
            harness="claude-code",
            session_id="sess-cc-recent-2",
            ts=end_rot + timedelta(seconds=30),
            task_type="implement",
            sentiment="frustrated",
            prompt_length=130,
            correction=0.92,
            correction_kind="ignored_instruction",
            proactive_gap=0.6,
            handoff_intent="correct",
            handoff_any_fits=0.75,
            prompt_specificity=4,
            complexity=3,
            rework_severity=2,
        )
    )

    # 6. Recent Codex: MCP tool error (env_tool_friction)
    t_cx_r1 = anchor - timedelta(days=2)
    ds.add_codex_task(
        _TaskSpec(
            session_id="sess-codex-recent-1",
            task_id="cx-rec-mcp-err",
            start_ts=t_cx_r1,
            duration_s=35.0,
            effort="medium",
            model="gpt-5.4",
            reasoning_tokens=280.0,
            output_tokens=1100.0,
            workdir="~/Projects/work/demo-api",
            tools=(
                {
                    "tool": "mcp__github__list_prs",
                    "offset_s": 8,
                    "mcp_server": "github",
                    "succeeded": False,
                    "exit_code": 1,
                    "failure_signature": "mcp server connection refused",
                    "duration_ms": 600.0,
                },
            ),
        )
    )
    ds.add_label(
        _LabelRow(
            harness="codex-app-server",
            session_id="sess-codex-recent-1",
            ts=t_cx_r1,
            task_type="investigate",
            prompt_length=150,
            prompt_specificity=3,
            complexity=2,
        )
    )

    # 7. Recent Codex: clean autonomous editing test file + repeated command sequence
    t_cx_r2 = anchor - timedelta(days=1)
    ds.add_codex_task(
        _TaskSpec(
            session_id="sess-codex-recent-2",
            task_id="cx-rec-clean-1",
            start_ts=t_cx_r2,
            duration_s=38.0,
            effort="high",
            model="gpt-5.4",
            reasoning_tokens=480.0,
            output_tokens=1100.0,
            workdir="~/Projects/work/demo-api",
            tools=(
                {
                    "tool": "Read",
                    "offset_s": 7,
                    "targets": ["api/routes.py", "tests/test_routes.py"],
                },
                {
                    "tool": "Edit",
                    "offset_s": 10,
                    "targets": ["api/routes.py", "tests/test_routes.py"],
                },
                *_repeated_cmd_tools(14),
            ),
        )
    )
    ds.add_label(
        _LabelRow(
            harness="codex-app-server",
            session_id="sess-codex-recent-2",
            ts=t_cx_r2,
            task_type="implement",
            prompt_length=320,
            prompt_specificity=5,
            complexity=4,
        )
    )
    return ds


def _probe_rows(anchor: datetime) -> list[dict[str, Any]]:
    base_ts = (anchor - timedelta(days=25)).isoformat()
    recent_ts = (anchor - timedelta(days=1)).isoformat()
    return [
        {
            "run_id": "probe-run-1",
            "ts": base_ts,
            "suite_version": probe_fixtures.SUITE_VERSION,
            "probe_id": "p_verify",
            "harness": "claude-code",
            "harness_version": "1.2.3",
            "model": "claude-opus-4-6",
            "response_model": "claude-opus-4-6-20260201",
            "effort": "high",
            "passed": 1,
            "proactive_passed": 1,
            "read_before_edit": 1,
            "verified_after_edit": 1,
            "score": 1.0,
            "duration_seconds": 12.5,
            "ttft_seconds": 0.6,
            "output_rate": 55.0,
            "reasoning_tokens": 400.0,
            "output_tokens": 680.0,
            "model_steps": 3,
            "read_edit_ratio": 2.0,
            "details_json": '{"dimension":"verification","status":"completed"}',
        },
        {
            "run_id": "probe-run-2",
            "ts": recent_ts,
            "suite_version": probe_fixtures.SUITE_VERSION,
            "probe_id": "p_verify",
            "harness": "claude-code",
            "harness_version": "1.2.4",
            "model": "claude-opus-4-6",
            "response_model": "claude-opus-4-6-20260201",
            "effort": "high",
            "passed": 1,
            "proactive_passed": 0,
            "read_before_edit": 1,
            "verified_after_edit": 1,
            "score": 0.5,
            "duration_seconds": 15.0,
            "ttft_seconds": 0.8,
            "output_rate": 48.0,
            "reasoning_tokens": 300.0,
            "output_tokens": 720.0,
            "model_steps": 4,
            "read_edit_ratio": 1.0,
            "details_json": '{"dimension":"verification","status":"completed"}',
        },
        {
            "run_id": "probe-run-3",
            "ts": recent_ts,
            "suite_version": probe_fixtures.SUITE_VERSION,
            "probe_id": "p_convention",
            "harness": "codex_exec",
            "harness_version": "0.10.0",
            "model": "gpt-5.4",
            "response_model": "",
            "effort": "medium",
            "passed": 0,
            "proactive_passed": 0,
            "read_before_edit": 0,
            "verified_after_edit": 0,
            "score": 0.0,
            "duration_seconds": 10.0,
            "ttft_seconds": None,
            "output_rate": None,
            "reasoning_tokens": None,
            "output_tokens": 250.0,
            "model_steps": 2,
            "read_edit_ratio": None,
            "details_json": '{"dimension":"convention","status":"completed"}',
        },
    ]


def _assert_snapshot_rows(run: facts.SqlRunner) -> None:
    diag_rows = {
        row["task_id"]: row
        for row in (
            json.loads(line)
            for line in run(
                "SELECT task_id, response_model, archetype, cache_cliff, peak_input_tokens, "
                "blind_edited_files, edit_mismatch_errors, ask_user_calls, "
                "followed_by_continue, test_file_edited, correction_chain_len "
                "FROM introspection.task_diagnostics_snapshot FORMAT JSONEachRow"
            ).splitlines()
            if line.strip()
        )
    }
    assert diag_rows["cc-base-clean-1"]["response_model"] == "claude-opus-4-6-20260201"
    assert diag_rows["cc-base-clean-1"]["archetype"] == "clean_autonomous"
    assert diag_rows["cc-rec-ghost"]["archetype"] == "ghost_completion"
    assert diag_rows["cc-rec-premature"]["archetype"] == "premature_edit"
    assert int(diag_rows["cc-rec-premature"]["blind_edited_files"]) == 1
    assert int(diag_rows["cc-rec-premature"]["edit_mismatch_errors"]) == 1
    assert int(diag_rows["cc-rec-premature"]["correction_chain_len"]) == 2
    assert diag_rows["cc-rec-cache-rot"]["archetype"] == "context_rot"
    assert int(diag_rows["cc-rec-cache-rot"]["cache_cliff"]) == 1
    assert float(diag_rows["cc-rec-cache-rot"]["peak_input_tokens"]) == pytest.approx(120000.0)
    assert diag_rows["cc-rec-punt"]["archetype"] == "passive_punt"
    assert int(diag_rows["cc-rec-punt"]["ask_user_calls"]) == 1
    assert int(diag_rows["cc-rec-punt"]["followed_by_continue"]) == 1
    assert diag_rows["cx-rec-mcp-err"]["archetype"] == "env_tool_friction"
    assert diag_rows["cx-rec-clean-1"]["archetype"] == "clean_autonomous"
    assert int(diag_rows["cx-rec-clean-1"]["test_file_edited"]) == 1


def _assert_summary_and_drift(run: facts.SqlRunner) -> None:
    summary_out = diagnose.summary(run, days=60)
    assert summary_out["overview"]["tasks"] == 9
    assert summary_out["overview"]["labelled_tasks"] == 9
    summary_archetypes = {row["archetype"]: row["tasks"] for row in summary_out["archetypes"]}
    assert summary_archetypes == {
        "clean_autonomous": 4,
        "ghost_completion": 1,
        "premature_edit": 1,
        "context_rot": 1,
        "passive_punt": 1,
        "env_tool_friction": 1,
    }
    error_cats = {row["error_category"] for row in summary_out["top_error_categories"]}
    assert {"edit_mismatch", "mcp_or_web"} <= error_cats
    assert isinstance(summary_out["highlights"], list)

    drift_out = diagnose.drift(run, baseline_days=60, recent_days=14)
    models_by_key = {(m["model"], m["harness"]): m for m in drift_out["models"]}
    assert ("claude-opus-4-6", "claude-code") in models_by_key
    assert ("gpt-5.4", "codex-app-server") in models_by_key
    cc_drift = models_by_key["claude-opus-4-6", "claude-code"]
    assert cc_drift["sample_counts"]["baseline_tasks"] == 2
    assert cc_drift["sample_counts"]["recent_tasks"] == 4
    assert cc_drift["sample_counts"]["baseline_calls"] >= 2
    assert cc_drift["sample_counts"]["recent_calls"] >= 4
    assert cc_drift["status"] in {
        "stable",
        "watch",
        "gradual_erosion",
        "step_regression",
        "insufficient_data",
    }
    assert cc_drift["metrics"]["outcome_fidelity"]["corrected_rate"]["recent_rate"] is not None

    effort_drift = diagnose.drift(
        run, baseline_days=60, recent_days=14, harness="claude-code", by_effort=True
    )
    assert {m["effort"] for m in effort_drift["models"]} >= {"high", "medium"}


def _assert_friction_workflows_session(run: facts.SqlRunner) -> None:
    friction_out = diagnose.friction(run, days=60)
    assert len(friction_out["archetypes"]) == 6
    assert {"context_bucket", "discipline", "repo"} <= set(friction_out["root_cause_lifts"])
    corr_kinds = {row["correction_kind"] for row in friction_out["correction_kinds"]}
    assert {"incomplete", "wrong_approach", "ignored_instruction"} <= corr_kinds
    assert any(
        row["session_id"] == "sess-cc-recent-1" and row["max_chain_len"] >= 2
        for row in friction_out["correction_chains"]
    )
    assert any(
        row["task_id"] == "cc-rec-premature" and (row["post_first_error_s"] or 0.0) > 0.0
        for row in friction_out["top_wasted_burn_tasks"]
    )

    filtered_friction = diagnose.friction(
        run, days=60, harness="claude-code", repo="demo-app", model="claude-opus-4-6"
    )
    assert filtered_friction["correction_chains"]

    wf_out = diagnose.workflows(run, days=60)
    assert wf_out["effort_payoff"]["matrix"]
    assert wf_out["time_split"]["tasks"] == 9
    assert wf_out["time_split"]["total_model_time_s"] > 0.0
    assert wf_out["time_split"]["total_tool_time_s"] > 0.0
    assert {row["tool"] for row in wf_out["tool_scorecard"]} >= {"Bash", "Read", "Edit"}
    mcp_by_name = {row["mcp_server_name"]: row for row in wf_out["mcp_scorecard"]}
    assert mcp_by_name["github"]["calls"] == 2
    assert mcp_by_name["github"]["failed_calls"] == 1
    expected_trigram = ["explore_read:git status", "verify:pytest", "verify:ruff check"]
    assert any(
        row["sequence"] == expected_trigram and row["sessions"] >= 4
        for row in wf_out["ngrams"]["trigrams"]
    )
    assert {row["repo_key"] for row in wf_out["repo_scorecard"]} == {"demo-app", "demo-api"}

    sess_out = diagnose.session(run, harness="claude-code", session_id="sess-cc-recent-1")
    assert sess_out["task_count"] == 3
    assert [t["task_id"] for t in sess_out["tasks"]] == [
        "cc-rec-ghost",
        "cc-rec-premature",
        "cc-rec-punt",
    ]
    assert [t["archetype"] for t in sess_out["tasks"]] == [
        "ghost_completion",
        "premature_edit",
        "passive_punt",
    ]
    assert sess_out["tasks"][0]["phases"] == "explore(1) -> edit(1)"
    assert sess_out["tasks"][1]["phases"] == "edit:fail(1)"
    assert sess_out["tasks"][1]["tool_errors"][0]["error_category"] == "edit_mismatch"
    assert sess_out["tasks"][2]["phases"] == "ask_user(1)"


def _assert_probe_round_trip(run: facts.SqlRunner, anchor: datetime) -> None:
    assert probes.store_probe_runs(run, _probe_rows(anchor)) == 3
    hist = probes.history(run, days=90)
    assert hist["total_runs"] == 3
    assert hist["overall_pass_rate"] == pytest.approx(2 / 3, abs=1e-4)
    assert hist["overall_proactive_pass_rate"] == pytest.approx(1 / 3, abs=1e-4)
    by_probe = {entry["probe_id"]: entry for entry in hist["probes"]}
    assert set(by_probe) == {"p_verify", "p_convention"}
    assert by_probe["p_verify"]["runs"] == 2
    assert by_probe["p_verify"]["pass_rate"] == pytest.approx(1.0)
    assert by_probe["p_verify"]["proactive_pass_rate"] == pytest.approx(0.5)
    assert by_probe["p_verify"]["recent_runs"] == 1
    assert by_probe["p_verify"]["baseline_runs"] == 1
    assert by_probe["p_verify"]["delta"]["proactive_pass_rate"] == pytest.approx(-1.0)
    assert by_probe["p_convention"]["runs"] == 1
    assert by_probe["p_convention"]["pass_rate"] == pytest.approx(0.0)
    assert by_probe["p_convention"]["median_reasoning_tokens"] is None


@pytest.mark.boundary
@pytest.mark.deferred
def test_clickhouse_end_to_end_diagnostics_and_probes() -> None:
    run = _docker_clickhouse_runner(_clickhouse_container())
    anchor = datetime.now(UTC).replace(microsecond=0)
    signoz_stub = (REPO_ROOT / "tests" / "sandbox" / "signoz-stub.sql").read_text(encoding="utf-8")

    run("DROP DATABASE IF EXISTS introspection SYNC")
    try:
        run(signoz_stub)
        facts.install(run, ("claude-code", "codex", "oh-my-pi"))
        _seed_diagnostic_scenarios(anchor).insert_all(run)

        facts.refresh_snapshots(run)
        parity = facts.compare(run)
        assert parity["passed"] is True, parity
        diag_parity = parity["snapshots"]["task_diagnostics"]
        assert diag_parity["match"] is True
        assert diag_parity["snapshot_rows"] == 9
        assert diag_parity["view_rows"] == 9

        _assert_snapshot_rows(run)
        _assert_summary_and_drift(run)
        _assert_friction_workflows_session(run)
        _assert_probe_round_trip(run, anchor)
    finally:
        run("DROP DATABASE IF EXISTS introspection SYNC")
