from __future__ import annotations

import os
import signal
import subprocess
import sys
from contextlib import suppress
from time import monotonic, sleep
from types import FrameType

_POLL_INTERVAL = 0.05
_TERMINATION_GRACE = 1.0


def _terminate_group(process: subprocess.Popen[bytes]) -> None:
    deadline = monotonic() + _TERMINATION_GRACE
    try:
        os.killpg(process.pid, signal.SIGTERM)
        while monotonic() < deadline:
            process.poll()
            os.killpg(process.pid, 0)
            sleep(_POLL_INTERVAL)
        os.killpg(process.pid, signal.SIGKILL)
    except ProcessLookupError:
        pass
    process.wait()


def run(seconds: float, label: str, command: list[str]) -> int:
    started = monotonic()
    deadline = started + seconds
    terminating = False

    def request_termination(_signum: int, _frame: FrameType | None) -> None:
        # Defer cleanup until Popen has finished spawning or polling the worker.
        nonlocal terminating
        terminating = True

    previous_handler = signal.signal(signal.SIGTERM, request_termination)
    try:
        with subprocess.Popen(command, start_new_session=True) as process:
            try:
                status = process.poll()
                while status is None and not terminating:
                    remaining = deadline - monotonic()
                    if remaining <= 0:
                        break
                    sleep(min(remaining, _POLL_INTERVAL))
                    status = process.poll()
                if terminating:
                    _terminate_group(process)
                    status = 128 + signal.SIGTERM
                elif status is None:
                    print(f"{label} exceeded its {seconds:g}s wall-clock budget", file=sys.stderr)
                    status = 124
            except KeyboardInterrupt:
                status = 130
            finally:
                if process.returncode is None:
                    with suppress(ProcessLookupError):
                        os.killpg(process.pid, signal.SIGKILL)
    finally:
        signal.signal(signal.SIGTERM, previous_handler)
    print(f"{label} wall time: {monotonic() - started:.2f}s (budget {seconds:g}s)", file=sys.stderr)
    return 128 - status if status < 0 else status


if __name__ == "__main__":
    seconds, label, *command = sys.argv[1:]
    raise SystemExit(run(float(seconds), label, command))
