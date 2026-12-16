# Agent Introspection

- Read [test guidance](.agents/skills/test-guidance/SKILL.md) for test tiers, isolation, and verification.
- Module import boundaries live in [`checks/architecture.py`](checks/architecture.py); static and test gates run via [`checks/run.sh`](checks/run.sh).
- Facts-store safety: never drop `introspection.spans`, `logs`, `hook_events`, `canonical_events`, `prompt_labels`, `probe_runs`, or `daily_anchor_rollups` (they retain history beyond SigNoz retention or store non-SigNoz records).
- Generated artifacts: after editing `src/agent_introspection/facts/sql/signal_support.toml` (including `[harnesses]`), keep `src/agent_introspection/host/harness_profiles/` aligned and run `uv run python checks/render_harnesses.py`; after editing `telemetry/`, rebuild packaged runtimes with `bun telemetry/build.ts`.
- Run `bash checks/install.sh` once to prepare locked dependencies and install the staged-only commit gate.
- **"do a goldfish pass"**: launch 3 independent instances (`trial_count=3`) of each UX persona in `.ux-explore/personas.json` via [`ux-persona-explore`](.agents/skills/ux-persona-explore/SKILL.md) and run QA browser testing, analyze and triage the results, fix the actionable items, and ensure the QA issues database (`.qa/issues.sqlite3`) is updated via [`qa-issue-tracker`](.agents/skills/qa-issue-tracker/SKILL.md) when complete.
