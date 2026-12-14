---
name: "introspection-onboarding"
description: "Use when installing or reinstalling Agent Introspection, onboarding or re-checking a harness, setting up the telemetry relay/gateway runtime, exploring a producer it does not know yet, adding another machine, or proving capture end to end. Connects to the SigNoz on this desktop (installing a new one only when the user asks), runs `agent-introspection setup` or `relay`/`gateway` installs for Claude Code, Codex, omp, and Antigravity CLI, assesses unknown producers (such as opencode), and diagnoses every step with `agent-introspection doctor`."
---

# Onboarding

## Rules

- **Single machine by default:** SigNoz, the facts store, scheduled sync, and harnesses run on this machine. Forwarding from extra machines and `gateway` + loopback scrubber `--proxy` are opt-in.
- **SigNoz safety:** Never reconfigure an existing SigNoz. Install a new one only when the user explicitly asks and `agent-introspection signoz detect` finds none (`.agents/skills/introspection-onboarding/scripts/signoz/install-signoz.sh --dry-run` first). Applying Compose overrides or collector filters is always the user's decision.
- **ClickHouse HTTP:** `[signoz] clickhouse_url` (default `http://127.0.0.1:8123`) accepts only loopback IPs, `localhost`, `*.localhost`, or `*.orb.local` unless `[signoz] allow_remote_clickhouse = true` is explicitly opted in for remote enterprise or container-network ClickHouse.
- **Confirm before mutating:** Confirm topology (single-machine host vs. additional client machine; direct OTLP vs. `gateway` + optional `--proxy`), harnesses (default: `claude-code`, `codex`; opt-in: `oh-my-pi`, `antigravity-cli`), optional Jev prompt labeling (see below), and any non-default endpoints/ports.
- **Preview & verify:** Run `agent-introspection doctor` before and after changes, preview installs/configures with `--dry-run` and confirm before applying, and never weaken or skip a failing check.
- **Safe edits & privacy:** Back up files and show diffs before manual edits; preserve unrelated hooks/settings. Never print or write secrets and never hardcode user hostnames, addresses, or usernames in skills or docs. Ask the user to restart running harness sessions instead of killing them.
- **Optional prompt export & Jev prompt labeling (off by default):** Explicitly ask whether the user wants Jev prompt labeling enabled and explain what it unlocks (`task_type`, `correction_kind`, `sentiment`, `friction_target`, `handoff_intent`, `proactive_gap`, `rework_severity`, plus optional diagnostic judgments).
  - Enabling it requires both `--prompt-export` on producers (prompts stay in SigNoz for its retention and are never kept raw in `introspection.*`; for Claude Code `--prompt-export` also sets `OTEL_LOG_ASSISTANT_RESPONSES=0`) and `[labels] typesafe_key_command` on the **analytics host** printing a TypeSafe AI API key from the user's secret manager (macOS Keychain, Linux `secret-tool`, or a `0600` file).
  - The host's `facts sync` sends egress-redacted prompts to TypeSafe AI's Jev API (`https://api.typesafe.ai/v1/systemone`, pinned `jev-1.14.0`) and writes labels only to `introspection.prompt_labels`. Producer laptops never hold the TypeSafe AI API key.

## Workflows

- [Setup](references/setup-workflow.md): single-machine host install/reinstall (`setup`), optional `gateway`/`relay` setup, first sync, and validation.
- [Harness configuration](references/harness-configuration-workflow.md): choosing and configuring individual harnesses (`harness configure` or `relay install`).
- [Producer onboarding](references/producer-onboarding-workflow.md): discovering, profiling, assessing, and watching unknown/upgraded producers.
- [Validation](references/validation-workflow.md): `doctor` / `relay doctor` checks and live end-to-end session verification.
- [Additional machines](references/additional-machines-workflow.md): forwarding telemetry and hooks from another machine via `relay` + `gateway` (or direct OTLP).

Adding a new harness or closing a signal gap is a code change; follow `AGENTS.md`.

## Output

- Steps run with command evidence (`setup`/`relay`/`doctor`/sync/validation).
- Files changed with backup paths, and any user actions required (e.g., restarting harness sessions).
- Per harness: captured signals and any gap with its reason; per candidate producer: signals enabling it would hide.
