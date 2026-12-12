# Agent Introspection

- Read [test guidance](.agents/skills/test-guidance/SKILL.md) for test tiers, isolation, and verification.
- Module import boundaries live in [`checks/architecture.py`](checks/architecture.py) and static/test gates run via [`checks/run.sh`](checks/run.sh).
- Facts-store safety: never drop `introspection.spans`, `logs`, `hook_events`, `canonical_events`, `prompt_labels`, `probe_runs`, or `daily_anchor_rollups` (they retain history beyond SigNoz retention or store non-SigNoz records).
- Generated artifacts: when editing `src/agent_introspection/facts_sql/signal_support.toml` or `[harnesses]`, keep `src/agent_introspection/harness_profiles/` aligned (`tests/facts/test_profiles.py`) and run `uv run python checks/render_harnesses.py`; when editing `edge/src/` or `ingest/src/`, rebuild packaged runtimes with `bun checks/build_edge.ts`.
- Run `bash checks/install.sh` to prepare locked dependencies and install the staged-only commit gate.
