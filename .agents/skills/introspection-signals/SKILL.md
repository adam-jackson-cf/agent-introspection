---
name: "introspection-signals"
description: "Use when changing a projection, fact view, or registry entry: adding, changing, closing (including with a new hook event), or excluding a dashboard signal, or adding a harness, then reinstalling or backfilling. Changes the Agent Introspection facts store safely under the harness parity rule."
---

# Signals

Checking health first is `introspection-health`; installing, harness setup, and producer
onboarding are `introspection-onboarding`.

**Never drop `introspection.spans`, `logs`, `hook_events`, or `prompt_labels`**: history
older than SigNoz's retention and all synced hook and label history exist only there.

## Parity rule

Define every harness-scoped signal once in
`src/agent_introspection/facts_sql/signal_support.toml` with a `requires` capability
list and a support cell per harness (`codex` covers the three Codex surfaces):

- `aligned`
- `differs` (another route; note explains how)
- `not applicable` (impossible by construction, such as headless `codex_exec` having no
  user to steer)
- `not emitted` (no route; note names the missing surface and upstream change needed)

Parity is judged over `[harnesses] enabled`: a signal is shown only when every enabled
harness reaches it, and hidden where any enabled harness marks it `not emitted`. Never
rank or compare harnesses. In SQL views (`003_views.sql`), `NULL` means no signal, never
`0`. Keep `src/agent_introspection/harness_profiles/` consistent with `requires`
(`tests/test_profiles.py` enforces this).

## Changing a signal or projection

1. **Find a route for every harness**, in strict priority order:
   1. native telemetry already in `introspection.spans` / `logs` (inspect key names and
      counts read-only in SigNoz; never print raw prompt, command, or output text);
   2. a native field not yet projected (store normalized forms only, never raw text);
   3. a new activity-hook event (`hooks.py` + harness installer/extension, routed with
      `source = "hooks"`; mark `differs` when inferred or when history starts at hook
      install);
   4. none: mark `not emitted` with the upstream gap, or move to `[[excluded]]` if no
      harness produces it.
2. **Register each route** as a `[[route]]` (`expect = "events"` for rare events) so
   the coverage grid distinguishes real routes from strays.
3. **Update dashboard queries and views**: `All` is the union of enabled harnesses'
   rows, ratios aggregate before dividing, and info notes come only from the registry.
   Wrap panels for partially emitted signals in a visibility check.
4. **Apply**:
   - Run `uv run python checks/render_harnesses.py` whenever `[harnesses]` changes
     (regenerates `dashboard/src/harnesses.generated.ts`, which carries no origin
     header; never edit it by hand—`render_harnesses.py --check` enforces parity).
   - Check the dashboard Glossary and Pipeline pages show the registry's question, unit,
     formula, and cells.
   - Run `bash checks/run.sh --tier commit`.
   - Reinstall the CLI (`uv tool install --force --reinstall .`) after any Python
     change.
   - Run `agent-introspection facts install`, plus `facts backfill --days 90` when a
     projection changed, and `OPTIMIZE TABLE introspection.spans FINAL` (and `logs`)
     when removing stored text. Reinstall harness hooks if a new hook event was added.
5. **Verify** with `introspection-health` over 90 days and record anomalies (finding,
   evidence, fix, validated result) in the commit or PR message; never patch silently.

## Adding a harness

Start from `introspection-onboarding`'s producer onboarding workflow (assessed profile
and user-accepted `harness impact`). Ship the harness in one change: update
`signal_support.toml` (move out of `[producers]` into `[harnesses]`), register its
profile, add fact-view/classifier/dashboard/hook branches as needed, and regenerate
`dashboard/src/harnesses.generated.ts` with `checks/render_harnesses.py`. Note that
`HARNESS_TOKENS` in `dashboard/src/tokens.ts` has slots for three more harnesses;
exceeding that requires a new slot (`dashboard/src/components.test.ts` checks this).
After applying and verifying, configure the harness and save its baseline fingerprint
(`agent-introspection producers fingerprint --save`).

## Output

- The changes made, with evidence (command results, Pipeline view state).
- Registry changes with parity matrix counts, and whether install or backfill ran.
