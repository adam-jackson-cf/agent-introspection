# Setup workflow

Single-machine host install (or reinstall after facts-store changes). Finish this workflow on the host before following the [additional machines workflow](additional-machines-workflow.md).

Run commands from the repository root. Install the CLI first so the scheduled job, hooks, and `setup` all run the current version. Check `agent-introspection setup --help` for the full flag list.

## Requirements

- Local single-node self-hosted SigNoz with ClickHouse 24.10+ (SigNoz Cloud and multi-node clusters are unsupported).
- ClickHouse HTTP reachable locally (`127.0.0.1:8123`, `localhost`, or container DNS like `*.orb.local`). If unpublished, the user may opt in to `scripts/signoz/docker-compose.clickhouse-http.yaml` (restarts ClickHouse; also binds OTLP/UI to loopback; requires Docker Compose 2.24.4+).
- [Bun](https://bun.sh) on `PATH` for the dashboard service (unless `--no-dashboard`), and Node 18+ or Bun for `relay.mjs` / `gateway.mjs`.
- ClickHouse user with `SELECT` on `signoz_traces.*`, `signoz_logs.*`, `system.view_refreshes` and DDL/DML on `introspection.*`.

SigNoz container layouts:

| Layout                            | ClickHouse container                   | Collector service | Collector config                |
| --------------------------------- | -------------------------------------- | ----------------- | ------------------------------- |
| Foundry (current; guided install) | `signoz-telemetrystore-clickhouse-0-0` | `ingester`        | `config.data` in `casting.yaml` |
| `deploy/docker` (deprecated)      | `signoz-clickhouse`                    | `otel-collector`  | `otel-collector-config.yaml`    |

## Steps

1. **Install CLI:** `uv tool install --force --reinstall .` then `agent-introspection --help`.
2. **Detect SigNoz:** `agent-introspection signoz detect` (pass `--clickhouse-url` / `--otlp-endpoint` if on non-default local ports). Connect to any existing SigNoz without modifying it.
3. **Install SigNoz (only on explicit user request when none exists):** run `bash .agents/skills/introspection-onboarding/scripts/signoz/install-signoz.sh --dry-run`, show the plan, and run without `--dry-run` only after confirmation (see [SigNoz scripts README](../scripts/signoz/README.md)).
4. **Confirm user decisions** (never ask them to paste a secret):
   - harnesses (`--harness`, repeatable; default `claude-code` + `codex`; opt-in `oh-my-pi`, `antigravity-cli`); note that upgrading an existing config without `[harnesses] enabled` preserves `oh-my-pi` automatically if its plugin is already installed;
   - prompt export (`--prompt-export`);
   - prompt labels (`--typesafe-key-command "<cmd>"`, optional);
   - non-default `[signoz]` options (`--clickhouse-url`, `--clickhouse-user`, `--clickhouse-password-command`, `--otlp-endpoint`) — note: when a ClickHouse password command is set, `setup` builds the dashboard and skips only background service install, printing the manual start command;
   - dashboard options (`--no-dashboard`, `--dashboard-port`, `--repo`) and backfill window (`--backfill-days`, default `90`);
   - optional telemetry gateway / loopback scrubber proxy setup (step 7 below).
5. **Preview:** `agent-introspection setup <options> --dry-run` and show the planned config diff, preflight result, and file changes.
6. **Run setup:** after confirmation, run `agent-introspection setup <options>` with a generous timeout (`facts backfill` can take several minutes). Every step is idempotent; if it stops on a failing step, fix at the owner and rerun.
   - If a reinstall drops a stored attribute, also run `OPTIMIZE TABLE introspection.spans FINAL` and `OPTIMIZE TABLE introspection.logs FINAL`.
   - On Linux, if `doctor` reports `linger = false`, ask the user to run `loginctl enable-linger "$USER"` so user units survive logout.
7. **Optional Telemetry Gateway & Scrubber Proxy setup:** `setup` installs `relay.mjs` hooks in `direct_otlp` mode automatically. If the user also wants the loopback OTLP scrubber proxy (`127.0.0.1:4319`) or Telemetry Gateway (`127.0.0.1:4320` with Bearer `--auth-token-file` + `canonical_events`):
   - `agent-introspection gateway install --service --dry-run` → confirm → run without `--dry-run` (creates managed `0o600` `~/.config/agent-introspection/gateway-auth-tokens`).
   - `agent-introspection relay install --mode gateway|direct_otlp [--proxy] [--prompt-export] [--harness ...] --dry-run` → confirm → run without `--dry-run`.
8. **Restart running harness sessions:** `setup` prints the relevant `pgrep` hints in `next:`. Ask the user to restart running sessions; never kill them.
9. **First sync & verify:** run `agent-introspection facts sync` (confirm `relay_spool` and `labels` have no error; allow ~1 minute for hook records to reach `hook_events`), then `agent-introspection doctor` and `agent-introspection relay doctor`.
10. **Validate:** follow the [validation workflow](validation-workflow.md), then run `introspection-health` over 90 days.

## Done when

- `doctor` and `relay doctor` pass, every step has evidence, and the dashboard Pipeline view is healthy over 90 days for every enabled harness (or each gap has a recorded reason).
