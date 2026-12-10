# Persona UX Review — ben (2026-12-10)

- **Steps logged:** 22 across 5 page(s)
- **Task outcome:** `completed` — Completed T1 and T2 across Overview, Safety, Session, Pipeline, and Coverage grid. Safety's Trends & exposures and Root causes & patterns cleanly quantify 14d vs 30d vs 42d guardrail trends (overall refusal rate loosened from 0.74% prior to 0.56% over 30d and 0.29% over 14d, driven by -82% policy refusals while sandbox denials surged +148% and gate bypasses +54%) and expose Antigravity CLI's refusal/sandbox blind spot in Coverage caveats & About this data. Major friction points: Overview buries Safety in Failure trends and labels falling policy blocks "Resolved / lower is better"; Flagged sessions' "Refusals & blocks" filter hit a "0 of 50 sessions" dead end until scoped to Oh-My-Pi; Policy blocked tool calls lack command-head and rule-ID details; and Coverage grid omits Tool refusals & blocks from Safety while scoring Antigravity CLI 100.0%.
- **Overall step means (0–3):** R1 Comprehension `2.73 (2–3)` · R2 Signal/Confusion `2.27 (0–3)` · R3 Task Fit `2.41 (0–3)`

## Per-Page Summary

| Page          | Steps | Step R1    | Step R2    | Step R3    | Whole-Page R1/R2/R3 | Takeaway                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| ------------- | ----: | ---------- | ---------- | ---------- | ------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Overview      |     3 | 2.33 (2–3) | 2.33 (2–3) | 2.33 (1–3) | 2/2/2               | Overview prioritizes productivity/quality themes (Assistant corrections, Cache cliffs) on landing, while guardrails ("Policy block & bypass rate" under Session Safety) are buried inside the Failure trends tab and framed as "Resolved / lower is better" without separating intended blocks from bypasses or showing harness coverage.                                                                                                                                                                                                                   |
| Safety        |     9 | 2.89 (2–3) | 2.44 (0–3) | 2.67 (0–3) | 3/2/3               | Safety is the core hub for guardrail auditing: Trends & exposures shows the 14d/30d loosening in policy/approval blocks alongside rising sandbox denials and gate bypasses, while Root causes & patterns pinpoints bash (58 policy blocks), exec_command (43 sandbox denials), and apply_patch/Claude Code (quality-gate bypasses). However, Flagged sessions' "Refusals & blocks" filter returned "0 of 50 sessions" (dead end until filtered to a single harness), and Antigravity CLI's blind spot isn't flagged inline on the Models & harnesses table. |
| Session       |     4 | 2.75 (2–3) | 2.00 (1–3) | 2.00 (1–3) | 3/2/2               | Session drill-down cleanly separates Policy blocked calls in the Tool calls outcome filter, but lacks the command head, target path, or policy rule name on blocked rows to diagnose why bash/edit/ask were blocked.                                                                                                                                                                                                                                                                                                                                        |
| Pipeline      |     1 | 3.00 (3–3) | 3.00 (3–3) | 3.00 (3–3) | 3/3/3               | Health / Pipeline clearly flags two underlying platform issues affecting guardrails: a severe Claude Code Hook-OTel parity gap (29.3%) and minor sanitization leaks (home paths and >160 char status strings).                                                                                                                                                                                                                                                                                                                                              |
| Coverage grid |     5 | 2.60 (2–3) | 2.00 (1–3) | 2.20 (1–3) | 3/2/2               | Coverage grid makes Signal × Harness gaps scannable, revealing Policy refusals (Oh-My-Pi only) and Lifecycle hook executions (Claude Code only) under Verification, and showing Antigravity CLI at 100% healthy despite omitting refusal/sandbox telemetry.                                                                                                                                                                                                                                                                                                 |

## Per-Area Breakdown (No Page-Level Averaging Loss)

| Page          | Area | Visits | R1         | R2         | R3         | Utilities                        |
| ------------- | ---- | -----: | ---------- | ---------- | ---------- | -------------------------------- |
| Coverage grid | Page |      5 | 2.60 (2–3) | 2.00 (1–3) | 2.20 (1–3) | anchor:2, confusing:1, helpful:2 |
| Overview      | Page |      3 | 2.33 (2–3) | 2.33 (2–3) | 2.33 (1–3) | anchor:1, helpful:1, neutral:1   |
| Pipeline      | Page |      1 | 3.00 (3–3) | 3.00 (3–3) | 3.00 (3–3) | anchor:1                         |
| Safety        | Page |      9 | 2.89 (2–3) | 2.44 (0–3) | 2.67 (0–3) | anchor:7, dead_end:1, helpful:1  |
| Session       | Page |      4 | 2.75 (2–3) | 2.00 (1–3) | 2.00 (1–3) | anchor:1, confusing:1, helpful:2 |

## R5: High-Value Anchors (Keep & Replicate)

- **Health > Pipeline Hook-OTel parity & Sanitization audit** — 0 visit(s), 0 anchor tag(s), cited in verdict (R1 —, R2 —, R3 —)
- **Overview > Failure trends > Policy block & bypass rate row** — 0 visit(s), 0 anchor tag(s), cited in verdict (R1 —, R2 —, R3 —)
- **Safety > Coverage caveats banner & About this data per-harness notes** — 0 visit(s), 0 anchor tag(s), cited in verdict (R1 —, R2 —, R3 —)
- **Safety > Root causes & patterns (Tools & commands, Task types, Models & harnesses)** — 0 visit(s), 0 anchor tag(s), cited in verdict (R1 —, R2 —, R3 —)
- **Safety > Trends & exposures daily guardrail & volume charts** — 0 visit(s), 0 anchor tag(s), cited in verdict (R1 —, R2 —, R3 —)
- **Safety > Page** — 9 visit(s), 7 anchor tag(s) (R1 2.89, R2 2.44, R3 2.67)
- **Coverage grid > Page** — 5 visit(s), 2 anchor tag(s) (R1 2.6, R2 2.0, R3 2.2)
- **Session > Page** — 4 visit(s), 1 anchor tag(s) (R1 2.75, R2 2.0, R3 2.0)
- **Overview > Page** — 3 visit(s), 1 anchor tag(s) (R1 2.33, R2 2.33, R3 2.33)
- **Pipeline > Page** — 1 visit(s), 1 anchor tag(s) (R1 3.0, R2 3.0, R3 3.0)

## Weak Spots & Confusion Points

- **Step 9 (Safety > Page)** [`dead_end`, R1=2 R2=0 R3=0]:
- **Step 14 (Session > Page)** [`confusing`, R1=2 R2=1 R3=1]:
- **Step 19 (Coverage grid > Page)** [`confusing`, R1=2 R2=1 R3=1]:

## R4: Missing / Unreachable Capabilities

- **Step 1 (Overview > Page):** Top-level guardrail/policy block rate or coverage warning per harness on Overview.
- **Step 2 (Overview > Page):** Harness breakdown inline in the Failure trends row so I know which harnesses contribute to those 41.4K calls / 119 blocks without drilling down.
- **Step 3 (Overview > Page):** Separation of policy blocks vs bypasses, and exact raw counts in the prior 42d label here.
- **Step 4 (Safety > Page):** Need to inspect the top summary cards, charts, and harness coverage details on /safety.
- **Step 5 (Safety > Page):** None on this summary; still need to see which 1/6 harness is missing Tool refusals & blocks and what specific workflows/commands trip them.
- **Step 6 (Safety > Page):** Head-to-head per-harness comparison table (each harness side-by-side) rather than only "Top harness" per signal row.
- **Step 7 (Safety > Page):** Subcommand breakdown inside bash/exec_command refusals, and inline "not emitted" indicator on Antigravity CLI's 0 refusals cell in Models & harnesses.
- **Step 8 (Safety > Page):** None here; ready to filter to Refusals & blocks to inspect the exact sessions/workflows tripping guardrails.
- **Step 9 (Safety > Page):** Server-side category filtering on Flagged sessions so filtering by "Refusals & blocks" actually returns the refusal/sandbox-denial sessions instead of 0 of 50.
- **Step 10 (Safety > Page):** Should not require scoping the entire page to one harness just to see refusal sessions under Flagged sessions.
- **Step 11 (Session > Page):** Safety/policy-block callout badge on the Session header or Turn trajectory timeline when coming from Safety.
- **Step 12 (Session > Page):** None here; filtering to "Policy blocked" next to inspect the exact blocked commands.
- **Step 13 (Session > Page):** Command head / blocked reason in the summary row itself.
- **Step 14 (Session > Page):** Blocked command head/target and policy rule ID/reason inside Policy blocked tool call rows.
- **Step 15 (Safety > Page):** None on counts; switching to Trends & exposures next to see the 30d daily curve.
- **Step 16 (Safety > Page):** Per-harness stacked line or toggle on the daily refusal chart, and clarification of whether non-emitting harnesses are excluded from the refusal-rate denominator.
- **Step 17 (Pipeline > Page):** None on Pipeline overview; navigating to Coverage grid next to inspect per-harness guardrail signal coverage.
- **Step 18 (Coverage grid > Page):** None so far.
- **Step 19 (Coverage grid > Page):** Tool refusals & blocks row (and its 5/6 harness caveats / Antigravity CLI non-emission) in the Safety coverage matrix.
- **Step 20 (Coverage grid > Page):** Consistent grouping of all guardrail signals (Policy refusals, Approval rejections, Sandbox denials, Gate bypasses) under Safety in the Coverage matrix.
- **Step 21 (Coverage grid > Page):** Coverage matrix rows for Tool refusals & blocks / Approval rejections / Sandbox denials under Safety, and a clear distinction between "not supported by harness" vs "telemetry gap".
- **Step 22 (Coverage grid > Page):** Separate "Uninstrumented / not emitted" guardrail column or penalty in Harness summary so blind spots are unmistakable.
- **Verdict top missing:** Server-side filtering on Safety > Flagged sessions (fixing "0 of 50 sessions" on Refusals & blocks), Command head, target path, and policy rule ID on Policy blocked rows in /session and Safety, Subcommand breakdown for bash policy refusals and exec_command sandbox denials, Tool refusals & blocks / Approval rejections / Sandbox denials rows under Safety in Coverage grid, Distinguishing intended policy blocks from gate bypasses on Overview instead of "Resolved / lower is better", Fix Guardrail friction card "74 policy" text clipping ("y · 4 reject · 43 sandbox")

## R6: Visible-but-Untouched Chrome (Silence Signal)

- **Untouched nav items:** Themes, Health, Verification, Instruction, Tools, Models, Context, Friction, Cost, Summary, Glossary
- **Untouched tab on Overview:** Failure trends
- **Untouched tab on Overview:** Cost & drag
- **Untouched tab on Overview:** Daily trajectories
- **Untouched tab on Safety:** Safety events
- **Untouched tab on Session:** Usage & models
- **Untouched tab on Session:** Tool calls
- **Untouched tab on Session:** User signals
- **Untouched tab on Pipeline:** Jev classifier
- **Untouched tab on Pipeline:** Daily ingest
- **Untouched tab on Pipeline:** Telemetry lookup
- **Untouched tab on Coverage grid:** Harness summary
- **Self-reported skipped (verdict):** Overview > Portfolio map, Overview > Cost & drag, Overview > Daily trajectories, Glossary, Safety > PII / email sub-filter

## Action Timeline

1. **[land] Overview > Page** (``) — `R1=2 R2=2 R3=1 [neutral]` —
2. **[click] Overview > Page** (``) — `R1=3 R2=3 R3=3 [anchor]` —
3. **[expand] Overview > Page** (``) — `R1=2 R2=2 R3=3 [helpful]` —
4. **[navigate] Safety > Page** (``) — `R1=3 R2=3 R3=3 [anchor]` —
5. **[expand] Safety > Page** (``) — `R1=3 R2=3 R3=3 [anchor]` —
6. **[scroll] Safety > Page** (``) — `R1=3 R2=3 R3=3 [anchor]` —
7. **[click] Safety > Page** (``) — `R1=3 R2=2 R3=3 [anchor]` —
8. **[click] Safety > Page** (``) — `R1=3 R2=3 R3=3 [anchor]` —
9. **[filter] Safety > Page** (``) — `R1=2 R2=0 R3=0 [dead_end]` —
10. **[filter] Safety > Page** (``) — `R1=3 R2=3 R3=3 [helpful]` —
11. **[navigate] Session > Page** (``) — `R1=3 R2=2 R3=2 [helpful]` —
12. **[click] Session > Page** (``) — `R1=3 R2=3 R3=3 [anchor]` —
13. **[filter] Session > Page** (``) — `R1=3 R2=2 R3=2 [helpful]` —
14. **[expand] Session > Page** (``) — `R1=2 R2=1 R3=1 [confusing]` —
15. **[filter] Safety > Page** (``) — `R1=3 R2=2 R3=3 [anchor]` —
16. **[click] Safety > Page** (``) — `R1=3 R2=3 R3=3 [anchor]` —
17. **[navigate] Pipeline > Page** (``) — `R1=3 R2=3 R3=3 [anchor]` —
18. **[navigate] Coverage grid > Page** (``) — `R1=3 R2=3 R3=3 [anchor]` —
19. **[filter] Coverage grid > Page** (``) — `R1=2 R2=1 R3=1 [confusing]` —
20. **[search] Coverage grid > Page** (``) — `R1=2 R2=2 R3=3 [anchor]` —
21. **[filter] Coverage grid > Page** (``) — `R1=3 R2=2 R3=2 [helpful]` —
22. **[click] Coverage grid > Page** (``) — `R1=3 R2=2 R3=2 [helpful]` —
