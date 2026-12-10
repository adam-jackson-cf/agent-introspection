# Empirical Persona UX Review Aggregate (9 runs, 3 personas)

- **Total runs:** 9 across 3 personas (144 steps)
- **Task outcomes:** completed:3, partial:6
- **Overall step means (0–3):** R1 `2.35` · R2 `1.97` · R3 `2.09`

## Per-Persona Stability Across Trials

| Persona | Trials | Steps | Outcomes               | R1 Mean (Range)  | R2 Mean (Range)  | R3 Mean (Range)  |
| ------- | -----: | ----: | ---------------------- | ---------------- | ---------------- | ---------------- |
| ben     |      3 |    58 | completed:1, partial:2 | 2.73 (2.63–2.82) | 2.05 (1.94–2.27) | 2.19 (1.94–2.41) |
| maya    |      3 |    47 | completed:2, partial:1 | 2.32 (2.19–2.44) | 2.00 (1.94–2.07) | 2.13 (1.88–2.44) |
| rachel  |      3 |    39 | partial:3              | 1.82 (1.73–1.93) | 1.75 (1.4–2.0)   | 1.83 (1.5–2.07)  |

## Per-Page Empirical Scorecard

| Page                                     | Runs | Steps | Weak Steps (%) | R1 Mean | R2 Mean | R3 Mean |
| ---------------------------------------- | ---: | ----: | -------------: | ------: | ------: | ------: |
| Overview                                 |    6 |    11 |      2 (18.2%) |    2.09 |    1.91 |    1.36 |
| Session                                  |    6 |    16 |      9 (56.2%) |    2.50 |    1.56 |    1.38 |
| Safety                                   |    5 |    33 |      9 (27.3%) |    2.52 |    2.09 |    2.45 |
| Pipeline                                 |    3 |     4 |      2 (50.0%) |    2.00 |    2.50 |    2.50 |
| Coverage grid                            |    2 |     8 |      2 (25.0%) |    2.62 |    2.00 |    2.12 |
| Overview (Failure trends)                |    2 |     3 |       0 (0.0%) |    2.00 |    2.00 |    1.67 |
| Overview / Summary                       |    2 |     3 |      1 (33.3%) |    2.00 |    1.67 |    1.00 |
| Safety (Flagged sessions)                |    2 |     5 |      1 (20.0%) |    2.80 |    2.20 |    2.40 |
| Safety (Root causes & patterns)          |    2 |     4 |       0 (0.0%) |    2.75 |    2.25 |    2.75 |
| Session (Tool calls)                     |    2 |     3 |      2 (66.7%) |    2.33 |    1.67 |    1.33 |
| Themes / Safety (Flagged sessions)       |    2 |     4 |       0 (0.0%) |    2.75 |    2.75 |    3.00 |
| Themes / Safety (Root causes & patterns) |    2 |     3 |      1 (33.3%) |    2.00 |    1.67 |    2.67 |
| Themes / Verification                    |    2 |     2 |       0 (0.0%) |    2.00 |    2.00 |    2.00 |
| Verification                             |    2 |     2 |       0 (0.0%) |    2.00 |    2.50 |    2.00 |
| Coverage grid (Coverage matrix)          |    1 |     4 |      3 (75.0%) |    2.25 |    1.25 |    2.00 |
| Coverage grid (Harness summary)          |    1 |     1 |       0 (0.0%) |    3.00 |    2.00 |    2.00 |
| Glossary                                 |    1 |     3 |      1 (33.3%) |    1.67 |    2.67 |    2.67 |
| Health / Overview (Pipeline)             |    1 |     2 |      1 (50.0%) |    1.50 |    2.50 |    2.50 |
| Instruction                              |    1 |     2 |       0 (0.0%) |    2.50 |    2.50 |    2.50 |
| Overview / Session                       |    1 |     1 |     1 (100.0%) |    2.00 |    1.00 |    1.00 |
| Overview / Session (Tool calls)          |    1 |     2 |     2 (100.0%) |    2.00 |    1.00 |    0.50 |
| Overview Summary                         |    1 |     3 |      1 (33.3%) |    2.00 |    1.67 |    1.33 |
| Safety (Trends & exposures)              |    1 |     4 |       0 (0.0%) |    3.00 |    2.75 |    3.00 |
| Session (Turn trajectory)                |    1 |     1 |       0 (0.0%) |    3.00 |    2.00 |    2.00 |
| Session (User signals)                   |    1 |     1 |       0 (0.0%) |    2.00 |    2.00 |    2.00 |
| Session Drill-down                       |    1 |     1 |     1 (100.0%) |    2.00 |    1.00 |    1.00 |
| Session Drill-down (Tool calls)          |    1 |     2 |      1 (50.0%) |    2.00 |    1.50 |    1.50 |
| Session Drill-down (User signals)        |    1 |     1 |       0 (0.0%) |    2.00 |    2.00 |    2.00 |
| Themes (Verification)                    |    1 |     1 |       0 (0.0%) |    2.00 |    2.00 |    1.00 |
| Themes / Instruction                     |    1 |     1 |       0 (0.0%) |    2.00 |    2.00 |    2.00 |
| Themes / Instruction (Projects)          |    1 |     1 |       0 (0.0%) |    3.00 |    3.00 |    3.00 |
| Themes / Safety                          |    1 |     1 |       0 (0.0%) |    2.00 |    2.00 |    3.00 |
| Themes / Safety (Trends & exposures)     |    1 |     6 |       0 (0.0%) |    2.50 |    2.00 |    3.00 |
| Themes · Safety                          |    1 |     5 |      2 (40.0%) |    1.60 |    1.40 |    2.00 |

## R5: Top Proven Anchors (By Distinct Personas & Runs)

- **Safety > Root causes & patterns (Models & harnesses + Tools & commands)** — 3 persona(s) / 4 run(s) (verdict cites: 3, R1=2.0 R2=2.0 R3=3.0) [ben, maya, rachel]
- **Safety > Page** — 2 persona(s) / 3 run(s) (verdict cites: 0, R1=2.59 R2=2.08 R3=2.33) [ben, maya]
- **Verdict > Safety Root causes & patterns (Tools & commands, Projects, Models & harnesses)** — 2 persona(s) / 2 run(s) (verdict cites: 2, R1=None R2=None R3=None) [ben, rachel]
- **Safety (Flagged sessions) > Page** — 2 persona(s) / 2 run(s) (verdict cites: 0, R1=2.83 R2=2.33 R3=2.5) [ben, maya]
- **Safety (Root causes & patterns) > Page** — 2 persona(s) / 2 run(s) (verdict cites: 0, R1=2.75 R2=2.25 R3=2.75) [ben, maya]
- **Themes / Safety (Flagged sessions) > Page** — 2 persona(s) / 2 run(s) (verdict cites: 0, R1=2.5 R2=2.5 R3=3.0) [maya, rachel]
- **Themes / Safety (Root causes & patterns) > Page** — 2 persona(s) / 2 run(s) (verdict cites: 0, R1=2.25 R2=1.75 R3=2.75) [maya, rachel]
- **Verdict > Root causes & patterns (Projects, Tools & commands, Models & harnesses)** — 1 persona(s) / 3 run(s) (verdict cites: 3, R1=None R2=None R3=None) [maya]
- **Verdict > Safety signals by category & surface table** — 1 persona(s) / 2 run(s) (verdict cites: 2, R1=None R2=None R3=None) [maya]
- **Coverage grid > Page** — 1 persona(s) / 2 run(s) (verdict cites: 0, R1=2.63 R2=2.0 R3=2.1) [ben]
- **Overview > Page** — 1 persona(s) / 2 run(s) (verdict cites: 0, R1=2.42 R2=2.17 R3=1.92) [ben]
- **Glossary > Secret exposures expanded harness matrix** — 1 persona(s) / 1 run(s) (verdict cites: 1, R1=1.0 R2=3.0 R3=3.0) [rachel]
- **Health > Pipeline > Hook-OTel parity drill-down** — 1 persona(s) / 1 run(s) (verdict cites: 1, R1=None R2=None R3=None) [rachel]
- **Health > Pipeline Hook-OTel parity & Sanitization audit** — 1 persona(s) / 1 run(s) (verdict cites: 1, R1=None R2=None R3=None) [ben]
- **Overview > Failure trends (Policy block & bypass rate + Gate bypasses entry points)** — 1 persona(s) / 1 run(s) (verdict cites: 1, R1=None R2=None R3=None) [ben]
- **Overview > Failure trends > Policy block & bypass rate row** — 1 persona(s) / 1 run(s) (verdict cites: 1, R1=None R2=None R3=None) [ben]
- **Safety > Coverage caveats banner & About this data per-harness notes** — 1 persona(s) / 1 run(s) (verdict cites: 1, R1=None R2=None R3=None) [ben]
- **Safety > Session safety highlights & Trends & exposures tab** — 1 persona(s) / 1 run(s) (verdict cites: 1, R1=1.0 R2=2.0 R3=2.0) [rachel]
- **Safety > Summary cards + Expand summary details (14d vs 42d delta + pol/rej/sbx breakdown)** — 1 persona(s) / 1 run(s) (verdict cites: 1, R1=None R2=None R3=None) [ben]
- **Safety > Trends & exposures (Daily guardrails & sensitive access normalized against daily tool-call volume)** — 1 persona(s) / 1 run(s) (verdict cites: 1, R1=None R2=None R3=None) [ben]
- **Safety > Trends & exposures daily guardrail & volume charts** — 1 persona(s) / 1 run(s) (verdict cites: 1, R1=None R2=None R3=None) [ben]
- **Verdict > Daily exposures Rate/volume + Event counts + volume strip** — 1 persona(s) / 1 run(s) (verdict cites: 1, R1=None R2=None R3=None) [maya]
- **Verdict > Daily guardrails & sensitive access vs Daily activity volume charts** — 1 persona(s) / 1 run(s) (verdict cites: 1, R1=None R2=None R3=None) [ben]
- **Verdict > Flagged sessions Secrets family filter pill** — 1 persona(s) / 1 run(s) (verdict cites: 1, R1=None R2=None R3=None) [maya]
- **Verdict > Flagged sessions Secrets filter & metadata-only trigger chips** — 1 persona(s) / 1 run(s) (verdict cites: 1, R1=None R2=None R3=None) [maya]

## Top Weak & Confusing Hotspots (R1<=1, R2<=1, or confusing/dead_end)

- **Safety > Page** — 5 step(s) across 2 persona(s) [ben, maya]: Returns `0 of 50 sessions` ("No flagged sessions match the current filter") despite 485 Tool refusals & blocks in the 30d window. The family pill appears to filter only the pre-capped 50 secret/PII sessions rather than fetching refusal sessions.
- **Coverage grid (Coverage matrix) > Page** — 3 step(s) across 1 persona(s) [ben]: With all 6 harnesses shown and View=Safety, the matrix lists only 3 signals (PII/email exposures, Secret exposures, Sensitive file & command access) — all 6/6 Healthy. "Tool refusals & blocks" (which Safety flagged as 5/6 harnesses) is absent from the Safety filter here!
- **Session > Page** — 3 step(s) across 2 persona(s) [ben, maya]: Shows 16 failed calls (`Other error`, `Test or lint`, `Runtime or syntax`) with no guardrail/safety indicator; successful sensitive-access or gate-bypass calls aren't surfaced separately.
- **Coverage grid > Page** — 2 step(s) across 1 persona(s) [ben]: Only 3 Safety signals appear (`PII / email exposures`, `Secret exposures`, `Sensitive file & command access`), all 6/6 Healthy. `Tool refusals & blocks` (flagged as `5/6 harnesses` on the Safety page) is completely absent from the Safety coverage matrix.
- **Overview > Page** — 2 step(s) across 2 persona(s) [maya, rachel]: Overview opens on agent reliability and token cost (Assistant corrections, Cache cliffs, Verification, 6-pillar radar) with no visible security, secret, or credential signal; also unclear what "14d vs. prior 42d" baseline means or why "Code generation · 36 in category" is pre-selected.
- **Overview / Session (Tool calls) > Page** — 2 step(s) across 1 persona(s) [rachel]: Lists 24 tool calls (git diff, git status, rg, cat, sed), all Succeeded, with duplicate-looking entries at identical timestamps (Shell command vs Exec). Zero safety flags or badges appear on any row.
- **Session > Tool calls tab** — 2 step(s) across 1 persona(s) [rachel]: The Tool calls table lists 44 git diff, git status, git show, rg, and sed commands (all Succeeded), and expanding a row only shows "Action kind: Explore read" and "Task ID". None of the rows indicate which call fired a safety trigger.
- **Session (Tool calls) > Page** — 2 step(s) across 1 persona(s) [maya]: Lists 44 succeeded tool calls (git diff, git status, git show, sed) around 08:59-09:00 UTC, showing the agent was reviewing git diffs/commits, but there is no safety flag column or badge indicating which of these 44 tool calls actually leaked the Prefixed API key, Inline secret, or Bearer auth.
- **Glossary > Secret exposures expanded harness matrix** — 1 step(s) across 1 persona(s) [rachel]: The expanded table reveals that only Codex tools scan tool outputs for secrets; Claude Code and Oh-My-Pi skip tool outputs (only scanning prompts and tool inputs/errors), and Antigravity CLI only scans prompts. This major blind spot wasn't flagged on the Safety page itself. Still packed with telemetry jargon ("OTel", "PreToolUse hooks", "log-selection sanitization policy").
- **Health / Overview (Pipeline) > Page** — 1 step(s) across 1 persona(s) [rachel]: Top banner says "24/24 loaders on schedule · 5/5 harness parity checks aligned · 0 sanitization violations", yet the Parity checks card has a red-dot "Hook gap" badge and Per-harness health matrix flags Hook-OTel parity at 55.2% (Oh-My-Pi) and 23.1% (Claude Code). Also shows "Coverage cells (applicable)" 55/57 to 67/67 and "Sanitization audit" (Spans, Logs, Hook events, SigNoz hook logs).
- **Overview / Session > Page** — 1 step(s) across 1 persona(s) [rachel]: Session drill-down opens on Turn trajectory showing Turn outcomes "Clean", Tool reliability "0.0% fail rate", and "15 user signals", completely dropping the safety context (11 triggers: Prefixed API key, Email address, Inline secret / password) from Flagged sessions. Also top nav breadcrumb switches to "Overview / Session" even though I came from Themes / Safety.
- **Overview / Summary > Page** — 1 step(s) across 1 persona(s) [maya]: Shows quality/cost highlights (Assistant corrections, Cache cliffs) and a scatter/radar filtered to "Code generation · 36 in category"; no credential or secret-leakage signal is visible on the landing view, though a "Themes" top-nav link and a "Baseline: 14d vs. prior 42d" badge (unclear what 42d baseline means) are present.
- **Overview Summary > Page** — 1 step(s) across 1 persona(s) [rachel]:
- **Pipeline > Health summary & Harness matrix** — 1 step(s) across 1 persona(s) [rachel]: The top summary claims "5/5 harness parity checks aligned · 0 sanitization violations", yet Parity checks carries a "Hook gap" button and the matrix shows "Hook-OTel parity" at 55.2% for Oh-My-Pi and 23.1% for Claude Code. The contrast between "Healthy / 5/5 aligned" and a 23.1% hook-OTel parity number is confusing without knowing what OTel or hooks mean.
- **Pipeline > Per-harness pipeline health matrix (Hook-OTel parity)** — 1 step(s) across 1 persona(s) [rachel]: Expanding the cell shows 323 of 425 Claude Code sessions are "OTel-only (no hooks)" and only 98 (23.1%) match. That means ~76% of Claude Code sessions lack hook coverage, directly undermining trust in Claude Code's 0-secret counts from the Safety view.
- **Safety > Flagged sessions tab** — 1 step(s) across 1 persona(s) [rachel]: The table displays 50 flagged sessions with filter pills (Secrets, PII / email, Refusals & blocks, Sensitive access) and a search box. Every visible row has "—" for Context, the triggers header says "Triggers (metadata only)", and one "CLI Basic auth (-u)" entry runs against "scb-wave3-mocked-http-dir" (likely a test mock). Several Review sessions in enaible-analyzers flag multiple secret types during "exec_command · git".
- **Safety > Session safety highlights & Trends & exposures tab** — 1 step(s) across 1 persona(s) [rachel]: The Safety page shows 122 secret exposures (2.95/1k calls), 453 PII/email exposures (Rising), 121 tool refusals & blocks (coverage caveat: 5/6 harnesses), and 96 sensitive accesses. A breakdown table highlights Quality-gate bypass (86 events, Rising, oh-my-pi-config), Inline secret / password, Prefixed API key, and CLI Basic auth (-u), alongside cryptic abbreviations like "74 pol · 4 rej · 43 sbx".
- **Safety > Session safety highlights (expanded details)** — 1 step(s) across 1 persona(s) [maya]: Expanding summary details shows Credential leakage "14d vs 42d: 122 vs 132.3/14d prior", "Top repo: enaible-analyzers (43)", and "Surfaces: 2 prompt · 573 tool I/O"; however 2 + 573 = 575 equals Secrets (122) + PII (453) combined rather than Secret exposures alone, and "Stable" appears to reflect raw count (122 vs 132.3) rather than the per-1k-calls rate (2.95 vs 2.10/1k)
- **Safety > Time range presets (90d) and Daily exposures rate chart** — 1 step(s) across 1 persona(s) [maya]: Over 90d, Secret exposures total 600 (2.05 / 1k calls across 292.7K calls / 5,010 tasks) vs 2.95 / 1k in the last 14d; however a single Sep 23 outlier at 625/1k stretches the y-axis to 1000/1k and flattens the entire Oct–Dec trendline, while the 90d tooltip remains open covering the Credential leakage badge
- **Safety (Flagged sessions) > Page** — 1 step(s) across 1 persona(s) [ben]: Clicking "Refusals & blocks" shows "0 of 50 sessions — No flagged sessions match the current filter" even though the KPI card directly above reports 485 Tool refusals & blocks in this exact 30d window. Clearly the 50-session cap is applied before filtering (dominated by Secrets/PII sessions), making Refusals & blocks undiscoverable here.
- **Session > Session drill-down landing (Turn trajectory)** — 1 step(s) across 1 persona(s) [rachel]: Session page loads on "Turn trajectory" showing green/healthy cards: "Clean (healthy)", "High cache (healthy)", "0.0% fail rate", and "15 user signals", with Turn 1 "Clean accepted". There is no Safety summary, badge, or mention of the 11 flagged safety events anywhere on the landing view.
- **Session > Session header, highlights, and Turn trajectory** — 1 step(s) across 1 persona(s) [maya]: Session drill-down shows Harness Codex exec, Project enaible-analyzers, Started 2026-12-04 08:59 UTC, 1 turn (44 tool calls, 1.1M tokens); however the highlight cards mark it "Clean" with zero Safety tab or mention of the 8 secret/PII triggers that sent me here
- **Session > Session overview & Turn trajectory tab** — 1 step(s) across 1 persona(s) [rachel]: The Session drill-down shows no safety alerts or mention of the 4 safety triggers from Flagged sessions—its highlight cards all read "Clean" or "High cache". Breadcrumb resets to "Overview / Session".
- **Session > Tool calls row expansion (git diff & git show)** — 1 step(s) across 1 persona(s) [maya]: Expanding "git diff" and "git show" rows only reveals "Action kind: Explore read" and "Task ID: 01a2…1f59"—no file path, git ref, surface (arguments vs output), or safety-event flag, so I can tell the agent was doing read-only git/rg/sed inspection during a code review, but not which exact call or file leaked secrets
- **Session Drill-down > Page** — 1 step(s) across 1 persona(s) [maya]: Lands on "Overview / Session" with "Clean" turn/tool badges and zero safety indicators—no Safety banner, no leaked-secret badge, and no Safety tab—even though I navigated directly from a Secrets-flagged session with 11 safety events.

## R4: Missing Capabilities Count by Page

- **Safety:** 32 logged gap(s) across 3 persona(s) [ben, maya, rachel]
- **Session:** 16 logged gap(s) across 3 persona(s) [ben, maya, rachel]
- **Overview:** 11 logged gap(s) across 3 persona(s) [ben, maya, rachel]
- **Coverage grid:** 8 logged gap(s) across 1 persona(s) [ben]
- **Themes / Safety (Trends & exposures):** 6 logged gap(s) across 1 persona(s) [maya]
- **Safety (Flagged sessions):** 5 logged gap(s) across 2 persona(s) [ben, maya]
- **Themes · Safety:** 5 logged gap(s) across 1 persona(s) [rachel]
- **Coverage grid (Coverage matrix):** 4 logged gap(s) across 1 persona(s) [ben]
- **Pipeline:** 4 logged gap(s) across 2 persona(s) [ben, rachel]
- **Safety (Root causes & patterns):** 4 logged gap(s) across 2 persona(s) [ben, maya]
- **Safety (Trends & exposures):** 4 logged gap(s) across 1 persona(s) [ben]
- **Glossary:** 3 logged gap(s) across 1 persona(s) [rachel]
- **Overview (Failure trends):** 3 logged gap(s) across 2 persona(s) [ben, maya]
- **Overview / Summary:** 3 logged gap(s) across 2 persona(s) [maya, rachel]
- **Overview Summary:** 3 logged gap(s) across 1 persona(s) [rachel]
- **Session (Tool calls):** 3 logged gap(s) across 2 persona(s) [ben, maya]
- **Themes / Safety (Flagged sessions):** 3 logged gap(s) across 2 persona(s) [maya, rachel]
- **Themes / Safety (Root causes & patterns):** 3 logged gap(s) across 2 persona(s) [maya, rachel]
- **Health / Overview (Pipeline):** 2 logged gap(s) across 1 persona(s) [rachel]
- **Instruction:** 2 logged gap(s) across 1 persona(s) [rachel]
- **Overview / Session (Tool calls):** 2 logged gap(s) across 1 persona(s) [rachel]
- **Session Drill-down (Tool calls):** 2 logged gap(s) across 1 persona(s) [maya]
- **Themes / Verification:** 2 logged gap(s) across 2 persona(s) [maya, rachel]
- **Verification:** 2 logged gap(s) across 2 persona(s) [maya, rachel]
- **Coverage grid (Harness summary):** 1 logged gap(s) across 1 persona(s) [ben]
- **Overview / Session:** 1 logged gap(s) across 1 persona(s) [rachel]
- **Session (Turn trajectory):** 1 logged gap(s) across 1 persona(s) [ben]
- **Session (User signals):** 1 logged gap(s) across 1 persona(s) [maya]
- **Session Drill-down:** 1 logged gap(s) across 1 persona(s) [maya]
- **Session Drill-down (User signals):** 1 logged gap(s) across 1 persona(s) [maya]
- **Themes (Verification):** 1 logged gap(s) across 1 persona(s) [maya]
- **Themes / Instruction:** 1 logged gap(s) across 1 persona(s) [rachel]
- **Themes / Instruction (Projects):** 1 logged gap(s) across 1 persona(s) [rachel]
- **Themes / Safety:** 1 logged gap(s) across 1 persona(s) [rachel]

## R6: Most Frequently Untouched Visible Chrome

- **Nav items:** Health (6), Tools (6), Models (6), Context (6), Friction (6), Cost (6), Glossary (5), Instruction (4), Themes (3), Summary (3), Verification (3), Coverage grid (2), Overview, Themes, Health (1), sidebar: Summary, Glossary (1), sidebar: Verification, Instruction, Tools, Models, Context, Friction, Cost, Safety (1)
- **Tabs:** Overview>Failure trends (6), Overview>Cost & drag (6), Overview>Daily trajectories (6), Session>Usage & models (6), Session>User signals (5), Session>Tool calls (3), Safety>Root causes & patterns (2), Safety>Flagged sessions (2), Pipeline>Jev classifier (2), Pipeline>Daily ingest (2), Pipeline>Telemetry lookup (2), Coverage grid>Harness summary (2), Safety (Trends & exposures)>Root causes & patterns (1), Safety (Trends & exposures)>Flagged sessions (1), Session (Turn trajectory)>Usage & models (1)
