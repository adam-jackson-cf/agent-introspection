# Run Blind Explorations

## Objective

Launch independent blind subagents per persona from the front door and capture append-only R1-R6 logs under a stamped run directory.

## Guidance

- Named paths and placeholders: `<project_root>` is the target repo directory, `<skill_dir>` is the directory containing `SKILL.md`, `<workspace_root>` is
  `.ux-explore`, `<personas_file>` is `.ux-explore/personas.json`, `<app_name>` is top-level `app_name`, `<persona_id>` is a persona's `id`,
  `<persona_json>` is its JSON object, `<start_url>` is its front-door URL, `<trial_count>` is positive integer trials per persona, `<run_id>` is
  `<YYYY-MM-DDTHHMMSSZ>-iter-<NNN>`, `<run_dir>` is `.ux-explore/runs/<run_id>`, `<trial_num>` is `1..<trial_count>`, `<trial_log>` is
  `<run_dir>/<persona_id>-r<trial_num>.jsonl`, `<driver>` is `browser` or `computer-use`, and `<script_path>` is `<skill_dir>/scripts/ux_explore.py`.
- Validate `<personas_file>` from `<project_root>` (expected exit code `0`):
  `python3 -B <skill_dir>/scripts/ux_explore.py validate-personas --root .ux-explore`. If missing or invalid, route to
  [Manage Personas](manage-personas.md) before launching.
- Persona selection: Default: run all personas in `.ux-explore/personas.json`; when the user names specific `<persona_id>` values, run only those personas.
  If any named `<persona_id>` is absent from `<personas_file>`, report the unknown IDs plus available IDs and end without creating `<run_dir>`.
- Interaction driver: Default: set `<driver>` to `browser` when browser-automation tools are available; when no browser tool is available or the target is
  a native desktop app, set `<driver>` to `computer-use`.
- Verify `<trial_count>` (`>= 1`) first; if omitted or not a positive integer, trigger the `<trial_count>` STOP. Then verify each selected persona's
  `<start_url>` is reachable (responds without connection failure, timeout, or 5xx, or has an active desktop window); if unreachable, trigger the
  reachability STOP.
- STOP (missing `<trial_count>` or unreachable front door): For missing/invalid `<trial_count>`, ask exactly:
  `"How many independent trials per persona should I launch (positive integer)?"` and wait; resume on a positive integer, or end without creating
  `<run_dir>` if declined. For an unreachable `<start_url>`, ask exactly:
  `"Front-door URL '<start_url>' is unreachable. Start the target app and reply 'retry', or reply 'abort' to cancel the run."` and wait; on `retry`
  re-check reachability, on `abort` end without creating `<run_dir>`.
- Initialize the run directory from `<project_root>` (expected exit code `0`): `python3 -B <skill_dir>/scripts/ux_explore.py init-run --root .ux-explore`.
  Read `run_id` and `run_dir` from its JSON output.
- Read `<skill_dir>/assets/subagent-brief-template.md`. For each selected `<persona_id>` and `<trial_num>` in `1..<trial_count>`, fill
  `<skill_dir>/assets/subagent-brief-template.md` with `<app_name>`, `<persona_id>`, `<trial_num>`, `<start_url>`, `<driver>`, `<trial_log>`,
  `<script_path>`, and `<persona_json>`.
- Launch one independent fresh-context subagent per filled brief so trials share zero chat history, source code, schemas, version-control history, or prior
  logs; each subagent starts at `<start_url>` and appends `step` and `verdict` records via `log-step` and `log-verdict` (each expected exit code `0`).
- Wait for all subagents to finish. Never fabricate missing records; flag any `<trial_log>` lacking a `verdict` record as incomplete in the final handoff.
- Done when: `init-run` exited `0`, every completed trial has `<trial_log>` under `<run_dir>`, and the reply reports `<run_id>`, `<run_dir>`, trial counts,
  and any incomplete trials (do not run Index 3 automatically unless requested).
