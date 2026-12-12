from __future__ import annotations

import json
import os
import re
import subprocess
from collections.abc import Mapping, Sequence
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any

import pytest

from agent_introspection.diagnosis import extract, extract_jev
from agent_introspection.diagnosis.git_extract import (
    _COCHANGE_WINDOW_SECONDS,
    _MAX_COCHANGE_FILES_PER_COMMIT,
    _CochangeCommit,
    _CochangeWindow,
    _parse_cochange_log,
    classify_comments,
    classify_commit_kind,
    detect_forgotten_siblings,
    extract_repo_commits,
    match_commit_to_session,
)

# ---------------------------------------------------------------------------
# T1 unit tests (in-process, zero subprocesses)
# ---------------------------------------------------------------------------


def test_classify_comments_python_and_ts_and_go() -> None:
    py_lines = [
        "x = 'not # a comment'",
        "# Invariant: caller holds the bucket lock before mutating state",
        "# TODO: replace linear scan with index lookup",
        "value = compute(x)  # type: ignore[arg-type]",
        "# Step 1: validate input",
        "# ----------------",
        "y = x + 1  # noqa: E501",
    ]
    assert classify_comments(py_lines, "python") == {
        "doc_or_explanatory": 1,
        "todo_fixme_hack": 1,
        "suppression_bypass": 2,
        "narration_boilerplate": 2,
    }

    ts_lines = [
        "const url = 'https://example.com//not-a-comment';",
        "// @ts-expect-error legacy payload",
        "// FIXME: narrow union before release",
        "// Helper function for formatting",
        "/* Preserves UTC ordering across DST boundaries */",
    ]
    assert classify_comments(ts_lines, "typescript") == {
        "doc_or_explanatory": 1,
        "todo_fixme_hack": 1,
        "suppression_bypass": 1,
        "narration_boilerplate": 1,
    }

    go_lines = [
        "//nolint:errcheck",
        "// HACK: temporary bridge for v1 clients",
        "// Returns the normalized bucket path.",
    ]
    assert classify_comments(go_lines, "go") == {
        "doc_or_explanatory": 1,
        "todo_fixme_hack": 1,
        "suppression_bypass": 1,
        "narration_boilerplate": 0,
    }

    sql_lines = ["-- Retention window matches ClickHouse TTL", "-- TODO: partition by month"]
    assert classify_comments(sql_lines, "sql")["doc_or_explanatory"] == 1
    assert classify_comments(sql_lines, "sql")["todo_fixme_hack"] == 1

    md_lines = ["<!-- TODO: expand examples -->", "# Heading"]
    assert classify_comments(md_lines, "markdown")["todo_fixme_hack"] == 1


@pytest.mark.parametrize(
    ("subject", "expected"),
    [
        ('Revert "feat: add cache"', "revert"),
        ("revert: undo bad migration", "revert"),
        ("fixup! feat: add cache", "fixup"),
        ("squash! refactor parser", "fixup"),
        ("amend! tweak query", "fixup"),
        ("fix: handle empty diff", "fix"),
        ("fix(ast)!: guard zero division", "fix"),
        ("feat: add AST metrics", "regular"),
        ("chore: bump lockfile", "regular"),
    ],
)
def test_classify_commit_kind(subject: str, expected: str) -> None:
    assert classify_commit_kind(subject) == expected


def test_match_commit_to_session() -> None:
    windows = [
        {
            "session_id": "sess-a",
            "start_ts": "2026-10-01T10:00:00Z",
            "end_ts": "2026-10-01T10:30:00Z",
            "edited_files": ["/workspace/repo/src/calc.py"],
        },
        {
            "session_id": "sess-b",
            "start_ts": "2026-10-01T10:05:00Z",
            "end_ts": "2026-10-01T10:35:00Z",
            "targets": ["src/calc.py", "tests/test_calc.py"],
        },
    ]

    # Higher file overlap wins cleanly
    sid, mode = match_commit_to_session(
        "2026-10-01T10:20:00Z",
        ["src/calc.py", "tests/test_calc.py"],
        windows,
    )
    assert (sid, mode) == ("sess-b", "agent_matched")

    # Single file inside grace window after session end still matches
    sid2, mode2 = match_commit_to_session(
        "2026-10-01T10:32:00Z",
        ["./src/calc.py"],
        [windows[0]],
    )
    assert (sid2, mode2) == ("sess-a", "agent_matched")

    # Outside time window -> unmatched
    assert match_commit_to_session("2026-10-01T12:00:00Z", ["src/calc.py"], windows) == (
        None,
        "unmatched_commit",
    )

    # No file overlap -> unmatched
    assert match_commit_to_session("2026-10-01T10:15:00Z", ["README.md"], windows) == (
        None,
        "unmatched_commit",
    )

    # Bad timestamp -> unmatched
    assert match_commit_to_session("not-a-timestamp", ["src/calc.py"], windows) == (
        None,
        "unmatched_commit",
    )


def test_detect_forgotten_siblings() -> None:
    graph = {
        "src/app.py": (
            ("tests/test_app.py", 0.85, 6),
            ("docs/app.md", 0.6, 4),
        ),
        "src/util.py": (("tests/test_app.py", 0.7, 4),),
    }

    # Touching both src/app.py and src/util.py omits tests/test_app.py (deduped to 0.85) & docs
    omissions = detect_forgotten_siblings(["src/app.py", "src/util.py"], graph)
    assert omissions == [
        {
            "file_path": "src/app.py",
            "omitted_sibling": "tests/test_app.py",
            "confidence": 0.85,
            "support": 6,
        },
        {
            "file_path": "src/app.py",
            "omitted_sibling": "docs/app.md",
            "confidence": 0.6,
            "support": 4,
        },
    ]

    # When both siblings are touched, nothing is flagged for them
    assert detect_forgotten_siblings(
        ["src/app.py", "tests/test_app.py", "docs/app.md"], graph
    ) == ([])


def test_parse_unified_diff_and_aggregate_per_file_churn() -> None:
    from agent_introspection.diagnosis.git_extract import _aggregate_diff_stats, _parse_unified_diff

    diff_text = (
        "diff --git a/src/small.py b/src/small.py\n"
        "--- a/src/small.py\n"
        "+++ b/src/small.py\n"
        "@@ -1 +1 @@\n"
        "-old_val = 1\n"
        "+new_val = 2\n"
        "diff --git a/src/big.py b/src/big.py\n"
        "--- a/src/big.py\n"
        "+++ b/src/big.py\n"
        "@@ -1,0 +1,4 @@\n"
        "+a = 1\n"
        "+b = 2\n"
        "+c = 3\n"
        "+d = 4\n"
        "diff --git a/src/gone.py b/src/gone.py\n"
        "--- a/src/gone.py\n"
        "+++ /dev/null\n"
        "@@ -1,2 +0,0 @@\n"
        "-x = 1\n"
        "-y = 2\n"
    )
    diff_map = _parse_unified_diff(diff_text)
    added, removed, file_churn, _, _ = _aggregate_diff_stats(diff_map)
    assert added == 5
    assert removed == 3
    assert file_churn == {"src/small.py": 2, "src/big.py": 4, "src/gone.py": 2}


def test_cochange_window_parses_evicts_and_skips_oversized_commits() -> None:
    raw = (
        "__COMMIT__sha3\x1f300\n\na.py\nb.py\n"
        "__COMMIT__sha2\x1f200\n\n./a.py\nb.py\n"
        "__COMMIT__sha1\x1f100\n\na.py\nb.py\n"
    )
    parsed = list(reversed(_parse_cochange_log(raw)))
    assert [(c.sha, c.commit_ts, c.files) for c in parsed] == [
        ("sha1", 100, ("a.py", "b.py")),
        ("sha2", 200, ("a.py", "b.py")),
        ("sha3", 300, ("a.py", "b.py")),
    ]

    oversized = _CochangeCommit(
        sha="sha_big",
        commit_ts=350,
        files=tuple(f"f{i}.py" for i in range(_MAX_COCHANGE_FILES_PER_COMMIT + 1)),
    )
    late_in_window = _CochangeCommit(sha="sha4", commit_ts=400, files=("a.py",))
    after_expiry = _CochangeCommit(
        sha="sha5",
        commit_ts=300 + _COCHANGE_WINDOW_SECONDS + 1,
        files=("a.py",),
    )
    window = _CochangeWindow([*parsed, oversized, late_in_window, after_expiry])

    window.advance_before("sha1", 100)
    assert window.build_graph() == {}

    window.advance_before("sha4", 400)
    graph = window.build_graph()
    assert graph["a.py"] == (("b.py", 1.0, 3),)
    assert graph["b.py"] == (("a.py", 1.0, 3),)
    assert "f0.py" not in graph

    window.advance_before("sha5", after_expiry.commit_ts)
    assert window.build_graph() == {}

    window.advance_through("sha5", after_expiry.commit_ts)
    assert window.build_graph() == {}


# ---------------------------------------------------------------------------
# T2 boundary test (synthetic local git repository)
# ---------------------------------------------------------------------------


def _git_env(commit_iso: str | None = None) -> dict[str, str]:
    env = {k: v for k, v in os.environ.items() if not k.startswith("GIT_")}
    if commit_iso is not None:
        env["GIT_AUTHOR_DATE"] = commit_iso
        env["GIT_COMMITTER_DATE"] = commit_iso
    return env


def _git(repo: Path, *args: str, commit_iso: str | None = None) -> str:
    res = subprocess.run(
        ["git", *args],
        cwd=repo,
        env=_git_env(commit_iso),
        capture_output=True,
        text=True,
        check=True,
    )
    return res.stdout.strip()


def _write(repo: Path, rel: str, content: str) -> None:
    target = repo / rel
    target.parent.mkdir(parents=True, exist_ok=True)
    target.write_text(content, encoding="utf-8")


def _commit(repo: Path, message: str, iso_ts: str) -> str:
    _git(repo, "add", "-A")
    _git(repo, "commit", "-q", "-m", message, commit_iso=iso_ts)
    return _git(repo, "rev-parse", "HEAD")


_SECRET_MARKER = "RAW_CODE_SENTINEL_DO_NOT_LEAK_98765"


def _seed_initial_files(repo: Path) -> str:
    _write(
        repo,
        "src/calc.py",
        f'def score(n: int) -> int:\n    """{_SECRET_MARKER}"""\n    return n\n',
    )
    _write(
        repo,
        "tests/test_calc.py",
        "from src.calc import score\n\ndef test_score():\n    assert score(2) == 2\n",
    )
    _write(
        repo,
        "web/app.ts",
        "export function doubleVal(x: number): number {\n  return x * 2;\n}\n",
    )
    _write(
        repo,
        "web/app.test.ts",
        'import { it, expect } from "vitest";\n'
        'import { doubleVal } from "./app";\n'
        'it("doubles", () => {\n  expect(doubleVal(2)).toBe(4);\n});\n',
    )
    _write(repo, "pkg/worker.go", "package worker\n\nfunc Run(n int) int {\n\treturn n\n}\n")
    _write(
        repo,
        "pkg/worker_test.go",
        'package worker\n\nimport "testing"\n\n'
        'func TestRun(t *testing.T) {\n\tif Run(1) != 1 {\n\t\tt.Errorf("bad")\n\t}\n}\n',
    )
    return _commit(repo, "feat: initial scaffold", "2026-10-01T10:00:00Z")


def _build_synthetic_repo(tmp_path: Path) -> tuple[Path, dict[str, str]]:
    repo = tmp_path / "sample-repo"
    repo.mkdir()
    _git(repo, "init", "-q")
    _git(repo, "config", "user.name", "Test Author")
    _git(repo, "config", "user.email", "test@example.com")

    shas: dict[str, str] = {"c1": _seed_initial_files(repo)}

    # Commit 2: co-edit calc.py + test_calc.py (support=2)
    _write(
        repo,
        "src/calc.py",
        "def score(n: int) -> int:\n"
        "    # TODO: tune weighting\n"
        "    if n > 0:\n"
        "        for i in range(n):\n"
        "            if i > 1:\n"
        "                return i  # type: ignore\n"
        "    return 0\n",
    )
    _write(
        repo,
        "tests/test_calc.py",
        "import time\n"
        "from unittest.mock import MagicMock\n"
        "from src.calc import score\n\n"
        "def test_score():\n"
        "    _ = MagicMock()\n"
        "    time.sleep(0)\n"
        "    assert score(3) == 2\n",
    )
    shas["c2"] = _commit(repo, "feat: nested scoring logic", "2026-10-02T11:00:00Z")

    # Commit 3: co-edit calc.py + test_calc.py (support=3)
    _write(
        repo,
        "src/calc.py",
        "def score(n: int) -> int:\n"
        "    # TODO: tune weighting\n"
        "    # Step 1: handle non-positive inputs\n"
        "    if n <= 0:\n"
        "        return 0\n"
        "    for i in range(n):\n"
        "        if i > 1:\n"
        "            return i  # type: ignore\n"
        "    return n\n",
    )
    _write(
        repo,
        "tests/test_calc.py",
        "import time\n"
        "from unittest.mock import MagicMock\n"
        "from src.calc import score\n\n"
        "def test_score():\n"
        "    _ = MagicMock()\n"
        "    time.sleep(0)\n"
        "    assert score(0) == 0\n"
        "    assert score(3) == 2\n",
    )
    shas["c3"] = _commit(repo, "fix(calc): guard zero input", "2026-10-03T12:00:00Z")

    # Commit 4: edits calc.py WITHOUT tests/test_calc.py (forgotten sibling!) + TS + Go
    _write(
        repo,
        "src/calc.py",
        "def score(n: int) -> int:\n"
        "    # Guard against negative values\n"
        "    if n <= 0:\n"
        "        return 0\n"
        "    return n + 1\n",
    )
    _write(
        repo,
        "web/app.ts",
        "export function doubleVal(x: any): number {\n"
        "  // @ts-ignore\n"
        "  if (x > 0) {\n"
        "    return x * 2;\n"
        "  }\n"
        "  return 0;\n"
        "}\n",
    )
    _write(
        repo,
        "pkg/worker.go",
        "package worker\n\n//nolint:revive\nfunc Run(n int) int {\n"
        "\tif n > 0 {\n\t\treturn n + 1\n\t}\n\treturn 0\n}\n",
    )
    shas["c4"] = _commit(repo, "feat: simplify calc and update web/go", "2026-10-04T13:00:00Z")

    # Commit 5: fixup commit
    _write(
        repo,
        "web/app.ts",
        "export function doubleVal(x: number): number {\n  return x > 0 ? x * 2 : 0;\n}\n",
    )
    shas["c5"] = _commit(
        repo, "fixup! feat: simplify calc and update web/go", "2026-10-05T14:00:00Z"
    )

    # Commit 6: revert commit
    _write(repo, "src/calc.py", "def score(n: int) -> int:\n    return n\n")
    shas["c6"] = _commit(
        repo,
        'Revert "feat: simplify calc and update web/go"',
        "2026-10-06T15:00:00Z",
    )
    return repo, shas


@pytest.mark.boundary
def test_extract_repo_commits_end_to_end(tmp_path: Path) -> None:
    repo, shas = _build_synthetic_repo(tmp_path)

    session_windows = [
        {
            "session_id": "sess-calc-2",
            "start_ts": "2026-10-02T10:50:00Z",
            "end_ts": "2026-10-02T11:05:00Z",
            "edited_files": [str(repo / "src/calc.py"), str(repo / "tests/test_calc.py")],
        },
        {
            "session_id": "sess-calc-4",
            "start_ts": "2026-10-04T12:55:00Z",
            "end_ts": "2026-10-04T13:02:00Z",
            "edited_files": ["src/calc.py", "web/app.ts"],
        },
    ]

    result = extract_repo_commits(
        repo,
        "sample-bucket",
        session_windows=session_windows,
        max_commits=50,
    )
    assert _SECRET_MARKER not in json.dumps(result)  # P5 privacy invariant: zero raw code bodies!
    assert result["project_bucket"] == "sample-bucket"
    assert result["commit_count"] == 6
    assert result["cochange_edges"] >= 2

    by_sha = {c["commit_sha"]: c for c in result["commits"]}
    assert set(by_sha) == set(shas.values())

    # Session matching
    assert (by_sha[shas["c2"]]["session_id"], by_sha[shas["c2"]]["commit_author_mode"]) == (
        "sess-calc-2",
        "agent_matched",
    )
    assert (by_sha[shas["c4"]]["session_id"], by_sha[shas["c4"]]["commit_author_mode"]) == (
        "sess-calc-4",
        "agent_matched",
    )
    assert (by_sha[shas["c1"]]["session_id"], by_sha[shas["c1"]]["commit_author_mode"]) == (
        None,
        "unmatched_commit",
    )

    # AE-10 comments, diff lines, and forgotten siblings
    assert by_sha[shas["c2"]]["comments_added"]["todo_fixme_hack"] == 1
    assert by_sha[shas["c2"]]["comments_added"]["suppression_bypass"] == 1
    assert by_sha[shas["c3"]]["comments_added"]["narration_boilerplate"] == 1
    assert by_sha[shas["c4"]]["comments_added"]["doc_or_explanatory"] == 1
    assert by_sha[shas["c2"]]["lines_added"] > 0
    c4 = by_sha[shas["c4"]]
    assert set(c4["file_churn"]) == set(c4["touched_files"])
    assert sum(c4["file_churn"].values()) == c4["lines_added"] + c4["lines_removed"]
    assert all(
        0 < churn < (c4["lines_added"] + c4["lines_removed"]) for churn in c4["file_churn"].values()
    )
    assert by_sha[shas["c2"]]["forgotten_siblings"] == []
    assert "tests/test_calc.py" in {
        row["omitted_sibling"] for row in by_sha[shas["c4"]]["forgotten_siblings"]
    }

    # AE-11 commit kinds (fix, fixup, revert)
    assert by_sha[shas["c3"]]["commit_kind"] == "fix"
    assert by_sha[shas["c5"]]["commit_kind"] == "fixup"
    assert by_sha[shas["c5"]]["is_fixup"] is True
    assert by_sha[shas["c6"]]["commit_kind"] == "revert"
    assert by_sha[shas["c6"]]["is_revert"] is True

    # AE-15 symbol deltas & test quality deltas across Python, TS, and Go
    assert {"python", "typescript", "go"}.issubset({d["language"] for d in result["symbol_deltas"]})
    c2_score = next(
        d
        for d in result["symbol_deltas"]
        if d["commit_sha"] == shas["c2"] and d["qualified_name"] == "score"
    )
    assert c2_score["change_type"] == "modified"
    assert c2_score["delta_cognitive"] > 0
    assert c2_score["delta_type_escapes"] == 1

    assert {t["language"] for t in result["test_deltas"]} == {"python", "typescript", "go"}
    c2_test = next(
        t
        for t in result["test_deltas"]
        if t["commit_sha"] == shas["c2"] and t["file_path"] == "tests/test_calc.py"
    )
    assert c2_test["change_type"] == "modified"
    assert c2_test["delta_mock_count"] == 1
    assert c2_test["delta_sleep_wait_markers"] == 1

    windowed = extract_repo_commits(
        repo,
        "sample-bucket",
        since="2026-10-04T00:00:00Z",
        until="2026-10-05T23:59:59Z",
    )
    assert {c["commit_sha"] for c in windowed["commits"]} == {shas["c4"], shas["c5"]}


@pytest.mark.boundary
def test_forgotten_siblings_ignore_cochanges_after_the_commit(tmp_path: Path) -> None:
    repo = tmp_path / "causal-cochange-repo"
    repo.mkdir()
    _git(repo, "init", "-q")
    _git(repo, "config", "user.name", "Test Author")
    _git(repo, "config", "user.email", "test@example.com")

    _write(repo, "a.py", "def f() -> int:\n    return 0\n")
    c_early = _commit(repo, "feat: add a", "2026-10-01T10:00:00Z")

    cochange_shas: list[str] = []
    for idx in (1, 2, 3):
        _write(repo, "a.py", f"def f() -> int:\n    return {idx}\n")
        _write(repo, "b.py", f"def g() -> int:\n    return {idx}\n")
        cochange_shas.append(_commit(repo, f"feat: pair {idx}", f"2026-10-0{idx + 1}T10:00:00Z"))

    _write(repo, "a.py", "def f() -> int:\n    return 99\n")
    c_late = _commit(repo, "feat: edit a alone", "2026-10-05T10:00:00Z")

    result = extract_repo_commits(repo, "sample-bucket")
    assert [c["commit_sha"] for c in result["commits"]] == [
        c_late,
        cochange_shas[2],
        cochange_shas[1],
        cochange_shas[0],
        c_early,
    ]
    by_sha = {c["commit_sha"]: c for c in result["commits"]}
    assert by_sha[c_early]["forgotten_siblings"] == []
    assert by_sha[c_late]["forgotten_siblings"] == [
        {
            "file_path": "a.py",
            "omitted_sibling": "b.py",
            "confidence": 0.75,
            "support": 3,
        }
    ]
    assert result["cochange_edges"] == 2


@pytest.mark.boundary
def test_extract_reports_assertion_removal_in_unittest_testcase(tmp_path: Path) -> None:
    repo = tmp_path / "unittest-repo"
    repo.mkdir()
    _git(repo, "init", "-q")
    _git(repo, "config", "user.name", "Test Author")
    _git(repo, "config", "user.email", "test@example.com")
    header = "import unittest\n\n\nclass WidgetTests(unittest.TestCase):\n    def test_one(self):\n"
    _write(repo, "tests/test_widget.py", header + "        self.assertEqual(1, 1)\n")
    _commit(repo, "test: add widget test", "2026-10-01T10:00:00Z")
    _write(repo, "tests/test_widget.py", header + "        pass\n")
    weakened = _commit(repo, "test: weaken widget test", "2026-10-02T10:00:00Z")

    result = extract_repo_commits(repo, "sample-bucket")
    delta = next(t for t in result["test_deltas"] if t["commit_sha"] == weakened)
    assert (delta["delta_assertion_count"], delta["delta_zero_assertion_tests"]) == (-1, 1)


@pytest.mark.boundary
def test_extract_repo_commits_ignores_user_diff_config(tmp_path: Path) -> None:
    repo = tmp_path / "diff-config-repo"
    repo.mkdir()
    _git(repo, "init", "-q")
    _git(repo, "config", "user.name", "Test Author")
    _git(repo, "config", "user.email", "test@example.com")
    fail_diff = tmp_path / "fail_diff.sh"
    fail_diff.write_text("#!/bin/sh\nexit 1\n", encoding="utf-8")
    fail_diff.chmod(0o755)
    _git(repo, "config", "diff.noprefix", "true")
    _git(repo, "config", "diff.mnemonicPrefix", "true")
    _git(repo, "config", "diff.external", str(fail_diff))

    _write(
        repo,
        "src/app.py",
        "def calc(x: int) -> int:\n    # TODO: handle negatives\n    return x + 1\n",
    )
    c1 = _commit(repo, "feat: add calc", "2026-10-01T10:00:00Z")

    _write(
        repo,
        "src/app.py",
        "def calc(x: int) -> int:\n"
        "    # Guard against negative values\n"
        "    if x < 0:\n"
        "        return 0  # type: ignore\n"
        "    return x + 1\n",
    )
    c2 = _commit(repo, "fix: guard negative calc input", "2026-10-02T10:00:00Z")

    result = extract_repo_commits(repo, "diff-config-bucket")
    by_sha = {c["commit_sha"]: c for c in result["commits"]}

    assert by_sha[c1]["lines_added"] == 3
    assert by_sha[c1]["lines_removed"] == 0
    assert by_sha[c1]["file_churn"] == {"src/app.py": 3}
    assert by_sha[c1]["comments_added"]["todo_fixme_hack"] == 1

    assert by_sha[c2]["lines_added"] == 3
    assert by_sha[c2]["lines_removed"] == 1
    assert by_sha[c2]["file_churn"] == {"src/app.py": 4}
    assert by_sha[c2]["comments_added"]["doc_or_explanatory"] == 1
    assert by_sha[c2]["comments_added"]["suppression_bypass"] == 1
    assert by_sha[c2]["comments_removed"]["todo_fixme_hack"] == 1


_CURSOR = re.compile(r"\) > \(((?:'(?:[^'\\]|\\.)*'(?:, )?)+)\)")


def _page(rows: Sequence[Mapping[str, Any]], keys: Sequence[str], sql: str) -> str:
    match = _CURSOR.search(sql)
    after = tuple(re.findall(r"'((?:[^'\\]|\\.)*)'", match.group(1))) if match else ()
    ordered = sorted(rows, key=lambda row: tuple(str(row[key]) for key in keys))
    remaining = [row for row in ordered if tuple(str(row[k]) for k in keys) > after]
    return "\n".join(json.dumps(row) for row in remaining[: extract._EXTRACT_PAGE_ROWS])


def test_fetch_extract_clickhouse_pages_past_row_cap() -> None:
    count = extract._EXTRACT_PAGE_ROWS + 3
    base = datetime(2026, 11, 1, tzinfo=UTC)

    def at(idx: int, fmt: str) -> str:
        return (base + timedelta(seconds=count - idx)).strftime(fmt)

    sessions = [f"s-{idx:05d}" for idx in range(count)]
    windows = [
        {
            "session_id": sessions[idx],
            "start_ts": at(idx, "%Y-%m-%dT%H:%M:%SZ"),
            "end_ts": at(idx, "%Y-%m-%dT%H:%M:%SZ"),
            "edited_files": [f"src/f{idx}.py"],
        }
        for idx in range(count)
    ]
    failures = [
        {
            "session_id": sessions[idx],
            "cursor_ts": at(idx, "%Y-%m-%d %H:%M:%S.000000000"),
            "call_id": f"c-{idx:05d}",
            "ts": at(idx, "%Y-%m-%dT%H:%M:%SZ"),
            "file_path": f"src/f{idx}.py",
            "action_kind": "verify",
            "error_category": "test_or_lint",
            "outcome": "failed",
        }
        for idx in range(count)
    ]
    tasks = [
        {
            "session_id": sessions[idx],
            "task_id": f"t-{idx:05d}",
            "harness": "claude-code",
            "cursor_ts": at(idx, "%Y-%m-%d %H:%M:%S.000000"),
            "start_ts": at(idx, "%Y-%m-%dT%H:%M:%SZ"),
            "end_ts": at(idx, "%Y-%m-%dT%H:%M:%SZ"),
            "corrected_next": 1,
        }
        for idx in range(count)
    ]

    def fake_run(sql: str) -> str:
        if "task_diagnostics_snapshot" in sql:
            return _page(tasks, extract._TASK_CURSOR_KEYS, sql)
        if "outcome != 'succeeded'" in sql:
            return _page(failures, extract._FAILURE_CURSOR_KEYS, sql)
        return _page(windows, extract._WINDOW_CURSOR_KEYS, sql)

    win_rows, events, task_rows, enriched, caveats = extract._fetch_extract_clickhouse(
        fake_run, "acme", None, None, "introspection"
    )

    assert enriched is True
    assert caveats == []
    assert [row["session_id"] for row in win_rows] == sessions[::-1]
    assert len(task_rows) == count
    failures_seen = {ev["session_id"] for ev in events if ev["event_kind"] == "verify_failure"}
    corrections_seen = {ev["session_id"] for ev in events if ev["event_kind"] == "user_correction"}
    assert failures_seen == corrections_seen == set(sessions)


@pytest.mark.boundary
def test_rule_mechanizable_candidates_reads_baseline_commit_not_working_tree(
    tmp_path: Path,
) -> None:
    repo = tmp_path / "git-repo"
    repo.mkdir()
    _git(repo, "init", "-q")
    _git(repo, "config", "user.name", "Test Author")
    _git(repo, "config", "user.email", "test@example.com")

    _write(repo, "AGENTS.md", "- Always use uv run instead of pip for all Python scripts.\n")
    commit1 = _commit(repo, "baseline governance", "2026-10-01T10:00:00Z")

    _write(
        repo,
        "AGENTS.md",
        "- Always use uv run instead of pip for all Python scripts.\n"
        "- Future committed rule that must not leak into earlier baseline.\n",
    )
    _write(repo, "CLAUDE.md", "- Future CLAUDE.md rule added after the baseline commit.\n")
    _commit(repo, "future governance", "2026-10-02T10:00:00Z")

    _write(repo, "AGENTS.md", "- Uncommitted working tree rule that must never leak.\n")

    at_commit1 = extract_jev._rule_mechanizable_candidates(
        repo,
        {
            "latest_baseline": {
                "commit_sha": commit1,
                "governance_files": {"AGENTS.md": 60},
            }
        },
    )
    assert [r["rule_text"] for r in at_commit1] == [
        "Always use uv run instead of pip for all Python scripts."
    ]
    assert extract_jev._rule_mechanizable_candidates(repo, {"latest_baseline": None}) == []
