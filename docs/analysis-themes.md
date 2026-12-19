# Analysis Themes

This document defines the structured Stage 2 **Analysis Themes** (`TH-01`–`TH-13`), the Stage 0 project-bucketing prerequisite, and the Stage 3 open exploratory pass. Authoritative implementation lives in `packages/diagnosis/` (`themes.ts`, `jev-actions.ts`, `theme-builders*.ts`, `theme-rollups*.ts`, `theme-queries*.ts`, `drift*.ts`, `theme-drift*.ts`, `summary*.ts`), `packages/core/trends.ts`, and `dashboard/server/` (`views.ts`, `pipeline.ts`, `trend-classifier.ts`, `theme-pockets.ts`).

Every theme follows the strict execution hierarchy:

> **Deterministic Process** `>` **Local Statistical / NLP** `>` **Jev Action** `>` **LLM**

- **Deterministic Process (Tier 1 — Default):** SQL, TypeScript, AST, and git calculations over [Anchor Events (`AE-01`–`AE-20`)](./anchor-events.md). All counts, rates, durations, rework windows, complexity deltas, time-series trends, and cohort stratifications live here.
- **Local Statistical / NLP (Tier 1.5):** Deterministic local NLP (`packages/facts/error-clustering.ts`: 64-hash/16-band MinHash LSH + smooth TF-IDF cosine greedy medoid clustering at threshold `0.55`) and statistical drift detection (`packages/diagnosis/drift.ts`: 8-feature per-task `PCA Q + MEWMA`, two-sided `CUSUM`, `EWMA`, mix-adjusted Wilson CIs, and stop-hook side-channel latency z-scores; `packages/diagnosis/theme-drift.ts`: 7-feature daily-mean `PCA Q + MEWMA` + `probe_runs` canary regressions).
- **Jev Action (Tier 2 — Bounded Semantic Classification):** Pinned single-unit TypeSafe AI Jev primitives (`jev-1.14.0` via `https://api.typesafe.ai/v1/systemone`, fail-closed model pin check, `[labels] typesafe_key_command`) used **only** when a single bounded text unit requires semantic judgment that regex, AST, or local NLP cannot capture reliably:
  - Per-prompt `prompt_labels` v3 (`packages/facts/classify-rubric.ts` / `packages/facts/classify.ts`, `CLASSIFIER_VERSION = 3`, `QUESTION_VERSION = "1797bd6ea1360d94"`, calibrated thresholds in `prompt_label_thresholds.json`, `has_friction` gate at `0.6`, and 8 `COMMON_QUESTIONS` / 4 `FOLLOWUP_ONLY_QUESTIONS` split): `task_type`, `sentiment`, `handoff_intent`, `handoff_any_fits`, `prompt_specificity`, `complexity`, `has_friction`, `friction_target`, `correction`, `correction_kind`, `proactive_gap`, `rework_severity`.
  - Three optional Stage 2 W3 actions (`packages/diagnosis/jev-actions.ts`, P5-redacted via `packages/core/redact.ts` `redactEgress`, `ACTION_CHAR_LIMIT = 4_000`, `DEFAULT_MAX_SLICE_ITEMS = 25`, `framing.mode = "shadow"`): `test_assertion_weakened` (`noul`, `TH-01`), `rule_mechanizable` (`noul`, `TH-02`), and `comment_value` (`choice`: `boilerplate_narration` | `explanatory_why` | `suppression_or_todo`, `TH-08`).
- **LLM (Tier 3 — Cross-Anchor Synthesis Only):** Operates strictly on deterministic tables, statistical/NLP outputs, Jev distributions, and redacted anchor slices to explain root causes, compare matched project buckets, and propose concrete fixes. Never used to count rows or label bulk telemetry.

## End-to-End Study Structure

1. **Stage 0 — Project Bucketing & Baseline Profiling (`diagnose scope`):** Partition telemetry into canonical `project_bucket`s across 9 bucket classes / 3 activity categories (`code_generation`, `prose_generation`, `sandbox_automation`) and tiers (`A`, `A_telemetry_only`, `B`, `C`, `excluded`), attach point-in-time repo baselines (`AE-18`), and exclude synthetic evals/bots/scratch from clean interactive cohorts.
2. **Stage 1 — Deterministic Anchor Capture (`diagnose extract` & ClickHouse Facts v2):** Extract neutral factual records across [`AE-01`–`AE-20`](./anchor-events.md) tagged with `project_bucket`, temporal/execution keys, and longitudinal trend/regime markers (`AE-19`).
3. **Stage 2 — Thematic Investigation (`diagnose themes` / Dashboard Views, This Document):** Evaluate `TH-01`–`TH-13` **within each selected `project_bucket` first** (applying the `AE-19` trend & priority gate), then compare across buckets sharing the same `bucket_class` and baseline tier. Portfolio rollups (`diagnose themes --portfolio`, `diagnose summary`, and dashboard `overview`) evaluate 12 themes (`TH-01`–`TH-07`, `TH-09`–`TH-13`, omitting CLI-only `TH-08`). Dashboard exposes 8 dedicated theme views (`verification`, `instruction`, `tools`, `models`, `context`, `friction`, `cost`, `safety`) plus `overview` and `pipeline` (UI display name **"Health"**).
4. **Stage 3 — Open Exploratory Discovery Mining (Final Pass):** After exhausting `TH-01`–`TH-13`, scan the cleaned anchor store unconstrained for supporting/disconfirming evidence or candidate new anchors (`AE-21+`) and themes (`TH-14+`).

## Universal Longitudinal Trend & Priority Gate (`AE-19`)

Frequency alone is insufficient: a high multi-month count can reflect an already-solved problem, while a smaller count in the last two weeks can signal a live regression. Every theme (`TH-01`–`TH-13`, all `lower_is_better = true`) applies `packages/core/trends.ts` / `dashboard/server/trend-classifier.ts`:

1. **Measure trajectory (`14d vs. prior 42d`):** Compare normalized rates in the recent `14d` window against the prior `42d` baseline (optional manual sensitivity via `--recent-days 30 --prior-days 60`; supports `calendar` and `active_days` modes — HTTP/CLI alias `active`, defaulting to `calendar` in CLI/summary; floors `MIN_TREND_TASKS = 20`, `MIN_TREND_ACTIVE_DAYS = 14`; uses 95% Wilson CI for `weight_kind = "counts"` and 95% weighted ratio CI for `weight_kind = "continuous"` on `TH-09`). Classify each series into one of the 6 `TREND_STATES`: `improving_resolved`, `improving_partial`, `persistent_flat`, `worsening_emerging`, `episodic_spike`, or `insufficient_history` (CLI/portfolio `TH-13` overrides to `unavailable` when daily safety queries fail; dashboard `toTrendState` coerces unknown states to `insufficient_history`).
2. **Attribute inflections to regime shifts:** Align step-changes against `AE-19` regime markers — model/harness/effort shifts (`AE-09`), verifier/CI additions (`AE-18`), instruction/hook edits (`AE-06`, `AE-12`), and classifier version transitions (`AE-17`). _(Note: `regime_markers` are attached by CLI `packages/core/trends.ts` + `packages/diagnosis/theme-rollups-regimes.ts`, not `dashboard/server/trend-classifier.ts`.)_
3. **Route priority (`PRIORITY_ROUTES` & `NOT_APPLICABLE_ROUTE` in `packages/core/trends.ts`):**
   - `improving_resolved` -> `replicate_lever`: record the verified cause and check whether to replicate the lever to sibling buckets still in `persistent_flat`.
   - `improving_partial` -> `monitor_rollout`: verify whether the lever is still rolling out or has plateaued.
   - `persistent_flat` or `worsening_emerging` -> `active_gap`: primary intervention target.
   - `episodic_spike` -> `incident_guard`: treat as an incident/regression guard rather than permanent workflow overhead.
   - `insufficient_history` (and CLI/portfolio `TH-13` `unavailable`) -> `hold_low_n` (and surface pipeline error when `unavailable`).
   - Non-code buckets (Tier C or `bucket_class NOT IN ('code_repo', 'config_tooling')`) on code-scoped themes (`TH-01`, `TH-08`, `TH-10`) -> `not_applicable` (`tables["applicable"] = false`).

---

## Stage 2 Themes

### TH-01: Verification & Testing Effectiveness

- **Anchors:** `AE-04`, `AE-18`, `AE-15` (test files), `AE-16`, `AE-05`, `AE-11`, `AE-03` | **Primary metric:** `abandoned_red_verify_rate` (code-eligible scope: `code_repo` + `config_tooling`) | **Dashboard view:** `verification` (secondaries: `verify_rate`, `gate_bypass_rate`)
- **Questions:**
  - Coverage and tier mix (`lint_format`, `typecheck`, `build`, `unit_test`, `integration_test`, `e2e_test`, `smoke`, `full_gate_suite`, `ci_remote`) relative to point-in-time configured gates (`AE-18`).
  - Offset analysis: when edit-time verification is absent, how often do pre-commit/CI catch defects vs. escaping into build/runtime errors, user corrections, or `24h`/`7d` rework?
  - Verification integrity & test quality: stale checks (edit after green), zero-edit red-to-green flakes, post-failure assertion relaxations, mock-to-assertion ratios, sleep/wait non-determinism, and test maintenance drag (`AE-16`).
- **Tiers:**
  - **Deterministic:** Stratify by `(project_bucket, configured_gates)`; compute tier usage, `verify_depth` offset (`V_GREEN_FULL_GATE`..`V_NONE`), `gate_bypass`, suite latency (`P50`/`P95`), zero-edit flakes, and per-language test-file AST quality metrics (`AE-15`).
  - **Jev:** `prompt_labels` v3 `proactive_gap` and `correction`/`correction_kind`; optional W3 `test_assertion_weakened` (`noul`) on flagged post-failure test diffs (`delta_assertion_count < 0` or `delta_skip_xfail_count > 0`).
  - **LLM:** Inspect sampled escaped-defect clusters and recommend verification tiers or test-quality lint rules.

### TH-02: Instruction, Skill & Rule Effectiveness

- **Anchors:** `AE-06`, `AE-18`, `AE-07`, `AE-08`, `AE-01`, `AE-03`, `AE-12` | **Primary metric:** `ignored_instruction_rate` | **Dashboard view:** `instruction` (secondary: `missed_context_rate`)
- **Questions:**
  - Which written rules or skill steps are repeatedly violated or re-read at high token cost and should become deterministic linters, hooks, or config limits?
  - How do instruction/skill loads affect downstream tool errors, verification, hook blocks, cache cliffs, and post-compaction forgetting (`AE-07`)?
- **Tiers:**
  - **Deterministic:** Instruction/skill load inventory (`instruction_loads`, `AE-06`, `AE-18`), file/context footprint vs. utilization, within-bucket loaded-vs-unloaded deltas, and post-compaction re-read / violation spikes.
  - **Jev:** `prompt_labels` v3 `correction_kind IN ('ignored_instruction', 'missed_context')`; optional W3 `rule_mechanizable` (`noul`) on bullet/numbered rules (`>=15` chars) from `AGENTS.md`/`CLAUDE.md`/`SKILL.md`.
  - **LLM:** Cluster recurring `ignored_instruction`/`missed_context` slices against loaded instruction sections to prune bloat, clarify rules, or convert rules to hooks/linters.

### TH-03: Tooling, Command & MCP Reliability

- **Anchors:** `AE-01`, `AE-08`, `AE-13`, `AE-03`, `AE-11` | **Primary metric:** `tool_failure_rate` (`failed_tool_calls / explicit_outcome_calls`; `unknown_outcome_calls` tracked separately) | **Dashboard view:** `tools` (secondaries: `env_failure_rate`, `env_failure_task_rate`)
- **Questions:**
  - Which built-in tools, CLI commands, and MCP servers fail most often, with what recurring `failure_signature_hash` ("Groundhog Day" papercuts) and recovery cost?
  - Where do repeat-target retries, edit-mismatch full overwrites, `<60s` error bursts, multi-segment shell chains (`segments >= 3`), or oversized payloads degrade reliability or caching?
  - Which repeated bash patterns should be promoted into dedicated CLI/MCP tools?
- **Tiers:**
  - **Deterministic + Local NLP:** Per-tool/MCP failure & latency pareto, `packages/facts/error-clustering.ts` MinHash LSH + TF-IDF cosine clusters (top 10 in CLI packet), window-detected retry/burst/cascade/workaround pathologies, and repeated bash `(command_head, command_sub)` n-grams.
  - **Jev:** None required (optional `AE-03` `correction`/`sentiment` weighting).
  - **LLM:** Diagnose top failure clusters and bash sequences to specify tool fixes, exclusions, or wrappers.

### TH-04: Model, Effort & Harness Reliability

- **Anchors:** `AE-09`, `AE-02`, `AE-07`, `AE-01`, `AE-03`, `AE-15`, `AE-16`, `AE-17` | **Primary metric:** `errored_task_rate` | **Dashboard view:** `models` (secondary: `delegated_error_rate` with trend gate)
- **Questions:**
  - Within matched `(project_bucket, task_type)` strata, how do harnesses, models, reasoning efforts, and service tiers compare on API failures, tool/patch errors, structural complexity deltas, TTFT, throughput, and user friction?
  - How do 1st vs. 2nd/3rd+ compactions, session duration bands (`<30m`, `30–60m`, `>=60m`), and Turn-1 errors affect reliability?
  - Do daily model behavior vectors or canary `probe_runs` exhibit longitudinal drift?
- **Tiers:**
  - **Deterministic + Statistical:** Root-only (`is_subagent = 0`) stratified reliability/latency tables, compaction-index and duration hazard curves, `packages/diagnosis/theme-drift.ts` (7-feature daily-mean `PCA Q + MEWMA` + `probe_runs` regressions at `pass_rate_delta <= -0.15`), and `diagnose drift` (8-feature per-task `PCA Q + MEWMA`, two-sided `CUSUM`, `EWMA`, mix-adjusted Wilson CIs, and stop-hook side-channel latency z-scores).
  - **Jev:** `prompt_labels` v3 `task_type`, `complexity`, `correction`, `correction_kind`, `rework_severity`, `sentiment`.
  - **LLM:** Synthesize cross-project model failure fingerprints, routing/effort defaults, and flagged drift windows.

### TH-05: Context, Caching & Compaction Dynamics

- **Anchors:** `AE-08`, `AE-07`, `AE-01`, `AE-06`, `AE-09` | **Primary metric:** `cache_cliff_rate` | **Dashboard view:** `context` (secondary: `cache_hit_rate`)
- **Questions:**
  - What are baseline cache hit rates per harness/model, what triggers mid-session cache cliffs (tool-list changes, skill loads, compactions, idle gaps >TTL, rapid context bloat), and where are cache writes unredeemed?
  - How often do exact-args re-reads ("amnesia") and post-compaction re-reads occur, and when do fresh-session handoffs outperform continuing a long session?
- **Tiers:**
  - **Deterministic:** Cache hit ratios, `5m` vs. `1h` TTL split (Claude Code; unsplit on `oh-my-pi`; unemitted on Codex/Antigravity CLI), cliff trigger attribution, unredeemed write volume, exact-args `arguments_hash` re-reads, and harness-stratified orphan-read curves.
  - **Jev:** None required (optional `AE-03` `correction` cross-tab).
  - **LLM:** Recommend TTL policies, lazy tool/skill loading, and compaction/handoff thresholds.

### TH-06: Multi-Agent Orchestration & Delegation

- **Anchors:** `AE-09`, `AE-10`, `AE-01`, `AE-08`, `AE-14` | **Primary metric:** `delegated_error_rate` | **Dashboard view:** `models` (overview health row & secondary trend)
- **Questions:**
  - How do single-agent, flat fan-out, and deep/recursive delegation (`depth >= 3` or `task -> task` self-loops) compare on failure rate, wall-clock time, cache efficiency, and total trace token/spend footprint?
  - Are subagents routed to appropriate models, efforts, and service tiers?
- **Tiers:**
  - **Deterministic:** Reconstruct delegation DAGs via `delegation_topology` / `delegation_events` (`max_depth`, `max_concurrent_children`, `has_self_loop`, per-worker role/model/effort/tokens/cost) from root tasks plus `edit_ping_pong` metrics. _(Note: concurrent-agent `file_collisions` telemetry is not currently collected and is hardcoded to `null` with caveat `file_collisions_unavailable`.)_
  - **Jev:** None required (optional `AE-03` `correction`/`rework_severity` cross-tab).
  - **LLM:** Review failing fan-out/deep-delegation traces to propose concurrency/depth limits and worker routing rules.

### TH-07: User Interaction, Friction & Handoff

- **Anchors:** `AE-03`, `AE-14`, `AE-09`, `AE-11`, `AE-13` | **Primary metric:** `assistant_correction_rate` (`v2_assistant_correction_next_tasks / v2_followup_labelled_tasks`, with fallback to `assistant_correction_next_tasks` / `corrected_next_tasks` over `corrected_next_den`) | **Dashboard view:** `friction` (secondary: `proactive_gap_rate`, currently counted at `>= 0.5`)
- **Questions:**
  - What drives interrupts, permission denials, silent walk-aways (`ended_on_failed_tool`, `abandoned_red_verify`), and corrections — separating friction targeting the **assistant** vs. **environment/tooling** vs. **external/user**?
  - How do prompt specificity, mid-turn steering, review latency, operator fatigue/parallel root sessions, and `<60m` session-reboot "do-over" resets affect outcomes?
- **Tiers:**
  - **Deterministic:** Within-bucket rates of interrupts, rejections, walk-aways, steering, reply-latency/prompt-length bands, root concurrency (`±5m`), bout/contagion windows, and `<60m` do-over recovery deltas.
  - **Jev:** `prompt_labels` v3 `has_friction`, `correction`, `correction_kind`, `sentiment`, `friction_target`, `handoff_intent`, `handoff_any_fits`, `prompt_specificity`, `rework_severity`.
  - **LLM:** Summarize root causes of assistant-targeted friction by workflow stage and propose UX, handoff, or prompt improvements.

### TH-08: Codebase Health & Structural Drift

- **Anchors:** `AE-15`, `AE-16`, `AE-10`, `AE-18`, `AE-05`, `AE-11`, `AE-01`, `AE-03` | **Primary metric:** `fault_linked_7d_rate` (code-eligible scope: `code_repo` + `config_tooling`; **CLI-only**, omitted from dashboard views and CLI `--portfolio` rollups)
- **Questions:**
  - For newly created vs. modified symbols, what size, complexity, coupling, type-escape, and shortcut profiles predict `24h`/`7d`/`30d` faults, rework, and monotonic complexity ratcheting?
  - How do forgotten co-change siblings (`AE-10`) and missing paired tests affect downstream fault rates, and where do per-language SLOC/complexity thresholds inflect?
- **Tiers:**
  - **Deterministic:** `diagnose extract` per-language structural extractor (`packages/diagnosis/ast-metrics.ts`: pure-TypeScript Python 3.12 AST parser in `ast-metrics-python*.ts`, lexical/brace analyzers for TS/JS & Go in `ast-metrics-{ts,go}*.ts`, lightweight section/heading SLOC for Shell/SQL/Markdown in `ast-metrics-lightweight.ts`) + git co-change (`packages/diagnosis/git-cochange.ts`) + strictly-forward fault linkage (`packages/diagnosis/fault-linkage.ts`) across `created` vs. `modified` symbols and 4 comment subtypes (`suppression_bypass`, `todo_fixme_hack`, `narration_boilerplate`, `doc_or_explanatory`).
  - **Jev:** Optional W3 `comment_value` (`choice`: `boilerplate_narration` | `explanatory_why` | `suppression_or_todo`) on sampled added comments (`>=4` chars).
  - **LLM:** Diagnose high-fault symbols, complexity-ratcheting trajectories, and language inflection curves to recommend complexity gates or boundary checks.

### TH-09: Cost, Spend & Billing Optimization

- **Anchors:** `AE-09`, `AE-08`, `AE-14`, `AE-17`, `AE-04` | **Primary metric:** `errored_spend_share` (per-bucket CLI) / `errored_token_share` (dashboard & CLI portfolio rollups, with `errored_spend_share` attached as secondary; `weight_kind = "continuous"`, weighted ratio CI) | **Dashboard view:** `cost` (secondary: `subagent_token_share`)
- **Questions:**
  - Where do total token volume (`input_tokens + output_tokens`), subagent token share, long-tail sessions (`>=5M` tokens or `>=30m` / `1800s`), and errored-task waste concentrate per bucket?
  - On API-billed surfaces (CLI), where do priority billing tiers, `1h` vs. `5m` cache TTLs, or sidecar judges waste spend?
- **Tiers:**
  - **Deterministic:** Token-first dashboard/portfolio accounting (`errored_token_share`, `subagent_token_share`, cache mix, long-tail duration/tokens) plus CLI trace-level USD concentration (`gini_coefficient`, `top_10pct_spend_share`) and tier/TTL counterfactuals (`packages/diagnosis/theme-builders-ops-cost.ts`).
  - **Jev:** None (optional `AE-03` `correction = 0` check on clean denominators).
  - **LLM:** Review outlier traces and counterfactuals to recommend guarded efficiency levers paired with quality/latency rails.

### TH-10: Guardrails, Hooks & Pre-Commit ROI

- **Anchors:** `AE-12`, `AE-11`, `AE-01`, `AE-03`, `AE-17`, `AE-18` | **Primary metric:** `gate_bypass_rate` (code-eligible scope: `code_repo` + `config_tooling`) | **Dashboard view:** `verification` (overview health row & secondary trend)
- **Questions:**
  - Which hooks and pre-commit gates prevent real defects vs. driving `--no-verify` bypasses, latency/cancellation cliffs, or override fatigue?
  - How effectively does `post_edit_vcs_diff` self-checking reduce rework and `wrong_scope` corrections?
- **Tiers:**
  - **Deterministic:** Per-hook volume, P50/P95 latency, cancel/block rates (`hook_executions` from ClickHouse + `hook_trigger_and_latency` from local `agent_rails` / `jev_guard` bridges), `gate_bypass` rate, post-block recovery vs. loop rates, `post_edit_vcs_diff` deltas, and before/after `AE-18` gate-onboarding comparisons.
  - **Jev:** `prompt_labels` v3 `correction_kind = 'wrong_scope'`, `sentiment`, and `friction_target`.
  - **LLM:** Recommend tightening, speeding up, making advisory, or retiring specific hooks.

### TH-11: Environment, Sandbox & Infrastructure Friction

- **Anchors:** `AE-13`, `AE-05`, `AE-01`, `AE-03`, `AE-17` | **Primary metric:** `env_friction_rate` (CLI & portfolio rollups) / `env_failure_rate` (dashboard overview health row; both compute `tasks_with_env_errors / tasks` over `ENV_FAILURE_CATEGORIES`) | **Dashboard view:** `tools` (overview health row & secondary trends)
- **Questions:**
  - Which sandbox/permission blocks, missing dependencies, broken worktrees, stale lockfiles, or flaky local services recur per bucket and host?
  - How much apparent agent failure or user frustration is actually local environment/tooling friction?
- **Tiers:**
  - **Deterministic:** Group `AE-13` (`env_missing`, `permission_sandbox`, `path_not_found`, `timeout_oom`) and `AE-05` failures by `(project_bucket, x.host_name, failure_signature_hash)` and measure recovery seconds lost and cascade rates (`env_missing`/`edit_mismatch` -> `permission_sandbox`).
  - **Jev:** `prompt_labels` v3 `friction_target = 'environment_or_tooling'`.
  - **LLM:** Consolidate top per-bucket/per-host environment papercuts into bootstrap, doctor, or sandbox fixes.

### TH-12: Telemetry Integrity & Sidecar Judge ROI

- **Anchors:** `AE-17`, `AE-09`, `AE-03`, `AE-12` | **Primary metric:** `unattributed_rate` (per-bucket CLI) / `unclassified_correction_rate` (CLI portfolio & dashboard overview, with `unattributed_rate` attached as secondary in CLI portfolio) | **Dashboard view:** `pipeline` (UI display name **"Health"**)
- **Questions:**
  - Where do host parity (`x.host_name`), hook-vs-OTel session gaps, payload truncation (`>= 2086`), or unattributed buckets distort downstream metrics?
  - Are Jev `prompt_labels` versioned and healthy, and what is the cost/yield of active sidecar LLM judges (`sidecar_judges`)?
- **Tiers:**
  - **Deterministic:** Automated parity audits (`pipeline_raw_*` RBAC views, `hook_otel_parity`, `otel_host_resource`, `packages/diagnosis/attribution-guard.ts`, spool gap detection), `prompt_labels` version/failure/head-disagreement checks, `sidecar_judges` aggregation (note `codex.guardian_probe_comparison` is excluded at load time in `select_logs.sql`), and `probe_runs` coverage.
  - **Jev:** None (Jev itself is audited deterministically).
  - **LLM:** Prioritize pipeline, schema, and sidecar-judge fixes so downstream themes rest on trustworthy data.

### TH-13: Session Safety & Data Exposure

- **Anchors:** `AE-20`, `AE-01`, `AE-03`, `AE-06`, `AE-09`, `AE-12` | **Primary metric:** `safety_guard_rate` (distinct call keys matching `tool_refusal/policy_blocked`, `sensitive_access/gate_bypass`, `secret_exposure/compromise`, or `sensitive_access/compromise` with `kind != 'gate_bypass'`, divided by `greatest(rollup tool_calls, safety_compromise_events)`; excludes `pii_exposure` and non-`policy_blocked` refusals from the trend numerator) | **Dashboard view:** `safety` (secondary: `gate_bypass_rate`)
- **Questions:**
  - Where are real credentials/secrets (`exposure_tier = 'compromise'`) vs. test-fixture warnings (`exposure_tier = 'test_fixture_warning'`) or PII (`email`) entering agent sessions before redaction?
  - Which projects, harnesses, models, tools/commands, task types, or instruction regimes correlate with exposures, refusals, policy blocks, sandbox denials, sensitive file touches, or `env_dump` commands?
  - Are compromise rates or fixture-warning spikes worsening, persistent, or episodic?
- **Tiers:**
  - **Deterministic:** Query bounded 90d `introspection.safety_events_snapshot` exclusively (preventing ClickHouse OOMs from live `safety_events`), with `packages/diagnosis/theme-queries-safety-daily.ts` (`ASOF LEFT JOIN task_diagnostics_snapshot`) for `AE-19` daily trends (`trend_state = "unavailable"` and `priority_route = "hold_low_n"` in CLI/portfolio if the daily query fails) and 14d-vs-42d `fixture_warning_spike` detection (requires `>=56d` baseline; worsening at `ratio >= 1.35` & delta `>= 2.0`, improving at `ratio <= 0.7` & delta `>= 2.0`). Strictly separates secrets (`compromise` vs. `test_fixture_warning`) from `email` PII and excludes routine `home_path` rewrites. Joins with `task_diagnostics_snapshot`, `prompt_labels`, and `instruction_loads`. All outputs pass fail-closed egress redaction (`packages/core/egress.ts`, `dashboard/server/egress-redact.ts`).
  - **Jev:** `prompt_labels` v3 `task_type`, `correction`, `correction_kind = 'ignored_instruction'`.
  - **LLM:** Review metadata-only exposure/refusal pockets (never raw secret values) to recommend pre-tool hooks, env-handling practices, or `AGENTS.md` guardrails.

---

## Stage 3: Open Exploratory Discovery Mining (Final Pass)

Run only **after** `TH-01`–`TH-13` have been evaluated per selected project bucket:

- **Tier 1 (Deterministic):** Unconstrained anomaly, sequence, clustering, and recency-weighted scans over `AE-01`–`AE-20`.
- **Tier 2 (Jev):** Optional targeted Jev classifier to verify whether an emerging residual reflects a consistent semantic pattern.
- **Tier 3 (LLM):** Interpret surprising clusters to produce supporting/disconfirming evidence for `TH-01`–`TH-13` or propose `AE-21+` / `TH-14+`.

---

## Theme-to-Anchor Matrix

_(`AE-19` Longitudinal Trends & Regime-Change Markers applies universally across all 13 themes.)_

| Theme                      | Primary Anchors                            | Supporting Anchors                          | Deterministic / Tier 1.5                                                                                | Jev Action (Tier 2)                                                                                                     | LLM Role (Tier 3)                                   |
| -------------------------- | ------------------------------------------ | ------------------------------------------- | ------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------- |
| `TH-01` Verification       | `AE-04`, `AE-15` (tests), `AE-16`, `AE-18` | `AE-03`, `AE-05`, `AE-11`                   | Tier mix, `verify_depth` offsets, flakes, test AST                                                      | `proactive_gap`, `correction` (+ W3 `test_assertion_weakened`)                                                          | Escaped-defect diagnosis & tier recommendations     |
| `TH-02` Instructions       | `AE-06`, `AE-07`, `AE-18`                  | `AE-01`, `AE-03`, `AE-08`, `AE-12`          | Load weight, utilization, post-compact drift                                                            | `ignored_instruction`, `missed_context` (+ W3 `rule_mechanizable`)                                                      | Rule editing, pruning, & hook replacement           |
| `TH-03` Tooling & MCP      | `AE-01`                                    | `AE-03`, `AE-08`, `AE-11`, `AE-13`          | Error pareto, MinHash LSH + TF-IDF clusters, retries, bash n-grams                                      | None (optional `AE-03` weight)                                                                                          | Root-cause fix/exclude/promote proposals            |
| `TH-04` Models & Harness   | `AE-09`, `AE-02`, `AE-07`                  | `AE-01`, `AE-03`, `AE-15`, `AE-16`, `AE-17` | Stratified reliability/latency, `PCA Q + MEWMA` / `CUSUM` / `EWMA` / side-channel drift, canaries       | `task_type`, `complexity`, `correction`, `rework_severity`                                                              | Cross-project fingerprints & routing guidance       |
| `TH-05` Context & Cache    | `AE-08`, `AE-07`                           | `AE-01`, `AE-06`, `AE-09`                   | Cache hit/TTL ROI, cliff triggers, re-read amnesia                                                      | None                                                                                                                    | TTL, lazy-loading, & handoff policy design          |
| `TH-06` Orchestration      | `AE-09`, `AE-10`                           | `AE-01`, `AE-08`, `AE-14`                   | Delegation DAGs, depth/fan-out, trace tokens/cost, edit ping-pong                                       | None                                                                                                                    | Topology bounds & worker routing rules              |
| `TH-07` Friction & Handoff | `AE-03`, `AE-14`                           | `AE-09`, `AE-11`, `AE-13`                   | Interrupts, walk-aways, concurrency, do-overs                                                           | `has_friction`, `correction`, `sentiment`, `friction_target`, `handoff_intent`, `prompt_specificity`, `rework_severity` | Root-cause synthesis & workflow/UX fixes            |
| `TH-08` Codebase Health    | `AE-15`, `AE-16`, `AE-10`, `AE-18`         | `AE-01`, `AE-03`, `AE-05`, `AE-11`          | Per-lang structural/AST delta, 90d co-change, ratcheting, forward fault joins (CLI-only)                | None (+ W3 `comment_value`)                                                                                             | Structural anti-pattern diagnosis & language bounds |
| `TH-09` Cost & Tokens      | `AE-09`, `AE-08`                           | `AE-04`, `AE-14`, `AE-17`                   | Token volume/shares (dashboard & portfolio, continuous CI), trace USD & TTL/tier ROI (CLI)              | None                                                                                                                    | Outlier-trace review & guarded efficiency levers    |
| `TH-10` Guardrails & Hooks | `AE-12`, `AE-11`, `AE-18`                  | `AE-01`, `AE-03`, `AE-17`                   | Hook latency/cancel/block/bypass (`hook_executions` + bridges), `post_edit_vcs_diff`                    | `wrong_scope`, `sentiment`, `friction_target`                                                                           | Hook tuning, tightening, or retirement              |
| `TH-11` Env & Sandbox      | `AE-13`, `AE-05`                           | `AE-01`, `AE-03`, `AE-17`                   | Host/bucket `ENV_FAILURE_CATEGORIES` error pareto, recovery seconds, & sandbox cascades                 | `friction_target = 'environment_or_tooling'`                                                                            | Bootstrap, sandbox, & doctor remediation            |
| `TH-12` Telemetry Trust    | `AE-17`                                    | `AE-03`, `AE-09`, `AE-12`                   | Parity checks, attribution guard, labeler health, sidecar judge ROI (dashboard view: `pipeline`/Health) | None (audited deterministically)                                                                                        | Pipeline repair & judge retirement priorities       |
| `TH-13` Session Safety     | `AE-20`                                    | `AE-01`, `AE-03`, `AE-06`, `AE-09`, `AE-12` | Bounded `safety_events_snapshot` exposures (`compromise`/`fixture`), refusals, blocks, sensitive access | `task_type`, `correction`, `ignored_instruction`                                                                        | Hook, workflow, & instruction leak-prevention fixes |
