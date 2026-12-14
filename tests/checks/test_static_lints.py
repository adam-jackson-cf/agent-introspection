from __future__ import annotations

from pathlib import Path

from checks import architecture, signal_refs, sql_lint


def test_sql_lint_passes_on_repository() -> None:
    assert sql_lint.main([]) == 0


def test_sql_lint_flags_compaction_double_count_and_raw_tool_calls(tmp_path: Path) -> None:
    bad_sql = tmp_path / "bad.sql"
    bad_sql.write_text(
        "SELECT sum(r.compaction_count + r.inferred_compaction_count), "
        "sum(failed_tool_calls) / sum(r.tool_calls) FROM introspection.daily_anchor_rollups\n",
        encoding="utf-8",
    )
    violations = sql_lint.check_paths([bad_sql])
    assert any("no-compaction-double-count" in v for v in violations)
    assert any("explicit_outcome_calls" in v for v in violations)


def test_sql_lint_flags_rmt_count_without_final_and_unordered_union(tmp_path: Path) -> None:
    pipeline = tmp_path / "pipeline.ts"
    pipeline.write_text(
        "const BAD_COUNT = `SELECT count() FROM introspection.logs WHERE ts > now()`;\n"
        "const BAD_UNION = `SELECT 'a' AS k UNION ALL SELECT 'b' AS k`;\n",
        encoding="utf-8",
    )
    violations = list(sql_lint._check_dashboard_pipeline(pipeline, pipeline.read_text("utf-8")))
    assert any("must use FINAL" in v for v in violations)
    assert any("UNION ALL without an outer ORDER BY" in v for v in violations)


def test_sql_lint_flags_task_diagnostics_without_subagent_guard(tmp_path: Path) -> None:
    views = tmp_path / "views.ts"
    views.write_text(
        "const Q = `SELECT sum(total_tokens) FROM introspection.task_diagnostics_snapshot "
        "WHERE harness = 'claude-code'`;\n",
        encoding="utf-8",
    )
    violations = list(sql_lint._check_dashboard_views(views, views.read_text("utf-8")))
    assert any("subagent-guard" in v for v in violations)


def test_signal_refs_passes_on_repository() -> None:
    assert signal_refs.main() == 0


def test_architecture_blocks_raw_cli_json_print(tmp_path: Path) -> None:
    pkg = tmp_path / "agent_introspection"
    cli = pkg / "cli"
    cli.mkdir(parents=True)
    bad = cli / "sample.py"
    bad.write_text('import json\nprint(json.dumps({"ok": True}))\n', encoding="utf-8")
    violations = list(architecture._violations(bad, package_root=pkg))
    assert any("egress gate" in v for v in violations)
