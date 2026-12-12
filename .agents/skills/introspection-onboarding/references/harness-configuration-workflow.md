# Harness configuration workflow

Configure only the harnesses the user requests so every dashboard signal each can produce reaches the facts store. Each registered harness profile lives in `src/agent_introspection/harness_profiles/<key>.toml` (`claude-code.toml`, `codex.toml`, `omp.toml`, `agy.toml`).

## Choose the harnesses

1. Ask which harnesses to enable (`claude-code` and `codex` are default; `oh-my-pi` and `antigravity-cli` are opt-in). Run `agent-introspection harness list` (read-only; `--no-version` skips invoking binaries) to see status, binaries, and verified versions.
2. Record choices in `[harnesses] enabled` using registry keys from `src/agent_introspection/facts_sql/signal_support.toml` (`codex` expands to `codex-app-server`, `codex_cli_rs`, and `codex_exec`).
3. **Parity check:** before adding a harness, show `agent-introspection harness impact <key>` — a signal is shown on the dashboard only if every enabled harness can reach it.
4. Registered harnesses (`claude-code`, `codex`, `oh-my-pi`, `antigravity-cli`) follow the steps below. Candidate or unknown producers (such as `opencode`) go through the [producer onboarding workflow](producer-onboarding-workflow.md) first; `harness configure` refuses candidates.

## Non-obvious profile & runtime details

- **Claude Code:** `OTEL_SERVICE_NAME` is set explicitly so sessions launched from another harness's shell do not inherit that harness's service name.
- **Codex:** covers `$CODEX_HOME` (if set), `~/.codex`, and Orca per-account homes matching `home_globs` in `codex.toml` (pass `--root <home>` for others). Codex needs no activity hooks (its signals are native; with `edge install --proxy --harness codex`, native OTLP routes through the loopback scrubber proxy).
- **omp (`oh-my-pi`):** `harness configure` links the managed activity plugin via `omp plugin link`. If an earlier install left `~/.omp/agent/extensions/agent-introspection-activity.ts` or an `extensions:` entry in `~/.omp/agent/config.yml`, back up `config.yml`, show the diff, and remove both. When `edge.mjs` is installed, `activity.ts` imports `edge.mjs` in-process and reads `prompt_export` from `edge.toml` rather than `AGENT_INTROSPECTION_OMP_PROMPT_EXPORT`.
- **Antigravity CLI (`antigravity-cli` / `agy`):** via `harness configure agy`, requires the `agy-otel` exporter plugin (`exporter = "agy-otel"` in `agy.toml`). Via `edge install --harness agy`, `edge.mjs` replaces standalone `agy-otel` using native hooks + `statusline agy`.

## Steps

1. **Check versions & drift:** run `agent-introspection doctor` (add `--drift` to compare against saved fingerprints; see [Watch](producer-onboarding-workflow.md#watch)). If a harness version is newer than `verified_versions` (`info`), verify event/attribute names haven't drifted.
2. **Configure via `harness configure` (standard Python hook path) or `edge install` (zero-dep Node/Bun edge path):**
   - **Standard path:** preview with `agent-introspection harness configure <key> --dry-run` (see `harness configure --help` for `--force`, `--root`, `--prompt-export`), confirm with the user, then run without `--dry-run`.
     - Existing exporters already reaching the target collector over OTLP/gRPC (4317) or OTLP/HTTP (4318 / configured port) report `satisfied` and are preserved unless `--force` is passed.
     - Removes hooks only (keeping export settings) via `agent-introspection harness remove-hooks <key> [--dry-run] [--root ...]`. Note: `remove-hooks` removes legacy `activity-shim.sh` entries, not `edge.mjs` hooks.
   - **Edge path (opt-in):** preview with `agent-introspection edge install --harness <key> [--mode ingest|direct_otlp] [--proxy] [--prompt-export] --dry-run`, confirm, then run without `--dry-run`. Installs `~/.local/lib/agent-introspection/edge.mjs` and `~/.config/agent-introspection/edge.toml` (plus LaunchAgent/systemd unit for the loopback scrubber proxy when `--proxy` is passed).
3. **Prompt export (opt-in only after user confirmation):**
   - Pass `--prompt-export` with `--dry-run` first.
   - **Claude Code caveat:** `--prompt-export` writes `OTEL_LOG_USER_PROMPTS=1` and `OTEL_LOG_ASSISTANT_RESPONSES=0`. If `--dry-run` shows changing a user-chosen `OTEL_LOG_ASSISTANT_RESPONSES=1` to `0`, stop and confirm before applying.
   - Prompt labels also require `[labels] typesafe_key_command`.
4. **Restart** running sessions of each changed harness (ask the user; never kill sessions).
5. **Verify:** run `agent-introspection doctor` (and `agent-introspection edge doctor` if using `edge.mjs`) and confirm all enabled-harness checks (`binary`, `config_files`, `export_settings`, `activity_hooks`, `activity_shim`/`hook_config`, `exporter`, `prompt_export`, `hook_otel_parity`, `otel_host_resource`) pass or have an accepted status.

## Done when

- `doctor` (and `edge doctor`, if applicable) passes for each configured harness, changed files have backups, hooks point to managed paths, and the [validation workflow](validation-workflow.md) passes.
