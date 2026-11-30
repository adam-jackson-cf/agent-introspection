#!/usr/bin/env python3
from __future__ import annotations

import argparse
import re
import shlex
import sys
from collections.abc import Sequence
from dataclasses import dataclass, field
from fnmatch import fnmatchcase
from pathlib import Path

import yaml

from gates.proof.settings import SettingsError, load_proofs
from gates.proof.tier_scope import (
    DEFERRED,
    REQUIRED_TIERS,
    Entrypoint,
    SelectorError,
    missing_events,
    read_entrypoint,
    uncovered,
)

_PARITY = "GATE.parity"
_SELF_CHECK = "GATE.self-check"
_ARGUMENT = re.compile(r"^[A-Za-z0-9_./=-]+$")
_HOOK_MODES = re.compile(r"^hook_modes=\((?P<modes>[^)]*)\)$", re.MULTILINE)
_BRANCH = re.compile(r"^\s*(?P<labels>[A-Za-z0-9_-]+(?:\s*\|\s*[A-Za-z0-9_-]+)*)\)\s*$")
_SHELLS = ("bash", "sh")
_WORKFLOWS = ".github/workflows"

type Jobs = dict[str, object]


@dataclass
class Gate:
    root: Path
    proofs: dict[str, object]
    problems: list[str] = field(default_factory=list)
    ci_modes: set[str] = field(default_factory=set)

    def fail(self, path: str, rule: str, problem: str, fix: str) -> None:
        self.problems.append(f"{(self.root / path).as_posix()}: {rule}: {problem}; {fix}")


def _yaml(path: Path) -> dict[str, object]:
    data = yaml.safe_load(path.read_text(encoding="utf-8")) or {}
    if not isinstance(data, dict):
        raise ValueError(f"{path} is not a YAML mapping")
    return {str(key): value for key, value in data.items()}


def _claims(gate: Gate) -> list[dict[str, object]]:
    claims = gate.proofs.get("claim", [])
    return (
        [claim for claim in claims if isinstance(claim, dict)] if isinstance(claims, list) else []
    )


def _points(claim: dict[str, object]) -> list[dict[str, str]]:
    points = claim.get("enforced_by", [])
    if not isinstance(points, list):
        return []
    return [
        {str(key): str(value) for key, value in point.items()}
        for point in points
        if isinstance(point, dict)
    ]


def _all_points(gate: Gate) -> list[dict[str, str]]:
    return [point for claim in _claims(gate) for point in _points(claim)]


def _covers_self_check(claim: dict[str, object]) -> bool:
    rules = claim.get("rules")
    return isinstance(rules, list) and any(fnmatchcase(_SELF_CHECK, str(rule)) for rule in rules)


def _steps(job: object) -> list[dict[str, object]]:
    steps = job.get("steps", []) if isinstance(job, dict) else []
    return [step for step in steps if isinstance(step, dict)] if isinstance(steps, list) else []


def _tokens(command: str) -> list[str] | None:
    try:
        tokens = shlex.split(command)
    except ValueError:
        return None
    if len(tokens) > 1 and tokens[0] in _SHELLS:
        tokens = tokens[1:]
    if not tokens or not all(_ARGUMENT.match(token) for token in tokens):
        return None
    return [tokens[0].removeprefix("./"), *tokens[1:]]


def _invocation(command: str, entrypoint: str) -> list[str] | None:
    tokens = _tokens(command)
    return tokens if tokens is not None and tokens[0] == entrypoint else None


def _mode(command: str, entrypoint: str) -> str | None:
    tokens = _invocation(command, entrypoint)
    return tokens[1] if tokens is not None and len(tokens) == 2 else None


def _modes(gate: Gate, entrypoint: str) -> set[str]:
    modes: set[str] = set()
    for line in (gate.root / entrypoint).read_text(encoding="utf-8").splitlines():
        match = _BRANCH.match(line)
        if match is not None:
            modes.update(label.strip() for label in match["labels"].split("|"))
    return modes


def _hooks(config: dict[str, object]) -> list[dict[str, object]]:
    repos = config.get("repos", [])
    return [
        hook
        for repo in (repos if isinstance(repos, list) else [])
        if isinstance(repo, dict)
        for hook in repo.get("hooks", [])
        if isinstance(hook, dict)
    ]


def _check_hook_file(gate: Gate, path: str, entrypoint: str, refs: set[str]) -> None:
    for hook in _hooks(_yaml(gate.root / path)):
        command = _invocation(str(hook.get("entry", "")), entrypoint)
        hook_id = hook.get("id")
        if command is None or shlex.join(command) not in refs:
            gate.fail(
                path,
                _PARITY,
                f"hook {hook_id} runs '{hook.get('entry')}' outside {' or '.join(sorted(refs))}",
                f"move it into {entrypoint} so CI runs the same check",
            )
            continue
        if hook.get("pass_filenames") is not False or hook.get("always_run") is not True:
            gate.fail(
                path,
                _PARITY,
                f"hook {hook_id} does not run on every commit over the whole repo",
                "set pass_filenames: false and always_run: true",
            )
        if any(key in hook for key in ("files", "exclude", "types", "types_or")):
            gate.fail(path, _PARITY, f"hook {hook_id} filters files", "remove its file filters")


def _workflows(gate: Gate) -> dict[str, Jobs]:
    folder = gate.root / _WORKFLOWS
    if not folder.is_dir():
        return {}
    files = sorted(path for pattern in ("*.yml", "*.yaml") for path in folder.glob(pattern))
    workflows: dict[str, Jobs] = {}
    for path in files:
        jobs = _yaml(path).get("jobs", {})
        if isinstance(jobs, dict):
            workflows[path.relative_to(gate.root).as_posix()] = {str(k): v for k, v in jobs.items()}
    return workflows


def _needs(job: object) -> list[str]:
    needs = job.get("needs") if isinstance(job, dict) else None
    needs = [needs] if isinstance(needs, str) else needs
    return [str(need) for need in needs] if isinstance(needs, list) else []


def _job_mode(job: object, entrypoint: str) -> str | None:
    runs = [str(step["run"]).strip() for step in _steps(job) if "run" in step]
    return _mode(runs[0], entrypoint) if len(runs) == 1 else None


def _check_aggregate(gate: Gate, path: str, name: str, job: dict[str, object]) -> None:
    if "always()" not in str(job.get("if", "")):
        gate.fail(path, _PARITY, f"aggregate {name} skips after a failed tier", "add if: always()")
    script = "\n".join(str(step.get("run", "")) for step in _steps(job))
    for need in _needs(job):
        check = f'test "${{{{ needs.{need}.result }}}}" = success'
        if check not in script:
            gate.fail(
                path,
                _PARITY,
                f"aggregate {name} does not fail when {need} fails, is cancelled or skipped",
                f"add the step line {check}",
            )


def _check_jobs(gate: Gate, workflows: dict[str, Jobs], entrypoint: str, modes: set[str]) -> None:
    for path, jobs in workflows.items():
        for name, job in jobs.items():
            if _needs(job):
                _check_aggregate(gate, path, name, job if isinstance(job, dict) else {})
                continue
            mode = _job_mode(job, entrypoint)
            if mode is None:
                gate.fail(
                    path,
                    _PARITY,
                    f"job {name} does not run exactly one unmasked {entrypoint} step",
                    f"make its only run step 'bash {entrypoint} <mode>'",
                )
            elif mode not in modes:
                gate.fail(
                    path,
                    _PARITY,
                    f"job {name} runs mode {mode}, which {entrypoint} does not declare",
                    f"call a mode {entrypoint} handles ({', '.join(sorted(modes))})",
                )


def _status_modes(jobs: Jobs, status: str, entrypoint: str) -> list[str] | None:
    if status not in jobs:
        return None
    names = _needs(jobs[status]) or [status]
    return [mode for name in names if (mode := _job_mode(jobs.get(name), entrypoint))]


def _check_entrypoints(gate: Gate) -> str | None:
    hook_refs = {
        point["ref"].split()[0]
        for point in _all_points(gate)
        if point.get("point") == "hook" and point.get("ref", "").split()
    }
    candidates = hook_refs or {
        point["ref"].split()[0] for point in _all_points(gate) if point.get("ref", "").split()
    }
    if len(candidates) != 1:
        gate.fail(
            "proofs.toml",
            _PARITY,
            f"claims name {len(candidates)} entrypoints",
            "route every hook, CI and later point through one entrypoint script",
        )
        return None
    entrypoint = candidates.pop()
    for claim in _claims(gate):
        found = {
            point["ref"].split()[0] for point in _points(claim) if point.get("ref", "").split()
        }
        if found - {entrypoint}:
            gate.fail(
                "proofs.toml",
                _PARITY,
                f"claim {claim.get('id')} points invoke {', '.join(sorted(found | {entrypoint}))}",
                "make every point of the claim run the same entrypoint",
            )
    return entrypoint


def _point_jobs(gate: Gate, workflows: dict[str, Jobs], point: dict[str, str]) -> Jobs | None:
    jobs = workflows.get(point.get("file", ""))
    if jobs is None:
        gate.fail(
            "proofs.toml",
            _PARITY,
            f"{point.get('point')} point '{point.get('ref')}' names {point.get('file')}, "
            "which is not a workflow",
            f"name the workflow under {_WORKFLOWS} whose job runs it",
        )
    return jobs


def _check_ci_points(gate: Gate, workflows: dict[str, Jobs], entrypoint: str) -> None:
    for point in _all_points(gate):
        if point.get("point") != "ci":
            continue
        jobs = _point_jobs(gate, workflows, point)
        if jobs is None:
            continue
        modes = _status_modes(jobs, point["status"], entrypoint)
        if modes is None:
            gate.fail(
                point["file"],
                _PARITY,
                f"no job posts status {point['status']}",
                f"add a job named {point['status']}",
            )
            continue
        gate.ci_modes |= set(modes)
        if _mode(point["ref"], entrypoint) not in modes:
            gate.fail(
                point["file"],
                _PARITY,
                f"status {point['status']} does not run '{point['ref']}'",
                f"run 'bash {point['ref']}' in a job under {point['status']}",
            )


def _aggregated(jobs: Jobs) -> set[str]:
    return {need for job in jobs.values() for need in _needs(job)}


def _required_jobs(gate: Gate, workflows: dict[str, Jobs]) -> set[str]:
    statuses = {point["status"] for point in _all_points(gate) if point.get("point") == "ci"}
    return statuses.union(*(_aggregated(jobs) for jobs in workflows.values()))


def _check_later_points(gate: Gate, workflows: dict[str, Jobs], entrypoint: str) -> None:
    required = _required_jobs(gate, workflows)
    for point in _all_points(gate):
        if point.get("point") != "later":
            continue
        jobs = _point_jobs(gate, workflows, point)
        if jobs is None:
            continue
        mode = _mode(point["ref"], entrypoint)
        names = [name for name, job in jobs.items() if mode and _job_mode(job, entrypoint) == mode]
        if not names:
            gate.fail(
                point["file"],
                _PARITY,
                f"no job runs later point '{point['ref']}'",
                f"add a job whose only run step is 'bash {point['ref']}'",
            )
        for name in names:
            if name in required:
                gate.fail(
                    point["file"],
                    _PARITY,
                    f"later job {name} is a required merge status",
                    f"drop {name} from every aggregate's needs and from every ci point status",
                )


def _check_triggers(gate: Gate) -> None:
    files = {
        point["file"]
        for point in _all_points(gate)
        if point.get("point") == "ci" and point.get("file", "").startswith(f"{_WORKFLOWS}/")
    }
    for path in sorted(files):
        if not (gate.root / path).is_file():
            continue
        for event in missing_events(_yaml(gate.root / path)):
            gate.fail(
                path,
                _PARITY,
                f"the workflow does not run on every {event}",
                f"list {event} under on: with no branch, path or tag filter",
            )


def _selector_gaps(gate: Gate, entrypoint: str, selectors: dict[str, str]) -> bool:
    absent = [tier for tier in REQUIRED_TIERS if tier not in selectors]
    if absent:
        gate.fail(
            entrypoint,
            _PARITY,
            f"no {' or '.join(absent)} tier selector",
            "declare <tier>_tier='<marker expression>' for t1 and t2",
        )
        return True
    try:
        gaps = uncovered(selectors)
    except SelectorError as error:
        gate.fail(
            entrypoint, _PARITY, str(error), "write the selector with and, or, not and markers"
        )
        return True
    for gap in gaps:
        gate.fail(
            entrypoint,
            _PARITY,
            f"tests marked {gap} match neither t1 nor t2 nor the deferred selector",
            "widen the t1 or t2 selector so CI runs every test that is not deferred",
        )
    return False


def _job_tiers(
    workflows: dict[str, Jobs], entrypoint: str, entry: Entrypoint
) -> list[tuple[str, str, set[str]]]:
    return [
        (path, name, entry.mode_tiers.get(_job_mode(job, entrypoint) or "", set()))
        for path, jobs in workflows.items()
        for name, job in jobs.items()
    ]


def _check_tier_scope(gate: Gate, workflows: dict[str, Jobs], entrypoint: str) -> None:
    entry = read_entrypoint((gate.root / entrypoint).read_text(encoding="utf-8"))
    if not entry.selectors or _selector_gaps(gate, entrypoint, entry.selectors):
        return
    required = _required_jobs(gate, workflows)
    job_tiers = _job_tiers(workflows, entrypoint, entry)
    run = set().union(*(tiers for _, name, tiers in job_tiers if name in required))
    for tier in REQUIRED_TIERS:
        if tier not in run:
            gate.fail(
                entrypoint,
                _PARITY,
                f"no required CI job runs the {tier} selector",
                f"run the {tier} selector in a mode whose job is under a ci point status",
            )
    if DEFERRED not in entry.selectors:
        return
    deferred = [(path, name) for path, name, tiers in job_tiers if DEFERRED in tiers]
    if not deferred:
        gate.fail(
            entrypoint,
            _PARITY,
            "no CI job runs the deferred selector",
            "run it in a later job that is not a required merge status",
        )
    for path, name in deferred:
        if name in required:
            gate.fail(
                path,
                _PARITY,
                f"job {name} runs deferred tests and is a required merge status",
                f"drop {name} from every aggregate's needs and from every ci point status",
            )


def _own_job(
    workflows: dict[str, Jobs], point: dict[str, str], entrypoint: str, hook_modes: set[str]
) -> bool:
    job = workflows.get(point.get("file", ""), {}).get(point.get("status", ""))
    if job is None or _needs(job):
        return False
    mode = _mode(point["ref"], entrypoint)
    return mode is not None and mode not in hook_modes and _job_mode(job, entrypoint) == mode


def _check_validator(
    gate: Gate, workflows: dict[str, Jobs], entrypoint: str, hook_modes: set[str]
) -> None:
    points = [
        point
        for claim in _claims(gate)
        if _covers_self_check(claim)
        for point in _points(claim)
        if point.get("point") == "ci"
    ]
    if any(_own_job(workflows, point, entrypoint, hook_modes) for point in points):
        return
    gate.fail(
        "proofs.toml",
        _SELF_CHECK,
        "no ci point of a GATE.self-check claim runs the validator as its own job",
        f"add a ci point whose status job runs only 'bash {entrypoint} <mode>', where the mode "
        "runs the shipped validator and no hook mode",
    )


def _hook_modes(gate: Gate, entrypoint: str) -> set[str]:
    match = _HOOK_MODES.search((gate.root / entrypoint).read_text(encoding="utf-8"))
    if match is None:
        gate.fail(entrypoint, _PARITY, "no hook_modes array", "declare hook_modes=(<mode> ...)")
        return set()
    modes = set(match.group("modes").split())
    for mode in sorted(modes - gate.ci_modes):
        gate.fail(
            entrypoint,
            _PARITY,
            f"the hook runs {mode} but no CI job under a claimed status runs it",
            f"add a job that runs 'bash {entrypoint} {mode}' under the gate status",
        )
    return modes


def _check(gate: Gate) -> None:
    entrypoint = _check_entrypoints(gate)
    if entrypoint is None:
        return
    points = _all_points(gate)
    for hook_file in sorted({point["file"] for point in points if point["point"] == "hook"}):
        refs = {point["ref"] for point in points if point["file"] == hook_file}
        _check_hook_file(gate, hook_file, entrypoint, refs)
    workflows = _workflows(gate)
    _check_jobs(gate, workflows, entrypoint, _modes(gate, entrypoint))
    _check_ci_points(gate, workflows, entrypoint)
    _check_later_points(gate, workflows, entrypoint)
    _check_triggers(gate)
    _check_tier_scope(gate, workflows, entrypoint)
    _check_validator(gate, workflows, entrypoint, _hook_modes(gate, entrypoint))


def check(root: Path) -> list[str]:
    try:
        proofs = load_proofs(root)
    except SettingsError as error:
        return [f"proofs.toml: {_PARITY}: cannot read: {error}; restore proofs.toml"]
    gate = Gate(root, proofs)
    try:
        _check(gate)
    except (OSError, ValueError, yaml.YAMLError) as error:
        gate.fail("proofs.toml", _PARITY, f"cannot read a point file: {error}", "fix the file")
    return gate.problems


def main(argv: Sequence[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Fail when enforcement points drift apart.")
    parser.add_argument("root", type=Path, nargs="?", default=Path())
    args = parser.parse_args(argv)
    problems = sorted(set(check(args.root)))
    for problem in problems:
        print(problem, file=sys.stderr)
    print(f"gates.proof.gate_parity: {len(problems)} violations", file=sys.stderr)
    return 1 if problems else 0


if __name__ == "__main__":
    raise SystemExit(main())
