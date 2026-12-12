---
name: "introspection-health"
description: "Use when checking health (doctor, edge doctor, preflight, loaders, freshness, parity, sanitization, safety, coverage grid, spool, prompt labels, producer drift), before changing the facts store, or before trusting diagnostic reports or dashboard figures. Checks the Agent Introspection pipeline without weakening or bypassing a failed check."
---

# Health

Installing, harness setup, and producer onboarding live in `introspection-onboarding`.
Before changing facts SQL, registry routes, or harnesses, follow the facts-store safety and codegen rules in `AGENTS.md`.

Never weaken or bypass a failed check.

## Checks

1. **`agent-introspection doctor`** (read-only; add `--live` for collector reachability and `--drift` for saved-fingerprint comparison):
   - Exits 0 with no `fail`. Confirm every `warn`, `off`, or `info` has an accepted reason (e.g., `clickhouse_rbac` warns on local default ClickHouse user; `disabled_harnesses` warns if an unenabled harness sent rows).
   - Route any `drifted` or `unregistered` service from `--drift` to `introspection-onboarding` (Watch).
2. **Edge & Central Ingest (when installed):**
   - Run `agent-introspection edge doctor` (checks Node >=18, `edge.toml`, `~/.local/state/introspection-edge/spool` pending/rejected counts, in-process OTLP scrubber canary, upstream `/v1/ingest` or `/v1/logs` auth/reachability, and opt-in loopback scrubber proxy `/healthz`).
   - If `ingest.mjs` is running, check its `GET /healthz` counters (`eventsQuarantined`, `upstreamErrors`, `authRejected`, `driftWarnings`).
3. **Facts store & refreshers (`agent-introspection facts status`, optional `facts verify [--compare]`):**
   - Every loader (`load_*`, `sweep_*`, including `load_canonical_events`/`sweep_canonical_events`), snapshot refresher (including `safety_events`), and rollup refresher has no `exception`, is not `Disabled`, and (for non-`sweep_*` refreshers) has a non-empty `last_success_time`. `Scheduled`, `Running`, and `WaitingForDependencies` (when another refresher is running with a prior success) are healthy.
   - Freshness is current. Judge an idle harness by prompts and tasks, not log volume (Codex polls `/models` constantly). Note `facts status` freshness queries `spans` and `logs`; inspect `hook_events` / `canonical_events` separately if needed.
   - `rollups` reports a non-zero row count and growing date span (`daily_anchor_rollups` retains 365d+ beyond `SNAPSHOT_DAYS = 90`).
   - Check `agent-introspection probe history` if micro-canary probes are in use.
4. **Spool & logs:**
   - A non-zero spool backlog (`agent-introspection spool status` for legacy `hook-inbox/*.json`, or `edge doctor` for `~/.local/state/introspection-edge/spool`) is a stall only if it persists across syncs; `rejected/` holds rejected batches.
   - Check `~/.local/share/agent-introspection/sync.log` (rotated `.1`, `.2`) to confirm the latest `facts sync` succeeded and `labels` is not `skipped` when `[labels] typesafe_key_command` is configured. Check `sync-launchd.log` (macOS) / user journal (Linux), plus `hooks.log` (legacy) or `edge.log` (edge).
5. **Dashboard Health (`Pipeline` + `Coverage grid`) and `Safety` views:**
   - **Health checks tab:** verify the 5-dimension trust matrix (coverage, 7d source parity, 24h fact lag, host parity, hook-OTel parity), `All = Σ harnesses` recombination, and zero sanitization violations (no forbidden keys, cap violations, post-cutoff home paths, or raw text in `hook_events`).
   - **Jev classifier tab:** `REDACTED` prompts mean prompt export is off for that harness; failed judgments appear as `status IN ('failed', 'relabel_failed')` or non-empty `reason` in `introspection.prompt_labels`.
   - **Spools ledger (Telemetry lookup tab):** any host whose latest status is older than 5 minutes is **unknown**, never backlog 0. A `delivery_gap` classifies the loss stage (`signoz`, `facts_store`, or `signoz_and_facts`). Note: in `ingest` mode, `[edge] endpoint` targets Central Ingest (`/v1/ingest`) rather than SigNoz `/v1/logs`.
   - **Coverage grid (`/pipeline/coverage`):** a boundary route with no rows is a possible break; an `events` route with no rows is valid; rows under `not applicable` or unclaimed rows need a registered stray or a fix.
   - **Safety view (`/safety`):** verify `safety_events_snapshot` is populating cleanly and inspect any unexpected `compromise` spikes separately from `test_fixture_warning` rows.
6. **Producer renames:** a boundary route going quiet while a similarly named attribute appears is a rename, not idleness — update `src/agent_introspection/facts_sql/signal_support.toml`, the affected SQL (`select_spans.sql`, `select_logs.sql`, `003_views.sql`, `005_diagnostics.sql`), and `src/agent_introspection/harness_profiles/*.toml`, then run `uv run python checks/render_harnesses.py`.

Report the checks run with command/view evidence and any failure's affected view, harness, and signal.
