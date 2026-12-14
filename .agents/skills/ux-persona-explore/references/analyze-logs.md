# Analyze Exploration Logs

## Objective

Aggregate run logs and produce an evidence-backed UX triage covering both logged findings and unvisited-surface silence.

## Guidance

- Named paths and placeholders: `<project_root>` is the target repository directory, `<skill_dir>` is the directory containing `SKILL.md`,
  `<workspace_root>` is `.ux-explore` under `<project_root>`, `<personas_file>` is `.ux-explore/personas.json`, `<run_id>` is
  `<YYYY-MM-DDTHHMMSSZ>-iter-<NNN>`, `<run_dir>` is `.ux-explore/runs/<run_id>`, `<persona_id>` is the persona slug, `<trial_num>` is the 1-based trial
  index, `<trial_count>` is per-persona `personas[].trials` in `aggregate.json` (distinct from top-level `total_trials`), `<trial_log>` is
  `<run_dir>/<persona_id>-r<trial_num>.jsonl`, and `<out_dir>` is the analysis output folder.
- Invocation scope: run only when the user asks to analyze, aggregate, or triage finished run logs; do not run automatically after Index 2 unless
  requested.
- Run selection: Default: analyze the latest `<run_dir>` under `.ux-explore/runs/` by highest `-iter-<NNN>` suffix; when the user names one or more run
  directories, analyze those exact directories.
- Missing runs: if no matching `<run_dir>` exists under `.ux-explore/runs/` or the selected `<run_dir>` contains no `<trial_log>` files, report the missing
  logs, point the user to [Run Blind Explorations](run-explorations.md) to collect a run first, and end without writing files.
- Output location: Default: set `<out_dir>` to `<run_dir>` (or the latest named `<run_dir>` for multi-run comparisons); when the user names an output path
  under `.ux-explore/`, write outputs there.
- Run aggregation from `<project_root>` (repeat `--run-dir` per run; expected exit code `0`):
  `python3 -B <skill_dir>/scripts/ux_explore.py aggregate --run-dir <run_dir> --out-dir <out_dir>`.
- Confirm `<out_dir>/aggregate.json` exists, then read it, [R1-R6 Rubric and Log Contract](rubric.md), and `<personas_file>` (when present) for persona
  `tasks` and `done_when`; if `<personas_file>` is absent, use `intent` and `verdict.summary` from `<trial_log>`.
- Read raw `<trial_log>` files for every weak step (any R1-R3 `<= 1` or `utility` in `confusing|dead_end`), `partial`/`blocked` verdict, or cross-trial
  divergence.
- Analyze logged evidence (what IS logged): read each persona's `<trial_count>` from `personas[].trials` in `aggregate.json` and compare all trial logs
  (`r1..r<trial_count>` in a single run, or per-run `<run_id>/<persona_id>-r<trial_num>` logs in multi-run comparisons) per persona; distinguish recurring
  issues from one-off anomalies using the raw log evidence (weight issues reproduced across multiple trials or personas higher, without auto-dismissing
  verified single-trial blockers); rank pages by `weak_pct` and low R1/R2/R3; group R4 `missing`/`top_missing` by page and distinct personas; list R5
  anchors.
- Analyze silence signals (what ISN'T logged): cross-reference `r6_untouched_nav`, `r6_untouched_tabs`, and `r6_verdict_skipped` against persona `tasks`,
  `missing` claims, and pages visited by other personas.
- Classify every recurring R6 silence with evidence into: (a) discoverability or signposting failure (persona logged a feature as `missing` while it sat on
  an untouched nav item or tab), (b) alert-to-detail or dead-end gap, or (c) healthy scope (persona satisfied `done_when` without needing that surface).
- Write `<out_dir>/triage.md` with four buckets citing `<persona_id>-r<trial_num>` step numbers and silence classifications: `P0` (confirmed trust or
  functional bugs, including R6 (b) when a verified broken link or dead end blocks task completion; note reproduced trials per affected persona out of
  `personas[].trials`, plus total affected trials out of `total_trials` when spanning multiple personas), `P1` (comprehension, caveat, R6 (a)
  discoverability fixes, and non-blocking R6 (b) alert-to-detail or dead-end gaps), `P2` (verified R4 capability gaps, noting affected personas and trial
  scope), and `Dismiss / Defer / Intentional` (R6 (c) healthy-scope skips, deferred nice-to-have requests, or unverified single-trial noise with
  rationale).
- Append a `Protect R5 Anchors` section to `<out_dir>/triage.md` listing the highest-signal anchors so follow-up fixes preserve working surfaces.
- Done when: `aggregate` exited `0`, `<out_dir>/aggregate.json` and `<out_dir>/triage.md` exist, every P0-P2 item cites step or silence evidence, and the
  final reply reports bucket counts and file paths.
