---
name: "qa-issue-tracker"
description: "Use when logging, deduplicating, listing, updating, or deleting browser QA and data QA findings in the local SQLite issue tracker."
---

# Task

Use `.agents/skills/qa-issue-tracker/scripts/qa_db.py` as the single deterministic interface to the local gitignored QA tracker at `.qa/issues.sqlite3` (schema asset in `.agents/skills/qa-issue-tracker/assets/schema.sql`).
On first run, any command automatically instantiates `<repo-root>/.qa/` and `.qa/issues.sqlite3` from `assets/schema.sql`. Never edit the SQLite file with ad-hoc SQL when a CLI subcommand covers the operation.

## Commands

- **Instantiate / verify local `.qa/` DB explicitly (idempotent):**
  `python3 -B .agents/skills/qa-issue-tracker/scripts/qa_db.py init`
- **Check existing open issues before logging (prevents duplicates):**
  `python3 -B .agents/skills/qa-issue-tracker/scripts/qa_db.py list --status open`
  Add `--source-role browser-qa|data-qa`, `--category <cat>`, `--severity P0|P1|P2|P3`, `--route <substr>`, or `--json`.
- **Add or deduplicate an issue:**

  ```sh
  python3 -B .agents/skills/qa-issue-tracker/scripts/qa_db.py add \
    --source-role browser-qa \
    --category layout-visual \
    --severity P2 \
    --fingerprint "browser:overview:card-wrap-1024" \
    --title "Short actionable defect title" \
    --summary "One-sentence summary of what breaks and why it matters." \
    --route "/overview?tab=cost" \
    --scope "range=14&bucket_class=code_generation&viewport=1024" \
    --repro "Exact URL, click path, CLI command, or read-only SQL query." \
    --expected "Expected count, layout, or behaviour." \
    --observed "Actual observed output or defect." \
    --evidence "docs/ux/qa-reviews/captures/step-01.png" \
    --suspected-file "dashboard/src/views/overview/index.tsx"
  ```

  - Always pass a deterministic `--fingerprint` (`<role>:<surface>:<defect-slug>`) so repeat sightings touch `last_seen_at` (and reopen `fixed`/`verified` issues if they regress) instead of creating duplicates.
  - `--evidence` and `--suspected-file` are repeatable flags.

- **Inspect one issue and its full audit event log:**
  `python3 -B .agents/skills/qa-issue-tracker/scripts/qa_db.py get --id <id>`
- **Update state, severity, repro, or fix metadata:**

  ```sh
  python3 -B .agents/skills/qa-issue-tracker/scripts/qa_db.py update \
    --id <id> \
    --status fixed \
    --actor fixer-agent \
    --resolution-note "Root cause and fix summary." \
    --fix-commit "<short-sha>"
  ```

  Pass `--touch` to refresh `last_seen_at` when re-confirming an open issue without changing its status.

- **Delete an invalid or obsolete issue:**
  `python3 -B .agents/skills/qa-issue-tracker/scripts/qa_db.py delete --id <id>`
- **Run built-in self-test (exit 0 = `qa_db selftest: 0 failed`):**
  `python3 -B .agents/skills/qa-issue-tracker/scripts/qa_db.py selftest`

## Allowed field enums

- `source_role`: `browser-qa`, `data-qa`
- `category`: `runtime-error`, `interaction-bug`, `layout-visual`, `data-inconsistency`, `missing-data`, `facts-health`, `surface-gap`
- `severity`: `P0` (crash/silent wrong data), `P1` (broken journey/parity mismatch/hidden health gap), `P2` (UI defect or notable surface gap), `P3` (minor)
- `status`: `open`, `triaged`, `in-progress`, `fixed`, `verified`, `wont-fix`, `duplicate`

## Workflow rules

1. Before a QA run, list open issues for your `source_role` so you know what is already tracked.
2. Log every confirmed defect with exact `--repro`, `--expected`, `--observed`, and `--evidence` so a separate fixing agent can resolve it cold.
3. If an open issue is no longer reproducible on a clean re-run, update it to `--status verified` with a short `--note` rather than silently ignoring it.
4. Return issue IDs (`#1`, `#2`, ...) in your run summary so triage and fixing agents can pull full context via `qa_db.py get --id <id>`.
