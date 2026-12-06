# Validation workflow

Prove a harness's capture works: first check configuration with
`agent-introspection doctor`, which runs nothing in a harness, then, only when the user
wants a live check, run one short session.

## Configuration check

`agent-introspection doctor` is read-only: it writes nothing, never runs the prompt
labels' key command, and checks secrets for presence only. It prints one JSON object
(`passed`, `summary`, and `checks`, each with `name`, `status`, `detail`, `fix`, and,
for a per-harness check, `harness`) and exits 30 when any check fails; the report
still prints.

| Status | Meaning                                                                                                                        |
| ------ | ------------------------------------------------------------------------------------------------------------------------------ |
| `pass` | As expected.                                                                                                                   |
| `warn` | Works, but at risk or only partly (for example, a hooks endpoint the scheduled sync cannot see).                               |
| `fail` | A step is missing or wrong: follow `fix`, then rerun `doctor`.                                                                 |
| `off`  | An optional feature is not in use (prompt export, prompt labels, the dashboard service); turn it on only if the user wants it. |
| `info` | Nothing to fix here, for the record (for example, a harness version newer than the verified ones).                             |

Non-obvious check semantics:

- **Transport equivalence:** an exporter reaching the local collector over OTLP/gRPC
  (4317) or OTLP/HTTP (4318 or configured port) satisfies `export_settings`;
  `collector_grpc` only warns if an enabled harness relies on gRPC while 4317 is closed.
- **Additional machines (`[machine] role = "additional"`):** host-only checks report
  `info`; `host_collector` and `spool_sync` replace them (see the
  [additional machines workflow](additional-machines-workflow.md)). When ClickHouse is
  unreachable, `telemetry` and `drift` are not checked.
- **`prompt_export`:** reads a file's first prompt-export switch (`OTEL_LOG_USER_PROMPTS`
  or `log_user_prompt`). Off while the switch is off; warns if on without its companion
  guard (`OTEL_LOG_ASSISTANT_RESPONSES=0`) or if Codex homes disagree; reports `info`
  for a companion value set intentionally by hand (leave it if the user chose it).
- **`prompt_labels`:** reads only `[labels] openrouter_key_command`, never shell or omp
  credentials.
- **`disabled_harnesses`:** warns when a registry harness excluded from
  `[harnesses] enabled` still sent rows this week.
- **Options:** `--live` posts one empty OTLP/HTTP logs request (stores nothing) to verify
  collector reachability; `--drift` compares enabled harnesses against saved fingerprints
  (see [Watch](producer-onboarding-workflow.md#watch)).

Beyond `doctor`, check by hand:

- Each changed file has a backup (`harness configure` prints each backup path, for its
  settings and its hooks).
- `~/.omp/agent/config.yml` does not list the omp activity extension.

## Live check

1. In each harness, start a fresh session, submit a harmless prompt, run one command
   that fails (for example reading a missing file), and let the turn finish. For Codex
   exec, run one `codex exec` prompt.
2. After the next minute (the host's `facts sync`, or an additional machine's
   `spool sync` timer; run either now), check:
   - the spool backlog (`*.json` in `~/.local/share/agent-introspection/hook-inbox/`)
     drains to 0 and `hook-inbox/rejected/` stays empty
     (`agent-introspection spool status` counts both);
   - a probe record (the session's first hook event) is in
     `introspection.hook_events FINAL` with this machine's `host`;
   - the prompt event (`user_prompt`, `codex.user_prompt`, `omp.user_prompt`) reached
     SigNoz with text, and `introspection.prompt_labels` has a `labelled` row for it,
     while `introspection.logs` holds no `prompt` key;
   - Claude Code and omp: a `hook_events` `tool_call` whose `tool_calls` row carries
     `command_head` and `arguments_hash`; Claude Code: `prompt_submitted`,
     `tool_failure`, and `turn_stop` with `reasoning_tokens`;
   - no hook record holds prompt, argument, or output text, and `hooks.log` has no new
     failures.
3. In the dashboard, the Pipeline coverage grid shows the harness's routes healthy, and
   the session drill-down shows the task's type and correction flag.

## Done when

- `doctor` passes and each harness passes the live check, or each gap is explained (mark
  any unreachable signal `not emitted` in `signal_support.toml` with the upstream gap).
