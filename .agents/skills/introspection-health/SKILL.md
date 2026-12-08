---
name: "introspection-health"
description: "Use when checking health (doctor, preflight, loaders, freshness, parity, sanitization, coverage grid, inbox, prompt labels, producer drift), before changing the facts store, or before trusting diagnostic reports or dashboard figures. Checks the Agent Introspection pipeline without weakening or bypassing a failed check."
---

# Health

Installing, harness setup, and producer onboarding are `introspection-onboarding`.
For signal registry and projection changes, follow the facts-store safety rules in
`AGENTS.md` and `src/agent_introspection/facts_sql/signal_support.toml`.

Never weaken or bypass a failed check. Stop at the first failure that makes later checks
meaningless.

## Checks

1. **`agent-introspection doctor`** (read-only) exits 0, and every `warn`, `off`, or
   `info` has a known reason (see the onboarding validation workflow for status
   meanings). Add `--drift` to compare enabled harnesses against saved fingerprints;
   route any `drifted` or `unregistered` service to `introspection-onboarding` (Watch).
2. **`agent-introspection facts status`**: every loader, snapshot refresher, and rollup
   refresher (`refresh_daily_anchor_rollups_today` hourly,
   `refresh_daily_anchor_rollups_history` daily) is `Scheduled` with no exception, and
   freshness is current. Judge an idle harness by its prompts and tasks, not log volume
   (Codex polls `/models` constantly). Verify `rollups` reports a non-zero row count and
   growing date span (`daily_anchor_rollups` retains `365d+` beyond `SNAPSHOT_DAYS = 90`
   and must never be dropped on re-install alongside `spans`, `logs`, `hook_events`, and
   `prompt_labels`).
3. **Schedule and spool**: `agent-introspection facts schedule status` shows `installed`
   and `loaded`. On macOS, a reported `legacy` job is retired by reinstalling the CLI
   and running `facts schedule install`. On Linux, the timer must be `enabled` with
   `linger = true`, or it stops on logout (`loginctl enable-linger "$USER"`). A non-zero
   backlog in `agent-introspection spool status` (`hook-inbox/*.json`) is a stall only
   if it persists across syncs; `hook-inbox/rejected/` holds batches rejected by the
   collector.
4. **Logs**: in `~/.local/share/agent-introspection/sync.log` (rotated `.1`, `.2`), the
   latest `facts sync` has no error and `labels` is not `skipped` (for example due to a
   missing TypeSafe API key). Check scheduler output in `sync-launchd.log` (macOS) or the
   user journal (Linux), and confirm `hooks.log` has no steady stream of failures.
5. **Dashboard Pipeline view** (including its Jev Decisions section, plus the Friction view
   for prompt-label outcomes) for the target window:
   - source parity (last 7 days) and `All = Σ harnesses` recombination;
   - sanitization: no forbidden keys, no stored diagnostic text over 160 characters (new
     rows are capped at 80), no home paths in rows loaded at or after `HOME_PATH_CUTOFF`
     in `dashboard/server/record-route.ts` (older rows are never rewritten), and no raw
     text in `hook_events`;
   - coverage grid: a boundary route with no rows is a possible break; an `events` route
     with no rows is valid; rows under `not applicable` or unclaimed rows need a
     registered stray or a fix;
   - prompt labels: `REDACTED` prompts mean that harness's prompt export is off; failed
     decisions are `status = 'failed'` rows in `introspection.prompt_labels`;
   - spool panel (per host): `endpoint_misconfigured` means `[hooks]` points at the
     wrong URL (must be the collector's OTLP/HTTP logs URL, not gRPC). A host whose
     latest status is older than 5 minutes is **unknown**, never backlog 0—check its
     timer or machine before trusting its data. Compare per-host cumulative sent counts
     against loaded `hook_events` rows (a gap means records lost after collector ack).
6. **Producer renames**: a boundary route going quiet while a similarly named attribute
   appears is a producer rename, not idleness—update the route in
   `src/agent_introspection/facts_sql/signal_support.toml` and `003_views.sql`.

## Output

- The checks made, with evidence (command results, Pipeline view state).
- Each failed check with the view, harness, and signal it affects.
