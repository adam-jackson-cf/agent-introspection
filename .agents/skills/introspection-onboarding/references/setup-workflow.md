# Setup workflow

Single-machine host install (or reinstall after facts-store changes). Finish this workflow on the host before following the [additional machines workflow](additional-machines-workflow.md).

Run commands from the repository root (or pass `--repo <path>`). Check `agent-introspection setup --help` for the full flag list.

## Requirements

- Local single-node self-hosted SigNoz with ClickHouse 24.10+ (SigNoz Cloud and multi-node clusters are unsupported).
- ClickHouse HTTP reachable locally (loopback IP, `localhost`, `*.localhost`, or `*.orb.local`). If unpublished, the user may opt in to `.agents/skills/introspection-onboarding/scripts/signoz/docker-compose.clickhouse-http.yaml` (requires Docker Compose 2.24.4+).
- [Bun](https://bun.sh) on `PATH` for the dashboard service (unless `--no-dashboard`), and Node.js ≥18 or Bun for `relay.mjs` / `gateway.mjs`.
- ClickHouse user with `SELECT` on `signoz_traces.*`, `signoz_logs.*`, `system.view_refreshes` and DDL/DML on `introspection.*`.

## Steps

1. **Install CLI:** `uv tool install --force --reinstall .` then `agent-introspection --help`.
2. **Detect SigNoz:** `agent-introspection signoz detect` (pass `--clickhouse-url` / `--otlp-endpoint` for non-default local endpoints). Connect to any existing SigNoz without modifying it.
3. **Install SigNoz (only on explicit user request when none exists):** run `bash .agents/skills/introspection-onboarding/scripts/signoz/install-signoz.sh --dry-run`, show the plan, and run without `--dry-run` only after confirmation (see [SigNoz scripts README](../scripts/signoz/README.md)).
4. **Confirm user decisions** (never ask them to paste a secret):
   - harnesses: `--harness` is repeatable and **replaces** the defaults (`claude-code`, `codex`), so repeat every desired harness (`oh-my-pi`, `antigravity-cli` are opt-in). If enabling `antigravity-cli` on a fresh machine, run `agent-introspection relay install --harness agy` first (its exporter check requires `relay.mjs` hooks/statusline);
   - prompt export (`--prompt-export`) and optional TypeSafe AI prompt-labeling key command (`--typesafe-key-command "<cmd>"`);
   - non-default `[signoz]` options (`--clickhouse-url`, `--clickhouse-user`, `--clickhouse-password-command`, `--otlp-endpoint`); when a ClickHouse password command is set, `setup` builds the dashboard and skips background service install, printing the manual start command;
   - dashboard options (`--no-dashboard`, `--dashboard-port`, `--repo`), backfill window (`--backfill-days`, default `90`), and optional Telemetry Gateway / loopback scrubber proxy (step 7).
5. **Preview:** `agent-introspection setup <options> --dry-run` and show the planned config diff, preflight result, and file changes.
6. **Run setup:** after confirmation, run `agent-introspection setup <options>` with a generous timeout (`facts backfill` can take several minutes). Every step is idempotent; fix any failing step at the owner and rerun.
   - If a reinstall drops a stored attribute, run `OPTIMIZE TABLE introspection.spans FINAL` and `OPTIMIZE TABLE introspection.logs FINAL`.
   - On Linux, if `doctor` warns on `schedule_linger`, ask the user to run `loginctl enable-linger "$USER"` so user units survive logout.
7. **Optional Telemetry Gateway & loopback scrubber proxy:** `setup` wires hooks via `relay.mjs` in `direct_otlp` mode for hook-backed harnesses (`claude-code`, `oh-my-pi`) and leaves native OTLP direct to SigNoz. To add the loopback OTLP scrubber proxy (`127.0.0.1:4319`) and/or Telemetry Gateway (`127.0.0.1:4320`):
   - `INTROSPECTION_GATEWAY_AUTH_TOKENS=<token> agent-introspection gateway install --service --dry-run` → confirm → run without `--dry-run` (creates `0o600` `~/.config/agent-introspection/gateway-auth-tokens`; without an env token or `--auth-token-file`, the gateway installs unauthenticated).
   - `agent-introspection relay install --mode gateway --endpoint http://127.0.0.1:4320 [--proxy] [--prompt-export] --harness <key> ... --dry-run` → confirm → run without `--dry-run`. Always pass `--endpoint` and `--harness` explicitly (omitting them can fall back to `[signoz] otlp_endpoint` or default to `claude-code` + `agy`).
8. **Restart running harness sessions:** ask the user to restart running sessions of each configured harness (`setup` prints `pgrep` hints for `claude`, `codex`, `omp`; restart `agy` too if enabled); never kill sessions.
9. **First sync & verify:** run `agent-introspection facts sync` (confirm `labels` has no error; refreshes `hook_events` synchronously), then `agent-introspection doctor` and `agent-introspection relay doctor`.
10. **Validate:** follow the [validation workflow](validation-workflow.md), then run `introspection-health` over 90 days.

## Done when

- `doctor` and `relay doctor` pass, every step has evidence, and the dashboard Pipeline view is healthy over 90 days for every enabled harness (or each gap has a recorded reason).
