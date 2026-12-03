import json
import re
import sqlite3
from pathlib import Path

import pytest

from agent_introspection import evidence, findings
from agent_introspection.facts import SqlRunner
from tests.conftest import OpenWorkflow
from tests.support.repo_paths import REPO_ROOT


def window(*rows: dict[str, object]) -> SqlRunner:
    def run(_sql: str) -> str:
        return "\n".join(json.dumps(row) for row in rows)

    return run


def row(
    signature: str, occurrences: int, tasks: int, days: int, **overrides: object
) -> dict[str, object]:
    return {
        "tool_family": "shell",
        "failure_class": signature,
        "occurrences": occurrences,
        "tasks": tasks,
        "days": days,
        "unclean_tasks": 0,
        "harnesses": ["codex_exec", "oh-my-pi"],
        "tools": ["bash", "exec_command"],
        "examples": [signature],
        "first_seen_ns": 10,
        "last_seen_ns": 20,
        **overrides,
    }


def states(connection: sqlite3.Connection) -> dict[str, tuple[str, int]]:
    result = {}
    for subject, state, version in connection.execute(
        "SELECT subject, trend_state, entity_version FROM findings"
    ):
        parsed = json.loads(subject)
        result[parsed.get("failure_class") or parsed["correction_kind"]] = (state, version)
    return result


def test_refresh_promotes_recurring_signatures_by_the_actionable_rule(
    open_workflow: OpenWorkflow,
) -> None:
    connection = open_workflow(":memory:")

    result = findings.refresh(
        window(row("typo path", 3, 2, 2), row("five in three", 5, 3, 1), row("two tasks", 2, 2, 1)),
        connection,
    )

    assert result == {"created": 3, "updated": 0, "unchanged": 0, "dormant": 0, "actionable": 2}
    assert states(connection) == {
        "typo path": ("actionable", 1),
        "five in three": ("actionable", 1),
        "two tasks": ("emerging", 1),
    }


def test_refresh_versions_changes_and_marks_vanished_findings_dormant(
    open_workflow: OpenWorkflow,
) -> None:
    connection = open_workflow(":memory:")
    findings.refresh(window(row("steady", 3, 2, 2), row("gone", 3, 2, 2)), connection)

    result = findings.refresh(window(row("steady", 3, 2, 2), row("new", 2, 2, 1)), connection)
    assert result["unchanged"] == 1
    assert result["dormant"] == 1
    grown = findings.refresh(
        window(row("steady", 4, 3, 2, last_seen_ns=30), row("new", 2, 2, 1)), connection
    )

    assert grown["updated"] == 1
    assert states(connection) == {
        "steady": ("actionable", 2),
        "gone": ("dormant", 2),
        "new": ("emerging", 1),
    }


def test_existing_stores_gain_the_subject_column(
    tmp_path: Path, open_workflow: OpenWorkflow
) -> None:
    path = tmp_path / "old.sqlite3"
    old = sqlite3.connect(path)
    old.execute("CREATE TABLE findings (id TEXT PRIMARY KEY, fingerprint TEXT)")
    old.commit()
    old.close()

    connection = open_workflow(path)

    assert "subject" in {column[1] for column in connection.execute("PRAGMA table_info(findings)")}


def test_dormant_findings_clear_their_window_counts(open_workflow: OpenWorkflow) -> None:
    connection = open_workflow(":memory:")
    findings.refresh(window(row("gone", 3, 2, 2)), connection)

    findings.refresh(window(), connection)

    assert connection.execute(
        "SELECT trend_state, occurrence_count, canonical_task_count, local_day_count FROM findings"
    ).fetchone() == ("dormant", 0, 0, 0)


def test_subject_records_the_cluster_and_its_impact(open_workflow: OpenWorkflow) -> None:
    connection = open_workflow(":memory:")

    findings.refresh(window(row("Path '…' not found", 4, 3, 2, unclean_tasks=1)), connection)

    (subject,) = connection.execute("SELECT subject FROM findings").fetchone()
    assert json.loads(subject) == {
        "tool_family": "shell",
        "failure_class": "Path '…' not found",
        "harnesses": ["codex_exec", "oh-my-pi"],
        "tools": ["bash", "exec_command"],
        "examples": ["Path '…' not found"],
        "impact": 4,
        "generic": False,
    }


def test_the_same_cluster_across_harnesses_is_one_finding() -> None:
    assert findings.fingerprint("shell", "x") == findings.fingerprint("shell", "x")
    assert findings.fingerprint("shell", "x") != findings.fingerprint("read", "x")
    assert findings.fingerprint("demo", "x", "another.detector") != (
        findings.fingerprint("demo", "x")
    )


@pytest.mark.parametrize("detector", ["facts.recurrence", "facts.repeated_correction"])
def test_findings_from_a_retired_detector_go_dormant(
    open_workflow: OpenWorkflow, detector: str
) -> None:
    connection = open_workflow(":memory:")
    connection.execute(
        "INSERT INTO findings (id, fingerprint, category, trend_state, detector_id, "
        "detector_version, first_seen_ns, last_seen_ns, occurrence_count, "
        "canonical_task_count, local_day_count, entity_version, updated_at, subject) "
        "VALUES ('old', ?, 'retired', 'actionable', ?, "
        "1, 1, 2, 3, 2, 2, 1, '2026-09-29', '')",
        ("a" * 64, detector),
    )

    result = findings.refresh(window(), connection)

    assert result["dormant"] == 1
    assert result["actionable"] == 0
    assert connection.execute("SELECT trend_state FROM findings").fetchone() == ("dormant",)


def test_evaluation_workspaces_are_excluded_by_workdir_and_failure_path() -> None:
    assert f"NOT match(c.workdir, '{findings.EVALUATION_PATH}')" in findings.WINDOW_QUERY
    assert f"NOT match(c.failure_signature, '{findings.EVALUATION_PATH}')" in findings.WINDOW_QUERY
    assert "(c.harness, c.session_id) NOT IN (SELECT harness, session_id" in findings.WINDOW_QUERY
    assert "session_project" not in findings.WINDOW_QUERY


def test_a_session_is_excluded_only_when_all_its_workdirs_are_temporary() -> None:
    having = f"HAVING min(match(workdir, '{findings.EVALUATION_PATH}')) = 1"
    assert having in findings.WINDOW_QUERY
    assert "workdir != '' GROUP BY harness, session_id" in findings.WINDOW_QUERY


def test_the_dashboard_excludes_evaluation_workspaces_as_findings_do() -> None:
    views = (REPO_ROOT / "dashboard/server/views.ts").read_text()
    assert f"String.raw`{findings.EVALUATION_PATH}`" in views
    assert f"String.raw`{findings.AUTOMATED_TEST_SESSION}`" in views
    assert "HAVING min(match(workdir, '${EVALUATION_PATH}')) = 1" in views
    assert "WHERE session_id != '' AND workdir != ''" in views
    assert "NOT match(${alias}.session_id, '${AUTOMATED_TEST_SESSION}')" in views
    assert "WHERE harness = 'codex_exec' AND session_id != '' AND workdir != ''" in views
    assert "AND NOT match(workdir, '${EVALUATION_PATH}')" in views


@pytest.mark.parametrize(
    ("text", "excluded"),
    [
        ("/private/tmp", True),
        ("/tmp", True),
        ("/private/tmp/sub", True),
        ("/tmp/pytest-123/work", True),
        ("/var/folders/ab/cd", True),
        ("/private/var/folders/ab/cd", True),
        ("Path not found: /private/tmp", True),
        ("open '/tmp'", True),
        ("/Users/me/tmp-project", False),
        ("/Users/me/tmp", False),
        ("/tmp-project", False),
        ("/tmp.log", False),
        ("~/Projects/work/app", False),
    ],
)
def test_evaluation_path_matches_bare_temp_dirs_and_rejects_normal_paths(
    text: str, excluded: bool
) -> None:
    pattern = findings.EVALUATION_PATH.replace("\\\\", "\\")

    assert (re.search(pattern, text) is not None) is excluded


@pytest.mark.parametrize(
    ("session_id", "excluded"),
    [
        ("pytest-run-42", True),
        ("codex_ephemeral_1", True),
        ("slow-seam-check", True),
        ("slow_seam_01", True),
        ("smoke-test-abc", True),
        ("test_session_9", True),
        ("0196a5d4-7b1e-7a20-8c11-abcdef012345", False),
        ("session-main-work", False),
    ],
)
def test_automated_test_session_matches_known_test_markers(session_id: str, excluded: bool) -> None:
    pattern = findings.AUTOMATED_TEST_SESSION.replace("\\\\", "\\")

    assert (re.search(pattern, session_id) is not None) is excluded
    assert f"NOT match(c.session_id, '{findings.AUTOMATED_TEST_SESSION}')" in findings.WINDOW_QUERY
    assert "WHERE harness = 'codex_exec' AND session_id != '' AND workdir != ''" in (
        findings.WINDOW_QUERY
    )


def _eval_failure_class_sql(signature: str) -> str:
    views_sql = (REPO_ROOT / "src/agent_introspection/facts_sql/003_views.sql").read_text()
    expr = views_sql.split(") AS failure_class")[0].rsplit("windowed_signature = ''", 1)[1]
    pairs = re.findall(r"'((?:\\'|[^'])*)',\s*'((?:\\'|[^'])*)'", expr)
    assert len(pairs) == 6
    text = signature[:80]
    for index, (raw_pattern, raw_repl) in enumerate(pairs):
        pattern = raw_pattern.replace("\\'", "'").replace("\\\\", "\\")
        repl = raw_repl.replace("\\'", "'").replace("\\\\", "\\")
        if index < 4:
            text = re.sub(pattern, repl, text)
        else:
            if index == 4:
                text = text.strip()
            text = re.sub(pattern, repl, text, count=1)
    return text


def test_failure_class_keeps_unrelated_paths_apart_while_clustering_equivalent_paths() -> None:
    first = _eval_failure_class_sql("Path not found: /a/foo.py")
    second = _eval_failure_class_sql("Path not found: /b/bar.toml")
    assert first != second
    assert first == "Path not found: <path>/foo.py"
    assert second == "Path not found: <path>/bar.toml"

    quoted_a = _eval_failure_class_sql("Path '/a/foo.py' not found")
    quoted_b = _eval_failure_class_sql("Path '/b/bar.toml' not found")
    assert quoted_a != quoted_b
    assert quoted_a == "Path '<path>/foo.py' not found"

    alice = _eval_failure_class_sql("Path not found: /Users/alice/proj/foo.py")
    bob = _eval_failure_class_sql("Path not found: /Users/bob/other/foo.py")
    assert alice == bob == "Path not found: <path>/foo.py"
    assert _eval_failure_class_sql("Permission denied: /Users/alice") == "Permission denied: ~"

    hex_a = _eval_failure_class_sql("Error reading /a/run_12/chunk_deadbeef.json")
    hex_b = _eval_failure_class_sql("Error reading /b/run_99/chunk_01234567.json")
    assert hex_a == hex_b == "Error reading <path>/chunk_N.json"

    mod_a = _eval_failure_class_sql("ModuleNotFoundError: No module named 'alpha'")
    mod_b = _eval_failure_class_sql("ModuleNotFoundError: No module named 'beta'")
    assert mod_a == mod_b == "ModuleNotFoundError: No module named '…'"


def test_causal_impact_counts_unclean_task_only_for_its_last_failure_cluster(
    open_workflow: OpenWorkflow,
) -> None:
    assert "task_last_failure AS" in findings.WINDOW_QUERY
    assert "argMax((tool_family, failure_class), ts) AS last_cluster" in findings.WINDOW_QUERY
    assert (
        "t.clean_completion = 0 AND lf.last_cluster = (f.tool_family, f.failure_class)"
        in findings.WINDOW_QUERY
    )

    # Simulate two unclean tasks: both hit 'search' early, then fail last on 'shell'.
    calls = [
        ("t1", 10, "search", "Path not found: <path>/a.py"),
        ("t1", 20, "shell", "exit 1"),
        ("t2", 30, "search", "Path not found: <path>/a.py"),
        ("t2", 40, "shell", "exit 1"),
    ]
    unclean = {"t1", "t2"}
    last_by_task = {
        task: max((c for c in calls if c[0] == task), key=lambda c: c[1])[2:] for task in unclean
    }
    search_causal = sum(
        1 for task in unclean if last_by_task[task] == ("search", "Path not found: <path>/a.py")
    )
    shell_causal = sum(1 for task in unclean if last_by_task[task] == ("shell", "exit 1"))
    assert search_causal == 0
    assert shell_causal == 2

    connection = open_workflow(":memory:")
    findings.refresh(
        window(
            row("Path not found: <path>/a.py", 2, 2, 2, tool_family="search", unclean_tasks=0),
            row("exit 1", 2, 2, 2, tool_family="shell", unclean_tasks=shell_causal),
        ),
        connection,
    )
    impacts = {
        json.loads(subject)["failure_class"]: json.loads(subject)["impact"]
        for (subject,) in connection.execute("SELECT subject FROM findings")
    }
    assert impacts == {"Path not found: <path>/a.py": 2, "exit 1": 4}

    registry_text = (
        REPO_ROOT / "src/agent_introspection/facts_sql/signal_support.toml"
    ).read_text()
    actionable = registry_text.split('id = "recur.actionable"')[1].split("[[signal]]")[0]
    assert "Impact = tasks + causal unclean tasks" in actionable
    assert "last failed tool call" in actionable


def test_detectors_count_only_the_enabled_harnesses() -> None:
    enabled = "IN (SELECT harness FROM introspection.harnesses WHERE enabled = 1)"
    assert f"c.harness {enabled}" in findings.WINDOW_QUERY
    for name, sql in evidence.queries("shell", "exit 1").items():
        assert enabled in sql, name


def test_generic_failure_classes_never_become_actionable(open_workflow: OpenWorkflow) -> None:
    connection = open_workflow(":memory:")

    findings.refresh(
        window(
            row("ShellError", 9, 5, 3),
            row("Traceback (most recent call last):", 9, 5, 3),
            row("ModuleNotFoundError: No module named '…'", 9, 5, 3),
        ),
        connection,
    )

    assert {k: v[0] for k, v in states(connection).items()} == {
        "ShellError": "emerging",
        "Traceback (most recent call last):": "emerging",
        "ModuleNotFoundError: No module named '…'": "actionable",
    }


def test_dashboard_generic_class_literal_mirrors_the_findings_pattern() -> None:
    source = (REPO_ROOT / "dashboard/server/views.ts").read_text()
    literal = re.search(r"GENERIC_CLASS = String\.raw`([^`]*)`", source)

    assert literal is not None
    assert literal.group(1).replace("\\\\", "\\") == findings.GENERIC_CLASS.pattern


def test_refresh_reports_only_active_actionable_findings(open_workflow: OpenWorkflow) -> None:
    connection = open_workflow(":memory:")
    findings.refresh(window(row("typo path", 3, 2, 2)), connection)
    connection.execute("UPDATE findings SET is_active = 0, replaced_by_finding_id = id")
    connection.commit()

    result = findings.refresh(window(), connection)

    assert result["actionable"] == 0
