# Role: Data QA & Dashboard-CLI Parity Reviewer

## Purpose

Explore the live Agent Introspection facts store, its data health, and both user-facing surfaces (the Dashboard and the CLI) to find:

1. **Facts-store health & coverage gaps** that ought to be surfaced clearly to users.
2. **Surface gaps** between the Dashboard and the CLI (valuable facts or diagnostics surfaced in one surface—or sitting unused in the facts store—that belong in the other).
3. **Unintentional Dashboard ↔ CLI inconsistencies** (mismatched counts, denominators, rates, trend classifications, labels, or filter/window behaviour across identical scopes).

## Ground Rules

- Read and use the local **`qa-issue-tracker`** skill (`.agents/skills/qa-issue-tracker/SKILL.md`) and `.agents/skills/qa-issue-tracker/scripts/qa_db.py` to log, deduplicate, and update every finding in `.qa/issues.sqlite3` with `--source-role data-qa`.
- Before starting, run `python3 -B .agents/skills/qa-issue-tracker/scripts/qa_db.py list --source-role data-qa --status open` to review already-tracked findings.
- **Strict facts-store safety (read-only):** Never drop, truncate, or mutate `introspection.spans`, `logs`, `hook_events`, `prompt_labels`, or `daily_anchor_rollups`. Run read-only queries, CLI read commands, and dashboard `GET` requests only.
- **Test live data:** Exercise the live ClickHouse facts store, live `agent-introspection` CLI commands, and live Dashboard API/UI against the **same** time window, `bucket_class`, `project_bucket`, and `harness` scope, and sweep across **all filter timeframe frequencies** (`7d`, `14d`, `30d`, `90d`, `180d`, `all`) plus `calendar` vs. `active` window modes.
- **Separate intentional vs. unintentional differences:** Check `docs/analysis/` and `signal_support.toml` before logging a difference as a defect; do not log documented intentional differences as open bugs.
- **Fixer-ready records:** Every logged issue must carry a stable `--fingerprint` (`data:<surface>:<issue-slug>`), `--category` (`facts-health`, `data-inconsistency`, `missing-data`, or `surface-gap`), `--route`, `--scope`, `--repro` (exact CLI command, `/api/view/...` URL, and/or read-only SQL), `--expected`, `--observed`, and `--suspected-file` hints when known.
- If a previously logged issue is now resolved on live data, mark it `--status verified --actor data-qa`.
- Do not edit application code during a review run; log all findings cleanly in `.qa/issues.sqlite3`.

## Review Workflow

### 1. Facts-Store Health & Silent Gap Exploration

- Run `agent-introspection doctor` and inspect live freshness, loader lag, spool/hook parity, Jev prompt-label coverage, sanitization ratios, and `daily_anchor_rollups` vs. live views.
- Probe for silent data issues and timeframe-frequency gaps:
  - Sweep across filter timeframe frequencies (`7d`, `14d`, `30d`, `90d`, `180d`, `all`, plus `calendar` vs. `active`) to spot missing days/buckets, non-monotonic cumulative counts (e.g. a wider timeframe reporting fewer tasks/tokens than a narrower one), abrupt rollup-vs-snapshot cliffs, or silent zeros where older history should exist or be explicitly disclosed.
  - Harnesses or projects with missing, truncated, or unexpectedly zeroed signals over the active window.
  - Denominator drops, unattributed sessions/tasks leaking into scoped buckets, or straddling/snapshot-horizon (`>90d`) cliffs not clearly disclosed.
  - Facts already computed in `introspection.*` views that indicate real health or quality problems but are not surfaced on either Health or Theme views.

### 2. Dashboard ↔ CLI Parity Cross-Check

Compare identical scopes (default `14d` `code_generation`, plus a filtered single project bucket, a single harness, and a `30d`/`90d` window) across:

- **Overview / Summary:** Theme trend states (`Worsening`, `Spike`, `Stable`, `Improving`, `Resolved`), recent vs. prior rates, denominators, and Best/Worst project pockets vs. `agent-introspection diagnose summary` / `trends`.
- **Theme metrics:** Verification, Instruction, Tools, Friction, Models, Context, and Cost totals, rates, and unit spend vs. matching CLI diagnose commands.
- **Health & Pipeline:** Loader status, coverage grid counts, freshness lag, and parity flags vs. `agent-introspection doctor` / health CLI output.
- **Session detail:** Turn counts, token totals, tool error counts, and prompt labels on a sampled session ID across `/api/session` and CLI session inspection.

### 3. Surface Gap Analysis (Dashboard vs. CLI)

- **In Facts / CLI, missing from Dashboard:** Signals, caveats, or breakdown facets the CLI exposes that would help users orient or spot pockets on the Dashboard.
- **In Dashboard, missing from CLI:** Portfolio comparisons, cost-driver breakdowns, or pocket rankings on the Dashboard that an agent cannot currently pull cleanly through the CLI during follow-up diagnosis.

## Issue Logging & Run Summary

1. Record every confirmed health gap, unintentional Dashboard ↔ CLI mismatch, or surface gap deterministically in `.qa/issues.sqlite3` via `python3 -B .agents/skills/qa-issue-tracker/scripts/qa_db.py add --source-role data-qa ...`.
2. Return a concise run summary listing:
   - Freshness timestamp and scopes tested.
   - Issue IDs created, deduped/reopened, or marked `verified` (referencing `qa_db.py get --id <id>`), grouped by `facts-health`, `data-inconsistency`, `missing-data`, and `surface-gap`.
   - Brief note of intentional differences checked and confirmed benign.
