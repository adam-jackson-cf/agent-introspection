from __future__ import annotations

import os
import signal
import subprocess
import sys
from contextlib import suppress
from time import monotonic


def run(seconds: float, label: str, command: list[str]) -> int:
    started = monotonic()
    with subprocess.Popen(command, start_new_session=True) as process:
        try:
            status = process.wait(timeout=max(0, seconds - (monotonic() - started)))
        except subprocess.TimeoutExpired:
            print(f"{label} exceeded its {seconds:g}s wall-clock budget", file=sys.stderr)
            status = 124
        except KeyboardInterrupt:
            status = 130
        finally:
            if process.returncode is None:
                with suppress(ProcessLookupError):
                    os.killpg(process.pid, signal.SIGKILL)
    print(f"{label} wall time: {monotonic() - started:.2f}s (budget {seconds:g}s)", file=sys.stderr)
    return 128 - status if status < 0 else status


if __name__ == "__main__":
    seconds, label, *command = sys.argv[1:]
    raise SystemExit(run(float(seconds), label, command))
