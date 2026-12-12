from __future__ import annotations

import json
import os
import subprocess
from datetime import datetime
from pathlib import Path

import pytest

from agent_introspection.diagnosis import _sql, scope


def _sanitized_git_env(commit_date: str) -> dict[str, str]:
    env = {key: value for key, value in os.environ.items() if not key.startswith("GIT_")}
    env.update({
        "GIT_AUTHOR_NAME": "Synthetic Tester",
        "GIT_AUTHOR_EMAIL": "tester@example.invalid",
        "GIT_COMMITTER_NAME": "Synthetic Tester",
        "GIT_COMMITTER_EMAIL": "tester@example.invalid",
        "GIT_AUTHOR_DATE": commit_date,
        "GIT_COMMITTER_DATE": commit_date,
        "GIT_CONFIG_GLOBAL": "/dev/null",
        "GIT_CONFIG_NOSYSTEM": "1",
    })
    return env


def _git(repo: Path, args: list[str], commit_date: str = "2026-10-01T10:00:00Z") -> str:
    result = subprocess.run(
        ["git", "-C", str(repo), *args],
        capture_output=True,
        text=True,
        check=True,
        env=_sanitized_git_env(commit_date),
    )
    return result.stdout.strip()


def test_load_project_overrides_none_and_missing(tmp_path: Path) -> None:
    assert scope.load_project_overrides(None) == {}
    assert scope.load_project_overrides(tmp_path / "missing.toml") == {}


def test_load_project_overrides_projects_table(tmp_path: Path) -> None:
    config = tmp_path / "projects.toml"
    config.write_text(
        '[projects."sample-app"]\n'
        'local_path = "/synthetic/repos/sample-app"\n'
        'bucket_class = "code_repo"\n'
        'tier = "A"\n'
        "\n"
        '[projects."legacy-proto"]\n'
        'tier = "excluded"\n'
        'excluded_reason = "archived prototype"\n',
        encoding="utf-8",
    )
    overrides = scope.load_project_overrides(config)
    assert set(overrides) == {"sample-app", "legacy-proto"}
    app = overrides["sample-app"]
    assert app == scope.ProjectOverride(
        bucket="sample-app",
        local_path="/synthetic/repos/sample-app",
        bucket_class="code_repo",
        tier="A",
        excluded_reason=None,
    )
    assert app.to_dict()["tier"] == "A"
    assert overrides["legacy-proto"].excluded_reason == "archived prototype"


def test_load_project_overrides_array_and_top_level_forms(tmp_path: Path) -> None:
    array_toml = tmp_path / "array.toml"
    array_toml.write_text(
        '[[project]]\nbucket = "docs-kit"\nbucket_class = "docs_planning"\ntier = "C"\n',
        encoding="utf-8",
    )
    parsed_array = scope.load_project_overrides(array_toml)
    assert parsed_array["docs-kit"].tier == "C"

    top_toml = tmp_path / "top.toml"
    top_toml.write_text('["cfg-kit"]\nbucket_class = "config_tooling"\ntier = "B"\n')
    parsed_top = scope.load_project_overrides(top_toml)
    assert parsed_top["cfg-kit"].bucket_class == "config_tooling"


@pytest.mark.parametrize(
    ("toml_body", "pattern"),
    [
        ('[projects."bad-class"]\nbucket_class = "not_a_class"\n', "unknown bucket_class"),
        ('[projects."bad-tier"]\ntier = "Z"\n', "unknown tier"),
        ('[projects."blank-path"]\nlocal_path = "   "\n', "non-empty string"),
        ('[projects]\nscalar = "oops"\n', "must be a table"),
        ('[[project]]\ntier = "A"\n', "bucket name must be non-empty"),
    ],
)
def test_load_project_overrides_validation_errors(
    tmp_path: Path, toml_body: str, pattern: str
) -> None:
    config = tmp_path / "bad.toml"
    config.write_text(toml_body, encoding="utf-8")
    with pytest.raises(ValueError, match=pattern):
        scope.load_project_overrides(config)


def test_discover_local_repo_override_direct_nested_and_synthetic(tmp_path: Path) -> None:
    override_dir = tmp_path / "custom" / "override-repo"
    (override_dir / ".git").mkdir(parents=True)

    root = tmp_path / "workspace"
    direct_no_git = root / "alpha"
    direct_no_git.mkdir(parents=True)
    nested_with_git = root / "work" / "alpha"
    (nested_with_git / ".git").mkdir(parents=True)

    worktree_repo = root / "beta"
    worktree_repo.mkdir(parents=True)
    (worktree_repo / ".git").write_text("gitdir: /synthetic/gitdir\n", encoding="utf-8")

    plain_dir = root / "gamma"
    plain_dir.mkdir(parents=True)

    overrides = {
        "alpha": scope.ProjectOverride(bucket="alpha", local_path=str(override_dir)),
        "ghost": scope.ProjectOverride(bucket="ghost", local_path=str(tmp_path / "nope")),
    }
    found, has_vcs = scope.discover_local_repo("alpha", [root], overrides)
    assert found == override_dir.resolve()
    assert has_vcs is True

    assert scope.discover_local_repo("ghost", [root], overrides) == (None, False)
    assert scope.discover_local_repo("eval:bench", [root], {}) == (None, False)
    assert scope.discover_local_repo("unattributed", [root], {}) == (None, False)

    nested_found, nested_vcs = scope.discover_local_repo(
        "alpha", [tmp_path / "missing-root", root], {}
    )
    assert nested_found == nested_with_git.resolve()
    assert nested_vcs is True

    wt_found, wt_vcs = scope.discover_local_repo("beta", [root], {})
    assert wt_found == worktree_repo.resolve()
    assert wt_vcs is True

    plain_found, plain_vcs = scope.discover_local_repo("gamma", [root], {})
    assert plain_found == plain_dir.resolve()
    assert plain_vcs is False


@pytest.mark.parametrize(
    ("inputs", "expected"),
    [
        (("app", "code_repo", True, None), ("A", False)),
        (("app", "code_repo", False, None), ("A_telemetry_only", False)),
        (("cfg", "config_tooling", True, None), ("B", False)),
        (("docs", "docs_planning", False, None), ("C", False)),
        (("eval:run", "eval_sandbox", False, None), ("excluded", True)),
        (("bot:cron", "automated_bot", False, None), ("excluded", True)),
        (("scratch:tmp", "scratch_tmp", False, None), ("excluded", True)),
        (("personal:chat", "personal_chat", False, None), ("excluded", True)),
        (("system:mem", "system_memory", False, None), ("excluded", True)),
        (("unattributed", "unattributed", False, None), ("excluded", True)),
        (("app", "code_repo", True, scope.ProjectOverride(bucket="app", tier="B")), ("B", False)),
        (
            (
                "app",
                "code_repo",
                True,
                scope.ProjectOverride(bucket="app", tier="excluded", excluded_reason="retired"),
            ),
            ("excluded", True),
        ),
        (
            (
                "app",
                "code_repo",
                True,
                scope.ProjectOverride(bucket="app", excluded_reason="one-off spike"),
            ),
            ("excluded", True),
        ),
        (("docs:planning", "", False, None), ("C", False)),
    ],
)
def test_classify_tier_defaults_and_overrides(
    inputs: tuple[str, str, bool, scope.ProjectOverride | None],
    expected: tuple[str, bool],
) -> None:
    bucket, bucket_class, has_vcs, override = inputs
    expected_tier, expect_reason = expected
    tier, reason = scope.classify_tier(bucket, bucket_class, has_vcs, override)
    assert tier == expected_tier
    if expect_reason:
        assert reason is not None
        assert reason != ""
    else:
        assert reason is None


def test_parse_ls_tree_lines_and_build_baseline_snapshot() -> None:
    ls_tree_output = "\n".join([
        "100644 blob 1111111111111111111111111111111111111111     120\tAGENTS.md",
        "100644 blob 2222222222222222222222222222222222222222      80\tCLAUDE.md",
        "100644 blob 3333333333333333333333333333333333333333     250\t.agents/skills/t/SKILL.md",
        "100644 blob 4444444444444444444444444444444444444444      40\t.agentrails/config.toml",
        "100644 blob 5555555555555555555555555555555555555555     300\t.pre-commit-config.yaml",
        "100755 blob 6666666666666666666666666666666666666666     500\tchecks/run.sh",
        "100644 blob 7777777777777777777777777777777777777777     400\t.github/workflows/ci.yml",
        "100644 blob 8888888888888888888888888888888888888888     100\tpyproject.toml",
        "100644 blob 9999999999999999999999999999999999999999     200\tsrc/app.py",
        "100644 blob aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa     210\ttests/test_app.py",
        "100644 blob bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb     180\tweb/index.tsx",
        "100644 blob cccccccccccccccccccccccccccccccccccccccc     160\tweb/legacy.jsx",
        "100644 blob dddddddddddddddddddddddddddddddddddddddd     150\tcmd/main.go",
        "100644 blob eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee      90\tsql/schema.sql",
        "160000 commit ffffffffffffffffffffffffffffffffffffffff       -\tvendor/submod",
        "malformed-line-without-tab",
        "100644 blob 0000000000000000000000000000000000000000  notint\tbad.py",
    ])
    entries = scope.parse_ls_tree_lines(ls_tree_output)
    assert len(entries) == 14

    snapshot = scope.build_baseline_snapshot("demo", "abc123", "2026-10-01T00:00:00Z", entries)
    assert snapshot.languages == {
        "go": 1,
        "javascript": 1,
        "markdown": 3,
        "python": 2,
        "shell": 1,
        "sql": 1,
        "typescript": 1,
    }
    assert all(snapshot.gates[gate] for gate in scope.GATE_NAMES)
    assert snapshot.governance_files == {
        ".agentrails/config.toml": 40,
        ".agents/skills/t/SKILL.md": 250,
        "AGENTS.md": 120,
        "CLAUDE.md": 80,
    }
    assert snapshot.total_governance_bytes == 490
    roundtripped = json.loads(json.dumps(snapshot.to_dict()))
    assert roundtripped["total_governance_bytes"] == 490


def test_classify_changepoint_path_and_checkpoint_sampling() -> None:
    assert scope.classify_changepoint_path(".github/workflows/ci.yml") == ("ci",)
    assert scope.classify_changepoint_path("checks/install.sh") == ("gate_script", "pre_commit")
    assert scope.classify_changepoint_path("oxlint.config.ts") == ("linter_typecheck",)
    assert scope.classify_changepoint_path("tsconfig.json") == ("linter_typecheck",)
    assert scope.classify_changepoint_path("src/main.py") == ()
    assert scope.classify_changepoint_path("") == ()

    records = [
        scope._CommitRecord(f"sha{day}", f"2026-10-{day:02d}T12:00:00Z", f"day {day}", ())
        for day in range(1, 11)
    ]
    assert scope._sample_checkpoints(records, 0) == ()
    assert len(scope._sample_checkpoints(records, 1)) == 1
    assert scope._sample_checkpoints(records, 1)[0].commit_sha == "sha10"
    sampled = scope._sample_checkpoints(records, 4)
    assert len(sampled) == 4
    assert sampled[0].commit_sha == "sha1"
    assert sampled[-1].commit_sha == "sha10"


def test_query_bucket_inventory_sql_and_normalization() -> None:
    queries: list[str] = []

    def fake_run(sql: str) -> str:
        queries.append(sql)
        rows = [
            {
                "project_bucket": "beta",
                "bucket_class": "docs_planning",
                "tasks": "10",
                "source_edit_tasks": 0,
                "verify_calls": 1,
                "cost_usd": "12.34567",
                "harnesses": ["oh-my-pi", "claude-code"],
                "min_date": "2026-10-02",
                "max_date": "2026-10-10",
            },
            {
                "project_bucket": "",
                "bucket_class": "",
                "tasks": 5,
                "source_edit_tasks": 0,
                "verify_calls": 0,
                "cost_usd": 1.5,
                "harnesses": ["claude-code"],
                "min_date": "2026-10-01",
                "max_date": "2026-10-05",
            },
            {
                "project_bucket": "alpha",
                "bucket_class": "code_repo",
                "tasks": 42,
                "source_edit_tasks": 18,
                "verify_calls": 95,
                "cost_usd": 100.25,
                "harnesses": ["codex_exec", "claude-code"],
                "min_date": "2026-09-20",
                "max_date": "2026-10-15",
            },
        ]
        return "\n".join(json.dumps(row) for row in rows)

    result = scope.query_bucket_inventory(fake_run, days=30)
    assert "FROM introspection.task_diagnostics_snapshot" in queries[0]
    assert "INTERVAL 30 DAY" in queries[0]
    assert [row["project_bucket"] for row in result] == ["alpha", "beta", "unattributed"]
    assert result[0]["tasks"] == 42
    assert result[0]["harnesses"] == ["claude-code", "codex_exec"]
    assert result[1]["cost_usd"] == pytest.approx(12.3457)
    assert result[2]["bucket_class"] == "unattributed"

    with pytest.raises(ValueError, match="days must be >= 1"):
        scope.query_bucket_inventory(fake_run, days=0)
    with pytest.raises(ValueError, match="invalid database identifier"):
        scope.query_bucket_inventory(fake_run, database="bad;db")


def test_build_study_manifest_mocked_inventory_json_roundtrip(tmp_path: Path) -> None:
    overrides_file = tmp_path / "projects.toml"
    overrides_file.write_text(
        '[projects."custom-docs"]\nbucket_class = "docs_planning"\n',
        encoding="utf-8",
    )

    def fake_run(_sql: str) -> str:
        rows = [
            {
                "project_bucket": "eval:bench",
                "bucket_class": "eval_sandbox",
                "tasks": 50,
                "source_edit_tasks": 0,
                "verify_calls": 0,
                "cost_usd": 5.0,
                "harnesses": ["codex_exec"],
                "min_date": "2026-10-01",
                "max_date": "2026-10-04",
            },
            {
                "project_bucket": "custom-docs",
                "bucket_class": "code_repo",
                "tasks": 20,
                "source_edit_tasks": 0,
                "verify_calls": 1,
                "cost_usd": 8.0,
                "harnesses": ["claude-code"],
                "min_date": "2026-09-25",
                "max_date": "2026-10-08",
            },
            {
                "project_bucket": "remote-repo",
                "bucket_class": "code_repo",
                "tasks": 35,
                "source_edit_tasks": 12,
                "verify_calls": 40,
                "cost_usd": 50.0,
                "harnesses": ["oh-my-pi"],
                "min_date": "2026-09-15",
                "max_date": "2026-10-12",
            },
            {
                "project_bucket": "skills",
                "bucket_class": "config_tooling",
                "tasks": 15,
                "source_edit_tasks": 3,
                "verify_calls": 10,
                "cost_usd": 12.0,
                "harnesses": ["claude-code"],
                "min_date": "2026-10-01",
                "max_date": "2026-10-11",
            },
        ]
        return "\n".join(json.dumps(row) for row in rows)

    manifest = scope.build_study_manifest(
        fake_run,
        search_roots=[tmp_path],
        overrides_path=overrides_file,
    )
    assert manifest.manifest_version == scope.MANIFEST_VERSION
    assert manifest.primary_window == scope.PRIMARY_WINDOW
    assert manifest.sensitivity_window == scope.SENSITIVITY_WINDOW
    assert manifest.date_range == ("2026-09-15", "2026-10-12")
    parsed_generated = datetime.fromisoformat(manifest.generated_at)
    assert parsed_generated.tzinfo is not None

    tiers = [(b.project_bucket, b.tier, b.excluded_reason is not None) for b in manifest.buckets]
    assert tiers == [
        ("remote-repo", "A_telemetry_only", False),
        ("skills", "B", False),
        ("custom-docs", "C", False),
        ("eval:bench", "excluded", True),
    ]

    payload = json.loads(json.dumps(manifest.to_dict()))
    assert payload["manifest_version"] == 1
    assert payload["date_range"] == ["2026-09-15", "2026-10-12"]
    assert len(payload["buckets"]) == 4


def _create_three_commit_repo(tmp_path: Path) -> tuple[Path, tuple[str, str, str], dict[str, int]]:
    repo = tmp_path / "sample-service"
    repo.mkdir()
    _git(repo, ["init", "-b", "main"])

    agents_text = "# Repo instructions\nAlways run tests before stopping.\n"
    (repo / "AGENTS.md").write_text(agents_text, encoding="utf-8")
    (repo / "src").mkdir()
    (repo / "src" / "app.py").write_text("def add(a: int, b: int) -> int:\n    return a + b\n")
    _git(repo, ["add", "-A"])
    _git(repo, ["commit", "-m", "Add initial app and AGENTS.md"], "2026-10-01T10:00:00Z")
    sha1 = _git(repo, ["rev-parse", "HEAD"])

    ci_dir = repo / ".github" / "workflows"
    ci_dir.mkdir(parents=True)
    (ci_dir / "ci.yml").write_text("name: CI\non: [push]\n", encoding="utf-8")
    (repo / "tests").mkdir()
    (repo / "tests" / "test_app.py").write_text("def test_ok() -> None:\n    assert True\n")
    (repo / "src" / "ui.ts").write_text("export const version = 1;\n", encoding="utf-8")
    _git(repo, ["add", "-A"])
    _git(repo, ["commit", "-m", "Add CI workflow and unit tests"], "2026-10-05T12:00:00Z")
    sha2 = _git(repo, ["rev-parse", "HEAD"])

    (repo / ".pre-commit-config.yaml").write_text("repos: []\n", encoding="utf-8")
    skill_dir = repo / ".agents" / "skills" / "demo"
    skill_dir.mkdir(parents=True)
    skill_text = "---\nname: demo\n---\n# Demo\n"
    (skill_dir / "SKILL.md").write_text(skill_text, encoding="utf-8")
    _git(repo, ["add", "-A"])
    _git(repo, ["commit", "-m", "Add pre-commit hook and skill"], "2026-10-10T15:00:00Z")
    sha3 = _git(repo, ["rev-parse", "HEAD"])

    sizes = {
        "AGENTS.md": len(agents_text.encode("utf-8")),
        ".agents/skills/demo/SKILL.md": len(skill_text.encode("utf-8")),
    }
    return repo, (sha1, sha2, sha3), sizes


@pytest.mark.boundary
def test_ae18_baseline_and_timeline_real_git_repo(tmp_path: Path) -> None:
    repo, (sha1, sha2, sha3), sizes = _create_three_commit_repo(tmp_path)

    snap1 = scope.extract_ae18_baseline(repo, sha1, project_bucket="sample-service")
    assert snap1.commit_sha == sha1
    assert snap1.languages == {"markdown": 1, "python": 1}
    assert snap1.gates["agents_md"] is True
    assert snap1.gates["ci"] is False
    assert snap1.gates["tests"] is False
    assert snap1.gates["pre_commit"] is False
    assert snap1.governance_files == {"AGENTS.md": sizes["AGENTS.md"]}

    snap2 = scope.extract_ae18_baseline(repo, sha2, project_bucket="sample-service")
    assert snap2.languages == {"markdown": 1, "python": 2, "typescript": 1}
    assert snap2.gates["ci"] is True
    assert snap2.gates["tests"] is True
    assert snap2.gates["pre_commit"] is False

    head_snap = scope.extract_ae18_baseline(repo, "HEAD", project_bucket="sample-service")
    assert head_snap.commit_sha == sha3
    assert head_snap.gates["pre_commit"] is True
    assert head_snap.gates["skills"] is True
    assert head_snap.total_governance_bytes == sum(sizes.values())

    history, changepoints = scope.extract_ae18_timeline(repo, project_bucket="sample-service")
    assert [snap.commit_sha for snap in history] == [sha1, sha2, sha3]
    assert [snap.gates["ci"] for snap in history] == [False, True, True]
    assert [snap.gates["pre_commit"] for snap in history] == [False, False, True]
    assert [cp.categories for cp in changepoints] == [
        ("agents_md",),
        ("ci",),
        ("pre_commit", "skills"),
    ]
    assert [cp.paths for cp in changepoints] == [
        ("AGENTS.md",),
        (".github/workflows/ci.yml",),
        (".agents/skills/demo/SKILL.md", ".pre-commit-config.yaml"),
    ]

    filtered_history, filtered_cps = scope.extract_ae18_timeline(
        repo,
        since="2026-10-04T00:00:00Z",
        until="2026-10-06T00:00:00Z",
        project_bucket="sample-service",
    )
    assert [snap.commit_sha for snap in filtered_history] == [sha2]
    assert [cp.commit_sha for cp in filtered_cps] == [sha2]

    quiet_history, quiet_cps = scope.extract_ae18_timeline(
        repo,
        since="2026-10-06T00:00:00Z",
        until="2026-10-09T00:00:00Z",
        project_bucket="sample-service",
    )
    assert [snap.commit_sha for snap in quiet_history] == [sha2]
    assert quiet_history[0].gates["ci"] is True
    assert quiet_cps == ()


@pytest.mark.boundary
def test_build_study_manifest_real_git_repo(tmp_path: Path) -> None:
    _repo, (_sha1, _sha2, sha3), _sizes = _create_three_commit_repo(tmp_path)

    def fake_run(_sql: str) -> str:
        return json.dumps({
            "project_bucket": "sample-service",
            "bucket_class": "code_repo",
            "tasks": 12,
            "source_edit_tasks": 4,
            "verify_calls": 18,
            "cost_usd": 22.5,
            "harnesses": ["claude-code"],
            "min_date": "2026-10-01",
            "max_date": "2026-10-10",
        })

    manifest = scope.build_study_manifest(fake_run, search_roots=[tmp_path], include_history=True)
    assert len(manifest.buckets) == 1
    entry = manifest.buckets[0]
    assert entry.tier == "A"
    assert entry.has_vcs is True
    assert entry.latest_baseline is not None
    assert entry.latest_baseline.commit_sha == sha3
    assert len(entry.baseline_history) == 3
    assert len(entry.changepoints) == 3

    manifest_no_hist = scope.build_study_manifest(
        fake_run, search_roots=[tmp_path], include_history=False
    )
    entry_no_hist = manifest_no_hist.buckets[0]
    assert entry_no_hist.latest_baseline is not None
    assert entry_no_hist.latest_baseline.commit_sha == sha3
    assert entry_no_hist.baseline_history == ()
    assert entry_no_hist.changepoints == ()


@pytest.mark.boundary
def test_ae18_empty_git_repo_handled_gracefully(tmp_path: Path) -> None:
    empty_repo = tmp_path / "fresh-repo"
    empty_repo.mkdir()
    _git(empty_repo, ["init", "-b", "main"])

    history, changepoints = scope.extract_ae18_timeline(empty_repo, project_bucket="fresh-repo")
    assert history == ()
    assert changepoints == ()

    def fake_run(_sql: str) -> str:
        return json.dumps({
            "project_bucket": "fresh-repo",
            "bucket_class": "code_repo",
            "tasks": 1,
            "source_edit_tasks": 0,
            "verify_calls": 0,
            "cost_usd": 0.1,
            "harnesses": ["claude-code"],
            "min_date": "2026-10-01",
            "max_date": "2026-10-01",
        })

    for include_history in (True, False):
        manifest = scope.build_study_manifest(
            fake_run, search_roots=[tmp_path], include_history=include_history
        )
        assert manifest.buckets[0].tier == "A"
        assert manifest.buckets[0].latest_baseline is None


def test_excluded_class_reasons_align_with_non_interactive_bucket_classes() -> None:
    assert set(scope._EXCLUDED_CLASS_REASONS) == set(_sql.NON_INTERACTIVE_BUCKET_CLASSES)
