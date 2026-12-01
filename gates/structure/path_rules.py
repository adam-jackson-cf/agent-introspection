from __future__ import annotations

import re
from collections.abc import Iterator

from gates.proof.settings import matches
from gates.structure.finding import Finding
from gates.structure.scope import Scope
from gates.structure.settings import Settings

NAME = "NAME.conventions"
PLACEMENT = "STRUCT.folder-placement"
_SEPARATORS = re.compile(r"[_.\-]+")
_CASE_BOUNDARY = re.compile(r"(?<=[a-z0-9])(?=[A-Z])|(?<=[A-Z])(?=[A-Z][a-z])")
_VERSION = re.compile(r"(?<![A-Za-z0-9])v\d+(?![A-Za-z0-9])")
_STANDALONE_VERSION = re.compile(r"^v\d+$")
_VERSION_TOKEN = re.compile(r"[-_.]?(?<![A-Za-z0-9])v\d+(?![A-Za-z0-9])")
_JOINERS = {"kebab-case": "-", "snake_case": "_", "lowercase": "_"}


def name_tokens(name: str) -> list[str]:
    return [
        token.lower()
        for part in _SEPARATORS.split(name)
        for token in _CASE_BOUNDARY.split(part)
        if token
    ]


def name_stem(name: str) -> str:
    if name.startswith("."):
        return "." + name[1:].split(".", 1)[0]
    return name.split(".", 1)[0]


def repeats_parent(parent: str, child: str) -> bool:
    parent_tokens, child_tokens = name_tokens(parent), name_tokens(child)
    width = len(parent_tokens)
    if not width:
        return False
    return any(
        child_tokens[start : start + width] == parent_tokens
        for start in range(len(child_tokens) - width + 1)
    )


def unversioned(name: str) -> str | None:
    if _STANDALONE_VERSION.match(name) or not _VERSION.search(name):
        return None
    return _VERSION_TOKEN.sub("", name).strip("-_.") or "<behaviour-name>"


def _is_plural(token: str) -> bool:
    return token.endswith("s") and not token.endswith(("ss", "us", "is"))


def _finding(path: str, rule: str, check: str, problem: str, fix: str) -> Finding:
    return Finding(path=path, line=0, rule=rule, check=check, problem=problem, fix=fix)


def _version_finding(segment_path: str, name: str) -> Iterator[Finding]:
    corrected = unversioned(name)
    if corrected is not None:
        yield _finding(
            segment_path,
            NAME,
            "version",
            f"'{name}' carries a version token",
            f"rename it to '{corrected}'; versions live only in <name>/v<N> folders or files",
        )


def _repeat_finding(segment_path: str, parent: str, name: str) -> Iterator[Finding]:
    if parent and repeats_parent(parent, name):
        yield _finding(
            segment_path,
            NAME,
            "child-repeats-parent",
            f"'{name}' repeats its parent '{parent}'",
            f"drop the '{parent}' tokens from the name",
        )


def _directory_findings(settings: Settings, segment_path: str, parent: str) -> Iterator[Finding]:
    name = segment_path.rsplit("/", 1)[-1]
    if name in settings.banned_words:
        yield _finding(
            segment_path,
            PLACEMENT,
            "grab-bag",
            f"directory '{name}' is a grab-bag folder",
            "move each file under its one owner, or shared code into the lowest tier that "
            "reads it, in a folder named for its content",
        )
    tokens = name_tokens(name)
    if tokens and _is_plural(tokens[-1]) and tokens[-1] not in settings.catalogue_plurals:
        yield _finding(
            segment_path,
            NAME,
            "plural",
            f"directory '{name}' is plural",
            f"rename it to the singular '{name[:-1]}', or have the owner add '{tokens[-1]}' "
            "to [structure].catalogue_plurals when it holds a catalogue of named items",
        )
    yield from _version_finding(segment_path, name)
    yield from _repeat_finding(segment_path, parent, name)


def _casing_finding(settings: Settings, path: str, stem: str) -> Iterator[Finding]:
    for pattern, casing in sorted(settings.casing.items()):
        if matches(path, [pattern]) and not re.fullmatch(settings.casing_patterns[casing], stem):
            joiner = _JOINERS.get(casing, "-")
            yield _finding(
                path,
                NAME,
                "casing",
                f"'{stem}' is not {casing}",
                f"rename it to '{joiner.join(name_tokens(stem))}'",
            )


def _file_findings(settings: Settings, path: str, parent: str) -> Iterator[Finding]:
    name = path.rsplit("/", 1)[-1]
    if settings.is_fixed(name):
        return
    stem = name_stem(name)
    if stem in settings.banned_words:
        yield _finding(
            path,
            NAME,
            "banned-word",
            f"'{stem}' is a banned word",
            "rename it with a plain domain word for what it holds or does",
        )
    yield from _version_finding(path, stem)
    yield from _casing_finding(settings, path, stem)
    if name not in settings.repeat_exempt_files:
        yield from _repeat_finding(path, parent, stem)


def _new_segments(scope: Scope, path: str) -> Iterator[tuple[int, str, str]]:
    parts = path.split("/")
    for index in range(len(parts)):
        segment_path = "/".join(parts[: index + 1])
        if scope.is_new(segment_path):
            yield index, segment_path, parts[index - 1] if index else ""


def naming_findings(settings: Settings, scope: Scope) -> set[Finding]:
    findings: set[Finding] = set()
    for path in scope.judged:
        last = path.count("/")
        for index, segment_path, parent in _new_segments(scope, path):
            if index == last:
                findings.update(_file_findings(settings, path, parent))
            else:
                findings.update(_directory_findings(settings, segment_path, parent))
    return findings


def _owned_by_map(settings: Settings, path: str) -> bool:
    if "/" not in path and settings.is_fixed(path):
        return True
    return any(
        path.startswith(key) if key.endswith("/") else path == key for key in settings.owners
    )


def _owner_finding(settings: Settings, path: str) -> Iterator[Finding]:
    if not _owned_by_map(settings, path):
        folders = ", ".join(sorted(key for key in settings.owners if key.endswith("/")))
        yield _finding(
            path,
            PLACEMENT,
            "owner",
            "no [structure].owners entry owns this path",
            f"move it under its owner folder ({folders}) or have the owner map it in "
            "[structure].owners",
        )


def _skill_findings(settings: Settings, path: str, head: frozenset[str]) -> Iterator[Finding]:
    layout = settings.skill_layout
    if not path.startswith(f"{layout.root}/"):
        return
    skill, _, inner = path[len(layout.root) + 1 :].partition("/")
    allowed = " | ".join(layout.files)
    if not inner or not matches(inner, layout.files):
        yield _finding(
            path,
            PLACEMENT,
            "skill-layout",
            f"'{inner or skill}' is outside the skill layout",
            f"move it to {layout.root}/<kebab-name>/ as one of: {allowed}",
        )
    if inner and f"{layout.root}/{skill}/{layout.marker}" not in head:
        yield _finding(
            path,
            PLACEMENT,
            "instance-marker",
            f"skill folder '{skill}' has no {layout.marker}",
            f"add {layout.root}/{skill}/{layout.marker} with the skill's metadata",
        )


def placement_findings(settings: Settings, scope: Scope) -> set[Finding]:
    head = frozenset(scope.head_paths)
    findings: set[Finding] = set()
    for path in scope.judged:
        findings.update(_owner_finding(settings, path))
        findings.update(_skill_findings(settings, path, head))
    return findings
