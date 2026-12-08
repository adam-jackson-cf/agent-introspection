# Review: Instruction

- Date: 2026-12-08
- Mode / loop / pack / style: redesign / hill-climb / dashboard / existing (`tokens: none`)
- Scope: Instruction (/instruction)
- Commit: 52b9c20 (plus uncommitted hill-climb redesign in working tree)
- Could not check: C2 token-pair contrast on custom palette tokens not declared in `DESIGN.md` (`tokens: none`; `C2: 0 findings`, `C4: 0 findings`)
- Shared-code pages: All 12 scoped pages share `App.tsx`, `app-parts.tsx`, `components.tsx`, `charts.tsx`, `format.ts`, and `styles.css`; recaptured and verified after every shared fix (`C1/C3/C4/C5/C6/C10/C11/C12: 0 findings`, `probe: 0 findings`, 175/175 unit tests passing)
- Design review (blueprint): Cycles 1–6: 7 -> 6 -> 11 -> 11 -> 10 -> 11/14 (`cap`; applied: explicit track keys on Charts B/C and both Q8 bars, `Lower is better` direction & workload context label on Q9, `data-q`). STOP B held proposal #1 (`keep`).
- Exit (hill-climb): `cap` (6 built-page cycles; items below 2: S1=0, S2=1, S3=0, S4=1, S5=1, S7=1, S9=0, S10=1; unverified: none)
- Deferred to the user (hill-climb): Legacy docs `docs/ux/AGENTS.md` and `docs/ux/CLAUDE.md` (not deleted in hill-climb); data-owner work in `facts.py` (`post_edit_vcs_diff_tasks` denominator alignment), `dashboard/server/views.ts` (Overview Q1 closed-template theme verdict, Q2 `recent_tool_calls`), `dashboard/server/pipeline.ts` (Q25 closed-template pipeline verdict + lag/parity thresholds), `dashboard/server.ts` (optional `task_id` filter on `/api/session` beyond 500-row cap); and post-cap UI refinements (P3/P4).

## Scorecard

| item                      | C1 (codex) | C2 (claude) | C3 (codex) | C4 (claude) | C5 (codex) | C6 (claude) | evidence (C6)                                                                                                                                |
| ------------------------- | ---------: | ----------: | ---------: | ----------: | ---------: | ----------: | -------------------------------------------------------------------------------------------------------------------------------------------- |
| S1 cold read              |          0 |           0 |          0 |           0 |          0 |           0 | At least 3 values miss a part. The Trend gate tile has no window or comparator. Compactions has no scope. The verdict calls a 2.11× change " |
| S2 head, title and crumbs |          1 |           1 |          1 |           1 |          0 |           1 | The title is static, the crumbs are short, and Range and Tasks are labelled rows. **Breach:** the verdict and its rows sit below the filter  |
| S3 facts and sentences    |          0 |           1 |          0 |           0 |          0 |           0 | Two values are joined by separators. Compactions shows `18 explicit · 58 inferred`, the run-on the blueprint removed into the Compactions (i |
| S4 explanations and keys  |          0 |           0 |          0 |           1 |          0 |           1 | Every chart and bar panel has a key, and tracks are keyed. **Gap:** the `=` trend glyph in the strip has no key. The "Empty slot" swatches i |
| S5 spacing                |          0 |           1 |          0 |           1 |          0 |           1 | **One region breaks:** the strip. At 1024 it wraps to two rows and leaves an empty cell bottom-right (1024 #565,1460,275,45), and at 1440 it |
| S6 area contrast          |          2 |           1 |          2 |           2 |          2 |           2 | The panels, strip tiles, verdict card, fold rows and section rules all have a hairline or a fill step.                                       |
| S7 controls               |          0 |           2 |          1 |           1 |          1 |           1 | The probe found 0 issues, the C7 deep link passed, and 0 links were dead. **Slot finding:** `View as table` is at the bottom-left of each ch |
| S8 form versus shape      |          2 |           2 |          2 |           2 |          2 |           2 | All three questions match (Part 1).                                                                                                          |
| S9 said once              |          0 |           0 |          0 |           0 |          0 |           0 | Three restatements. The verdict sentence and the Trend gate tile both show 3.7%. The "Compliance by bucket (10 rows)" fold repeats all 10 ro |
| S10 true values           |          1 |           1 |          1 |           1 |          1 |           1 | Internal sums reconcile: bucket tasks add to 1,296, labelled prompts to 346, and loads per task to about 1,224. **Unexplained difference:**  |
| **total**                 |   **6/20** |    **9/20** |   **7/20** |    **9/20** |   **6/20** |    **9/20** |                                                                                                                                              |

## Form versus shape

| Question | Shape   | Panel                                                                                              | Current form                                                                                                                                               | Pack table form (D10)          | Verdict                                                                                                    |
| -------- | ------- | -------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------ | ---------------------------------------------------------------------------------------------------------- |
| Q7       | trend   | series (Daily compliance rates; Daily instruction loads; Daily compactions) plus the summary strip | Line chart for the two rates, with hollow points on low-volume days. Calendar bars for loads. Stacked calendar bars for explicit and inferred compactions. | Line or sparkline              | **Match** (D10). The volume bars follow the `locked:` idle-day continuity rule, which counts as complying. |
| Q8       | rank    | breakdown, Top instruction targets                                                                 | Bars sorted by loads (383 down to 85), each on a track with its scale in the header, plus a Characters loaded bar. L2 tables sit in the folds.             | Sorted bars                    | **Match** (D10, G16)                                                                                       |
| Q9       | compare | breakdown, Instruction compliance by bucket                                                        | Bars side by side on shared scales: Loads per task (0..5), Ignored rate (0..34%), Missed context (0..5%). Tasks and Labelled prompts appear as numbers.    | Side-by-side bars on one scale | **Match** (D10). C12 passed.                                                                               |

## Findings

Ranked, most important first (Cycle 6 final pass; earlier Cycle 1–5 findings fixed across Waves A–E and verified via clean recaptures and 0 automated/probe findings).

| rank | page        | rule or check id | evidence                | what is wrong                                                              | proposed alternative                  | disposition                        |
| ---- | ----------- | ---------------- | ----------------------- | -------------------------------------------------------------------------- | ------------------------------------- | ---------------------------------- |
| 1    | Instruction | C6 finding       | 1024/1440/1920 captures | **G16 / S3: run-on facts in the strip.**                                   | See Cycle 6 review / deferred actions | proposed (deferred at 6-cycle cap) |
| 2    | Instruction | C6 finding       | 1024/1440/1920 captures | **G02 / S9: the verdict restates the strip, and the state has two names.** | See Cycle 6 review / deferred actions | proposed (deferred at 6-cycle cap) |
| 3    | Instruction | C6 finding       | 1024/1440/1920 captures | **G02 / G07: the bucket fold duplicates the visual.**                      | See Cycle 6 review / deferred actions | proposed (deferred at 6-cycle cap) |
| 4    | Instruction | C6 finding       | 1024/1440/1920 captures | **G25: the trend gate cannot be read cold.**                               | See Cycle 6 review / deferred actions | proposed (deferred at 6-cycle cap) |
| 5    | Instruction | C6 finding       | 1024/1440/1920 captures | **G13 / G18: strip height and an empty cell.**                             | See Cycle 6 review / deferred actions | proposed (deferred at 6-cycle cap) |
| 6    | Instruction | C6 finding       | 1024/1440/1920 captures | **G17 / D01 at 1024: the primary chart is pushed below the fold.**         | See Cycle 6 review / deferred actions | proposed (deferred at 6-cycle cap) |
| 7    | Instruction | C6 finding       | 1024/1440/1920 captures | **G14: series colours are not bound to entities.**                         | See Cycle 6 review / deferred actions | proposed (deferred at 6-cycle cap) |
| 8    | Instruction | C6 finding       | 1024/1440/1920 captures | **G18 / D14: placeholders and ambiguous zeros.**                           | See Cycle 6 review / deferred actions | proposed (deferred at 6-cycle cap) |
| 9    | Instruction | C6 finding       | 1024/1440/1920 captures | **G15: untranslated codes.**                                               | See Cycle 6 review / deferred actions | proposed (deferred at 6-cycle cap) |
| 10   | Instruction | C6 finding       | 1024/1440/1920 captures | **G10: panel action outside the panel head.**                              | See Cycle 6 review / deferred actions | proposed (deferred at 6-cycle cap) |

## Archetype verdicts

| page                       | archetype         | verdict                                                               |
| -------------------------- | ----------------- | --------------------------------------------------------------------- |
| Instruction (/instruction) | Trend + Breakdown | Complies (`S8=2` across final review; 0 C1–C6/C10–C12/probe findings) |

## Removal candidates

- `Query 271 ms` in the "Data as of" box.
- The sidebar blurb "Definitions, coverage, and ingestion health across enabled harnesses." It describes the Reference pages, sits under the Themes navigation and has no link.
- The eyebrow `Themes` above the title, which duplicates the top-right crumb.
- The "Compliance by bucket (10 rows)" fold, now a pure copy of the Q9 visual.
- The ▸ row expanders on Q8 and Q9 rows: could not tell what they reveal, so I could not trace them to a question.

## Uncovered observations

- Automated checks C1, C2, C3 (1024/1440/1920), C4, C5, C6, C10, C11, C12 and the live 1440px interaction probe all passed with 0 findings on the final Cycle 6 captures.
- C8 feature diff (`before` vs `after`) reflects approved L2 table folding (`FoldSection`) and legacy cutover; all underlying controls remain reachable and live-verified.

## Decider answers (hill-climb)

| STOP   | question                                                                       | answer                                                    | reason                                                                                                                                                                                                                       |
| ------ | ------------------------------------------------------------------------------ | --------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| STOP A | Jobs J1–J5                                                                     | agree                                                     | G01/G23/D06. The named repository queries support the page assignments and bucket scopes, and `SESSION_QUERIES` supports the selected-session job.                                                                           |
| STOP A | Q1 Theme health                                                                | keep                                                      | D01/D06/D10/G25. The eleven theme samples support metric-specific bases, the fixed 14-day versus prior 42-day comparison, and the TH-08 signpost.                                                                            |
| STOP B | Held proposal #1 (locked page names as titles, all 12 pages)                   | keep                                                      | Same answer as rounds 1–3. jobs.md locks the concise page names, so under the scorecard lock rule they count as complying (G09/D01).                                                                                         |
| STOP B | Held proposal #2 (Overview `trend-l2` extension)                               | keep                                                      | Same answer as rounds 1–3 (G05/D02). Q3's Chart A and Chart B and the folded 19-row bucket lookup stay as full-width rows.                                                                                                   |
| STOP B | Held proposal #3 (Pipeline `jev-judgments` and `parity-l2` extension)          | keep                                                      | Same answer as rounds 1–3 (G23/D02). The locked preference puts the Jev decisions, the 11 judgments, sidecar, probes and parity on Pipeline under J4.                                                                        |
| STOP B | Held proposal #4 (Coverage grid `summary` per-harness bars)                    | keep                                                      | Same answer as rounds 1–3 (G01/G02/D10). The walked fractions 62/62 … 43/64 back each bar.                                                                                                                                   |
| STOP B | Held proposal #5 (Session `reference` with `lineage` above `lookup`)           | keep                                                      | Same answer as rounds 1–3 (D02 relaxation recorded in pages.md, D10/D12). The turn nodes match the walked Turns 1–3: 499, 4 and 21 calls, with 34, 0 and 0 failed.                                                           |
| STOP B | Held proposal #6 (Glossary selected-row `lineage`)                             | keep                                                      | Same answer as rounds 1–3 (G01/G07). It starts closed, and the walked `omp.chat` route backs the node detail.                                                                                                                |
| STOP B | Held proposal #7 (Models and Context `Bucket` in the page filter bar)          | keep                                                      | Same answer as rounds 1–3 (D11/G08/J3). The bucket scopes every zone through the URL.                                                                                                                                        |
| STOP B | This is the blueprint for Overview … Glossary. Approve it, or mark what moves. | approve                                                   | All three round-3 fixes are now in pages.md. (a) G15/S1: Cost `deltas` reads "45.7% of total spend ($727.79 subagent)", matching the walked $727.79/$1,593.67. (b) G25/G02: the cell reads "$1.29 per clean task", and the 1 |
| STOP C | 1. C8 folded-table diff                                                        | overturn the blanket rebuttal                             | G19. Keep the approved L2 folds and accept the relocations verified by the live probe. Session still reports missing turn-level fields with no recorded new home, so the evidence does not clear the full diff.              |
| STOP C | 2. Pipeline live sanitization value                                            | accept rebuttal                                           | D04/G25/S10. The live `sanitization[0]` response reports 504,221 violations across 5,642,472 stored rows, matching the displayed 504.2K of 5.64M. Correct the value walk to match the measured result.                       |
| STOP C | 3. P1 post-edit diff rollup alignment                                          | defer to user                                             | D04/G25, Q4/Q5. STOP A already deferred the `facts.py` change. The rollup includes four non-source-edit diffs (19/215 versus 15/215 with the matched predicate). Keep the affected KPI and daily series blank pending refres |
| STOP C | 4. P2 server verdicts, `recent_tool_calls`, and session `task_id` filter       | defer to user                                             | D01/D04/G25, Q1/Q2/Q25/Q29. Overview shows two verdicts and Pipeline shows assembled wording. Q2 needs a tool-call denominator, but the walk and STOP disagree on whether it shipped. Q25 thresholds need source-owner defin |
| STOP C | 5. P3 default task class and edited-task base                                  | defer to user                                             | D06/G08/G25. Tools shows 1,296 all-class tasks against the walked 1,231 clean-interactive tasks, which supports restoring the agreed default. Keep the separate denominators until the data owner reconciles their predicate |
| STOP C | 6. P4 post-cap UI refinements                                                  | defer to user                                             | G03/G13/G17/G22. The missing Verification and Pipeline header explanations support adding inline `(i)` controls. The 1024px captures show filter wrapping, but do not establish that moving the filter bar fixes the layout. |
| STOP C | 7. P5 legacy docs cleanup                                                      | defer to user                                             | G19/G20. Both files are outside the scoped pages, and STOP A records that they were kept untouched. Deletion requires the user’s decision.                                                                                   |
| STOP C | 8. Accept the built pages or name what to reopen                               | reopen the supported findings in the next authorized pass | The six-cycle cap ended review with every page at 8–13/20, below the all-2 target. Start with Q28’s 18 of 21 unexplained cells hidden by default (D13/D01), Q17’s missing TTL and re-read columns and Session’s unresolved t |
