# Review: Verification (/verification)

- Date: 2026-12-09
- Mode / loop / pack / style: `adjust` / `hill-climb` / `dashboard` / `project (Scientific Lab Notebook, exemplar: overview)`
- Scope: Verification (`/verification`)
- Branch: `feat/ux-verification` (isolated worktree from `feat/ux-overview-agy` @ `f9bcba8`; zero edits to shared shell/primitives)
- Captures: `1024`, `1440`, `1920` across all 3 main tabs (`Daily trajectories`, `Depth & adoption`, `Guardrails & audits`) plus all 6 audit sub-tabs (`Abandoned red`, `Gate bypasses`, `Policy denials`, `Verification kinds`, `Lifecycle hooks`, `Approval decisions`) and live interactive hover/sort/fold states (`scratch/hc-verification/c1..c4/`)
- Could not check: none (all 14 viewport/tab/sub-tab captures, SVG text overlap/clipping probes, `1024px` table overflow probes, hover sync, donut hover, sorting, and row folding executed against live ClickHouse data on port `4182`)
- Exit (hill-climb): **PASS — `19/20`** reached in Cycle 3 (`S1..S9 = 2, S10 = 1`) and confirmed in Cycle 4 (`S1..S2, S4..S10 = 2, S3 = 1`, zero `0`s, zero untraced elements, `0` console/page errors, `0 px` overflow at `1024/1440/1920`, `0` SVG text overlaps/clipping, `0 px` tab/sub-tab jitter). Per `hill-climb.md` STOP C, the single minor confirming-cycle item (donut hover middot wrap) is recorded below as `proposed` without extra code churn.
- Deferred to the data/shared owner:
  - Server-side prior 42-day comparator for `Post-edit VCS diff` in `verification.trend` (`dashboard/server/views.ts`)
  - Background rollup/snapshot refresh cadence alignment between `daily_anchor_rollups` (`383` edited tasks) and `task_diagnostics_snapshot` (`390` edited tasks)
  - Shared-file items locked outside Verification scope: `DailyChart` tooltip `(n X)` formatting (`charts.tsx`), `InfoNote` `omp:` route label (`components.tsx`), and shared shell `FilterBar` placement (`App.tsx`)

## Scorecard

| item                      | C1 (`research`) | C2 (`research`) | C3 (`research`) | C4 confirming (`research`) | Cycle 4 confirming evidence                                                                                                                                                                         |
| ------------------------- | --------------: | --------------: | --------------: | -------------------------: | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| S1 cold read              |               0 |               1 |               2 |                          2 | 4-up highlight strip + 3-track Daily trajectories read cleanly on cold open; bases, deltas (`pp`), polarity hints (`↑`/`↓`), and `Caught` explainer complete                                        |
| S2 head, title and crumbs |               2 |               2 |               2 |                          2 | Static `Verification` title, clean `Themes / Verification` crumbs, static 3-tab toolbar + UTC span (`11-26..12-10 UTC`) with hover details                                                          |
| S3 facts and sentences    |               1 |               2 |               2 |                          1 | Clean `dt`/`dd` rows, single-line `99 tasks`/`291 tasks`, blank absent `Command`; 1 minor hover-state middot wrap on donut center (`Unit tests green ·`)                                            |
| S4 explanations and keys  |               0 |               1 |               2 |                          2 | Uniform `60px` panel heads with top-right `[chart guide]` & `[data note]` popovers; conditional `◇ < 20` and `Idle bridge` keys; zero SQL jargon in popovers                                        |
| S5 spacing and balance    |               0 |               1 |               2 |                          2 | `0 px` overflow across all 14 states including `Abandoned red` at `1024px`; `0 px` tab/sub-tab jitter; clean alignment across `1024`, `1440`, and `1920`                                            |
| S6 area contrast          |               2 |               2 |               2 |                          2 | Scientific Lab Notebook `#f6f8f7` canvas, `#fcfdfc` surfaces, `1px` hairlines via `tokens.css` variables only (zero colour/font literals)                                                           |
| S7 controls               |               1 |               2 |               2 |                          2 | All 6 audit sub-tabs default to active `aria-sort="descending"` with `↓`; 15-row folding toggle verified; synced daily hover + hover-linked donut verified                                          |
| S8 form versus shape      |               1 |               2 |               2 |                          2 | Q4 `trend` -> 3 synced rate tracks (independent y-scales) + 2 volume bar tracks; Q5 `share` -> linked donut + 100% stacked bar & `0–30%` diff comparison; Q6 `lookup` -> 6 sortable/foldable tables |
| S9 said once              |               0 |               1 |               2 |                          2 | Removed duplicate Guardrails KPI strip, redundant tab-bar counts, and untraced harness card; `Policy denials` and `bypass calls` wording unified across tabs                                        |
| S10 true values           |               1 |               2 |               1 |                          2 | Consistent `Latest 25 of 91` scope captions, `86 bypass calls`, measured `0` vs `2` in `Edited red`, rounded `pp` deltas matching displayed 1-decimal rates                                         |
| **total**                 |        **8/20** |       **16/20** |       **19/20** |                  **19/20** | **PASS (`>= 19/20` confirmed across two consecutive fresh-context cycles)**                                                                                                                         |

## Form versus shape

| question                                                                 | shape    | panel                                                                              | current form                                                                                                                              | pack-table form                       | match (rule id)      |
| ------------------------------------------------------------------------ | -------- | ---------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------- | -------------------- |
| Q4: Daily verification discipline, diff adoption, abandoned red & volume | `trend`  | `Daily verification rates` + `Daily verification and guardrail activity` (`daily`) | 3 synced line tracks on independent y-scales (`0–100%`, `0–100%`, `0–5%`) with dotted prior-42d baselines + 2 synced volume bar tracks    | `trend-line` + calendar `volume` bars | Match (`D10`, `G16`) |
| Q5: Depth tier mix & post-edit VCS diff follow-up correction comparison  | `share`  | `Verification depth tiers` + `Post-edit VCS diff adoption` (`depth`)               | Hover-linked 8-slice 100% donut + sortable breakdown table with `0–100%` share bars; 100% stacked adoption bar + `0–30%` correction bars  | `donut` / `bar-with-track` comparison | Match (`D10`, `G16`) |
| Q6: Inspect abandoned red, bypasses, denials, kinds, hooks & decisions   | `lookup` | `Guardrails and audit tables` (`guardrails`)                                       | 6 static sub-tabs with default-sorted tables (`aria-sort="descending"`), 15-row folding toggle, `SessionLink` traces, and `NotApplicable` | `table` with sort and row folding     | Match (`D10`, `G16`) |

## Findings & Dispositions

### Cycle 1 (`8/20` -> fixed in Cycle 2)

| rank | rule / check | what was wrong                                                                                               | disposition |
| ---- | ------------ | ------------------------------------------------------------------------------------------------------------ | ----------- |
| 1    | `G02`, `S9`  | Duplicate 4-card KPI strip rendered inside `Guardrails & audits` echoing the top highlight strip             | Fixed in C2 |
| 2    | `G01`, `S9`  | Extra `Harness verification comparison` panel did not trace to `jobs.md` Q4–Q6                               | Fixed in C2 |
| 3    | `S4`, `S10`  | Donut summary row showed 3 swatches contradicting the 8-slice donut colours and used mixed `< 20` thresholds | Fixed in C2 |
| 4    | `S8`, `D10`  | `Post-edit VCS diff adoption` plotted share bars twice instead of comparing follow-up correction rates       | Fixed in C2 |
| 5    | `S1`, `S10`  | Highlight cards had mismatched bases, raw unrounded `pp` deltas, and unaligned polarity hints                | Fixed in C2 |
| 6    | `S7`, `G12`  | Audit tables lacked visible active `aria-sort` indicator and 15-row folding disclosure                       | Fixed in C2 |

### Cycle 2 (`16/20` -> fixed in Cycle 3)

| rank | rule / check | what was wrong                                                                                       | disposition |
| ---- | ------------ | ---------------------------------------------------------------------------------------------------- | ----------- |
| 1    | `S5`, `C3`   | `Abandoned red` table overflowed horizontally at `1024px`, clipping `Started (UTC) ↓`                | Fixed in C3 |
| 2    | `S4`, `G03`  | Data-note popovers leaked raw SQL predicates (`edited_source_code = 1`, `is_subagent = 0`)           | Fixed in C3 |
| 3    | `S1`, `G03`  | `Caught` column header on `Verification kinds` had no hover explainer                                | Fixed in C3 |
| 4    | `S1`, `S10`  | `Edited red` hid measured `0` behind a blank cell; absent `Command` printed `—`; `99 tasks` wrapped  | Fixed in C3 |
| 5    | `S9`, `G02`  | Tab-bar right slot echoed root-task / edited-task counts already shown in the highlight strip        | Fixed in C3 |
| 6    | `S1`, `D09`  | Track 3 (`Abandoned red checks`) coloured `−0.5 pp vs prior` green while the top badge read `Stable` | Fixed in C3 |

### Cycle 3 (`19/20` -> fixed before Cycle 4 confirming pass)

| rank | rule / check | what was wrong                                                                                               | disposition |
| ---- | ------------ | ------------------------------------------------------------------------------------------------------------ | ----------- |
| 1    | `S10`, `S9`  | Sub-tab scope caption (`Showing latest 25 of 91 ...`) clashed with folded footer (`Showing 15 of 25 rows`)   | Fixed in C4 |
| 2    | `S9`, `S10`  | Activity bar said `policy blocked` / `bypasses` while Guardrails used `Policy denials` / `gate bypass calls` | Fixed in C4 |
| 3    | `S4`, `S1`   | `Verification depth tiers` footer omitted `Lower correction rate is better ↓` polarity reminder              | Fixed in C4 |

### Cycle 4 Confirming (`19/20` — recorded per STOP C)

| rank | rule / check | evidence                               | what is wrong                                                                          | proposed alternative                                                           | disposition               |
| ---- | ------------ | -------------------------------------- | -------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------ | ------------------------- |
| 1    | `S3`, `G16`  | `c4/1440-depth-hover.png` donut center | Hovered donut center wraps `Unit tests green ·` / `28.7%` leaving a trailing middot    | Render slice label and percentage on separate stacked lines without the middot | Proposed (confirming cap) |
| 2    | Advisory     | `c4/1440-daily.png` Track 2            | `Post-edit VCS diff` lacks a prior 42d baseline (data-owner gap, noted in chart guide) | Add `prior_vcs_diff_rate` in `dashboard/server/views.ts`                       | Deferred (`data fix`)     |

## Automated Probe Verification (Cycle 4)

- **Console & page errors:** `0` console errors, `0` uncaught page errors
- **Viewport overflow (`14/14` states):** `0 px` at `1024px`, `1440px`, and `1920px` across all 3 tabs and all 6 audit sub-tabs
- **Table overflow at `1024px`:** `0 px` on `Abandoned red` (`tableOverflowAt1024.abandoned = 0`)
- **SVG geometry checks:** `0` text overlaps and `0` clipped text nodes across `59` SVG text nodes on `1024/1440/1920`
- **Layout stability:** `tabJitterPx = 0`, `subTabJitterPx = 0`; all 5 panel headers measure `60 px`
- **Interactive checks:** `syncHoverVerified = true`, `donutHoverVerified = true`, `sortVerified = true`, active `aria-sort="descending"` on all 6 sub-tabs, `rowFoldToggleVerified = true`
