from __future__ import annotations

from pathlib import Path
from types import ModuleType

import pytest

from gates import git as git_layer
from gates.proof.settings import SettingsError, matches
from gates.structure import (
    import_rules,
    judge,
    path_rules,
    rename_rules,
    scope as structure_scope,
    settings as structure_settings,
    typescript_imports,
)

_SCENARIOS = Path(__file__).parent / "fixtures" / "proofs" / "structure"


@pytest.fixture(scope="module")
def checker() -> ModuleType:
    return judge


@pytest.fixture(scope="module")
def paths() -> ModuleType:
    return path_rules


@pytest.fixture(scope="module")
def settings_module() -> ModuleType:
    return structure_settings


@pytest.fixture(scope="module")
def git() -> ModuleType:
    return git_layer


def _scenario_root(name: str) -> Path:
    return _SCENARIOS / name / "base"


@pytest.mark.parametrize(
    ("name", "tokens"),
    [
        ("log_audit", ["log", "audit"]),
        ("HTTPServer", ["http", "server"]),
        ("parserV2.py", ["parser", "v2", "py"]),
        ("install-signoz", ["install", "signoz"]),
        ("__init__", ["init"]),
    ],
)
def test_name_tokens_split_on_separators_and_case(
    paths: ModuleType, name: str, tokens: list[str]
) -> None:
    assert paths.name_tokens(name) == tokens


@pytest.mark.parametrize(
    ("parent", "child", "repeats"),
    [
        ("audit", "log_audit", True),
        ("rail", "railways", False),
        ("audit-log", "log-audit", False),
        ("audit-log", "audit_log_tokens", True),
        ("signoz", "install-signoz", True),
    ],
)
def test_child_repeats_parent_matches_whole_ordered_tokens(
    paths: ModuleType, parent: str, child: str, repeats: bool
) -> None:
    assert paths.repeats_parent(parent, child) is repeats


@pytest.mark.parametrize(
    ("name", "corrected"),
    [("parser-v2", "parser"), ("v3_loader", "loader"), ("v2", None), ("sha256", None)],
)
def test_version_tokens_are_rejected_outside_standalone_folders(
    paths: ModuleType, name: str, corrected: str | None
) -> None:
    assert paths.unversioned(name) == corrected


@pytest.mark.parametrize(
    ("pattern", "path", "expected"),
    [
        ("scripts/*", "scripts/run-ci-quality-gates.sh", True),
        ("scripts/*", "scripts/sandbox/otlp_stub.py", False),
        ("assets/**", "assets/a/b.png", True),
        ("references/*.md", "references/deep/x.md", False),
    ],
)
def test_glob_star_stays_in_one_segment(pattern: str, path: str, expected: bool) -> None:
    assert matches(path, [pattern]) is expected


def _write_settings(tmp_path: Path, replace: tuple[str, str]) -> Path:
    text = (_scenario_root("compliant") / "proofs.toml").read_text(encoding="utf-8")
    assert replace[0] in text
    (tmp_path / "proofs.toml").write_text(text.replace(*replace), encoding="utf-8")
    return tmp_path


@pytest.mark.parametrize(
    ("replace", "message"),
    [
        (('source_root = "src"', 'source_root = "src"\nextra = 1'), "unknown keys"),
        (('money"]', 'money", "billing"]'), "in two tiers"),
        (('fixtures_dir = "tests/fixtures"', 'fixtures = "tests/fixtures"'), "fixtures_dir"),
        (('"scripts/*" = "kebab-case"', '"scripts/*" = "camel"'), "unknown casings"),
    ],
)
def test_settings_reject_unknown_or_ambiguous_values(
    settings_module: ModuleType, tmp_path: Path, replace: tuple[str, str], message: str
) -> None:
    root = _write_settings(tmp_path, replace)
    with pytest.raises(SettingsError, match=message):
        settings_module.load_settings(root)


def test_exception_covers_its_rule_check_and_path_only(settings_module: ModuleType) -> None:
    entry = settings_module.StructureException(
        rule="NAME.conventions", path="docs/billing", check="child-repeats-parent"
    )
    assert entry.covers("NAME.conventions", "docs/billing/billing-notes.md", "child-repeats-parent")
    assert not entry.covers("NAME.conventions", "docs/billing/billing-notes.md", "banned-word")
    assert not entry.covers("NAME.conventions", "docs/billings/x.md", "child-repeats-parent")
    assert not entry.covers("STRUCT.folder-placement", "docs/billing/billing-notes.md", "owner")


def test_settings_reject_unknown_exception_fields(
    settings_module: ModuleType, tmp_path: Path
) -> None:
    root = _write_settings(
        tmp_path,
        (
            "[layout]",
            '[[exception]]\nrule = "NAME.conventions"\npath = "scripts/check-*"\n'
            'reason = "r"\napproved_by = "owner"\nscope = "all"\n\n[layout]',
        ),
    )
    with pytest.raises(SettingsError, match="unknown keys: scope"):
        settings_module.load_settings(root)


def test_settings_reject_a_rename_residue_exception(
    settings_module: ModuleType, tmp_path: Path
) -> None:
    root = _write_settings(
        tmp_path,
        (
            "[layout]",
            '[[exception]]\nrule = "RENAME.residue"\npath = "docs/guide.md"\n'
            'reason = "r"\napproved_by = "owner"\nexpires = "2099-01-01"\n\n[layout]',
        ),
    )
    with pytest.raises(SettingsError, match=r"RENAME\.residue takes no exceptions"):
        settings_module.load_settings(root)


def test_retired_names_keep_unchanged_segments(git: ModuleType) -> None:
    rename = rename_rules
    change = git.Change(
        "R", path="scripts/gate/effort_gate.py", old_path="scripts/gate/gate_effort.py"
    )
    assert rename.retired_names(change) == [("gate_effort", "effort_gate")]


def test_a_renamed_nested_folder_is_flagged_only_under_its_old_path(
    git: ModuleType, tmp_path: Path
) -> None:
    (tmp_path / "docs").mkdir()
    (tmp_path / "docs/guide.md").write_text(
        "Run tools/kit/probe.py first.\nInstalls go to ~/.local/kit/tool.\n", encoding="utf-8"
    )
    scope = structure_scope.Scope(
        judged=("tools/probe.py",),
        base_entries=frozenset(),
        head_paths=("docs/guide.md", "tools/probe.py"),
        renames=(git.Change("R", path="tools/probe.py", old_path="tools/kit/probe.py"),),
    )
    findings = rename_rules.residue_findings(tmp_path, scope)
    assert sorted(f"{finding.path}:{finding.line}" for finding in findings) == ["docs/guide.md:1"]


def test_typescript_settings_map_module_paths_to_their_tiers(settings_module: ModuleType) -> None:
    settings = settings_module.load_settings(_SCENARIOS / "ts-compliant" / "head")
    imports = typescript_imports

    assert settings.typescript.layering.tier_of["web/format"] == "contract"
    assert imports.part_of(settings, "web/view.ts") == "web/view"
    assert imports.part_of(settings, "web/view.test.ts") is None
    assert imports.part_of(settings, "web/shapes.d.ts") is None
    assert imports.part_of(settings, "src/shop/api.py") is None


def test_typescript_settings_reject_unknown_keys(
    settings_module: ModuleType, tmp_path: Path
) -> None:
    text = (_SCENARIOS / "ts-compliant" / "head" / "proofs.toml").read_text(encoding="utf-8")
    (tmp_path / "proofs.toml").write_text(
        text.replace('tsconfig = "tsconfig.json"', 'tsconfig = "tsconfig.json"\nroots = []'),
        encoding="utf-8",
    )
    with pytest.raises(SettingsError, match=r"\[structure\.typescript\] has unknown"):
        settings_module.load_settings(tmp_path)


def test_a_module_inside_its_one_readers_folder_already_sits_under_its_owner(
    settings_module: ModuleType,
) -> None:
    rules = import_rules
    layering = settings_module.Layering(
        "[structure.typescript].tier_modules",
        ("model", "entry"),
        {"web/server/assets": "model", "web/rates": "model", "web/server": "entry"},
    )
    graph = rules.ImportGraph(
        part_files={
            "web/server/assets": ("web/server/assets.ts",),
            "web/rates": ("web/rates.ts",),
            "web/server": ("web/server.ts",),
        },
        edges=(
            rules.Edge("web/server", "web/server/assets", "web/server.ts", 1),
            rules.Edge("web/server", "web/rates", "web/server.ts", 2),
        ),
        unparsable=(),
    )

    findings = rules.import_findings(layering, graph, {"web/server/assets", "web/rates"})

    owners = [finding.path for finding in findings if finding.rule == rules.SINGLE_OWNER]
    assert owners == ["web/rates.ts"]
