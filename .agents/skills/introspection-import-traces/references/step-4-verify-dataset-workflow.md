# Step 4 Workflow: Verify dataset health and readiness

## Objective

Verify post-import freshness, snapshot/rollup health, live data invariants, and initial diagnostic output without hiding warnings or failures.

## Required actions

1. Run `agent-introspection <config_flag> facts status` and record its JSON output as `post_status`.
2. Inspect `post_status`: for every harness with rows written in `import_report`, check that it appears in `freshness` with non-zero rows (for
   `codex`, verify that at least one codex sub-harness — `codex_cli_rs`, `codex-app-server`, or `codex_exec` — appears with non-zero rows;
   harnesses with 0 imported rows are not required to appear), and check whether every snapshot and `daily_anchor_rollups` refresher shows
   `exception == ""`.
3. Set `<verify_days>` as a positive integer covering the imported window: use `N` when a positive `--days <N>` was imported; when `--since` or
   `--days 0` was used, compute `max(1, ceil((now_utc - import_report.totals.earliest_ts) / 1 day))` (or `30` if `earliest_ts` is missing or
   unparseable).
4. Run `agent-introspection <config_flag> facts verify --invariants --days <verify_days>` and record its JSON output as `invariants_report`.
   Record every check's `name` and `status` (`pass`, `warn`, or `fail`) verbatim.
5. Run `agent-introspection <config_flag> diagnose summary --days <verify_days>` and record its JSON output as `summary_report` to confirm
   analytical outputs (`top_buckets`, `top_error_categories`, theme metrics) are populated.
6. Even if item 2 detects a missing harness or non-empty `exception`, still run items 3-5 and capture stdout/stderr if any verification command exits
   non-zero. Never skip, weaken, or conceal any `warn` or `fail` check in `post_status`, `invariants_report`, or `summary_report`. Report all results
   using `### Result Format` in `SKILL.md`: set `STATUS: completed` when all three commands exit 0 with every imported harness present, zero refresher
   exceptions, and zero `fail` invariant checks (`warn` checks do not block completion), or `STATUS: blocked` (naming the failing command, exception,
   missing harness, or `fail` invariant) otherwise, and suggest next steps (such as enabling live capture or opening the local dashboard).

## Done when

- `post_status`, `invariants_report`, and `summary_report` have all been executed and recorded.
- Every imported harness is accounted for, every non-`pass` check is reported verbatim, and `STATUS` matches verification results.
