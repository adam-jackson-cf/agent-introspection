---
name: "introspection-study"
description: "Use when running a repeatable Agent Introspection empirical study, operational review, or leadership white paper across harnesses and projects."
---

# Introspection Study

Run every study through the official `agent-introspection` CLI so conclusions stay grounded in verified facts, cleanly separated cohorts, real counter-evidence checks, and explicit data-blindness boundaries.

Choose the output guide matching your audience:

- **Internal operational review:** [references/report_template.md](references/report_template.md)
- **External / leadership empirical report or white paper:** [references/whitepaper_framing.md](references/whitepaper_framing.md)
- **Analytical dimensions, comparisons & confounder checks:** [references/analysis_playbook.md](references/analysis_playbook.md)

## 6-Stage Study Workflow

1. **Preflight health & completeness gate:**
   - Run `agent-introspection doctor`, `agent-introspection facts status`, and `agent-introspection diagnose scope`.
   - Record any failed refresher, stale rollup, hook outage, or CLI `data_caveats` (`unattributed_share_elevated`, `harness_attribution_drop`, `harness_exit_code_blind_spot`) before trusting any metric.
2. **Research grounding & exploratory framing:**
   - Gather internal engineering/SDLC guidelines and cross-reference current external agentic engineering benchmarks so the study tests meaningful hypotheses rather than dumping raw telemetry.
   - Run quick exploratory checks and peer-review confounders, denominators, and falsification tests before executing the full study.
3. **Pinned-window stratified collection:**
   - Run the bundled official-CLI collector with one pinned `--as-of` date, one `--days` window, and flagship governed `--buckets`:

     ```bash
     bun .agents/skills/introspection-study/scripts/collect_study.ts \
       --as-of YYYY-MM-DD \
       --days 90 \
       --buckets repo-a,repo-b \
       --out /tmp/study-digest.json
     ```

   - Keep `code_generation`, `prose_generation`, `sandbox_automation`, and individual governed codebases strictly stratified.
   - Respect `window_anchors`: `diagnose themes` is pinned to `--as-of`, whereas `diagnose summary`, `diagnose drift`, and `facts cluster-errors` evaluate current `now()`-anchored windows (treat them as current-context signals when `--as-of` is historical).
4. **Bounded `--include-unattributed` sensitivity diff:**
   - Inspect `sensitivity_flips` in the digest; never blend unattributed rows into governed codebase or portfolio scores.
   - If a verdict flips when unattributed rows are included, classify it as an attribution gap—never a workflow improvement or regression.
5. **Engineering-lever, exemplar & confounder analysis:**
   - Follow [references/analysis_playbook.md](references/analysis_playbook.md) across lifecycle, compaction, sub-agent fan-out, skills overhead, verification depth, governance archetypes, and harness/effort outliers.
   - Inspect high- and low-performing repositories' actual practices directly to explain _why_ governed archetypes outperform prose reminders, and test counter-evidence (task-size confounders, selection bias, small samples, concurrent changes).
6. **Concentration drill-down & audience-calibrated reporting:**
   - Inspect `error_clusters` (`agent-introspection facts cluster-errors`) and drill into high-spend or high-alert outlier sessions with `agent-introspection diagnose session <harness> <session_id>`.
   - Separate single-session spikes from systemic cross-session patterns, then draft using the selected output guide.

## Core Reporting Contract

- **Terminology:** Always say **agentic engineering** (never "AI-assisted"). Use **harness** for the runtime wrapper and **agent** for **harness plus model** (never "AI coding assistant" or "assistant").
- **Epistemic separation:** Explicitly distinguish **Observed Evidence** (measured telemetry), **Counter-Evidence & Limits** (confounders, small samples), and **Author Perspective / Hypothesis** (subjective judgments or untested practices).
- **Layout, content budget, and audience hygiene:** Follow the formatting, unified-trend-first framing, schema-name translation, and internal vs. external anonymization rules in [references/report_template.md](references/report_template.md) or [references/whitepaper_framing.md](references/whitepaper_framing.md).
