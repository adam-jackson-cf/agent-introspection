---
name: "introspection-study"
description: "Use when running a repeatable Agent Introspection empirical study, operational review, or leadership white paper across harnesses and projects. Enforces preflight health checks, external research grounding, stratified pinned-window CLI collection, bounded --include-unattributed sensitivity diffs, confounder-checked engineering-lever analysis, strict epistemic separation, and plain-English reporting."
---

# Introspection Study

Run every study through the official `agent-introspection` CLI so conclusions stay grounded in verified facts, cleanly separated cohorts, real counter-evidence checks, and explicit data-blindness boundaries.

Choose the output guide matching your audience:

- **Internal operational review:** [references/report_template.md](references/report_template.md)
- **External / leadership empirical report or white paper:** [references/whitepaper_framing.md](references/whitepaper_framing.md)
- **Analytical dimensions, comparisons & confounder checks:** [references/analysis_playbook.md](references/analysis_playbook.md)

## 6-Stage Study Workflow

1. **Preflight health & completeness gate:**
   - Run the `introspection-health` checks (`agent-introspection doctor`), then inspect `agent-introspection facts status` and `agent-introspection diagnose scope`.
   - Record any failed refresher, stale rollup, hook outage, or CLI `data_caveats` (`unattributed_share_elevated`, `harness_attribution_drop`, `harness_exit_code_blind_spot`) before trusting any metric.
2. **Research grounding & exploratory framing:**
   - Gather any internal engineering/SDLC guidelines provided by the user and cross-reference current external state-of-the-art agentic engineering practices and benchmarks (planning, context efficiency, orchestration, testing, governance, iterative maintenance/codebase inertia) so the study tests meaningful hypotheses rather than dumping raw telemetry.
   - Run quick exploratory checks on initial hypotheses and challenge the methodology (e.g., peer-reviewing confounders, denominator definitions, and falsification tests with a second perspective) before executing the full study.
3. **Pinned-window stratified collection:**
   - Run the bundled official-CLI collector with one pinned `--as-of` date, one `--days` window, and flagship governed `--buckets`:

     ```bash
     bun .agents/skills/introspection-study/scripts/collect_study.ts \
       --as-of YYYY-MM-DD \
       --days 90 \
       --buckets repo-a,repo-b \
       --out /tmp/study-digest.json
     ```

   - Keep work strictly stratified across `code_generation`, `prose_generation`, `sandbox_automation`, and individual governed codebases. Never pool maintained software repositories with quick prose, throwaway prototypes, or automated sandboxes.
   - Respect `window_anchors` in the digest: `diagnose themes` commands are pinned to `--as-of`, whereas `diagnose summary`, `diagnose drift`, and `facts cluster-errors` evaluate current `now()`-anchored windows (and emit a `current_context_now_anchor` caveat when `--as-of` is historical). Treat `summary`, `drift`, and `error_clusters` as current-context signals rather than backdated point-in-time snapshots.
4. **Bounded `--include-unattributed` sensitivity diff:**
   - Inspect `sensitivity_flips` in the digest (comparing default attributed metrics against bounded `--include-unattributed` on `code_generation` themes and drift).
   - Never blend unattributed rows into governed codebase or portfolio scores. If a verdict flips when unattributed rows are included, classify it as an attribution gap—never a genuine workflow improvement or regression.
5. **Engineering-lever, exemplar & confounder analysis:**
   - Follow [references/analysis_playbook.md](references/analysis_playbook.md) to evaluate lifecycle strength, upfront intent, within-session compaction (including latest frontier models), sub-agent fan-out vs. sprawl cliffs, documentation/skills overhead, verification depth and recent testing shifts, governance archetypes, and notable harness/effort outliers.
   - **Go beyond telemetry numbers on standouts:** Directly inspect high- and low-performing repositories' actual practices (hooks, linters, root rules, skills, test tiers, semantic indexes, decision models) to explain _why_ governed archetypes outperform prose reminders.
   - **Actively test counter-evidence & confounders:** For every headline claim, check what cuts the other way—task-size confounders (median edited files/edits), selection bias, small absolute counts, concurrent model/hook maturity, and whether correctness or only efficiency moved.
6. **Concentration drill-down & audience-calibrated reporting:**
   - Review `error_clusters` (`agent-introspection facts cluster-errors`) and drill into high-spend or high-alert outlier sessions with `agent-introspection diagnose session <harness> <session_id>`.
   - Separate single-session spikes from systemic cross-session patterns, then write the report using the rules below.

## Mandatory Vocabulary, Epistemic & Writing Rules

Apply every rule below across prose, tables, charts, and glossaries:

- **Strict terminology:** Always say **agentic engineering** (never "AI-assisted"). Use **harness** for the runtime wrapper (Claude Code, Antigravity CLI, Oh My Pi, Codex) and **agent** for **harness plus model**—never "AI coding assistant" or "assistant" when referring to harnesses.
- **Reflective, practice-first framing:** Anchor the narrative on _what held true, what didn't, what shifted recently, and where gains remain_—focusing on engineering practices rather than narrating a chronological diary or internal telemetry mechanics.
- **Explicit epistemic separation (anti-confirmation bias):** Clearly label three layers throughout the document:
  1. **Observed Evidence** — directly measured in clean telemetry;
  2. **Counter-Evidence & Limits** — confounders, small samples, or metrics cutting against the claim;
  3. **Author Perspective / Hypothesis** — subjective engineering judgments or untested practices (e.g., modular file-size targets, intent vs. spec-driven opinions, blind persona reviews), stated plainly so readers can weigh the data independently.
- **Inverted content budget & clarity:**
  - Isolate **one single concept per headline takeaway** (never combine 3–4 metrics into one headline).
  - Report **unified trends** across harnesses first; name a specific harness, model, or effort tier only when it is a genuine standout outlier or proves frontier models still pay a universal tax.
  - Compress **established early practices** into a succinct **Verdict + Evidence + Caveat scorecard**, keeping one plain-English clause per practice so no point reads like cryptic shorthand.
  - Spend the **majority of narrative space (~65–70%)** on recent shifts, surprising findings, measurement/scale lessons, and forward-looking directions.
  - Marry crisp bold-lead claims directly with 1–3 anchor numbers inline (avoid redundant "evidence snapshot" boxes repeating the same numbers). Translate raw internal schema names (`is_clean_interactive`, `bucket_class`, `TH-01..TH-13`, `abandoned_red_verify`) into plain English and tuck technical definitions/formulas into dotted-underline overlays (HTML) or `<details>` glossaries (Markdown).
- **Audience & scope hygiene:**
  - For **internal operational reviews**, keep **Engineering Workflow** actions separate from **Telemetry & Pipeline Fixes**, and never present missing instrumentation or broken hooks as "good" or "resolved".
  - For **external / leadership reports**, anonymize all internal repository names and portfolio repo counts into **governance archetypes** (anchoring scale on task counts), frame every takeaway strictly as a **universal process lesson** (zero internal telemetry bug post-mortems), and exclude unproven or high-false-positive surfaces (such as PII/security/safety detectors) unless explicitly requested and validated.
