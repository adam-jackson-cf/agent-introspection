# Persona UX Review — maya (2026-12-10)

- **Steps logged:** 15 across 4 page(s)
- **Task outcome:** `partial` — Safety gives AppSec strong portfolio triage—separating Secret exposures from PII/email noise, pinpointing Codex exec Review workflows in enaible/enaible-analyzers/slop-code-bench, and showing bursty rate-vs-volume trends—but Session drill-down drops all safety context ("Clean") and Safety cards/notes leak schema jargon and count-vs-rate mismatches.
- **Overall step means (0–3):** R1 Comprehension `2.33 (2–3)` · R2 Signal/Confusion `2.07 (1–3)` · R3 Task Fit `2.07 (1–3)`

## Per-Page Summary

| Page         | Steps | Step R1    | Step R2    | Step R3    | Whole-Page R1/R2/R3 | Takeaway                                                                                                                                                                                                                                                  |
| ------------ | ----: | ---------- | ---------- | ---------- | ------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Overview     |     2 | 2.00 (2–2) | 2.00 (2–2) | 1.00 (1–1) | 2/2/1               | Overview surfaces quality, friction, and token-cost metrics well, but offers zero signposting toward secret or PII leakage triage                                                                                                                         |
| Verification |     1 | 2.00 (2–2) | 3.00 (3–3) | 2.00 (2–2) | 2/3/2               | Landing on Verification immediately exposed the Safety sub-view in the left sidebar                                                                                                                                                                       |
| Safety       |     8 | 2.38 (2–3) | 2.12 (1–3) | 2.75 (2–3) | 2/2/3               | Safety cleanly separates real secret exposures from email/PII noise, maps repos/tools/harnesses, and surfaces flagged sessions—though internal schema jargon (select_logs.sql, codex.tool_result) and raw-count-vs-rate badge mismatches muddy confidence |
| Session      |     4 | 2.50 (2–3) | 1.75 (1–2) | 1.25 (1–2) | 2/1/1               | Session drill-down confirms the agent's macro workflow (config-approved read-only git diff/show/rg/sed during a Review turn), but hides the very safety triggers that brought me from Safety -> Flagged sessions and labels the session "Clean"           |

## Per-Area Breakdown (No Page-Level Averaging Loss)

| Page         | Area                                                                                | Visits | R1         | R2         | R3         | Utilities   |
| ------------ | ----------------------------------------------------------------------------------- | -----: | ---------- | ---------- | ---------- | ----------- |
| Overview     | Portfolio Overview Summary                                                          |      1 | 2.00 (2–2) | 2.00 (2–2) | 1.00 (1–1) | neutral:1   |
| Overview     | Scope filters popover                                                               |      1 | 2.00 (2–2) | 2.00 (2–2) | 1.00 (1–1) | neutral:1   |
| Safety       | Daily exposures & volume context (About the data & How to read popovers)            |      1 | 2.00 (2–2) | 2.00 (2–2) | 3.00 (3–3) | helpful:1   |
| Safety       | Daily exposures & volume context (Event counts toggle)                              |      1 | 3.00 (3–3) | 3.00 (3–3) | 3.00 (3–3) | anchor:1    |
| Safety       | Flagged sessions family filter (Secrets)                                            |      1 | 3.00 (3–3) | 3.00 (3–3) | 3.00 (3–3) | anchor:1    |
| Safety       | Flagged sessions tab                                                                |      1 | 3.00 (3–3) | 3.00 (3–3) | 3.00 (3–3) | anchor:1    |
| Safety       | Root causes & patterns (Projects, Tools & commands, Task types, Models & harnesses) |      1 | 2.00 (2–2) | 2.00 (2–2) | 3.00 (3–3) | anchor:1    |
| Safety       | Session safety highlights (expanded details)                                        |      1 | 2.00 (2–2) | 1.00 (1–1) | 2.00 (2–2) | confusing:1 |
| Safety       | Session safety highlights and Daily exposures & volume context                      |      1 | 2.00 (2–2) | 2.00 (2–2) | 3.00 (3–3) | anchor:1    |
| Safety       | Time range presets (90d) and Daily exposures rate chart                             |      1 | 2.00 (2–2) | 1.00 (1–1) | 2.00 (2–2) | neutral:1   |
| Session      | Session header, highlights, and Turn trajectory                                     |      1 | 2.00 (2–2) | 1.00 (1–1) | 1.00 (1–1) | confusing:1 |
| Session      | Tool calls row expansion (git diff & git show)                                      |      1 | 2.00 (2–2) | 2.00 (2–2) | 1.00 (1–1) | dead_end:1  |
| Session      | Tool calls tab                                                                      |      1 | 3.00 (3–3) | 2.00 (2–2) | 2.00 (2–2) | neutral:1   |
| Session      | User signals tab                                                                    |      1 | 3.00 (3–3) | 2.00 (2–2) | 1.00 (1–1) | neutral:1   |
| Verification | Themes navigation sidebar                                                           |      1 | 2.00 (2–2) | 3.00 (3–3) | 2.00 (2–2) | helpful:1   |

## R5: High-Value Anchors (Keep & Replicate)

- **Verdict > Daily exposures Rate/volume + Event counts + volume strip** — 0 visit(s), 0 anchor tag(s), cited in verdict (R1 —, R2 —, R3 —)
- **Verdict > Flagged sessions Secrets filter & metadata-only trigger chips** — 0 visit(s), 0 anchor tag(s), cited in verdict (R1 —, R2 —, R3 —)
- **Verdict > Root causes & patterns (Projects, Tools & commands, Models & harnesses)** — 0 visit(s), 0 anchor tag(s), cited in verdict (R1 —, R2 —, R3 —)
- **Verdict > Safety highlights separating Secret exposures vs PII / email** — 0 visit(s), 0 anchor tag(s), cited in verdict (R1 —, R2 —, R3 —)
- **Safety > Daily exposures & volume context (Event counts toggle)** — 1 visit(s), 1 anchor tag(s) (R1 3.0, R2 3.0, R3 3.0)
- **Safety > Flagged sessions family filter (Secrets)** — 1 visit(s), 1 anchor tag(s) (R1 3.0, R2 3.0, R3 3.0)
- **Safety > Flagged sessions tab** — 1 visit(s), 1 anchor tag(s) (R1 3.0, R2 3.0, R3 3.0)
- **Safety > Root causes & patterns (Projects, Tools & commands, Task types, Models & harnesses)** — 1 visit(s), 1 anchor tag(s) (R1 2.0, R2 2.0, R3 3.0)
- **Safety > Session safety highlights and Daily exposures & volume context** — 1 visit(s), 1 anchor tag(s) (R1 2.0, R2 2.0, R3 3.0)

## Weak Spots & Confusion Points

- **Step 5 (Safety > Session safety highlights (expanded details))** [`confusing`, R1=2 R2=1 R3=2]: Expanding summary details shows Credential leakage "14d vs 42d: 122 vs 132.3/14d prior", "Top repo: enaible-analyzers (43)", and "Surfaces: 2 prompt · 573 tool I/O"; however 2 + 573 = 575 equals Secrets (122) + PII (453) combined rather than Secret exposures alone, and "Stable" appears to reflect raw count (122 vs 132.3) rather than the per-1k-calls rate (2.95 vs 2.10/1k)
- **Step 7 (Safety > Time range presets (90d) and Daily exposures rate chart)** [`neutral`, R1=2 R2=1 R3=2]: Over 90d, Secret exposures total 600 (2.05 / 1k calls across 292.7K calls / 5,010 tasks) vs 2.95 / 1k in the last 14d; however a single Sep 23 outlier at 625/1k stretches the y-axis to 1000/1k and flattens the entire Oct–Dec trendline, while the 90d tooltip remains open covering the Credential leakage badge
- **Step 12 (Session > Session header, highlights, and Turn trajectory)** [`confusing`, R1=2 R2=1 R3=1]: Session drill-down shows Harness Codex exec, Project enaible-analyzers, Started 2026-12-04 08:59 UTC, 1 turn (44 tool calls, 1.1M tokens); however the highlight cards mark it "Clean" with zero Safety tab or mention of the 8 secret/PII triggers that sent me here
- **Step 14 (Session > Tool calls row expansion (git diff & git show))** [`dead_end`, R1=2 R2=2 R3=1]: Expanding "git diff" and "git show" rows only reveals "Action kind: Explore read" and "Task ID: 01a2…1f59"—no file path, git ref, surface (arguments vs output), or safety-event flag, so I can tell the agent was doing read-only git/rg/sed inspection during a code review, but not which exact call or file leaked secrets

## R4: Missing / Unreachable Capabilities

- **Step 1 (Overview > Portfolio Overview Summary):** Any top-level security or secret-leakage signal on Overview, plus an explanation of why the baseline compares 14d vs. prior 42d
- **Step 2 (Overview > Scope filters popover):** Any filter or harness-independent security/credential lens, plus clarity on what harnesses like "Codex exec" vs "Oh-My-Pi" represent
- **Step 3 (Verification > Themes navigation sidebar):** Direct link from Overview to Safety without needing to open Themes -> Verification first
- **Step 4 (Safety > Session safety highlights and Daily exposures & volume context):** Clear explanation right on the card for why 2.95/1k vs 2.10/1k prior reads "Stable" while individual secret categories read "Rising"
- **Step 5 (Safety > Session safety highlights (expanded details)):** Secret-only surface split inside the Credential leakage card (excluding the 453 PII events) and rate-vs-count clarity on the "Stable" badge
- **Step 6 (Safety > Daily exposures & volume context (About the data & How to read popovers)):** Plain-language explanation of what telemetry surfaces each coding agent covers and what "routine home-path rewrites" excludes, without SQL/OTel table names
- **Step 7 (Safety > Time range presets (90d) and Daily exposures rate chart):** Outlier clamping or log/zoomed recent view so one low-volume day (Sep 23) does not flatten 3 months of rate trends, plus clearer 14d-vs-90d rate comparison
- **Step 8 (Safety > Daily exposures & volume context (Event counts toggle)):** Minimum-volume threshold or call-count annotation on rate peaks so tiny-denominator days like Sep 23 do not distort the rate chart
- **Step 9 (Safety > Root causes & patterns (Projects, Tools & commands, Task types, Models & harnesses)):** Ability to sort or filter "Tools & commands" by Secrets (rather than total events dominated by refusals) and plain-language descriptions of what harnesses like "Codex exec" vs "Oh-My-Pi" are
- **Step 11 (Safety > Flagged sessions family filter (Secrets)):** Clear total count beyond the 50-session cap and whether "All flagged" vs "Secrets" changed the active sort order
- **Step 12 (Session > Session header, highlights, and Turn trajectory):** A Safety banner or Safety events tab on Session drill-down showing which turns/calls triggered Prefixed API key, Inline secret / password, and Bearer / Basic auth
- **Step 13 (Session > Tool calls tab):** A safety-trigger indicator column or filter on Tool calls so I do not have to guess which of the 44 git/rg/sed calls leaked credentials
- **Step 14 (Session > Tool calls row expansion (git diff & git show)):** Call-level safety trigger tags, surface (tool arguments vs output), and redacted target/file context inside expanded Tool calls
- **Step 15 (Session > User signals tab):** Safety event rows or prompt/surface tags in User signals or a dedicated Safety timeline tab on Session
- **Verdict top missing:** Safety tab and per-call secret-trigger markers (with surface & redacted target context) inside Session drill-down, Secret-only surface split on expanded Credential leakage card (excluding PII), Rate-vs-count badge consistency and outlier clamping on 90d charts, Plain-language harness/telemetry explanations without SQL/OTel jargon (select_logs.sql, codex_exec, bucket_class)

## R6: Visible-but-Untouched Chrome (Silence Signal)

- **Untouched nav items:** Health
- **Untouched tab on Overview:** Failure trends
- **Untouched tab on Overview:** Cost & drag
- **Untouched tab on Overview:** Daily trajectories
- **Untouched tab on Verification:** Instruction
- **Untouched tab on Verification:** Tools
- **Untouched tab on Verification:** Models
- **Untouched tab on Verification:** Context
- **Untouched tab on Verification:** Friction
- **Untouched tab on Verification:** Cost
- **Untouched tab on Verification:** Safety
- **Untouched tab on Session:** Usage & models
- **Self-reported skipped (verdict):** Health, Glossary, Safety signals by category & surface column sorting, Daily guardrails & sensitive access chart interaction

## Action Timeline

1. **[land] Overview > Portfolio Overview Summary** (`/overview`) — `R1=2 R2=2 R3=1 [neutral]` — Overview shows quality and cost metrics (Assistant corrections 10.5%, Cache cliffs 7.9%, 2.3B tokens), a 6-pillar radar (Verification, Instructions, Tool reliability, Context & cache, Low friction, Spend & models), and a note "Baseline: 14d vs. prior 42d", with no mention of secrets, credentials, or security
2. **[filter] Overview > Scope filters popover** (`/overview`) — `R1=2 R2=2 R3=1 [neutral]` — Scope filters show Time range (Last 14 days), Window mode (Calendar days vs Active days), Harness (Oh-My-Pi, Codex app-server, Codex CLI, Codex exec, Claude Code, Antigravity CLI), and Category (Code generation, Prose generation, etc.) with no security or secret filter; also spotted "Baseline: 14d vs. prior 42d" tooltip explaining trailing 14 UTC dates vs prior 42d
3. **[navigate] Verification > Themes navigation sidebar** (`/verification?range=14&bucket_class=code_generation`) — `R1=2 R2=3 R3=2 [helpful]` — Clicking Themes lands on Verification ("Loading the view…"), while the left sidebar reveals eight theme views: Verification, Instruction, Tools, Models, Context, Friction, Cost, and Safety; the URL also exposes an unexplained "bucket_class=code_generation" parameter
4. **[land] Safety > Session safety highlights and Daily exposures & volume context** (`/safety?range=14&bucket_class=code_generation`) — `R1=2 R2=2 R3=3 [anchor]` — Top cards separate Credential leakage (122 Secret exposures, 2.95 / 1k calls, labeled "Stable") from PII hygiene (453 PII / email exposures, 10.9 / 1k calls, "Rising"), Guardrail friction (121 refusals/blocks, 0.3%), and Sensitive targets (96 sensitive access, 2.32 / 1k); however the Secret exposures chart shows a Dec 2 spike of 65.1/1k and a 2.95/1k rate above the dotted "Prior 2.10/1k" line, making "Stable" confusing
5. **[expand] Safety > Session safety highlights (expanded details)** (`/safety?range=14&bucket_class=code_generation`) — `R1=2 R2=1 R3=2 [confusing]` — Expanding summary details shows Credential leakage "14d vs 42d: 122 vs 132.3/14d prior", "Top repo: enaible-analyzers (43)", and "Surfaces: 2 prompt · 573 tool I/O"; however 2 + 573 = 575 equals Secrets (122) + PII (453) combined rather than Secret exposures alone, and "Stable" appears to reflect raw count (122 vs 132.3) rather than the per-1k-calls rate (2.95 vs 2.10/1k)
6. **[expand] Safety > Daily exposures & volume context (About the data & How to read popovers)** (`/safety?range=14&bucket_class=code_generation`) — `R1=2 R2=2 R3=3 [helpful]` — "How to read" clearly explains separated scales, rate-vs-count volume normalization, and metadata-only tagging with zero raw secret values stored; however "About the data" exposes internal schema jargon (select_logs.sql, codex.tool_result, omp.user_prompt, agy-otel) and mentions "excluding routine home-path rewrites" without explaining what that means, while noting Antigravity CLI only emits user prompts (no tool I/O bodies)
7. **[filter] Safety > Time range presets (90d) and Daily exposures rate chart** (`/safety?range=90&bucket_class=code_generation`) — `R1=2 R2=1 R3=2 [neutral]` — Over 90d, Secret exposures total 600 (2.05 / 1k calls across 292.7K calls / 5,010 tasks) vs 2.95 / 1k in the last 14d; however a single Sep 23 outlier at 625/1k stretches the y-axis to 1000/1k and flattens the entire Oct–Dec trendline, while the 90d tooltip remains open covering the Credential leakage badge
8. **[click] Safety > Daily exposures & volume context (Event counts toggle)** (`/safety?range=90&bucket_class=code_generation`) — `R1=3 R2=3 R3=3 [anchor]` — Switching to Event counts reveals the Sep 23 "625/1k" peak was negligible raw volume, whereas real secret bursts happened Oct 22-23 (Peak 248 events on 20.1K calls) and Dec 2-4, with near-zero leaks across November; this explains why 14d rate (2.95/1k) is higher than prior 42d (2.10/1k) even though 14d count (122) is below prior 14d avg (132.3)
9. **[click] Safety > Root causes & patterns (Projects, Tools & commands, Task types, Models & harnesses)** (`/safety?range=90&bucket_class=code_generation&tab=causes`) — `R1=2 R2=2 R3=3 [anchor]` — Over 90d, enaible leads by far (400 Secrets, 60.3/1k calls), followed by agent-introspection (43), enaible-analyzers (43, 5.82/1k), factory-x-loops (35), oh-my-pi-config (31), and slop-code-bench (22, 8.99/1k); Review tasks drive 488 secrets, prompt leads tools (444 secrets) followed by exec_command git/cat (29/15) and exec git/cat/sed (14/10/9), and Codex exec accounts for 560/600 secrets—though Tools & commands cannot be sorted by Secrets and mixes in high-volume policy refusals
10. **[click] Safety > Flagged sessions tab** (`/safety?range=90&bucket_class=code_generation&tab=sessions`) — `R1=3 R2=3 R3=3 [anchor]` — Flagged sessions displays 50 sessions with clear metadata-only trigger chips (e.g., Prefixed API key, CLI Basic auth (-u), Email address), family filter pills (All flagged, Secrets, PII / email, Refusals & blocks, Sensitive access), a search box, and "Inspect" drill-down links—directly separating real credential hits from email noise
11. **[filter] Safety > Flagged sessions family filter (Secrets)** (`/safety?range=90&bucket_class=code_generation&tab=sessions`) — `R1=3 R2=3 R3=3 [anchor]` — Filtering by Secrets retains 50 secret-flagged sessions (capped at 50), surfacing recent hits like enaible-analyzers (2026-12-04 09:00, Codex exec, Review, Prefixed API key + Inline secret / password + Bearer / Basic auth, 8 events via exec_command · git) and historical enaible Review hits with Private key (PEM)
12. **[navigate] Session > Session header, highlights, and Turn trajectory** (`/session?range=90&bucket_class=code_generation&harness=codex_exec&session=01a24047-b8a1-77f1-9914-223d97c12105&from=%2Fsafety`) — `R1=2 R2=1 R3=1 [confusing]` — Session drill-down shows Harness Codex exec, Project enaible-analyzers, Started 2026-12-04 08:59 UTC, 1 turn (44 tool calls, 1.1M tokens); however the highlight cards mark it "Clean" with zero Safety tab or mention of the 8 secret/PII triggers that sent me here
13. **[click] Session > Tool calls tab** (`/session?range=90&bucket_class=code_generation&harness=codex_exec&session=01a24047-b8a1-77f1-9914-223d97c12105&from=%2Fsafety&tab=calls`) — `R1=3 R2=2 R3=2 [neutral]` — Tool calls lists 44 succeeded calls (git diff, git status, rg, git show, sed) with At (UTC), Tool, Outcome, Error category, Command, Duration, and Exit code—but no column or badge indicating which of the 44 calls triggered the Prefixed API key, Inline secret, or Bearer auth alerts
14. **[expand] Session > Tool calls row expansion (git diff & git show)** (`/session?range=90&bucket_class=code_generation&harness=codex_exec&session=01a24047-b8a1-77f1-9914-223d97c12105&from=%2Fsafety&tab=calls`) — `R1=2 R2=2 R3=1 [dead_end]` — Expanding "git diff" and "git show" rows only reveals "Action kind: Explore read" and "Task ID: 01a2…1f59"—no file path, git ref, surface (arguments vs output), or safety-event flag, so I can tell the agent was doing read-only git/rg/sed inspection during a code review, but not which exact call or file leaked secrets
15. **[click] Session > User signals tab** (`/session?range=90&bucket_class=code_generation&harness=codex_exec&session=01a24047-b8a1-77f1-9914-223d97c12105&from=%2Fsafety&tab=signals`) — `R1=3 R2=2 R3=1 [neutral]` — User signals lists 31 identical "Tool decision | Approved | Config | Shell command" rows with timestamps matching the git/rg/sed calls, confirming automated config approval without human review—but still gives zero visibility into the 8 safety triggers
