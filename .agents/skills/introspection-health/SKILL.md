---
name: "introspection-health"
description: "Use when checking health (doctor, relay doctor, preflight, loaders, freshness, parity, sanitization, safety, coverage grid, spool, prompt labels, producer drift), before changing the facts store, or before trusting diagnostic reports or dashboard figures. Checks the Agent Introspection pipeline without weakening or bypassing a failed check."
---

# Health

Setup, harness configuration, and producer onboarding live in `introspection-onboarding`. Before changing facts SQL, registry routes, or harnesses, follow `AGENTS.md`. Never weaken or bypass a failed check.

## Checks

1. **Doctor (`agent-introspection doctor`, add `--live` for collector reachability and `--drift` for schema-drift comparison):**
   - Must exit `0` with no `fail`. Confirm every `warn`, `off`, or `info` has an accepted reason (e.g., `clickhouse_rbac` on local default ClickHouse user; `disabled_harnesses` if an unenabled harness sent rows); investigate any `harness_attribution` warning (per-harness root-task attribution drop).
   - Route any `drifted` or `unregistered` service from `--drift` to `introspection-onboarding` (Watch).
2. **Telemetry Relay & Gateway:**
   - Run `node ~/.local/lib/agent-introspection/relay.mjs doctor` (or `agent-introspection relay doctor` on hosts with the CLI; checks Node ≥18, `relay.toml`, spool backlog/rejections, scrubber canary, upstream reachability/auth, and opt-in proxy `/healthz`).
   - If `gateway.mjs` is running, check `GET /healthz` for quarantined events, upstream errors, auth rejections, or drift warnings.
3. **Facts store (`agent-introspection facts status`, optional `facts verify [--compare]` and `facts verify --invariants [--days N]`):**
   - No loader, snapshot refresher, or rollup refresher has an `exception` or is `Disabled`; every non-`sweep_*` refresher has a `last_success_time`.
   - Freshness (covers `spans`, `logs`, `hook_events`, `canonical_events`, and `prompt_labels`) is current. Judge idle harnesses by prompts/tasks rather than raw log volume (Codex polls `/models`).
   - `rollups` has non-zero rows and a growing date span. Check `agent-introspection probe history` if probes are enabled.
4. **Spool & logs:**
   - A non-zero spool backlog (`~/.local/state/agent-introspection/relay/spool`) is a stall only if it persists across syncs; inspect `rejected/` for failed batches and `~/.local/state/agent-introspection/relay/relay.log` for errors.
   - Check `~/.local/share/agent-introspection/sync.log` (and `sync-launchd.log` on macOS / user journal on Linux) to confirm `facts sync` succeeded and prompt labels were not `skipped` when `[labels] typesafe_key_command` is configured.
5. **Dashboard (`Pipeline`, `/pipeline/coverage`, `Safety`):**
   - **Health checks tab:** verify trust matrix dimensions and zero sanitization violations.
   - **Telemetry lookup tab:** verify `All = Σ harnesses` recombination (**Parity** sub-tab) and spool status (**Hook spools** sub-tab — hosts older than 5m are `unknown`, never backlog 0; delivery gaps indicate where loss occurred).
   - **Jev classifier tab (TypeSafe AI prompt labeling):** `REDACTED` prompts mean prompt export is off; inspect failed judgments.
   - **Coverage grid (`/pipeline/coverage`):** an `expect = "rows"` boundary route with no rows indicates a break; `expect = "events"` with no rows is valid; rows under `not applicable` or unclaimed rows need a `[[stray]]` entry or a fix.
   - **Safety (`/safety`):** verify safety events populate cleanly and separate real exposure spikes from test-fixture warnings.
6. **Producer renames:** a boundary route going quiet while a similarly named attribute appears is a rename, not idleness — follow `introspection-onboarding` (Watch) and `AGENTS.md`.

Report the checks run with command/view evidence and any failure's affected view, harness, and signal.
