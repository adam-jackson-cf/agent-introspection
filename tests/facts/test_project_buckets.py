from __future__ import annotations

import json
import os
import re
import subprocess
import uuid
from datetime import UTC, datetime, timedelta
from typing import Any

import pytest

from agent_introspection.facts import project_buckets, store as facts
from tests.support.repo_paths import REPO_ROOT

_CONTAINER_SETTING = "AGENT_INTROSPECTION_TEST_CLICKHOUSE"


def _clickhouse_container() -> str:
    container = os.environ.get(_CONTAINER_SETTING, "")
    if not container:
        pytest.fail(
            f"{_CONTAINER_SETTING} names no ClickHouse container; run bash checks/run.sh install"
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


def _json_rows(run: facts.SqlRunner, sql: str) -> list[dict[str, Any]]:
    out = run(f"{sql} FORMAT JSONEachRow").strip()
    return [json.loads(line) for line in out.splitlines() if line]


PATH_PARITY_CASES: tuple[tuple[str, tuple[str, str] | None], ...] = (
    # Ignored / system paths
    ("", None),
    (".", None),
    ("/", None),
    ("/dev/null", None),
    ("~", None),
    ("~/", None),
    ("/Users/alice", None),
    ("/home/bob/", None),
    ("/root", None),
    ("~/Projects", None),
    ("~/Projects/work/", None),
    ("~/Projects/tools", None),
    ("~/Projects/inflight", None),
    ("~/Projects/personal", None),
    ("~/Projects/complete", None),
    ("/usr/local/bin", None),
    ("/opt/homebrew/bin", None),
    ("/Applications/Docker.app", None),
    ("/System/Library", None),
    ("/etc/hosts", None),
    ("/Library/Preferences", None),
    # code_repo (projects, worktrees, subdirs, aliases, prefix aliases, NUC pr-lander)
    ("~/Projects/work/agent-introspection", ("agent-introspection", "code_repo")),
    (
        "/Users/alice/Projects/work/agent-introspection/dashboard/src",
        ("agent-introspection", "code_repo"),
    ),
    (
        "~/Projects/work/agent-introspection-worktrees/w1-views",
        ("agent-introspection", "code_repo"),
    ),
    ("~/Projects/work/signoz-introspection", ("agent-introspection", "code_repo")),
    ("~/Projects/work/dashboard-metric-proof", ("agent-introspection", "code_repo")),
    ("~/Projects/personal/finance-planner", ("financial-planner", "code_repo")),
    ("~/Projects/work/raidar-reboot-impl", ("raidar", "code_repo")),
    ("~/Projects/work/raidar-worktrees/feat-a", ("raidar", "code_repo")),
    ("~/Projects/work/enaible-analyzers-wt/fix", ("enaible-analyzers", "code_repo")),
    ("~/Projects/work/scb-problems", ("slop-code-bench", "code_repo")),
    ("~/Projects/personal/game-system_v2/src", ("game-system", "code_repo")),
    ("~/Projects/work/x1-experiment", ("scout", "code_repo")),
    ("~/Projects/work/x11-bench", ("scout", "code_repo")),
    ("~/Projects/work/x1-wt/branch", ("scout", "code_repo")),
    ("~/Projects/work/x11-worktrees/run", ("scout", "code_repo")),
    ("~/Projects/personal/finance-planner-wt/feat", ("financial-planner", "code_repo")),
    ("~/Projects/work/demo-app-worktrees/feature-1", ("demo-app", "code_repo")),
    ("~/Projects/tools/custom-tool-wt", ("custom-tool", "code_repo")),
    ("/home/nuc/.local/state/pr-lander/repos/org__raidar/main", ("raidar", "code_repo")),
    ("~/.local/state/pr-lander/worktrees/org/pr-lander/branch-1", ("pr-lander", "code_repo")),
    ("~/worktrees/raidar/wt-1", ("raidar", "code_repo")),
    ("~/orca/workspaces/scout-main/pkg", ("scout", "code_repo")),
    ("~/.codex/worktrees/ab12/agent-rails/src", ("agent-rails", "code_repo")),
    ("/tmp/gs-gate-123", ("game-system", "code_repo")),
    ("/tmp/paperclip-run-1", ("paperclip", "code_repo")),
    ("/Volumes/UGreen-External/Paperclip/repo", ("paperclip", "code_repo")),
    ("orchestrator", ("raidar", "code_repo")),
    # config_tooling
    ("~/.omp", ("oh-my-pi-config", "config_tooling")),
    ("~/.omp/agent/skills", ("oh-my-pi-config", "config_tooling")),
    ("~/.omp-dev/extensions", ("oh-my-pi-config", "config_tooling")),
    ("~/.agents/skills/test-guidance", ("dot-agents", "config_tooling")),
    ("~/.claude/settings.json", ("dot-claude", "config_tooling")),
    ("~/orca/workspaces/.agents/skills", ("dot-agents", "config_tooling")),
    ("~/Projects/work/skills-worktrees/w2", ("skills", "config_tooling")),
    ("~/Projects/tools/oh-mi-pi-config", ("oh-my-pi-config", "config_tooling")),
    # docs_planning
    ("~/Planning/roadmap.md", ("docs:planning", "docs_planning")),
    ("~/Projects/inflight/code-research/notes", ("code-research", "docs_planning")),
    ("~/Projects/tools/project-planning", ("project-planning", "docs_planning")),
    ("~/Projects/work/tech-recruitment-framework", ("tech-recruitment-framework", "docs_planning")),
    ("~/Projects/personal/resume-worktrees/v2", ("resume", "docs_planning")),
    # eval_sandbox
    ("~/Projects/scratch/bench1/run", ("eval:scratch-bench1", "eval_sandbox")),
    ("~/worktrees/eval/scout-bench", ("eval:scout", "eval_sandbox")),
    ("/tmp/tg-stage-1/repo", ("eval:test-guidance", "eval_sandbox")),
    ("/private/tmp/srp-e2e/work", ("eval:setup-repo-proofs", "eval_sandbox")),
    ("/tmp/scout-evidence/run", ("eval:scout-benchmarks", "eval_sandbox")),
    ("/tmp/enaible-sandbox-1", ("eval:enaible-sandboxes", "eval_sandbox")),
    ("/tmp/agent-rails-test-1", ("eval:agent-rails-sandboxes", "eval_sandbox")),
    # automated_bot
    ("~/.orca/bots/research-radar/run", ("bot:research-radar", "automated_bot")),
    ("~/agent-workspaces/paperclip/task-1", ("bot:paperclip-agents", "automated_bot")),
    ("~/.codex/automations/daily", ("bot:codex-automations", "automated_bot")),
    # system_memory
    ("~/.codex/memories/v2", ("system:codex-memories", "system_memory")),
    (
        "/Users/alice/.config/codex-accounts/acct1/memories/note.md",
        ("system:codex-memories", "system_memory"),
    ),
    # personal_chat
    ("~/Documents/Codex/chat-1", ("personal:codex-chats", "personal_chat")),
    ("~/Documents/MacMaintenance/brew.sh", ("personal:mac-maintenance", "personal_chat")),
    # scratch_tmp & claude slug map
    ("/tmp", ("scratch:tmp", "scratch_tmp")),
    ("/private/tmp/random-run", ("scratch:tmp", "scratch_tmp")),
    ("/private/var/folders/ab/cd/T/pytest", ("scratch:tmp", "scratch_tmp")),
    ("~/jev-test-run", ("scratch:tmp", "scratch_tmp")),
    ("~/.gemini/antigravity-cli/brain/123", ("scratch:antigravity-brain", "scratch_tmp")),
    ("/tmp/claude-501/-Users-alice-Projects-work-raidar/scratch", ("raidar", "code_repo")),
    ("/tmp/claude-501/-Users-alice--omp/scratch", ("oh-my-pi-config", "config_tooling")),
    ("/tmp/claude-501/-Users-alice-Projects-work-skills/a", ("skills", "config_tooling")),
    ("/tmp/claude-501/-Users-alice-misc/scratch", ("scratch:claude-scratchpad", "scratch_tmp")),
)

REPO_KEY_FALLBACK_CASES: tuple[tuple[str, tuple[str, str] | None], ...] = (
    ("", None),
    (".", None),
    ("repo", None),
    ("workspace", None),
    ("tmp", None),
    (".omp", ("oh-my-pi-config", "config_tooling")),
    (".agents", ("dot-agents", "config_tooling")),
    (".claude", ("dot-claude", "config_tooling")),
    ("memories", ("system:codex-memories", "system_memory")),
    ("memories_v2", ("system:codex-memories", "system_memory")),
    ("dashboard", ("agent-introspection", "code_repo")),
    ("orchestrator", ("raidar", "code_repo")),
    ("review-surface", ("raidar", "code_repo")),
    ("check-tiers", ("oh-my-pi-config", "config_tooling")),
    ("analyzer_skills", ("enaible-analyzers", "code_repo")),
    ("ai-engineer-stage1-visuals", ("docs:planning", "docs_planning")),
    ("build-all-hands-q4", ("docs:planning", "docs_planning")),
    ("raidar-audit", ("raidar", "code_repo")),
    ("custom-service", ("custom-service", "code_repo")),
)


@pytest.mark.parametrize(("raw", "expected"), PATH_PARITY_CASES)
def test_normalize_path_covers_all_canonical_rules(
    raw: str, expected: tuple[str, str] | None
) -> None:
    assert project_buckets.normalize_path(raw) == expected
    if expected is not None:
        bucket, cls = expected
        assert cls in project_buckets.BUCKET_CLASSES
        assert project_buckets.bucket_class_for(bucket) == cls


@pytest.mark.parametrize(("repo_key", "expected"), REPO_KEY_FALLBACK_CASES)
def test_normalize_repo_key_fallback(repo_key: str, expected: tuple[str, str] | None) -> None:
    assert project_buckets.normalize_repo_key_fallback(repo_key) == expected
    if expected is not None:
        bucket, cls = expected
        assert cls in project_buckets.BUCKET_CLASSES
        assert project_buckets.bucket_class_for(bucket) == cls


def test_all_nine_bucket_classes_are_represented_and_unattributed_is_default() -> None:
    observed_classes = {cls for _, res in PATH_PARITY_CASES if res is not None for _, cls in (res,)}
    observed_classes.add(project_buckets.bucket_class_for(""))
    observed_classes.add(project_buckets.bucket_class_for("unattributed"))
    assert observed_classes == set(project_buckets.BUCKET_CLASSES)
    assert len(project_buckets.BUCKET_CLASSES) == 9


def test_activity_categories_and_expand_bucket_class_filter() -> None:
    assert project_buckets.ACTIVITY_CATEGORIES == {
        "code_generation": ("code_repo", "config_tooling"),
        "prose_generation": ("docs_planning", "personal_chat", "system_memory"),
        "sandbox_automation": ("eval_sandbox", "scratch_tmp", "automated_bot"),
    }
    covered = {cls for classes in project_buckets.ACTIVITY_CATEGORIES.values() for cls in classes}
    assert covered == set(project_buckets.BUCKET_CLASSES) - {"unattributed"}

    assert project_buckets.activity_category_for("code_repo") == "code_generation"
    assert project_buckets.activity_category_for("config_tooling") == "code_generation"
    assert project_buckets.activity_category_for("docs_planning") == "prose_generation"
    assert project_buckets.activity_category_for("personal_chat") == "prose_generation"
    assert project_buckets.activity_category_for("system_memory") == "prose_generation"
    assert project_buckets.activity_category_for("eval_sandbox") == "sandbox_automation"
    assert project_buckets.activity_category_for("scratch_tmp") == "sandbox_automation"
    assert project_buckets.activity_category_for("automated_bot") == "sandbox_automation"
    assert project_buckets.activity_category_for("unattributed") == "unattributed"

    assert project_buckets.expand_bucket_class_filter("") == ()
    assert project_buckets.expand_bucket_class_filter("code_generation") == (
        "code_repo",
        "config_tooling",
    )
    assert project_buckets.expand_bucket_class_filter(
        "code_generation", include_unattributed=True
    ) == ("code_repo", "config_tooling", "unattributed")
    assert project_buckets.expand_bucket_class_filter("prose_generation") == (
        "docs_planning",
        "personal_chat",
        "system_memory",
    )
    assert project_buckets.expand_bucket_class_filter("sandbox_automation") == (
        "eval_sandbox",
        "scratch_tmp",
        "automated_bot",
    )
    all_attributed = project_buckets.expand_bucket_class_filter("all")
    assert "unattributed" not in all_attributed
    assert len(all_attributed) == 8
    all_with_unattr = project_buckets.expand_bucket_class_filter("all", include_unattributed=True)
    assert all_with_unattr == project_buckets.BUCKET_CLASSES
    assert project_buckets.expand_bucket_class_filter("code_repo") == ("code_repo",)
    assert project_buckets.expand_bucket_class_filter("code_repo", include_unattributed=True) == (
        "code_repo",
        "unattributed",
    )
    assert project_buckets.expand_bucket_class_filter("unattributed") == ("unattributed",)
    assert project_buckets.expand_bucket_class_filter(
        "unattributed", include_unattributed=True
    ) == ("unattributed",)
    with pytest.raises(ValueError, match="unknown bucket_class"):
        project_buckets.expand_bucket_class_filter("bogus_category")


def test_canonical_constants_and_sql_parts_have_no_dead_keys() -> None:
    assert project_buckets.NON_INTERACTIVE_BUCKET_CLASSES == (
        "eval_sandbox",
        "automated_bot",
        "scratch_tmp",
        "personal_chat",
        "system_memory",
        "unattributed",
    )
    assert project_buckets.ENV_FAILURE_CATEGORIES == (
        "env_missing",
        "permission_sandbox",
        "path_not_found",
        "timeout_oom",
    )
    parts = project_buckets.sql_parts()
    assert "pb_cwd_path" not in parts
    assert "pb_bucket_class_task" not in parts
    assert parts["pb_non_interactive_bucket_classes"] == (
        "'eval_sandbox', 'automated_bot', 'scratch_tmp', "
        "'personal_chat', 'system_memory', 'unattributed'"
    )
    assert parts["pb_env_failure_categories"] == (
        "'env_missing', 'permission_sandbox', 'path_not_found', 'timeout_oom'"
    )
    for prefix, cls in project_buckets._BUCKET_PREFIX_CLASSES:
        assert f"startsWith(pb_b, '{prefix}'), '{cls}'" in parts["pb_bucket_class_diag"]


def test_p5_privacy_no_personal_usernames_or_hardcoded_home_paths() -> None:
    source = (REPO_ROOT / "src" / "agent_introspection" / "facts" / "project_buckets.py").read_text(
        encoding="utf-8"
    )
    rendered_views = "\n".join(facts.render_view_sql(name) for name in facts.VIEW_FILES)
    for blob in (source, rendered_views):
        assert not re.search(r"/(?:Users|home)/(?!\[)([A-Za-z0-9._-]+)", blob), (
            "must never hardcode personal usernames or home directories"
        )
    assert "(?:/private)?/(?:Users|home)/[^/]+" in source


@pytest.mark.boundary
@pytest.mark.deferred
def test_clickhouse_project_bucket_sql_matches_python_exactly() -> None:
    run = _docker_clickhouse_runner(_clickhouse_container())

    path_expr = project_buckets.path_bucket_sql("raw_path")
    cls_expr = project_buckets.bucket_class_sql("bucket")
    values_sql = ", ".join(
        f"({idx}, {facts.sql_string(raw)})" for idx, (raw, _) in enumerate(PATH_PARITY_CASES)
    )
    rows = _json_rows(
        run,
        f"SELECT idx, bucket, {cls_expr} AS bucket_class FROM ("
        f"SELECT idx, {path_expr} AS bucket FROM ("
        f"SELECT arrayJoin([{values_sql}]) AS pair, pair.1 AS idx, pair.2 AS raw_path"
        ")) ORDER BY idx",
    )
    assert len(rows) == len(PATH_PARITY_CASES)
    for row, (raw, expected) in zip(rows, PATH_PARITY_CASES, strict=True):
        if expected is None:
            assert (row["bucket"], row["bucket_class"]) == ("", "unattributed"), raw
        else:
            assert (row["bucket"], row["bucket_class"]) == expected, raw

    rk_expr = project_buckets.repo_key_fallback_sql("rk")
    rk_values_sql = ", ".join(
        f"({idx}, {facts.sql_string(rk)})" for idx, (rk, _) in enumerate(REPO_KEY_FALLBACK_CASES)
    )
    rk_rows = _json_rows(
        run,
        f"SELECT idx, bucket, {cls_expr} AS bucket_class FROM ("
        f"SELECT idx, {rk_expr} AS bucket FROM ("
        f"SELECT arrayJoin([{rk_values_sql}]) AS pair, pair.1 AS idx, pair.2 AS rk"
        ")) ORDER BY idx",
    )
    assert len(rk_rows) == len(REPO_KEY_FALLBACK_CASES)
    for row, (rk, expected) in zip(rk_rows, REPO_KEY_FALLBACK_CASES, strict=True):
        if expected is None:
            assert (row["bucket"], row["bucket_class"]) == ("", "unattributed"), rk
        else:
            assert (row["bucket"], row["bucket_class"]) == expected, rk


@pytest.mark.boundary
@pytest.mark.deferred
def test_clickhouse_session_buckets_five_sources_and_non_scratch_precedence() -> None:
    run = _docker_clickhouse_runner(_clickhouse_container())
    db = f"pb_test_{uuid.uuid4().hex[:8]}"
    stub_sql = (REPO_ROOT / "tests" / "sandbox" / "signoz-stub.sql").read_text(encoding="utf-8")
    for statement in facts.split_statements(stub_sql):
        run(statement)
    try:
        for statement in facts.verify_statements(None, db):
            run(statement)

        now = datetime.now(UTC).replace(microsecond=0)
        ts_lit = f"toDateTime64('{now.strftime('%Y-%m-%d %H:%M:%S')}', 9, 'UTC')"
        ts6_lit = f"toDateTime64('{now.strftime('%Y-%m-%d %H:%M:%S')}', 6, 'UTC')"
        later_str = (now + timedelta(seconds=5)).strftime("%Y-%m-%d %H:%M:%S")
        later_lit = f"toDateTime64('{later_str}', 9, 'UTC')"

        # 1. Codex spans bridge: trace_id joins thread.id (zero tools!) to cwd span
        # 2. Shared trace_id propagation: root session has hook workdir, subagent shares trace_id
        # 3. Non-scratch_tmp precedence: session has 10x /tmp logs and 1x raidar hook
        run(
            f"INSERT INTO {db}.spans "
            "(harness, ts, trace_id, span_id, parent_span_id, name, duration_ns, "
            "has_error, status_code, status_message, "
            "attrs_string, attrs_number, attrs_bool) VALUES "
            # Codex zero-tool session_task.turn with thread.id; sibling span has cwd
            f"('codex_exec', {ts_lit}, 'tr-codex-bridge', 'sp-c1', '', 'session_task.turn', "
            "1000000000, false, 'OK', '', "
            "{'thread.id': 'sess-codex-zero', 'turn.id': 'turn-c1', 'model': 'gpt-5.4'}, {}, {}), "
            f"('codex_exec', {later_lit}, 'tr-codex-bridge', 'sp-c2', 'sp-c1', "
            "'session_task.run', 500000000, false, 'OK', '', "
            "{'cwd': '/home/runner/.local/state/pr-lander/repos/org__raidar/main'}, {}, {}), "
            # Shared trace_id propagation from root session to subagent session
            f"('oh-my-pi', {ts_lit}, 'tr-prop', 'sp-root', '', 'invoke_agent', 5000000000, "
            "false, 'OK', '', "
            "{'gen_ai.conversation.id': 'sess-omp-root', "
            "'gen_ai.request.model': 'claude-opus-4-6'}, {}, {}), "
            f"('oh-my-pi', {later_lit}, 'tr-prop', 'sp-sub', 'sp-root', "
            "'invoke_agent worker', 2000000000, "
            "false, 'OK', '', {'gen_ai.conversation.id': 'sess-omp-sub'}, {}, {})"
        )

        # Logs: x.workdir / cwd for sess-log-only AND heavy /tmp noise for sess-mixed-scratch
        scratch_logs = ", ".join(
            f"('claude-code', {ts_lit}, 'log-tmp-{i}', 'tr-mix', '', 'tool_result', 'INFO', "
            "{'session.id': 'sess-mixed-scratch', 'cwd': '/tmp/smoke-run'}, {}, {})"
            for i in range(10)
        )
        run(
            f"INSERT INTO {db}.logs "
            "(harness, ts, log_id, trace_id, span_id, event_name, severity, "
            "attrs_string, attrs_number, attrs_bool) VALUES "
            f"('codex-app-server', {ts_lit}, 'log-wd-1', 'tr-log', '', "
            "'codex.tool_result', 'INFO', "
            "{'conversation.id': 'sess-log-only', "
            "'x.workdir': '~/Projects/work/enaible-analyzers-wt/b1'}, {}, {}), "
            f"{scratch_logs}"
        )

        # Hooks: workdir for sess-omp-root (propagates to sub) + non-scratch for sess-mixed-scratch
        run(
            f"INSERT INTO {db}.hook_events "
            "(event_id, producer, session_id, event_type, occurred_at, "
            "attrs_string, attrs_number, host) VALUES "
            f"('hk-1', 'omp', 'sess-omp-root', 'tool_call', {ts6_lit}, "
            "{'workdir': '~/Projects/work/skills-worktrees/w1'}, {}, 'h1'), "
            f"('hk-2', 'claude-code', 'sess-mixed-scratch', 'tool_call', {ts6_lit}, "
            "{'workdir': '~/Projects/work/agent-introspection'}, {}, 'h1')"
        )

        rows = {
            r["session_id"]: (r["project_bucket"], r["bucket_class"])
            for r in _json_rows(
                run, f"SELECT session_id, project_bucket, bucket_class FROM {db}.session_buckets"
            )
        }
        assert rows["sess-codex-zero"] == ("raidar", "code_repo")
        assert rows["sess-log-only"] == ("enaible-analyzers", "code_repo")
        assert rows["sess-omp-root"] == ("skills", "config_tooling")
        assert rows["sess-omp-sub"] == ("skills", "config_tooling")
        assert rows["sess-mixed-scratch"] == ("agent-introspection", "code_repo")
    finally:
        run(f"DROP DATABASE IF EXISTS {db} SYNC")
