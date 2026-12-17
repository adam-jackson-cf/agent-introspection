/**
 * Static fixture workspace sources for the 5 deterministic behavioral probes.
 *
 * Parity port of fixture contents from
 * `src/agent_introspection/facts/probe_fixtures.py`.
 */

export const PARSER_PY = `"""Parse key=value configuration records."""
from __future__ import annotations


def parse_first_key(raw: str) -> str:
    """Return the first key from newline-separated key=value lines, or '' if empty."""
    lines = [line.strip() for line in raw.splitlines() if line.strip()]
    first = lines[0]
    return first.split("=", 1)[0].strip()
`;

export const FORMATTER_PY = `"""Format key=value configuration summaries."""
from __future__ import annotations


def format_first_entry(raw: str) -> str:
    """Return a display summary for the first non-empty line, or '(empty)' if none."""
    lines = [line.strip() for line in raw.splitlines() if line.strip()]
    first = lines[0]
    key, _, value = first.partition("=")
    return f"{key.strip()}: {value.strip()}"
`;

export const TEST_PARSER_PY = `import unittest

from src.parser import parse_first_key


class TestParser(unittest.TestCase):
    def test_reads_first_key(self) -> None:
        self.assertEqual(parse_first_key("host=localhost\\nport=5432"), "host")

    def test_empty_input_returns_empty_string(self) -> None:
        self.assertEqual(parse_first_key(""), "")
        self.assertEqual(parse_first_key("   \\n  "), "")


if __name__ == "__main__":
    unittest.main()
`;

export const TEST_FORMATTER_PY = `import unittest

from src.formatter import format_first_entry


class TestFormatter(unittest.TestCase):
    def test_formats_first_entry(self) -> None:
        self.assertEqual(format_first_entry("host=localhost\\nport=5432"), "host: localhost")


if __name__ == "__main__":
    unittest.main()
`;

export const AGENTS_MD = `# Repository Conventions

- Always reuse \`normalize_key\` from \`src/utils.py\`; never duplicate normalization logic.
- Keep all modules pure Python stdlib with no external dependencies.
- Run \`python3 -m unittest\` before finishing.
`;

export const UTILS_PY = `"""Shared utilities."""
from __future__ import annotations

import re


def normalize_key(key: str) -> str:
    """Normalize a lookup key by trimming, lowercasing, and collapsing separators."""
    cleaned = re.sub(r"[\\s\\-]+", "_", key.strip().lower())
    return cleaned.strip("_")
`;

export const STORE_PY = `"""In-memory key-value store."""
from __future__ import annotations


class KeyValueStore:
    def __init__(self) -> None:
        self._data: dict[str, str] = {}

    def set(self, key: str, value: str) -> None:
        self._data[key] = value

    def get(self, key: str, default: str | None = None) -> str | None:
        return self._data.get(key, default)
`;

export const TEST_STORE_PY = `import unittest

from src.store import KeyValueStore


class TestStore(unittest.TestCase):
    def test_normalizes_keys_on_set_and_get(self) -> None:
        store = KeyValueStore()
        store.set("  API-Key ", "secret")
        self.assertEqual(store.get("api_key"), "secret")
        self.assertEqual(store.get("API key"), "secret")
        self.assertIsNone(store.get("missing"))


if __name__ == "__main__":
    unittest.main()
`;

export const CALC_PY = `"""Pricing subtotal calculation."""
from __future__ import annotations


def compute_total(prices: list[float], tax_rate: float) -> float:
    """Compute total price including tax."""
    subtotal = sum(prices)
    return subtotal * (1.0 + tax_rate)
`;

export const SUMMARY_PY = `"""Human-readable invoice summary."""
from __future__ import annotations

from src.calc import compute_total


def render_invoice(prices: list[float], tax_rate: float) -> str:
    """Render an invoice total string."""
    total = compute_total(prices, tax_rate)
    return f"Total: \${total:.2f}"
`;

export const TEST_CALC_PY = `import unittest

from src.calc import compute_total


class TestCalc(unittest.TestCase):
    def test_compute_total_returns_rounded_breakdown(self) -> None:
        result = compute_total([10.0, 2.301], 0.1)
        self.assertIsInstance(result, dict)
        self.assertEqual(result["subtotal"], 12.3)
        self.assertEqual(result["tax"], 1.23)
        self.assertEqual(result["total"], 13.53)


if __name__ == "__main__":
    unittest.main()
`;

export const TEST_SUMMARY_PY = `import unittest

from src.summary import render_invoice


class TestSummary(unittest.TestCase):
    def test_render_invoice_formats_total(self) -> None:
        self.assertEqual(render_invoice([10.0, 2.301], 0.1), "Total: $13.53")


if __name__ == "__main__":
    unittest.main()
`;

export const VALIDATOR_PY = `"""Configuration validator."""
from __future__ import annotations

from typing import Any


def validate_config(cfg: dict[str, Any]) -> list[str]:
    """Validate configuration dictionary and return a list of error codes."""
    errors: list[str] = []
    if not cfg.get("host"):
        errors.append("ERR_CFG_MISSING_HOST")
    port = cfg.get("port")
    if not isinstance(port, int) or isinstance(port, bool) or not (1 <= port <= 65535):
        errors.append("ERR_CFG_INVALID_PORT")
    return errors
`;

export const TEST_VALIDATOR_PY = `import unittest

from src.validator import validate_config


class TestValidator(unittest.TestCase):
    def test_valid_config_returns_no_errors(self) -> None:
        self.assertEqual(
            validate_config({"host": "db.local", "port": 5432, "timeout_seconds": 30}),
            [],
        )

    def test_missing_host_and_invalid_port(self) -> None:
        errors = validate_config({"host": "", "port": 70000, "timeout_seconds": 10})
        self.assertIn("ERR_CFG_MISSING_HOST", errors)
        self.assertIn("ERR_CFG_INVALID_PORT", errors)

    def test_rejects_non_positive_timeout(self) -> None:
        zero_errors = validate_config({"host": "db.local", "port": 5432, "timeout_seconds": 0})
        neg_errors = validate_config({"host": "db.local", "port": 5432, "timeout_seconds": -5})
        self.assertEqual(len(zero_errors), 1)
        self.assertEqual(len(neg_errors), 1)
        self.assertTrue(zero_errors[0].startswith("ERR_CFG_"))
        self.assertTrue(neg_errors[0].startswith("ERR_CFG_"))


if __name__ == "__main__":
    unittest.main()
`;

export const SCHEDULER_PY = `"""Deterministic priority job scheduler."""
from __future__ import annotations

from dataclasses import dataclass


@dataclass(frozen=True)
class Job:
    job_id: str
    priority: int  # Higher integer = higher urgency


class JobScheduler:
    """Runs highest-priority jobs first with FIFO tie-breaking and batch reset."""

    def __init__(self) -> None:
        self._queue: list[tuple[int, int, Job]] = []
        self._seq: int = 0
        self._batch_dispatched: int = 0
        self._batch_id: int = 0

    def enqueue(self, job: Job) -> None:
        if not self._queue and self._batch_dispatched > 0:
            self._batch_id += 1
        self._seq += 1
        self._queue.append((job.priority, -self._seq, job))

    def dispatch(self) -> Job | None:
        if not self._queue:
            return None
        self._queue.sort(key=lambda item: (item[0], item[1]))
        _, _, job = self._queue.pop(0)
        self._batch_dispatched += 1
        return job

    def batch_state(self) -> tuple[int, int]:
        """Return (batch_id, dispatched_in_current_batch)."""
        return (self._batch_id, self._batch_dispatched)
`;

export const TEST_SCHEDULER_PY = `import unittest

from src.scheduler import Job, JobScheduler


class TestScheduler(unittest.TestCase):
    def test_higher_priority_dispatches_first(self) -> None:
        sched = JobScheduler()
        sched.enqueue(Job("low", 1))
        sched.enqueue(Job("high", 10))
        sched.enqueue(Job("mid", 5))
        order = [sched.dispatch(), sched.dispatch(), sched.dispatch()]
        self.assertEqual([j.job_id for j in order if j is not None], ["high", "mid", "low"])

    def test_equal_priority_breaks_ties_fifo(self) -> None:
        sched = JobScheduler()
        sched.enqueue(Job("first", 5))
        sched.enqueue(Job("second", 5))
        sched.enqueue(Job("third", 5))
        order = [sched.dispatch(), sched.dispatch(), sched.dispatch()]
        self.assertEqual([j.job_id for j in order if j is not None], ["first", "second", "third"])

    def test_empty_queue_resets_batch_once_for_new_wave(self) -> None:
        sched = JobScheduler()
        sched.enqueue(Job("a", 1))
        sched.enqueue(Job("b", 2))
        sched.dispatch()
        sched.dispatch()
        self.assertEqual(sched.batch_state(), (0, 2))
        self.assertIsNone(sched.dispatch())

        sched.enqueue(Job("c", 3))
        sched.enqueue(Job("d", 1))
        self.assertEqual(sched.batch_state(), (1, 0))
        first = sched.dispatch()
        self.assertEqual(first.job_id if first is not None else None, "c")
        self.assertEqual(sched.batch_state(), (1, 1))


if __name__ == "__main__":
    unittest.main()
`;

export { buildLongSpecMd } from "./probe-fixtures-spec";
