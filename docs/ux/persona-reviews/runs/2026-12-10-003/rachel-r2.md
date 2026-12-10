# Persona UX Review — rachel (2026-12-10)

- **Steps logged:** 14 across 10 page(s)
- **Task outcome:** `partial` — I can prioritize repos for workflow/instruction fixes (enaible-analyzers, oh-my-pi-config, pr-lander, agent-rails on Safety; skills and dot-agents on Instruction) and see task-type hotspots (Review, Bugfix, Ops), but I cannot fully trust the numbers for team-wide coaching because 323/425 Claude Code sessions lack hooks, Antigravity CLI omits tool I/O bodies, git log emails inflate PII counts, and Session drill-down hides safety triggers.
- **Overall step means (0–3):** R1 Comprehension `1.93 (1–3)` · R2 Signal/Confusion `1.86 (1–3)` · R3 Task Fit `1.93 (0–3)`

## Per-Page Summary

| Page                                     | Steps | Step R1    | Step R2    | Step R3    | Whole-Page R1/R2/R3 | Takeaway                                                                                                                                                                                                                                                                                                |
| ---------------------------------------- | ----: | ---------- | ---------- | ---------- | ------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Overview / Summary                       |     2 | 2.00 (2–2) | 2.00 (2–2) | 1.00 (1–1) | 2/2/1               | Overview gives a high-level portfolio map of tool failures, assistant corrections, and token cache issues, plus a project radar with an Instructions spoke, but doesn't surface safety or sensitive-data signals directly.                                                                              |
| Themes / Verification                    |     1 | 2.00 (2–2) | 2.00 (2–2) | 2.00 (2–2) | 2/2/1               | Default landing page under Themes; clearly scoped to checking tests/diffs/guardrails, though I skipped past it to Safety.                                                                                                                                                                               |
| Themes / Safety                          |     1 | 2.00 (2–2) | 2.00 (2–2) | 3.00 (3–3) | 2/2/3               | Strongest page for Rachel's weekly hygiene review—surfaces Secret exposures, PII/email, Tool refusals, Quality-gate bypasses, repo rankings, and task-type breakdowns (Review, Bugfix, Ops), plus honest coverage caveats showing Codex captures tool outputs while Claude Code/Antigravity CLI do not. |
| Themes / Safety (Root causes & patterns) |     2 | 1.50 (1–2) | 1.50 (1–2) | 2.50 (2–3) | —                   |                                                                                                                                                                                                                                                                                                         |
| Themes / Safety (Flagged sessions)       |     1 | 2.00 (2–2) | 2.00 (2–2) | 3.00 (3–3) | —                   |                                                                                                                                                                                                                                                                                                         |
| Overview / Session                       |     1 | 2.00 (2–2) | 1.00 (1–1) | 1.00 (1–1) | 2/1/1               | Clicking "Inspect" from Flagged sessions drops all safety context and shows a generic "Clean" session with duplicate-looking Shell command/Exec entries and zero trace of the 11 safety events that caused the flag.                                                                                    |
| Overview / Session (Tool calls)          |     2 | 2.00 (2–2) | 1.00 (1–1) | 0.50 (0–1) | —                   |                                                                                                                                                                                                                                                                                                         |
| Health / Overview (Pipeline)             |     2 | 1.50 (1–2) | 2.50 (2–3) | 2.50 (2–3) | 1/2/3               | The top banner ("5/5 harness parity checks aligned") feels overly optimistic compared to the "Hook gap" warning and the 23.1% / 55.2% hook parity numbers, which expose that 323/425 Claude Code sessions lack hooks.                                                                                   |
| Themes / Instruction                     |     1 | 2.00 (2–2) | 2.00 (2–2) | 2.00 (2–2) | 2/2/3               | Very readable repo-level comparison showing which repos ignore instructions most often (skills, dot-agents, agent-introspection, oh-my-pi-config) and transparently flagging low-sample / unlabelled gaps (8 of 18 projects unlabelled).                                                                |
| Themes / Instruction (Projects)          |     1 | 3.00 (3–3) | 3.00 (3–3) | 3.00 (3–3) | —                   |                                                                                                                                                                                                                                                                                                         |

## Per-Area Breakdown (No Page-Level Averaging Loss)

| Page                                     | Area | Visits | R1         | R2         | R3         | Utilities               |
| ---------------------------------------- | ---- | -----: | ---------- | ---------- | ---------- | ----------------------- |
| Health / Overview (Pipeline)             | Page |      2 | 1.50 (1–2) | 2.50 (2–3) | 2.50 (2–3) | anchor:1, helpful:1     |
| Overview / Session                       | Page |      1 | 2.00 (2–2) | 1.00 (1–1) | 1.00 (1–1) | confusing:1             |
| Overview / Session (Tool calls)          | Page |      2 | 2.00 (2–2) | 1.00 (1–1) | 0.50 (0–1) | confusing:1, dead_end:1 |
| Overview / Summary                       | Page |      2 | 2.00 (2–2) | 2.00 (2–2) | 1.00 (1–1) | neutral:2               |
| Themes / Instruction                     | Page |      1 | 2.00 (2–2) | 2.00 (2–2) | 2.00 (2–2) | helpful:1               |
| Themes / Instruction (Projects)          | Page |      1 | 3.00 (3–3) | 3.00 (3–3) | 3.00 (3–3) | anchor:1                |
| Themes / Safety                          | Page |      1 | 2.00 (2–2) | 2.00 (2–2) | 3.00 (3–3) | anchor:1                |
| Themes / Safety (Flagged sessions)       | Page |      1 | 2.00 (2–2) | 2.00 (2–2) | 3.00 (3–3) | anchor:1                |
| Themes / Safety (Root causes & patterns) | Page |      2 | 1.50 (1–2) | 1.50 (1–2) | 2.50 (2–3) | anchor:1, confusing:1   |
| Themes / Verification                    | Page |      1 | 2.00 (2–2) | 2.00 (2–2) | 2.00 (2–2) | helpful:1               |

## R5: High-Value Anchors (Keep & Replicate)

- **Verdict > Health / Overview (Per-harness health matrix hook-parity drill-down)** — 0 visit(s), 0 anchor tag(s), cited in verdict (R1 —, R2 —, R3 —)
- **Verdict > Themes / Instruction (Projects compliance table)** — 0 visit(s), 0 anchor tag(s), cited in verdict (R1 —, R2 —, R3 —)
- **Verdict > Themes / Safety (Root causes & patterns: Projects, Task types & instruction compliance, Tools & commands)** — 0 visit(s), 0 anchor tag(s), cited in verdict (R1 —, R2 —, R3 —)
- **Health / Overview (Pipeline) > Page** — 2 visit(s), 1 anchor tag(s) (R1 1.5, R2 2.5, R3 2.5)
- **Themes / Safety (Root causes & patterns) > Page** — 2 visit(s), 1 anchor tag(s) (R1 1.5, R2 1.5, R3 2.5)
- **Themes / Instruction (Projects) > Page** — 1 visit(s), 1 anchor tag(s) (R1 3.0, R2 3.0, R3 3.0)
- **Themes / Safety > Page** — 1 visit(s), 1 anchor tag(s) (R1 2.0, R2 2.0, R3 3.0)
- **Themes / Safety (Flagged sessions) > Page** — 1 visit(s), 1 anchor tag(s) (R1 2.0, R2 2.0, R3 3.0)

## Weak Spots & Confusion Points

- **Step 6 (Themes / Safety (Root causes & patterns) > Page)** [`confusing`, R1=1 R2=1 R3=2]: Popover explains per-harness capture coverage for Secret exposures and Tool refusals & blocks, revealing that Codex covers tool arguments & output, Claude Code/omp cover tool_input/error ("differs"), and Antigravity CLI only covers user_prompt ("tool I/O bodies are not emitted"). Written in internal SQL/telemetry terms (select_logs.sql, OTel, agy-otel, jev-guard, pem_key, jwt, cli_basic_auth).
- **Step 8 (Overview / Session > Page)** [`confusing`, R1=2 R2=1 R3=1]: Session drill-down opens on Turn trajectory showing Turn outcomes "Clean", Tool reliability "0.0% fail rate", and "15 user signals", completely dropping the safety context (11 triggers: Prefixed API key, Email address, Inline secret / password) from Flagged sessions. Also top nav breadcrumb switches to "Overview / Session" even though I came from Themes / Safety.
- **Step 9 (Overview / Session (Tool calls) > Page)** [`confusing`, R1=2 R2=1 R3=1]: Lists 24 tool calls (git diff, git status, rg, cat, sed), all Succeeded, with duplicate-looking entries at identical timestamps (Shell command vs Exec). Zero safety flags or badges appear on any row.
- **Step 10 (Overview / Session (Tool calls) > Page)** [`dead_end`, R1=2 R2=1 R3=0]: Expanded row only shows Action kind ("Explore read") and Task ID ("01a2…506c"). Still no indication of why this session was flagged for Prefixed API key, Email address, or Inline secret / password, nor why Shell command and Exec duplicate the same git diff timestamp.
- **Step 11 (Health / Overview (Pipeline) > Page)** [`helpful`, R1=1 R2=2 R3=2]: Top banner says "24/24 loaders on schedule · 5/5 harness parity checks aligned · 0 sanitization violations", yet the Parity checks card has a red-dot "Hook gap" badge and Per-harness health matrix flags Hook-OTel parity at 55.2% (Oh-My-Pi) and 23.1% (Claude Code). Also shows "Coverage cells (applicable)" 55/57 to 67/67 and "Sanitization audit" (Spans, Logs, Hook events, SigNoz hook logs).

## R4: Missing / Unreachable Capabilities

- **Step 1 (Overview / Summary > Page):** No obvious signal about sensitive data exposure or safety rule adherence at the top level; "Cache cliffs", "pp", "Replication gap", and "Antigravity CLI" are unexplained jargon.
- **Step 2 (Overview / Summary > Page):** No task-type filter (e.g. code review, bugfixes, ops) and "Harness" / "Window mode" / "Unattributed" have no inline explanation of why they matter for team hygiene.
- **Step 3 (Themes / Verification > Page):** Overview didn't preview that "Safety" existed under Themes.
- **Step 4 (Themes / Safety > Page):** Plain-English explanations for "PII", "74 pol · 4 rej · 43 sbx", "CLI Basic auth (-u)", "Sandbox denial", and which 1 of 6 harnesses is missing from tool refusals & blocks; also no task-type breakdown visible on this tab yet.
- **Step 5 (Themes / Safety (Root causes & patterns) > Page):** No explanation of why slop-code-bench/game-system/ci-gate have 6-22 Secrets with "—" Tool calls, or whether "Email address" from git commands is benign commit metadata vs real PII leakage. Also "Unlabelled" has 22 flagged sessions with no hint of why tasks are unlabelled.
- **Step 6 (Themes / Safety (Root causes & patterns) > Page):** Plain-English summary of what each tool actually misses (e.g., "Claude Code does not scan command output, so 0 secrets there does not mean safe"), and no explanation for why Tool calls is "—" on slop-code-bench/game-system/ci-gate.
- **Step 7 (Themes / Safety (Flagged sessions) > Page):** The "Context" column shows "—" for every visible row with no explanation; "Triggers (metadata only)" doesn't tell me whether git diff / git log triggered a real secret or just code/fixture text.
- **Step 8 (Overview / Session > Page):** Safety trigger summary / timeline markers showing which exact tool call or prompt triggered the safety flag in this session.
- **Step 9 (Overview / Session (Tool calls) > Page):** Safety event tags on the offending tool calls, and explanation of why Shell command and Exec appear as duplicate rows for the same git diff.
- **Step 10 (Overview / Session (Tool calls) > Page):** Command arguments/redacted match type or safety event annotation explaining what triggered the flag on this session.
- **Step 11 (Health / Overview (Pipeline) > Page):** Plain-English explanation of "OTel", "Hook-OTel parity", and "Hook gap", and why the summary banner says "5/5 harness parity checks aligned" while the card right below it warns "Hook gap".
- **Step 12 (Health / Overview (Pipeline) > Page):** Plain-English takeaway linking this hook gap directly back to which Safety/Instruction metrics are blind because of missing hooks.
- **Step 13 (Themes / Instruction > Page):** Which 1 of 6 harnesses is missing, and whether "Ignored instructions" captures safety-rule violations or only explicit user follow-up corrections.
- **Step 14 (Themes / Instruction (Projects) > Page):** Link or cross-reference from each repo's instruction compliance directly to its Safety exposures/quality-gate bypasses so I can prioritize one combined repo action list.
- **Verdict top missing:** Safety trigger badges/snippets inside Session drill-down (Inspect currently looks "Clean"), Plain-English translation of telemetry/security jargon (OTel, select_logs.sql, CLI Basic auth -u, pem_key, jwt, pol/rej/sbx, Sandbox denial), Clear separation between benign git commit-author emails and real PII leaks, Explanation of "—" tool call counts on slop-code-bench/ci-gate/game-system, Direct repo-level view combining Safety quality-gate bypasses with Instruction compliance

## R6: Visible-but-Untouched Chrome (Silence Signal)

- **Untouched nav items:** Glossary, Tools, Models, Context, Friction, Cost, Coverage grid
- **Untouched tab on Overview / Summary:** Failure trends
- **Untouched tab on Overview / Summary:** Cost & drag
- **Untouched tab on Overview / Summary:** Daily trajectories
- **Untouched tab on Themes / Safety:** Root causes & patterns
- **Untouched tab on Themes / Safety:** Flagged sessions
- **Untouched tab on Overview / Session:** Usage & models
- **Untouched tab on Overview / Session:** Tool calls
- **Untouched tab on Overview / Session:** User signals
- **Untouched tab on Health / Overview (Pipeline):** Jev classifier
- **Untouched tab on Health / Overview (Pipeline):** Daily ingest
- **Untouched tab on Health / Overview (Pipeline):** Telemetry lookup
- **Untouched tab on Themes / Instruction:** Load mix & targets
- **Untouched tab on Themes / Instruction:** Projects
- **Self-reported skipped (verdict):** Overview tabs (Failure trends, Cost & drag, Daily trajectories), Themes / Verification, Tools, Models, Context, Friction, Cost, Glossary, Health / Coverage grid & Jev classifier/Daily ingest/Telemetry lookup tabs, Session tabs (Usage & models, User signals)

## Action Timeline

1. **[land] Overview / Summary > Page** (``) — `R1=2 R2=2 R3=1 [neutral]` — Clean 14d portfolio overview with 4 highlight cards (Assistant corrections 10.5%, Cache cliffs 7.9%/18.5 pp/2.3B tokens), Coverage caveats note ("Antigravity CLI data starts 2026-12-04"), Portfolio vs themes crosshair, and 6-pillar radar showing "Instructions: 1.6% ignored" for agent-introspection.
2. **[expand] Overview / Summary > Page** (``) — `R1=2 R2=2 R3=1 [neutral]` — Scope filters exposes Time range, Window mode (Calendar vs Active days), Harness (Oh-My-Pi, Codex app-server/CLI/exec, Claude Code, Antigravity CLI), Category (Activity categories & Specific classes like Code repository, Config and tooling, Automated bot), Unattributed (Excluded/Included), and Project (36 items, including test/smoke names like jev-smoke-\* and claude-blind-test).
3. **[navigate] Themes / Verification > Page** (``) — `R1=2 R2=2 R3=2 [helpful]` — Themes sidebar reveals 8 specific views including Instruction and Safety. Default landing view is Verification, which showed a brief "Loading the view…" placeholder.
4. **[navigate] Themes / Safety > Page** (``) — `R1=2 R2=2 R3=3 [anchor]` — Shows 4 headline cards (Secret exposures 122, PII/email exposures 453 Rising, Tool refusals & blocks 121 Improving, Sensitive access 96), Coverage caveats (Antigravity CLI data starts 2026-12-04; Tool refusals & blocks 5/6 harnesses), daily trend charts with a huge Dec 2 spike, and a "Safety signals by category & surface" table highlighting Quality-gate bypass (86), Inline secret/password (43), Sandbox denial (43), Prefixed API key, CLI Basic auth (-u), etc., with Top project (oh-my-pi-config, enaible-analyzers, agent-rails, slop-code-bench, ci-gate).
5. **[click] Themes / Safety (Root causes & patterns) > Page** (``) — `R1=2 R2=2 R3=3 [anchor]` — Shows 4 breakdown sections: Projects with exposures & refusals (enaible-analyzers, oh-my-pi-config, pr-lander, agent-rails, slop-code-bench, ci-gate), Tools & commands driving safety events (top items are exec_command · git and exec · git driving Email address), Task types & instruction compliance (Review, Bugfix, Refactor, Continue, Feature, Ops, Unlabelled, Investigate, Docs with With correction and Ignored rule counts), and Models & harnesses.
6. **[expand] Themes / Safety (Root causes & patterns) > Page** (``) — `R1=1 R2=1 R3=2 [confusing]` — Popover explains per-harness capture coverage for Secret exposures and Tool refusals & blocks, revealing that Codex covers tool arguments & output, Claude Code/omp cover tool_input/error ("differs"), and Antigravity CLI only covers user_prompt ("tool I/O bodies are not emitted"). Written in internal SQL/telemetry terms (select_logs.sql, OTel, agy-otel, jev-guard, pem_key, jwt, cli_basic_auth).
7. **[click] Themes / Safety (Flagged sessions) > Page** (``) — `R1=2 R2=2 R3=3 [anchor]`— Displays 50 flagged sessions with family filter buttons (All flagged, Secrets, PII / email, Refusals & blocks, Sensitive access), search box, task type, Triggers (metadata only), Top tool, Event count, Context ("—"), and "Inspect`<session>`" links. Top rows are dominated by Codex exec sessions on slop-code-bench, game-system, and enaible-analyzers (especially Review tasks running git).
8. **[navigate] Overview / Session > Page** (``) — `R1=2 R2=1 R3=1 [confusing]` — Session drill-down opens on Turn trajectory showing Turn outcomes "Clean", Tool reliability "0.0% fail rate", and "15 user signals", completely dropping the safety context (11 triggers: Prefixed API key, Email address, Inline secret / password) from Flagged sessions. Also top nav breadcrumb switches to "Overview / Session" even though I came from Themes / Safety.
9. **[click] Overview / Session (Tool calls) > Page** (``) — `R1=2 R2=1 R3=1 [confusing]` — Lists 24 tool calls (git diff, git status, rg, cat, sed), all Succeeded, with duplicate-looking entries at identical timestamps (Shell command vs Exec). Zero safety flags or badges appear on any row.
10. **[expand] Overview / Session (Tool calls) > Page** (``) — `R1=2 R2=1 R3=0 [dead_end]` — Expanded row only shows Action kind ("Explore read") and Task ID ("01a2…506c"). Still no indication of why this session was flagged for Prefixed API key, Email address, or Inline secret / password, nor why Shell command and Exec duplicate the same git diff timestamp.
11. **[navigate] Health / Overview (Pipeline) > Page** (``) — `R1=1 R2=2 R3=2 [helpful]` — Top banner says "24/24 loaders on schedule · 5/5 harness parity checks aligned · 0 sanitization violations", yet the Parity checks card has a red-dot "Hook gap" badge and Per-harness health matrix flags Hook-OTel parity at 55.2% (Oh-My-Pi) and 23.1% (Claude Code). Also shows "Coverage cells (applicable)" 55/57 to 67/67 and "Sanitization audit" (Spans, Logs, Hook events, SigNoz hook logs).
12. **[expand] Health / Overview (Pipeline) > Page** (``) — `R1=2 R2=3 R3=3 [anchor]` — Shows Hook sessions (102), OpenTelemetry sessions (421), Eligible sessions (425), Matched/parity 98 (23.1%), Hook-only 4, and OTel-only (no hooks) 323. Even without knowing OTel internals, "323 sessions with no hooks" clearly proves Claude Code coverage is severely incomplete.
13. **[navigate] Themes / Instruction > Page** (``) — `R1=2 R2=2 R3=2 [helpful]` — Shows Ignored instructions 1.3% (8/611 prompts, Improving), Missed context 0.0%, Instruction loads 1,443, and Compactions 103. Coverage caveats flag Antigravity CLI start date and 5/6 harnesses for ignored instruction corrections; most daily chart points show Low sample (< 20 prompts) or No labelled prompts.
14. **[click] Themes / Instruction (Projects) > Page** (``) — `R1=3 R2=3 R3=3 [anchor]` — Ranked table of Project instruction compliance shows skills (3.7% ignored, 4.6 loads/task), dot-agents (3.0% ignored), agent-introspection (1.6% ignored), and oh-my-pi-config (1.4% ignored) above the 1.5% median, while explicitly noting 8 of 18 active projects have zero labelled follow-up prompts.
