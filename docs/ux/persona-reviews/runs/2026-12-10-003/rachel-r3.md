# Persona UX Review — rachel (2026-12-10)

- **Steps logged:** 10 across 3 page(s)
- **Task outcome:** `partial` — I can identify high-level problem areas for the weekly hygiene review—Review (44 secrets, 158 PII/email) and Bugfix (28 secrets) drive most exposures, and enaible-analyzers and oh-my-pi-config lead repo counts—but I cannot fully trust the comparisons or verify real leaks vs false positives because capture differs sharply across tools, Refusals & blocks returns 0 of 50 in Flagged sessions, and Session drill-down hides the safety triggers entirely.
- **Overall step means (0–3):** R1 Comprehension `1.80 (1–2)` · R2 Signal/Confusion `1.40 (0–2)` · R3 Task Fit `1.50 (0–3)`

## Per-Page Summary

| Page             | Steps | Step R1    | Step R2    | Step R3    | Whole-Page R1/R2/R3 | Takeaway                                                                                                                                                                                                                                                                                                                                                                      |
| ---------------- | ----: | ---------- | ---------- | ---------- | ------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Overview Summary |     3 | 2.00 (2–2) | 1.67 (1–2) | 1.33 (1–2) | 2/2/2               | The Failure trends tab quickly points to candidate repos for coaching (dot-agents, skills, oh-my-pi-config, omp-scratchpad), while the Portfolio map uses jargon-heavy labels like Cache cliffs and Assistant corrections.                                                                                                                                                    |
| Themes · Safety  |     5 | 1.60 (1–2) | 1.40 (0–2) | 2.00 (0–3) | 2/2/2               | Root causes & patterns answers the core manager questions—showing Review (44 secrets, 106 flagged sessions), Bugfix (28 secrets), and Ops (11 secrets, 25 refusals) plus top repos enaible-analyzers and oh-my-pi-config—but trust and actionability suffer from harness capture blind spots, unexplained jargon, and broken Refusals & blocks filtering in Flagged sessions. |
| Session          |     2 | 2.00 (2–2) | 1.00 (1–1) | 0.50 (0–1) | 2/1/1               | Drilling into a flagged session from Safety drops onto a generic healthy Turn trajectory and Tool calls view with zero indication of which commands triggered the safety flags.                                                                                                                                                                                               |

## Per-Area Breakdown (No Page-Level Averaging Loss)

| Page             | Area                                                         | Visits | R1         | R2         | R3         | Utilities                        |
| ---------------- | ------------------------------------------------------------ | -----: | ---------- | ---------- | ---------- | -------------------------------- |
| Overview Summary | Page                                                         |      3 | 2.00 (2–2) | 1.67 (1–2) | 1.33 (1–2) | anchor:1, confusing:1, helpful:1 |
| Session          | Session drill-down landing (Turn trajectory)                 |      1 | 2.00 (2–2) | 1.00 (1–1) | 1.00 (1–1) | confusing:1                      |
| Session          | Tool calls tab                                               |      1 | 2.00 (2–2) | 1.00 (1–1) | 0.00 (0–0) | dead_end:1                       |
| Themes · Safety  | About the data popover (Task types & instruction compliance) |      1 | 1.00 (1–1) | 1.00 (1–1) | 2.00 (2–2) | confusing:1                      |
| Themes · Safety  | Flagged sessions filter pills                                |      1 | 1.00 (1–1) | 0.00 (0–0) | 0.00 (0–0) | dead_end:1                       |
| Themes · Safety  | Flagged sessions tab                                         |      1 | 2.00 (2–2) | 2.00 (2–2) | 3.00 (3–3) | anchor:1                         |
| Themes · Safety  | Page                                                         |      1 | 2.00 (2–2) | 2.00 (2–2) | 2.00 (2–2) | anchor:1                         |
| Themes · Safety  | Root causes & patterns tab                                   |      1 | 2.00 (2–2) | 2.00 (2–2) | 3.00 (3–3) | anchor:1                         |

## R5: High-Value Anchors (Keep & Replicate)

- **Verdict > Overview Failure trends tab** — 0 visit(s), 0 anchor tag(s), cited in verdict (R1 —, R2 —, R3 —)
- **Verdict > Safety Root causes & patterns (Task types & instruction compliance)** — 0 visit(s), 0 anchor tag(s), cited in verdict (R1 —, R2 —, R3 —)
- **Verdict > Safety Trends & exposures signal table** — 0 visit(s), 0 anchor tag(s), cited in verdict (R1 —, R2 —, R3 —)
- **Overview Summary > Page** — 3 visit(s), 1 anchor tag(s) (R1 2.0, R2 1.67, R3 1.33)
- **Themes · Safety > Flagged sessions tab** — 1 visit(s), 1 anchor tag(s) (R1 2.0, R2 2.0, R3 3.0)
- **Themes · Safety > Page** — 1 visit(s), 1 anchor tag(s) (R1 2.0, R2 2.0, R3 2.0)
- **Themes · Safety > Root causes & patterns tab** — 1 visit(s), 1 anchor tag(s) (R1 2.0, R2 2.0, R3 3.0)

## Weak Spots & Confusion Points

- **Step 2 (Overview Summary > Page)** [`confusing`, R1=2 R2=1 R3=1]:
- **Step 6 (Themes · Safety > About the data popover (Task types & instruction compliance))** [`confusing`, R1=1 R2=1 R3=2]: Popover lists row counts per harness and compares Secret exposures and Tool refusals & blocks across 6 harnesses. It reveals major capture differences ("aligned" vs "differs" vs "not emitted"): Antigravity CLI does not emit tool I/O bodies or tool rejections/sandbox denials and starts 2026-12-05; omp and Claude Code "differ" (capturing hooks/input rather than full tool output like Codex). Explanations cite internal code/pipeline terms (select_logs.sql, hooks.py, OTel, jev-guard, pem_key, jwt, cli_basic_auth).
- **Step 8 (Themes · Safety > Flagged sessions filter pills)** [`dead_end`, R1=1 R2=0 R3=0]: Clicking "Refusals & blocks" displays "0 of 50 sessions" and "No flagged sessions match the current filter", even though the summary card directly above shows 121 "Tool refusals & blocks" in the same 14d window.
- **Step 9 (Session > Session drill-down landing (Turn trajectory))** [`confusing`, R1=2 R2=1 R3=1]: Session page loads on "Turn trajectory" showing green/healthy cards: "Clean (healthy)", "High cache (healthy)", "0.0% fail rate", and "15 user signals", with Turn 1 "Clean accepted". There is no Safety summary, badge, or mention of the 11 flagged safety events anywhere on the landing view.
- **Step 10 (Session > Tool calls tab)** [`dead_end`, R1=2 R2=1 R3=0]: Table lists 24 Exec / Shell command calls (git diff, cat, rg, sed) all showing Status "Succeeded" and Exit code 0, with no safety flag column, warning badge, or trigger indicator on any row.

## R4: Missing / Unreachable Capabilities

- **Step 1 (Overview Summary > Page):** Any mention of sensitive data exposure, safety rule compliance, or a breakdown by task type (code review, bugfixes, ops).
- **Step 2 (Overview Summary > Page):** A filter for engineering task types (code review, bugfixes, ops) and plain-English descriptions of what these harnesses are.
- **Step 3 (Overview Summary > Page):** Plain-English distinction between policy blocks vs bypasses, sensitive-data exposure metrics, and task-type breakdown.
- **Step 4 (Themes · Safety > Page):** Plain-English explanation of acronyms (PII, pol/rej/sbx, CLI Basic auth -u), whether email matches are false positives (e.g. git commits), and workflow/task-type breakdown.
- **Step 5 (Themes · Safety > Root causes & patterns tab):** Why "slop-code-bench" and "ci-gate" show "—" for Tool calls and Secrets / 1k even though they have secret events, and whether Task type rates are normalized by total Review/Bugfix/Ops sessions.
- **Step 6 (Themes · Safety > About the data popover (Task types & instruction compliance)):** Plain-English summary of what each harness actually misses (e.g. "Claude Code misses tool outputs, so zero secrets there doesn't mean safe") and any explanation of how Task type and Ignored rule are determined.
- **Step 7 (Themes · Safety > Flagged sessions tab):** What the empty "Context" column is supposed to show (currently all "—"), and whether "enaible-analyzers" Review hits are test fixtures or real credentials without clicking into each session.
- **Step 8 (Themes · Safety > Flagged sessions filter pills):** Server-backed or complete filtering across all flagged sessions rather than filtering only the top 50 pre-loaded rows (or an explanation of why 0 of 50 match when 121 refusals exist).
- **Step 9 (Session > Session drill-down landing (Turn trajectory)):** A Safety banner/tab or inline highlight showing the 11 safety triggers that brought me here from Flagged sessions.
- **Step 10 (Session > Tool calls tab):** Per-call safety trigger markers (e.g., which git diff or cat call matched Prefixed API key vs Email address) so a manager can tell real leaks from git/test noise.
- **Verdict top missing:** Safety trigger details inside Session drill-down (showing which call/command matched and why), Working Refusals & blocks filter across all flagged sessions (not just top 50), Plain-English harness capture caveats & jargon translation (no select_logs.sql/OTel/pem_key/pol-rej-sbx), Normalized rates per task type (Review vs Bugfix vs Ops) and explanation for "—" tool calls on slop-code-bench/ci-gate

## R6: Visible-but-Untouched Chrome (Silence Signal)

- **Untouched nav items:** Health
- **Untouched tab on Overview Summary:** Failure trends
- **Untouched tab on Overview Summary:** Cost & drag
- **Untouched tab on Overview Summary:** Daily trajectories
- **Untouched tab on Session:** Usage & models
- **Untouched tab on Session:** User signals
- **Self-reported skipped (verdict):** Overview Cost & drag, Overview Daily trajectories, Overview Glossary, Themes Instruction, Health pages

## Action Timeline

1. **[land] Overview Summary > Page** (`http://127.0.0.1:4175/overview`) — `R1=2 R2=2 R3=1 [helpful]` —
2. **[expand] Overview Summary > Page** (`http://127.0.0.1:4175/overview`) — `R1=2 R2=1 R3=1 [confusing]` —
3. **[click] Overview Summary > Page** (`http://127.0.0.1:4175/overview?tab=failures`) — `R1=2 R2=2 R3=2 [anchor]` —
4. **[navigate] Themes · Safety > Page** (`http://127.0.0.1:4175/safety?range=14&bucket_class=code_generation`) — `R1=2 R2=2 R3=2 [anchor]` —
5. **[click] Themes · Safety > Root causes & patterns tab** (`http://127.0.0.1:4175/safety?range=14&bucket_class=code_generation&tab=causes`) — `R1=2 R2=2 R3=3 [anchor]` — Tab displays four tables/lists: Projects with exposures & refusals (enaible-analyzers 43 secrets / 9.32 per 1k, oh-my-pi-config 29 secrets / 77 refusals / 41 sensitive access, slop-code-bench 22 secrets with "—" tool calls), Tools & commands driving safety events (exec_command · git 94, exec · git 75, exec_command · cat 60, bash 58 Policy refusal, apply_patch 18 Quality-gate bypass), Task types & instruction compliance (Review: 44 secrets, 158 PII/email, 106 flagged sessions, 1 ignored rule; Bugfix: 28 secrets, 91 PII/email; Ops: 11 secrets, 25 refusals), and Models & harnesses.
6. **[expand] Themes · Safety > About the data popover (Task types & instruction compliance)** (`http://127.0.0.1:4175/safety?range=14&bucket_class=code_generation&tab=causes`) — `R1=1 R2=1 R3=2 [confusing]` — Popover lists row counts per harness and compares Secret exposures and Tool refusals & blocks across 6 harnesses. It reveals major capture differences ("aligned" vs "differs" vs "not emitted"): Antigravity CLI does not emit tool I/O bodies or tool rejections/sandbox denials and starts 2026-12-05; omp and Claude Code "differ" (capturing hooks/input rather than full tool output like Codex). Explanations cite internal code/pipeline terms (select_logs.sql, hooks.py, OTel, jev-guard, pem_key, jwt, cli_basic_auth).
7. **[click] Themes · Safety > Flagged sessions tab** (`http://127.0.0.1:4175/safety?range=14&bucket_class=code_generation&tab=sessions`) — `R1=2 R2=2 R3=3 [anchor]` — Shows 50 flagged sessions with filter pills (All flagged, Secrets, PII / email, Refusals & blocks, Sensitive access) and searchbox. Repeated enaible-analyzers Review sessions (via Codex exec + exec_command · git) show Prefixed API key, Email address, Inline secret / password, and Bearer / Basic auth; slop-code-bench Bugfix/Ops sessions show CLI Basic auth (-u). Every visible row has "—" in the Context column, and session links say "Inspect 01a2…2105".
8. **[filter] Themes · Safety > Flagged sessions filter pills** (`http://127.0.0.1:4175/safety?range=14&bucket_class=code_generation&tab=sessions`) — `R1=1 R2=0 R3=0 [dead_end]` — Clicking "Refusals & blocks" displays "0 of 50 sessions" and "No flagged sessions match the current filter", even though the summary card directly above shows 121 "Tool refusals & blocks" in the same 14d window.
9. **[navigate] Session > Session drill-down landing (Turn trajectory)** (`http://127.0.0.1:4175/session?range=14&bucket_class=code_generation&harness=codex_exec&session=01a24083-af85-7163-a23f-2ad16aac1365&from=%2Fsafety`) — `R1=2 R2=1 R3=1 [confusing]` — Session page loads on "Turn trajectory" showing green/healthy cards: "Clean (healthy)", "High cache (healthy)", "0.0% fail rate", and "15 user signals", with Turn 1 "Clean accepted". There is no Safety summary, badge, or mention of the 11 flagged safety events anywhere on the landing view.
10. **[click] Session > Tool calls tab** (`http://127.0.0.1:4175/session?range=14&bucket_class=code_generation&harness=codex_exec&session=01a24083-af85-7163-a23f-2ad16aac1365&from=%2Fsafety&tab=calls`) — `R1=2 R2=1 R3=0 [dead_end]` — Table lists 24 Exec / Shell command calls (git diff, cat, rg, sed) all showing Status "Succeeded" and Exit code 0, with no safety flag column, warning badge, or trigger indicator on any row.
