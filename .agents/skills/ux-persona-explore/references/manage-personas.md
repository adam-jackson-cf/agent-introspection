# Manage Personas

## Objective

Create, update, import, list, and validate UX personas in `.ux-explore/personas.json`.

## Guidance

- Named paths and placeholders: `<project_root>` is the target repository directory, `<skill_dir>` is the directory containing `SKILL.md`,
  `<workspace_root>` is `.ux-explore` under `<project_root>`, `<personas_file>` is `.ux-explore/personas.json`, and `<persona_id>` is the unique lowercase
  persona slug (`^[a-z0-9][a-z0-9_-]{0,63}$`).
- Storage branch: Default: store and manage personas in `.ux-explore/personas.json`; importing from a user-supplied persona JSON reads and validates it
  without modifying or deleting the source file. If `.ux-explore/personas.json` is absent, write the imported document there; if it exists, merge imported
  personas by `id`, appending new entries and triggering one overwrite STOP listing all colliding `<persona_id>` values.
- Inspect `<personas_file>`: when listing an absent file, report zero personas and exit without writing; when listing an existing file, read
  `<personas_file>` without modifying it and report all `<persona_id>` values and roles; when creating into an absent file, initialize a JSON object with
  top-level `app_name`, optional `base_url`, and non-empty `personas`, where each entry defines unique `id` (`<persona_id>`), `name`, `role`,
  `knowledge_level`, non-empty `blind_spots` (array of non-empty strings), front-door `start_url`, and non-empty `tasks`.
- Write every task (`id`, `question`, `done_when`) as an outcome-driven user question with an observable completion criterion; never reference internal
  routes, code symbols, or DOM selectors.
- Missing inputs on create or edit: reuse existing top-level `app_name` and `base_url` from `<personas_file>` when present; if `app_name`, a persona's
  `start_url` (when `base_url` is also absent), `role`, or `tasks` is absent from both `<personas_file>` and the request, ask once for the missing values
  before writing. When omitted on create, default `start_url` to full `base_url` (never a relative path), `name` to title-cased `<persona_id>`, task `id`
  values to `T1`, `T2`, ..., infer concise `knowledge_level` and `blind_spots` matching `role`, and state all defaulted or inferred fields in the result.
- Existing persona branch: Default: append new personas without altering existing entries; when the request modifies an existing `<persona_id>`, trigger
  the overwrite STOP before writing.
- STOP (overwrite existing `<persona_id>`): Ask exactly: `"Replace existing persona(s) '<persona_id>' in .ux-explore/personas.json? (yes/no)"` (listing one
  ID or comma-separated colliding IDs on import) and wait. On `yes`, update the listed entry or entries (preserving unchanged fields on single-persona
  edit; replacing colliding entries and appending non-colliding entries on import), save `<personas_file>`, and continue to validation. On `no`, for a
  single-persona edit leave `<personas_file>` unchanged, report no changes made, and end; for an import, skip colliding IDs, save only non-colliding new
  entries and validate, or leave `<personas_file>` unchanged and end if none remain.
- Validate `<personas_file>` from `<project_root>` after saving (expected exit code `0`):
  `python3 -B <skill_dir>/scripts/ux_explore.py validate-personas --root .ux-explore`. On non-zero exit, fix the reported schema violations, re-save, and
  rerun until exit code `0`.
- Done when: `<personas_file>` is saved and valid (`validate-personas` exited `0`) or an existing/empty list was reported without writing, and the reply
  lists all `<persona_id>` values plus any added, updated, defaulted, or inferred fields.
