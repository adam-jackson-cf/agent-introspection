# Architecture and Implementation Plan (Facts v2, Diagnosis v2, and Study #2)

This document locks in the architecture, design decisions, phased implementation workstreams, and acceptance criteria connecting:

- [Anchor Events (`AE-01`–`AE-19`)](./anchor-events.md)
- [Analysis Themes (`TH-01`–`TH-12`)](./analysis-themes.md)
- [Project Buckets (Stage 0 Live Inventory)](./project-buckets.md)

## 1. Overriding Goal and Intent

Build **trusted, predictable engineering processes that increase agent autonomy while protecting long-term codebase health** across target repositories—without re-introducing complex install-time instrumentation.

Everything in this plan obeys four core engineering principles established during the methodology redesign:

1. **Project-bucket and baseline first (Stage 0):** Never pool throwaway prototypes, planning docs, synthetic eval sandboxes, or automated bots with heavily gated software repositories. Evaluate every signal against the target repository's **point-in-time** configured gates (`AE-18`).
2. **Neutral deterministic anchors before thematic framing (Stage 1 → Stage 2 → Stage 3):** Capture factual events neutrally (`AE-01`–`AE-19`), explore known themes (`TH-01`–`TH-12`) strictly stratified by bucket, and run open exploratory discovery mining only as the final pass.
3. **Trajectory before action (`AE-19` Trend Gate):** Never act on 3-month aggregates alone. Separate `improving_resolved` issues (identify _why_ they improved—model, practice, or verifier—and replicate the lever where needed) from `persistent_flat` and `worsening_emerging` active gaps.
4. **Execution hierarchy (`Deterministic > Statistical ML / Local NLP > Jev > LLM`):** Prefer deterministic SQL/Python/AST/git extraction first, fast/auditable statistical ML and local NLP second, versioned single-unit Jev primitives ([`jev-v2-rubric.md`](./jev-v2-rubric.md)) third, and full LLMs strictly for cross-anchor synthesis and root-cause recommendations.

---

## 2. Provenance: Study 1 Reference Points and Held Worktrees

This plan directly addresses methodological gaps surfaced by **Study 1** (`2026-08-31`–`2026-12-04`, 53 analytical streams) while preserving its verified artifacts and held implementation branches for re-evaluation under Study #2.

### Study 1 Artifacts (Reference Baseline)

- White paper, evidence pack, and glossary (brain archive):
  - `empirical_agentic_engineering_white_paper.md` / `.html`
  - `empirical_agentic_engineering_evidence.html`
  - `empirical_agentic_engineering_glossary.html`
- Pre-rollout evaluation suite (`N >= 30` zero-mock trials): `pre_rollout_eval_report.html`, `pre_rollout_eval_proofs.html`, `eval_suite/eval_results.json`.
- **Key lessons carried forward:**
  - _Why we redesigned:_ Study 1 pooled repositories before bucketing and framed findings as faults before establishing neutral anchors, project-tier baselines, temporal trends, and per-language codebase/test AST quality.
  - _Why single-turn predictive ML failed in Study 1:_ Removing future-label leaks (`558` rows), batch evals, and `steered=1` dropped single-turn tabular ML from `0.74–0.83` to `0.46–0.58` forward test AUC (`P9` Wald SPRT `0.773 -> 0.580`; Mondrian abstained on `83–100%` of real-code tasks). Root causes were missing code-level features, mixed project pools, noisy v1 prompt labels (`58.4%` missing `correction_kind`, Oct 13 `-86.8%` rubric shift, `~50%` frustration targeting `'other'`), and small forward positive counts (`12–22`). By contrast, strictly bounded macro budget forecasting (`A1+A2` Money-Trap `0.747–0.791` test AUC) and multivariate `PCA Q + MEWMA` drift detection (`0–10%` FAR, `-1d` to `-3d` lead time) survived audit cleanly.

### Current Branch and Worktree Disposition

| Repository / Path                                                                  | Branch / Commit                                                                                                                       | Current State         | Disposition                                                                                                               |
| ---------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- | --------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| `xSolutions365/skills` (`main`)                                                    | `334abc3` (`design-web-ui` white-paper pack, scientific style, global nav/heading rules)                                              | **Merged and pushed** | Done.                                                                                                                     |
| `/Users/adamjackson/Projects/work/skills`                                          | `feat/empirical-verification-laws` (`7754a8f`, ahead 3 of origin)                                                                     | **Held (unmerged)**   | Re-evaluate in **W4** after Study #2 checks bucket-stratified verification offset and trend states.                       |
| `/Users/adamjackson/Projects/tools/agent-rails-worktrees/empirical-workflow-rails` | `empirical-workflow-rails`                                                                                                            | **Held (unmerged)**   | Re-evaluate in **W4** after Study #2 confirms which edit-time/stop hooks add net value over existing pre-commit/CI gates. |
| `/Users/adamjackson/Projects/work/agent-introspection`                             | `main` (after merging `feat/diagnostic-facts-cli`: `docs/analysis/*`, retired skills & `docs/todo/` removed; `HANDOFF.md` gitignored) | **Active workspace**  | Ready for **W1** and **W2** in a fresh session via [`HANDOFF.md`](../../HANDOFF.md).                                      |

---

## 3. Target System Architecture: Facts v2 vs. Diagnosis v2

Both layers live inside `agent-introspection` with a strict module boundary enforced by [`checks/architecture.py`](../../checks/architecture.py): `facts` never imports local git/AST/external bridge modules, while `diagnose` consumes `facts` and enriches it with external sources.

```text
[Harnesses & OTel] -> [ClickHouse: introspection.*] -> [Facts v2 + Jev v2 + daily_anchor_rollups]
                                                               |                       |
                                                               v                       v
                                                    [Dashboard v2 (Always-On)]   [Diagnosis v2 CLI (On-Demand)]
                                                    - Zero local-repo deps       - Consumes Facts v2
                                                    - Read-time project_bucket   - Stage 0 local repo scoping
                                                    - 14d vs prior 42d trends    - External: git + AST (AE-15/16/18)
                                                    - Top nav: 4 stages          - External: agent-rails/JSONL/gh
                                                    - Left nav: themes           - Trend + changepoint gate (AE-19)
                                                                                 - Shadow ML/NLP & Theme packets
```

### Layer 1: Facts v2 + Dashboard (Continuous Always-On Cockpit)

- **Scope:** Strictly ClickHouse telemetry + Jev `prompt_labels` (`AE-01`–`AE-09`, `AE-11`–`AE-14`, `AE-17`, and the telemetry half of `AE-19`). Zero local git checkout dependencies and zero harness-install changes.
- **Zero-install project attribution:** Read-time deterministic path normalization (`workdir`, `targets`, `x.workdir`, `hook_events.workdir`, plus Codex `spans.trace_id` joining `thread.id` to `cwd`) into canonical `project_bucket` + `bucket_class` (`code_repo`, `config_tooling`, `docs_planning`, `eval_sandbox`, `automated_bot`, `system_memory`, `personal_chat`, `scratch_tmp`), with optional user-defined overrides in config (`projects.toml`). Proven live lift: `51.8% -> 82.4%` overall, `99.3%–100.0%` on Codex, and `100.0%` on all source-edit and verification tasks.
- **Interval and rollup architecture:**
  - Keep existing `*_recent` (`8d`, `20m` refresh) and `*_history` (`90d`, daily refresh) for raw row-level drilldowns (`L3` session view, tool-call inspection).
  - Add **`daily_anchor_rollups`** (`AggregatingMergeTree` / daily rollup keyed by `(date, project_bucket, bucket_class, harness, model, effort)`, hourly refresh for today + daily backfill, **`365d+` retention**, `<5 MB`, sub-50ms queries) to remove the `90d` longitudinal cliff and power instant trend baselines.
  - Time modes aligned to Jobs-to-be-Done:
    1. _Operational triage:_ `24h` / `7d` (`*_recent`).
    2. _Theme trend & action check (default):_ **`14d vs. prior 42d`** (or `30d vs. prior 60d`) from `daily_anchor_rollups`, with explicit minimum-sample gates (`<20` tasks or `<14` active days -> `insufficient_history`).
    3. _Longitudinal audit:_ `90d` / `180d` / `All time` (`daily_anchor_rollups`).

### Layer 2: Diagnosis v2 Capability (`agent-introspection diagnose` — On-Demand Deep Engine)

- **Scope:** Consumes Facts v2 views/CLI and combines them with **external sources** that Facts cannot and should not require at install time:
  1. **Local git repositories on disk (`AE-10`, `AE-15`, `AE-16`, `AE-18`):** point-in-time repo baseline gates (`git ls-tree`), per-language AST symbol/feature/test structural snapshots (Python, TypeScript/JS, Go), code comment subtypes, historical co-change siblings, revert/fixup commits, and `24h`/`7d`/`30d` longitudinal fault-linkage.
  2. **Optional metadata-only external bridges (zero raw text persisted):** local `agent-rails` rule-ID logs (`AE-12`), local CC/OMP session JSONLs for CC `output_length` (`AE-01`) / CC terminal interrupts (`AE-03`) / uncommitted edit churn (`AE-10`), and optional read-only `gh api` PR review/CI check history (`AE-11`).
  3. **Combined `AE-19` changepoint attribution:** aligns telemetry rate shifts with both model/harness transitions and git commits that added/changed verifiers, linters, pre-commit hooks, or `AGENTS.md`.
  4. **Statistical ML / Local NLP + Jev + LLM handoff:** runs deterministic extractions, local NLP clustering, and targeted Jev checks, emitting compact per-bucket JSON evidence packets for Stage 2 thematic synthesis and Stage 3 open discovery.

### 3.1 Product Boundary and Repo-Local Skills Rationalization

**Product boundary:** `agent-introspection` **observes, diagnoses, and lays out evidence-backed recommendations for external repos/agents to act on**—it does **not** apply or orchestrate code/workflow fixes itself.

Accordingly, 4 overlapping/obsolete skills have been retired (with non-obvious facts-store safety invariants folded directly into `AGENTS.md`), leaving 3 clean, non-overlapping skills in `.agents/skills/`:

| Skill                       | Status                    | Rationale                                                                                                                                                                                                                                      |
| --------------------------- | ------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `introspection-onboarding`  | **Kept**                  | Core install, SigNoz detection, harness/hook setup, unknown producer onboarding, multi-machine setup, and `doctor`.                                                                                                                            |
| `introspection-health`      | **Kept** _(update in W1)_ | Core pipeline preflight (`doctor`, freshness, parity, sanitization, Jev labeler health); update to cover `daily_anchor_rollups` once W1 lands.                                                                                                 |
| `test-guidance`             | **Kept**                  | Repo development contract for deterministic T1/T2 tests and `checks/run.sh`.                                                                                                                                                                   |
| `introspection-signals`     | **Retired**               | 90% enforced directly by code/tests (`signal_support.toml`, `tests/test_profiles.py`, `checks/render_harnesses.py`); the remaining 2 non-obvious invariants (never drop historical tables; run `render_harnesses.py`) now live in `AGENTS.md`. |
| `introspection-study`       | **Retired**               | Replaced directly by **Diagnosis v2 (`W3`)** and `docs/analysis/*`.                                                                                                                                                                            |
| `introspection-improvement` | **Retired**               | Old proposal/apply fix loop; conflicts with the diagnose-and-handoff-only boundary.                                                                                                                                                            |
| `introspection-analysis`    | **Retired**               | Thin JSON reader over legacy dashboard views routing into retired `introspection-improvement`.                                                                                                                                                 |

---

## 4. Phased Implementation Plan

### W1: Facts v2 Core Schema, Read-Time Project Buckets, and `daily_anchor_rollups`

- **Intent:** Fix the highest-impact telemetry blind spots and attribution leaks directly in ClickHouse views without touching harness installation, giving both the Dashboard and Diagnosis v2 a clean, bucketed, trend-capable foundation.
- **Scope and exact targets:**
  - `src/agent_introspection/facts_sql/command_shape.sql` & `src/agent_introspection/command_shape.py`:
    - Parse terminal mutating subcommand for compound shell chains (`git add && git commit` -> `commit`, eliminating the `81%` commit-failure masking).
    - Refine `verification_kinds` to separate `T2` (`integration`/`component`) from `T3` (`e2e`/`playwright`) where command flags distinguish them.
  - `src/agent_introspection/facts_sql/003_views.sql` & `005_diagnostics.sql`:
    - Implement read-time canonical `project_bucket` and `bucket_class` normalization across `tool_calls`, `task_outcomes`, and `task_diagnostics`—including the Codex `spans.trace_id` joining `thread.id` to `cwd` bridge and shared `trace_id` subagent inheritance.
    - Fix `cost_usd` to roll up full `trace_id` descendant spend (closing the `~67%` missing subagent spend gap) and restrict root `model`/`response_model`/`effort` attribution to `is_subagent = 0`.
    - Upgrade `error_category` regexes over `failure_signature` to drain the `8,368` `other_error` bucket into clean build/runtime (`AE-05`), env/sandbox (`AE-13`), and tool/schema (`AE-01`) subtypes.
    - Surface missing deterministic anchors cleanly in views: `ended_on_failed_tool`, **failure recovery cost** (tokens and wall time between a failure and the next successful call in the same task, preventing harmless self-recovering exploration misses from outranking task-derailing failures), zero-edit red-to-green verification flakes, `post_edit_vcs_diff`, exact-args duplicate re-reads (`arguments_hash`), `<60s` error bursts, `ABAB` edit ping-pong, inferred OMP/Codex compaction drops (`usage_events` step-downs), `5m` vs. `1h` cache TTL columns (CC), `service_tier`, and sidecar LLM judge ROI (`Advisor:*`, `judgment *`, `codex.guardian_probe_comparison`).
    - Retire legacy circular `archetype` and `quick_follow_up`-distorted `clean_completion` from primary diagnostics in favor of orthogonal `behavioral_regime`, `outcome_state`, `is_structural_clean`, and `is_clean_interactive`.
  - `src/agent_introspection/facts.py` & `001_tables.sql` / `006_rollups.sql`:
    - Add `daily_anchor_rollups` materialized/refreshed table (`365d+` retention) keyed by `(date, project_bucket, bucket_class, harness, model, effort)` with built-in `AE-19` trend-state calculation (`improving_resolved`, `improving_partial`, `persistent_flat`, `worsening_emerging`, `episodic_spike`, `insufficient_history`), supporting both calendar windows (`14d vs. prior 42d`) and **active-day windows** (last `N` active days with `tasks > 0` so quiet days/weekends never produce empty comparison periods).
  - `src/agent_introspection/facts_sql/signal_support.toml`:
    - Register new Facts v2 signals with full harness-parity declarations and explicitly exclude known noise (`guardian_probe`, `feedback_survey`).
- **Acceptance criteria:**
  1. Zero changes required to harness installation scripts or hooks (`doctor` passes unchanged).
  2. Live ClickHouse verification confirms `project_bucket` attribution `>= 82%` overall, `>= 99%` on Codex, and `100%` on source-edit and verification tasks.
  3. Full `trace_id` USD rollup reconciles within `< 1%` of raw span/log logged spend; zero subagent model bleed on root tasks.
  4. `daily_anchor_rollups` covers the full historical range (`>= 95` days today, retaining `365d+`) and answers `14d vs. prior 42d` queries in `< 100 ms` within existing `1.5 GiB` ClickHouse refresh memory bounds.
  5. `bash checks/run.sh static`, `t1`, and `t2` pass cleanly (`0` failures), including `facts verify` parity checks.

### W2: Jev v2 Backfill, `friction_target`, and Local NLP Pre-Triage

- **Intent:** Eliminate the #1 data-quality distortion (`prompt_labels` v1 rubric break, `58.4%` missing `correction_kind`, and missing agent-vs-environment blame attribution) and establish fast local NLP clustering/triage ahead of Jev where appropriate.
- **Scope and exact targets:**
  - `src/agent_introspection/classify.py` & [`docs/analysis/jev-v2-rubric.md`](./jev-v2-rubric.md):
    - Add `friction_target` (`choice`: `assistant`, `environment_or_tooling`, `external_or_user`, `none`) passing all Q1–Q20 rubric unit tests in `tests/facts/test_classify.py`, bumping `QUESTION_VERSION` cleanly.
    - Confirm `001_tables.sql`, `004_labels.sql`, and `inbox.py` carry full v2 + `friction_target` schema parity.
  - Backfill execution:
    - Run `agent-introspection facts classify --relabel` (`relabel_below_version=2`) across the study window (`2026-09-30`–`2026-12-04`) to populate `proactive_gap`, `handoff_intent`, `prompt_specificity`, `complexity`, `rework_severity`, `friction_target`, `question_version`, and `latency_ms`—resolving the Oct 13 rubric break and `639` unclassified corrections.
  - Local NLP error clustering & pre-triage (deterministic weights):
    - Build a lightweight local TF-IDF / character n-gram + MinHash clustering pass over remaining unclassified `failure_signature`s (`other_error` tail) to auto-surface recurring "Groundhog Day" failure families without brittle regex maintenance.
    - Benchmark an optional local calibrated pre-triage classifier on redacted prompts/comments (escalating uncertain middle-band cases to Jev) against blinded v2 dev splits before adopting it in production.
- **Acceptance criteria:**
  1. `friction_target` passes all Q1–Q20 unit checks in `tests/facts/test_classify.py` and preserves `question_version` determinism.
  2. `>= 98%` of eligible historical prompts in the study window are labelled on a single stationary `question_version` (`classifier_version = 2`), eliminating the Oct 13 discontinuity in `AE-19` friction trends.
  3. Unclassified `correction >= 0.5` with `correction_kind = 'none'` drops below `10%`, and `friction_target` separates `assistant` vs. `environment_or_tooling` across negative-sentiment prompts.
  4. Zero raw prompt text persisted into ClickHouse or emitted in logs (`P5` privacy invariant).

### W3: Diagnosis v2 Engine — Stage 0 Scoping, External Sources, and Per-Language AST/Git

- **Intent:** Build the on-demand diagnosis capability on top of Facts v2 to close every external-source gap (`AE-10`, `AE-15`, `AE-16`, `AE-18`, git-enriched `AE-19`) and upgrade statistical drift detection (`PCA Q + MEWMA`).
- **Scope and exact targets:**
  - `src/agent_introspection/diagnose.py`, `diagnose_stats.py`, `cli/diagnose.py`, plus new modular package `src/agent_introspection/analysis/` (enforced cleanly by `checks/architecture.py` so `facts` remains independent):
    - **`diagnose scope` (Stage 0):** Queries Facts v2 for active `project_bucket`s, maps them to local git checkouts on disk (with optional `projects.toml` overrides), computes **`AE-18`** point-in-time repo baselines (`git ls-tree` at daily checkpoints / session commits), and emits a reproducible study manifest JSON (buckets, tiers, date range, trend windows, exclusions).
    - **`diagnose extract` (Stage 1 External Anchors):**
      - Per-language AST + git snapshot extractor (**`AE-15`**) for **Python** (`ast` + cyclomatic/cognitive complexity), **TypeScript/JS** (`oxc` / TS compiler API / Tree-sitter), and **Go** (`go/parser` / `go/ast`), covering both production symbols (`created` v1 baseline vs. `modified` before/after delta) and **test files** (`is_test_file = true`: in-test control flow, fixture depth, mock-to-assertion ratio, zero/vacuous assertions, sleep/wait markers).
      - Git diff mechanics & comment extractor (**`AE-10`**): lines `+/-`, comment subtypes (`doc_or_explanatory`, `todo_fixme_hack`, `suppression_bypass`, `narration_boilerplate`), historical 90d co-change sibling omissions, and revert/fixup commits (`AE-11`).
      - Longitudinal fault-linkage joiner (**`AE-16`**): joins `AE-15` entities forward over `24h`/`7d`/`30d` against `AE-01`, `AE-03`, `AE-04`, `AE-05`, `AE-11`, and subsequent `AE-15` commits (rework churn, monotonic complexity ratcheting, test maintenance drag).
      - Optional metadata-only bridges: local `agent-rails` rule-ID log reader (`AE-12`), local `jev-guard` decision audit logs (`~/.omp/agent/jev-audit/<policy>/<YYYY-MM-DD>.jsonl` + `labels.jsonl`, `AE-12`/`AE-17`), local CC/OMP JSONL metadata extractor (CC `output_length`, CC terminal interrupts, uncommitted churn), and optional read-only `gh api` PR/CI check fetcher (`AE-11`).
    - **`diagnose drift` upgrade:** Replace raw 1D CUSUM in `diagnose_stats.py` with **`PCA Q + MEWMA (λ=0.25)`** stratified by `(harness, root_model, effort, service_tier)` + `Stop`-hook latency side-channel.
    - **`diagnose themes` (Stage 2 Deterministic Packet Builder):** Computes per-bucket deterministic tables for `TH-01`–`TH-12` gated by **`AE-19`** (combining telemetry trends with git gate/instruction commit changepoints), runs optional bounded Jev checks (`test_assertion_weakened`, `rule_mechanizable`, `comment_value`) only on flagged slices, and writes compact structured JSON packets for LLM synthesis.
- **Acceptance criteria:**
  1. `checks/architecture.py` passes with zero boundary violations (`facts` has zero imports from `analysis/` or `diagnose`).
  2. `diagnose scope` reproduces [`docs/analysis/project-buckets.md`](./project-buckets.md) deterministically and produces valid `AE-18` point-in-time gate histories for all selected Tier A/B on-disk repos.
  3. `diagnose extract` runs cleanly on Python, TS/JS, and Go fixtures + live Tier A repos with deterministic unit/golden tests (`T1` & `T2`), accurately tagging `commit_author_mode` (`agent_matched` vs. `unmatched_commit`).
  4. `PCA Q + MEWMA` drift reproduces Study 1 validation benchmarks (`<= 10%` false-alarm rate) in deterministic unit tests.
  5. Every theme packet (`TH-01`–`TH-12`) includes an explicit `AE-19` trend classification and regime-change marker list before any narrative synthesis.

### W4: Study #2 Execution (Stage 0 → 1 → 2 → 3) and Held-Branch Re-Evaluation

- **Intent:** Execute the first full bucket-stratified, trend-aware, codebase-quality-enabled study using W1–W3 and make final evidence-backed merge/modify/drop decisions on the held Study 1 implementation branches.
- **Candidate Study #2 parameters (confirm before running):**
  - **Tier A (Active On-Disk Code Repos — Full `AE-01`–`AE-19`):** `factory-x-loops`, `raidar`, `scout`, `agent-introspection`, `game-system`, `financial-planner`, `enaible-analyzers`, `slop-code-bench`.
  - **Tier B (Agent Config & Skills Repos — Separate Class):** `oh-my-pi-config`, `skills`, `dot-agents`.
  - **Tier C (Docs/Planning — Separate Non-Code Comparison Only):** `code-research`, `project-planning`, `tech-recruitment-framework`.
  - **Excluded from interactive engineering themes:** `eval:*`, `bot:*`, `scratch:*`, `personal:*`, `system:*`, `unattributed`, and headless `codex_exec` batch runs (studied separately under `TH-05`/`TH-09`/`TH-12` only).
  - **Windows:** Full history (`2026-09-13`–present) with primary trend comparison **`recent 14d` vs. `prior 42d`** (plus `30d vs. prior 60d` sensitivity check).
- **Acceptance criteria:**
  1. All 12 themes (`TH-01`–`TH-12`) are analyzed per bucket first, then across matched tiers, with every recommendation tagged by its `AE-19` trend state (`persistent_flat` / `worsening_emerging` vs. `improving_resolved` lever replication).
  2. Stage 3 Open Mining runs after Stage 2 and records either supporting/disconfirming evidence or candidate `AE-20+`/`TH-13+` proposals.
  3. Explicit written disposition (merge as-is, revise per bucket/tier, or drop) recorded for both held branches (`skills:feat/empirical-verification-laws` and `agent-rails:empirical-workflow-rails`).

### W5: Dashboard v2 UX and Page Redesign _(Held Until W1–W2 Land and W4 Confirms Final Themes)_

- **Intent:** Evolve the web dashboard to surface the finalized Facts v2 themes and `AE-19` trends cleanly without prematurely locking page layouts before data and themes settle.
- **Agreed UX direction and design constraints (locked now; page structure finalized after W1/W4):**
  - **Two-level diagnostic navigation:**
    - **Top nav = 4 diagnostic stages** (`Overview | Themes | Actions | Reference`), aligning directly with `design-web-ui` `G23` and `D12` (replacing `/pipeline` as default landing).
    - **Left sidebar = individual themes / sub-views** within the active stage (e.g., `TH-01`–`TH-12` telemetry views under `Themes`).
  - **Standard `1440` desktop viewport and compact density:**
    - Retire `docs/ux/principles.md` `P6`'s `2560×1440` ultrawide assumption; design cleanly for standard `1440` desktop.
    - Aggressively cut **excess vertical negative space**, **overuse of cards for simple KPIs** (e.g., replacing oversized "at a glance" card grids like the current `Provider` page with compact inline metric strips/tables), and oversized empty chart frames, while maintaining strict visual consistency.
  - **Idle / zero-activity day presentation (no broken trend gaps):**
    - Clearly distinguish **rate/median series** from **volume/spend series** on days with zero agentic activity:
      - _Rate/median trends_ (failure rate, cache hit rate, verify rate, latency): never drop to `0` and never render ugly disconnected line fragments; plot real data markers on active days connected with subtle dashed/muted bridges across idle days (or offer an **active-days / weekly-bucketed** view) with subtle idle-day axis ticks so absence of activity is honest without visually breaking the trend.
      - _Volume/spend series_ (tasks, tool calls, USD): render as calendar bars (naturally empty on idle days) or weekly/rolling totals rather than jagged zero-dropping line charts.
      - _Active-day trend windows:_ support active-day comparison baselines alongside calendar ranges so days off never hollow out a `14d` comparator.
  - **Reconciling `docs/ux/DESIGN.md` / `principles.md` with `design-web-ui` (`D01`–`D15`):**
    - Adopt `design-web-ui` dashboard structural discipline: closed-template L1 verdicts (`D01`), mandatory trend comparators (`D05`: green improved / red regressed / grey stable + named baseline), form-by-question-shape (`D10`: bars/strips/sparklines/tables, zero decorative card grids), URL-scoped global filters (`D11`: adding `project_bucket` + `bucket_class` + trend mode), and strict L1/L2/L3 disclosure (`D07`, keeping LLM prose out of L1).
    - Retain the calibrated dark **Instrument Panel** token palette (`DESIGN.md`), compact chart heights (calibrating `D01` height targets so charts stay dense rather than forcing vertical voids), and explicit idle-day bridge handling alongside `D14` ("absent measurement is never fabricated as zero"), updating `docs/ux/principles.md` and `docs/ux/rubrics/ux-page.yaml` cleanly as a single source of truth.
  - **Provisional page-level starting point (subject to W4 review):**
    - _Overview:_ Theme Health cockpit (`14d vs. prior 42d` state + exceptions first).
    - _Themes:_ Verification & Guardrails (`TH-01`/`TH-10`), Instructions & Skills (`TH-02`), Tools & Environment (`TH-03`/`TH-11`), Models, Effort & Orchestration (`TH-04`/`TH-06`), Context & Caching (`TH-05`), User Friction & Handoff (`TH-07`), Cost & Billing (`TH-09`).
    - _Actions:_ Findings, Proposals, Interventions & Before/After Verification.
    - _Reference:_ Pipeline, Parity & Sidecar Judges (`TH-12`), Session L3 Drilldown, Glossary.
- **Acceptance criteria:**
  1. Explicit reconciliation note updating `docs/ux/principles.md` (retiring `2560×1440`, adopting 4-stage top nav + theme left sidebar, documenting any `design-web-ui` exceptions).
  2. Global filter bar includes `project_bucket`, `bucket_class`, `harness`, and trend-window mode (`24h`/`7d`, `14d vs. prior 42d`, `90d`/`All time`), all persisted in URL state.
  3. Zero L1 card-grid bloat on simple scalar metrics; idle/zero-activity days render cleanly (dashed continuity bridges or weekly/active-day bucketing on rate charts, bars on volume charts—never false zero drops or visually broken gaps); all views pass `design-web-ui` automated checks (`checks.py all` + zero console errors + zero horizontal overflow at `1024`/`1440`) and existing `dashboard` Vitest/Playwright tests (`checks/run.sh`).
  4. Zero business logic or threshold math in frontend TSX (`P4`/`D04`); all verdicts and trend states computed in ClickHouse / server views.

### W6: Prospective Predictive ML, Shadow-Mode Autonomy Controls, and Targeted Future Instrumentation

- **Intent:** Move beyond purely reflective analysis toward **predictable, risk-tiered autonomy** that protects long-term codebase health, while adding new harness/OTel instrumentation only where Study #2 proves a material blind spot.
- **Scope:**
  - **Change-level codebase-health risk scorer (Primary Predictive Bet):**
    - Per-repo regularized logistic regression / shallow GBDT trained on **objective code-change features** (`AE-15` SLOC/cognitive complexity delta, nesting jump, mock-to-assertion ratio, paired test delta; `AE-10` 90d churn, forgotten co-change sibling; `AE-04` verification freshness) predicting **objective `7d`/`30d` rework, fixup/revert commits, or test/CI breaks**.
    - Deployed strictly in **shadow mode** first; target use case once calibrated is **risk-tiered autonomy** (low-risk, complexity-neutral, freshly verified PRs auto-land; high-risk changes escalate to deeper verification or human review).
  - **Shadow-mode session budget/spiral advisories (`A1+A2`):**
    - Re-train Turn 1–2 macro budget/spiral forecasters stratified by `project_bucket` over the unified event-time/availability-time schema (`AE-09`), emitting soft checkpoint advisories only (never hard kills).
  - **Synthetic canary probes (`probe_runs`):**
    - Schedule weekly `agent-introspection probe run` executions (`AE-17`) to separate true provider/model drift from shifting project workloads.
  - **Targeted future instrumentation (only if prioritized by W4 findings):**
    - Propagate `OTEL_RESOURCE_ATTRIBUTES=host.name` on Codex/OMP (`AE-17`).
    - Emit explicit compaction events (`trigger`, `pre_tokens`, `post_tokens`) in OMP/Codex (`AE-07`) and `5m`/`1h` TTL tags in OMP (`AE-08`).
    - Emit tool `output_length` bytes in CC/OMP hooks (`AE-01`) and run a live 3-step Claude Code hook verification (interrupt a running turn, steer mid-turn, queue a prompt after turn end) to close CC interrupt/steer parity (`AE-03`).
    - Capture browser console / runtime app errors during UI verification (`AE-05`).
- **Acceptance criteria (strict ML graduation gate):**
  1. Every predictive model is evaluated under strict timestamp-bounded forward splits (`ts <= decision_time`, zero future leakage, train-fold-only preprocessing, stratified by `project_bucket`).
  2. No predictive model graduates from shadow mode to gating autonomy until prospective forward evaluation reaches **`>= 100` positive test events**, demonstrates calibrated precision/recall meeting repo-owner thresholds, and beats deterministic hygiene baselines on the same cohort.
  3. Weekly `probe_runs` populate `introspection.probe_runs` across enabled harnesses with `0` parity breaks.

---

## 5. Dependency Sequence and Immediate Next Decision

```text
W1 (Facts v2 + daily_anchor_rollups) ──┬──> W3 (Diagnosis v2: Stage 0 + Git/AST + AE-19) ──> W4 (Study #2 + Held Branches) ──> W5 (Dashboard v2 UX)
W2 (Jev v2 Backfill + friction_target) ┘                                                                                     └──> W6 (Shadow ML + Instrumentation)
```

- **W1** and **W2** can proceed first (and largely in parallel) with immediate value to both existing telemetry quality and Study #2.
- **W3** builds directly on W1/W2 to unlock full `AE-15`/`AE-16`/`AE-18`/`AE-19` coverage across all on-disk repos.
- **W4** runs Study #2 and settles the final theme groupings + held-branch dispositions **before** **W5** locks Dashboard v2 layouts.
