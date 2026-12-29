# External & Leadership White-Paper Framing Guide

Use this guide when turning an `introspection-study` analysis into an external-facing, leadership, or company-wide empirical report (Markdown or offline HTML).

## Core Narrative Architecture (6-Section Reflective Structure)

Invert the content budget so readers spend minimal time re-reading early basics and ~65–70% of the document on **recent shifts, counter-intuitive findings, measurement rules, and forward-looking directions**:

1. **Orientation & Six Single-Concept Takeaways**
   - Anchor scale in **task counts, time window, and harness count** (never internal repository counts).
   - Define `harness` vs. `agent` in one line and state the **Observed Evidence / Counter-Evidence & Limits / Author Perspective** contract upfront.
   - Each takeaway card/row isolates **exactly one idea** paired with its primary evidence anchor.
2. **Section 1 — End-to-End Lifecycle View**
   - Visual map across `Plan & Frame → Explore & Context → Build & Author → Local Verify → Review & Diff → CI, Merge & Deploy` showing where mechanics are already strong vs. where verification and delivery gaps remain.
3. **Section 2 — Established Practices Scorecard (Compact)**
   - Compress well-known baseline habits (clear prompts, reading before editing, local tests, diff checks, selective skills, reasoning effort, outlier features) into one scannable **Practice (1-line plain-English gloss) · Verdict · Evidence · Key Caveat** table—no essay lecturing, yet enough context that nothing reads like cryptic shorthand.
4. **Section 3 — What Actually Shifted (Core Empirical Meat)**
   - Dedicate full subsections with bespoke charts/tables and explicit **Counter-Evidence & Limits** + **Author Perspective** callouts to high-leverage recent findings:
     - Compaction on latest frontier models & the sub-agent sprawl cliff (including how verbose sub-agent outputs trigger parent compaction);
     - Governance evolution from prose reminders to deterministic checkpoints, local semantic indexing, and calibrated binary decision models;
     - Testing & review practice shifts (e.g., moving from freeform mock-heavy agent tests to UX-journey/behavioral proof tests);
     - Balanced planning & documentation trade-offs (SDD vs. intent planning; live implementation + version-control history vs. prose docs).
5. **Section 4 — Process Rules for Measurement & Scale**
   - Universal, practical evaluation lessons for adopting organizations (no internal bug post-mortems): why aggregate harness leaderboards mislead, measuring verified outcomes over activity, isolating governed codebases from prose/prototypes, and triggering checkpoints on live session health rather than static repo labels.
6. **Section 5 — Looking Ahead (Forward Hypotheses) & Section 6 — Practical Adoption Playbook**
   - Preface forward directions honestly as hypotheses and author perspectives (distinguishing benchmark-backed risks such as iterative codebase inertia from early subjective pilots such as source-blind persona reviews).
   - Close with a phased rollout sequence (`Proven Floor → Context Discipline → Scale Pilots`), a **Proven Now vs. Worth Piloting Next** adoption matrix, and a closing reminder to apply team judgment rather than dogma.

## Publishing, Anonymization & Verification Checklist

Run every check below before shipping an external or leadership report:

- **Strict vocabulary:** Zero occurrences of `"AI-assisted"` / `"AI assisted"` (always `agentic engineering`) and zero `"coding assistant"` / `"assistant"` when referring to harnesses (always `harness` or `agent`).
- **Complete anonymization:** Zero internal repository names and zero internal portfolio repository counts. Replace specific repositories with **governance archetypes** (e.g., _Strictly Gated Library / Analyzer_, _Rails & Decision-Model Governed_, _Boundary-Checked Platform_, _Prose-Guided contrast_).
- **Process lessons only:** Zero internal telemetry bug post-mortems (do not recount internal hook outages, join-window bugs, or missing exit-code repairs as headline takeaways for external readers).
- **Exclude unproven surfaces:** Omit PII, security, secrets, or safety-detector findings unless explicitly requested and empirically validated against false positives.
- **Unified trends & inline evidence:** Report unified trends across harnesses first (naming a specific harness, model, or effort tier only for standout outliers or to prove a universal tax); pair crisp bold-lead claims directly with 1–3 anchor numbers inline rather than redundant "evidence snapshot" boxes, and translate raw schema names (`is_clean_interactive`, `bucket_class`, `TH-01..TH-13`, `abandoned_red_verify`) into plain English with technical formulas tucked into dotted-underline overlays (HTML) or `<details>` glossaries (Markdown).
- **Content-first, then visual polish (for HTML suites):**
  - Lock prose, framing, and epistemic balance in Markdown first before generating HTML.
  - Use the warm **Scientific Lab Notebook** palette (`#16795f` primary emerald, `#f6f8f7` / `#fcfdfc` surfaces, `#172623` ink, `#d4dfd9` rules, serif display headings + clean sans body + tabular monospace numerals), generous un-truncated titles, and true inline `<a>` dotted-underline glossary popovers.
  - Verify in a real headless browser across `1024px`, `1440px`, and `1920px`: `0` console errors, `0` page or table scroll overflow, `0` SVG text overlaps or clipping, working popovers, offline self-containment (zero external URLs beyond SVG `xmlns`), and visual inspection of captured screenshots.
