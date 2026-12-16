from __future__ import annotations

from pathlib import Path
from typing import Any

import yaml

from checks import sql_lint

REPO_ROOT = Path(__file__).resolve().parents[2]
CI_WORKFLOW = REPO_ROOT / ".github" / "workflows" / "ci-quality-gates.yml"


def test_sql_lint_flags_harness_selected_from_session_buckets_cache(tmp_path: Path) -> None:
    bad_ts = tmp_path / "views.ts"
    bad_ts.write_text(
        "const q = `SELECT r.harness FROM raw AS r "
        "WHERE (r.harness, r.session_id) IN "
        "(SELECT harness, session_id FROM introspection.session_buckets_cache "
        "WHERE project_bucket = 'repo')`;\n",
        encoding="utf-8",
    )
    violations = sql_lint.check_paths([bad_ts])
    assert len(violations) == 1
    assert "session_buckets_cache has no harness column" in violations[0]


def test_sql_lint_flags_session_buckets_cache_alias_harness(tmp_path: Path) -> None:
    bad_sql = tmp_path / "query.sql"
    bad_sql.write_text(
        "SELECT r.session_id\n"
        "FROM introspection.events AS r\n"
        "LEFT JOIN introspection.session_buckets_cache AS sb\n"
        "  ON sb.session_id = r.session_id AND sb.harness = r.harness;\n",
        encoding="utf-8",
    )
    violations = sql_lint.check_paths([bad_sql])
    assert len(violations) == 1
    assert (
        "alias 'sb' for introspection.session_buckets_cache has no harness column"
        in (violations[0])
    )


def test_sql_lint_allows_valid_session_buckets_cache_queries(tmp_path: Path) -> None:
    good_ts = tmp_path / "views.ts"
    good_ts.write_text(
        "const q1 = `SELECT r.harness, r.session_id FROM raw AS r "
        "WHERE r.session_id IN (SELECT session_id FROM introspection.session_buckets_cache "
        "WHERE project_bucket = 'repo')`;\n"
        "const q2 = `SELECT r.harness, sb.project_bucket FROM raw AS r "
        "LEFT JOIN introspection.session_buckets_cache AS sb ON sb.session_id = r.session_id`;\n",
        encoding="utf-8",
    )
    assert sql_lint.check_paths([good_ts]) == []


def test_ci_quality_gates_workflow_is_manual_and_disabled_by_default() -> None:
    raw: Any = yaml.safe_load(CI_WORKFLOW.read_text(encoding="utf-8"))
    assert isinstance(raw, dict)

    triggers = raw.get("on", raw.get(True))
    assert isinstance(triggers, dict)
    assert set(triggers.keys()) == {"workflow_dispatch"}

    dispatch = triggers["workflow_dispatch"]
    assert isinstance(dispatch, dict)
    inputs = dispatch.get("inputs")
    assert isinstance(inputs, dict)
    confirm = inputs.get("confirm_run")
    assert isinstance(confirm, dict)
    assert confirm.get("type") == "boolean"
    assert confirm.get("default") is False

    jobs = raw.get("jobs")
    assert isinstance(jobs, dict)
    assert {"ci", "lever", "install"}.issubset(jobs.keys())
    for job_name, job in jobs.items():
        assert isinstance(job, dict), job_name
        condition = str(job.get("if", ""))
        assert "inputs.confirm_run" in condition, (
            f"job {job_name!r} must be gated on inputs.confirm_run"
        )
