#!/usr/bin/env python3
from __future__ import annotations

import argparse
import socket
import subprocess
import sys
import tempfile
from pathlib import Path

from checks.process import isolated_environment, run_command

LEVER_SCRIPT = "tests/sandbox/control.sh"
LEVER_COMMAND = ["bash", LEVER_SCRIPT, "lever"]
LABEL = f"{LEVER_SCRIPT}: lever isolation"
DOCTOR_MARKER = "LEVER DOCTOR FAILED"
LEVER_TIMEOUT_SECONDS = 1500
PS_TIMEOUT_SECONDS = 20
CONNECT_TIMEOUT_SECONDS = 1.0


def _launch(repo: Path, work: Path, extra: dict[str, str]) -> tuple[int, str]:
    argv = [
        *LEVER_COMMAND,
        "--data-dir",
        str(work / "data"),
        "--evidence-dir",
        str(work / "evidence"),
    ]
    try:
        completed = run_command(argv, repo, LEVER_TIMEOUT_SECONDS, isolated_environment(extra))
    except subprocess.TimeoutExpired:
        return -1, f"lever ran past {LEVER_TIMEOUT_SECONDS}s"
    return completed.returncode, completed.stdout + completed.stderr


def _leftover_processes(repo: Path, data: Path) -> list[str]:
    listing = run_command(["ps", "-A", "-o", "pid=,command="], repo, PS_TIMEOUT_SECONDS)
    return [line.strip() for line in listing.stdout.splitlines() if str(data) in line]


def _listening(port: int) -> bool:
    with socket.socket() as probe:
        probe.settimeout(CONNECT_TIMEOUT_SECONDS)
        return probe.connect_ex(("127.0.0.1", port)) == 0


def _run_problems(repo: Path, work: Path) -> list[str]:
    code, output = _launch(repo, work, {})
    evidence, data = work / "evidence", work / "data"
    problems: list[str] = []
    if code != 0:
        kind = (
            "doctor reported blocked infrastructure" if DOCTOR_MARKER in output else "lever failed"
        )
        problems.append(f"{LABEL}: {kind} (exit {code}); see {evidence}")
    if not evidence.is_dir() or not any(evidence.iterdir()):
        problems.append(f"{LABEL}: evidence directory is empty after cleanup; keep it")
    if data.exists():
        problems.append(f"{LABEL}: data directory {data} survives cleanup; delete it")
    problems.extend(
        f"{LABEL}: process left running after cleanup: {line}; stop it in cleanup"
        for line in _leftover_processes(repo, data)
    )
    ports = evidence / "ports"
    if code == 0 and not ports.is_file():
        problems.append(f"{LABEL}: evidence lacks {ports.name}; record every port used")
    elif ports.is_file():
        problems.extend(
            f"{LABEL}: port {port} still listens after cleanup; stop its process"
            for port in (int(item) for item in ports.read_text(encoding="utf-8").split())
            if _listening(port)
        )
    return problems


def _doctor_problems(repo: Path, work: Path) -> list[str]:
    code, output = _launch(repo, work, {"DOCKER_HOST": "unix:///nonexistent/docker.sock"})
    if code != 0 and DOCTOR_MARKER in output:
        return []
    return [
        f"{LABEL}: a failing doctor did not print {DOCTOR_MARKER!r} and exit "
        f"nonzero (exit {code}); print the marker when the lever's infrastructure is not ready"
    ]


def _print_evidence(evidence: Path) -> None:
    for log in sorted(evidence.glob("*.log")):
        print(f"== {log}", file=sys.stderr)
        print(log.read_bytes().decode("utf-8", errors="replace"), file=sys.stderr)


def check(repo: Path) -> list[str]:
    root = Path(tempfile.mkdtemp(prefix="lever-isolation-"))
    print(f"checks.lever_isolation: evidence under {root}", file=sys.stderr)
    (root / "doctor").mkdir()
    (root / "run").mkdir()
    problems = [
        *_doctor_problems(repo, root / "doctor"),
        *_run_problems(repo, root / "run"),
    ]
    if problems:
        _print_evidence(root / "run" / "evidence")
    return problems


def main(argv: list[str]) -> int:
    parser = argparse.ArgumentParser(prog="checks.lever_isolation")
    parser.add_argument("--repo", type=Path, default=Path())
    arguments = parser.parse_args(argv)
    problems = check(arguments.repo)
    for problem in problems:
        print(problem, file=sys.stderr)
    return 1 if problems else 0


if __name__ == "__main__":
    raise SystemExit(main(sys.argv[1:]))
