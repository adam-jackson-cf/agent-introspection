# Step 3 Workflow: Import traces and refresh rollups

## Objective

Execute the approved idempotent import into ClickHouse and confirm snapshot and daily rollup refresh completion.

## Required actions

1. Run the approved import: `agent-introspection <config_flag> facts import <agreed_import_flags>` (do not pass `--discover`, `--dry-run`, or
   `--no-refresh`).
2. Record stdout JSON as `import_report`.
3. If `facts import` exits 0 with `import_report.totals.total_rows == 0` (for example, concurrent live capture ingested those sessions since Step 2),
   stop without proceeding to Step 4 and report `STATUS: no_new_rows` explaining that no new rows remained to import.
4. Otherwise, if the command exits non-zero or `import_report.refresh.snapshots_refreshed` is `false`, do not drop or truncate any `introspection.*`
   table (imports are deterministic and idempotent on retry); report stdout/stderr verbatim and end the workflow with `STATUS: blocked`.
5. Otherwise (`facts import` exited 0 with `import_report.totals.total_rows > 0` and `snapshots_refreshed == true`), proceed immediately to Step 4.

## Done when

- `facts import` exited 0 with `import_report.totals.total_rows > 0`.
- `import_report.refresh.snapshots_refreshed` is `true`.
