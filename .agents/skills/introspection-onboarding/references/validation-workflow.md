# Validation workflow

Prove capture end to end: first check configuration with `agent-introspection doctor` and `agent-introspection relay doctor`, then run a short live session when the user wants end-to-end proof.

## Configuration check

`agent-introspection doctor` is read-only (never executes `[labels] typesafe_key_command` or prints secrets) and prints a `detail` and `fix` for every non-passing check. Add `--live` to verify collector reachability and `--drift` to compare against saved fingerprints.

| Status | Meaning                                                                                                                            |
| ------ | ---------------------------------------------------------------------------------------------------------------------------------- |
| `pass` | As expected.                                                                                                                       |
| `warn` | Works, but at risk or partial (follow `fix` or confirm accepted reason, e.g., `clickhouse_rbac` on local default ClickHouse user). |
| `fail` | Missing or broken: follow `fix` and rerun `doctor`.                                                                                |
| `off`  | Optional feature disabled (prompt export, prompt labels, dashboard service).                                                       |
| `info` | Informational only (e.g., harness version newer than `verified_versions`, or host-only check on an additional machine).            |

Key nuances `doctor` cannot decide for you:

- **`prompt_export`:** inspects each harness's prompt switch (`OTEL_LOG_USER_PROMPTS`, `log_user_prompt`, `AGENT_INTROSPECTION_OMP_PROMPT_EXPORT`, `export_prompts`, or `relay.toml` `prompt_export`). If a companion setting (like `OTEL_LOG_ASSISTANT_RESPONSES`) reports `info` because the user set it by hand, leave it alone.
- **Manual checks:** confirm backups exist for every modified file, and confirm `~/.omp/agent/config.yml` does not list a stale `agent-introspection-activity.ts` extension.
- **Relay check:** run `agent-introspection relay doctor` (verifies `relay.toml`, relay spool, in-process scrubber canary, upstream auth/reachability, and optional proxy `/healthz`).

## Live check

1. In each enabled harness, start a fresh session, submit a harmless prompt, trigger one failing command (e.g., reading a missing file), and let the turn complete. For Codex exec, run one `codex exec` prompt.
2. After the next minute (or after running `agent-introspection facts sync` / `relay flush`):
   - **Spool drains to 0** with no rejected files (`agent-introspection relay doctor` for `~/.local/state/agent-introspection/relay/spool/`), and no new errors in `relay.log`.
   - **Native & hook records land in ClickHouse** with this machine's host name:
     - **Claude Code & omp:** `introspection.hook_events FINAL` receives hook rows (`tool_call` with `command_head`/`arguments_hash`; Claude Code also emits `prompt_submitted`, `tool_failure`, `turn_stop` with `reasoning_tokens`, `turn_failure`, `subagent_start`, `compaction`), alongside native OTLP rows in `spans`/`logs`.
     - **Codex:** native OTLP rows land in `introspection.spans` and `introspection.logs` (Codex does not write `hook_events`).
     - **Antigravity CLI (`antigravity-cli`):** OTLP spans/logs land via `agy-otel` or `relay.mjs` (plus `introspection.canonical_events` when running in `gateway` mode).
   - **Prompt export & labels (only if enabled):** the prompt event (`user_prompt`, `codex.user_prompt`, `omp.user_prompt`, `agy.user_prompt`) reached SigNoz while `introspection.logs` stores no `prompt` key; if `[labels] typesafe_key_command` is also configured, `introspection.prompt_labels` gains a `labelled` row.
   - **Sanitization:** no stored hook or facts row contains raw prompt, argument, or output text.
3. In the dashboard, `/pipeline/coverage` shows the harness's routes healthy, and `/session` shows the session's turns, usage, calls, and (when labels are enabled) task type and correction flag.

## Done when

- `doctor` and `relay doctor` pass and each enabled harness passes the live check, or any gap is explained (mark unreachable signals `not emitted` in `signal_support.toml`).
