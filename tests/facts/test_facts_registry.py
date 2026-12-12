from __future__ import annotations

from typing import Any

import pytest

from agent_introspection.facts import store as facts
from agent_introspection.foundation.config import ConfigurationError


def _document(**support: dict[str, str]) -> dict[str, Any]:
    harnesses = {
        h: h for h in ("oh-my-pi", "codex-app-server", "codex_cli_rs", "codex_exec", "claude-code")
    }
    return {
        "harnesses": harnesses,
        "views": {"cache": "Cache efficiency"},
        "route": [
            {
                "id": "omp.chat",
                "harnesses": ["oh-my-pi"],
                "source": "spans",
                "match": "1",
                "description": "d",
            },
            {
                "id": "codex.usage",
                "harnesses": ["codex-app-server", "codex_cli_rs", "codex_exec"],
                "source": "logs",
                "match": "1",
                "description": "d",
            },
            {
                "id": "claude.usage",
                "harnesses": ["claude-code"],
                "source": "hooks",
                "match": "1",
                "description": "d",
            },
        ],
        "signal": [
            {
                "id": "s",
                "view": "cache",
                "title": "t",
                "question": "q",
                "unit": "u",
                "formula": "f",
                "support": support,
            }
        ],
    }


def test_registry_expands_the_codex_group_and_lets_a_surface_override_it() -> None:
    registry = facts.parse_registry(
        _document(
            codex={"route": "codex.usage", "alignment": "aligned"},
            codex_exec={"alignment": "not applicable", "note": "headless"},
            **{
                "oh-my-pi": {"route": "omp.chat", "alignment": "aligned"},
                "claude-code": {"route": "claude.usage", "alignment": "differs", "note": "n"},
            },
        )
    )

    by_harness = {row["harness"]: row for row in registry.support}
    assert by_harness["codex_cli_rs"]["route"] == "codex.usage"
    assert by_harness["codex_exec"] == {
        **by_harness["codex_exec"],
        "route": "",
        "alignment": "not applicable",
    }
    assert len(registry.routes) == 5


@pytest.mark.parametrize(
    ("support", "message"),
    [
        ({"codex": {"route": "codex.usage", "alignment": "aligned"}}, "every harness"),
        (
            {
                "codex": {"route": "omp.chat", "alignment": "aligned"},
                "oh-my-pi": {"route": "omp.chat", "alignment": "aligned"},
                "claude-code": {"route": "claude.usage", "alignment": "aligned"},
            },
            "bad route",
        ),
        (
            {
                "codex": {"route": "codex.usage", "alignment": "differs"},
                "oh-my-pi": {"route": "omp.chat", "alignment": "aligned"},
                "claude-code": {"route": "claude.usage", "alignment": "aligned"},
            },
            "needs a note",
        ),
        (
            {
                "codex": {"route": "codex.usage", "alignment": "aligned"},
                "oh-my-pi": {"route": "omp.chat", "alignment": "aligned"},
                "claude-code": {"alignment": "not applicable"},
            },
            "needs a note",
        ),
        (
            {
                "codex": {"route": "codex.usage", "alignment": "aligned"},
                "oh-my-pi": {"route": "omp.chat", "alignment": "aligned"},
                "claude-code": {"alignment": "not emitted"},
            },
            "needs a note",
        ),
        (
            {
                "codex": {"route": "codex.usage", "alignment": "aligned"},
                "oh-my-pi": {"route": "omp.chat", "alignment": "aligned"},
                "claude-code": {"route": "claude.usage", "alignment": "not emitted", "note": "n"},
            },
            "not emitted has no route",
        ),
        (
            {
                "codex": {"alignment": "not emitted", "note": "n"},
                "oh-my-pi": {"alignment": "not emitted", "note": "n"},
                "claude-code": {"alignment": "not applicable", "note": "n"},
            },
            "no harness emits it",
        ),
    ],
)
def test_registry_rejects_incomplete_or_undisclosed_support(
    support: dict[str, dict[str, str]], message: str
) -> None:
    with pytest.raises(facts.RegistryError, match=message):
        facts.parse_registry(_document(**support))


def _visibility_registry() -> facts.Registry:
    return facts.parse_registry(
        _document(
            codex={"alignment": "not emitted", "note": "no duration"},
            codex_exec={"alignment": "not applicable", "note": "headless"},
            **{
                "oh-my-pi": {"route": "omp.chat", "alignment": "aligned"},
                "claude-code": {"route": "claude.usage", "alignment": "differs", "note": "n"},
            },
        )
    )


def test_not_emitted_cells_hide_a_signal_only_where_that_harness_is_enabled() -> None:
    registry = _visibility_registry()

    every = facts.enabled_harnesses(registry, None)
    assert facts.hidden_signals(registry, every) == [
        {
            "signal": "s",
            "view": "cache",
            "title": "t",
            "missing": "codex-app-server, codex_cli_rs",
            "note": "no duration",
        }
    ]
    assert facts.hidden_signals(registry, ("claude-code", "oh-my-pi", "codex_exec")) == []
    assert facts.hidden_signals(registry, ("claude-code", "codex_cli_rs"))[0]["missing"] == (
        "codex_cli_rs"
    )


def test_enabled_harnesses_expand_codex_keep_registry_order_and_reject_unknown_keys() -> None:
    registry = _visibility_registry()

    assert facts.enabled_harnesses(registry, None) == tuple(registry.harnesses)
    assert facts.enabled_harnesses(registry, ["claude-code", "codex"]) == (
        "codex-app-server",
        "codex_cli_rs",
        "codex_exec",
        "claude-code",
    )
    with pytest.raises(ConfigurationError, match="unknown harness gemini"):
        facts.enabled_harnesses(registry, ["claude-code", "gemini"])


def test_excluded_is_only_for_signals_no_harness_produces() -> None:
    document = _document(
        codex={"route": "codex.usage", "alignment": "aligned"},
        **{
            "oh-my-pi": {"route": "omp.chat", "alignment": "aligned"},
            "claude-code": {"route": "claude.usage", "alignment": "aligned"},
        },
    )
    document["excluded"] = [
        {"id": "x", "view": "cache", "title": "x", "missing": ["oh-my-pi"], "reason": "r"}
    ]

    with pytest.raises(facts.RegistryError, match="no harness produces"):
        facts.parse_registry(document)


def test_repo_registry_lists_harness_specific_gaps_as_not_emitted_signals() -> None:
    registry = facts.load_registry()
    baseline_hidden = {
        "usage.cache_creation",
        "context.cache_ttl",
        "guard.sandbox",
        "provider.stream_disconnects",
        "provider.model_conformance",
    }
    agy_gaps = {
        "effort.reasoning_tokens",
        "effort.reasoning_share",
        "task.reasoning_tokens",
        "friction.steer",
        "guard.decisions",
        "guard.rejections",
        "provider.ttft",
        "provider.generation_rate",
        "provider.retries",
        "provider.service_tier",
        "safety.tool_refusals",
    }

    assert list(registry.views) == [
        "overview",
        "verification",
        "instruction",
        "tools",
        "models",
        "context",
        "friction",
        "cost",
        "safety",
        "pipeline",
    ]
    assert [row["signal"] for row in registry.excluded] == [
        "pipeline.guardian_probe",
        "friction.feedback_survey",
    ]
    every = facts.enabled_harnesses(registry, None)
    assert {row["signal"] for row in facts.hidden_signals(registry, every)} == (
        baseline_hidden | agy_gaps
    )
    without_agy = facts.enabled_harnesses(registry, ["claude-code", "codex", "oh-my-pi"])
    assert {row["signal"] for row in facts.hidden_signals(registry, without_agy)} == baseline_hidden
    codex_only = facts.enabled_harnesses(registry, ["codex"])
    assert "provider.throughput" not in {
        row["signal"] for row in facts.hidden_signals(registry, codex_only)
    }
    assert "provider.stream_disconnects" not in {
        row["signal"] for row in facts.hidden_signals(registry, codex_only)
    }
    support = {(row["signal"], row["harness"]): row for row in registry.support}
    for harness in ("codex-app-server", "codex_cli_rs", "codex_exec"):
        assert support["provider.throughput", harness]["alignment"] == "aligned"
        assert support["provider.throughput", harness]["route"] == "codex.handle_responses"
        assert support["provider.generation_rate", harness]["alignment"] == "differs"
        assert support["context.cache_ttl", harness]["alignment"] == "not applicable"
        assert support["provider.service_tier", harness]["alignment"] == "aligned"
        assert support["pipeline.sidecar_judges", harness]["alignment"] == "not applicable"
        assert support["pipeline.sidecar_judges", harness]["route"] == ""
    assert "codex.sidecar_judge" not in {str(row["route"]) for row in registry.routes}
    assert support["context.cache_ttl", "claude-code"]["alignment"] == "aligned"
    assert support["context.cache_ttl", "oh-my-pi"]["alignment"] == "not emitted"
    assert support["pipeline.sidecar_judges", "antigravity-cli"]["alignment"] == "not applicable"
    signal_ids = {str(row["signal"]) for row in registry.signals}
    assert "friction.clean_completion" not in signal_ids
    assert "friction.quick_follow_up" not in signal_ids
    v2_signals = {
        "overview.theme_trends",
        "verification.depth",
        "verification.post_edit_diff",
        "verification.abandoned_red",
        "verification.hooks",
        "instruction.loads",
        "instruction.ignored",
        "tools.env_failures",
        "tools.error_bursts",
        "tools.error_category",
        "tools.project_bucket",
        "models.delegation",
        "models.probes",
        "context.cache_ttl",
        "context.compaction",
        "context.cache_cliff",
        "friction.outcome_state",
        "friction.proactive_gap",
        "friction.handoff_intent",
        "friction.ended_on_failed_tool",
        "intent.friction_target",
        "cost.trace_spend",
        "cost.errored_spend",
        "provider.service_tier",
        "pipeline.jev_decisions",
        "pipeline.sidecar_judges",
        "pipeline.host_parity",
    }
    assert v2_signals <= signal_ids
    assert "labels.jev_usage" not in signal_ids
    jev = next(row for row in registry.signals if row["signal"] == "pipeline.jev_decisions")
    assert (jev["scope"], jev["view"]) == ("system", "pipeline")
    probes_sig = next(row for row in registry.signals if row["signal"] == "models.probes")
    assert "introspection.probe_runs" in str(probes_sig["formula"])
    assert "introspection.model_probes" not in str(probes_sig["formula"])
    trace_spend = next(row for row in registry.signals if row["signal"] == "cost.trace_spend")
    errored_spend = next(row for row in registry.signals if row["signal"] == "cost.errored_spend")
    assert trace_spend["unit"] == "tokens"
    assert "subagent_tokens" in str(trace_spend["formula"])
    assert errored_spend["unit"] == "tokens"
    assert "errored_tokens" in str(errored_spend["formula"])


def test_install_loads_this_machines_harnesses_before_the_registry_rows() -> None:
    statements = facts.install_statements(["claude-code", "codex"])

    harnesses = next(s for s in statements if "INSERT INTO introspection.harnesses" in s)
    assert '{"harness": "oh-my-pi", "label": "omp", "enabled": 0}' in harnesses
    assert '{"harness": "codex_exec", "label": "Codex exec", "enabled": 1}' in harnesses
    create = next(
        i
        for i, s in enumerate(statements)
        if "CREATE OR REPLACE TABLE introspection.harnesses" in s
    )
    assert create < statements.index(harnesses)
    with pytest.raises(ConfigurationError):
        facts.install_statements(["claude"])
    every = next(s for s in facts.install_statements() if "introspection.harnesses SELECT" in s)
    assert '"enabled": 0' not in every


def test_repo_registry_gives_every_harness_signal_a_record_for_every_harness() -> None:
    registry = facts.load_registry()

    harness_signals = [s["signal"] for s in registry.signals if s["scope"] == "harness"]
    assert len(registry.support) == len(registry.harnesses) * len(harness_signals)
    assert len(registry.harnesses) == 6
    views = {s["view"] for s in registry.signals}
    assert views == set(registry.views)


def test_registry_rows_are_inserted_as_escaped_json_literals() -> None:
    registry = facts.Registry(
        signals=[],
        routes=[],
        support=[],
        strays=[{"stray": "x", "match": "name = 'a\\b'"}],
        excluded=[],
    )

    (statement,) = facts.registry_statements(registry, ())

    assert statement.startswith(
        "INSERT INTO introspection.signal_strays SELECT * FROM format(JSONEachRow, '"
    )
    assert "\\'a" in statement


def test_registry_harnesses_reads_the_harness_table() -> None:
    assert facts.registry_harnesses() == tuple(facts.load_registry().harnesses)


def test_opencode_is_a_known_producer_and_not_a_harness() -> None:
    registry = facts.load_registry()

    assert "opencode" in registry.producers
    assert "opencode" not in registry.harnesses
    assert all(row["harness"] != "opencode" for row in [*registry.routes, *registry.strays])
    base = _document(
        codex={"route": "codex.usage", "alignment": "aligned"},
        **{
            "oh-my-pi": {"route": "omp.chat", "alignment": "aligned"},
            "claude-code": {"route": "claude.usage", "alignment": "aligned"},
        },
    )
    with_producer = {
        **base,
        "producers": {"opencode": "OpenCode"},
        "stray": [
            {"id": "x", "harness": "opencode", "source": "spans", "match": "1", "reason": "r"}
        ],
    }
    assert facts.parse_registry(with_producer).strays[0]["harness"] == "opencode"
    with_unknown = {
        **base,
        "stray": [{"id": "x", "harness": "gemini", "source": "spans", "match": "1", "reason": "r"}],
    }
    with pytest.raises(facts.RegistryError, match="unknown harness"):
        facts.parse_registry(with_unknown)


def test_repo_registry_formulas_match_v2_labels_and_verification_kinds() -> None:
    registry = facts.load_registry()
    by_id = {str(row["signal"]): str(row["formula"]) for row in registry.signals}

    corrected = by_id["intent.corrected"]
    assert "within 60 minutes" in corrected
    assert "within 10 minutes" not in corrected
    assert "named correction kind" not in corrected

    frustration = by_id["intent.frustration"]
    assert "within 60 minutes" in frustration
    assert "within 10 minutes" not in frustration

    correction_kind = by_id["intent.correction_kind"]
    for kind in (
        "hallucinated_claim",
        "ignored_instruction",
        "incomplete",
        "incorrect_result",
        "missed_context",
        "passive_punt",
        "wrong_approach",
        "wrong_scope",
    ):
        assert kind in correction_kind

    verification = by_id["guard.verification"]
    for kind in (
        "unit_test",
        "integration_test",
        "e2e_test",
        "typecheck",
        "lint_format",
        "build",
        "smoke",
        "full_gate_suite",
        "ci_remote",
    ):
        assert kind in verification


def test_omp_chat_and_sidecar_judge_routes_are_disjoint_across_harnesses() -> None:
    registry = facts.load_registry()
    routes = {str(row["route"]): str(row["match"]) for row in registry.routes}

    assert "NOT startsWith(name, 'claude_code.')" in routes["omp.chat"]
    assert "Advisor:%" in routes["omp.sidecar_judge"]
    assert "invoke_agent Advisor:%" in routes["omp.sidecar_judge"]
    assert "judgment %" in routes["omp.sidecar_judge"]
    assert "execute_tool advise" not in routes["omp.sidecar_judge"]

    assert routes["claude.sidecar_judge"] == "name = 'execute_tool advise'"


def test_canonical_service_helpers_and_health_glossary_alignment() -> None:
    from agent_introspection.facts import registry as facts_registry

    assert facts_registry.SERVICE_ALIASES == {"Codex Desktop": "codex-app-server"}
    assert facts_registry.canonical_service_name("Codex Desktop") == "codex-app-server"
    assert facts_registry.canonical_service_name("claude-code") == "claude-code"
    sql_expr = facts_registry.canonical_service_sql("resource.`service.name`::String")
    assert "'Codex Desktop'" in sql_expr
    assert "'codex-app-server'" in sql_expr
    assert facts_registry.service_names_with_aliases(["codex-app-server", "claude-code"]) == (
        "codex-app-server",
        "claude-code",
        "Codex Desktop",
    )
    assert facts_registry.service_names_with_aliases(["claude-code", "claude-code"]) == (
        "claude-code",
    )

    registry = facts.load_registry()
    by_id = {str(row["signal"]): row for row in registry.signals}
    jev = by_id["pipeline.jev_decisions"]
    assert jev["unit"] == "prompts"
    assert "prompt_labels" in str(jev["formula"])
    assert "daily_anchor_rollups" not in str(jev["formula"])

    host = by_id["pipeline.host_parity"]
    assert host["unit"] == "calls"
    assert "tool_calls_snapshot" in str(host["formula"])
