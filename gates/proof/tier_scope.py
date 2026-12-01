from __future__ import annotations

import ast
import itertools
import re
from collections.abc import Iterable, Mapping
from dataclasses import dataclass

_SELECTOR = re.compile(
    r"""^(?P<tier>[a-z][a-z0-9]*)_tier=(?P<quote>['"])(?P<expr>.*)(?P=quote)$""", re.MULTILINE
)
_ASSIGNMENT = re.compile(r"^(?P<name>[A-Za-z_]\w*)=(?P<value>.*)$")
_FUNCTION = re.compile(r"^(?P<name>[A-Za-z_][\w-]*)\(\)\s*\{(?P<rest>.*)$")
_BRANCH = re.compile(r"^\s*(?P<labels>[A-Za-z0-9_-]+(?:\s*\|\s*[A-Za-z0-9_-]+)*)\)\s*$")
_WORD = re.compile(r"[A-Za-z_][\w-]*")
_CONTINUATION = re.compile(r"\\\n[ \t]*")
_DISPATCH = re.compile(r"(?<=[\w-])\$\{?[A-Za-z_]\w*\}?")
_RUNNER = re.compile(r"\bpytest\b")
_FILTERS = frozenset({
    "branches",
    "branches-ignore",
    "paths",
    "paths-ignore",
    "tags",
    "tags-ignore",
})
_EVENTS = ("push", "pull_request")
DEFERRED = "deferred"
REQUIRED_TIERS = ("t1", "t2")


class SelectorError(ValueError):
    pass


@dataclass(frozen=True)
class Entrypoint:
    selectors: dict[str, str]
    mode_tiers: dict[str, set[str]]


def _evaluate(node: ast.AST, markers: Mapping[str, bool]) -> bool:
    if isinstance(node, ast.Expression):
        return _evaluate(node.body, markers)
    if isinstance(node, ast.Name):
        return markers[node.id]
    if isinstance(node, ast.UnaryOp) and isinstance(node.op, ast.Not):
        return not _evaluate(node.operand, markers)
    if isinstance(node, ast.BoolOp):
        values = [_evaluate(value, markers) for value in node.values]
        return all(values) if isinstance(node.op, ast.And) else any(values)
    raise SelectorError(f"unsupported selector syntax {ast.dump(node)}")


def _parse(expression: str) -> ast.Expression:
    try:
        return ast.parse(expression, mode="eval")
    except SyntaxError as error:
        raise SelectorError(f"cannot parse selector '{expression}'") from error


def _describe(markers: Mapping[str, bool]) -> str:
    present = [name for name, value in markers.items() if value]
    absent = [f"not {name}" for name, value in markers.items() if not value]
    return " and ".join([*present, *absent]) or "nothing"


def uncovered(selectors: Mapping[str, str]) -> list[str]:
    trees = {tier: _parse(expression) for tier, expression in selectors.items()}
    names = sorted({
        node.id for tree in trees.values() for node in ast.walk(tree) if isinstance(node, ast.Name)
    })
    found: list[str] = []
    for values in itertools.product((True, False), repeat=len(names)):
        markers = dict(zip(names, values, strict=True))
        if DEFERRED in trees and _evaluate(trees[DEFERRED], markers):
            continue
        if not any(_evaluate(trees[tier], markers) for tier in REQUIRED_TIERS):
            found.append(_describe(markers))
    return found


def _functions(lines: list[str]) -> dict[str, str]:
    functions: dict[str, str] = {}
    current: str | None = None
    for line in lines:
        match = _FUNCTION.match(line)
        if current is None and match is not None:
            rest = match["rest"].strip()
            functions[match["name"]] = rest
            current = None if rest.endswith("}") else match["name"]
        elif current is not None and line.startswith("}"):
            current = None
        elif current is not None:
            functions[current] += "\n" + line
    return functions


def _branches(lines: list[str]) -> dict[str, str]:
    branches: dict[str, str] = {}
    labels: list[str] = []
    for line in lines:
        match = _BRANCH.match(line)
        if match is not None:
            labels = [label.strip() for label in match["labels"].split("|")]
        elif line.strip() == ";;":
            labels = []
        else:
            for label in labels:
                dispatched = _DISPATCH.sub(label, line)
                branches[label] = branches.get(label, "") + "\n" + dispatched
    return branches


def _expand(text: str, functions: Mapping[str, str]) -> str:
    seen: set[str] = set()
    pending = [text]
    expanded: list[str] = []
    while pending:
        chunk = pending.pop()
        expanded.append(chunk)
        for name in _WORD.findall(chunk):
            if name in functions and name not in seen:
                seen.add(name)
                pending.append(functions[name])
    return "\n".join(expanded)


def _references(text: str, names: Iterable[str]) -> bool:
    return any(re.search(rf"\$\{{?{re.escape(name)}\b", text) for name in names)


def _aliases(lines: list[str], tier: str) -> set[str]:
    names = {f"{tier}_tier"}
    for line in lines:
        match = _ASSIGNMENT.match(line)
        if match is not None and _references(match["value"], names):
            names.add(match["name"])
    return names


def _runs(text: str, names: set[str]) -> bool:
    return any(_RUNNER.search(line) and _references(line, names) for line in text.splitlines())


def read_entrypoint(text: str) -> Entrypoint:
    lines = _CONTINUATION.sub(" ", text).splitlines()
    selectors = {match["tier"]: match["expr"] for match in _SELECTOR.finditer(text)}
    functions = _functions(lines)
    aliases = {tier: _aliases(lines, tier) for tier in selectors}
    mode_tiers = {
        mode: {tier for tier, names in aliases.items() if _runs(_expand(body, functions), names)}
        for mode, body in _branches(lines).items()
    }
    return Entrypoint(selectors, mode_tiers)


def _filtered(value: object) -> bool:
    return isinstance(value, dict) and bool(_FILTERS & {str(key) for key in value})


def missing_events(workflow: Mapping[str, object]) -> list[str]:
    triggers = workflow.get("on", workflow.get("True"))
    if isinstance(triggers, str):
        triggers = {triggers: None}
    if isinstance(triggers, list):
        triggers = dict.fromkeys(str(item) for item in triggers)
    events = triggers if isinstance(triggers, dict) else {}
    return [event for event in _EVENTS if event not in events or _filtered(events[event])]
