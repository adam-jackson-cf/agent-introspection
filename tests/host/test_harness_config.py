from __future__ import annotations

import dataclasses
import json
import os
import re
import subprocess
import tomllib
from collections.abc import Sequence
from functools import partial
from importlib.resources import files
from pathlib import Path
from typing import Any

import pytest

from agent_introspection.cli import main
from agent_introspection.cli.context import MachineAccess
from agent_introspection.facts import store as facts
from agent_introspection.host import doctor_harness, harness_config, profiles, telemetry_install
from tests.conftest import FakeOmp
from tests.support.harness_commands import config_file, fake_binary, run_harness

_SENTINEL = "sk-sentinel-0123456789"
_CLAUDE_EXPORT = {
    "CLAUDE_CODE_ENABLE_TELEMETRY": "1",
    "CLAUDE_CODE_ENHANCED_TELEMETRY_BETA": "1",
    "OTEL_METRICS_EXPORTER": "otlp",
    "OTEL_LOGS_EXPORTER": "otlp",
    "OTEL_TRACES_EXPORTER": "otlp",
    "OTEL_EXPORTER_OTLP_ENDPOINT": "http://127.0.0.1:4318",
    "OTEL_EXPORTER_OTLP_PROTOCOL": "http/protobuf",
    "OTEL_SERVICE_NAME": "claude-code",
}


@pytest.fixture
def home(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Path:
    directory = tmp_path / "home"
    directory.mkdir()
    monkeypatch.setenv("HOME", str(directory))
    for name in ("CODEX_HOME", "CLAUDE_CONFIG_DIR"):
        monkeypatch.delenv(name, raising=False)
    return directory


def _actions(item: dict[str, Any]) -> dict[str, str]:
    return {change["key"]: change["action"] for change in item["changes"]}


def _claude_settings(home: Path) -> Path:
    settings = home / ".claude" / "settings.json"
    settings.parent.mkdir()
    settings.write_text(
        json.dumps(
            {
                "theme": "dark",
                "hooks": {"Stop": [{"hooks": [{"type": "command", "command": "x"}]}]},
                "env": {"OPENROUTER_API_KEY": _SENTINEL, "OTEL_METRICS_EXPORTER": "otlp"},
            },
            indent=4,
        )
        + "\n"
    )
    os.chmod(settings, 0o640)
    return settings


def test_configure_claude_code_sets_only_managed_keys_with_a_backup(
    capsys: pytest.CaptureFixture[str], home: Path, tmp_path: Path
) -> None:
    settings = _claude_settings(home)
    original = settings.read_text()
    config = config_file(tmp_path)

    result, out = run_harness(capsys, config, "configure", "claude-code")

    assert _SENTINEL not in out
    [item] = result["files"]
    assert (item["path"], item["exists"], item["written"]) == (str(settings), True, True)
    assert _actions(item) == {
        **dict.fromkeys(_CLAUDE_EXPORT, "add"),
        "OTEL_METRICS_EXPORTER": "unchanged",
        "OTEL_LOG_USER_PROMPTS": "unchanged",
        "OTEL_LOG_ASSISTANT_RESPONSES": "unchanged",
    }
    prompts = [change for change in item["changes"] if change["group"] == "prompt_export"]
    assert [(p["key"], p["opt_in"], p["on"], p["old"]) for p in prompts] == [
        ("OTEL_LOG_USER_PROMPTS", True, False, None),
        ("OTEL_LOG_ASSISTANT_RESPONSES", True, False, None),
    ]
    written = json.loads(settings.read_text())
    assert written["env"] == {"OPENROUTER_API_KEY": _SENTINEL, **_CLAUDE_EXPORT}
    assert written["theme"] == "dark"
    assert written["hooks"]["Stop"][0] == json.loads(original)["hooks"]["Stop"][0]
    assert telemetry_install.is_managed_claude_entry(written["hooks"]["Stop"][1])
    assert settings.read_text().startswith('{\n    "theme": "dark",')
    assert settings.stat().st_mode & 0o777 == 0o640
    assert Path(item["backup"]).read_text() == original
    assert len(list(settings.parent.glob("settings.json.bak-*"))) == 1
    assert result["next_steps"] == [
        "Restart running Claude Code sessions: they read these settings at start."
    ]

    again, _ = run_harness(capsys, config, "configure", "claude-code")

    [second] = again["files"]
    assert (second["written"], second["backup"]) == (False, None)
    assert set(_actions(second).values()) == {"unchanged"}
    assert [path.name for path in settings.parent.glob("settings.json.bak-*")] == [
        Path(item["backup"]).name
    ]
    assert again["next_steps"] == []


def test_prompt_export_is_written_only_when_opted_in(
    capsys: pytest.CaptureFixture[str], home: Path, tmp_path: Path
) -> None:
    settings = _claude_settings(home)
    config = config_file(tmp_path)
    run_harness(capsys, config, "configure", "claude-code")

    result, _ = run_harness(capsys, config, "configure", "claude-code", "--prompt-export")

    [item] = result["files"]
    assert {key: action for key, action in _actions(item).items() if action != "unchanged"} == {
        "OTEL_LOG_USER_PROMPTS": "add",
        "OTEL_LOG_ASSISTANT_RESPONSES": "add",
    }
    env = json.loads(settings.read_text())["env"]
    assert (env["OTEL_LOG_USER_PROMPTS"], env["OTEL_LOG_ASSISTANT_RESPONSES"]) == ("1", "0")
    report, _ = run_harness(capsys, config, "configure", "claude-code")
    prompts = [c for c in report["files"][0]["changes"] if c["group"] == "prompt_export"]
    assert [change["on"] for change in prompts] == [True, True]


def test_dry_run_reports_the_changes_and_writes_nothing(
    capsys: pytest.CaptureFixture[str], home: Path, tmp_path: Path
) -> None:
    config = config_file(tmp_path)

    result, _ = run_harness(capsys, config, "configure", "claude-code", "--dry-run")

    [item] = result["files"]
    assert result["dry_run"] is True
    assert (item["path"], item["exists"]) == (str(home / ".claude" / "settings.json"), False)
    assert (item["written"], item["backup"], item["notes"]) == (False, None, [])
    assert set(_actions(item).values()) == {"add", "unchanged"}
    assert list(home.iterdir()) == []

    run_harness(capsys, config, "configure", "claude-code")

    created = home / ".claude" / "settings.json"
    assert json.loads(created.read_text())["env"] == _CLAUDE_EXPORT
    assert created.stat().st_mode & 0o777 == 0o600
    assert [path.name for path in created.parent.iterdir()] == ["settings.json"]


def test_parts_of_a_managed_value_the_profile_does_not_manage_are_never_shown(
    capsys: pytest.CaptureFixture[str], home: Path, tmp_path: Path
) -> None:
    settings = home / ".claude" / "settings.json"
    settings.parent.mkdir()
    odd = [{"endpoint": "http://localhost:4318", "token": _SENTINEL}, "plain"]
    settings.write_text(json.dumps({"env": {"OTEL_EXPORTER_OTLP_ENDPOINT": odd}}))

    result, out = run_harness(
        capsys, config_file(tmp_path), "configure", "claude-code", "--dry-run"
    )

    assert _SENTINEL not in out
    endpoint = result["files"][0]["changes"][5]
    assert (endpoint["key"], endpoint["action"]) == ("OTEL_EXPORTER_OTLP_ENDPOINT", "change")
    assert endpoint["old"] == [
        {"endpoint": "http://localhost:4318", "token": "(not shown)"},
        "plain",
    ]


_CREDENTIALED = f"https://user:{_SENTINEL}@collector.example:4318/?token={_SENTINEL}"
_ENDPOINT_KEY = "OTEL_EXPORTER_OTLP_ENDPOINT"
_CODEX_EXPORTER = f'{{ otlp-http = {{ endpoint = "{_CREDENTIALED}", protocol = "binary" }} }}'
_CREDENTIALED_FILES = {
    "claude-code": (
        ".claude/settings.json",
        json.dumps({"env": {_ENDPOINT_KEY: _CREDENTIALED}}),
        _ENDPOINT_KEY,
    ),
    "omp": (".omp/.env", f"{_ENDPOINT_KEY}={_CREDENTIALED}\n", _ENDPOINT_KEY),
    "codex": (".codex/config.toml", f"[otel]\nexporter = {_CODEX_EXPORTER}\n", "exporter"),
}


@pytest.mark.parametrize("harness", list(_CREDENTIALED_FILES))
def test_a_managed_url_is_shown_as_doctor_shows_it_without_credentials(
    harness: str,
    capsys: pytest.CaptureFixture[str],
    home: Path,
    tmp_path: Path,
    fake_omp: FakeOmp,
) -> None:
    path, text, key = _CREDENTIALED_FILES[harness]
    settings = home / path
    settings.parent.mkdir(parents=True)
    settings.write_text(text)
    config = config_file(tmp_path)

    omp = fake_omp.program
    planned, dry_out = run_harness(capsys, config, "configure", harness, "--dry-run", omp=omp)
    written, out = run_harness(capsys, config, "configure", harness, omp=omp)

    assert _SENTINEL not in dry_out + out
    shown = doctor_harness.shown_text(_CREDENTIALED)
    assert shown == "https://collector.example:4318/"
    for result in (planned, written):
        change = next(c for c in result["files"][0]["changes"] if c["key"] == key)
        assert change["action"] == "change"
        if key == "exporter":
            assert change["old"] == {"otlp-http": {"endpoint": shown, "protocol": "binary"}}
        else:
            assert change["old"] == shown
            assert doctor_harness.shown_value(_CREDENTIALED) == repr(shown)


def test_claude_config_dir_wins_and_a_symlinked_file_is_written_through(
    capsys: pytest.CaptureFixture[str], home: Path, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    dotfiles = tmp_path / "dotfiles"
    dotfiles.mkdir()
    (dotfiles / "settings.json").write_text("{}\n")
    config_dir = tmp_path / "claude-config"
    config_dir.mkdir()
    (config_dir / "settings.json").symlink_to(dotfiles / "settings.json")
    _claude_settings(home)
    monkeypatch.setenv("CLAUDE_CONFIG_DIR", str(config_dir))

    result, _ = run_harness(capsys, config_file(tmp_path), "configure", "claude-code")

    assert [item["path"] for item in result["files"]] == [str(dotfiles / "settings.json")]
    assert (config_dir / "settings.json").is_symlink()
    assert json.loads((dotfiles / "settings.json").read_text())["env"] == _CLAUDE_EXPORT


def test_a_set_config_directory_is_configured_before_its_harness_has_written_there(
    capsys: pytest.CaptureFixture[str], home: Path, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    legacy = _claude_settings(home)
    before = legacy.read_text()
    claude_dir = tmp_path / "claude-config"
    claude_dir.mkdir()
    monkeypatch.setenv("CLAUDE_CONFIG_DIR", str(claude_dir))
    codex_home = tmp_path / "codex-home"
    monkeypatch.setenv("CODEX_HOME", str(codex_home))
    (home / ".codex").mkdir()
    config = config_file(tmp_path)

    claude, _ = run_harness(capsys, config, "configure", "claude-code")
    codex, _ = run_harness(capsys, config, "configure", "codex", "--dry-run")

    [item] = claude["files"]
    assert (item["path"], item["exists"]) == (str((claude_dir / "settings.json").resolve()), False)
    assert json.loads((claude_dir / "settings.json").read_text())["env"] == _CLAUDE_EXPORT
    assert legacy.read_text() == before
    assert [item["path"] for item in codex["files"]] == [
        str((codex_home / "config.toml").resolve()),
        str((home / ".codex" / "config.toml").resolve()),
    ]


_CODEX_CONFIG = """\
# Codex settings
model = "gpt-5"
notify = ["notify-send", "codex"]

[otel]
environment = "dev"
log_user_prompt = true
exporter = { otlp-grpc = { endpoint = "http://localhost:4317", headers = { auth = "@KEY@" } } }
trace_exporter = { otlp-grpc = { endpoint = "http://localhost:4317" } }
metrics_exporter = { otlp-grpc = { endpoint = "http://127.0.0.1:4317" } }

# trusted projects
[projects."/work/repo"]
trust_level = "trusted"
""".replace("@KEY@", _SENTINEL)


def _codex_home(home: Path, text: str = _CODEX_CONFIG) -> Path:
    config = home / ".codex" / "config.toml"
    config.parent.mkdir()
    config.write_text(text)
    return config


def test_codex_grpc_exporters_satisfy_the_profile_and_stay_untouched(
    capsys: pytest.CaptureFixture[str], home: Path, tmp_path: Path
) -> None:
    codex = _codex_home(home)

    result, out = run_harness(capsys, config_file(tmp_path), "configure", "codex")

    assert _SENTINEL not in out
    [item] = result["files"]
    assert _actions(item) == {
        "exporter": "satisfied",
        "trace_exporter": "satisfied",
        "metrics_exporter": "satisfied",
        "log_user_prompt": "unchanged",
    }
    exporter = item["changes"][0]
    assert exporter["transport"] == "grpc"
    assert exporter["old"] == {
        "otlp-grpc": {"endpoint": "http://localhost:4317", "headers": "(not shown)"}
    }
    assert (item["written"], item["backup"]) == (False, None)
    assert codex.read_text() == _CODEX_CONFIG
    assert result["next_steps"] == []


def test_force_rewrites_codex_exporters_to_otlp_http_and_keeps_other_keys(
    capsys: pytest.CaptureFixture[str], home: Path, tmp_path: Path
) -> None:
    codex = _codex_home(home)

    result, out = run_harness(capsys, config_file(tmp_path), "configure", "codex", "--force")

    assert _SENTINEL not in out
    [item] = result["files"]
    assert set(_actions(item).values()) == {"change", "unchanged"}
    assert item["notes"] == []
    document = tomllib.loads(codex.read_text())
    assert document["otel"] == {
        "environment": "dev",
        "log_user_prompt": True,
        **{
            key: {
                "otlp-http": {
                    "endpoint": f"http://127.0.0.1:4318/v1/{signal}",
                    "protocol": "binary",
                }
            }
            for key, signal in (
                ("exporter", "logs"),
                ("trace_exporter", "traces"),
                ("metrics_exporter", "metrics"),
            )
        },
    }
    text = codex.read_text()
    assert text.startswith('# Codex settings\nmodel = "gpt-5"\nnotify = ["notify-send", "codex"]\n')
    assert text.endswith('\n# trusted projects\n[projects."/work/repo"]\ntrust_level = "trusted"\n')
    assert Path(item["backup"]).read_text() == _CODEX_CONFIG


def test_codex_without_otel_gets_the_table_appended(
    capsys: pytest.CaptureFixture[str], home: Path, tmp_path: Path
) -> None:
    head = '# Codex settings\nmodel = "gpt-5"\n\n[tui]\nnotifications = true\n'
    codex = _codex_home(home, head)

    result, _ = run_harness(capsys, config_file(tmp_path), "configure", "codex", "--prompt-export")

    assert set(_actions(result["files"][0]).values()) == {"add"}
    text = codex.read_text()
    assert text.startswith(head + "\n[otel]\n")
    assert tomllib.loads(text)["otel"]["log_user_prompt"] is True


def test_codex_split_into_sub_tables_is_regenerated_with_its_other_keys(
    capsys: pytest.CaptureFixture[str], home: Path, tmp_path: Path
) -> None:
    codex = _codex_home(
        home,
        '[otel]\nenvironment = "dev" # or prod\n\n# the logs exporter\n'
        '[otel.exporter.otlp-grpc]\nendpoint = "http://localhost:4317"\n\n'
        "[tui]\nnotifications = true\n",
    )

    result, _ = run_harness(capsys, config_file(tmp_path), "configure", "codex", "--force")

    text = codex.read_text()
    document = tomllib.loads(text)
    assert document["otel"]["environment"] == "dev"
    assert document["otel"]["exporter"] == {
        "otlp-http": {"endpoint": "http://127.0.0.1:4318/v1/logs", "protocol": "binary"}
    }
    assert document["tui"] == {"notifications": True}
    assert text.startswith('[otel]\n# or prod\nenvironment = "dev"\n# the logs exporter\nexporter')
    [note] = result["files"][0]["notes"]
    assert note.startswith("[otel] could not be edited line by line")
    assert note.endswith("its 2 comment line(s) now sit above the key each described")


def test_codex_is_configured_in_every_existing_root_and_each_extra_root(
    capsys: pytest.CaptureFixture[str], home: Path, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    orca = tmp_path / "orca" / "home"
    orca.mkdir(parents=True)
    (orca / "config.toml").write_text(_CODEX_CONFIG)
    monkeypatch.setenv("CODEX_HOME", str(orca))
    (home / ".codex").mkdir()
    extra = tmp_path / "extra-home"
    extra.mkdir()

    result, _ = run_harness(
        capsys, config_file(tmp_path), "configure", "codex", "--root", str(extra), str(orca)
    )

    paths = [item["path"] for item in result["files"]]
    assert paths == [
        str((orca / "config.toml").resolve()),
        str((home / ".codex" / "config.toml").resolve()),
        str((extra / "config.toml").resolve()),
    ]
    assert [item["written"] for item in result["files"]] == [False, True, True]
    assert (orca / "config.toml").read_text() == _CODEX_CONFIG
    assert "exporter" in tomllib.loads((home / ".codex" / "config.toml").read_text())["otel"]


def _refused(capsys: pytest.CaptureFixture[str], config: Path, *argv: str) -> str:
    with pytest.raises(SystemExit) as raised:
        main(["--config", str(config), "harness", *argv])
    assert raised.value.code == 50
    captured = capsys.readouterr()
    assert captured.out == ""
    return captured.err


def test_configure_refuses_a_missing_root_a_candidate_and_an_unknown_name(
    capsys: pytest.CaptureFixture[str], home: Path, tmp_path: Path
) -> None:
    config = config_file(tmp_path)

    missing = _refused(capsys, config, "configure", "codex", "--root", str(tmp_path / "none"))
    candidate = _refused(capsys, config, "configure", "opencode")
    unknown = _refused(capsys, config, "configure", "aider")

    assert "is not a directory" in missing
    assert "opencode is a candidate producer, not a harness" in candidate
    assert "producers profile" in candidate
    assert "harness impact opencode" in candidate
    assert "unknown harness profile aider" in unknown
    assert list(home.iterdir()) == []


def test_an_unparseable_config_file_is_refused_unchanged(
    capsys: pytest.CaptureFixture[str], home: Path, tmp_path: Path
) -> None:
    codex = _codex_home(home, "[otel\n")

    error = _refused(capsys, config_file(tmp_path), "configure", "codex")

    assert f"{codex}: not valid TOML" in error
    assert codex.read_text() == "[otel\n"
    (home / ".claude" / "settings.json").mkdir(parents=True)
    assert "settings.json is not a file" in _refused(
        capsys, config_file(tmp_path), "configure", "claude-code"
    )


def test_omp_dotenv_lines_are_updated_in_place(
    capsys: pytest.CaptureFixture[str], home: Path, tmp_path: Path, fake_omp: FakeOmp
) -> None:
    env = home / ".omp" / ".env"
    env.parent.mkdir()
    original = (
        "# omp environment\n"
        f"OPENROUTER_API_KEY={_SENTINEL}\n"
        "export OTEL_EXPORTER_OTLP_ENDPOINT=http://localhost:4317\n"
        "OTEL_EXPORTER_OTLP_PROTOCOL=grpc\n"
    )
    env.write_text(original)

    result, out = run_harness(
        capsys,
        config_file(tmp_path),
        "configure",
        "omp",
        "--prompt-export",
        omp=fake_omp.program,
    )

    assert _SENTINEL not in out
    assert _actions(result["files"][0]) == {
        "OTEL_EXPORTER_OTLP_ENDPOINT": "change",
        "OTEL_EXPORTER_OTLP_PROTOCOL": "change",
        "OTEL_SERVICE_NAME": "add",
        "AGENT_INTROSPECTION_OMP_PROMPT_EXPORT": "add",
    }
    assert env.read_text() == (
        "# omp environment\n"
        f"OPENROUTER_API_KEY={_SENTINEL}\n"
        "export OTEL_EXPORTER_OTLP_ENDPOINT=http://127.0.0.1:4318\n"
        "OTEL_EXPORTER_OTLP_PROTOCOL=http/protobuf\n"
        "OTEL_SERVICE_NAME=oh-my-pi\n"
        "AGENT_INTROSPECTION_OMP_PROMPT_EXPORT=1\n"
    )
    assert result["hooks"]["plugin"] == {"plugin": "agent-introspection-activity", "action": "link"}
    assert (home / doctor_harness.OMP_PLUGIN_LINK).resolve() == (
        home / doctor_harness.MANAGED_RUNTIME / "omp"
    )


def test_every_harness_exports_to_the_configured_collector_over_one_transport(
    capsys: pytest.CaptureFixture[str], home: Path, tmp_path: Path, fake_omp: FakeOmp
) -> None:
    endpoint = "http://127.0.0.1:14318"
    config = config_file(tmp_path, f'[signoz]\notlp_endpoint = "{endpoint}"\n')

    results = [
        run_harness(capsys, config, "configure", key, "--dry-run", omp=fake_omp.program)[0]
        for key in ("claude-code", "codex", "omp")
    ]

    assert {result["otlp_endpoint"] for result in results} == {endpoint}
    new = {
        result["harness"]: {item["key"]: item["new"] for item in result["files"][0]["changes"]}
        for result in results
    }
    for key in ("claude-code", "omp"):
        assert new[key]["OTEL_EXPORTER_OTLP_ENDPOINT"] == endpoint
        assert new[key]["OTEL_EXPORTER_OTLP_PROTOCOL"] == "http/protobuf"
    for setting, signal in (
        ("exporter", "logs"),
        ("trace_exporter", "traces"),
        ("metrics_exporter", "metrics"),
    ):
        assert new["codex"][setting] == {
            "otlp-http": {"endpoint": f"{endpoint}/v1/{signal}", "protocol": "binary"}
        }


def test_an_additional_machine_points_each_harness_at_the_host_collector(
    capsys: pytest.CaptureFixture[str], home: Path, tmp_path: Path
) -> None:
    host = "http://signoz-host.example:4318"
    config = config_file(
        tmp_path,
        f'[machine]\nrole = "additional"\nexport_endpoint = "{host}/"\n'
        '[signoz]\notlp_endpoint = "http://127.0.0.1:4318"\n',
    )
    _codex_home(
        home,
        "[otel]\n"
        'exporter = { otlp-grpc = { endpoint = "http://signoz-host.example:4317" } }\n'
        'trace_exporter = { otlp-grpc = { endpoint = "http://localhost:4317" } }\n',
    )

    claude, _ = run_harness(capsys, config, "configure", "claude-code", "--dry-run")
    codex, _ = run_harness(capsys, config, "configure", "codex", "--dry-run")

    assert claude["otlp_endpoint"] == codex["otlp_endpoint"] == host
    changes = {change["key"]: change["new"] for change in claude["files"][0]["changes"]}
    assert changes["OTEL_EXPORTER_OTLP_ENDPOINT"] == host
    assert changes["OTEL_EXPORTER_OTLP_PROTOCOL"] == "http/protobuf"
    [item] = codex["files"]
    assert _actions(item) == {
        "exporter": "satisfied",
        "trace_exporter": "change",
        "metrics_exporter": "add",
        "log_user_prompt": "unchanged",
    }
    metrics = next(change for change in item["changes"] if change["key"] == "metrics_exporter")
    assert metrics["new"] == {"otlp-http": {"endpoint": f"{host}/v1/metrics", "protocol": "binary"}}


def test_config_targets_need_a_path_whose_variables_are_set(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.delenv("NO_SUCH_HOME", raising=False)
    config_file = profiles.ConfigFile(
        id="settings", paths=("$NO_SUCH_HOME/x.json",), format="json", table="", roots="each"
    )

    with pytest.raises(ValueError, match="settings: no path to configure"):
        harness_config.config_targets(config_file)


_BRACED = profiles.ConfigFile(
    id="config",
    paths=("${TOOL_HOME}/config.toml", "~/.tool/config.toml"),
    format="toml",
    table="",
    roots="each",
)


def _path_specs() -> list[profiles.ConfigFile]:
    bundled = [spec for profile in profiles.load_profiles() for spec in profile.config_files]
    return [*bundled, _BRACED, dataclasses.replace(_BRACED, roots="first")]


@pytest.mark.parametrize("variables", ["unset", "set", "set_before_the_harness_wrote"])
@pytest.mark.parametrize("spec", _path_specs(), ids=lambda spec: f"{spec.paths[0]}:{spec.roots}")
def test_doctor_and_configure_resolve_a_profiles_config_paths_alike(
    spec: profiles.ConfigFile,
    variables: str,
    home: Path,
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    variables_set = variables != "unset"
    variable_files = variables == "set"
    names = set(re.findall(r"\$\{?(\w+)", " ".join(spec.paths)))
    environ = {name: str(tmp_path / name.lower()) for name in names if variables_set}
    for name in names:
        monkeypatch.delenv(name, raising=False)
    for name, value in environ.items():
        Path(value).mkdir()
        monkeypatch.setenv(name, value)
    for raw in spec.paths:
        path = profiles.expand_config_path(raw, environ, home)
        if path is None:
            continue
        assert path.is_relative_to(tmp_path), path
        path.parent.mkdir(parents=True, exist_ok=True)
        if variable_files or "$" not in raw:
            path.touch()
    probes = doctor_harness.HarnessProbes(
        which=lambda _binary: None, version=lambda _argv: "", environ=environ, home=home
    )

    found = [path.resolve() for path in doctor_harness.config_paths(spec, probes)]

    assert found
    assert found == harness_config.config_targets(spec)
    named = profiles.expand_config_path(spec.paths[0], environ, home)
    if variables_set and "$" in spec.paths[0]:
        assert named is not None
        assert found[0] == named.resolve()


@pytest.mark.parametrize("config_dir_set", [False, True])
def test_the_hooks_go_in_the_settings_file_configure_writes(
    config_dir_set: bool,
    home: Path,
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    _claude_settings(home)
    if config_dir_set:
        config_dir = tmp_path / "claude-config"
        config_dir.mkdir()
        monkeypatch.setenv("CLAUDE_CONFIG_DIR", str(config_dir))
    [target] = harness_config.config_targets(profiles.resolve("claude-code").config_files[0])

    result = harness_config.configure(
        "claude-code", None, harness_config.ConfigureOptions(dry_run=True)
    )

    assert result["hooks"]["settings"][0]["path"] == str(target)
    assert [item["path"] for item in result["files"]] == [str(target)]


def test_harness_list_no_version_runs_no_binary(
    capsys: pytest.CaptureFixture[str], tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    binaries = tmp_path / "bin"
    binaries.mkdir()
    fake_binary(binaries, "claude", "2.1.285\\n")
    monkeypatch.setenv("PATH", str(binaries))

    result, _ = run_harness(capsys, config_file(tmp_path), "list", "--no-version")

    claude = next(item for item in result["harnesses"] if item["key"] == "claude-code")
    assert claude["binary_found"] is True
    assert (claude["installed_version"], claude["version_note"]) == (None, "not run (--no-version)")
    assert not (binaries / "claude.ran").exists()
    no_arguments = dataclasses.replace(profiles.resolve("claude-code"), version_args=())
    assert harness_config.listed_version(no_arguments, "/no/such/claude", run=True) == {
        "installed_version": None,
        "version_verified": None,
        "version_note": "not run (the profile names no version_args)",
    }


def test_a_failing_version_probe_is_reported_per_harness(
    capsys: pytest.CaptureFixture[str], tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    binaries = tmp_path / "bin"
    binaries.mkdir()
    for name in ("claude", "codex"):
        fake_binary(binaries, name, "1.0.0\\n")
    monkeypatch.setenv("PATH", str(binaries))
    calls: list[list[str]] = []

    def hangs(argv: Sequence[str]) -> subprocess.CompletedProcess[str]:
        calls.append(list(argv))
        raise subprocess.TimeoutExpired(list(argv), doctor_harness.VERSION_TIMEOUT_SECONDS)

    machine = MachineAccess(version=partial(doctor_harness.installed_version, run=hangs))

    result, _ = run_harness(capsys, config_file(tmp_path), "list", machine=machine)

    notes = {item["key"]: item.get("version_note") for item in result["harnesses"]}
    assert notes["claude-code"] == "`claude --version` failed (TimeoutExpired)"
    assert notes["codex"] == "`codex --version` failed (TimeoutExpired)"
    assert [call[1:] for call in calls] == [["--version"], ["--version"]]
    assert not (binaries / "claude.ran").exists()


def test_impact_of_a_candidate_lists_what_it_would_hide(
    capsys: pytest.CaptureFixture[str], tmp_path: Path
) -> None:
    result, _ = run_harness(capsys, config_file(tmp_path), "impact", "opencode")

    assert (result["candidate"], result["status"]) == ("opencode", "candidate")
    assert result["hidden"]
    assert len(result["visible_after"]) == len(result["visible_now"]) - len(result["hidden"])
    assert list(result["projection"]) == ["opencode"]
    assert sum(result["projection"]["opencode"].values()) == len(facts.load_registry().requires)
    assert "already_enabled" not in result


def test_impact_of_an_enabled_harness_shows_what_it_keeps_hidden(
    capsys: pytest.CaptureFixture[str], tmp_path: Path
) -> None:
    result, _ = run_harness(capsys, config_file(tmp_path), "impact", "codex_exec")

    assert result["already_enabled"] == ["codex-app-server", "codex_cli_rs", "codex_exec"]
    assert result["hidden"] == []
    assert result["visible_after"] == result["visible_now"]
    assert list(result["projection"]) == ["codex-app-server", "codex_cli_rs", "codex_exec"]
    assert result["hidden_now"]
    assert all(set(row) == {"signal", "title", "missing", "note"} for row in result["hidden_now"])


def test_impact_of_a_registered_harness_not_enabled_here(
    capsys: pytest.CaptureFixture[str], tmp_path: Path
) -> None:
    config = config_file(tmp_path, '[harnesses]\nenabled = ["codex", "oh-my-pi"]\n')

    result, _ = run_harness(capsys, config, "impact", "claude-code")

    assert result["enabled"] == ["oh-my-pi", "codex-app-server", "codex_cli_rs", "codex_exec"]
    assert "already_enabled" not in result
    assert {row["signal"] for row in result["hidden"]} <= set(result["visible_now"])


def test_impact_reads_a_draft_profile_file(
    capsys: pytest.CaptureFixture[str], tmp_path: Path
) -> None:
    draft = tmp_path / "draft.toml"
    draft.write_text(files(profiles.PACKAGE).joinpath("opencode.toml").read_text())
    config = config_file(tmp_path)

    result, _ = run_harness(capsys, config, "impact", str(draft))
    missing = _refused(capsys, config, "impact", str(tmp_path / "absent.toml"))

    assert result["candidate"] == "opencode"
    assert "no profile file at" in missing


def _install_fake_agy_relay(
    home: Path,
    *,
    events: Sequence[str] = doctor_harness.AGY_OTEL_HOOK_EVENTS,
    statusline_command: str = (
        "/usr/local/bin/node ~/.local/lib/agent-introspection/relay.mjs statusline agy"
    ),
    with_relay: bool = True,
) -> None:
    if with_relay:
        relay = home / doctor_harness.MANAGED_RUNTIME / doctor_harness.RELAY_BUNDLE
        relay.parent.mkdir(parents=True, exist_ok=True)
        relay.write_text("#!/usr/bin/env node\n", encoding="utf-8")
        relay.chmod(0o755)
    plugin_dir = home / doctor_harness.AGY_OTEL_PLUGIN_DIR
    plugin_dir.mkdir(parents=True, exist_ok=True)
    (plugin_dir / "plugin.json").write_text('{"name": "agy-otel"}\n', encoding="utf-8")
    hook_map: dict[str, object] = {}
    for event in events:
        entry = {
            "type": "command",
            "command": (
                f"/usr/local/bin/node ~/.local/lib/agent-introspection/relay.mjs hook agy {event}"
            ),
            "timeout": 10,
        }
        hook_map[event] = (
            [{"matcher": "*", "hooks": [entry]}]
            if event in ("PreToolUse", "PostToolUse")
            else [entry]
        )
    (plugin_dir / "hooks.json").write_text(json.dumps({"agy-otel": hook_map}), encoding="utf-8")
    settings_path = home / doctor_harness.AGY_OTEL_SETTINGS
    settings_path.parent.mkdir(parents=True, exist_ok=True)
    settings_path.write_text(
        json.dumps({"statusLine": {"command": statusline_command, "stack_with_default": True}}),
        encoding="utf-8",
    )


def test_configure_agy_requires_agy_relay_plugin_and_statusline(home: Path) -> None:
    missing_locator = telemetry_install.OmpProgram(locate=lambda _name: None)
    found_locator = telemetry_install.OmpProgram(locate=lambda name: f"/usr/local/bin/{name}")
    config_path = home / ".config/agy-otel/config.toml"

    with pytest.raises(
        telemetry_install.TelemetryInstallError, match="relay install --harness agy"
    ):
        harness_config.configure("agy", None, harness_config.ConfigureOptions(omp=missing_locator))
    assert not config_path.exists()

    _install_fake_agy_relay(home, events=doctor_harness.AGY_OTEL_HOOK_EVENTS[:-1])
    with pytest.raises(telemetry_install.TelemetryInstallError, match="missing hooks for Stop"):
        harness_config.configure("agy", None, harness_config.ConfigureOptions(omp=found_locator))
    assert not config_path.exists()

    _install_fake_agy_relay(home, statusline_command="echo custom")
    with pytest.raises(telemetry_install.TelemetryInstallError, match="statusLine does not run"):
        harness_config.configure("agy", None, harness_config.ConfigureOptions(omp=found_locator))
    assert not config_path.exists()

    _install_fake_agy_relay(home)
    result = harness_config.configure(
        "agy", "http://127.0.0.1:4318", harness_config.ConfigureOptions(omp=found_locator)
    )
    assert config_path.is_file()
    assert result["harness"] == "agy"
    written = tomllib.loads(config_path.read_text(encoding="utf-8"))
    assert written["otlp"]["endpoint"] == "http://127.0.0.1:4318"
    assert written["otlp"]["service_name"] == "antigravity-cli"

    probes = doctor_harness.HarnessProbes(
        which=found_locator.locate,
        version=lambda _argv: "1.5.25",
        environ={},
        home=home,
    )
    ok_checks = doctor_harness.exporter_checks(profiles.resolve("agy"), probes)
    assert [(item["name"], item["status"]) for item in ok_checks] == [("exporter", "pass")]

    _install_fake_agy_relay(home, statusline_command="echo other")
    bad_checks = doctor_harness.exporter_checks(profiles.resolve("agy"), probes)
    assert [(item["name"], item["status"]) for item in bad_checks] == [("exporter", "fail")]
    assert "statusLine does not run" in bad_checks[0]["detail"]
    assert "relay install --harness agy" in bad_checks[0]["fix"]
