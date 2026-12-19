# Formal Verification Specifications (Quint / TLA+ & TLA-ts)

Hybrid formal verification suite combining:

1. Executable [Quint](https://quint-lang.org/) (TLA+) specifications modeling the three core stateful and concurrent protocols in Agent Introspection and its Agent Rails trunk integration pipeline.
2. Targeted [TLA-ts](https://www.tla-ts.com/) (`*.tla.ts`) models that exhaustively BFS-check stateful TypeScript code and directly import production modules without requiring a JVM.

## Specification Overview

| Specification                                                      | Engine | Module / Scope                     | Protocol / Code Modeled                                                                 | Verified Invariants                                                                                        |
| ------------------------------------------------------------------ | ------ | ---------------------------------- | --------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| [`relay_spool_and_rollups.qnt`](relay_spool_and_rollups.qnt)       | Quint  | `relay_spool_and_rollups`          | Edge scrubbing, bounded disk spool, gateway dedup, ClickHouse RMT, incremental rollups  | `noRawSecretOrPathEgress`, `boundedSpoolCapacity`, `noDoubleCountedRollups`, `eventualDeliveryWhenHealthy` |
| [`subagent_cost_conservation.qnt`](subagent_cost_conservation.qnt) | Quint  | `subagent_cost_conservation`       | Multi-hop Codex & Antigravity subagent delegation trees, cost & bucket attribution      | `exactCostConservation`, `noChildCountDoubleCount`, `validBucketInheritance`, `acyclicParentChain`         |
| [`land_gate_trunk_queue.qnt`](land_gate_trunk_queue.qnt)           | Quint  | `land_gate_trunk_queue`            | Trunk integration queue, Stage-2 rebase & re-qualification, `ci-gate` SHA cache         | `onlyQualifiedHeadMerges`, `noTransientCachePoisoning`, `noStuckIntegratingJob`, `cancelledJobNeverMerges` |
| [`exposure_tier.tla.ts`](exposure_tier.tla.ts)                     | TLA-ts | Direct import (`exposure-tier.ts`) | Production `classifyExposureTier` across sensitive & test-fixture target combinations   | `sensitiveNeverDowngraded`, `validTier`                                                                    |
| [`ttl_cache.tla.ts`](ttl_cache.tla.ts)                             | TLA-ts | Model (`dashboard/server.ts`)      | `ttlCache` capacity eviction, force-refresh ordering, TTL sweeps, async rejection races | `boundedSize`, `oldestTimestampFirst`, `coherentIndex`                                                     |

## Running Locally

All specifications are executable with the Quint CLI (`@informalsystems/quint >= 0.35.0`, no separate TLA+ JVM setup required for typechecking, unit tests, and randomized simulation):

```bash
# Typecheck all specifications
bunx @informalsystems/quint typecheck specs/relay_spool_and_rollups.qnt
bunx @informalsystems/quint typecheck specs/subagent_cost_conservation.qnt
bunx @informalsystems/quint typecheck specs/land_gate_trunk_queue.qnt

# Run embedded regression scenario tests
bunx @informalsystems/quint test specs/relay_spool_and_rollups.qnt
bunx @informalsystems/quint test specs/subagent_cost_conservation.qnt
bunx @informalsystems/quint test specs/land_gate_trunk_queue.qnt

# Simulate and verify every invariant (example: combined invariant per spec)
bunx @informalsystems/quint run --verbosity=1 specs/relay_spool_and_rollups.qnt --max-samples=2000 --max-steps=25 --invariant=allInvariants
bunx @informalsystems/quint run --verbosity=1 specs/subagent_cost_conservation.qnt --max-samples=2000 --max-steps=25 --invariant=allInvariants
bunx @informalsystems/quint run --verbosity=1 specs/land_gate_trunk_queue.qnt --max-samples=2000 --max-steps=25 --invariant=allInvariants
```

To verify an individual invariant, pass `--invariant=<name>` (for example, `--invariant=noTransientCachePoisoning`).

### Running TLA-ts models

```bash
# Exhaustively model-check targeted TypeScript models (zero JVM)
npx tla specs/exposure_tier.tla.ts -noGenerateSpecTE -workers 1
npx tla specs/ttl_cache.tla.ts -noGenerateSpecTE -workers 1
```

## Protocol Models and Codebase Mapping

### 1. Telemetry Relay Spool and Rollups (`relay_spool_and_rollups.qnt`)

Models end-to-end event delivery from local harness producers through edge scrubbing, bounded local disk spooling with outages and crashes, gateway ingestion, ClickHouse `ReplacingMergeTree` deduplication, and incremental `daily_anchor_rollups` refreshes (including straddle-day late arrivals).

- **Codebase mapping:**
  - Edge scrubbing and second-order exposure tagging: `telemetry/protocol/otlp-scrub.ts`, `telemetry/protocol/redact.ts`
  - Bounded ring-buffer spool, atomic writes, and single-flight `flush.lock` recovery: `telemetry/relay/spool.ts` (`enforceRingBuffer`)
  - Gateway ingestion and deduplication: `telemetry/gateway/server.ts`
  - ClickHouse `ReplacingMergeTree(loaded_at)` raw tables: `packages/facts/sql/001_tables.sql`
  - Incremental `daily_anchor_rollups` (`ReplacingMergeTree(refreshed_at)`), 2-day hourly today refresher, and 89-day history refresher: `packages/facts/rollups.ts`, `packages/facts/rollups-ddl.ts`, `packages/facts/sql/006_rollups.sql`, `packages/facts/sql/select_daily_rollups.sql`
- **Invariants:**
  - `noRawSecretOrPathEgress`: No unscrubbed secret, raw home path, or raw second-order exposure snippet ever enters the spool, in-flight HTTP requests, or ClickHouse.
  - `boundedSpoolCapacity`: Pending spool length never exceeds `MAX_SPOOL` even during prolonged upstream outages.
  - `noDoubleCountedRollups`: Rollup `FINAL` counts and costs never exceed deduplicated ClickHouse logical events across duplicate retries, crash-after-send replays, gateway restarts, or repeated today/history refreshes, and match the exact deduplicated set once caught up.
  - `eventualDeliveryWhenHealthy`: Non-evicted accepted events are conserved across `{spool, inFlight, chLog}` and cleanly present in ClickHouse once upstream is healthy and the spool drains.

### 2. Subagent Cost Conservation and Topology (`subagent_cost_conservation.qnt`)

Models multi-hop Codex and Antigravity delegation trees up to depth 4, mixing tasked child threads (own `task_outcomes` row with `is_subagent = 1`) and untasked child threads (rolled up into their nearest tasked ancestor via `LEFT ANTI JOIN task_windows`), dynamic promotion from untasked to tasked, multi-hop project-bucket inheritance, and Antigravity `delegation_topology` child-count reconciliation.

- **Codebase mapping:**
  - Antigravity `delegation_topology` span vs. linked child reconciliation (`if(sum(linked_child_sessions) > 0, sum(linked_child_sessions), sum(span_child_sessions))`): `packages/facts/sql/004_derived.sql`
  - `codex_spawn_edges` (`LEFT ANTI JOIN task_windows`), 4-hop `codex_child_to_parent_task` ancestor walk (`e1..e4`), `subagent_cost_usd` rollup, and `with_session_ctx` bucket inheritance: `packages/facts/sql/005_diagnostics.sql`
  - Rollup aggregation separating root task counts from total cost: `packages/facts/sql/select_daily_rollups.sql`
- **Invariants:**
  - `exactCostConservation`: Total attributed spend across root tasks plus `is_subagent = 1` tasks equals exact raw LLM spend (zero double-counting, zero dropped spend).
  - `noChildCountDoubleCount`: For Antigravity parents emitting both span and linked delegation signals, reconciled `spawned_child_sessions` equals the exact direct child count rather than summing both channels.
  - `validBucketInheritance`: Every linked child inherits a non-unattributed ancestor bucket whenever one exists (preferring `repo:*` buckets over `scratch:*` and `unattributed`).
  - `acyclicParentChain`: Parent pointers never self-loop or form cycles, and strictly decrease depth to a depth-0 root.

### 3. Land-Gate Trunk Queue and CI-Gate SHA Cache (`land_gate_trunk_queue.qnt`)

Models concurrent trunk landing submissions, Stage-1 parallel qualification (`review` + `ci-gate`), Stage-2 single-writer rebase onto a moving `origin/main` with exact-SHA re-qualification, bounded repair rounds (`MAX_ROUNDS = 3`), cancellation and force-resubmission, and the SHA-keyed `ci-gate` cache separating deterministic code failures from transient infrastructure or credential errors.

- **System mapping:**
  - Agent Rails `land-gate` trunk integration workflow (`agentrails_land_pr` with `workflow: "trunk"`, `force`, `cancel`) and `ci-gate` SHA result cache.
- **Invariants:**
  - `onlyQualifiedHeadMerges`: `origin/main` only ever fast-forwards to commits that passed code review (`0 blocking`) and `ci-gate` on that exact rebased SHA.
  - `noTransientCachePoisoning`: Transient infrastructure or credential failures never write a permanent `"det_fail"` entry into the SHA cache (preventing the `1a2c192a` cache-poisoning regression).
  - `noStuckIntegratingJob`: At most one job holds the Stage-2 lock at a time, terminal jobs never retain the lock, active jobs per branch are unique, and repair rounds and transient retries remain strictly bounded.
  - `cancelledJobNeverMerges`: A job cancelled before Stage-2 fast-forward stays cancelled, releases the Stage-2 lock, and never mutates `origin/main`.
