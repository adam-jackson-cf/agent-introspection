---
name: "introspection-onboarding"
description: "Use when installing or reinstalling Agent Introspection, onboarding or re-checking a harness, setting up the telemetry relay/gateway runtime, exploring a producer it does not know yet, adding another machine, or proving capture end to end. Connects to the SigNoz on this desktop (installing a new one only when the user asks), runs `agent-introspection setup` or `relay`/`gateway` installs for Claude Code, Codex, omp, and Antigravity CLI, assesses unknown producers (such as opencode), and diagnoses every step with `agent-introspection doctor`."
---

# Onboarding

## Rules

- **Single machine by default:** SigNoz, the facts store, scheduled sync, and harnesses run on the user's desktop. Multi-machine forwarding and the `gateway` + loopback scrubber proxy path are opt-in add-ons.
- **SigNoz safety:** Never reconfigure an existing SigNoz. Install a new one only when the user explicitly asks and `agent-introspection signoz detect` finds none (`scripts/signoz/install-signoz.sh --dry-run` first, then without `--dry-run`). Applying `docker-compose.clickhouse-http.yaml` or `otel-collector-opencode-filter.yaml` is always the user's decision.
- **Local ClickHouse HTTP:** `[signoz] clickhouse_url` (default `http://127.0.0.1:8123`) accepts only loopback, `localhost`, or a local container name (e.g. `*.orb.local`).
- **Ask decisions before mutating:** Confirm topology (single-machine vs additional machine; direct-to-collector `relay` hooks vs `relay` + `gateway` + optional scrubber proxy), harnesses (default: Claude Code and Codex; opt-in: `oh-my-pi` and `antigravity-cli`), prompt export, TypeSafe AI key command, and any non-default endpoints/ports.
- **Preview & verify:** Run `agent-introspection doctor` (read-only) before and after changes, preview installs/configures with `--dry-run` and confirm before applying, and never weaken or skip a failing check.
- **Safe edits & privacy:** Back up files and show diffs before manual edits; preserve unrelated hooks and settings (e.g. Orca, Codex Computer Use). Never print or write secrets (check presence only) and never hardcode user hostnames, addresses, or usernames in skills or docs. Ask the user to restart running harness sessions instead of killing them.
- **Prompt export consent:** Confirm with the user before enabling `--prompt-export`. Prompt text stays in SigNoz for its retention; the facts store never keeps it. For Claude Code, `--prompt-export` also sets `OTEL_LOG_ASSISTANT_RESPONSES=0` so assistant replies are not exported.

## Workflows

- [Setup](references/setup-workflow.md): single-machine host install/reinstall (`setup`), optional `relay`/`gateway` setup, first sync, and validation.
- [Harness configuration](references/harness-configuration-workflow.md): choosing harnesses and configuring one individually (`harness configure` or `relay install`).
- [Producer onboarding](references/producer-onboarding-workflow.md): discovering, profiling, assessing, and watching unknown/upgraded producers.
- [Validation](references/validation-workflow.md): `doctor` / `relay doctor` checks and live end-to-end session verification.
- [Additional machines](references/additional-machines-workflow.md): sending another machine's telemetry and hook records via `relay` + `gateway` (or direct OTLP).

Adding a new harness or closing a signal gap is a code change: follow `AGENTS.md` (update `src/agent_introspection/facts/sql/signal_support.toml`, `src/agent_introspection/host/harness_profiles/`, SQL views / `telemetry/` capture & normalizers, then run `uv run python checks/render_harnesses.py` and `bun telemetry/build.ts` as applicable).

## Output

- Steps run with command evidence (`setup`/`relay`/`doctor`/sync/validation).
- Files changed with backup paths, and any user actions required (e.g. restarting harness sessions).
- Per harness: captured signals and any gap with its reason; per candidate producer: signals enabling it would hide.
