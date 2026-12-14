# Harness configuration workflow

Configure only the harnesses the user requests (`claude-code` and `codex` default on host `setup`; `oh-my-pi` and `antigravity-cli` opt-in). Candidate or unknown producers (such as `opencode`) go through the [producer onboarding workflow](producer-onboarding-workflow.md) first; `harness configure` refuses candidates.

## Choose harnesses

1. On the host, run `agent-introspection harness list` (read-only; `--no-version` skips invoking binaries) to see status, binaries, and verified versions.
2. Before enabling an additional harness, show `agent-introspection harness impact <key>` — a signal appears on the dashboard only if every enabled harness reaches it.
3. Record choices in `[harnesses] enabled` on the host using registry keys from `src/agent_introspection/facts/sql/signal_support.toml`.

## Harness-specific notes

- **Codex:** covers `$CODEX_HOME`, `~/.codex`, and Orca per-account homes (`harness configure` accepts `--root <home>` for others). Uses native OTLP only (no hooks; use `--proxy` with `relay.mjs install` to scrub native OTLP locally).
- **Antigravity CLI (`antigravity-cli` / `agy`):** `node relay.mjs install --harness agy` wires hooks, `statusLine`, and `~/.config/agy-otel/config.toml` in one pass. When using host `agent-introspection setup --harness antigravity-cli`, run `node relay.mjs install --harness agy` first if `agy-otel` hooks are not yet installed.

## Steps

1. **Check drift (on the host):** run `agent-introspection doctor --drift`. If a harness version is newer than `verified_versions` (`info`), verify event/attribute names have not drifted.
2. **Configure (`node relay.mjs install` or `agent-introspection harness configure`):**
   - **Unified Node-only configurator (recommended for gateway, `--proxy`, client machines, and `agy`):** preview with `node relay.mjs install --harness <key> [--mode gateway|direct_otlp] [--endpoint <url>] [--proxy] [--prompt-export] --dry-run`, confirm, then apply. Configures both native OTLP export settings and hooks/extensions/statusline in one idempotent pass. Remove managed hooks and proxy service with `node relay.mjs uninstall [--dry-run]`.
   - **Host CLI (`harness configure`):** preview with `agent-introspection harness configure <key> --dry-run` (see `--help` for `--force`, `--root`, `--prompt-export`), confirm, then apply. Installs `relay.mjs` and hooks for hook-backed harnesses (`claude-code`, `oh-my-pi`); preserves existing exporters reaching the target collector unless `--force` is passed. Remove relay hooks via `agent-introspection harness remove-hooks <key> [--dry-run]`.
3. **Prompt export (opt-in):** follow the consent rule in `SKILL.md`. Prompt labels also require `[labels] typesafe_key_command` on the host.
4. **Restart** running sessions of each changed harness (ask the user; never kill sessions).
5. **Verify:** run `node ~/.local/lib/agent-introspection/relay.mjs doctor` (and `agent-introspection doctor` on the host), confirm every enabled-harness check passes or has an accepted status, and complete the [validation workflow](validation-workflow.md).
