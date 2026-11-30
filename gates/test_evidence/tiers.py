#!/usr/bin/env python3
from __future__ import annotations

import subprocess
import sys
from collections.abc import Mapping
from dataclasses import dataclass
from pathlib import Path
from typing import Any

from gates.process import run_command
from gates.proof import settings

RULE = "TEST.tier-selectors"
DEFERRED_TIER = "deferred"
COLLECT_TIMEOUT_SECONDS = 300
NO_TESTS_COLLECTED = 5
_VALUED_FLAGS = ("--tier", "--proofs", "--deferred-file")


@dataclass(frozen=True)
class Arguments:
    tiers: dict[str, str]
    paths: list[str]
    proofs: Path
    deferred_files: list[str]


@dataclass(frozen=True)
class Deferred:
    test_ids: list[str]
    files: list[str]


def _pytest(arguments: list[str]) -> subprocess.CompletedProcess[str]:
    return run_command(
        [sys.executable, "-m", "pytest", *arguments], Path.cwd(), COLLECT_TIMEOUT_SECONDS
    )


def listed_ids(output: str) -> list[str]:
    listing = output.split("\n\n", 1)[0]
    return [line for line in listing.splitlines() if "::" in line]


def collect(selector: str | None, paths: list[str]) -> tuple[list[str], str | None]:
    arguments = ["--collect-only", "-q", "-p", "no:cacheprovider", *paths]
    if selector is not None:
        arguments += ["-m", selector]
    completed = _pytest(arguments)
    ids = listed_ids(completed.stdout)
    if completed.returncode not in {0, NO_TESTS_COLLECTED}:
        return ids, completed.stdout[-2000:] + completed.stderr[-2000:]
    return ids, None


def _tier(value: str) -> tuple[str, str]:
    name, separator, selector = value.partition("=")
    if not separator or not name or not selector:
        raise ValueError(f"--tier needs NAME=SELECTOR, got {value!r}")
    return name, selector


def parse_arguments(arguments: list[str]) -> Arguments:
    values: dict[str, list[str]] = {flag: [] for flag in _VALUED_FLAGS}
    paths: list[str] = []
    index = 0
    while index < len(arguments):
        if arguments[index] in values and index + 1 < len(arguments):
            values[arguments[index]].append(arguments[index + 1])
            index += 2
        else:
            paths.append(arguments[index])
            index += 1
    tiers = dict(_tier(value) for value in values["--tier"])
    if len(tiers) < 2:
        raise ValueError("pass every tier as --tier NAME=SELECTOR (at least two)")
    if len(values["--proofs"]) != 1:
        raise ValueError("pass the proofs file holding deferral approvals once as --proofs FILE")
    return Arguments(tiers, paths, Path(values["--proofs"][0]), values["--deferred-file"])


def tier_problems(selected: dict[str, list[str]], everything: list[str]) -> list[str]:
    problems: list[str] = []
    owners: dict[str, list[str]] = {}
    for tier, ids in selected.items():
        if not ids:
            problems.append(
                f"{RULE}: tier {tier} selects no tests; tag tests for it or drop the tier"
            )
        for test_id in ids:
            owners.setdefault(test_id, []).append(tier)
    for test_id in everything:
        tiers = owners.get(test_id, [])
        file = test_id.split("::", 1)[0]
        if not tiers:
            problems.append(
                f"{file}: {RULE}: {test_id} is selected by no tier; tag it so exactly one "
                "selector matches"
            )
        elif len(tiers) > 1:
            problems.append(
                f"{file}: {RULE}: {test_id} is selected by {', '.join(tiers)}; make the "
                "selectors disjoint"
            )
    files: dict[str, set[str]] = {}
    for tier, ids in selected.items():
        for test_id in ids:
            files.setdefault(test_id.split("::", 1)[0], set()).add(tier)
    problems.extend(
        f"{file}: {RULE}: holds tests of tiers {', '.join(sorted(tiers))}; move the tests of "
        "one tier into their own file so each file has one tier"
        for file, tiers in sorted(files.items())
        if len(tiers) > 1
    )
    return problems


def _names(identifier: str) -> set[str]:
    return {identifier, identifier.partition("[")[0], identifier.split("::", 1)[0]}


def deferral_problems(deferred: Deferred, document: Mapping[str, Any], shown: str) -> list[str]:
    approved = settings.approved_paths(document, RULE)
    problems = [
        f"{test_id.split('::', 1)[0]}: {RULE}: {test_id} is deferred but no {RULE} "
        f"[[exception]] in {shown} names its test ID or file; add an owner-approved exception "
        f'with path = "{test_id}", or drop the deferred tag'
        for test_id in [*deferred.test_ids, *deferred.files]
        if not _names(test_id) & approved
    ]
    named = {name for test_id in deferred.test_ids for name in _names(test_id)}
    named.update(deferred.files)
    paths = [entry.get("path") for entry in settings.exceptions(document, RULE)]
    problems.extend(
        f"{shown}: {RULE}: exception path {path} names no test the deferred selector collects; "
        "point it at a deferred test ID or file, or remove the exception"
        for path in paths
        if path not in named
    )
    return problems


def _deferral_check(arguments: Arguments, selected: dict[str, list[str]]) -> list[str]:
    try:
        document = settings.read_proofs(arguments.proofs, str(arguments.proofs))
    except settings.SettingsError as error:
        return [f"{RULE}: {error}"]
    deferred = Deferred(selected.get(DEFERRED_TIER, []), arguments.deferred_files)
    return deferral_problems(deferred, document, str(arguments.proofs))


def main(argv: list[str]) -> int:
    try:
        arguments = parse_arguments(argv)
    except ValueError as error:
        print(f"{RULE}: {error}", file=sys.stderr)
        return 2
    everything, failure = collect(None, arguments.paths)
    problems = [f"{RULE}: collection failed: {failure}"] if failure else []
    if not everything:
        problems.append(f"{RULE}: the test runner collected no tests; fix collection")
    selected: dict[str, list[str]] = {}
    for name, selector in arguments.tiers.items():
        selected[name], failure = collect(selector, arguments.paths)
        if failure:
            problems.append(f"{RULE}: tier {name} ({selector}) failed to collect: {failure}")
    problems.extend(tier_problems(selected, everything))
    problems.extend(_deferral_check(arguments, selected))
    for problem in problems:
        print(problem, file=sys.stderr)
    counts = ", ".join(f"{name} {len(ids)}" for name, ids in selected.items())
    print(
        f"gates.test_evidence.tiers: {len(everything)} tests ({counts}), "
        f"{len(problems)} violations",
        file=sys.stderr,
    )
    return 1 if problems else 0


if __name__ == "__main__":
    raise SystemExit(main(sys.argv[1:]))
