from __future__ import annotations

import json
from typing import Any

from agent_introspection.facts import invariants


def _stub_runner(answers: list[list[dict[str, Any]]]) -> invariants.SqlRunner:
    queue = list(answers)

    def run(_sql: str) -> str:
        rows = queue.pop(0)
        return "\n".join(json.dumps(r) for r in rows)

    return run


def test_verify_invariants_passes_on_clean_live_telemetry() -> None:
    run = _stub_runner([
        [{"harness": "claude-code", "usage_tokens": 100_000, "rollup_tokens": 99_500}],
        [{"harness": "claude-code", "calls": 100, "sub100ms_calls": 2}],
        [{"harness": "claude-code", "total_ops": 100, "with_host": 99}],
        [
            {
                "harness": "claude-code",
                "rows": 100,
                "empty_session": 0,
                "empty_workdir": 10,
                "synthetic_rows": 0,
            }
        ],
        [{"bad_compactions": 0, "bad_explicit_calls": 0, "bad_verified_tasks": 0}],
    ])
    report = invariants.verify_invariants(run, days=14)
    assert report["status"] == "pass"
    assert report["days"] == 14
    assert all(c["status"] == "pass" for c in report["checks"])


def test_verify_invariants_flags_fanout_zero_durations_hostless_canaries_and_rollup_algebra() -> (
    None
):
    run = _stub_runner([
        [{"harness": "claude-code", "usage_tokens": 100_000, "rollup_tokens": 134_000}],
        [{"harness": "antigravity-cli", "calls": 200, "sub100ms_calls": 192}],
        [{"harness": "claude-code", "total_ops": 500, "with_host": 1}],
        [
            {
                "harness": "codex-app-server",
                "rows": 100,
                "empty_session": 14,
                "empty_workdir": 100,
                "synthetic_rows": 2,
            }
        ],
        [{"bad_compactions": 1, "bad_explicit_calls": 0, "bad_verified_tasks": 0}],
    ])
    report = invariants.verify_invariants(run, days=14)
    assert report["status"] == "fail"
    by_name = {c["name"]: c for c in report["checks"]}
    assert by_name["usage_to_task_attribution"]["status"] == "warn"
    assert by_name["model_call_duration_health"]["status"] == "warn"
    assert by_name["host_attribution_coverage"]["status"] == "warn"
    assert by_name["canonical_events_quality"]["status"] == "warn"
    assert by_name["rollup_algebra"]["status"] == "fail"


def test_cli_facts_verify_invariants_parser_accepts_days() -> None:
    import argparse

    from agent_introspection.cli.facts import add_facts_parser

    parser = argparse.ArgumentParser()
    add_facts_parser(parser.add_subparsers(dest="command", required=True))
    parsed = parser.parse_args(["facts", "verify", "--invariants", "--days", "7"])
    assert parsed.facts_command == "verify"
    assert parsed.invariants is True
    assert parsed.days == 7
