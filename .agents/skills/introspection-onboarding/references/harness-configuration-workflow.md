# Harness configuration workflow

Configure only the harnesses the user requests (`claude-code` and `codex` default; `oh-my-pi` and `antigravity-cli` opt-in). Candidate or unknown producers (such as `opencode`) go through the [producer onboarding workflow](producer-onboarding-workflow.md) first; `harness configure` refuses candidates.

## Choose harnesses

1. Run `agent-introspection harness list` (read-only; `--no-version` skips invoking binaries) to see status, binaries, and verified versions.
2. Before enabling an additional harness, show `agent-introspection harness impact <key>` — a signal appears on the dashboard only if every enabled harness reaches it.
3. Record choices in `[harnesses] enabled` using registry keys from `src/agent_introspection/facts/sql/signal_support.toml`.

## Harness-specific notes

- **Codex:** covers `$CODEX_HOME`, `~/.codex`, and Orca per-account homes (pass `--root <home>` for others). Uses native OTLP only (no hooks; use `relay install --proxy --harness codex` to scrub native OTLP locally).
- **Antigravity CLI (`antigravity-cli` / `agy`):** run `agent-introspection relay install --harness agy` _before_ `harness configure agy` or `setup --harness antigravity-cli` (`harness configure agy` requires the `relay.mjs` hooks and statusline to exist).

## Steps

1. **Check drift:** run `agent-introspection doctor --drift`. If a harness version is newer than `verified_versions` (`info`), verify event/attribute names have not drifted.
2. **Configure (`harness configure` or `relay install`):**
   - **`harness configure`:** preview with `agent-introspection harness configure <key> --dry-run` (see `--help` for `--force`, `--root`, `--prompt-export`), confirm, then apply. Installs `relay.mjs` and hooks for hook-backed harnesses (`claude-code`, `oh-my-pi`); preserves existing exporters reaching the target collector unless `--force` is passed. Remove relay hooks only via `agent-introspection harness remove-hooks <key> [--dry-run]`.
   - **`relay install` (gateway / scrubber proxy / `agy`):** preview with `agent-introspection relay install --harness <key> [--mode gateway|direct_otlp] [--endpoint <url>] [--proxy] [--prompt-export] --dry-run`, confirm, then apply.
3. **Prompt export (opt-in):** follow the consent rule in `SKILL.md`. Prompt labels also require `[labels] typesafe_key_command`.
4. **Restart** running sessions of each changed harness (ask the user; never kill sessions).
5. **Verify:** run `agent-introspection doctor` and `agent-introspection relay doctor`, confirm every enabled-harness check passes or has an accepted status, and complete the [validation workflow](validation-workflow.md).
