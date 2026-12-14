# Validation workflow

Prove capture end to end: check configuration with `agent-introspection doctor` (on the host) and `node ~/.local/lib/agent-introspection/relay.mjs doctor`, then run a short live session when end-to-end proof is needed.

## Configuration check

`agent-introspection doctor` is read-only (never executes `[labels] typesafe_key_command` or prints secrets); stderr prints `detail` and `fix` for `fail`/`warn` checks (stdout JSON includes all check details). Add `--live` for collector reachability and `--drift` for fingerprint comparison.

| Status | Meaning                                                                                                 |
| ------ | ------------------------------------------------------------------------------------------------------- |
| `pass` | As expected.                                                                                            |
| `warn` | Works, but partial/at risk — follow `fix` or confirm accepted reason (e.g. `clickhouse_rbac`).          |
| `fail` | Missing or broken — follow `fix` and rerun `doctor`.                                                    |
| `off`  | Optional feature disabled (prompt export, prompt labels, dashboard service).                            |
| `info` | Informational only (e.g. harness version newer than `verified_versions`, or host-only check on client). |

Key checks `doctor` cannot decide for you:

- **`prompt_export`:** `doctor` inspects harness config files (not `relay.toml`); leave user-set companion flags (such as `OTEL_LOG_ASSISTANT_RESPONSES`) alone if `info`.
- **Backups:** confirm backups exist for every modified config file.
- **Relay:** run `node ~/.local/lib/agent-introspection/relay.mjs doctor` (or `agent-introspection relay doctor` on hosts with the CLI; verifies `relay.toml`, spool, scrubber canary, upstream reachability/auth, and optional proxy `/healthz`).

## Live check

1. In each enabled harness, start a fresh session, submit a harmless prompt, trigger one failing command (e.g., reading a missing file), and let the turn complete. For Codex exec, run one `codex exec` prompt.
2. After the next refresh (or after `agent-introspection facts sync` / `node ~/.local/lib/agent-introspection/relay.mjs flush`):
   - **Spool drains to 0** with no rejected files (`node ~/.local/lib/agent-introspection/relay.mjs doctor`) and no new errors in `~/.local/state/agent-introspection/relay/relay.log`.
   - **Records land in ClickHouse** under this machine's host name: `spans`/`logs` for native OTLP harnesses, `hook_events` for hook-backed harnesses (`claude-code`, `oh-my-pi`), and `canonical_events` when running in `gateway` mode.
   - **Prompt export & labels (only if enabled):** prompt event reaches SigNoz while `introspection.logs` stores no raw prompt; if `[labels] typesafe_key_command` is set, `introspection.prompt_labels` gains a `labelled` row.
   - **Sanitization:** no stored hook or facts row contains raw prompt, argument, or output text.
3. In the dashboard, `/pipeline/coverage` shows the harness's routes healthy, and following a session link to `/session?harness=<harness>&session=<id>` shows turns, usage, calls, and (when labels are enabled) task type and correction flag.

## Done when

- `doctor` and `relay doctor` pass and each enabled harness passes the live check, or any gap is explained (mark unreachable signals `not emitted` in `signal_support.toml`).
