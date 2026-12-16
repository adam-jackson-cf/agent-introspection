---
name: "introspection-import-traces"
description: "Use when bootstrapping a local Agent Introspection dataset by importing existing trace files from supported harnesses into ClickHouse."
---

# Workflow

Supporting references: [harness-locations](references/harness-locations.md)

### Step 0: Preflight environment and facts store

- **Purpose**: Verify CLI availability, analytics-host topology, and ClickHouse facts tables before scanning local traces.
- **When**: Run once before discovering trace locations.
- **STOP**: Gates initializing the local facts store when tables are missing (skipped when status succeeds).
- Verify CLI availability and local facts-store status.
- Where this skill is silent, use judgement: keep existing content, make no irreversible write,
  ask the user once when the choice changes the outcome, and state the choice in the result.
- Workflow: [references/step-0-preflight-workflow.md](references/step-0-preflight-workflow.md)

### Step 1: Discover sources and agree scope

- **Purpose**: Scan candidate trace directories read-only and get explicit user agreement on paths, harnesses, and window.
- **When**: Run after preflight succeeds.
- **STOP**: Gates user agreement on target harness locations, date window, file limits, and deduplication mode.
- Run read-only trace discovery across default or user-named paths per `references/harness-locations.md`.
- Present the discovered roots table with defaults and lock `<agreed_import_flags>` after confirmation.
- Workflow: [references/step-1-discover-sources-workflow.md](references/step-1-discover-sources-workflow.md)

### Step 2: Preview dry-run import counts

- **Purpose**: Parse selected trace files without writing to ClickHouse so the user can approve exact session and row counts.
- **When**: Run immediately after Step 1 locks `<agreed_import_flags>`.
- **STOP**: Gates writing imported rows to ClickHouse (or choosing next action when dry-run finds 0 new rows).
- Run a non-writing dry-run parse with `<agreed_import_flags>` and inspect `dry_run_report`.
- Present per-harness counts, date bounds, and sanitization guarantees before asking to write.
- Workflow: [references/step-2-preview-dry-run-workflow.md](references/step-2-preview-dry-run-workflow.md)

### Step 3: Import traces and refresh rollups

- **Purpose**: Insert sanitized, idempotent trace rows into ClickHouse and refresh analytical snapshots and daily rollups.
- **When**: Run only after Step 2 receives explicit user approval to write.
- Execute the approved trace import with `<agreed_import_flags>` and capture `import_report`.
- Confirm snapshot and rollup refresh succeeded; never drop or truncate any `introspection.*` table on failure.
- Workflow: [references/step-3-execute-import-workflow.md](references/step-3-execute-import-workflow.md)

### Step 4: Verify dataset health and readiness

- **Purpose**: Confirm imported rows appear in snapshots and rollups, check live invariants, and prove analysis readiness.
- **When**: Run immediately after Step 3 succeeds.
- Run post-import status, live data-invariant checks, and diagnostic summary over `<verify_days>`.
- Report every check verbatim without hiding warnings or failures, then hand off next steps.
- Workflow: [references/step-4-verify-dataset-workflow.md](references/step-4-verify-dataset-workflow.md)

## Output

### Result Format

- `STATUS`: `completed`, `cancelled`, `no_new_rows`, or `blocked` (with reason).
- `SCOPE`: agreed harnesses, sanitized source paths, `<window_flags>`, host tag, and caps or flags (write `not run` if ending before
  `discovery_report`; if cancelled at the Step 1 STOP, report discovered paths and proposed flags as `unagreed`).
- `IMPORT_SUMMARY`: per-harness and total sessions imported/skipped, rows written, date bounds (`earliest_ts`..`latest_ts`), and refresh status from
  `import_report` (write `not run` if Step 3 did not run; if Step 3 exited non-zero without valid JSON, include verbatim stdout/stderr).
- `VERIFICATION`: refresher exceptions (expected `0`), invariant statuses over `<verify_days>`, and top buckets/error categories from `summary_report`
  (write `not run` if Step 4 did not run).
- `NEXT_STEPS`: concise follow-up actions (for example, enabling live telemetry capture, running further diagnostics, or opening the dashboard).
