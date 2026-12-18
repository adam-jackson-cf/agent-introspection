---
name: "qa-issue-tracker"
description: "Use when logging, deduplicating, listing, updating, or deleting browser QA and data QA findings in the local SQLite issue tracker."
---

# QA Issue Tracker

Use `bun .agents/skills/qa-issue-tracker/scripts/qa_db.ts` as the sole interface to `.qa/issues.sqlite3` (never edit the SQLite file directly). Run `<subcommand> --help` for full flags and allowed enum values (`source_role`, `category`, `severity`, `status`).

## Commands

- `init` — initialize `.qa/issues.sqlite3` (also runs automatically on first write).
- `list [--status open] [--source-role browser-qa|data-qa] [--category ...] [--severity ...] [--route ...] [--json]` — inspect tracked issues.
- `add --source-role ... --category ... --severity ... --fingerprint "<role>:<surface>:<defect-slug>" --title ... --summary ... --route ... --scope ... --repro ... --expected ... --observed ... [--evidence ... (repeatable)] [--suspected-file ... (repeatable)]` — insert or deduplicate by fingerprint (reopens `fixed`/`verified` issues on regression).
- `get --id <id>` — show full record and audit log.
- `update --id <id> --actor <role> [--status ...] [--note ...] [--resolution-note ...] [--fix-commit ...] [--touch]` — update state or refresh `last_seen_at`.
- `delete --id <id>` — remove an invalid/obsolete record.
- `summary` — print JSON counts grouped by status, severity, source role, and category.
- `selftest` (or `--self-test`) — verify tracker script (`exit 0`).

## Rules

1. List open issues for your `source_role` before starting a QA pass.
2. Always pass a deterministic `--fingerprint` and concrete `--repro`, `--expected`, `--observed`, and `--evidence` (store captures under `.qa/captures/`) so a separate fixer agent can reproduce cold.
3. Mark previously open/fixed issues `--status verified` with a short `--note` when clean re-runs confirm resolution.
4. Return issue IDs (`#1`, `#2`, ...) in your run summary.
