# Step 2 Workflow: Preview dry-run import counts

## Objective

Parse agreed trace files without writing to ClickHouse and obtain explicit user approval of exact row and session counts before import.

## Required actions

1. Run the dry-run preview: `agent-introspection <config_flag> facts import --dry-run <agreed_import_flags>` and record stdout JSON as `dry_run_report`.
2. If the command exits non-zero, report stderr verbatim: return to Step 0 if `introspection` tables are missing, or otherwise end the workflow with
   zero ClickHouse writes and `STATUS: blocked`.
3. If `dry_run_report.totals.total_rows == 0`, explain why using `sessions_skipped_existing`, `sessions_empty`, and the date window, then **STOP**
   and ask the exact question: "Dry-run found 0 new rows to import. Should I return to Step 1 to widen paths or dates, retry with `--include-existing`,
   or stop?" and end the turn.
4. Resume from the zero-row STOP: if the user chooses Step 1, return to Step 1; if the user chooses `--include-existing`, add `--include-existing` to
   `<agreed_import_flags>` and re-run Step 2; if the user chooses stop, end the workflow with zero ClickHouse writes and report `STATUS: no_new_rows`.
5. When `dry_run_report.totals.total_rows > 0`, present a concise per-harness and totals summary of sessions (imported and skipped), total rows,
   date bounds (`earliest_ts`..`latest_ts`), and any malformed lines. Note that raw prompts and secrets are redacted per
   [harness-locations.md](harness-locations.md).
6. Record `<total_rows>` as `dry_run_report.totals.total_rows` and `<sessions_imported>` as `dry_run_report.totals.sessions_imported`.
7. **STOP**: Ask the exact question: "Proceed with importing these <total_rows> rows (<sessions_imported> sessions) into ClickHouse and refreshing
   snapshots and rollups?" and end the turn.
8. Resume from the Step 2 write STOP: if the user approves, proceed to Step 3 with the exact `<agreed_import_flags>` previewed here; if the user only
   narrows scope or sets `--max-files`, `--include-existing`, or `--host`, update `<agreed_import_flags>` and re-run Step 2; for any other scope
   change, return to Step 1; if the user cancels or rejects, end the workflow with zero ClickHouse writes and report `STATUS: cancelled`.

## Done when

- `facts import --dry-run` exited 0 with `dry_run_report.totals.total_rows > 0`.
- The user explicitly approved importing `<total_rows>` rows into ClickHouse.
