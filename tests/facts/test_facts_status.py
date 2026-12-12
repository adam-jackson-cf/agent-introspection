from __future__ import annotations

import json

import pytest

from agent_introspection.facts import store as facts


def test_facts_status_includes_loader_durations_all_freshness_tables_and_per_harness_rollups() -> (
    None
):
    queries: list[str] = []

    def run(sql: str) -> str:
        queries.append(sql)
        if "FROM system.view_refreshes" in sql:
            return json.dumps({
                "view": "load_logs",
                "status": "Scheduled",
                "last_success_time": "2026-12-12 16:00:00",
                "last_success_duration_ms": 169000,
                "last_refresh_time": "2026-12-12 16:00:00",
                "next_refresh_time": "2026-12-12 16:01:00",
                "exception": "",
                "written_rows": 420,
            })
        if "hook_events" in sql and "canonical_events" in sql and "prompt_labels" in sql:
            return "\n".join(
                map(
                    json.dumps,
                    [
                        {
                            "source": "canonical_events",
                            "harness": "antigravity-cli",
                            "rows": 27479,
                            "latest": "2026-12-12 16:45:00.000000",
                        },
                        {
                            "source": "hook_events",
                            "harness": "omp",
                            "rows": 1200,
                            "latest": "2026-12-03 10:45:36.000000",
                        },
                        {
                            "source": "logs",
                            "harness": "claude-code",
                            "rows": 5000,
                            "latest": "2026-12-12 16:40:00.000000000",
                        },
                        {
                            "source": "prompt_labels",
                            "harness": "oh-my-pi",
                            "rows": 310,
                            "latest": "2026-12-03 10:45:28.000000000",
                        },
                        {
                            "source": "spans",
                            "harness": "oh-my-pi",
                            "rows": 19756,
                            "latest": "2026-12-12 16:13:27.000000000",
                        },
                    ],
                )
            )
        if "GROUP BY harness ORDER BY harness FORMAT JSONEachRow" in sql:
            return "\n".join(
                map(
                    json.dumps,
                    [
                        {
                            "harness": "antigravity-cli",
                            "rows": 90,
                            "active_days": 8,
                            "min_date": "2026-12-05",
                            "max_date": "2026-12-12",
                        },
                        {
                            "harness": "codex_cli_rs",
                            "rows": 412,
                            "active_days": 40,
                            "min_date": "2026-08-24",
                            "max_date": "2026-11-28",
                        },
                    ],
                )
            )
        if "daily_anchor_rollups FINAL WHERE tasks > 0 FORMAT JSONEachRow" in sql:
            return json.dumps({
                "rows": 1229,
                "active_days": 95,
                "min_date": "2026-08-24",
                "max_date": "2026-12-12",
            })
        return ""

    st = facts.status(run)

    loader_sql = next(sql for sql in queries if "FROM system.view_refreshes" in sql)
    assert "last_success_duration_ms" in loader_sql
    assert "next_refresh_time" in loader_sql
    assert st["loaders"][0]["last_success_duration_ms"] == 169000
    assert st["loaders"][0]["next_refresh_time"] == "2026-12-12 16:01:00"

    sources = {row["source"] for row in st["freshness"]}
    assert sources == {"spans", "logs", "hook_events", "canonical_events", "prompt_labels"}
    omp_hook = next(row for row in st["freshness"] if row["source"] == "hook_events")
    assert omp_hook["harness"] == "omp"
    assert omp_hook["latest"].startswith("2026-12-03")

    assert st["rollups"] == {
        "rows": 1229,
        "active_days": 95,
        "min_date": "2026-08-24",
        "max_date": "2026-12-12",
    }
    assert st["rollups_by_harness"] == [
        {
            "harness": "antigravity-cli",
            "rows": 90,
            "active_days": 8,
            "min_date": "2026-12-05",
            "max_date": "2026-12-12",
        },
        {
            "harness": "codex_cli_rs",
            "rows": 412,
            "active_days": 40,
            "min_date": "2026-08-24",
            "max_date": "2026-11-28",
        },
    ]


def test_facts_status_falls_back_per_table_when_a_freshness_table_is_missing() -> None:
    def run(sql: str) -> str:
        if "UNION ALL" in sql:
            raise facts.FactsError(
                "Code: 60. DB::Exception: Table introspection.canonical_events does not exist "
                "(UNKNOWN_TABLE)"
            )
        if "FROM introspection.canonical_events FINAL" in sql:
            raise facts.FactsError("Code: 60. DB::Exception: UNKNOWN_TABLE")
        if "FROM introspection.spans FINAL" in sql:
            return json.dumps({
                "source": "spans",
                "harness": "claude-code",
                "rows": 10,
                "latest": "2026-12-12 16:00:00",
            })
        if "FROM introspection.hook_events FINAL" in sql:
            return json.dumps({
                "source": "hook_events",
                "harness": "claude-code",
                "rows": 5,
                "latest": "2026-12-12 15:59:00",
            })
        return ""

    st = facts.status(run)
    assert [(row["source"], row["harness"]) for row in st["freshness"]] == [
        ("hook_events", "claude-code"),
        ("spans", "claude-code"),
    ]


def test_facts_status_propagates_non_missing_table_errors() -> None:
    def run(sql: str) -> str:
        if "UNION ALL" in sql:
            raise facts.FactsError("Code: 497. DB::Exception: ACCESS_DENIED")
        return ""

    with pytest.raises(facts.FactsError, match="ACCESS_DENIED"):
        facts.status(run)
