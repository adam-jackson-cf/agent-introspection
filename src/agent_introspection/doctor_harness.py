from __future__ import annotations

import http.client
import json
import os
import re
import shlex
import shutil
import subprocess
from collections.abc import Callable, Iterable, Mapping, Sequence
from dataclasses import dataclass, field
from functools import partial
from importlib.resources import files
from pathlib import Path
from typing import Any, Final, cast
from urllib.parse import urlsplit

from agent_introspection import config_writers, facts, preflight, profiles
from agent_introspection.config import AppConfig, default_config_path
from agent_introspection.facts_registry import (
    canonical_service_name,
    canonical_service_sql,
    service_names_with_aliases,
)
from agent_introspection.json_types import JsonMapping

STATUSES: Final = ("pass", "warn", "fail", "off", "info")
VERSION_TIMEOUT_SECONDS: Final = 5
MANAGED_RUNTIME: Final = Path(".local/lib/agent-introspection/activity-hooks-v1")
SHIM: Final = "activity-shim.sh"
CONFIG_POINTER: Final = "config-path"
OMP_PLUGIN_LINK: Final = Path(".omp/plugins/node_modules/agent-introspection-activity")
OMP_PLUGIN_FILES: Final = ("package.json", "activity.ts")
CLAUDE_HOOK_EVENTS: Final[Mapping[str, str | None]] = {
    "PreToolUse": "*",
    "PostToolUseFailure": "*",
    "UserPromptSubmit": None,
    "Stop": None,
    "StopFailure": None,
    "SubagentStart": None,
    "PreCompact": None,
}
AGY_OTEL_PLUGIN_DIR: Final = Path(".gemini/config/plugins/agy-otel")
AGY_OTEL_SETTINGS: Final = Path(".gemini/antigravity-cli/settings.json")
AGY_OTEL_HOOK_EVENTS: Final = (
    "SessionStart",
    "PreInvocation",
    "PostInvocation",
    "PreToolUse",
    "PostToolUse",
    "Stop",
)
AGY_OTEL_FIX: Final = (
    "install `agy-otel`, run `agy-otel install --with-statusline`, "
    "then restart Antigravity CLI sessions"
)
LAST_SEEN_DAYS: Final = 7
RAISED_FIX: Final = (
    "the check could not run: fix the cause its error class names, then rerun doctor"
)
MISSING: Final = "missing"
CHECK_ERRORS: Final = (
    OSError,
    ValueError,
    KeyError,
    RuntimeError,
    subprocess.SubprocessError,
    http.client.HTTPException,
)
_RANK = {"pass": 0, "info": 1, "off": 2, "warn": 3, "fail": 4}
_DAY_SECONDS = 86_400
_VERSION = re.compile(r"\d+(?:\.\d+)+")
_SHOWN_CHARACTERS = 60
_TELEMETRY_SQL = (
    "SELECT source, service, countIf(ts > now() - INTERVAL 1 DAY) AS rows_24h, "
    "toUnixTimestamp(max(ts)) AS last_seen FROM ("
    "SELECT 'spans' AS source, {span_service} AS service, toDateTime(timestamp) AS ts "
    "FROM {spans} WHERE serviceName IN ({services}) "
    "AND timestamp > now() - INTERVAL {days} DAY "
    "UNION ALL SELECT 'logs' AS source, {log_service} AS service, "
    "toDateTime(intDiv(timestamp, 1000000000)) AS ts "
    "FROM {logs} WHERE resource.`service.name`::String IN ({services}) "
    "AND timestamp > toUInt64(toUnixTimestamp(now() - INTERVAL {days} DAY)) * 1000000000"
    ") GROUP BY source, service FORMAT JSONEachRow"
)
_DIVERGENCE_SQL = (
    "SELECT 'omp_spans' AS metric, count() AS n "
    "FROM {spans} WHERE serviceName = 'oh-my-pi' AND timestamp > now() - INTERVAL 1 DAY "
    "UNION ALL "
    "SELECT 'omp_hooks' AS metric, count() AS n "
    "FROM {database}.hook_events FINAL "
    "WHERE producer = 'omp' AND occurred_at > now() - INTERVAL 1 DAY "
    "UNION ALL "
    "SELECT 'omp_prompts' AS metric, count() AS n "
    "FROM {logs} WHERE resource.`service.name`::String = 'oh-my-pi' "
    "AND attributes_string['event.name'] = 'omp.user_prompt' "
    "AND timestamp > toUInt64(toUnixTimestamp(now() - INTERVAL 1 DAY)) * 1000000000 "
    "UNION ALL "
    "SELECT 'cc_spans' AS metric, count() AS n "
    "FROM {spans} WHERE serviceName = 'claude-code' AND timestamp > now() - INTERVAL 1 DAY "
    "UNION ALL "
    "SELECT 'cc_hooks' AS metric, count() AS n "
    "FROM {database}.hook_events FINAL "
    "WHERE producer = 'claude-code' AND occurred_at > now() - INTERVAL 1 DAY "
    "UNION ALL "
    "SELECT 'cc_hook_only_sessions' AS metric, uniqExact(h.session_id) AS n "
    "FROM {database}.hook_events AS h FINAL "
    "WHERE h.producer = 'claude-code' AND h.occurred_at > now() - INTERVAL 1 DAY "
    "AND h.session_id != '' "
    "AND h.session_id NOT IN ("
    "SELECT DISTINCT attrs_string['session.id'] FROM {database}.spans "
    "WHERE harness = 'claude-code' AND ts > now() - INTERVAL 1 DAY "
    "AND attrs_string['session.id'] != ''"
    ") "
    "FORMAT JSONEachRow"
)
_HOST_RESOURCE_SQL = (
    "SELECT {span_service} AS service, count() AS total_spans, "
    "countIf(resources_string['host.name'] != '') AS with_host "
    "FROM {spans} WHERE serviceName IN ({services}) "
    "AND timestamp > now() - INTERVAL 1 DAY "
    "GROUP BY service FORMAT JSONEachRow"
)

type Check = dict[str, Any]
type Which = Callable[[str], str | None]
type VersionProbe = Callable[[Sequence[str]], str]
type VersionRunner = Callable[[Sequence[str]], subprocess.CompletedProcess[str]]


def check(name: str, status: str, detail: str, fix: str = "", **extra: object) -> Check:
    return {"name": name, "status": status, "detail": detail, "fix": fix, **extra}


def guarded(name: str, produce: Callable[[], Check | list[Check]], **extra: object) -> list[Check]:
    try:
        result = produce()
    except CHECK_ERRORS as exc:
        return [check(name, "fail", f"the check raised {type(exc).__name__}", RAISED_FIX, **extra)]
    return [{**item, **extra} for item in (result if isinstance(result, list) else [result])]


def worst(statuses: Iterable[str]) -> str:
    return max(statuses, key=_RANK.__getitem__, default="pass")


@dataclass(frozen=True)
class HarnessProbes:
    which: Which
    version: VersionProbe
    environ: Mapping[str, str]
    home: Path


@dataclass(frozen=True)
class Telemetry:
    counts: Mapping[str, Mapping[str, int]] = field(default_factory=dict)
    divergence: Mapping[str, int] = field(default_factory=dict)
    host_resources: Mapping[str, Mapping[str, int]] = field(default_factory=dict)
    divergence_error: str = ""
    host_resources_error: str = ""
    skipped: str = ""
    error: str = ""


@dataclass(frozen=True)
class HarnessContext:
    config: AppConfig
    enabled: tuple[str, ...]
    telemetry: Telemetry
    probes: HarnessProbes
    now: float
    config_path: Path | None = None


@dataclass(frozen=True)
class LoadedFile:
    spec: profiles.ConfigFile
    path: Path
    document: JsonMapping = field(default_factory=dict)
    table: JsonMapping = field(default_factory=dict)
    error: str = ""


def shown_path(path: Path, home: Path) -> str:
    try:
        return f"~/{path.relative_to(home).as_posix()}"
    except ValueError:
        return str(path)


def shell_path(path: Path, home: Path) -> str:
    try:
        relative = path.relative_to(home).as_posix()
    except ValueError:
        return shlex.quote(str(path))
    return f"~/{shlex.quote(relative)}"


def shown_text(text: str) -> str:
    parts = urlsplit(text)
    if parts.scheme and parts.hostname:
        try:
            port = f":{parts.port}" if parts.port is not None else ""
        except ValueError:
            port = ""
        host = f"[{parts.hostname}]" if ":" in parts.hostname else parts.hostname
        return f"{parts.scheme}://{host}{port}{parts.path}"
    if len(text) <= _SHOWN_CHARACTERS:
        return text
    return text[: _SHOWN_CHARACTERS - 3] + "..."


def _shown_table(table: Mapping[str, object]) -> str:
    if len(table) == 1:
        kind, options = next(iter(table.items()))
        endpoint = options.get("endpoint") if isinstance(options, Mapping) else None
        if isinstance(endpoint, str):
            return f"{kind} {shown_text(endpoint)}"
    return f"a table of {', '.join(sorted(map(str, table)))}"


def shown_value(value: object) -> str:
    if isinstance(value, bool):
        return "true" if value else "false"
    if isinstance(value, int):
        return str(value)
    if isinstance(value, str):
        return repr(shown_text(value))
    if isinstance(value, Mapping):
        return _shown_table(cast(Mapping[str, object], value))
    return type(value).__name__


def age(seconds: float) -> str:
    minutes = int(max(seconds, 0) // 60)
    if minutes < 60:
        return f"{minutes} min"
    if minutes < 48 * 60:
        return f"{minutes // 60} h"
    return f"{minutes // (24 * 60)} d"


def _run_version(
    argv: Sequence[str], timeout: float = VERSION_TIMEOUT_SECONDS
) -> subprocess.CompletedProcess[str]:
    return subprocess.run(
        argv,
        capture_output=True,
        text=True,
        stdin=subprocess.DEVNULL,
        timeout=timeout,
        check=False,
    )


def installed_version(
    argv: Sequence[str],
    run: VersionRunner | None = None,
    *,
    timeout: float = VERSION_TIMEOUT_SECONDS,
) -> str:
    completed = _run_version(argv, timeout=timeout) if run is None else run(argv)
    match = _VERSION.search(completed.stdout) or _VERSION.search(completed.stderr)
    return match.group(0) if match else ""


def _version_key(version: str) -> tuple[int, ...]:
    return tuple(int(part) for part in version.split("."))


def binary_check(
    profile: profiles.Profile, probes: HarnessProbes, config_path: Path | None = None
) -> Check:
    found = probes.which(profile.binary)
    if found is None:
        return check(
            "binary",
            "warn",
            f"{profile.binary} is not on PATH",
            f"install {profile.title}, or put {profile.binary} on PATH",
        )
    try:
        version = probes.version([found, *profile.version_args])
    except (OSError, subprocess.SubprocessError) as exc:
        version, failure = "", f" ({type(exc).__name__})"
    else:
        failure = ""
    verified = max(profile.verified_versions, key=_version_key)
    if not version:
        return check(
            "binary",
            "warn",
            f"{profile.binary} printed no version{failure}",
            f"check that `{profile.binary} {' '.join(profile.version_args)}` runs",
        )
    if version in profile.verified_versions:
        return check("binary", "pass", f"{profile.binary} {version} (verified)", version=version)
    if _version_key(version) > _version_key(verified):
        return check(
            "binary",
            "info",
            f"{profile.binary} {version} is newer than the verified {verified}",
            f"run `{cli_command('doctor --drift', config_path)}` to check its telemetry still "
            "matches the saved fingerprints",
            version=version,
        )
    return check(
        "binary",
        "info",
        f"{profile.binary} {version} is not a verified version ({verified} is)",
        f"update {profile.title} if its signals are missing",
        version=version,
    )


def _unique(paths: Iterable[Path]) -> list[Path]:
    seen: dict[Path, Path] = {}
    for path in paths:
        seen.setdefault(path.resolve(), path)
    return list(seen.values())


def config_paths(spec: profiles.ConfigFile, probes: HarnessProbes) -> list[Path]:
    return _unique(profiles.config_paths(spec, probes.environ, probes.home, []))


def load_file(spec: profiles.ConfigFile, path: Path) -> LoadedFile:
    if not path.exists() and not path.is_symlink():
        return LoadedFile(spec, path, error=MISSING)
    try:
        text = path.read_text(encoding="utf-8")
        document = config_writers.read_table(text, spec.format, "")
        table = config_writers.read_table(text, spec.format, spec.table)
    except (OSError, ValueError) as exc:
        return LoadedFile(spec, path, error=type(exc).__name__)
    return LoadedFile(spec, path, document, table)


def load_files(profile: profiles.Profile, context: HarnessContext) -> list[LoadedFile]:
    return [
        load_file(spec, path)
        for spec in profile.config_files
        for path in config_paths(spec, context.probes)
    ]


def files_check(
    profile: profiles.Profile,
    files: Sequence[LoadedFile],
    probes: HarnessProbes,
    config_path: Path | None = None,
) -> Check:
    found = [shown_path(item.path, probes.home) for item in files if not item.error]
    broken = [
        f"{shown_path(item.path, probes.home)} ({item.error})"
        for item in files
        if item.error and item.error != MISSING
    ]
    absent = [
        *(f"at {shown_path(item.path, probes.home)}" for item in files if item.error == MISSING),
        *(
            f"for {spec.id} ({' or '.join(spec.paths)})"
            for spec in profile.config_files
            if not any(item.spec.id == spec.id for item in files)
        ),
    ]
    if broken:
        return check(
            "config_files",
            "fail",
            f"cannot be read: {'; '.join(broken)}",
            "fix the file (its syntax, or a settings key that is not a table), then rerun doctor",
            files=found,
        )
    if absent:
        return check(
            "config_files",
            "fail",
            f"no file {'; '.join(absent)}",
            cli_command(f"harness configure {profile.key}", config_path),
            files=found,
        )
    return check("config_files", "pass", f"read {', '.join(found)}", files=found)


def _result(key: str, status: str, detail: str) -> dict[str, str]:
    return {"key": key, "status": status, "detail": detail}


def setting_result(
    profile: profiles.Profile,
    setting: profiles.Setting,
    table: JsonMapping,
    context: Mapping[str, str],
) -> dict[str, str]:
    expected = setting.render(context)
    actual = table.get(setting.key)
    if setting.key in table and actual == expected:
        return _result(setting.key, "pass", "matches")
    transport = profiles.equivalent_transport(profile, setting, table, context)
    if transport is not None:
        return _result(setting.key, "pass", f"satisfied ({transport})")
    status = "warn" if setting.value == "{service_name}" else "fail"
    if setting.key not in table:
        return _result(setting.key, status, "missing")
    return _result(
        setting.key, status, f"is {shown_value(actual)}, expected {shown_value(expected)}"
    )


def _settings_detail(results: Sequence[Mapping[str, str]]) -> str:
    groups: dict[str, list[str]] = {}
    for result in results:
        detail = result["detail"]
        if detail.startswith("is "):
            groups.setdefault("different", []).append(f"{result['key']} ({detail})")
        else:
            groups.setdefault(detail, []).append(result["key"])
    matched = groups.pop("matches", [])
    parts = [f"{len(matched)} match"] if matched else []
    parts += [f"{label}: {', '.join(keys)}" for label, keys in groups.items()]
    return "; ".join(parts) or "no managed export settings"


def _configure_fix(
    profile: profiles.Profile,
    item: LoadedFile,
    probes: HarnessProbes,
    config_path: Path | None = None,
) -> str:
    root = (
        f" --root {shell_path(item.path.parent, probes.home)}" if item.spec.roots == "each" else ""
    )
    return cli_command(f"harness configure {profile.key}{root}", config_path)


def export_check(profile: profiles.Profile, item: LoadedFile, context: HarnessContext) -> Check:
    rendering = profiles.export_context(profile, context.config.collector_endpoint)
    results = [
        setting_result(profile, setting, item.table, rendering)
        for setting in profile.settings
        if setting.file == item.spec.id and setting.group == "export"
    ]
    status = worst(result["status"] for result in results)
    path = shown_path(item.path, context.probes.home)
    where = f"{path}: " if item.spec.roots == "each" else ""
    return check(
        "export_settings",
        status,
        where + _settings_detail(results),
        ""
        if status == "pass"
        else _configure_fix(profile, item, context.probes, context.config_path),
        path=path,
        settings=results,
    )


def export_checks(
    profile: profiles.Profile, files: Sequence[LoadedFile], context: HarnessContext
) -> list[Check]:
    return [export_check(profile, item, context) for item in files if not item.error]


@dataclass(frozen=True)
class _PromptSetting:
    item: LoadedFile
    setting: profiles.Setting
    wanted: profiles.SettingValue

    @property
    def state(self) -> str:
        if self.setting.key not in self.item.table:
            return "unset"
        return "on" if self.item.table[self.setting.key] == self.wanted else "other"

    def describe(self, home: Path) -> str:
        where = f"{self.setting.key} in {shown_path(self.item.path, home)}"
        if self.state == "unset":
            return f"{where} not set"
        actual = shown_value(self.item.table[self.setting.key])
        return f"{where} is {actual}, where the profile writes {shown_value(self.wanted)}"


@dataclass(frozen=True)
class _PromptFile:
    item: LoadedFile
    settings: tuple[_PromptSetting, ...]

    @property
    def exporting(self) -> bool:
        return self.settings[0].state == "on"

    @property
    def differing(self) -> list[_PromptSetting]:
        return [row for row in self.settings if row.state != "on"]


def _prompt_files(
    profile: profiles.Profile, files: Sequence[LoadedFile], rendering: Mapping[str, str]
) -> list[_PromptFile]:
    found = (
        _PromptFile(
            item,
            tuple(
                _PromptSetting(item, setting, setting.render(rendering))
                for setting in profile.settings
                if setting.group == "prompt_export" and setting.file == item.spec.id
            ),
        )
        for item in files
        if not item.error
    )
    return [prompt_file for prompt_file in found if prompt_file.settings]


def _prompt_state(prompt_files: Sequence[_PromptFile]) -> str:
    exporting = [prompt_file for prompt_file in prompt_files if prompt_file.exporting]
    if not exporting:
        return "off"
    if len(exporting) < len(prompt_files) or any(
        row.state == "unset" for prompt_file in exporting for row in prompt_file.settings
    ):
        return "partly"
    return "by_hand" if any(prompt_file.differing for prompt_file in exporting) else "on"


def _prompt_configure(
    profile: profiles.Profile,
    prompt_files: Sequence[_PromptFile],
    home: Path,
    config_path: Path | None = None,
) -> str:
    roots = "".join(
        f" --root {shell_path(prompt_file.item.path.parent, home)}"
        for prompt_file in prompt_files
        if prompt_file.differing and prompt_file.item.spec.roots == "each"
    )
    return (
        f"`{cli_command(f'harness configure {profile.key} --prompt-export{roots}', config_path)}`"
    )


def _prompt_export_enabled(
    profile: profiles.Profile, files: Sequence[LoadedFile], context: HarnessContext
) -> bool:
    rendering = profiles.export_context(profile, context.config.collector_endpoint)
    prompt_files = _prompt_files(profile, files, rendering)
    if prompt_files and _prompt_state(prompt_files) != "off":
        return True
    return (
        profile.hook_adapter == "omp"
        and context.probes.environ.get("AGENT_INTROSPECTION_OMP_PROMPT_EXPORT") == "1"
    )


def prompt_check(
    profile: profiles.Profile, files: Sequence[LoadedFile], context: HarnessContext
) -> list[Check]:
    rendering = profiles.export_context(profile, context.config.collector_endpoint)
    prompt_files = _prompt_files(profile, files, rendering)
    if not prompt_files:
        return []
    state = _prompt_state(prompt_files)
    if state == "on":
        return [check("prompt_export", "pass", "on: prompt text is exported for prompt labels")]
    home = context.probes.home
    differing = [row for prompt_file in prompt_files for row in prompt_file.differing]
    detail = "; ".join(row.describe(home) for row in differing)
    configure = _prompt_configure(profile, prompt_files, home, context.config_path)
    writes = ", ".join(
        dict.fromkeys(f"{row.setting.key} to {shown_value(row.wanted)}" for row in differing)
    )
    if state == "partly":
        exporting = [prompt_file for prompt_file in prompt_files if prompt_file.exporting]
        paths = [shown_path(prompt_file.item.path, home) for prompt_file in exporting]
        where = f"on in {', '.join(paths)}; " if len(exporting) < len(prompt_files) else ""
        switches = ", ".join(
            f"{prompt_file.settings[0].setting.key} from {path}"
            for prompt_file, path in zip(exporting, paths, strict=True)
        )
        return [
            check(
                "prompt_export",
                "warn",
                f"partly on: {where}{detail}",
                f"{configure} sets {writes}; or remove {switches} to keep prompt export off",
            )
        ]
    if state == "by_hand":
        return [
            check(
                "prompt_export",
                "info",
                f"set by hand: {detail}",
                f"keep a value you set on purpose; {configure} would set {writes}",
            )
        ]
    return [
        check(
            "prompt_export",
            "off",
            f"off: {detail}",
            f"optional: {configure} exports prompt text so `facts sync` can label prompts; "
            "the facts store keeps only the labels",
        )
    ]


def claude_hook_command(shim: Path, event: str) -> str:
    return f"/bin/sh {shlex.quote(str(shim))} claude-code {event}"


def _is_edge_claude_command(command: object, event: str) -> bool:
    return (
        isinstance(command, str)
        and "edge.mjs" in command
        and f"hook claude-code {event}" in command
    )


def _entry_runs(entry: object, matcher: str | None, command: str, event: str = "") -> bool:
    if not isinstance(entry, Mapping):
        return False
    if matcher is not None and entry.get("matcher") != matcher:
        return False
    hooks = entry.get("hooks")
    return isinstance(hooks, list) and any(
        isinstance(hook, Mapping)
        and (
            hook.get("command") == command
            or (bool(event) and _is_edge_claude_command(hook.get("command"), event))
        )
        for hook in hooks
    )


def _runs_shim(entries: object, matcher: str | None, command: str, event: str = "") -> bool:
    return isinstance(entries, list) and any(
        _entry_runs(entry, matcher, command, event) for entry in entries
    )


def claude_hooks_check(
    files: Sequence[LoadedFile], home: Path, config_path: Path | None = None
) -> Check:
    fix = f"`{cli_command('harness configure claude-code', config_path)}` (with --dry-run first)"
    settings = next((item for item in files if item.spec.format == "json" and not item.error), None)
    if settings is None:
        return check("activity_hooks", "fail", "no readable settings.json to hold the hooks", fix)
    shim = home / MANAGED_RUNTIME / SHIM
    edge_present = (home / ".local/lib/agent-introspection/edge.mjs").is_file()
    hooks = settings.document.get("hooks")
    table = cast(Mapping[str, object], hooks) if isinstance(hooks, Mapping) else {}
    missing = [
        event
        for event, matcher in CLAUDE_HOOK_EVENTS.items()
        if not _runs_shim(
            table.get(event),
            matcher,
            claude_hook_command(shim, event),
            event if edge_present else "",
        )
    ]
    if missing:
        return check(
            "activity_hooks",
            "fail",
            f"{len(missing)} of {len(CLAUDE_HOOK_EVENTS)} events do not run the managed shim: "
            + ", ".join(missing),
            fix,
        )
    return check(
        "activity_hooks", "pass", f"all {len(CLAUDE_HOOK_EVENTS)} events run the managed shim"
    )


def omp_plugin_check(home: Path, config_path: Path | None = None) -> Check:
    managed = home / MANAGED_RUNTIME / "omp"
    cmd = cli_command("harness configure omp", config_path)
    fix = f"`{cmd}` (with --dry-run first)"
    link = home / OMP_PLUGIN_LINK
    if not link.exists():
        problem = "is a broken link" if link.is_symlink() else "does not exist"
        return check("activity_hooks", "fail", f"{shown_path(link, home)} {problem}", fix)
    if link.resolve() != managed.resolve():
        return check(
            "activity_hooks",
            "fail",
            f"{shown_path(link, home)} does not resolve to {shown_path(managed, home)}",
            fix,
        )
    absent = [name for name in OMP_PLUGIN_FILES if not (managed / name).is_file()]
    if absent:
        return check("activity_hooks", "fail", f"the plugin lacks {', '.join(absent)}", fix)
    shipped = files("agent_introspection").joinpath("hook_runtime", "omp")
    stale = [
        name
        for name in OMP_PLUGIN_FILES
        if (managed / name).read_text("utf-8") != shipped.joinpath(name).read_text("utf-8")
    ]
    if stale:
        return check(
            "activity_hooks",
            "warn",
            f"the plugin is out of date: {', '.join(stale)} differ from what this CLI ships",
            f"`{cmd}` updates it",
        )
    return check("activity_hooks", "pass", f"the omp plugin links {shown_path(managed, home)}")


def pointed_config(config_path: Path | None) -> str | None:
    if config_path is None:
        return None
    selected = config_path.expanduser().resolve(strict=False)
    return None if selected == default_config_path().resolve(strict=False) else str(selected)


def cli_command(subcommand: str, config_path: Path | None = None) -> str:
    selected = pointed_config(config_path)
    prefix = (
        f"agent-introspection --config {shlex.quote(selected)}"
        if selected
        else "agent-introspection"
    )
    return f"{prefix} {subcommand}"


def pointer_check(home: Path, profile_key: str, config_path: Path | None) -> Check:
    pointer = home / MANAGED_RUNTIME / CONFIG_POINTER
    read = pointer.read_text("utf-8").strip() if pointer.is_file() else None
    expected = pointed_config(config_path)
    if read == expected:
        shown = read or f"the default {shown_path(default_config_path(), home)}"
        return check("hook_config", "pass", f"the hooks read {shown}")
    return check(
        "hook_config",
        "warn",
        f"the hooks read {read or 'the default config'}, not the one doctor checked",
        f"`{cli_command(f'harness configure {profile_key}', config_path)}` points them at it",
    )


def shim_check(home: Path, profile_key: str, config_path: Path | None = None) -> Check:
    edge_bundle = home / ".local/lib/agent-introspection/edge.mjs"
    shim = home / MANAGED_RUNTIME / SHIM
    if edge_bundle.is_file() and not shim.is_file():
        return check(
            "activity_shim",
            "pass",
            f"{shown_path(edge_bundle, home)} is installed (zero-dep edge runtime)",
        )
    cmd = cli_command(f"harness configure {profile_key}", config_path)
    fix = f"`{cmd}` installs it"
    if not shim.is_file():
        return check("activity_shim", "fail", f"{shown_path(shim, home)} does not exist", fix)
    if not os.access(shim, os.X_OK):
        return check("activity_shim", "fail", f"{shown_path(shim, home)} is not executable", fix)
    shipped = files("agent_introspection").joinpath("hook_runtime", SHIM).read_text("utf-8")
    if shim.read_text("utf-8") != shipped:
        return check(
            "activity_shim",
            "warn",
            f"{shown_path(shim, home)} differs from the shim this CLI ships",
            f"`{cmd}` updates it",
        )
    return check("activity_shim", "pass", f"{shown_path(shim, home)} is executable and current")


def _agy_hook_commands(entries: object) -> list[str]:
    if not isinstance(entries, list):
        return []
    commands: list[str] = []
    for entry in entries:
        if not isinstance(entry, Mapping):
            continue
        command = entry.get("command")
        if isinstance(command, str):
            commands.append(command)
        nested = entry.get("hooks")
        if isinstance(nested, list):
            commands.extend(
                item["command"]
                for item in nested
                if isinstance(item, Mapping) and isinstance(item.get("command"), str)
            )
    return commands


def _agy_hooks_problems(hooks_path: Path, home: Path) -> list[str]:
    if not hooks_path.is_file():
        return [f"{shown_path(hooks_path, home)} does not exist"]
    try:
        parsed = json.loads(hooks_path.read_text("utf-8"))
    except (OSError, json.JSONDecodeError):
        return [f"{shown_path(hooks_path, home)} is not valid JSON"]
    plugin_hooks = parsed.get("agy-otel") if isinstance(parsed, Mapping) else None
    if not isinstance(plugin_hooks, Mapping):
        return [f"{shown_path(hooks_path, home)} has no `agy-otel` hooks table"]
    missing = [
        event
        for event in AGY_OTEL_HOOK_EVENTS
        if not any(
            ("agy-otel" in command and f"hook --event {event}" in command)
            or ("edge.mjs" in command and f"hook agy {event}" in command)
            for command in _agy_hook_commands(plugin_hooks.get(event))
        )
    ]
    if missing:
        return [f"{shown_path(hooks_path, home)} is missing hooks for {', '.join(missing)}"]
    return []


def _agy_statusline_problems(settings_path: Path, home: Path) -> list[str]:
    if not settings_path.is_file():
        return [f"{shown_path(settings_path, home)} does not exist"]
    try:
        parsed = json.loads(settings_path.read_text("utf-8"))
    except (OSError, json.JSONDecodeError):
        return [f"{shown_path(settings_path, home)} is not valid JSON"]
    statusline = parsed.get("statusLine") if isinstance(parsed, Mapping) else None
    command = (
        statusline.get("command")
        if isinstance(statusline, Mapping)
        else statusline
        if isinstance(statusline, str)
        else None
    )
    valid_cmd = isinstance(command, str) and (
        ("agy-otel" in command and "statusline" in command)
        or ("edge.mjs" in command and "statusline agy" in command)
    )
    if not valid_cmd:
        return [f"{shown_path(settings_path, home)} statusLine does not run `agy-otel statusline`"]
    return []


def agy_otel_problems(home: Path, locate: Which = shutil.which) -> list[str]:
    problems: list[str] = []
    has_edge = (home / ".local/lib/agent-introspection/edge.mjs").is_file()
    if locate("agy-otel") is None and not has_edge:
        problems.append("`agy-otel` is not on PATH")
    plugin_dir = home / AGY_OTEL_PLUGIN_DIR
    plugin_json = plugin_dir / "plugin.json"
    if not plugin_json.is_file():
        problems.append(f"{shown_path(plugin_json, home)} does not exist")
    problems.extend(_agy_hooks_problems(plugin_dir / "hooks.json", home))
    problems.extend(_agy_statusline_problems(home / AGY_OTEL_SETTINGS, home))
    return problems


def exporter_checks(profile: profiles.Profile, probes: HarnessProbes) -> list[Check]:
    if profile.exporter != "agy-otel":
        return []
    problems = agy_otel_problems(probes.home, probes.which)
    if problems:
        return [check("exporter", "fail", "; ".join(problems), AGY_OTEL_FIX)]
    return [
        check("exporter", "pass", "agy-otel binary, plugin hooks, and statusLine are installed")
    ]


def hook_checks(
    profile: profiles.Profile,
    files: Sequence[LoadedFile],
    home: Path,
    config_path: Path | None = None,
) -> list[Check]:
    adapters: dict[str | None, Callable[[], Check]] = {
        "claude-code": partial(claude_hooks_check, files, home, config_path),
        "omp": partial(omp_plugin_check, home, config_path),
    }
    hooks = adapters.get(profile.hook_adapter)
    if hooks is None:
        return []
    return [
        *guarded("activity_hooks", hooks),
        *guarded("activity_shim", partial(shim_check, home, profile.key, config_path)),
        *guarded("hook_config", partial(pointer_check, home, profile.key, config_path)),
    ]


def telemetry_counts(run: facts.SqlRunner, services: Sequence[str]) -> dict[str, dict[str, int]]:
    counts = {service: {"spans": 0, "logs": 0, "last_seen": 0} for service in services}
    if not services:
        return counts
    raw_services = service_names_with_aliases(services)
    output = run(
        _TELEMETRY_SQL.format(
            spans=".".join(preflight.SPAN_TABLE),
            logs=".".join(preflight.LOG_TABLE),
            span_service=canonical_service_sql("serviceName"),
            log_service=canonical_service_sql("resource.`service.name`::String"),
            services=", ".join(map(facts.sql_string, raw_services)),
            days=LAST_SEEN_DAYS,
        )
    )
    for row in map(json.loads, filter(None, output.splitlines())):
        canonical = canonical_service_name(str(row["service"]))
        entry = counts.get(canonical)
        if entry is not None and row["source"] in ("spans", "logs"):
            entry[str(row["source"])] += int(row["rows_24h"])
            entry["last_seen"] = max(entry["last_seen"], int(row["last_seen"]))
    return counts


def telemetry_check(profile: profiles.Profile, context: HarnessContext) -> Check:
    telemetry = context.telemetry
    if telemetry.skipped:
        return check("telemetry", "info", f"not counted: {telemetry.skipped}")
    if telemetry.error:
        return check(
            "telemetry",
            "fail",
            f"the telemetry query raised {telemetry.error}",
            "see the signoz check for ClickHouse access",
        )
    empty = {"spans": 0, "logs": 0, "last_seen": 0}
    counts = {
        service: telemetry.counts.get(service, empty)
        for service in profile.registry_keys
        if service in context.enabled
    }
    rows = sum(entry["spans"] + entry["logs"] for entry in counts.values())
    last = max((entry["last_seen"] for entry in counts.values()), default=0)
    seen = f"last seen {age(context.now - last)} ago" if last else f"none in {LAST_SEEN_DAYS} days"
    per_service = ", ".join(
        f"{service} {entry['spans']} spans {entry['logs']} logs"
        for service, entry in counts.items()
    )
    if rows:
        return check("telemetry", "pass", f"24 h: {per_service}; {seen}", services=counts)
    return check(
        "telemetry",
        "warn",
        f"no rows in 24 h; {seen}",
        f"{profile.title} is idle or its export is off: check export_settings, use "
        f"{profile.title} once, then rerun doctor",
        services=counts,
    )


def hook_divergence_counts(run: facts.SqlRunner) -> dict[str, int]:
    metrics = {
        "omp_spans": 0,
        "omp_hooks": 0,
        "omp_prompts": 0,
        "cc_spans": 0,
        "cc_hooks": 0,
        "cc_hook_only_sessions": 0,
    }
    output = run(
        _DIVERGENCE_SQL.format(
            spans=".".join(preflight.SPAN_TABLE),
            logs=".".join(preflight.LOG_TABLE),
            database=facts.DATABASE,
        )
    )
    for row in map(json.loads, filter(None, output.splitlines())):
        key = str(row.get("metric", ""))
        if key in metrics:
            metrics[key] = int(row.get("n", 0))
    return metrics


def host_resource_counts(
    run: facts.SqlRunner, services: Sequence[str]
) -> dict[str, dict[str, int]]:
    counts = {service: {"total_spans": 0, "with_host": 0} for service in services}
    if not services:
        return counts
    raw_services = service_names_with_aliases(services)
    output = run(
        _HOST_RESOURCE_SQL.format(
            spans=".".join(preflight.SPAN_TABLE),
            span_service=canonical_service_sql("serviceName"),
            services=", ".join(map(facts.sql_string, raw_services)),
        )
    )
    for row in map(json.loads, filter(None, output.splitlines())):
        canonical = canonical_service_name(str(row.get("service", "")))
        entry = counts.get(canonical)
        if entry is not None:
            entry["total_spans"] += int(row.get("total_spans", 0))
            entry["with_host"] += int(row.get("with_host", 0))
    return counts


def _omp_divergence_check(
    div: Mapping[str, int],
    *,
    prompt_export_enabled: bool = True,
    config_path: Path | None = None,
) -> Check:
    spans = div.get("omp_spans", 0)
    hooks_n = div.get("omp_hooks", 0)
    prompts = div.get("omp_prompts", 0)
    if spans > 0 and hooks_n == 0:
        return check(
            "hook_otel_parity",
            "warn",
            f"oh-my-pi emitted {spans} spans in 24 h but 0 hook events",
            "check the omp activity plugin link and rerun "
            f"`{cli_command('harness configure omp', config_path)}`",
            spans_24h=spans,
            hooks_24h=hooks_n,
        )
    if spans > 0 and prompts == 0:
        if not prompt_export_enabled:
            return check(
                "hook_otel_parity",
                "pass",
                f"24 h: {spans} spans, {hooks_n} hooks (prompt export off)",
            )
        return check(
            "hook_otel_parity",
            "warn",
            f"oh-my-pi emitted {spans} spans in 24 h but 0 omp.user_prompt logs",
            "set AGENT_INTROSPECTION_OTLP_LOGS_ENDPOINT or [hooks] otlp_logs_endpoint "
            "and update the omp activity plugin",
            spans_24h=spans,
            hooks_24h=hooks_n,
            prompts_24h=prompts,
        )
    return check(
        "hook_otel_parity",
        "pass",
        f"24 h: {spans} spans, {hooks_n} hooks, {prompts} prompts",
    )


def _claude_divergence_check(div: Mapping[str, int], *, config_path: Path | None = None) -> Check:
    spans = div.get("cc_spans", 0)
    hooks_n = div.get("cc_hooks", 0)
    hook_only = div.get("cc_hook_only_sessions", 0)
    if hook_only > 0:
        return check(
            "hook_otel_parity",
            "warn",
            f"{hook_only} Claude Code session(s) emitted hooks in 24 h with 0 OTel spans",
            "check CLAUDE_CODE_ENABLE_TELEMETRY and OTEL_*_EXPORTER in alternate/repl envs",
            hook_only_sessions_24h=hook_only,
        )
    if spans > 0 and hooks_n == 0:
        return check(
            "hook_otel_parity",
            "warn",
            f"claude-code emitted {spans} spans in 24 h but 0 hook events",
            f"run `{cli_command('harness configure claude-code', config_path)}`",
            spans_24h=spans,
            hooks_24h=hooks_n,
        )
    return check("hook_otel_parity", "pass", f"24 h: {spans} spans, {hooks_n} hooks")


def hook_divergence_check(
    profile: profiles.Profile,
    context: HarnessContext,
    *,
    prompt_export_enabled: bool = True,
) -> list[Check]:
    if profile.hook_adapter not in ("omp", "claude-code"):
        return []
    telemetry = context.telemetry
    if telemetry.skipped:
        return [check("hook_otel_parity", "info", f"not checked: {telemetry.skipped}")]
    if telemetry.error:
        return [check("hook_otel_parity", "info", "not checked: see the telemetry check")]
    if telemetry.divergence_error:
        return [
            check(
                "hook_otel_parity",
                "warn",
                f"not checked: telemetry query failed ({telemetry.divergence_error})",
                f"run `{cli_command('facts install', context.config_path)}` or check ClickHouse "
                "health, then rerun doctor",
            )
        ]
    if profile.hook_adapter == "omp":
        return [
            _omp_divergence_check(
                telemetry.divergence,
                prompt_export_enabled=prompt_export_enabled,
                config_path=context.config_path,
            )
        ]
    return [_claude_divergence_check(telemetry.divergence, config_path=context.config_path)]


def otel_host_resource_check(profile: profiles.Profile, context: HarnessContext) -> Check:
    telemetry = context.telemetry
    if telemetry.skipped:
        return check("otel_host_resource", "info", f"not checked: {telemetry.skipped}")
    if telemetry.error:
        return check("otel_host_resource", "info", "not checked: see the telemetry check")
    if telemetry.host_resources_error:
        return check(
            "otel_host_resource",
            "warn",
            f"not checked: telemetry query failed ({telemetry.host_resources_error})",
            "check ClickHouse and SigNoz tables, then rerun doctor",
        )
    missing = [
        service
        for service in profile.registry_keys
        if service in context.enabled
        and (entry := telemetry.host_resources.get(service)) is not None
        and entry["total_spans"] > 0
        and entry["with_host"] == 0
    ]
    if missing:
        return check(
            "otel_host_resource",
            "warn",
            f"missing host.name OTel resource attribute on: {', '.join(missing)}",
            "set OTEL_RESOURCE_ATTRIBUTES=host.name=<hostname> in the harness environment",
            missing_services=missing,
        )
    return check("otel_host_resource", "pass", "host.name resource attribute present or idle")


def harness_checks(profile: profiles.Profile, context: HarnessContext) -> list[Check]:
    files: list[LoadedFile] = []

    def config_files() -> Check:
        files.extend(load_files(profile, context))
        return files_check(profile, files, context.probes, context.config_path)

    home = context.probes.home
    return [
        *guarded(
            "binary",
            lambda: binary_check(profile, context.probes, context.config_path),
            harness=profile.key,
        ),
        *guarded("config_files", config_files, harness=profile.key),
        *guarded(
            "export_settings", lambda: export_checks(profile, files, context), harness=profile.key
        ),
        *guarded(
            "prompt_export", lambda: prompt_check(profile, files, context), harness=profile.key
        ),
        *(
            {**item, "harness": profile.key}
            for item in hook_checks(profile, files, home, context.config_path)
        ),
        *(
            guarded(
                "exporter", lambda: exporter_checks(profile, context.probes), harness=profile.key
            )
            if profile.exporter
            else ()
        ),
        *guarded("telemetry", lambda: telemetry_check(profile, context), harness=profile.key),
        *guarded(
            "hook_otel_parity",
            lambda: hook_divergence_check(
                profile,
                context,
                prompt_export_enabled=_prompt_export_enabled(profile, files, context),
            ),
            harness=profile.key,
        ),
        *guarded(
            "otel_host_resource",
            lambda: otel_host_resource_check(profile, context),
            harness=profile.key,
        ),
    ]
