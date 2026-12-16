# Step 0 Workflow: Preflight environment and facts store

## Objective

Confirm `agent-introspection` is installed on an analytics host with an initialized ClickHouse facts store before discovering local traces.

## Required actions

1. Define `<config_flag>`: empty string by default (uses `agent-introspection` default config); if the user supplies a custom config path
   `<config_path>`, set `<config_flag>` to `--config <config_path>` for every command in Steps 0-4.
2. Check CLI availability, facts store, and machine role by running `agent-introspection <config_flag> facts status`. If `agent-introspection` is not
   found, stop immediately, instruct the user to install Agent Introspection before retrying, and report `STATUS: blocked`.
3. If stderr reports that this machine has `[machine] role = "additional"` (no local ClickHouse access), stop immediately, instruct the user to run
   this workflow on the analytics host that owns ClickHouse, and report `STATUS: blocked`.
4. If `facts status` fails because `introspection` tables are missing, **STOP** and ask the exact question:
   "The `introspection` tables are missing in your configured ClickHouse instance. Should I run `agent-introspection <config_flag> facts install`
   now, or stop?" and end the turn.
5. Resume from the Step 0 STOP: if the user approves install, run `agent-introspection <config_flag> facts install` (if it exits non-zero, report its
   stderr verbatim and end with `STATUS: blocked`), then re-run `agent-introspection <config_flag> facts status` (if it still fails, report stderr
   verbatim and end with `STATUS: blocked`); if the user rejects or chooses to stop, end with zero writes and report `STATUS: blocked`.
6. If `facts status` exits non-zero for any other reason (such as unreachable ClickHouse, a missing or invalid `--config` file, or authentication
   error), report stderr verbatim and end the workflow with zero writes and `STATUS: blocked`.
7. When `facts status` exits 0, proceed to Step 1.

## Done when

- `agent-introspection <config_flag> facts status` exits 0 on the analytics host.
- `<config_flag>` is recorded for downstream steps.
