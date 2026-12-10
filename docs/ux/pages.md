# Pages

## Header

- Run command: `AGENT_INTROSPECTION_CONFIG=/Users/adamjackson/.gemini/antigravity-cli/brain/a67d0df4-4543-4750-9dbd-f5aca1c88f5e/scratch/cf2-tunnel.toml bun run --cwd dashboard server.ts` (after `bun run --cwd dashboard build`; serves `http://127.0.0.1:4174` against live `mac-cf2` ClickHouse via SSH tunnel on `127.0.0.1:18123`)
- Routes: `/overview`, `/verification`, `/instruction`, `/tools`, `/models`, `/context`, `/friction`, `/cost`, `/pipeline`, `/pipeline/coverage`, `/glossary`, `/session`
- ui_source: `dashboard/src`
- Start commit: `280fa1e`
- Label catalogue: `dashboard/src/format.ts`, `dashboard/src/contracts.ts`
- tokens: none
- Mode / loop / rollout / pack / style / facilities: `mode: adjust` | `loop: pair-design` | `rollout: anchor-first (overview)` | `pack: dashboard` | `style: project (Scientific Lab Notebook — lab light palette from research-blog /blog/stack/)` (current token file: `dashboard/src/tokens.css`, mirrored from `docs/ux/DESIGN.md`) | `facilities: browser=Playwright+Chrome (bun .../capture.mjs + $DWU/scripts/snapshot.js), python=uv run python -B, subagents=invoke_subagent + codex/claude CLIs`
- Post-hill-climb user updates (2026-12-08): `Reference` stage renamed to `Health` (`Overview` `/pipeline`, `Coverage grid` `/pipeline/coverage`), `Glossary` moved under `Overview` (`Overview` `/overview`, `Glossary` `/glossary`), global Cost cutover to token spend (`input_tokens + output_tokens`), default `Bucket class` set to `Code repository` (`code_repo`) with new `All attributed` option, `post_edit_vcs_diff_tasks` aligned to `edited_source_code = 1`, and legacy `docs/ux/AGENTS.md` / `docs/ux/CLAUDE.md` removed.
- Style pivot (2026-12-09): Pivoted visual system from dark Instrument Panel to **Scientific Lab Notebook (`lab`)** light editorial theme from `research-blog` (`/blog/stack/` lab mode): warm sage-paper canvas (`#f6f8f7`), `#fcfdfc` surfaces, `#f5f7f4` chart paper, `#eff3f0` chrome, `#172623` ink, `#16795f` lab emerald accent, `Geist` + `Geist Mono` typography, crisp `1px` hairline section dividers and stat strips replacing heavy rounded dark cards.
- Global glyph & colour registry (D09/G14 — one glyph per meaning, and strict separation of categorical chart series from semantic states; panels key only marks in view):
  - **Categorical series tokens (used on ALL charts across ALL pages — never semantic red/amber/green state colours):** Series 1 deep slate blue (`#2b4454`), Series 2 steel blue (`#2a6d8c`), Series 3 indigo slate (`#4f5194`), Idle-day bridge cool grey dashed (`#8ba0ae`, spanning days with no observation). Tool failure is always deep slate blue on both Overview and Tools.
  - **Trend states (all WCAG AA >= 4.5:1 on light lab surfaces):** `[✓]` Resolved (lab emerald `#147a5e`), `[↗]` Improving (emerald `#16846a`), `[=]` Steady (muted sage `#4f635e`), `[▲]` Spike (ochre `#9a6412`), `[▼]` Worsening (terracotta `#b83d25`).
  - **Pipeline & Coverage health states:** `[✓]` Healthy (green), `[○]` No events (slate), `[·]` Not applicable (slate), `[✕]` Unexplained foreign rows (red), `[!]` Parity mismatch (amber).
  - **Session turn outcomes:** `[●]` Clean accepted (green), `[◐]` Steered (amber), `[■]` Abandoned red verify (red).
- Markup contract (G01): every panel and zone carries both `data-zone="<zone-id>"` and `data-q="<question-ids>"`.
- Unified head layout (S2): Row 1 locked static title + primary page action link on the title row; Row 2 server verdict or reading guidance; followed by one-fact-per-line labelled context rows (zero filter echoes; `Comparator:` names windows only while figures sit once in `Trend gate (i)`).
- UUIDv7 identifier formatting (G15): all session/turn IDs abbreviate as first 4 + last 4 characters (`01a2…f824`, `6adb…e11c`, `5387…b756`) with a `[Copy]` button.
- Deferred server-side data-owner work (referred to the user; Step 3 builds UI in `dashboard/src` only):
  1. `src/agent_introspection/facts.py` — restrict `daily_anchor_rollups.post_edit_vcs_diff_tasks` numerator to `edited_source_code = 1` (Q4 blank pending refresh).
  2. `dashboard/server/views.ts` — project `recent_tool_calls` on `overview.trends` (Q2) and add closed-template theme verdict on `overview` (Q1; UI uses existing `overview` verdict until added).
  3. `dashboard/server/pipeline.ts` — emit closed-template pipeline verdict (Q25).
  4. `dashboard/server.ts` / `views.ts` — optional server-side `task_id` filter on `/api/session` for turn-focused calls beyond the 500-row cap (Q29; UI discloses the 500-row cap honestly when filtering).

---

## Overview (/overview)

- Archetype: `overview-map` (zones in order: `head`, `filters` [`position: static`], `map`, `summary`, `next`, plus kept `trend-l2` extension for Q3; `summary` and `next` stack full-width per G05).
- STOP D steering (2026-12-09):
  - **Navigation:** Omit repeated `.nav-group-title` in left sidebar; label Overview sidebar link `Summary` (with `Glossary` below) so `Overview` is never repeated 3 times; remove generic sidebar helper blurb box.
  - **Top-right panel icons only (Chart icon + Data icon with explicit overlay titles):** Every visual panel places a semantic **chart icon** (overlay title: **`How to read this chart`**) and a semantic **database/data icon** (overlay title: **`About this data`**) in its top-right header slot; zero inline `(i)` icons in topbar, verdict, filters, column headers, or table cells — inline explanations use subtle hover/focus tooltips (`HoverTip`).
  - **Airy Lab Notebook spacing & unboxed non-sticky filters:** Filter bar is `position: static` with a lightweight top/bottom hairline toolbar; comparator sits as a clean hairline metadata row (`Daily charts range` shown only on the `Daily trajectories` tab).
  - **4-column sortable `TrendSparklineList` (Q1 & Q2):** Replaces comets, duplicate `Recent / Prior` columns, and unhelpful `▸` expandable row drawers with a **56-day calendar-aligned timeline sparkline** (`Prior 42d` left + dotted 42d average line + shaded `Last 14d` band right, external `12px` y-scale rail, keyed dashed idle bridges, hover day readout) paired with ONE crisp readout (`13.5%` / `was 7.5%`, exact counts/base on hover). All 4 columns are clickable/sortable (`Quality measure`/`Project`, `State`, `Trend`, `Leading / Lagging projects`/`Activity`).
  - **Consistent `Best` / `Worst` pockets:** Every `Quality trends` row keeps consistent **`Best`** and **`Worst`** lines — when all qualifying projects are tied (`uniform`), `Best` shows the first (highest-volume) project and `Worst` shows `—`; when only one project qualifies (`single`), `Best` shows that project and `Worst` shows `—`.
  - **No CLI handoff panel or bulky CLI codeboxes; discreet copy-icon buttons instead:** Removed the `Deeper code-quality analysis runs in the CLI` panel and row drawers. Each Highlight card and `Quality trends`/`Project trends` row carries a quiet clipboard-icon button (no visible text box) that copies a structured agent-ready summary + diagnostic context to the clipboard.
  - **Portfolio Highlights strip (`head`):** Balanced 3-up server-computed callout strip: **Needs attention** (top spiking/worsening theme or project, state-bound border), **Biggest improvement** (largest winning theme), and **Replication opportunity** (widest qualifying project gap, leading exemplar, and how many projects could benefit), with uniform 2-row `Leader` / `Highest` deep-link footers.
  - **Section tabs below filters (`Quality trends` | `Project trends` | `Daily trajectories`):** Static tab labels with roving keyboard focus and `?tab=` URL sync, keeping Portfolio Highlights and Filter controls visible at the top without long vertical scrolling.
- Blueprint:

```text
+----------------------------------------------------------------------------------------------------------------------+
| topbar: [Overview*] [Themes] [Health]                                                 Data as of 12:39 UTC [Refresh] |
| sidebar: [Summary*] [Glossary]  (no repeated stage heading)                                                          |
+- head  Q1 Q2 Q3  data-zone=header + data-zone=head ------------------------------------------------------------------+
| Overview                                                                                           Open Health ->    |
| Which quality themes and projects are improving, steady, or worsening?                                               |
| [Needs attention: Assistant corrections] | [Biggest improvement: Ignored instructions] | [Replication: Cache cliffs] |
|  13.9% up from 7.5% · dot-agents highest |  2.0% down from 24.9% · 7 of 11 improving   |  0.0% -> 15.4% · 9 projects |
| Comparator: Trailing 14 UTC dates (2026-11-26..12-09, today partial) vs. prior 42 UTC dates (10-15..11-25)           |
| Charts range: 2026-11-25..2026-12-09 UTC (today partial)   (lightweight hairline metadata row, no card border)       |
+- filters  Q1 Q2 Q3  data-zone=filters (position: static — scrolls naturally) ----------------------------------------+
| [Last 14 days v] [Calendar days v] [All harnesses v] [Code generation v] [Unattributed: Excluded v] [All projects v] |
+- map  Q1  data-zone=map data-q=Q1   Quality trends across themes and projects                              [?]  [i]  +
| Are failure and friction rates improving or worsening, and which projects lead or lag? Lower is better.              |
| Key (in view): [▲] Spike [=] Steady [↗] Improving [✓] Resolved  ·· Prior 42d avg  [shaded] Last 14d                  |
| Quality measure                     | State      | 56-day trend (Prior 42d | Last 14d)      | Leading / Lagging      |
| ▸ Assistant corrections (Friction)  | [▲] Spike  | [~~~prior 42d~~~|~~~/\~14d]  13.9%       | Best   agent-introspec |
|   User corrected the agent          |            |   dotted 7.5% avg            was 7.5%    | Worst  dot-agents      |
| ▸ Gate bypasses (Verification)      | [=] Steady | [~~~prior 42d~~~|~~~14d~~~]   2.2%       | Best   agent-introspec |
|   Tasks skipping verification       |            |   dotted 1.7% avg            was 1.7%    | Worst  dot-agents      |
| ... (11 rows sorted by urgency; hovering Best/Worst reveals exact rate & sample size; ▸ opens counts & CLI command)  |
- - - - - - - - - - - - - - - - - - - - - - - - fold (reference height 900px) - - - - - - - - - - - - - - - - - - - - -
+- summary  Q2  data-zone=summary data-q=Q2   Project trends                         [View all as table]     [?]  [i]  +
| Which projects with enough history are improving or regressing on tool failure rate? Ranked by urgency, then rate.   |
| Project (opens Tools)               | State      | 56-day tool failure trend (42d | 14d)    | Activity               |
| ▸ scout (Code repository)           | [▼] Worsen | [~~~prior 42d~~~|~~/~~14d]    4.9%       | 898 calls · 104 tasks  |
| ... (5 eligible projects + folded 22-row insufficient-history lookup table below)                                    |
+- next  Q1 Q2  data-zone=next data-q="Q1 Q2"   Deeper code-quality analysis runs in the CLI                      [i]  +
| Refresh findings: `agent-introspection diagnose extract` [Copy]                                                      |
| Codebase quality: `agent-introspection diagnose themes --theme TH-08` [Copy]                                         |
+- trend-l2  Q3  data-zone=trend-l2 data-q=Q3   Daily quality and activity --------------------------------------------+
| Data from [omp] [Codex app-server] [Codex CLI] [Codex exec] [Claude Code] [Antigravity CLI · from 2026-12-05]        |
| Panel A — Daily quality rates (UTC days)                                           [View as table]         [?]  [i]  |
|   3 separated polarity-labeled SVG tracks: Tool failure (0-25%), Verified after edit (0-100%), Assistant corrections |
| Panel B — Daily tasks and tokens (UTC days)                                        [View as table]         [?]  [i]  |
|   2 stacked daily calendar bar tracks: Daily root tasks, Daily tokens (input + output)                               |
+----------------------------------------------------------------------------------------------------------------------+
```

- Deep links:
  - `map` signal links -> `/verification`, `/instruction`, `/tools`, `/models`, `/context`, `/friction`, `/cost`, `/pipeline` (preserving active filters)
  - `map` Leading/Lagging project links (Best / Worst) -> `/<theme>?project_bucket=<bucket>` (preserving range/window/harness filters; scopes directly to that exemplar or outlier project)
  - `summary` bucket links -> `/tools?project_bucket=<bucket>`
- Removals:
  - Duplicate top `HeadContext` bar and separate verdict count cards (single server closed-template verdict sentence + labelled `Comparator` & `Charts range` rows)
  - Redundant section titles repeating panel titles (`Project bucket priorities and attention`)
  - Lopsided 2-column `summary`/`next` split (which caused C3 `38%` height ratio, `302px` empty tail, and clipped `Days` column)
  - Uniform-blue `TrackedBarList` on Overview (replaced by polarity-encoded SVG `DirectionalCometList` with project-spread whiskers)
  - Bottom-left `View as table` button slot (moved into panel header right slot per G10)
  - Duplicate `Project bucket lookup (27 rows)` fold (replaced by `[View all as table]` in `summary` panel header alongside the 5 classified rows + folded 22 insufficient-history rows)
  - Extraneous `Summary by bucket class` fold (answers no agreed Overview question)
  - `data-zone="nav"` on `<aside className="sidebar">` so chrome is excluded from C3 panel-pair checks
- Data-owner work (`dashboard/server/views.ts`, implemented in Step 3 alongside Overview):
  - Add `overview.theme_pockets` query over `introspection.daily_anchor_rollups FINAL` (trailing 14d comparator window matching `theme_health`, grouped by `project_bucket` with minimum denominator guard `>= 10` units per metric, evaluated on unrounded rates):
    - Emit distinct server states: `"spread"` (`>=2` qualifying projects with `worst_rate > best_rate`, returning `best` and `worst` with `project_bucket`, `rate`, `num`, `den`, `den_unit`), `"uniform"` (`>=2` qualifying projects tied at one `uniform_rate`, rendered as `"All N projects at X.X%"`), `"single"` (`1` qualifying project), or `"empty"` (`0` qualifying projects, rendered blank).
    - Emit `qualifying_projects`, `excluded_num`, and `excluded_projects` so `(i)` honestly explains any event sitting in projects below the `>= 10` unit guard (e.g., `Errored tasks`: `1 errored task occurred in projects with fewer than 10 tasks`).
  - Refine `buildOverviewVerdict` closed template to emit a clean single-sentence plain-English verdict without repeating `(14d vs. prior 42d)` twice or echoing counts shown in the `map`/`summary` rows below.
- Shared changes:
  - `dashboard/src/charts.tsx` (add reusable `DirectionalCometList` SVG component with project-spread whiskers; add `baselineRef` dashed line & hollow diamond `◇` low-sample marker to `DailyChart`; support panel header action slot for `TableView`)
  - `dashboard/src/components.tsx` (add `headerAction` slot to `Panel`; refine `VerdictBanner` / `HeadContext` labelled rows)
  - `dashboard/src/app-parts.tsx` (remove `data-zone="nav"` from `<aside className="sidebar">` and align sidebar note to active stage)
  - `dashboard/src/tokens.css` & `docs/ux/DESIGN.md` (cut over design tokens from dark Instrument Panel to Scientific Lab Notebook `lab` light palette + `Geist` / `Geist Mono` typography; update `dashboard/index.html` `color-scheme` to `light`)
  - `dashboard/src/styles.css` (apply Lab Notebook hairline section dividers, crisp `2px`–`4px` paper chart frames, hairline stat/verdict strips, `DirectionalCometList`, compact full-width CLI handoff band, panel header action button — replacing heavy nested dark cards)
  - _(Before editing shared code in Step 3, capture C8 `.features.before.json` snapshots for all importing pages.)_
- Design review:
  - Cycle 1 (`claude`): 1/14 (`S1=0, S2=0, S3=0, S4=0, S8=1, S9=0, S10=0`) -> applied 10 findings (distinct `uniform` server state on `theme_pockets`, explicit `(56d)` vs `(14d)` column scopes, removed head restatement counts, stated comparator once, split labelled command rows, full units & bases, non-colliding `◇` low-sample glyph & light-green state label, `State (i)` gate rules, plain CLI heading, visual project-spread whiskers on comet axis).
  - Cycle 2 (`codex`): 0/14 (`S1..S10=0`) -> applied 7 remaining findings before STOP B (four distinct `theme_pockets` states including non-zero uniform & empty blank, honest partial-day UTC wording, separate `Recent` / `Prior` labelled lines instead of `(was X)`, explicit absolute-rate axis label, Q3 series denominators & `Verified after edit` baseline ref, plain domain titles `Quality trends across themes and projects` / `Project trends`, removed head `Open next` duplication). Owner approved Overview blueprint + Scientific Lab Notebook (`lab`) light style pivot + `>= 10` unit pocket guard.
- approved: 2026-12-09

---

## Verification (/verification)

- Archetype: `trend`
- Blueprint:

```text
+----------------------------------------------------------------------------------------------------------------------+
| topbar: [Overview] [Themes*] [Reference]   | sidebar: [Verification*] Instruction Tools Models Context Friction Cost |
+- head  Q4  data-zone=head data-q=Q4 ---------------------------------------------------------------------------------+
| Verification                                                                                     Open Glossary ->    |
| Verdict: Tasks with abandoned red verification are persistent (flat) vs. the prior 42d baseline (1.0%). (i)          |
| Range:      2026-11-24..2026-12-08 UTC (15 days)                                                                     |
| Tasks:      1,231 clean-interactive root tasks                                                                       |
| Comparator: Trailing 14d (2026-11-25..12-08) vs. prior 42d (2026-10-14..11-24)                                       |
+- filters  Q4 Q5 Q6  data-zone=filters data-q="Q4 Q5 Q6" -------------------------------------------------------------+
| [Last 14d v] [Calendar v] [Harness: All v] [Class: Clean interactive v] [Bucket: All v]  [Clear]               (i)   |
+- series  Q4  data-zone=series data-q=Q4   Verification rates over time (0..100% axis)   Higher verif / Lower red     +
| Key: -- Verified after edit (i) (teal, edited tasks) -- Abandoned red (i) (violet, all tasks)                        |
|      -- Idle bridge (slate dash, spans idle days with no observation)                                                |
| Tooltip — 2026-12-06:                                                                                                |
|   Verified after edit: 35.3% (18 / 51 edited tasks)                                                                  |
|   Abandoned red:       0.0% (0 / 157 tasks)                                                                          |
| Tooltip — 2026-12-07:                                                                                                |
|   Verified after edit: 57.1% (44 / 77 edited tasks)                                                                  |
|   Abandoned red:       0.0% (0 / 410 tasks)                                                                          |
+- deltas  Q4  data-zone=deltas data-q=Q4 (single <=64px row; Key: [=] Persistent flat, slate) ------------------------+
| Trend gate (i): Abandoned red (14d) | Verified after edit (15d) | Post-edit diff (i)                                 |
| 0.3% (4/1,202) [=] -0.7 pp          | 47.9% (103/215 edited)    |                                                    |
- - - - - - - - - - - - - - - - - - - - - - - - fold (reference height 900px) - - - - - - - - - - - - - - - - - - - - -
+- breakdown  Q5 Q6  data-zone=breakdown data-q="Q5 Q6" ---------------------------------------------------------------+
| Shared key (single-window snapshot shares — no prior tick): blue fill = share, surface-2 unfilled track = 0..100%    |
| Verification depth tiers                                                                                             |
| Tier (i: defines all 8 tiers incl. Stale) | Share of 215 edited tasks (0..100%) | Observed corrected (i: labelled)   |
| Unit tests green                          | [#####...............]              | 13.3% (2 / 15)                     |
| No verification                           | [#####...............]              |  0.0% (0 / 12)                     |
| Stale                                     | [####................]              |                                    |
| Full gate green                           | [###.................]              | 25.0% (2 / 8)                      |
| Type check green                          | [#...................]              |                                    |
| Lint only                                 | [#...................]              |  0.0% (0 / 1)                      |
| Remote CI                                 | [....................]              |                                    |
| Failed verification                       | [....................]              |  0.0% (0 / 1)                      |
| Post-edit VCS diff adoption                                                                                          |
| Cohort                                    | Share of 215 edited tasks (0..100%) | Observed corrected (i: labelled)   |
| No diff check                             | [##################..]              | 12.5% (4 / 32)                     |
| Diff checked                              | [#...................]              |  0.0% (0 / 5)                      |
| Guardrails & hooks summary (root clean-interactive, selected 15d):                                                   |
|   Gate bypasses (i):  44 calls                                                                                       |
|   Policy denials (i): 78 calls                                                                                       |
| > Lifecycle hooks  |  > Policy refusals (all calls incl. subagent/unattributed)  |  > Approval decisions             |
| > Gate bypasses (all calls incl. subagent)  |  > Verification kinds  |  > Abandoned red sessions                     |
+----------------------------------------------------------------------------------------------------------------------+
```

- Deep links: `breakdown` abandoned red & gate bypass rows -> `/session?harness=<h>&session=<id>` (navigation link).
- Removals: Inline KPI contributor chips (in `(i)` popovers); half-width clipping; semantic red on series (now categorical teal/violet); joined guardrails summary line (split into 2 labelled rows).
- Data-owner work: Deferred to user (`src/agent_introspection/facts.py`: align `post_edit_vcs_diff_tasks` numerator to `edited_source_code = 1`; Q4 diff line & KPI stay blank with `(i)` pending refresh).
- Shared changes: Same shared primitives.
- Design review: Cycles 1–6: 5 -> 6 -> 7 -> 9 -> 10 -> 10/14 (`cap`; applied: categorical teal/violet series, walked Q5 per-tier follow-ups in `jobs.md`, split Gate bypasses/Policy denials rows, explained slate idle bridge, `data-q`). STOP B held proposal #1 (`keep`).
- approved: 2026-12-08
- stopped: 2026-12-08 cap (10/20; below 2: S1=0, S2=1, S3=1, S4=1, S5=1, S7=1, S9=0, S10=1)

---

## Instruction (/instruction)

- Archetype: `trend`
- Blueprint:

```text
+----------------------------------------------------------------------------------------------------------------------+
| topbar: [Overview] [Themes*] [Reference]   | sidebar: Verification [Instruction*] Tools Models Context Friction Cost |
+- head  Q7  data-zone=head data-q=Q7 ---------------------------------------------------------------------------------+
| Instruction                                                                                      Open Glossary ->    |
| Verdict: Ignored instruction rate is persistent (flat) vs. the prior 42d baseline (1.8%). (i)                        |
| Range:      2026-11-24..2026-12-08 UTC (15 days)                                                                     |
| Tasks:      1,231 clean-interactive root tasks                                                                       |
| Comparator: Trailing 14d (2026-11-25..12-08) vs. prior 42d (2026-10-14..11-24)                                       |
+- filters  Q7 Q8 Q9  data-zone=filters data-q="Q7 Q8 Q9" -------------------------------------------------------------+
| [Last 14d v] [Calendar v] [Harness: All v] [Class: Clean interactive v] [Bucket: All v]  [Clear]               (i)   |
+- series  Q7  data-zone=series data-q=Q7   Instruction compliance, loads & compactions      Lower ignored/missed best +
| Chart A — Compliance rates (0..20% axis; categorical palette):                                                       |
|   Key: -- Ignored instructions (i) (blue, labelled prompts) -- Missed context (i) (violet, labelled prompts)         |
|        -- Idle bridge (slate dash, spans days with no labelled prompts)                                              |
|   Tooltip — 2026-11-28:                                                                                              |
|     Ignored instructions: 5.1% (4 / 78 labelled prompts)                                                             |
|     Missed context:       0.0% (0 / 78 labelled prompts)                                                             |
| Chart B — Daily instruction loads (0..300 loads; blue calendar bars on surface-2 plot track; empty gap on idle days) |
| Chart C — Daily compactions (0..40 compactions; stacked calendar bars on surface-2 plot track; empty gap idle days)  |
|   Key: [] Explicit compaction (teal: harness event) [] Inferred compaction (violet: context-drop detected)           |
|   Tooltip — 2026-12-01:                                                                                              |
|     Instruction loads:    291 loads                                                                                  |
|     Explicit compactions: 2                                                                                          |
|     Inferred compactions: 34                                                                                         |
+- deltas  Q7  data-zone=deltas data-q=Q7 (single <=64px row; Key: [=] Persistent flat, slate; split in Compactions(i))+
| Trend gate (i): Ignored (14d) | Loads (15d)   | Ignored (i) (15d)        | Missed context (i) (15d) | Compactions (i)|
| 3.7% (12/322) [=] +1.9 pp     | 1,208 loads   | 3.5% (12/346 labelled)   | 0.3% (1/346 labelled)    | 73 compactions |
- - - - - - - - - - - - - - - - - - - - - - - - fold (reference height 900px) - - - - - - - - - - - - - - - - - - - - -
+- breakdown  Q8 Q9  data-zone=breakdown data-q="Q8 Q9" ---------------------------------------------------------------+
| Top loaded instruction files                                                                                         |
| Key: blue fill = loads on surface-2 track (0..383 loads); violet fill = characters loaded on surface-2 (0..473K)     |
| Target file                         | Loads (0..383)        | Characters loaded (0..473K) | Sessions                 |
| AGENTS.md                           | [####################]| [####################]      | 157                      |
| skills/research-followup/SKILL.md   | [##########..........]| [#################...]      |  99                      |
| Instruction compliance by bucket (Loads/task = workload context; Ignored & Missed = lower is better)                 |
| Key: blue 0..5 loads/task, teal 0..20% ignored, violet 0..5% missed — each on surface-2 unfilled track               |
| Bucket           | Loads/task (0..5)    | Ignored % (0..20%)     | Missed % (0..5%)    | Tasks | Labelled prompts    |
| skills           | [##################..]| [#################...] | [...................] |    75 | 42                  |
| dot-agents       | [#########...........]| [###.................] | [...................] |    53 | 38                  |
| oh-my-pi-config  | [#####...............]| [#...................] | [##.................] |   317 | 202                 |
| > Full target list (30)  |  > Loads by kind (26)  |  > Compliance by bucket (9)                                      |
+----------------------------------------------------------------------------------------------------------------------+
```

- Deep links: `breakdown` bucket link -> `/instruction?project_bucket=<bucket>` (`instruction.by_bucket.tasks`).
- Removals: Unfolded 71-row tables; `18e·55i` run-on; dual-axis bar mixing.
- Data-owner work: None.
- Shared changes: Same shared primitives.
- Design review: Cycles 1–6: 7 -> 6 -> 11 -> 11 -> 10 -> 11/14 (`cap`; applied: explicit track keys on Charts B/C and both Q8 bars, `Lower is better` direction & workload context label on Q9, `data-q`). STOP B held proposal #1 (`keep`).
- approved: 2026-12-08
- stopped: 2026-12-08 cap (9/20; below 2: S1=0, S2=1, S3=0, S4=1, S5=1, S7=1, S9=0, S10=1)

---

## Tools (/tools)

- Archetype: `trend`
- Blueprint:

```text
+----------------------------------------------------------------------------------------------------------------------+
| topbar: [Overview] [Themes*] [Reference]   | sidebar: Verification Instruction [Tools*] Models Context Friction Cost |
+- head  Q10  data-zone=head data-q=Q10 -------------------------------------------------------------------------------+
| Tools                                                                                            Open Glossary ->    |
| Verdict: Explicit tool failure rate is persistent (flat) vs. the prior 42d baseline (3.5%). (i)                      |
| Range:      2026-11-24..2026-12-08 UTC (15 days)                                                                     |
| Root calls: 26,355 root tool calls                                                                                   |
| Tasks:      1,231 clean-interactive root tasks                                                                       |
| Comparator: Trailing 14d (2026-11-25..12-08) vs. prior 42d (2026-10-14..11-24)                                       |
+- filters  Q10 Q11 Q12  data-zone=filters data-q="Q10 Q11 Q12" -------------------------------------------------------+
| [Last 14d v] [Calendar v] [Harness: All v] [Class: Clean interactive v] [Bucket: All v]  [Clear]               (i)   |
+- series  Q10  data-zone=series data-q=Q10   Tool & environment failure rates (0..5% axis)           Lower is better  +
| Key: -- Explicit tool failure (i) (blue, root tool calls) -- Environment failure (i) (violet, root tool calls)       |
|      -- Idle bridge (slate dash, spans idle days with no observation)                                                |
| Tooltip — 2026-12-06:                                                                                                |
|   Explicit tool failure: 1.0% (23 / 2,353 calls)                                                                     |
|   Environment failure:   0.8% (18 / 2,353 calls)                                                                     |
| Tooltip — 2026-12-07:                                                                                                |
|   Explicit tool failure: 0.5% (20 / 4,409 calls)                                                                     |
|   Environment failure:   0.3% (13 / 4,409 calls)                                                                     |
+- deltas  Q10  data-zone=deltas data-q=Q10 (single <=64px row, 5 cells; Key: [=] Persistent flat, slate; lower best) -+
| Trend gate (i): Tool failure (14d) | Failed root (15d) | Error bursts (i)      | Env failures (i) | Recovery time (i) |
| 1.6% (413/25.6K) [=] -1.9 pp       | 1.6% (417 calls)  | 1.6% (20/1,231 tasks) | 0.6% (156 calls) | 43.7 min          |
- - - - - - - - - - - - - - - - - - - - - - - - fold (reference height 900px) - - - - - - - - - - - - - - - - - - - - -
+- breakdown  Q11 Q12  data-zone=breakdown data-q="Q11 Q12" -----------------------------------------------------------+
| Pool (i): all tool calls in range including subagent calls (3,941 failed or blocked calls total)                     |
| Error categories (i: defines Other error, Permission or sandbox, Path not found)                                     |
| Key: blue fill = category share | surface-2 unfilled track = 0..100%                                                 |
| Category               | Share (0..100%)                               | Affected tasks                              |
| Other error (i)        | [#######.............]                        | 589                                         |
| Permission or sandbox  | [#######.............]                        | 322                                         |
| Path not found         | [##..................]                        | 253                                         |
| Top failing tools (ranked by failed calls; Key: blue fill = failed calls | surface-2 track = 0..700 failed calls)    |
| Tool (Harness)                    | Failed calls (0..700) | Failure rate (i: explicit base) | P95 call duration (i)  |
| Shell command (Codex Exec)        | [####################]| 7.2%                            | 1.16 s                 |
| Shell bash (Oh-My-Pi)             | [##############......]| 7.1%                            | 21.4 s                 |
| Shell command (Codex App Server)  | [##########..........]| 4.7%                            | 1.16 s                 |
| File edit (Oh-My-Pi)              | [########............]| 18.9%                           | 0.87 s                 |
| Top failing MCP servers (ranked by failed calls; Key: blue fill = failed calls | surface-2 track = 0..10 failed)     |
| MCP server (Harness)              | Failed calls (0..10)  | Failure rate (i: explicit base) | P95 call duration (i)  |
| CUA REPL (Codex App Server)       | [##########..........]| 10.4%                           | 8.41 s                 |
| Node REPL (Codex Exec)            | [########............]| 2.7%                            | 3.34 s                 |
| > Recurring signatures  |  > Repeated call loops  |  > MCP connections  |  > Environment failures by host            |
+----------------------------------------------------------------------------------------------------------------------+
```

- Note: `Recovery time (i)` popover carries `Recovery tokens: 73.8M tokens` on its own labelled row so the strip stays 5 cells on one `<=64px` row (`G13`); exact failed/explicit-call fractions (`491/6,887`, `290/1,532`, `689/9,599`) live in L2 bar hover detail (`G02`).
- Deep links: `breakdown` signature & repeated-call links -> `/session?harness=<h>&session=<id>` (navigation link).
- Removals: Semantic red/amber lines (now categorical blue/violet matching Overview); 6th second-row strip cell (`G13`); repeated `26.4K` call total in strip & repeated failed counts in rate cells (`G02`); abbreviated `tsk`.
- Data-owner work: None.
- Shared changes: `dashboard/src/format.ts` (`toolNameLabel()`) + shared primitives.
- Design review: Cycles 1–6: 4 -> 7 -> 8 -> 9 -> 8 -> 8/14 (`cap`; applied: categorical blue/violet series, single-row 5-cell strip with Recovery tokens in `(i)`, removed repeated `26.4K` & failed counts in rate column, reconciled `6,887`/`1,532` explicit denominators in `jobs.md`, spelled out `tasks`/`root tool calls`, added `Other error (i)` & idle bridge definition, `data-q`). STOP B held proposal #1 (`keep`).
- approved: 2026-12-08
- stopped: 2026-12-08 cap (11/20; below 2: S1=0, S2=1, S3=1, S4=1, S5=1, S7=1, S9=1, S10=1)

---

## Models (/models)

- Archetype: `trend` (held proposal #7 kept: `Bucket` stays in page filter bar scoping Q13–Q15)
- Blueprint:

```text
+----------------------------------------------------------------------------------------------------------------------+
| topbar: [Overview] [Themes*] [Reference]   | sidebar: Verification Instruction Tools [Models*] Context Friction Cost |
+- head  Q13  data-zone=head data-q=Q13 -------------------------------------------------------------------------------+
| Models                                                                                           Open Glossary ->    |
| Verdict: Root task error rate is persistent (flat) vs. the prior 42d baseline (1.3%). (i)                            |
| Range:      2026-11-24..2026-12-08 UTC (15 days)                                                                     |
| Tasks:      1,231 clean-interactive root tasks                                                                       |
| Comparator: Trailing 14d (2026-11-25..12-08) vs. prior 42d (2026-10-14..11-24)                                       |
+- filters  Q13 Q14 Q15  data-zone=filters data-q="Q13 Q14 Q15" -------------------------------------------------------+
| [Last 14d v] [Calendar v] [Harness: All v] [Class: Clean interactive v] [Bucket: All v]  [Clear]               (i)   |
+- series  Q13  data-zone=series data-q=Q13   Model reliability over time (0..100% axis)     Higher clean / Lower err  +
| Key: -- Structural clean (i) (teal, solid) -- Root task error (blue, solid) -- Delegated task error (violet, dotted) |
|      -- Idle bridge (slate dash, spans idle days with no observation)                                                |
| Tooltip — 2026-12-06:                                                                                                |
|   Structural clean:     100.0% (157 / 157 tasks; 100% under Clean interactive filter)                                |
|   Root task error:      0.0% (0 / 157 tasks)                                                                         |
|   Delegated task error: 0.0% (0 / 12 delegated tasks)                                                                |
+- deltas  Q13  data-zone=deltas data-q=Q13 (single <=64px row; Key: [=] Persistent flat, slate) ----------------------+
| Trend gate (i): Root error (14d) | Trend gate (i): Delegated error (14d) | Structural clean (i) | Tasks with subagents|
| 0.1% (1/1,202) [=] -1.2 pp       | 0.0% (0/119) [=] -1.5 pp              | 100.0% (clean filter)| 10.2% (126 of 1,231)  |
- - - - - - - - - - - - - - - - - - - - - - - - fold (reference height 900px) - - - - - - - - - - - - - - - - - - - - -
+- breakdown  Q14 Q15  data-zone=breakdown data-q="Q14 Q15" -----------------------------------------------------------+
| Task-level cohorts (selected 15d)                                                                                    |
| Key: blue = $/task on surface-2 track ($0..$3 default; auto-scales $14 matched; lower better) | teal = structural    |
|      clean % on surface-2 (0..100%, higher better) | violet = root error % on surface-2 (0..5%, lower better)        |
| Harness · Model (Effort, Service tier)               | $/task ($0..$3)   | Clean (0..100%)| Error (0..5%)| Tasks     |
| Oh-My-Pi · claude-opus-5-5 (Medium, Standard)        | [###############.]| [#############]| [...........]| 127       |
| Claude Code · claude-opus-5-5 (Medium, Normal)       | [##############..]| [#############]| [...........]| 427       |
| Codex App Server · gpt-6.2-sol (Medium, Priority)    | [###########.....]| [#############]| [...........]|  19       |
| Antigravity CLI · gemini-4-neon-high (High, Standard)| [##..............]| [#############]| [...........]| 609       |
| Call-level latency & throughput (selected 15d)                                                                       |
| Key: TTFT (i) blue bar = P50, `|` = P95 on surface-2 0..10s (lower better) | Throughput teal on surface-2 0..120 t/s |
| Model            | Calls  | Errors | TTFT P50 bar / P95 tick (0..10s, lower) | Output throughput (0..120, higher)    |
| claude-opus-5-5  | 25,063 |      0 | [##...|..............]                  | [############........]                |
| gpt-6.2-sol      |  7,592 |      2 | [###.............|...]                  | [##########..........]                |
| Provider retries: Zero recorded retry attempts in scope.                                                             |
| > Model and effort table  |  > Provider errors  |  > Delegation topology  |  > Canary probes (0 runs in range)       |
+----------------------------------------------------------------------------------------------------------------------+
```

- Deep links: `breakdown` delegation bucket link -> `/models?project_bucket=<bucket>` (navigation link).
- Removals: Semantic red line (now categorical teal/blue/violet); hidden structural clean (restored visibly in Q13 & Q14 with `(i)` explaining the `Clean interactive` filter behavior so Q13/Q14 stay complete); ambiguous `Delegated share` (renamed `Tasks with subagents`).
- Data-owner work: None.
- Shared changes: Same shared primitives.
- Design review: Cycles 1–6: 4 -> 4 -> 5 -> 8 -> 8 -> 10/14 (`cap`; applied: restored Q13/Q14 structural-clean visibility with `(i)`, categorical series palette, keyed throughput surface-2 track, relabelled `Tasks with subagents`, spelled out `tasks`, `data-q`). STOP B held proposals #1 (`keep`), #7 (`keep`).
- approved: 2026-12-08
- stopped: 2026-12-08 cap (12/20; below 2: S1=0, S2=1, S3=1, S4=1, S5=1, S9=1, S10=1)

---

## Context (/context)

- Archetype: `trend` (held proposal #7 kept: `Bucket` stays in page filter bar scoping Q16–Q18)
- Blueprint:

```text
+----------------------------------------------------------------------------------------------------------------------+
| topbar: [Overview] [Themes*] [Reference]   | sidebar: Verification Instruction Tools Models [Context*] Friction Cost |
+- head  Q16  data-zone=head data-q=Q16 -------------------------------------------------------------------------------+
| Context                                                                                          Open Glossary ->    |
| Verdict: Cache cliff rate is improving (partial) vs. the prior 42d baseline (25.0%). (i)                             |
| Range:      2026-11-24..2026-12-08 UTC (15 days)                                                                     |
| Tasks:      1,231 clean-interactive root tasks                                                                       |
| Comparator: Trailing 14d (2026-11-25..12-08) vs. prior 42d (2026-10-14..11-24)                                       |
+- filters  Q16 Q17 Q18  data-zone=filters data-q="Q16 Q17 Q18" -------------------------------------------------------+
| [Last 14d v] [Calendar v] [Harness: All v] [Class: Clean interactive v] [Bucket: All v]  [Clear]               (i)   |
+- series  Q16  data-zone=series data-q=Q16   Cache hit, cache cliffs & daily input tokens   Higher hit / Lower cliff  +
| Chart A — Rates (0..100% axis; categorical palette):                                                                 |
|   Key: -- Cache hit (i) (blue, input tokens) -- Cache cliff (i) (violet, tasks)                                      |
|        -- Idle bridge (slate dash, spans idle days with no observation)                                              |
|   Tooltip — 2026-12-06:                                                                                              |
|     Cache hit:    96.2% (308.7M / 320.8M input tokens)                                                               |
|     Cache cliffs: 7.0% (11 / 157 tasks)                                                                              |
| Chart B — Daily input tokens (0..700M tokens; blue calendar bars on surface-2 plot track; empty gap on idle days)    |
|   Tooltip — 2026-12-07:                                                                                              |
|     Input tokens: 660.7M tokens                                                                                      |
+- deltas  Q16  data-zone=deltas data-q=Q16 (single <=64px row, 5 cells; Key: [↗] Improving partial, teal) ------------+
| Trend gate (i): Cliffs (14d) | Cache hit (i) (15d) | Cache writes (i) | Compactions (i) | Duplicate re-reads (i)     |
| 7.8% (94/1,202) [↗] -17.2 pp | 97.4% (4.20B/4.31B) | 66.8M tokens     | 73 compactions  | 584 duplicate re-reads     |
- - - - - - - - - - - - - - - - - - - - - - - - fold (reference height 900px) - - - - - - - - - - - - - - - - - - - - -
+- breakdown  Q17 Q18  data-zone=breakdown data-q="Q17 Q18" -----------------------------------------------------------+
| Cache hit rate (i: share of input tokens served from prompt cache; higher is better) & cache cliffs (lower is better)|
| Key: blue = cache hit % on surface-2 track 0..100% | violet = cache cliff % on surface-2 track 0..25%                |
| Harness · Model                      | Cache hit (0..100%)    | Cache cliff (0..25%)   | Tasks                       |
| Claude Code · claude-opus-5-5        | [####################] | [#######.............] | 427                         |
| Antigravity CLI · gemini-4-neon-high | [###################.] | [####................] | 614                         |
| Oh-My-Pi · claude-opus-5-5           | [###################.] | [###############.....] | 146                         |
| Cache writes, compactions & re-reads (5m/1h (i): blank when harness omits TTL split; Explicit/Inferred (i))          |
| Harness · Model                      | Total write tokens | 5m tokens(i)| 1h tokens(i)| Explicit(i)|Inferred(i)|Re-reads|
| Claude Code · claude-opus-5-5        |              41.1M |       29.9M |       11.3M |         18 |          0 | 492   |
| Oh-My-Pi · claude-opus-5-5           |              18.6M |             |             |          0 |         42 |  35   |
| Antigravity CLI · gemini-4-neon-high |                  0 |             |             |          0 |         13 |  42   |
| > Top uncached sessions (starts folded per G07; columns: Session link [Copy], Harness, Uncached input tokens,        |
|   Total input tokens, Cache hit, Usage events — verified links: 6adb…e11c, 5387…b756)                                |
+----------------------------------------------------------------------------------------------------------------------+
```

- Deep links: `breakdown` uncached session link -> `/session?harness=<h>&session=<id>` (item navigation link; live-verified to `6adb2363-7197-47fa-9fe7-3484986ee11c`; second session `5387…b756` walked in `jobs.md`).
- Removals: Implicit token units in Q17 write headers (renamed `Total write tokens`, `5m tokens`, `1h tokens`); abbreviated `584 dupl.`; unverified `0` in Antigravity TTL split cells (left blank unless TTL measured); open-by-default Q18 table (folded per `G07`); 6th strip cell (`Cliffs 15d` lives in Chart A & Gate `(i)` so strip stays 5 cells on one row).
- Data-owner work: None.
- Shared changes: Same shared primitives.
- Design review: Cycles 1–6: 4 -> 5 -> 7 -> 9 -> 8 -> 10/14 (`cap`; applied: token units in Q17 headers, expanded `584 duplicate re-reads`, blank unreported Antigravity TTL splits, walked `5387…b756`, folded Q18 default, Chart B track key, `data-q`). STOP B held proposals #1 (`keep`), #7 (`keep`).
- approved: 2026-12-08
- stopped: 2026-12-08 cap (9/20; below 2: S1=0, S2=1, S3=1, S4=1 (partly could not tell), S5=1, S7=1, S9=0, S10=1)

---

## Friction (/friction)

- Archetype: `trend`
- Blueprint:

```text
+----------------------------------------------------------------------------------------------------------------------+
| topbar: [Overview] [Themes*] [Reference]   | sidebar: Verification Instruction Tools Models Context [Friction*] Cost |
+- head  Q19  data-zone=head data-q=Q19 -------------------------------------------------------------------------------+
| Friction                                                                                         Open Glossary ->    |
| Verdict: Assistant correction rate is persistent (flat) vs. the prior 42d baseline (9.4%). (i)                       |
| Range:            2026-11-24..2026-12-08 UTC (15 days)                                                               |
| Tasks:            1,231 clean-interactive root tasks                                                                 |
| Labelled prompts: 346 labelled prompts                                                                               |
| Comparator:       Trailing 14d (2026-11-25..12-08) vs. prior 42d (2026-10-14..11-24)                                 |
+- filters  Q19 Q20 Q21  data-zone=filters data-q="Q19 Q20 Q21" -------------------------------------------------------+
| [Last 14d v] [Calendar v] [Harness: All v] [Class: Clean interactive v] [Bucket: All v]  [Clear]               (i)   |
+- series  Q19  data-zone=series data-q=Q19   Assistant corrections, interrupts & steers             Lower is better   +
| Chart A — Rate line (0..60% axis; categorical palette):                                                              |
|   Key: -- Assistant correction % (blue, labelled prompts) -- Unlabelled bridge (slate dash, no labelled prompts)     |
|   Tooltip — 2026-12-01:                                                                                              |
|     Assistant correction: 6.7% (6 / 90 labelled prompts)                                                             |
|   Tooltip — 2026-12-02:                                                                                              |
|     Assistant correction: 50.0% (10 / 20 labelled prompts)                                                           |
| Chart B — Daily event counts (0..15 events; calendar bars on surface-2 plot track; empty gap on idle days)           |
|   Key: [] Interrupt events (violet) [] Steer events (teal)                                                           |
|   Tooltip — 2026-12-01:                                                                                              |
|     Interrupt events: 0                                                                                              |
|     Steer events:     4                                                                                              |
+- deltas  Q19  data-zone=deltas data-q=Q19 (single <=64px row; Key: [=] Persistent flat, slate) ----------------------+
| Trend gate (i): Assistant corrections (14d) | Interrupted tasks (15d) (i) | Steered tasks (15d) (i)                  |
| 11.5% (37/322) [=] +2.1 pp                  | 1.8% (22 / 1,231 tasks)     | 1.1% (14 / 1,231 tasks)                  |
- - - - - - - - - - - - - - - - - - - - - - - - fold (reference height 900px) - - - - - - - - - - - - - - - - - - - - -
+- breakdown  Q20 Q21  data-zone=breakdown data-q="Q20 Q21" -----------------------------------------------------------+
| Shared key (all 3 share panels): blue fill = share | surface-2 unfilled track = 0..100%                              |
| Friction targets (i)                                                                                                 |
| Target               | Share of 346 labelled prompts (0..100%)                                                       |
| None                 | [###############.....]                                                                        |
| Assistant            | [##..................]                                                                        |
| Environment/tooling  | [##..................]                                                                        |
| External/user        | [....................]                                                                        |
| Correction kinds                                                                                                     |
| Kind                 | Share of 83 corrected (0..100%) | Mean rework score (i: 0 none – 2 severe; lower is better)   |
| Wrong approach       | [#######.............]          | 0.87 / 2                                                    |
| Incomplete           | [######..............]          | 0.28 / 2                                                    |
| Ignored instruction  | [###.................]          | 1.00 / 2                                                    |
| Behavioral regimes   Pool (i: 1,234 snapshot tasks vs 1,231 daily rollup tasks across UTC midnight)                  |
| Regime (i)                  | Terminal outcome (i) | Share of 1,234 tasks (0..100%) | Observed corrected (i: labelled) |
| High context or cache cliff | Clean accepted       | [###########.........]         | 0.0% (0 / 71)                  |
| Clean execution             | Clean accepted       | [#...................]         | 0.0% (0 / 14)                  |
| High context or cache cliff | Continued            | [#...................]         | 0.0% (0 / 76)                  |
| > Full regimes  |  > Handoff intents  |  > Prompt specificity  |  > Rework severity  |  > Recent friction tasks      |
+----------------------------------------------------------------------------------------------------------------------+
```

- Deep links: `breakdown` recent friction task link -> `/session?harness=<h>&session=<id>` (navigation link).
- Removals: Unkeyed Chart B track; ambiguous regime follow-up denominator (named `Observed corrected (i: Jev-labelled follow-up subset of tasks in each regime)`).
- Data-owner work: None.
- Shared changes: Same shared primitives.
- Design review: Cycles 1–6: 2 -> 5 -> 7 -> 10 -> 10 -> 8/14 (`cap`; applied: categorical blue/teal/violet series, Chart B surface-2 track key, explicit `Observed corrected (i)` denominator definition, `data-q`). STOP B held proposal #1 (`keep`).
- approved: 2026-12-08
- stopped: 2026-12-08 cap (8/20; below 2: S1=0, S2=1, S3=0, S4=1, S5=0, S7=1, S9=0, S10=1)

---

## Cost (/cost)

- Archetype: `trend`
- Blueprint:

```text
+----------------------------------------------------------------------------------------------------------------------+
| topbar: [Overview] [Themes*] [Reference]   | sidebar: Verification Instruction Tools Models Context Friction [Cost*] |
+- head  Q22  data-zone=head data-q=Q22 -------------------------------------------------------------------------------+
| Cost                                                                                             Open Glossary ->    |
| Verdict: Errored spend share is improving (resolved) vs. the prior 42d baseline (5.1%). (i)                          |
| Range:      2026-11-24..2026-12-08 UTC (15 days)                                                                     |
| Tasks:      1,231 clean-interactive root tasks                                                                       |
| Comparator: Trailing 14d (2026-11-25..12-08) vs. prior 42d (2026-10-14..11-24)                                       |
+- filters  Q22 Q23 Q24  data-zone=filters data-q="Q22 Q23 Q24" -------------------------------------------------------+
| [Last 14d v] [Calendar v] [Harness: All v] [Class: Clean interactive v] [Bucket: All v]  [Clear]               (i)   |
+- series  Q22  data-zone=series data-q=Q22   Daily trace spend & shares                   Lower errored is better     +
| Chart A — Daily spend ($0..$300 USD; calendar bars on surface-2 plot track; empty gap on idle days):                 |
|   Key: [] Root spend (blue)  [] Subagent spend (teal)                                                                |
| Chart B — Daily shares (0..100% axis; categorical palette):                                                          |
|   Key: -- Subagent share (teal) -- Errored share (violet) -- Idle bridge (slate dash, spans idle days)               |
| Tooltip — 2026-12-01:                                                                                                |
|   Total spend:    $283.62 USD                                                                                        |
|   Root spend:     $197.17 USD                                                                                        |
|   Subagent spend: $86.45 USD                                                                                         |
|   Subagent share: 30.5% of daily spend                                                                               |
|   Errored spend:  $0.00 USD                                                                                          |
|   Errored share:  0.0% of daily spend                                                                                |
+- deltas  Q22  data-zone=deltas data-q=Q22 (single <=64px row, 5 cells; Key: [↑] Improving resolved, green) ---------+
| Trend gate (i): Errored (14d) | Total spend (15d) (i) | Subagent share (15d)                    | Per clean task (i)  | Per verified edit (i)|
| 0.0% ($0/$1,551) [↑] -5.1 pp  | $1,593.67 USD         | 45.7% of total spend ($727.79 subagent) | $1.29 per clean task| $4.83 per edit       |
- - - - - - - - - - - - - - - - - - - - - - - - fold (reference height 900px) - - - - - - - - - - - - - - - - - - - - -
+- breakdown  Q23 Q24  data-zone=breakdown data-q="Q23 Q24" -----------------------------------------------------------+
| Shared key (all 3 spend rankings): blue fill = spend | surface-2 unfilled track = $0..$1,000 USD                     |
| Spend by project bucket                                                                                              |
| Bucket              | Spend ($0..$1,000 USD) | Subagent share | $/clean task | Clean tasks                           |
| oh-my-pi-config     | [#############.......] |          45.2% |        $2.07 | 317                                   |
| enaible-analyzers   | [######..............] |          69.0% |        $3.37 |  96                                   |
| agent-introspection | [#####...............] |           0.0% |        $0.42 | 624                                   |
| Spend by bucket class                                                                                                |
| Bucket class        | Spend ($0..$1,000 USD) | Subagent share | $/task       | Tasks                                 |
| Config & tooling    | [####################] |          51.5% |        $2.13 | 461                                   |
| Code repository     | [############........] |          37.9% |        $0.82 | 721                                   |
| Spend by service tier                                                                                                |
| Service tier        | Spend ($0..$1,000 USD) | Tasks          | Cache hit (input token base)                         |
| Normal              | [####################] |            438 | 97.9% (2.48B input tokens)                           |
| Standard            | [###########.........] |            768 | 96.7% (1.74B input tokens)                           |
| Priority            | [#...................] |             25 | 95.7% (86.7M input tokens)                           |
| > Bucket, class & service-tier lookup tables                                                                         |
| Long-tail sessions                                                                                                   |
|   Threshold:           At least $50 spend or 60 min duration                                                         |
|   Tail sessions:       12 of 138 sessions                                                                            |
|   Tail share of spend: 78.0% of selected spend                                                                       |
| > Long-tail sessions table (12 rows, starts folded)                                                                  |
+----------------------------------------------------------------------------------------------------------------------+
```

- Note: `Total spend (i)` includes `Sidecar judges: $0.03 USD (365 clean-interactive root calls, selected 15d)` and `Per verified edit (i)` includes `$497.46 across 103 verified source edits` so `deltas` stays 5 cells on one `<=64px` row (`G13`).
- Deep links: `breakdown` bucket link -> `/cost?project_bucket=<bucket>` (`cost.by_bucket.tasks`); long-tail session link -> `/session?harness=<h>&session=<id>` (item navigation link).
- Removals: Semantic red on Errored share line (now categorical violet); 6th second-row strip cell (`G13`).
- Data-owner work: None.
- Shared changes: Same shared primitives.
- Design review: Cycles 1–6: 4 -> 5 -> 6 -> 9 -> 9 -> 9/14 (`cap`; applied: categorical blue/teal/violet series, single-row 5-cell strip with Sidecar & Verified-edit base in `(i)`, Chart A track key, `data-q`). STOP B held proposal #1 (`keep`).
- approved: 2026-12-08
- stopped: 2026-12-08 cap (11/20; below 2: S1=0, S2=1, S3=1, S4=1, S5=1, S6=1, S9=1, S10=1)

---

## Pipeline (/pipeline)

- Archetype: `overview-map` (held proposal #3 kept: `jev-judgments` and `parity-l2` extensions below `summary`/`next`)
- Blueprint:

```text
+----------------------------------------------------------------------------------------------------------------------+
| topbar: [Overview] [Themes] [Reference*]   | sidebar: [Pipeline*]  Coverage grid  Glossary                           |
+- head  Q25  data-zone=head data-q=Q25 -------------------------------------------------------------------------------+
| Pipeline                                                                                    Open Coverage grid ->    |
| Verdict: Inspect unexplained coverage cells and Antigravity parity before trusting affected metrics. (i)             |
+- map  Q25  data-zone=map data-q=Q25   Pipeline health checks                                       key inside zone --+
| Key (in view): [✓] Healthy (green) [✕] Unexplained foreign rows (red) [!] Source & facts counts differ (amber)       |
| System & host checks (not harness-filtered):                                                                         |
|   Loaders (Current):           [✓] 22 of 22 on schedule                                                              |
|   Hook spools (i) (Current):   [✓] Hosts: 2 reporting | Age: 18 s | Pending: 0 | Rejected: 0                         |
|   Sanitization (i) (All-time): [✓] Violations: 0 of 504.2K stored rows                                               |
| Per-harness checks   [Harness: All v] [Clear]   (Coverage & Host parity: selected 15d; Parity: 7d; Freshness: 24h)   |
| Check            | Antigravity CLI | Claude Code | Codex App Server | Codex CLI | Codex Exec | Oh-My-Pi              |
| Coverage cells   | [✓]             | [✕]         | [✓]              | [✓]       | [✓]        | [✕]                   |
| Source parity (i)| [!]             | [✓]         | [✓]              | [✓]       | [✓]        | [✓]                   |
| Fact lag (24h)   | 1.1 min         | 0 s         | 57.9 min         |           | 17 s       | 65.8 min              |
| Host parity (i)  | Blue fill on surface-2 track 0..100% calls carrying host name (overall 31.3%, 24.1K/76.9K)        |
| Hover detail — Source parity × Antigravity CLI:                                                                      |
|   State:       Parity mismatch (source and facts counts differ)                                                      |
|   Operations:  5,015 of 5,044                                                                                        |
|   Input delta: -0.6% input tokens                                                                                    |
|   Window:      Trailing 7d                                                                                           |
| Hover detail — Fact lag × Oh-My-Pi:                                                                                  |
|   Lag:         3,947 seconds (65.8 min; max across active sources)                                                   |
|   Window:      Last 24h logs                                                                                         |
|   Missing:     0 missing-fact sources                                                                                |
- - - - - - - - - - - - - - - - - - - - - - - - fold (reference height 900px) - - - - - - - - - - - - - - - - - - - - -
+- summary  Q26  data-zone=summary data-q=Q26 --------------+- next  Q26  data-zone=next data-q=Q26 -------------------+
| Jev decisions   [Last 14d v] (2026-11-24..12-08 UTC)      | Jev failure & rubric audit                               |
| Calls:                    1,453                           | Failed rows:        0 in scope                           |
| Attempts:                 1,453                           | Rubric version mix: 100% modern (0 legacy)               |
| Retry rate:               0.0%                            | Rubric versions:    1                                    |
| Decision spend:           $0.22 USD                       | (Failure reasons render conditionally when Failed > 0)   |
| Decision latency median:  248 ms                          |                                                          |
| Decision latency P95 (i): 448 ms                          |                                                          |
+- jev-judgments  Q26  data-zone=jev-judgments data-q=Q26 (all 11 judgments visible, zero scroll trap) ----------------+
| Key: blue fill = fired or populated rate (i: Binary >=0.5 fired; Choice/Score populated) | surface-2 track 0..100%   |
|      Mean value (i): probability & confidence on 0–1 scale; rubric score on 0–2 scale; blank when not emitted        |
| Judgment            | Primitive (i) | Base              | Fired or populated (0..100%) | Mean confidence or score (i)|
| Sentiment           | Score         | 1,453 prompts     | [####################]       | 0.97 confidence (0–1)       |
| Task type           | Choice        | 1,453 prompts     | [####################]       | 0.74 confidence (0–1)       |
| Correction kind     | Choice        | 104 corrections   | [####################]       |                             |
| Prompt specificity  | Score         | 1,453 prompts     | [#################...]       | 1.46 / 2 score (0–2)        |
| Handoff any fits    | Binary (i)    | 1,453 prompts     | [################....]       | 0.65 probability (0–1)      |
| Handoff intent      | Choice        | 1,453 prompts     | [################....]       |                             |
| Complexity          | Score         | 1,453 prompts     | [###############.....]       | 1.21 / 2 score (0–2)        |
| Rework severity     | Score         | 104 corrections   | [#############.......]       | 0.74 / 2 score (0–2)        |
| Proactive gap       | Binary (i)    | 1,453 prompts     | [##..................]       | 0.20 probability (0–1)      |
| Friction target     | Choice        | 1,453 prompts     | [##..................]       | 0.87 confidence (0–1)       |
| Correction          | Binary (i)    | 1,453 prompts     | [#...................]       | 0.17 probability (0–1)      |
+- parity-l2  Q25 Q27  data-zone=parity-l2 data-q="Q25 Q27" (fold labels are names only) ------------------------------+
| > Loaders  |  > Hook spools  |  > Fact freshness  |  > Source parity  |  > Host parity  |  > Hook-OTel parity        |
| > Output length parity  |  > Sidecar judges  |  > Canary probes  |  > Registry exceptions                            |
+----------------------------------------------------------------------------------------------------------------------+
```

- Deep links: `head` & `map` coverage link -> `/pipeline/coverage?harness=<h>` (navigation link).
- Removals: Unwalked lag estimates (replaced with live-walked `1.1 min`, `0 s`, `57.9 min`, blank idle, `17 s`, `65.8 min` reconciling `3,947 s` max); `Ninety-fifth pct` phrasing (now `Decision latency P95 (i)`).
- Data-owner work: Deferred to user (`dashboard/server/pipeline.ts` closed verdict template).
- Shared changes: Same shared primitives.
- Design review: Cycles 1–6: 3 -> 4 -> 6 -> 6 -> 6 -> 7/14 (`cap`; applied: live-walked per-harness lag matching `3,947 s` max, `Decision latency P95 (i)`, `data-q`). STOP B held proposals #1 (`keep`), #3 (`keep`).
- approved: 2026-12-08
- stopped: 2026-12-08 cap (12/20; below 2: S3=0, S4=0, S5=1, S9=1, S10=0)

---

## Coverage grid (/pipeline/coverage)

- Archetype: `overview-map` (held proposal #4 kept: per-harness healthy-share bars stay in `summary`)
- Blueprint:

```text
+----------------------------------------------------------------------------------------------------------------------+
| topbar: [Overview] [Themes] [Reference*]   | sidebar: Pipeline  [Coverage grid*]  Glossary                           |
+- head  Q28  data-zone=head data-q=Q28 -------------------------------------------------------------------------------+
| Coverage grid                                                                                   Back to Pipeline ->  |
| Verdict: 21 of 390 signal-by-harness cells have unexplained foreign rows and require investigation.                  |
| Range:      2026-11-24..2026-12-08 UTC (15 days)                                                                     |
| Dimensions: 65 visible (i) harness-scoped signals × 6 harnesses                                                      |
+- filters  Q28  data-zone=filters data-q=Q28 -------------------------------------------------------------------------+
| [Harness: All v] [View: All views v] [State: All v] [Search signal...]  [Clear]                                 (i)  |
+- map  Q28  data-zone=map data-q=Q28   Signal by harness coverage matrix (view groups collapsible; <=50 open rows) ---+
| Key (in view): [✓] healthy (green: own >0, unexplained =0) · [○] no events (slate: expected route, 0 rows)           |
|                [·] not applicable (slate: harness omits signal) · [✕] unexplained (red: unexplained foreign >0)      |
| Signal (scope=row)            | Antigravity CLI | Claude Code    | Codex App Server | Codex CLI | Codex Exec | Oh-My-Pi|
| Pipeline (3 signals, open)    |                 |                |                  |           |            |         |
|   Fact freshness              | [✓]             | [✕]            | [✓]              | [✓]       | [✓]        | [✓]     |
|   Source parity               | [✓]             | [✕]            | [✓]              | [✓]       | [✓]        | [✓]     |
|   Sidecar LLM judges          | [·]             | [○]            | [·]              | [·]       | [·]        | [✕]     |
| Hover detail — Fact freshness × Claude Code:                                                                         |
|   Route (i):        Claude LLM request (`claude.llm_request`)                                                        |
|   Own rows:         13,583                                                                                           |
|   Foreign rows (i): 12,530                                                                                           |
|   Unexplained:      12,530                                                                                           |
|   Reason:           Unexplained foreign rows on another harness's route                                              |
| > Overview (1) · Verification (9) · Instruction (2) · Tools (13) · Models (12) · Context (9) · Friction (14) · Cost(2)|
- - - - - - - - - - - - - - - - - - - - - - - - fold (reference height 900px) - - - - - - - - - - - - - - - - - - - - -
+- summary  Q28  data-zone=summary data-q=Q28 --------------+- next  Q28  data-zone=next data-q=Q28 -------------------+
| Healthy share of applicable cells by harness              | Investigate unexplained cells                            |
| Key: green fill = healthy | surface-2 track = 0..100%     | Filter matrix to unexplained foreign rows:               |
| Antigravity CLI  [####################]                   |   Show unexplained cells ->                              |
| Codex CLI        [###################.]                   | Top affected harnesses:                                  |
| Oh-My-Pi         [###################.]                   |   Claude Code (unexplained cells) ->                     |
| Codex Exec       [###################.]                   |   Oh-My-Pi (unexplained cells) ->                        |
| Codex App Server [###################.]                   |                                                          |
| Claude Code      [#############.......]                   |                                                          |
+----------------------------------------------------------------------------------------------------------------------+
```

- Deep links: `head` `Back to Pipeline ->` (`<a>` link) -> `/pipeline`; `next` `Show unexplained cells ->` -> `/pipeline/coverage?state=unexplained`.
- Removals: Open 83-row expansion; `strays` drift; duplicate `Views:` head row.
- Data-owner work: None.
- Shared changes: Same shared primitives.
- Design review: Cycles 1–6: 8 -> 8 -> 9 -> 9 -> 10 -> 11/14 (`cap`; applied: walked `Source parity × Claude Code` and `Sidecar × Oh-My-Pi` in `jobs.md`, `data-q`). STOP B held proposals #1 (`keep`), #4 (`keep`).
- approved: 2026-12-08
- stopped: 2026-12-08 cap (13/20; below 2: S1=0, S3=1, S4=1, S5=1, S9=0)

---

## Session (/session)

- Archetype: `reference` (held proposal #5 kept: `lineage` placed above `lookup`)
- Blueprint:

```text
+----------------------------------------------------------------------------------------------------------------------+
| topbar: [Overview] [Themes] [Reference*]   | sidebar: Pipeline  Coverage grid  Glossary                              |
+- head  Q29  data-zone=head data-q=Q29 -------------------------------------------------------------------------------+
| Reference / Session                                                                                                  |
| Session                                                                                                  Back ->     |
| Turns in chronological order; select a turn to inspect its linked calls and signals.                                 |
| Harness:           Codex App Server                                                                                  |
| Session:           01a2…f824 [Copy]                                                                                  |
| Started:           2026-12-04 17:44 UTC                                                                              |
| Turns:             3                                                                                                 |
| Tool calls:        524                                                                                               |
| Failed tool calls: 34                                                                                                |
| User signals:      282                                                                                               |
+- lineage  Q29  data-zone=lineage data-q=Q29   Turn trajectory                                      key inside zone --+
| Key (in view): [■] Abandoned red verify (red)  [◐] Steered (amber)  [●] Clean accepted (green)                       |
| Verify (i): highest verification tier after final source edit, independent of terminal outcome                       |
| +----------------------------------+     +----------------------------------+     +----------------------------------+
| | Turn 1                           | --> | Turn 2                           | --> | Turn 3                           |
| | Started:  17:44:52 UTC           |     | Started:  18:20:31 UTC           |     | Started:  19:24:47 UTC           |
| | Duration: 35.7 min               |     | Duration: 20 s                   |     | Duration: 1 min 43 s             |
| | Outcome:  [■] Abandoned red      |     | Outcome:  [◐] Steered            |     | Outcome:  [●] Clean accepted     |
| | Verify:   Failed verification    |     | Verify:   No verification        |     | Verify:   No verification        |
| | Calls:    499                    |     | Calls:    4                      |     | Calls:    21                     |
| | Failed:   34                     |     | Failed:   0                      |     | Failed:   0                      |
| | Spend:    $14.49 USD             |     | Spend:    $0.36 USD              |     | Spend:    $1.59 USD              |
| +----------------------------------+     +----------------------------------+     +----------------------------------+
- - - - - - - - - - - - - - - - - - - - - - - - fold (reference height 900px) - - - - - - - - - - - - - - - - - - - - -
+- lookup  Q29  data-zone=lookup data-q=Q29   Diagnostic turn attributes & session-level summaries --------------------+
| Turn diagnostics (columns not on nodes above):                                                                       |
| Turn | Bucket              | Class           | Model       | Effort | Task type | Regime (i)           | Structural clean (i)|
| 1    | agent-introspection | Code repository | gpt-6.2-sol | Medium | Bugfix    | Abandoned red verify | Yes         |
| Session-level summaries (aggregated across the full session — not turn-split):                                       |
|   Usage by model/effort (i: sourced from usage events; separate grain from model calls):                             |
|     Model        | Effort | Usage events | Input tokens | Cached input | Output tokens | Reasoning tokens            |
|     gpt-6.2-sol  | Medium |          204 |        44.6M |        42.7M |        102.9K | 36.7K                       |
|   Model calls by outcome (i: sourced from model calls):                                                              |
|     Outcome      | Calls  | TTFT P50 (i) | Total duration P50 (i)                                                    |
|     Succeeded    |    206 |       2.88 s | 6.36 s                                                                    |
| > Tool calls (first 500 loaded when session exceeds cap)  [Turn: All v] [Outcome: All v]                             |
| > User signals (aligned via Turn link or UTC timestamp)   [Turn: All v]                                              |
+----------------------------------------------------------------------------------------------------------------------+
```

- Deep links: `head` `Back ->` -> real referrer (`history.back()` or `/overview`).
- Removals: Duplicate `524` & `282` counts from fold labels (`G02`); bare `Clean` header (now `Structural clean (i)` + `Regime (i)`).
- Data-owner work: Deferred to user (`dashboard/server.ts` / `views.ts`: optional server-side `task_id` filter on `/api/session` so turn focus fetches calls beyond the 500-row session cap; UI explicitly notes when capped).
- Shared changes: Same shared primitives + `TurnLineageStrip` in `Session.tsx`.
- Design review: Cycles 1–6: 4 -> 5 -> 11 -> 9 -> 10 -> 8/14 (`cap`; applied: `Structural clean (i)` & `Regime (i)`, removed duplicate counts from fold labels, deferred server-side `task_id` filter cleanly, `data-q`). STOP B held proposals #1 (`keep`), #5 (`keep`).
- approved: 2026-12-08
- stopped: 2026-12-08 cap (10/20; below 2: S1=0, S2=1, S3=0, S4=0, S5=1, S7=1, S9=1)

---

## Glossary (/glossary)

- Archetype: `reference` (held proposal #6 kept: `lineage` closed by default and bound to selected lookup row)
- Blueprint:

```text
+----------------------------------------------------------------------------------------------------------------------+
| topbar: [Overview] [Themes] [Reference*]   | sidebar: Pipeline  Coverage grid  [Glossary*]                           |
+- head  Q30  data-zone=head data-q=Q30 -------------------------------------------------------------------------------+
| Glossary                                                                                        Open Pipeline ->     |
| Filter by view or alignment, expand any row for its full formula, or select a signal to view its capture path.       |
| Core concepts:          11 definitions                                                                               |
| Total signals:          87 signals                                                                                   |
| Harness-scoped signals: 80 signals                                                                                   |
| System-scoped signals:  7 signals                                                                                    |
| Harness support rows:   480 rows (i: 80 harness-scoped × 6 harnesses = 480; 65 visible × 6 = 390 on Coverage grid)   |
+- filters  Q30  data-zone=filters data-q=Q30 (Search filters concepts & signals; View/Alignment scope signal table) --+
| [Search term, signal, route...]  [Clear]                                                                        (i)  |
+- lookup  Q30  data-zone=lookup data-q=Q30   Core concepts & signal catalogue (sortable, collapsible, <=50 open rows) +
| Core Facts v2 concepts (sortable; zero digits in titles):                                                            |
|   Concept ^                 | Summary (<=40 chars; chevron expands full definition)                                  |
|   Longitudinal trend states | Recent vs. prior trend classification  [>]                                             |
|   Structural clean          | Outcome-free provenance/timing filter  [>]                                             |
| Signal definitions & capture provenance   [View: All views v] [Alignment: All v]   (Pipeline 9 open; 8 views folded) |
|   Signal ^       | Unit (i)^ | Scope (i)^  | Formula summary (<=40 chars)       | Harnesses | Alignment (i)          |
|   Loader refresh | Status    | System      | View refresh status & exceptions[>]|           | System scope           |
|   Fact freshness | Seconds   | Per harness | SigNoz vs. fact latest timestamp[>]| 6         | Aligned: 6 [Lineage]   |
|   Open-state example — Fact freshness (closed by default; verbatim registry formula):                                |
|     Formula: Per harness and source: max(ts) in SigNoz minus max(ts) in introspection over the last day. Rows for    |
|              idle harnesses report their last activity.                                                              |
| > Overview (1) · Verification (11) · Instruction (2) · Tools (14) · Models (22) · Context (11) · Friction (15) · Cost(2)|
- - - - - - - - - - - - - - - - - - - - - - - - fold (reference height 900px) - - - - - - - - - - - - - - - - - - - - -
+- lineage  Q30  data-zone=lineage data-q=Q30   Selected signal provenance (closed by default; opens on row select) ---+
| Key: Aligned (green: matches canonical formula) · Differs (amber: partial source) · `-->` telemetry ingestion flow   |
| Selected signal: Fact freshness   Harness: [Oh-My-Pi v]                                                              |
|   Oh-My-Pi capture (Aligned) --> SigNoz raw telemetry --> Fact freshness view --> Pipeline view                      |
|   Node detail (i): Route key `omp.chat` — canonical telemetry stream mapping to Fact freshness                       |
+----------------------------------------------------------------------------------------------------------------------+
```

- Deep links: `lookup` signal view link -> target view route (navigation link).
- Removals: `0` in `Loader refresh` Harnesses cell (now blank per `G18`); run-on `87 signals (80 + 7)` head row (split into 3 labelled rows); duplicate `= 87 signals total` in lookup heading; catalogue-only View/Alignment filters moved into signal table panel (`D11`).
- Data-owner work: None.
- Shared changes: Same shared primitives.
- Design review: Cycles 1–6: 7 -> 7 -> 10 -> 11 -> 12 -> 10/14 (`cap`; applied: blank Harnesses on system-scoped signal, split signal counts onto separate head rows, removed duplicate total, moved View/Alignment into signal table panel, keyed `-->` arrow direction, `data-q`). STOP B held proposals #1 (`keep`), #6 (`keep`).
- approved: 2026-12-08
- stopped: 2026-12-08 cap (11/20; below 2: S1=1, S2=1, S4=1, S5=0, S7=1, S9=0, S10=1)
