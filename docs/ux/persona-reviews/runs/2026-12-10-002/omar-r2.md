# Persona UX Review — omar (2026-12-10)

- **Steps logged:** 16 across 8 page(s)
- **Task outcome:** `completed` — Completed cross-harness evaluation across reliability, friction, caching, and verification and built a full data-confidence audit, but had to piece together Best/Worst callouts hidden inside collapsed summary cards across 4 separate Theme pages because there is no dedicated head-to-head harness comparison view, and Active days window mode behaved opaquely on a low-volume harness.
- **Overall step means (0–3):** R1 Comprehension `2.56 (1–3)` · R2 Signal/Confusion `2.62 (2–3)` · R3 Task Fit `2.25 (1–3)`

## Per-Page Summary

| Page          | Steps | Step R1    | Step R2    | Step R3    | Whole-Page R1/R2/R3 | Takeaway                                                                                                                                                                                                                                                                                                             |
| ------------- | ----: | ---------- | ---------- | ---------- | ------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Overview      |     2 | 2.00 (2–2) | 2.00 (2–2) | 1.50 (1–2) | 2/2/1               | Found the global Window mode (Calendar days) and Harness filter tucked inside the "Code generation · 36 projects" popover, though Overview itself is project-oriented                                                                                                                                                |
| Verification  |     3 | 2.00 (1–3) | 2.33 (2–3) | 2.33 (2–3) | 3/3/3               | Clear verification comparison once summary details are expanded (Oh-My-Pi 82.6% verified after edit vs Claude Code 34.0%; Antigravity CLI 0.0% gate bypasses and abandoned red checks vs Claude Code 7.1% bypasses and Codex app-server 11.1% abandoned red checks), with low-sample diamonds flagging Dec 4's spike |
| Pipeline      |     3 | 2.67 (2–3) | 3.00 (3–3) | 3.00 (3–3) | 3/3/3               | Per-harness health matrix clearly surfaced and quantified Antigravity CLI's minor (-0.26%) source parity mismatch and Claude Code's major (22.7%, 99/419 sessions) Hook-OTel session gap plus Oh-My-Pi's 58.0% gap                                                                                                   |
| Coverage grid |     3 | 3.00 (3–3) | 3.00 (3–3) | 3.00 (3–3) | 3/3/3               | Best-in-class transparency for T2 — cleanly separates Healthy, No events, and Not applicable across 65 signals × 6 harnesses and documents exact capture routes and own-row counts per harness                                                                                                                       |
| Tools         |     2 | 3.00 (3–3) | 2.50 (2–3) | 1.50 (1–2) | 3/3/2               | Confirmed Antigravity CLI has the lowest explicit tool failure rate (0.9%) vs Codex app-server (4.5%), though Antigravity CLI accounts for 19.7 of 55.9 min total recovery overhead due to volume                                                                                                                    |
| Models        |     1 | 3.00 (3–3) | 2.00 (2–2) | 1.00 (1–1) | 3/2/1               | Clearly shows aggregate model reliability (0.06% root error over 1,634 tasks) and highlights low-sample days (<20 tasks)                                                                                                                                                                                             |
| Context       |     1 | 2.00 (2–2) | 3.00 (3–3) | 2.00 (2–2) | 2/3/2               | Strong caching diagnostics once summary details are expanded — reveals Antigravity CLI leads on cache cliffs (7.3% vs Oh-My-Pi 19.4%), Claude Code leads on hit rate (97.9% vs Codex app-server 95.6%), and flags that cache-write telemetry is only 32% observed                                                    |
| Friction      |     1 | 3.00 (3–3) | 3.00 (3–3) | 2.00 (2–2) | 3/3/2               | Surfaced Oh-My-Pi (13.0%) vs Claude Code (15.6%) on corrections and clearly exposed 25.7% prompt-labelling coverage (420/1,634), Dec 6–8 labelling gap, and mismatched steer denominator (538 vs 1.6K)                                                                                                               |

## Per-Area Breakdown (No Page-Level Averaging Loss)

| Page          | Area                                                                 | Visits | R1         | R2         | R3         | Utilities   |
| ------------- | -------------------------------------------------------------------- | -----: | ---------- | ---------- | ---------- | ----------- |
| Context       | Expanded summary cards and daily cache trajectories                  |      1 | 2.00 (2–2) | 3.00 (3–3) | 2.00 (2–2) | anchor:1    |
| Coverage grid | Filtered Not applicable signals and Interrupted tasks capture routes |      1 | 3.00 (3–3) | 3.00 (3–3) | 3.00 (3–3) | anchor:1    |
| Coverage grid | Harness summary                                                      |      1 | 3.00 (3–3) | 3.00 (3–3) | 3.00 (3–3) | anchor:1    |
| Coverage grid | Signal by harness coverage matrix                                    |      1 | 3.00 (3–3) | 3.00 (3–3) | 3.00 (3–3) | anchor:1    |
| Friction      | Expanded summary cards and daily correction/friction signals         |      1 | 3.00 (3–3) | 3.00 (3–3) | 2.00 (2–2) | anchor:1    |
| Models        | Daily reliability rates and task volume                              |      1 | 3.00 (3–3) | 2.00 (2–2) | 1.00 (1–1) | neutral:1   |
| Overview      | Filter popover                                                       |      1 | 2.00 (2–2) | 2.00 (2–2) | 2.00 (2–2) | helpful:1   |
| Overview      | Landing summary and portfolio map                                    |      1 | 2.00 (2–2) | 2.00 (2–2) | 1.00 (1–1) | neutral:1   |
| Pipeline      | Per-harness health matrix                                            |      1 | 2.00 (2–2) | 3.00 (3–3) | 3.00 (3–3) | anchor:1    |
| Pipeline      | Per-harness health matrix — Antigravity CLI source parity            |      1 | 3.00 (3–3) | 3.00 (3–3) | 3.00 (3–3) | anchor:1    |
| Pipeline      | Per-harness health matrix — Claude Code Hook-OTel parity             |      1 | 3.00 (3–3) | 3.00 (3–3) | 3.00 (3–3) | anchor:1    |
| Tools         | Daily failure trajectories                                           |      1 | 3.00 (3–3) | 2.00 (2–2) | 1.00 (1–1) | neutral:1   |
| Tools         | Expanded summary cards                                               |      1 | 3.00 (3–3) | 3.00 (3–3) | 2.00 (2–2) | helpful:1   |
| Verification  | Codex app-server filtered view in Active days window mode            |      1 | 1.00 (1–1) | 2.00 (2–2) | 2.00 (2–2) | confusing:1 |
| Verification  | Expanded summary cards and daily verification trajectories           |      1 | 3.00 (3–3) | 3.00 (3–3) | 3.00 (3–3) | anchor:1    |
| Verification  | Themes navigation                                                    |      1 | 2.00 (2–2) | 2.00 (2–2) | 2.00 (2–2) | neutral:1   |

## R5: High-Value Anchors (Keep & Replicate)

- **Health > Coverage grid (Coverage matrix + Harness summary + route expansion)** — 0 visit(s), 0 anchor tag(s), cited in verdict (R1 —, R2 —, R3 —)
- **Health > Pipeline (Per-harness health matrix + parity drill-downs)** — 0 visit(s), 0 anchor tag(s), cited in verdict (R1 —, R2 —, R3 —)
- **Themes > Verification / Context / Friction / Tools (expanded summary cards)** — 0 visit(s), 0 anchor tag(s), cited in verdict (R1 —, R2 —, R3 —)
- **Context > Expanded summary cards and daily cache trajectories** — 1 visit(s), 1 anchor tag(s) (R1 2.0, R2 3.0, R3 2.0)
- **Coverage grid > Filtered Not applicable signals and Interrupted tasks capture routes** — 1 visit(s), 1 anchor tag(s) (R1 3.0, R2 3.0, R3 3.0)
- **Coverage grid > Harness summary** — 1 visit(s), 1 anchor tag(s) (R1 3.0, R2 3.0, R3 3.0)
- **Coverage grid > Signal by harness coverage matrix** — 1 visit(s), 1 anchor tag(s) (R1 3.0, R2 3.0, R3 3.0)
- **Friction > Expanded summary cards and daily correction/friction signals** — 1 visit(s), 1 anchor tag(s) (R1 3.0, R2 3.0, R3 2.0)
- **Pipeline > Per-harness health matrix** — 1 visit(s), 1 anchor tag(s) (R1 2.0, R2 3.0, R3 3.0)
- **Pipeline > Per-harness health matrix — Antigravity CLI source parity** — 1 visit(s), 1 anchor tag(s) (R1 3.0, R2 3.0, R3 3.0)
- **Pipeline > Per-harness health matrix — Claude Code Hook-OTel parity** — 1 visit(s), 1 anchor tag(s) (R1 3.0, R2 3.0, R3 3.0)
- **Verification > Expanded summary cards and daily verification trajectories** — 1 visit(s), 1 anchor tag(s) (R1 3.0, R2 3.0, R3 3.0)

## Weak Spots & Confusion Points

- **Step 16 (Verification > Codex app-server filtered view in Active days window mode)** [`confusing`, R1=1 R2=2 R3=2]: Switching Window mode to Active days updates the URL (window_mode=active) and shows a cryptic "2" badge on the filter button without naming "Active days". Crucially, the date span stays 11-26..12-10 UTC with 6 idle days still shown via Idle bridge and the exact same tiny sample (3/27 root tasks = 11.1% abandoned red; 1/2 edited verified after edit; 2/2 post-edit diff). On the bright side, the guardrail chart explicitly notes "Policy denials: Not applicable" for Codex app-server, and the tiny n=27 / n=2 denominators prove Codex app-server's "Worst 11.1%" callout on the unfiltered view is a small-sample artifact.

## R4: Missing / Unreachable Capabilities

- **Step 1 (Overview > Landing summary and portfolio map):** No visible harness comparison entry point or window-mode (calendar vs active) control from the Overview landing page
- **Step 2 (Overview > Filter popover):** Filter button label hides Window mode and Harness controls; still no side-by-side harness comparison view on Overview
- **Step 3 (Verification > Themes navigation):** No Harnesses comparison item in Themes nav; slow SPA load left skeletons on screen
- **Step 4 (Pipeline > Per-harness health matrix):** Why partial coverage ratios like 52/54 and 59/62 still render green checkmarks, and what Hook-OTel parity vs Source parity implies for dashboard numbers
- **Step 5 (Pipeline > Per-harness health matrix — Antigravity CLI source parity):** Reason why the 179 operations were excluded or differed (e.g., still in-flight vs dropped)
- **Step 6 (Pipeline > Per-harness health matrix — Claude Code Hook-OTel parity):** Direct link from this gap to which specific dashboard metrics depend on hooks vs OpenTelemetry
- **Step 7 (Coverage grid > Signal by harness coverage matrix):** Need to inspect capture routes (row expansion) and see the rest of the Not applicable signals across pages 2–4 or via Harness summary
- **Step 8 (Coverage grid > Harness summary):** Capture route summary per harness (e.g., OTel vs hooks vs transcript/JSONL) isn't shown at the summary row level
- **Step 9 (Coverage grid > Filtered Not applicable signals and Interrupted tasks capture routes):** No indicator inside the capture-route row cross-linking Claude Code's Activity hook route back to the 22.7% Hook-OTel parity warning
- **Step 10 (Tools > Daily failure trajectories):** Per-harness comparison table or breakdown directly on the Tools page
- **Step 11 (Models > Daily reliability rates and task volume):** Side-by-side harness comparison view across reliability, friction, caching, and verification; KPI summary cards at the top hide their actual numbers behind a collapsed chevron by default
- **Step 12 (Context > Expanded summary cards and daily cache trajectories):** Summary details are collapsed by default hiding both headline numbers and harness Best/Worst; even when expanded, only Best and Worst harnesses appear rather than all 4–6 harnesses side by side with sample sizes
- **Step 13 (Friction > Expanded summary cards and daily correction/friction signals):** All-harness breakdown table (Antigravity CLI and Codex aren't shown in Best/Worst); explicit note explaining why Steered denominator is 538 vs 1.6K
- **Step 14 (Verification > Expanded summary cards and daily verification trajectories):** Sample counts next to each Best/Worst harness rate (e.g., whether Codex app-server's 11.1% is 1/9 tasks) and an all-harness breakdown table
- **Step 15 (Tools > Expanded summary cards):** Per-harness breakdown with both rates and call volumes (so Top absolute recovery time isn't misread against failure rate); Claude Code and Oh-My-Pi omitted from Best/Worst
- **Step 16 (Verification > Codex app-server filtered view in Active days window mode):** Active days indicator on the filter chip and chart header, plus an explanation of why an Active 14d window still shows 11-26..12-10 UTC with idle gaps (whether history ran out or active days are computed globally across all harnesses)
- **Verdict top missing:** Dedicated all-harness side-by-side comparison view (with n sample counts next to every rate) across reliability, friction, caching, and verification; expanded summary cards by default; clearer Active days window-mode feedback and behavior for low-volume harnesses; inline cross-links from hook-based capture routes to the 22.7% Claude Code / 58.0% Oh-My-Pi Hook-OTel parity warnings

## R6: Visible-but-Untouched Chrome (Silence Signal)

- **Untouched nav items:** Glossary, Instruction, Cost
- **Untouched tab on Overview:** Failure trends
- **Untouched tab on Overview:** Cost & drag
- **Untouched tab on Overview:** Daily trajectories
- **Untouched tab on Pipeline:** Jev classifier
- **Untouched tab on Pipeline:** Daily ingest
- **Untouched tab on Pipeline:** Telemetry lookup
- **Untouched tab on Tools:** Error breakdown
- **Untouched tab on Tools:** Tools & MCP
- **Untouched tab on Tools:** Signatures & hosts
- **Untouched tab on Models:** Model & effort mix
- **Untouched tab on Models:** Provider & latency
- **Untouched tab on Models:** Delegation & probes
- **Untouched tab on Context:** Models & cache mix
- **Untouched tab on Context:** Uncached sessions
- **Untouched tab on Friction:** Attribution & regimes
- **Untouched tab on Friction:** Handoffs & tasks
- **Untouched tab on Verification:** Depth & adoption
- **Untouched tab on Verification:** Guardrails & audits
- **Self-reported skipped (verdict):** Overview > Failure trends / Cost & drag / Daily trajectories, Overview > Glossary, Themes > Instruction, Themes > Cost, Health > Pipeline > Jev classifier / Daily ingest / Telemetry lookup

## Action Timeline

1. **[land] Overview > Landing summary and portfolio map** (`/overview`) — `R1=2 R2=2 R3=1 [neutral]` — Overview is framed entirely around projects and quality themes (Portfolio map, Failure trends, Cost & drag, Daily trajectories); top nav only shows Overview, Themes, Health with no obvious Harnesses entry point or calendar/active toggle
2. **[click] Overview > Filter popover** (`/overview`) — `R1=2 R2=2 R3=2 [helpful]` — Clicking "Code generation · 36 projects" reveals Window mode (Calendar days), Harness (All harnesses), Category, Unattributed, and Project filters — useful, though hidden behind a project-only label and only offers single-harness filtering rather than side-by-side comparison
3. **[navigate] Verification > Themes navigation** (`/verification?range=14&bucket_class=code_generation`) — `R1=2 R2=2 R3=2 [neutral]` — Themes left nav lists Verification, Instruction, Tools, Models, Context, Friction, and Cost (no dedicated Harnesses page); the Verification view itself was still showing loading skeletons right after SPA navigation
4. **[navigate] Pipeline > Per-harness health matrix** (`/pipeline?range=14&bucket_class=code_generation`) — `R1=2 R2=3 R3=3 [anchor]` — Per-harness health matrix immediately reveals six harness producers (Oh-My-Pi, Codex app-server/CLI/exec, Claude Code, Antigravity CLI) and three concrete data-confidence red flags: Antigravity CLI Source parity (7d) "Differs", Claude Code Hook-OTel parity at 22.7%, and Oh-My-Pi Hook-OTel parity at 58.0% (Codex CLI is Idle). Coverage cells show different denominators (54 to 64) yet all show green checkmarks even when 59/62 or 52/54, which is slightly puzzling without clicking through.
5. **[click] Pipeline > Per-harness health matrix — Antigravity CLI source parity** (`/pipeline?range=14&bucket_class=code_generation`) — `R1=3 R2=3 R3=3 [anchor]` — Inline expansion clearly shows Antigravity CLI source vs facts counts: 15,362 / 15,541 operations, -9.18M (-0.26%) input token delta, 3.36B / 3.37B cached tokens — a very small discrepancy rather than a major data loss
6. **[click] Pipeline > Per-harness health matrix — Claude Code Hook-OTel parity** (`/pipeline?range=14&bucket_class=code_generation`) — `R1=3 R2=3 R3=3 [anchor]` — Inline detail shows Claude Code has 415 OpenTelemetry sessions and 419 eligible sessions, but only 99 Hook sessions (95 matched, 22.7% parity) — meaning any hook-dependent metric covers less than a quarter of Claude Code sessions!
7. **[navigate] Coverage grid > Signal by harness coverage matrix** (`/pipeline/coverage?range=14&bucket_class=code_generation`) — `R1=3 R2=3 R3=3 [anchor]` — The 65-signal matrix orders non-healthy cells first and distinguishes Healthy, No events (0 in window), and Not applicable. Immediately exposes key blind spots: Lifecycle hook executions is Claude Code-only, Policy refusals is Oh-My-Pi-only, Interrupted tasks is Not applicable on Codex exec (and 0 events on Codex app-server/CLI), and Delegation metrics have 0 events on Codex app-server/exec. Also answers why Pipeline showed 59/62 and 52/54 with green checks — those are 0-event cells rather than unexplained drops.
8. **[click] Coverage grid > Harness summary** (`/pipeline/coverage?range=14&bucket_class=code_generation`) — `R1=3 R2=3 R3=3 [anchor]` — Harness summary gives a crisp per-harness breakdown: 0 unexplained drops anywhere, 100% healthy applicable cells on Oh-My-Pi (64/64, 1 N/A) and Antigravity CLI (62/62, 3 N/A), 98.4% on Claude Code (63/64, 1 No events, 1 N/A) and Codex CLI (61/62, 1 No events, 3 N/A), 95.2% on Codex app-server (59/62, 3 No events, 3 N/A), and 96.3% on Codex exec (52/54, 2 No events, 11 N/A — the biggest set of unemitted signals).
9. **[filter] Coverage grid > Filtered Not applicable signals and Interrupted tasks capture routes** (`/pipeline/coverage?range=14&bucket_class=code_generation&state=not+applicable`) — `R1=3 R2=3 R3=3 [anchor]` — Filtering to "Not applicable" shows all 11 signals with unemitted cells: Codex exec lacks all interactive friction/correction signals (8 Friction/Instruction signals) plus Sidecar judges, Lifecycle hooks, and Policy refusals; Lifecycle hook executions is Claude Code-only; Policy refusals is Oh-My-Pi-only. Expanding Interrupted tasks reveals capture-route asymmetry: Claude Code relies on Activity hooks (4,301 rows — subject to the 22.7% Hook-OTel parity caveat!) while Oh-My-Pi (749 rows) and Antigravity CLI (1,466 rows) use OTel root invoke spans, and Codex app-server/CLI use turn/interrupt RPC spans (0 events in window).
10. **[navigate] Tools > Daily failure trajectories** (`/tools?range=14&bucket_class=code_generation`) — `R1=3 R2=2 R3=1 [neutral]` — Tools shows aggregated all-harness daily trajectories (1.5% explicit tool failure rate, 0.6% environment failure rate, 38.1K root tool calls over 14d), with tabs Daily trends, Error breakdown, Tools & MCP, and Signatures & hosts — no side-by-side harness comparison is visible here without manually slicing via the filter dropdown
11. **[navigate] Models > Daily reliability rates and task volume** (`/models?range=14&bucket_class=code_generation`) — `R1=3 R2=2 R3=1 [neutral]` — Models shows aggregate daily reliability across all harnesses (0.06% root task error, 0.0% delegated error, 100% structural clean across 1,634 root tasks / 214 delegated) with tabs Daily reliability, Model & effort mix, Provider & latency, and Delegation & probes — still no top-level harness comparison table
12. **[expand] Context > Expanded summary cards and daily cache trajectories** (`/context?range=14&bucket_class=code_generation`) — `R1=2 R2=3 R3=2 [anchor]` — Expanding "Show summary details" finally surfaces headline KPIs and Best/Worst harness callouts: Cache cliff rate 8.6% (Best: Antigravity CLI 7.3%, Worst: Oh-My-Pi 19.4%), Cache hit rate 97.5% (Best: Claude Code 97.9%, Worst: Codex app-server 95.6%). Also uncovers a major T2 blind spot: Cache writes are only observed on 32% of tasks (517/1,634) with 4 of 15 UTC days having zero cache-write observations (bars flip from purple writes to blue unsplit after Dec 4).
13. **[expand] Friction > Expanded summary cards and daily correction/friction signals** (`/friction?range=14&bucket_class=code_generation`) — `R1=3 R2=3 R3=2 [anchor]` — Expanding summary details shows Assistant corrections 14.8% (Best: Oh-My-Pi 13.0%, Worst: Claude Code 15.6%) and exposes severe T2 caveats: only 420 / 1,634 tasks (25.7%) are prompt-labelled (with a 3-day gap of zero labelled prompts Dec 6–8 and many <20 prompt days), and Steered uses a denominator of only 538 tasks vs 1.6K for Interrupted (signaling unemitted steers on other harnesses). Still no full 4-harness table showing Antigravity CLI or Codex numbers side by side.
14. **[expand] Verification > Expanded summary cards and daily verification trajectories** (`/verification?range=14&bucket_class=code_generation`) — `R1=3 R2=3 R3=3 [anchor]` — Expanding summary details reveals sharp harness contrasts across all 4 cards: Ended on red checks 0.2% (Best: Antigravity CLI 0.0%, Worst: Codex app-server 11.1%), Verified after edit 47.3% (Best: Oh-My-Pi 82.6%, Worst: Claude Code 34.0%), Post-edit diff 8.2% (Best: Claude Code 10.0%, Worst: Oh-My-Pi 4.3%), Gate bypasses 1.7% (Best: Antigravity CLI 0.0%, Worst: Claude Code 7.1%). Notably, Abandoned red checks peaks at 11.1% on a single low-sample diamond day (Dec 4), and guardrail events (bypasses + Oh-My-Pi-only policy denials) drop to zero after Dec 3 — suggesting harness volume shifted mid-window and making Active window mode essential to check.
15. **[expand] Tools > Expanded summary cards** (`/tools?range=14&bucket_class=code_generation`) — `R1=3 R2=3 R3=2 [helpful]` — Expanding summary details reveals Tool failure rate 1.4% (553/38.3K explicit) with Best: Antigravity CLI 0.9% and Worst: Codex app-server 4.5%, while Antigravity CLI is Top in absolute recovery overhead (19.7 min of 55.9 min total — likely reflecting higher volume rather than higher rate). Again, Claude Code and Oh-My-Pi rates aren't shown without individually filtering.
16. **[filter] Verification > Codex app-server filtered view in Active days window mode** (`/verification?range=14&harness=codex-app-server&bucket_class=code_generation&window_mode=active`) — `R1=1 R2=2 R3=2 [confusing]` — Switching Window mode to Active days updates the URL (window_mode=active) and shows a cryptic "2" badge on the filter button without naming "Active days". Crucially, the date span stays 11-26..12-10 UTC with 6 idle days still shown via Idle bridge and the exact same tiny sample (3/27 root tasks = 11.1% abandoned red; 1/2 edited verified after edit; 2/2 post-edit diff). On the bright side, the guardrail chart explicitly notes "Policy denials: Not applicable" for Codex app-server, and the tiny n=27 / n=2 denominators prove Codex app-server's "Worst 11.1%" callout on the unfiltered view is a small-sample artifact.
