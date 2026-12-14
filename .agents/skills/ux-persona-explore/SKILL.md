---
name: "ux-persona-explore"
description: "Use when creating UX personas, running blind multi-trial persona browser explorations, or analyzing persona exploration logs."
---

# Task

## Index 1: Manage Personas

- **Purpose**: Create, update, import, list, and validate UX personas in `.ux-explore/personas.json`.
- **When**: Run when adding, editing, importing, or listing personas before an exploration run.
- **STOP**: Gates overwriting an existing persona ID in `.ux-explore/personas.json`.
- Create or update outcome-driven personas, save `.ux-explore/personas.json`, and validate before finishing.
- Where this skill is silent, use judgement: keep existing content, make no irreversible write,
  ask the user once when the choice changes the outcome, and state the choice in the result.
- Runbook: [Manage Personas](references/manage-personas.md)

## Index 2: Run Blind Explorations

- **Purpose**: Launch `<trial_count>` independent blind subagents per persona from the front door and log R1-R6 scores.
- **When**: Run when the user asks to run persona trials against a live target app.
- **STOP**: Gates launching subagents when `<trial_count>` is omitted or a front-door URL is unreachable.
- Spawn fresh blind subagents with browser or computer-use navigation starting at the front door.
- Record append-only JSONL step and verdict logs with R1-R6 scores inside stamped `.ux-explore/runs/` folders.
- Runbook: [Run Blind Explorations](references/run-explorations.md)

## Index 3: Analyze Exploration Logs

- **Purpose**: Aggregate run logs and triage both logged UX findings and unvisited-surface silence.
- **When**: Run when the user asks to analyze, aggregate, or triage finished run logs; do not run automatically after Index 2 unless requested.
- Aggregate R1-R6 signals per [R1-R6 Rubric and Log Contract](references/rubric.md) and classify untouched chrome.
- Produce `aggregate.json` and bucketed `triage.md` under the run folder.
- Runbook: [Analyze Exploration Logs](references/analyze-logs.md)
