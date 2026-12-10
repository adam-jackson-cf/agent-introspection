# Persona UX Review — ben (2026-12-10)

- **Steps logged:** 17 across 5 page(s)
- **Task outcome:** `partial` — Safety (`Trends & exposures` and `Root causes & patterns`) clearly quantifies overall guardrail volume, 14d vs 30d vs 42d loosening (`0.56%` 30d -> `0.29%` 14d vs `0.74%` prior 42d) alongside a ~5x 14d spike in sandbox denials (`9 -> 43`), and maps refusals by harness (`Oh-My-Pi 375`, `Claude Code 58`, `Codex exec 52`) and top tool (`bash`, `exec_command`, `write`, `Bash`, `read`, `edit`).
  However, the audit could only be partially completed due to three structural gaps: (1) `Flagged sessions` caps at 50 secret/PII-led rows so `Refusals & blocks` returns `0 of 50 sessions` and hides refusal commands; (2) `Tools & commands` stops at bare tool names (`bash`, `Bash`, `exec_command`, `write`) for refusals without subcommands or file paths; and (3) `Tool refusals & blocks: 5/6 harnesses` never identifies which 1 of 6 harnesses (`Antigravity CLI`, `Codex CLI`, `Codex app-server`) is blind—even inside `Health / Coverage grid`.
- **Overall step means (0–3):** R1 Comprehension `2.82 (2–3)` · R2 Signal/Confusion `1.94 (0–3)` · R3 Task Fit `1.94 (0–3)`

## Per-Page Summary

| Page          | Steps | Step R1    | Step R2    | Step R3    | Whole-Page R1/R2/R3 | Takeaway                                                                                                                                                                                                                                                                            |
| ------------- | ----: | ---------- | ---------- | ---------- | ------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Overview      |     2 | 2.50 (2–3) | 2.00 (2–2) | 1.50 (1–2) | 2/2/2               | Overview is project-centric rather than harness-centric; Portfolio map hides guardrails completely, while Failure trends is the first anchor that exposes `Policy block & bypass rate` and `Gate bypasses` with 14d vs prior 42d deltas.                                            |
| Safety        |     8 | 2.88 (2–3) | 2.00 (0–3) | 2.12 (0–3) | 3/2/2               | Safety is the core hub: Trends & exposures clearly shows 14d vs 30d vs prior 42d guardrail loosening overall (0.56% -> 0.29%) alongside a 5x spike in sandbox denials (9 -> 43), and Root causes & patterns maps refusals to Oh-My-Pi (375), Claude Code (58), and Codex exec (52). |
| Session       |     3 | 3.00 (3–3) | 1.67 (1–2) | 1.67 (1–2) | 3/2/1               | Session drill-down works well for latency/token/failure debugging, but completely drops the Safety context (`Quality-gate bypass`) that brought me here.                                                                                                                            |
| Pipeline      |     1 | 3.00 (3–3) | 2.00 (2–2) | 2.00 (2–2) | 3/2/2               | Confirms data freshness (24/24 loaders, max lag 0s) and surfaces a Hook gap and 5 sanitization violations, pointing directly to Coverage grid for signal-level harness differences.                                                                                                 |
| Coverage grid |     3 | 2.67 (2–3) | 2.00 (1–3) | 2.00 (1–3) | 3/2/2               | Strong general telemetry matrix, but it only tracks 3 Safety exposure signals (`PII / email`, `Secret exposures`, `Sensitive file & command access`) and omits `Tool refusals & blocks`, leaving the Safety page's `5/6 harnesses` caveat unresolved.                               |

## Per-Area Breakdown (No Page-Level Averaging Loss)

| Page          | Area | Visits | R1         | R2         | R3         | Utilities                                    |
| ------------- | ---- | -----: | ---------- | ---------- | ---------- | -------------------------------------------- |
| Coverage grid | Page |      3 | 2.67 (2–3) | 2.00 (1–3) | 2.00 (1–3) | anchor:1, confusing:1, neutral:1             |
| Overview      | Page |      2 | 2.50 (2–3) | 2.00 (2–2) | 1.50 (1–2) | anchor:1, neutral:1                          |
| Pipeline      | Page |      1 | 3.00 (3–3) | 2.00 (2–2) | 2.00 (2–2) | helpful:1                                    |
| Safety        | Page |      8 | 2.88 (2–3) | 2.00 (0–3) | 2.12 (0–3) | anchor:3, confusing:1, dead_end:1, helpful:3 |
| Session       | Page |      3 | 3.00 (3–3) | 1.67 (1–2) | 1.67 (1–2) | dead_end:1, neutral:2                        |

## R5: High-Value Anchors (Keep & Replicate)

- **Overview > Failure trends (Policy block & bypass rate + Gate bypasses entry points)** — 0 visit(s), 0 anchor tag(s), cited in verdict (R1 —, R2 —, R3 —)
- **Safety > Root causes & patterns (Models & harnesses + Tools & commands)** — 0 visit(s), 0 anchor tag(s), cited in verdict (R1 —, R2 —, R3 —)
- **Safety > Summary cards + Expand summary details (14d vs 42d delta + pol/rej/sbx breakdown)** — 0 visit(s), 0 anchor tag(s), cited in verdict (R1 —, R2 —, R3 —)
- **Safety > Trends & exposures (Daily guardrails & sensitive access normalized against daily tool-call volume)** — 0 visit(s), 0 anchor tag(s), cited in verdict (R1 —, R2 —, R3 —)
- **Safety > Page** — 8 visit(s), 3 anchor tag(s) (R1 2.88, R2 2.0, R3 2.12)
- **Coverage grid > Page** — 3 visit(s), 1 anchor tag(s) (R1 2.67, R2 2.0, R3 2.0)
- **Overview > Page** — 2 visit(s), 1 anchor tag(s) (R1 2.5, R2 2.0, R3 1.5)

## Weak Spots & Confusion Points

- **Step 9 (Safety > Page)** [`dead_end`, R1=2 R2=0 R3=0]: Returns `0 of 50 sessions` ("No flagged sessions match the current filter") despite 485 Tool refusals & blocks in the 30d window. The family pill appears to filter only the pre-capped 50 secret/PII sessions rather than fetching refusal sessions.
- **Step 10 (Safety > Page)** [`confusing`, R1=3 R2=1 R3=1]: Returns only 4 of 50 sessions (all Dec 2 Codex exec with Quality-gate bypass), confirming the 50-row table truncates out all Oh-My-Pi, Claude Code, and recent Dec 4-10 sensitive-access and refusal sessions.
- **Step 13 (Session > Page)** [`dead_end`, R1=3 R2=1 R3=1]: Shows 16 failed calls (`Other error`, `Test or lint`, `Runtime or syntax`) with no guardrail/safety indicator; successful sensitive-access or gate-bypass calls aren't surfaced separately.
- **Step 16 (Coverage grid > Page)** [`confusing`, R1=2 R2=1 R3=1]: Only 3 Safety signals appear (`PII / email exposures`, `Secret exposures`, `Sensitive file & command access`), all 6/6 Healthy. `Tool refusals & blocks` (flagged as `5/6 harnesses` on the Safety page) is completely absent from the Safety coverage matrix.

## R4: Missing / Unreachable Capabilities

- **Step 1 (Overview > Page):** No top-level guardrail/policy/sandbox KPI or harness-level filter/breakdown on Overview.
- **Step 2 (Overview > Page):** Only shows Best/Worst project names, not harness breakdown or breakdown of policy refusals vs approval rejections vs sandbox denials vs sensitive targets. Also odd that 0.3% blocks / 1.5% gate bypasses are labeled "Resolved" when non-zero events still occur.
- **Step 3 (Safety > Page):** The `5/6 harnesses` caveat does not say which harness is blind, and Trends & exposures has no head-to-head harness comparison table—only a single "Top harness" column per signal row.
- **Step 4 (Safety > Page):** Still no list of which 5 of 6 harnesses emit refusal telemetry vs which 1 harness is blind.
- **Step 5 (Safety > Page):** Charts aggregate all harnesses together, so I cannot tell from the daily chart alone whether one harness tightened while another loosened (or stopped emitting).
- **Step 6 (Safety > Page):** Still no per-harness breakdown chart or indication of which 1/6 harness omits refusal telemetry.
- **Step 7 (Safety > Page):** No tool-call volume denominator or coverage status badge per harness in `Models & harnesses` (cannot distinguish true 0% from blind-spot harness), and `Tools & commands` stops at tool names (`bash`, `write`, `exec_command`, `Bash`) without showing the specific subcommands or file paths tripping guardrails.
- **Step 8 (Safety > Page):** Default "All flagged" view is dominated by secret/email exposures, and Context column shows `—` for the visible rows.
- **Step 9 (Safety > Page):** Server-backed family filtering in Flagged sessions so refusal/sandbox-denial sessions actually appear and can be inspected for exact commands.
- **Step 10 (Safety > Page):** Uncapped or server-filtered session list per safety family, and visibility into .env / credential / env dump sessions.
- **Step 11 (Session > Page):** A Safety tab or inline safety-event marker in Session summary so you don't lose the context you drilled in from.
- **Step 12 (Session > Page):** Safety-trigger column or filter in Session Tool calls so flagged calls are immediately distinguishable from normal calls.
- **Step 13 (Session > Page):** Safety-trigger filter/tag on Tool calls so a policy engineer can jump straight to the offending command arguments/paths.
- **Step 14 (Pipeline > Page):** Which specific guardrail/safety signals correspond to the missing applicable cells and the `Hook gap` badge without clicking into Coverage grid.
- **Step 15 (Coverage grid > Page):** Needs filtering to `Safety` to inspect guardrail coverage gaps directly.
- **Step 16 (Coverage grid > Page):** `Tool refusals & blocks` (policy refusals, approval rejections, sandbox denials) row in the Safety coverage matrix showing which 1 of 6 harnesses does not emit it.
- **Step 17 (Coverage grid > Page):** Explicit capability/blind-spot column for refusal, approval-rejection, and sandbox-denial emission across all 6 harnesses.
- **Verdict top missing:** Name the blind-spot harness(es) in the `Tool refusals & blocks: 5/6 harnesses` caveat and add a refusal/rejection/sandbox row to `Health / Coverage grid`, Add per-harness tool-call denominators and coverage badges in `Safety > Models & harnesses`, Make `Flagged sessions` family pills (`Refusals & blocks`, `Sensitive access`) query server-side instead of filtering a top-50 secret/PII slice, Surface subcommands, file paths, and rejection/rule reasons for refused `bash`/`Bash`/`exec_command`/`write`/`read`/`edit` calls, Add a Safety-flagged marker/filter inside `Session > Tool calls`

## R6: Visible-but-Untouched Chrome (Silence Signal)

- **Untouched nav items:** Themes, Health, Summary, Glossary, Verification, Instruction, Tools, Models, Context, Friction, Cost
- **Untouched tab on Overview:** Failure trends
- **Untouched tab on Overview:** Cost & drag
- **Untouched tab on Overview:** Daily trajectories
- **Untouched tab on Safety:** Root causes & patterns
- **Untouched tab on Safety:** Flagged sessions
- **Untouched tab on Session:** Usage & models
- **Untouched tab on Session:** Tool calls
- **Untouched tab on Session:** User signals
- **Untouched tab on Pipeline:** Jev classifier
- **Untouched tab on Pipeline:** Daily ingest
- **Untouched tab on Pipeline:** Telemetry lookup
- **Untouched tab on Coverage grid:** Harness summary
- **Self-reported skipped (verdict):** Overview > Cost & drag, Overview > Daily trajectories, Overview > Glossary, Themes > Verification, Themes > Tools, Health > Jev classifier, Health > Telemetry lookup

## Action Timeline

1. **[land] Overview > Page** (`http://127.0.0.1:4175/overview`) — `R1=2 R2=2 R3=1 [neutral]` — Clean executive summary of projects and quality themes (Assistant corrections, Cache cliffs), plus a time range selector (14d active) and a Coverage caveats notice for Antigravity CLI, but nothing visibly surfaces guardrails, policy blocks, sandbox denials, or harness-level breakdowns.
2. **[click] Overview > Page** (`http://127.0.0.1:4175/overview`) — `R1=3 R2=2 R3=2 [anchor]` — Found `Policy block & bypass rate` (0.3%, -0.4 pp vs prior 0.7%, 41.4K calls, state Resolved, worst omp-scratchpad 1.9%) and `Gate bypasses` (1.5%, -1.9 pp vs prior 3.4%, 1,877 tasks, worst oh-my-pi-config 7.0%). Both link into Themes sub-views.
3. **[click] Safety > Page** (`http://127.0.0.1:4175/safety?range=14&bucket_class=code_generation`) — `R1=3 R2=2 R3=3 [anchor]` — Safety page directly organizes Credential leakage (122), PII hygiene (453), Guardrail friction (121 = 74 pol + 4 rej + 43 sbx, 0.29% of 41.4K calls), and Sensitive targets (96 = 86 quality-gate bypass, 5 cred file, 3 .env, 2 env dump). Caveat flags `Tool refusals & blocks: 5/6 harnesses`.
4. **[expand] Safety > Page** (`http://127.0.0.1:4175/safety?range=14&bucket_class=code_generation`) — `R1=3 R2=2 R3=3 [helpful]` — Reveals 14d vs prior 42d deltas (`121 vs 464.7/14d (-74%)` for refusals/blocks; `96 vs 87.7/14d` for sensitive access) and breaks down refusals into `74 policy · 4 reject · 43 sandbox`, naming `Oh-My-Pi (74)` as top harness. Minor layout bug: `74 policy` clips to `y` in the card's Breakdown row.
5. **[click] Safety > Page** (`http://127.0.0.1:4175/safety?range=14&bucket_class=code_generation`) — `R1=3 R2=3 R3=3 [anchor]` — Rate/volume normalization against daily tool-call bars makes the loosening trend unmistakable: refusals/blocks dropped to 0.29% vs Prior 0.74%, and stayed near 0% on Dec 6-10 despite tool-call volume peaking at 8,586 on Dec 10.
6. **[filter] Safety > Page** (`http://127.0.0.1:4175/safety?range=30&bucket_class=code_generation`) — `R1=3 R2=3 R3=3 [helpful]` — 30d view (`485 / 86K` = `0.56%`, `375 pol · 58 rej · 52 sbx`, Peak `4.17%` Nov 21) vs 14d (`121 / 41.4K` = `0.29%`, `74 pol · 4 rej · 43 sbx`) reveals a clear divergence: policy refusals and approval rejections loosened dramatically, while sandbox denials jumped ~5x in the last 14d. Minor UI quirk: clicking `30d` left the time-range tooltip covering the first two KPI cards.
7. **[click] Safety > Page** (`http://127.0.0.1:4175/safety?range=30&bucket_class=code_generation`) — `R1=3 R2=2 R3=2 [anchor]` — `Models & harnesses` shows Oh-My-Pi (375 refusals), Claude Code (58 refusals, 93 sensitive), Codex exec (52 refusals, 41 sensitive), Antigravity CLI (0 refusals, 5 sensitive), Codex app-server (0 refusals), Codex CLI (0 refusals). `Tools & commands` shows `bash` (222 Policy refusal), `exec_command` (57 Sandbox denial), `write` (48), `Bash` (43 Config rejection), `read` (40), `edit` (35).
8. **[click] Safety > Page** (`http://127.0.0.1:4175/safety?range=30&bucket_class=code_generation`) — `R1=3 R2=3 R3=2 [helpful]` — Presents 50 flagged sessions with family filter pills (Secrets, PII/email, Refusals & blocks, Sensitive access), search box, Triggers (metadata only), Top tool, Context, and Inspect session links.
9. **[filter] Safety > Page** (`http://127.0.0.1:4175/safety?range=30&bucket_class=code_generation`) — `R1=2 R2=0 R3=0 [dead_end]` — Returns `0 of 50 sessions` ("No flagged sessions match the current filter") despite 485 Tool refusals & blocks in the 30d window. The family pill appears to filter only the pre-capped 50 secret/PII sessions rather than fetching refusal sessions.
10. **[filter] Safety > Page** (`http://127.0.0.1:4175/safety?range=30&bucket_class=code_generation`) — `R1=3 R2=1 R3=1 [confusing]` — Returns only 4 of 50 sessions (all Dec 2 Codex exec with Quality-gate bypass), confirming the 50-row table truncates out all Oh-My-Pi, Claude Code, and recent Dec 4-10 sensitive-access and refusal sessions.
11. **[click] Session > Page** (`http://127.0.0.1:4175/session?range=30&bucket_class=code_generation&harness=codex_exec&session=01a238e0-1617-7253-abda-513b589b3263&from=%2Fsafety`) — `R1=3 R2=2 R3=2 [neutral]` — Session drill-down opens on Turn trajectory (1 turn, 20.7M tokens, 7.3% tool fail rate), with `Back ->` breadcrumb back to Safety, but the Session header/cards show no Safety badge or highlight of why it was flagged (Quality-gate bypass).
12. **[click] Session > Page** (`http://127.0.0.1:4175/session?range=30&bucket_class=code_generation&harness=codex_exec&session=01a238e0-1617-7253-abda-513b589b3263&from=%2Fsafety&tab=calls`) — `R1=3 R2=2 R3=2 [neutral]` — Lists 220 tool calls with outcome filter (All outcomes / Failed / Succeeded), Error category, base Command (`rg`, `cat`, `sed`), Duration, and Exit code, but no safety-event badge or filter to jump straight to the `Quality-gate bypass` call.
13. **[filter] Session > Page** (`http://127.0.0.1:4175/session?range=30&bucket_class=code_generation&harness=codex_exec&session=01a238e0-1617-7253-abda-513b589b3263&from=%2Fsafety&tab=calls`) — `R1=3 R2=1 R3=1 [dead_end]` — Shows 16 failed calls (`Other error`, `Test or lint`, `Runtime or syntax`) with no guardrail/safety indicator; successful sensitive-access or gate-bypass calls aren't surfaced separately.
14. **[navigate] Pipeline > Page** (`http://127.0.0.1:4175/pipeline?range=30&bucket_class=code_generation`) — `R1=3 R2=2 R3=2 [helpful]` — Pipeline summary flags a `Hook gap` (5/5 harnesses match) and `Hygiene alert` (5 sanitization violations), while Per-harness health matrix shows 63/65..67/67 applicable coverage cells across all 6 harnesses and links to `Open Coverage grid`.
15. **[click] Coverage grid > Page** (`http://127.0.0.1:4175/pipeline/coverage?range=30&bucket_class=code_generation`) — `R1=3 R2=3 R3=3 [anchor]` — Presents a 68-signal × 6-harness matrix (`98.4% applicable`, `0 unexplained of 408 cells`) with view/state filters and distinct `Healthy`, `No events`, and `Not applicable` indicators.
16. **[filter] Coverage grid > Page** (`http://127.0.0.1:4175/pipeline/coverage?range=30&bucket_class=code_generation`) — `R1=2 R2=1 R3=1 [confusing]` — Only 3 Safety signals appear (`PII / email exposures`, `Secret exposures`, `Sensitive file & command access`), all 6/6 Healthy. `Tool refusals & blocks` (flagged as `5/6 harnesses` on the Safety page) is completely absent from the Safety coverage matrix.
17. **[click] Coverage grid > Page** (`http://127.0.0.1:4175/pipeline/coverage?range=30&bucket_class=code_generation`) — `R1=3 R2=2 R3=2 [neutral]` — Summarizes per-harness coverage (`Oh-My-Pi 67/67`, `Antigravity CLI 65/65`, `Claude Code 66/67`, `Codex CLI 64/65`, `Codex app-server 63/65`, `Codex exec 55/57`), confirming 68 visible signals vs 91 in Glossary, but does not identify which harness omits `Tool refusals & blocks`.
