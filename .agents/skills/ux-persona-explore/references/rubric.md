# R1-R6 Rubric and Log Contract

## Objective

Define the canonical R1-R6 scoring rubric, append-only JSONL record schema, and helper CLI interface shared by runs and log analysis.

## Guidance

- Step scores are integers `0..3` judged strictly from the persona's `knowledge_level` and `blind_spots`: `0` = broken or contradictory, `1` = major
  friction or confusion, `2` = usable with caveats, `3` = clear, trustworthy, and directly advances the task.
- R1 (`r1_comprehension`): understands labels, metrics, jargon, and visual hierarchy without insider knowledge.
- R2 (`r2_signal_vs_confusion`): trustworthy, non-contradictory signal free of misleading statuses, layout clipping, or hidden caveats.
- R3 (`r3_task_fit`): directly advances the persona's active task toward `done_when`.
- Step `utility` must be one of `anchor` (high-value surface anchoring the task), `helpful`, `neutral`, `confusing`, or `dead_end`.
- Weak step definition: any `step` record with `r1_comprehension <= 1`, `r2_signal_vs_confusion <= 1`, `r3_task_fit <= 1`, or `utility` in
  `{confusing, dead_end}`.
- Cross-run dimensions: R4 (`missing` and `top_missing`) captures unmet capabilities; R5 (`utility="anchor"` and `top_anchors`) captures proven surfaces to
  protect; R6 (`visible_nav`, `visible_tabs`, and `unused_or_skipped`) captures unvisited visible chrome.
- Append-only JSONL records in `<trial_log>` (`<run_dir>/<persona_id>-r<trial_num>.jsonl`): `step` requires `step` (`>= 1`), `url`, `page`, `action`,
  `observation`, `r1_comprehension`, `r2_signal_vs_confusion`, `r3_task_fit`, and `utility`; optional fields default to `""` (`area`, `intent`, `missing`,
  `screenshot`) or `[]` (`visible_nav`, `visible_tabs`). Set `page` to the exact active `visible_nav` label (or page title/path when none is active) and
  `area` to the exact active `visible_tabs` label (or `""` on tabless pages) so R6 aggregation recognizes visited surfaces.
- `verdict` requires `persona_id`, `task_outcome` (`completed|partial|blocked`), and `summary`; optional list fields default to `[]` (`top_anchors`,
  `unused_or_skipped`, `top_missing`).
- Helper CLI command form from `<project_root>` (expected exit code `0`): `python3 -B <skill_dir>/scripts/ux_explore.py <subcommand> [options]`, supporting
  `validate-personas`, `init-run`, `log-step`, `log-verdict`, `aggregate`, and `self-test`.
