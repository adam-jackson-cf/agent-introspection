# Setup workflow

Single-machine host install (or reinstall after facts-store changes). Finish this workflow on the host before following the [additional machines workflow](additional-machines-workflow.md). For containerized Docker or Podman host deployment, see [`deploy/README.md`](../../../../deploy/README.md).

Run `agent-introspection` from anywhere when installed via `@adam-jackson-cf/agent-introspection` (it auto-discovers its sibling pre-built `dashboard/` and `telemetry/` bundles), or from a repository checkout (or pass `--repo <path>`). Check `agent-introspection setup --help` for the full flag list.

## Requirements

- Self-hosted SigNoz with ClickHouse 24.10+ (SigNoz Cloud and multi-node clusters are unsupported).
- ClickHouse HTTP reachable locally (loopback IP, `localhost`, `*.localhost`, or `*.orb.local`), or a remote/container ClickHouse with `--allow-remote-clickhouse`. If local ClickHouse HTTP is unpublished, the user may opt in to `.agents/skills/introspection-onboarding/scripts/signoz/docker-compose.clickhouse-http.yaml` (requires Compose 2.24.4+).
- Node.js ≥18 only when installed from `@adam-jackson-cf/agent-introspection` (includes CLI, pre-built dashboard, `relay.mjs`/`gateway.mjs`, and skills), plus [Bun](https://bun.sh) only if building bundles from a source checkout.
- ClickHouse user with `SELECT` on `signoz_traces.*`, `signoz_logs.*`, `system.view_refreshes` and DDL/DML on `introspection.*`.

## Steps

1. **Install CLI & skills:** install `@adam-jackson-cf/agent-introspection` (from GitHub Releases `.tgz`, GitHub Packages, or your enterprise npm mirror) and register skills via `agent-introspection skills install`; or build from a git checkout with `bun telemetry/build.ts && bun packages/cli/build.ts`. Verify `agent-introspection --help`.
2. **Detect SigNoz:** `agent-introspection signoz detect` (checks Docker or Podman; pass `--clickhouse-url` / `--otlp-endpoint` for non-default endpoints). Connect to any existing SigNoz without modifying it.
3. **Install SigNoz (only on explicit user request when none exists):** run `bash .agents/skills/introspection-onboarding/scripts/signoz/install-signoz.sh --dry-run`, show the plan, and run without `--dry-run` only after confirmation (see [SigNoz scripts README](../scripts/signoz/README.md)).
4. **Confirm user decisions** (never ask them to paste a secret):
   - harnesses: `--harness` is repeatable and **replaces** the defaults (`claude-code`, `codex`), so repeat every desired harness (`oh-my-pi`, `antigravity-cli` are opt-in);
   - **optional Jev prompt labeling (off by default):** explicitly ask whether the user wants prompt labeling turned on, and explain what it means:
     - **What it adds:** classifies user prompts into `task_type`, `correction_kind`, `sentiment`, `friction_target` (assistant vs. tooling vs. external/user), `handoff_intent`, `proactive_gap`, and `rework_severity`, and enables optional diagnostic judgments.
     - **Data boundary:** requires `--prompt-export` on producers (prompts live in SigNoz for its retention, never raw in `introspection.*`); the host's `facts sync` egress-redacts prompts and sends them to TypeSafe AI's Jev API (`https://api.typesafe.ai/v1/systemone`, pinned `jev-1.14.0`), storing labels only in `introspection.prompt_labels`.
     - **API key setup (host only):** if the user opts in, help them point `--typesafe-key-command "<cmd>"` (written to `[labels] typesafe_key_command` in `~/.config/agent-introspection/config.toml`) at a command that prints their TypeSafe AI API key from their secret store (e.g., macOS Keychain `security find-generic-password -s typesafe -w`, Linux `secret-tool`, or reading a `0600` file — never store or echo the raw key) and also pass `--prompt-export`. If they decline, leave both off (`doctor` reporting `off` for `prompt_export` / `prompt_labels` is expected);
   - non-default `[signoz]` options (`--clickhouse-url`, `--clickhouse-user`, `--clickhouse-password-command`, `--otlp-endpoint`, `--allow-remote-clickhouse`); when a ClickHouse password command is set, `setup` builds the dashboard and skips background service install, printing the manual start command (for unattended authenticated deployments, use `INTROSPECTION_CLICKHOUSE_PASSWORD_FILE` or `deploy/compose.yaml`);
   - dashboard options (`--no-dashboard`, `--dashboard-port`, `--repo`), `--no-schedule` (for containers without a user launchd/systemd bus; ClickHouse's built-in refreshable views still run every minute), backfill window (`--backfill-days`, default `90`), and optional Telemetry Gateway / loopback scrubber proxy (step 7).
5. **Preview:** `agent-introspection setup <options> --dry-run` and show the planned config diff, preflight result, and file changes.
6. **Run setup:** after confirmation, run `agent-introspection setup <options>` with a generous timeout (`facts backfill` can take several minutes). Every step is idempotent; fix any failing step at the owner and rerun.
   - If a reinstall drops a stored attribute, run `OPTIMIZE TABLE introspection.spans FINAL` and `OPTIMIZE TABLE introspection.logs FINAL`.
   - On Linux, if `doctor` warns on `schedule_linger`, ask the user to run `loginctl enable-linger "$USER"` so user units survive logout.
7. **Optional Telemetry Gateway & loopback scrubber proxy:** `setup` wires hooks via `relay.mjs` in `direct_otlp` mode for hook-backed harnesses and leaves native OTLP direct to SigNoz. To add the loopback OTLP scrubber proxy (`127.0.0.1:4319`) and/or Telemetry Gateway (`127.0.0.1:4320`):
   - `INTROSPECTION_GATEWAY_AUTH_TOKENS=<token> node telemetry/dist/gateway.mjs install --listen 127.0.0.1:4320 --upstream http://127.0.0.1:4318 --service --dry-run` → confirm → run without `--dry-run` (creates `0o600` `~/.config/agent-introspection/gateway-auth-tokens`; without an env token or `--auth-token-file`, the gateway installs unauthenticated).
   - `AGENT_INTROSPECTION_RELAY_AUTH_TOKEN=<token> node telemetry/dist/relay.mjs install --mode gateway --endpoint http://127.0.0.1:4320 --proxy --save-auth-token [--prompt-export] --harness <key> ... --dry-run` → confirm → run without `--dry-run` (wires both native OTLP export settings and hooks/statusline for all selected harnesses, including `antigravity-cli`).
8. **Restart running harness sessions:** ask the user to restart running sessions of each configured harness (`setup` prints `pgrep` hints for `claude`, `codex`, `omp`; restart `agy` too if enabled); never kill sessions.
9. **First sync & verify:** run `agent-introspection facts sync` (triggers an immediate refresh of `hook_events` and runs optional prompt labeling), then `agent-introspection doctor` and `node ~/.local/lib/agent-introspection/relay.mjs doctor`.
10. **Validate:** follow the [validation workflow](validation-workflow.md), then run `introspection-health` over 90 days.

## Done when

- `doctor` and `relay.mjs doctor` pass, every step has evidence, and the dashboard Pipeline view is healthy over 90 days for every enabled harness (or each gap has a recorded reason).
