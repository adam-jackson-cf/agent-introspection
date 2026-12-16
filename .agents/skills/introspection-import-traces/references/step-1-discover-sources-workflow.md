# Step 1 Workflow: Discover sources and agree scope

## Objective

Inspect local harness trace directories read-only and obtain explicit user agreement on target locations, harnesses, window, and import flags.

## Required actions

1. Initialize discovery flags from the user's request and [harness-locations.md](harness-locations.md):
   - `<window_flags>`: default `--days 30`; if the user specified `--days <N>` (`0` for all history) or `--since`/`--until`, use those instead.
   - `<harness_flags>`: default empty (all four harnesses: `claude-code`, `codex`, `oh-my-pi`, `antigravity-cli`); otherwise repeat `--harness <harness>`.
   - `<source_flags>`: default empty (use default roots); if the user named custom paths, repeat `--source <harness>=<source_path>` and add
     `--no-defaults` when the user wants only explicit paths.
   - `<max_files_flag>`: default empty (unlimited); set `--max-files <N>` if the user requested a cap (selects the `<N>` newest eligible files per harness).
   - `<include_existing_flag>`: default empty (skip existing ClickHouse sessions); set `--include-existing` only if requested.
   - `<host_flag>`: default empty (local short hostname); set `--host <host>` if importing traces copied from another machine.
2. Run read-only discovery: `agent-introspection <config_flag> facts import --discover <window_flags> <harness_flags> <source_flags> <max_files_flag>`
   and record stdout JSON as `discovery_report`. If the command exits non-zero, report stderr verbatim and end with zero writes and `STATUS: blocked`.
3. Never read or print raw prompt contents or secrets from trace files.
4. Present a concise table from `discovery_report` showing per harness: sanitized root paths, `origin` (`default` or `agreed`), `exists`, `files`,
   `eligible_files`, `size_mb`, and `earliest_mtime`..`latest_mtime`, followed by the proposed `<window_flags>`, `<max_files_flag>`,
   `<include_existing_flag>`, and `<host_flag>`. If total eligible size exceeds 500 MB and `<max_files_flag>` is empty, suggest `--max-files 25`
   as a fast starter slice.
5. **STOP**: Ask the exact question: "Do you agree to import from these harness locations and scope, or would you like to add or change paths,
   harnesses, date range, or file limits?" and end the turn.
6. Resume from the Step 1 STOP:
   - If the user approves as shown, lock `<agreed_import_flags>` as the combined `<window_flags>`, `<harness_flags>`, `<source_flags>`,
     `<max_files_flag>`, `<include_existing_flag>`, and `<host_flag>`, then proceed to Step 2.
   - If the user adds new `--source` paths or widens harnesses or dates, update the flags and repeat items 2-5 (re-run `--discover`, present the
     updated table and size guidance, and re-ask the Step 1 STOP question). If the user only narrows scope or sets `--max-files`,
     `--include-existing`, or `--host`, update the flags, lock `<agreed_import_flags>`, and proceed directly to Step 2.
   - If the user cancels or rejects, end the workflow with zero ClickHouse writes and report `STATUS: cancelled`.

## Done when

- `discovery_report` was generated with `facts import --discover` and shown to the user.
- The user explicitly approved `<agreed_import_flags>` (locations, harnesses, window, and optional caps/flags).
