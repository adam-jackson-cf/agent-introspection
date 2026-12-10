# Analysis Themes

This document defines the structured Stage 2 **Analysis Themes** (`TH-01`–`TH-13`), the Stage 0 project-bucketing prerequisite, and the Stage 3 open exploratory pass.

Every theme specifies its exact **Capture and Calculation Method** under the strict execution hierarchy:

> **Deterministic Process** `>` **Statistical ML / Local NLP** `>` **Jev Action** `>` **LLM**

- **Deterministic Process (Tier 1 — Default):** SQL, Python, AST, and git calculations over [Anchor Events (`AE-01`–`AE-20`)](./anchor-events.md). All counts, rates, durations, rework windows, complexity deltas, time-series trends, changepoints, and cohort stratifications live here.
- **Statistical ML / Local NLP (Tier 1.5 — Fast, Low-Cost, Auditable):** Sub-millisecond local NLP (TF-IDF/MinHash error-signature clustering, calibrated lightweight pre-triage classifiers) and strict timestamp-bounded statistical/tabular ML (`PCA Q + MEWMA` multivariate drift, per-repo change-level codebase-health risk scoring over `AE-15`/`AE-16`/`AE-10`, and shadow-mode `A1+A2` macro budget advisories). Any predictive model must run in shadow mode with zero future leakage and pass forward calibration before influencing autonomy.
- **Jev Action (Tier 2 — Bounded Semantic Classification):** Pinned single-unit Jev primitives (`noul`, `choice`, `score` in `src/agent_introspection/classify.py`) used **only** when a single bounded text unit (a user prompt, a comment line, an error snippet, or a rule bullet) requires semantic judgment that regex, AST, or high-confidence local NLP cannot capture reliably. Explicitly marked `None` where earlier tiers suffice.
- **LLM (Tier 3 — Cross-Anchor Synthesis Only):** Reasoning model operating strictly on deterministic tables, statistical/NLP outputs, Jev-scored distributions, and targeted anchor slices to explain root causes, compare across matched project buckets, and draft concrete fixes. Never used to count rows or label bulk telemetry.

## End-to-End Study Structure

1. **Stage 0 — Project Bucketing and Baseline Profiling:** Partition telemetry into canonical `project_bucket`s, attach point-in-time repo baselines (`AE-18`), exclude synthetic evals/bots/scratch from interactive engineering cohorts, and choose target buckets and expectations.
2. **Stage 1 — Deterministic Anchor Capture:** Extract neutral factual records across [`AE-01`–`AE-20`](./anchor-events.md) tagged with `project_bucket`, universal temporal/execution keys, and longitudinal trend/regime-change markers (`AE-19`).
3. **Stage 2 — Thematic Investigation (This Document):** Evaluate `TH-01`–`TH-13` **within each selected `project_bucket` first**—applying the mandatory **Longitudinal Trend and Priority Gate** below—then compare across buckets sharing the same `bucket_class` and baseline tier before proposing interventions.
4. **Stage 3 — Open Exploratory Discovery Mining (Final Pass):** After exhausting `TH-01`–`TH-13`, mine the cleaned anchor store unconstrained to find additional supporting/disconfirming evidence or candidate new anchors (`AE-21+`) and themes (`TH-14+`).

## Universal Longitudinal Trend and Priority Gate (Applied to Every Theme)

Frequency alone is insufficient: a high 3-month count can represent a problem already solved in October, while a smaller count concentrated in the last two weeks can signal a live regression. Every theme (`TH-01`–`TH-13`) must execute this deterministic gate via `AE-19` before recommending work:

1. **Measure trajectory, not just totals (Deterministic):** Compute weekly and rolling `14d`/`30d` normalized rates per `project_bucket` and classify each finding as `improving_resolved`, `improving_partial`, `persistent_flat`, `worsening_emerging`, `episodic_spike`, or `insufficient_history`.
2. **Attribute step-changes to concrete regime shifts (Deterministic → LLM):** Align every improving or worsening inflection against `AE-19` regime markers—model/harness/effort shifts (`AE-09`), verifier/pre-commit/CI additions (`AE-18`), instruction/hook changes (`AE-06`, `AE-12`), practice shifts, and classifier version breaks (`AE-17`)—to identify **why** it changed.
3. **Route priority by trend state:**
   - `improving_resolved`: Do **not** schedule redundant fixes; record the verified cause (model upgrade, practice shift, or verifier addition) and check whether that lever should be replicated to sibling buckets still in `persistent_flat`.
   - `persistent_flat` or `worsening_emerging`: Flag as an **active gap** and primary intervention target.
   - `improving_partial`: Assess whether the existing lever is still rolling out or has plateaued short of target.
   - `episodic_spike`: Treat as an incident/regression-guard item rather than adding permanent workflow overhead.

---

## Stage 2 Themes

### TH-01: Verification

- **Anchors used:** `AE-04`, `AE-18`, `AE-15` (test files), `AE-16`, `AE-05`, `AE-11`, `AE-03`
- **Investigation questions:**
  - Coverage and tier mix (`lint/format`, `typecheck`, `T1`, `T2`, `T3`, `pre-commit`, `CI`) relative to each bucket's point-in-time configured gates (`AE-18`).
  - Offset analysis: when edit-time checks are absent, how often do pre-commit or CI catch defects vs. letting them escape into user friction or `24h`/`7d` rework?
  - Gap-to-anchor mapping: which build/app failures, user corrections, or CI failures were preventable by an existing-but-unused check vs. a missing tier?
  - Verification integrity: stale checks (edit after green), silent test/assertion relaxations after failures, and suppression comments.
  - Test complexity, brittleness, and assertion quality: branching inside test bodies, bloated setups, high mock-to-assertion ratios, private-symbol coupling, vacuous assertions, and test maintenance drag (`AE-16`).
  - Speed and flakiness drag: slow suites, sleep-based waits, and zero-edit red-to-green flakes causing skipped verification or retry loops.
- **Calculation method:**
  - **Deterministic Process:**
    1. Stratify tasks by `(project_bucket, AE-18 configured_gates)` and compute verification tier usage, freshness (`fresh` / `stale` / `pre_commit_only` / `ci_only` / `none`), `gate_bypass` rate, and suite duration (`P50`/`P95`) from `AE-04` + `AE-11`.
    2. Compute **offset tables**: for source-edit tasks with `edit_time_verify = none`, measure conditional rates of (a) caught at `pre_commit`/`CI` (`AE-04`/`AE-11`), (b) build/runtime failures (`AE-05`), and (c) `24h`/`7d` rework (`AE-10`/`AE-16`) vs. tasks with `fresh` edit-time verification inside the _same_ `project_bucket`.
    3. Compute flake rates (identical `arguments_hash` `fail -> pass` with `0` edits between runs) and post-failure test-edit events (`AE-04` × `AE-15` diff: skips added, assertions removed, mocks added).
    4. Run per-language AST metrics on test files (`AE-15`, `is_test_file = true`) to calculate test SLOC, in-test control flow, mock-to-assertion ratio, zero-assertion count, sleep/wait markers, and correlate against `AE-16` test maintenance drag and escaped `7d`/`30d` faults.
  - **Jev Action:**
    - Use existing `prompt_labels` v2 `proactive_gap` (`noul`) and `correction` / `correction_kind` (`AE-03`) to measure human follow-through nudges ("did you run tests?") per verification stratum.
    - _Optional new Jev action:_ `test_assertion_weakened` (`noul`) on flagged post-failure test diffs (`AE-04` × `AE-15`) where AST detects assertion/mock edits, to distinguish legitimate expectation updates from silent test weakening.
  - **LLM:**
    - Inspect sampled escaped-defect clusters (`AE-05`/`AE-11`/`AE-03` where verification was `none` or `passed`) per project bucket to judge whether an edit-time check would genuinely have caught the fault vs. being redundant with pre-commit/CI.
    - Recommend per-bucket verification tier investments and test-quality lint rules.
- **Additional inputs / prerequisites:** Backfill `prompt_labels` v2 (`proactive_gap`), refine `T2` vs. `T3` tagging in `AE-04`, and run local git+AST extraction (`AE-15`/`AE-18`) on selected on-disk repos.

### TH-02: Agent Instructions (Skills, `AGENTS.md`, and Global Rules)

- **Anchors used:** `AE-06`, `AE-18`, `AE-07`, `AE-08`, `AE-01`, `AE-03`, `AE-12`
- **Investigation questions:**
  - Which written rules or skill steps are repeatedly violated (or re-read at high token cost) and should become deterministic linters, hooks, or config limits?
  - Which instruction files, skills, or MCP schemas add heavy baseline or repeat token cost relative to actual usage and outcome lift?
  - When a skill/rule _was_ loaded, did downstream errors and corrections drop? Where do recurring corrections reveal missing, conflicting, or outdated instructions?
  - Which rules are forgotten immediately after compaction (`AE-07`)?
- **Calculation method:**
  - **Deterministic Process:**
    1. Inventory instruction/skill footprint per bucket from `AE-06` + `AE-18`: load counts (`skill_activated`, `codex.skill_invocation`, `explore_read` of `SKILL.md`/`AGENTS.md`/`CLAUDE.md`), file byte/token size, `additional_context_chars` / `system_message_chars`, repeat loads, and post-compaction re-reads (`AE-07`).
    2. Compute **token weight vs. utilization**: total injected/read tokens per skill/instruction file vs. active session share and cache-cliff co-occurrence (`AE-08`).
    3. Compute matched within-bucket before/after or loaded-vs-unloaded deltas on tool errors (`AE-01`), verification rates (`AE-04`), and hook blocks (`AE-12`).
    4. Measure post-compaction error and `ignored_instruction` spikes (`AE-07` × `AE-03` × `AE-12`).
  - **Jev Action:**
    - Use existing `prompt_labels` v2 `correction_kind = 'ignored_instruction'` and `'missed_context'` (`AE-03`) to isolate instruction-compliance failures.
    - _Optional new Jev action:_ `rule_mechanizable` (`choice`: `deterministic_lint_or_hook`, `config_limit`, `prose_guidance_only`) applied one bullet/rule at a time to `AGENTS.md` / `SKILL.md` rules that co-occur with violations.
  - **LLM:**
    - Cluster high-frequency `ignored_instruction` and `missed_context` slices alongside the loaded `SKILL.md` / `AGENTS.md` sections to draft concrete rule edits, consolidations, deletions of dead/bloated prose, or hook replacements.
- **Additional inputs / prerequisites:** Local file-size scan of `AGENTS.md` / `CLAUDE.md` / `SKILL.md` (`AE-18`) and `prompt_labels` v2 backfill (`correction_kind` resolution).

### TH-03: Tool Use (Built-in, CLI, and MCP)

- **Anchors used:** `AE-01`, `AE-08`, `AE-13`, `AE-03`, `AE-11`
- **Investigation questions:**
  - Which tools and MCP servers fail most often, with what normalized error signatures ("Groundhog Day" papercuts), and should each be fixed, wrapped, replaced, or excluded?
  - Where do tool errors trigger blind repeat loops, `<60s` error bursts, compound-shell failures (`segments`), or destructive edit workarounds?
  - Where do agents stitch together fragile multi-command shell pipelines or repeat manual sequences that should be promoted into a dedicated CLI/MCP tool?
  - Where does tool-surface bloat or oversized payload/output degrade cache or edit reliability?
- **Calculation method:**
  - **Deterministic Process:**
    1. Rank tools and MCP servers per bucket and globally by call volume, failure rate, P95 latency, `mcp_server_connection` failure rate, and top `failure_signature_hash` ("Groundhog Day" pareto table) from `AE-01`.
    2. Detect mechanical pathologies deterministically via SQL windows: repeat-target retries without intervening read, edit-mismatch -> full-overwrite workarounds, `<60s` error bursts (`>=3` errors), 2-step error cascades, `segments >= 3` failure lift, and `arguments_length` / `output_length` mismatch & cache-cliff curves (`AE-01` × `AE-08`).
    3. Mine recurring manual bash patterns (frequent n-grams of `(command_head, command_sub)` and `arguments_hash` clusters across `>=3` sessions) as deterministic **tool-promotion candidates**.
    4. Measure `lsp` vs. non-`lsp` edit-mismatch deltas and available-tool-count vs. cache hit rate (`AE-01` × `AE-08`).
  - **Jev Action:**
    - `None` required for primary failure, retry, or promotion-candidate discovery; optionally consume `AE-03` `correction` / `sentiment` to weight which tool failures actually hurt user experience.
  - **LLM:**
    - Review the top recurring error-signature clusters and top repeated bash command sequences per bucket to diagnose root cause (tool bug vs. schema ambiguity vs. missing CLI) and specify exact tool fixes, exclusions, or new wrapper tools.
- **Additional inputs / prerequisites:** Fix terminal subcommand parsing for compound `git` chains (`AE-01`/`AE-11`); optionally add `output_length` logging on CC/OMP hooks to close the Codex-only payload parity gap.

### TH-04: Model and Harness Performance

- **Anchors used:** `AE-09`, `AE-02`, `AE-07`, `AE-01`, `AE-03`, `AE-15`, `AE-16`, `AE-17`
- **Investigation questions:**
  - Which reasoning effort settings reduce failures/rework for which `task_type`s, and where does higher effort burn time/cost without quality gain?
  - How do 1st vs. 2nd/3rd+ compactions affect tool errors, re-read amnesia, instruction retention, and friction?
  - How do session size (turns, active duration `30m`/`60m`, peak context) and Turn-1 errors affect reliability?
  - Within each matched `project_bucket`, what is each model's average failure rate, patch-mismatch rate, and user-friction rate?
  - Across all projects, what recurring failure fingerprints characterize each model (e.g., malformed JSON, verbosity extremes, structural bloat, over-commenting)?
  - What are average and P95 TTFT, per-step latency, and throughput by `(harness, model, effort, service_tier)`?
  - Longitudinal drift ("silent nerfs"): do behavior, error rate, or latency shift over calendar time?
- **Calculation method:**
  - **Deterministic Process:**
    1. Filter strictly to root spans (`is_subagent = 0`, clean root `model`/`response_model`/`effort`) and stratify every metric by `(project_bucket, harness, model, reasoning_effort, task_type)` so repo mix never confounds model comparisons.
    2. Compute per-stratum reliability tables: API/provider failure rate (`AE-02`), tool failure & patch-mismatch rate (`AE-01`), `24h`/`7d` rework & structural complexity delta (`AE-10`/`AE-15`/`AE-16`), talk-to-action verbosity (`AE-03`), and TTFT / per-step duration P50/P95 (`AE-09`).
    3. Compute compaction-index curves (`0`, `1st`, `2nd`, `3rd+` from `AE-07`) and session-size / active-duration (`<30m`, `30–60m`, `>=60m`) hazard curves (`AE-09`).
    4. Run multivariate drift detection (`PCA Q + MEWMA` per `(harness, model, effort, service_tier)` daily vectors from `AE-09`) plus `probe_runs` canary trends (`AE-17`) once populated.
  - **Jev Action:**
    - Consume `prompt_labels` v2 `task_type`, `complexity`, `correction`, `correction_kind`, `rework_severity`, and `sentiment` (`AE-03`) for task-type stratification and semantic failure fingerprinting.
  - **LLM:**
    - Synthesize cross-project model failure fingerprints (e.g., comparing why Model A fails on `refactor` while Model B over-talks on `bugfix`), propose routing/effort defaults (noting where observational data requires randomized confirmation), and diagnose flagged drift windows.
- **Additional inputs / prerequisites:** Enforce root-only model attribution (`is_subagent = 0`) and backfill `prompt_labels` v2 (`task_type`, `complexity`, `rework_severity`); run periodic `probe_runs` (`AE-17`) for confounder-free drift tracking.

### TH-05: Context, Memory, and Prompt Caching

- **Anchors used:** `AE-08`, `AE-07`, `AE-01`, `AE-06`, `AE-09`
- **Investigation questions:**
  - What are baseline cache hit rates per harness/model, what deterministic triggers cause mid-session cache cliffs, and how much USD goes to unredeemed cache writes (especially `1h` TTL on short/automated runs)?
  - How often do agents re-read identical files ("amnesia"), how do orphan-read counts behave across harnesses, and when do fresh-session handoffs outperform continuing a bloated session?
- **Calculation method:**
  - **Deterministic Process:**
    1. From `AE-08`, compute cache hit ratio distributions, `5m` vs. `1h` write volume & break-even redemption math (net USD saved vs. write surcharge per surface/bucket), and unredeemed-write waste.
    2. Match every cache-cliff turn (`AE-08`) deterministically to preceding events within the same session: tool-list change (`AE-01`), skill/hook injection (`AE-06`), compaction (`AE-07`), context-bloating velocity `>=15k/step` (`AE-09`), or inter-turn idle gap exceeding TTL (`>5m` / `>60m`).
    3. Compute exact-args duplicate re-read rates (`arguments_hash` repeats in `AE-01`), post-compaction re-read bursts (`AE-07`), and harness-stratified orphan-read curves (`AE-01`).
  - **Jev Action:**
    - `None` required (100% deterministic metrics; optionally cross-tab against `AE-03` `correction` to verify quality impact of amnesia/cliffs).
  - **LLM:**
    - Interpret top cache-cliff trigger patterns and harness-divergent read-churn regimes to recommend concrete TTL policies, lazy tool/plugin loading, and compaction/handoff thresholds.
- **Additional inputs / prerequisites:** Optionally add `5m`/`1h` TTL tags to OMP OTel attributes and file `sha256` to read telemetry (to distinguish unchanged-file amnesia from legitimate post-edit re-reads).

### TH-06: Orchestration and Multi-Agent Topology

- **Anchors used:** `AE-09`, `AE-10`, `AE-01`, `AE-08`, `AE-14`
- **Investigation questions:**
  - How do single-agent, flat fan-out (by concurrency band), and nested recursion (`depth >= 3` or `task -> task` self-loops) compare on failure rate, file collisions, wall-clock time, and trace-level USD?
  - Are subagents routed to appropriate models, efforts, and service tiers, and do they stay within assigned file/tool boundaries?
- **Calculation method:**
  - **Deterministic Process:**
    1. Reconstruct every session's delegation DAG from `AE-09` (`spans.trace_id`, `parent_span_id`, `invoke_agent *`, `handoff *`, `subagent_start`, `codex.agent_communication`) to compute `max_depth`, `max_concurrent_children`, `has_self_loop`, and per-worker `(role, model, effort, service_tier, usd)`.
    2. Compute overlapping file-write collisions across sibling subagents (`AE-10`) and compare failure rates (`AE-01`/`AE-14`), trace-level USD (`AE-09`), and cache efficiency (`AE-08`) across topology strata within each `project_bucket`.
  - **Jev Action:**
    - `None` required (optionally cross-tab outcomes against `AE-03` `correction` / `rework_severity`).
  - **LLM:**
    - Review failing fan-out and deep-delegation traces to recommend structural orchestration limits, worker-role routing rules, and workspace isolation patterns.
- **Additional inputs / prerequisites:** Full `trace_id` USD rollup (`AE-09`) so parent tasks reflect descendant spend accurately.

### TH-07: User Friction, Review Pacing, and Handoff

- **Anchors used:** `AE-03`, `AE-14`, `AE-09`, `AE-11`, `AE-13`
- **Investigation questions:**
  - What drives explicit interrupts, permission denials, silent walk-aways, and user corrections per project bucket and task stage—separating friction targeting the **agent** vs. **environment/tooling/other**?
  - How do opening prompt specificity, mid-turn steering vs. correction, and human review latency relate to rework within each bucket?
  - How do operator fatigue (time of day, bout duration), parallel root sessions (`±5m`), and cross-session contagion affect friction—and how effectively do fresh-session "do-over" resets recover?
- **Calculation method:**
  - **Deterministic Process:**
    1. Compute within-bucket rates of deterministic friction anchors from `AE-03` + `AE-14`: interrupts, `user_rejected_tool`, `ended_on_failed_tool`, `abandoned_red_verify`, mid-turn steering, human reply latency bands, prompt length bands, root-only parallel concurrency (`±5m`), work-bout duration, and time-since-prior-hard-fail contagion windows.
    2. Pair `<60m` session-reboot "do-over" sessions (overlapping `project_bucket` + `targets`) and measure deterministic recovery deltas (Session A vs. Session B failure/interrupt rates).
  - **Jev Action:**
    - Consume `prompt_labels` v2 `correction`, `correction_kind`, `sentiment`, `handoff_intent`, `prompt_specificity`, `rework_severity` (`AE-03`).
    - _New Jev action:_ `friction_target` (`choice`: `assistant`, `environment_or_tooling`, `external_or_user`, `none`) on negative-sentiment/correction prompts so env/tooling frustration is never blamed on the agent.
  - **LLM:**
    - Summarize dominant root causes of agent-targeted friction by project bucket and workflow stage (planning vs. editing vs. verifying vs. landing) and suggest concrete UX, handoff, or prompt-template improvements.
- **Additional inputs / prerequisites:** Backfill `prompt_labels` v2 (`handoff_intent`, `prompt_specificity`, `rework_severity`), add `friction_target` Jev question, and cross-check CC terminal interrupts via `hook_events.tool_failure.interrupted`.

### TH-08: Codebase Quality and Structural Evolution

- **Anchors used:** `AE-15`, `AE-16`, `AE-10`, `AE-18`, `AE-05`, `AE-11`, `AE-01`, `AE-03`
- **Investigation questions:**
  - For newly created classes, functions, and features (per language and project tier), what initial v1 size, complexity, coupling, and shortcut profiles predict ongoing faults (`24h`/`7d`/`30d` rework, build/runtime errors, failing tests, user corrections, fixup commits)?
  - When agents edit existing code, do they monotonically ratchet complexity up or decompose cleanly—and how does drift vary by model, effort, session length, and compaction?
  - How do faults from inherited legacy complexity separate from faults caused by agent-introduced complexity, duplication, or uncoupled multi-directory scatter?
  - Do type escapes, swallowed exceptions, lint suppressions, or boilerplate comments predict later runtime/app failures?
  - How do forgotten co-change siblings (`AE-10`) and missing paired tests on new features (`AE-15`) affect `7d`/`30d` fault and rework rates?
  - At what per-language file SLOC, symbol SLOC, and cognitive complexity thresholds do edit mismatches, rework, and ongoing faults actually inflect?
- **Calculation method:**
  - **Deterministic Process:**
    1. Run per-language AST + git snapshot extractor (`AE-15`) across selected on-disk git buckets (`factory-x-loops`, `raidar`, `scout`, `game-system`, `agent-introspection`, `financial-planner`, `enaible-analyzers`, `oh-my-pi-config`, `skills`, `agent-rails`, `slop-code-bench`).
    2. Split every change into `created` (initial v1 baseline) vs. `modified` (before, after, delta, stratified by pre-edit legacy complexity band).
    3. Join forward via `AE-16` (`24h`/`7d`/`30d`) to compute fault hazard, rework churn, monotonic complexity-ratcheting frequency, co-change sibling catch-up rates (`AE-10`), paired-test survival deltas, and empirical per-language inflection curves (`SLOC` / cognitive complexity vs. mismatch & fault rate).
    4. Stratify all structural quality deltas by `(language, project_bucket, model, reasoning_effort, post_compaction)` and comment subtypes (`suppression_bypass`, `todo_fixme_hack`, `doc_or_explanatory`).
  - **Jev Action:**
    - `None` required for size, complexity, coupling, duplication, type-escape, or longitudinal fault linkage.
    - _Optional new Jev action:_ `comment_value` (`choice`: `necessary_why_or_contract`, `redundant_narration`, `stale_or_misleading`, `suppression_with_justification`, `unjustified_suppression`) on a stratified sample of added comment lines (`AE-10`) to evaluate comment hygiene systematically.
  - **LLM:**
    - Inspect top high-fault newly created symbols, worst complexity-ratcheting trajectories, and language inflection curves to diagnose _why_ specific models/workflows produce brittle designs and recommend per-language complexity gates, refactor triggers, or architectural boundary checks.
- **Additional inputs / prerequisites:** Build and run the Stage 1 per-language AST + git extractor (`AE-15`/`AE-16`) on selected on-disk git buckets (Python, TS/JS, Go first).

### TH-09: Cost and Billing Economics

- **Anchors used:** `AE-09`, `AE-08`, `AE-14`, `AE-17`, `AE-04`
- **Investigation questions:**
  - Where does full trace-level (root + subagent) USD spend concentrate per project bucket, and how much burns on dead-end/errored loops?
  - Where do priority/rush billing tiers (`2.5×`) or extended `1h` cache TTLs pay off vs. wasting budget on background, automated, or short-lived runs?
  - How do effective cost per clean completion and cost per verified code change compare across models, harnesses, and efforts within matched buckets?
- **Calculation method:**
  - **Deterministic Process:**
    1. Compute full trace-level USD per `project_bucket` (`AE-09`: summing root + descendant subagent spans/logs by `trace_id`), Lorenz/Gini concentration, and dead-end/errored spend share (`AE-14`).
    2. Compute counterfactual billing tables from `AE-08` + `AE-09`: `priority` surcharge on background/automated vs. interactive critical-path calls, `1h` vs. `5m` cache TTL net ROI per surface, and sidecar LLM judge spend (`AE-17`).
    3. Compute matched within-bucket `$/clean_interactive_task` and `$/verified_source_edit` (`AE-04` × `AE-09` × `AE-14`) across `(harness, model, effort)`.
  - **Jev Action:**
    - `None` (purely deterministic accounting; optionally cross-check clean denominator with `AE-03` `correction = 0`).
  - **LLM:**
    - Review spend-concentration outliers ("whale" traces) and counterfactual billing tables to recommend guarded cost controls (explicitly pairing every savings lever with latency/quality guardrails).
- **Additional inputs / prerequisites:** Trace-level USD rollup (`AE-09`) covering all descendant spans outside root task windows.

### TH-10: Guardrails and Governance Effectiveness

- **Anchors used:** `AE-12`, `AE-11`, `AE-01`, `AE-03`, `AE-17`, `AE-18`
- **Investigation questions:**
  - Which deterministic hooks and pre-commit gates catch genuine defects vs. causing false positives, `--no-verify` bypasses, override fatigue, or latency/cancel cliffs?
  - How effectively do lightweight self-checks (`post_edit_vcs_diff`, repeat-edit file refresh) reduce `wrong_scope` and edit mismatches?
- **Calculation method:**
  - **Deterministic Process:**
    1. From `AE-12` + `AE-11`, compute per-hook invocation volume, P50/P95 latency, timeout/cancel rate (`num_cancelled`), block/deny rate (`num_blocking`, `policy_blocked`), `--no-verify` bypass rate (`gate_bypass`), and post-block clean-recovery vs. loop rate.
    2. Compare `post_edit_vcs_diff = 1` vs. `0` turns (`AE-11`) on subsequent rework (`AE-10`) and `wrong_scope` (`AE-03`) within each bucket.
    3. Measure before/after deltas around `AE-18` gate-onboarding timestamps (e.g., when a repo added `.pre-commit-config.yaml` or `checks/run.sh`).
  - **Jev Action:**
    - Consume `AE-03` `correction_kind = 'wrong_scope'` and `sentiment` (paired with `friction_target`) to detect guardrail override fatigue.
  - **LLM:**
    - Inspect high-block, high-bypass, and high-latency hooks alongside sample recovery traces to decide which hooks to tighten, speed up, convert to advisory, or retire.
- **Additional inputs / prerequisites:** Point-in-time repo gate timeline (`AE-18`); optional metadata-only join to local `agent-rails` rule-ID logs for per-rule precision.

### TH-11: Environment, Sandbox, and Workspace Health

- **Anchors used:** `AE-13`, `AE-05`, `AE-01`, `AE-03`, `AE-17`
- **Investigation questions:**
  - Which sandbox/permission blocks, missing local dependencies, broken worktrees, stale lockfiles, or flaky local services recur per project bucket and host?
  - How much apparent "agent failure" in a bucket is actually caused by environment/workspace defects rather than model or harness behavior?
- **Calculation method:**
  - **Deterministic Process:**
    1. Group `AE-13` and `AE-05` failures by `(project_bucket, host_name, normalized failure_signature_hash)` to rank recurring local infra/sandbox blockers and quantify their share of total tool failures and lost wall time per bucket.
    2. Measure cascade rates (`env_missing` / `edit_mismatch` -> `permission_sandbox`, `AE-01`).
  - **Jev Action:**
    - Use `friction_target = 'environment_or_tooling'` (`TH-07` / `AE-03`) to quantify how much user frustration stems from environment issues rather than the agent.
  - **LLM:**
    - Group top per-bucket and per-host environment papercuts into concrete bootstrap/doctor/sandbox remediation tickets.
- **Additional inputs / prerequisites:** Deterministic regex re-classification of `AE-13` over `failure_signature` (replacing noisy legacy `env_missing`) and `host.name` OTel propagation (`AE-17`).

### TH-12: Telemetry Quality, Sidecar Judges, and Measurement Trust

- **Anchors used:** `AE-17`, `AE-09`, `AE-03`, `AE-12`
- **Investigation questions:**
  - Where do cross-host, cross-harness, or cross-store parity gaps (missing `host.name`, hook-only sessions, output truncation, unattributed subagent spend, subagent model bleed) distort metrics?
  - Are semantic Jev labels versioned, calibrated, and free of unlogged rubric breaks?
  - What is the latency, USD cost, and actual intervention/fire rate of internal sidecar/background LLM judges—and which zero-yield judges should be retired?
- **Calculation method:**
  - **Deterministic Process:**
    1. Run automated parity audit queries over `AE-17`: `host.name` fill rate per harness/table, hook-events vs. OTel session anti-join, `output_length` truncation/null rates, root vs. trace USD coverage ratio (`AE-09`), and `prompt_labels` version/outage/head-disagreement checks (`AE-03`).
    2. Aggregate every sidecar LLM judge span/log (`Advisor:*`, `judgment *`, `codex.guardian_probe_comparison`) for total calls, total wall hours, total USD, and non-noop fire/advice rate.
  - **Jev Action:**
    - `None` (meta-auditing Jev itself via deterministic disagreement/version checks and offline blinded human evals over `src/agent_introspection/classify.py`).
  - **LLM:**
    - Prioritize P0/P1 telemetry pipeline fixes, schema repairs, and sidecar-judge retirements so downstream studies start from trustworthy data.
- **Additional inputs / prerequisites:** Run `agent-introspection probe run` to populate `introspection.probe_runs` for confounder-free longitudinal baselines.

### TH-13: Session Safety and Data Exposure

- **Anchors used:** `AE-20`, `AE-01`, `AE-03`, `AE-06`, `AE-09`, `AE-12`
- **Investigation questions:**
  - Where are credentials/secrets or PII (emails) entering live agent sessions (prompts, tool arguments, tool output, error text, or OTel attributes) prior to sanitization?
  - Which projects, harnesses, models, tools/commands, task types, or instruction/skill regimes correlate with secret/PII exposures?
  - Where are tool refusals, policy blocks (`guard.policy_blocked`), user/config/reviewer rejections (`guard.rejections`), sandbox denials (`guard.sandbox`), sensitive file touches (`.env`, SSH keys, certs, credentials), or unsafe command shapes concentrating?
  - Are exposures and blocks worsening, persistent, or episodic spikes—and which workflow, hook, or instruction guardrails would prevent recurrence?
- **Calculation method:**
  - **Deterministic Process:**
    1. Aggregate metadata-only exposure tags stamped at the OTel (`select_logs.sql`) and hook (`hooks.py`) sanitization boundaries (`x.exposure_kinds`, `x.exposure_surface`)—strictly separating **credentials/secrets** from **email/PII** and excluding routine `home_path` rewrites from security counts.
    2. Combine with tool-call safety events already in ClickHouse facts: `guard.rejections`, `guard.policy_blocked`, `guard.sandbox`, sensitive file `targets` (`.env*`, `~/.ssh/*`, `*.pem`, `*.key`, `*secret*`, `*credentials*`, `.aws/`, `.npmrc`, `.netrc`), and unsafe command shapes (`env`/`printenv`, `curl|sh`, `chmod 777`).
    3. Join on `(harness, session_id)` / `trace_id` to `task_diagnostics_snapshot`, `tool_calls_snapshot`, `prompt_labels`, and skill/instruction loads to stratify exposure and refusal rates by `(project_bucket, harness, model, tool/command_head, task_type, correction/ignored_instruction, active skills)` with `AE-19` trend states.
  - **Jev Action:**
    - Consume existing `prompt_labels` v2 `task_type`, `correction`, and `correction_kind = 'ignored_instruction'` (`AE-03`) to identify whether exposures cluster in specific task types or instruction-violation sessions.
  - **LLM:**
    - Review metadata-only exposure/refusal pockets by project, tool, and task type (never raw secret values) to recommend concrete pre-tool hooks, `.gitignore`/env-handling workflows, or `AGENTS.md` guardrails.
- **Additional inputs / prerequisites:** Metadata-only `x.exposure_kinds` / `x.exposure_surface` tagging in `select_logs.sql` and `hooks.py` (using shared `redact.py` definitions) plus one-time backfill over the live SigNoz retention window.

---

## Stage 3: Open Exploratory Discovery Mining (Final Pass)

Run only **after** `TH-01` through `TH-13` have been systematically investigated per selected project bucket.

- **Tier 1 (Deterministic Process):** Unconstrained outlier/anomaly detection, sequence/transition mining, clustering, and cross-bucket comparative scans over the cleaned Stage 1 anchor store (`AE-01`–`AE-20`), including recency-weighted scans for newly emerging patterns.
- **Tier 2 (Jev Action):** Optional targeted Jev classifiers designed to test whether an emerging anomaly reflects a consistent semantic pattern before escalating.
- **Tier 3 (LLM):** Interpret surprising clusters or residuals to produce:
  1. Additional **supporting or disconfirming evidence** for conclusions reached in `TH-01`–`TH-13`.
  2. **Candidate new anchor events (`AE-21+`)** or **candidate new analysis themes (`TH-14+`)** to promote into the structured framework.

---

## Theme-to-Anchor and Execution-Tier Matrix

_(Note: `AE-19` Longitudinal Trends & Regime-Change Markers applies universally as a supporting anchor across all 13 themes to separate resolved historical issues from persistent or worsening active gaps.)_

| Theme                           | Primary Anchors                            | Supporting Anchors                          | Deterministic                                        | Jev Action                                                                                 | LLM Role                                            |
| ------------------------------- | ------------------------------------------ | ------------------------------------------- | ---------------------------------------------------- | ------------------------------------------------------------------------------------------ | --------------------------------------------------- |
| `TH-01` Verification            | `AE-04`, `AE-15` (tests), `AE-16`, `AE-18` | `AE-03`, `AE-05`, `AE-11`                   | Tier mix, offset tables, flakes, test AST            | `proactive_gap`, `correction` (+ opt. `test_assertion_weakened`)                           | Escaped-defect diagnosis & tier recommendations     |
| `TH-02` Agent Instructions      | `AE-06`, `AE-07`, `AE-18`                  | `AE-01`, `AE-03`, `AE-08`, `AE-12`          | Load weight, utilization, post-compact drift         | `ignored_instruction`, `missed_context` (+ opt. `rule_mechanizable`)                       | Rule editing, pruning, & hook replacement           |
| `TH-03` Tool Use                | `AE-01`                                    | `AE-03`, `AE-08`, `AE-11`, `AE-13`          | Error pareto, retries, bursts, bash n-grams          | None (optional `AE-03` weight)                                                             | Root-cause fix/exclude/promote proposals            |
| `TH-04` Model & Harness         | `AE-09`, `AE-02`, `AE-07`                  | `AE-01`, `AE-03`, `AE-15`, `AE-16`, `AE-17` | Within-bucket reliability, latency, drift charts     | `task_type`, `complexity`, `correction`, `rework_severity`                                 | Cross-project fingerprints & routing guidance       |
| `TH-05` Context & Caching       | `AE-08`, `AE-07`                           | `AE-01`, `AE-06`, `AE-09`                   | Cache hit/TTL ROI, cliff triggers, re-read counts    | None                                                                                       | TTL, lazy-loading, & handoff policy design          |
| `TH-06` Orchestration           | `AE-09`, `AE-10`                           | `AE-01`, `AE-08`, `AE-14`                   | Delegation DAGs, collisions, trace USD               | None                                                                                       | Topology bounds & worker routing rules              |
| `TH-07` User Friction & Handoff | `AE-03`, `AE-14`                           | `AE-09`, `AE-11`, `AE-13`                   | Interrupts, walk-aways, concurrency, do-overs        | `correction`, `sentiment`, `handoff_intent`, `prompt_specificity`, + new `friction_target` | Root-cause synthesis & workflow/UX fixes            |
| `TH-08` Codebase Quality        | `AE-15`, `AE-16`, `AE-10`, `AE-18`         | `AE-01`, `AE-03`, `AE-05`, `AE-11`          | Per-lang AST v1/delta, ratcheting, fault joins       | None (+ opt. `comment_value`)                                                              | Structural anti-pattern diagnosis & language bounds |
| `TH-09` Cost & Billing          | `AE-09`, `AE-08`                           | `AE-04`, `AE-14`, `AE-17`                   | Trace USD, Gini, tier/TTL counterfactuals            | None                                                                                       | Whale-trace review & guarded cost levers            |
| `TH-10` Guardrails & Gov        | `AE-12`, `AE-11`, `AE-18`                  | `AE-01`, `AE-03`, `AE-17`                   | Hook latency/cancel/block/bypass, diff checks        | `wrong_scope`, `sentiment`                                                                 | Hook tuning, tightening, or retirement              |
| `TH-11` Env & Workspace         | `AE-13`, `AE-05`                           | `AE-01`, `AE-03`, `AE-17`                   | Host/bucket error pareto & sandbox cascades          | `friction_target = environment_or_tooling`                                                 | Bootstrap, sandbox, & doctor remediation            |
| `TH-12` Telemetry Trust         | `AE-17`                                    | `AE-03`, `AE-09`, `AE-12`                   | Parity checks, labeler health, sidecar judge ROI     | None (audited deterministically)                                                           | Pipeline repair & judge retirement priorities       |
| `TH-13` Session Safety          | `AE-20`                                    | `AE-01`, `AE-03`, `AE-06`, `AE-09`, `AE-12` | Exposure tags, refusals, blocks, sensitive file hits | `task_type`, `correction`, `ignored_instruction`                                           | Workflow, hook, & instruction leak-prevention fixes |
