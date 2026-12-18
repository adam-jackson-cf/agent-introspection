# Empirical Analysis Playbook

Use this checklist during **Stage 2 (Research Framing)** and **Stage 5 (Deep Analysis)** of an `introspection-study` run. Every dimension below pairs the **core engineering comparison** with the **required counter-evidence and confounder checks**.

## Research & External Grounding Loop

Before finalizing analytical slices:

1. **Collect internal benchmarks and guidelines:** Read any internal SDLC or agentic engineering guidelines supplied by the user so the study tests real organizational recommendations.
2. **Cross-reference external state-of-the-art thinking:** Survey current practices and longitudinal evaluations (such as spec-driven vs. intent planning, context-window decay, progressive skill disclosure, property-based testing/fuzzing, calibrated decision models, and iterative maintenance / codebase-inertia benchmarks like SlopCodeBench).
3. **Inspect exemplar repositories directly:** When a governed repository stands out positively or negatively in the telemetry, inspect its actual rules (`AGENTS.md`), hooks, linters, test tiers, skills, and runtime guardrails—never limit the explanation to telemetry aggregates alone.
4. **Run an exploratory falsification pass:** Test denominators, rubric continuity, and alternative explanations on an exploratory slice (consulting a second analytical perspective for major studies) before locking conclusions.

## Eight Core Analytical Dimensions

### 1. End-to-End Delivery Lifecycle

- **Stages to map:** `Plan & Frame` (prompt specificity) → `Explore & Context` (reading before editing) → `Build & Author` (mismatch-free edits, co-edited tests) → `Local Verify` (post-edit verification) → `Review & Diff` (post-edit diff checks) → `CI, Merge & Deploy` (remote CI and deployment visibility).
- **Comparisons:** Compare early vs. late calendar phases and weekly trajectories across clean interactive software-coding requests.
- **Confounder check:** Flag harness-mix shifts across phases and distinguish "unobserved in local logs" from "never executed remotely".

### 2. Planning & Upfront Intent

- **Comparisons:** High vs. low prompt specificity (mistakes, proactive gaps, edit ping-pong, cost); deep pre-edit file reading (`6+` reads vs. `0`); generic non-edit turns vs. Turn-1 edits.
- **Framing:** Connect empirical prompt clarity to the wider debate between hyper-granular Spec-Driven Development (SDD) and conversational intent planning + exploratory spikes.
- **Confounder check:** Note when telemetry lacks a controlled head-to-head SDD vs. intent trial; state clearly that structured specs still beat zero planning and fit regulated/multi-team contexts. Label opinions on micro-spec overhead explicitly as author perspective.

### 3. Context Efficiency & Frontier Compaction

- **Comparisons:** Strict **within-session pre- vs. post-compaction** turns (duplicate exact re-reads, edit ping-pong, agent mistakes) across all harnesses and specifically on latest frontier and large-window models; iterative file re-editing (`edit ping-pong`) cost multiplier; session-level token/spend concentration (top 5% share, Gini index).
- **Confounder check:** Acknowledge that later turns inside long sessions naturally tackle harder integration work and that the majority of post-compaction turns still avoid a logged mistake. Label architectural hypotheses (such as greenfield modular file-size targets) explicitly as untested hypotheses when file line counts are not measured directly.

### 4. Orchestration & Sub-Agent Delegation

- **Comparisons:**
  - **Per-request delegation tiers:** `0` (single session), `1–2` (ad-hoc), `3–5` (focused fan-out), `6–10`, `11–20`, and `21+` (sprawl) across mistakes (overall and stratified by task complexity), verified edits, edit ping-pong, parent compaction, cache cliffs, average spend, and total token share.
  - **Per-session totals:** `0`, `1–3`, `4–10`, `11–25`, and `26+` delegations—checking both all clean coding sessions and substantial multi-edit sessions (`≥10` edits).
  - **Compaction & context-gathering interaction:** Compare multi-turn sessions using early bounded delegation against single-agent multi-turn sessions doing direct reads, and inspect parent direct-read counts on sprawling edit tasks to verify whether sub-agent summaries shield or flood the parent context window.
- **Confounder check:** Always check task-size confounding (median unique edited files and edit calls per delegation tier) and distinguish _efficiency/stability collapse_ (compaction, re-reads, ping-pong, token burn) from _final correctness collapse_ if mistakes stay low through intermediate sprawl tiers.

### 5. Documentation, Guidance & Skills

- **Comparisons:** Ignored-instruction rate across graded turns; skills stratified by task complexity (simple vs. complex: verification lift vs. spend/mistake penalty); instruction-load volume (`0` vs. `6+` loads token share); code-repo `docs` tasks vs. `feature` and `bugfix`; code+docs co-edits vs. source-only edits.
- **Confounder check:** Always compare task scope (median unique edited files and edits) on code+docs co-edits vs. source-only edits, note that prose tasks attract subjective phrasing edits, and separate measured maintenance overhead from subjective practice choices on "implementation as documentation" vs. version-control decision history.

### 6. Verification Depth & Testing Practice Shifts

- **Comparisons:**
  - Fresh local tests vs. unverified coding edits, paired with a **specificity contrast** (agent mistake drop minus unrelated environment/tooling friction shift).
  - Verification depth across multi-codebase cohorts (full quality gate vs. unit tests vs. lint-only, typecheck-only, remote-CI-only, and stale runs); co-edited tests; post-edit version-control diff checks.
  - **Temporal testing & review shift** (e.g., last 30 days vs. prior 60 days): test co-editing, post-edit verification, test-edited `edit ping-pong`, zero-edit verify flakes per 1,000 verify calls, and review-task agent mistakes.
- **Confounder check:** Call out small sample sizes (e.g., lint-only/typecheck-only/stale counts or small absolute flake counts), concurrent harness/hook/model maturity in before-vs-after comparisons, and the continued value of fast unit tests for pure logic alongside UX-journey proof tests.

### 7. Repository Governance Archetypes

- **Comparisons:** Compare governed software repositories against prose workspaces and automated sandboxes, and compare governance archetypes inside software coding (strictly gated hooks/linters, runtime checkpoints + local semantic indexing + calibrated binary decision models, boundary-checked platforms, vs. prose-only reminders).
- **Confounder check:** Note when observational data cannot isolate individual mechanisms inside a multi-layer archetype (for example, deterministic hooks vs. calibrated binary decision models) and account for upfront calibration/maintenance overhead on small prototypes.

### 8. Harness / Effort Outliers & Measurement Generalization

- **Comparisons:** Report unified trends across harnesses first; surface individual harnesses, models, or effort tiers only where genuinely standout (e.g., `low → medium → high` vs. `extra-high` diminishing returns, writing vs. coding effort needs, low cache-cliff architectures, or low-yield background sidecar judges). Test whether static repository labels or live within-session friction (such as error bursts) generalizes forward in time on unseen sessions.
- **Confounder check:** Warn against picking harnesses from raw aggregate error leaderboards whenever follow-up arrival rates, rubric versions, or repository mixes differ across harnesses.
