# Agent Introspection

- Read [test guidance](.agents/skills/test-guidance/SKILL.md) for test tiers, isolation, and verification.
- Module import boundaries live in [`checks/architecture.py`](checks/architecture.py) and static/test gates run via [`checks/run.sh`](checks/run.sh).
- For product workflows, use the skills for [onboarding](.agents/skills/introspection-onboarding/SKILL.md) and [health](.agents/skills/introspection-health/SKILL.md).
- Facts-store safety: never drop `introspection.spans`, `logs`, `hook_events`, or `prompt_labels` (they retain history beyond SigNoz retention). When editing `src/agent_introspection/facts_sql/signal_support.toml` or `[harnesses]`, keep `harness_profiles/` aligned (`tests/test_profiles.py`) and regenerate `dashboard/src/harnesses.generated.ts` with `uv run python checks/render_harnesses.py`.
- Run `bash checks/install.sh` to prepare locked dependencies and install the staged-only commit gate.
