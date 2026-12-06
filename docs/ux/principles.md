# UX principles: Agent Introspection dashboard

The rules for every page in `dashboard/src/views/`. The visual system lives in [`DESIGN.md`](DESIGN.md).
Pages are graded with the `ux-page` rubric ([`rubrics/ux-page.yaml`](rubrics/ux-page.yaml)).

These principles are reconciled with the W5 Dashboard v2 architecture
([`docs/analysis/architecture-and-implementation-plan.md`](../analysis/architecture-and-implementation-plan.md))
and `design-web-ui` (`D01`–`D15`), retaining the calibrated dark **Instrument Panel** palette and strict
read-only telemetry boundary.

The principles have three parts: a **core** that applies to every app (P0–P6), **pattern modules** this app
adopted because it has that concept (M1, M2, …), and **app principles** derived from how this app already
works (A1, A2, …).

## Who it's for and what it's for

- **Users:** one person, the operator of their own coding agents (omp, Codex app-server, Codex CLI, Codex exec,
  Claude Code and Antigravity CLI), fluent in agent, token, cache and telemetry vocabulary.
- **Main job:** monitor bucket-stratified agent engineering health across every harness, separate improving
  from persistent or worsening themes via `AE-19` trends, and drill from an executive overview into
  individual themes and sessions.
- **Second job:** track diagnostic findings, recommendations and intervention outcomes with their approval
  history under `Actions`. The dashboard never mutates repositories or applies a proposal.

## Core

### P0. Start zoomed out, drill on demand (overrides everything else)

Every page opens on its answer: a question title, a server-supplied closed-template verdict sentence, and the
primary visual or exception table first (`D01`). Depth is always one deliberate step away, never in the way.

| Level               | What it holds                                                                                                                                                                | How you get there                                                                              |
| ------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------- |
| **L1: glance**      | Question header, server-computed closed-template verdict, compact inline metric strip, and one primary visual or exceptions-first table. Visible without scrolling at 900px. | Opening the page                                                                               |
| **L2: explain**     | Supporting breakdowns, bucket/harness splits, drivers and comparisons behind the answer.                                                                                     | In place, next to what it explains: an expander, tab or popover. The L1 context stays visible. |
| **L3: investigate** | Raw session timelines, full coverage grids, method, assumptions and history.                                                                                                 | Its own page or view, linked from the L2 element it deepens.                                   |

Rules:

1. A page that needs scrolling before it shows its verdict and primary visual has failed P0.
2. Each L2 block sits next to the L1 element it explains, not in a long scroll away from it.
3. An L3 page opens on its own answer too. Zooming in resets to zoomed out.
4. Nothing that isn't L1 content is open by default. LLM or long-form narrative prose stays out of L1 (`D07`).
5. **Exceptions first.** A table whose rows are mostly fine shows a server-computed summary and only the
   exceptions at L1; the full table is a disclosure in place (L2).
6. **An L3 page keeps its parent's context.** It lives at `/<view>/<detail>`, keeps the parent's navigation
   stage and item, filters and data, and the zoomed-out numbers it deepens stay on the parent, so nothing
   exists only one level down except the full table.

### P1. Every number explains itself

A figure is finished only when a reader can answer _what, in what units, over what period, against what
baseline, as of when, from where_:

1. **Label and unit** on the figure.
2. **Basis:** state any adjustment (per item or total, gross or net, bucket-stratified or pooled, sampled or
   complete) once per page, and label any exception.
3. **Period and trend comparator (`AE-19` / `D05`):** every theme and headline trend states its active window
   and named baseline:
   - _Theme trend & action check (default):_ **`14d vs. prior 42d`** (calendar or active-day window mode) from
     `daily_anchor_rollups`, with explicit minimum-sample gates (`<20` tasks or `<14` active days →
     `insufficient_history`).
   - _Operational triage:_ `24h` / `7d` from snapshot views.
   - _Longitudinal audit:_ `90d` / `180d` / `All time` (`365d+`) from `daily_anchor_rollups`.
4. **Freshness:** an as-of time for synced or external data. Stale or missing inputs are flagged next to the
   number they affect.
5. **Source:** the dataset, query or function behind it, at L2.
6. **One formatter per kind:** one function each for durations, counts, percentages, money and dates; the same
   precision for the same measure; tabular numerals; aligned decimals in tables.
7. **Uncertainty is shown.** An estimate shows its range or sample size (`n=…`), never a bare point at L1.

### P2. Keep the load low

- **One primary visual per L1 zone.** Supporting charts go to L2.
- **Form follows question shape (`D10`):** prefer compact inline metric strips, bars, sparklines and dense
  tables over decorative card grids for simple scalar KPIs.
- **L1 reading budget:** labels of four words or fewer, one closed-template verdict sentence, and no
  paragraphs.
- **Group, don't stack.** Related controls and figures sit together.
- **Controls sit beside what they change,** and their current value is visible at L1 and persisted in URL
  state (`D11`: `project_bucket`, `bucket_class`, `harness`, date range, and `window_mode`).
- **Say it once.** A number or explanation appears once per level.
- **Words and marks carry meaning, not emoji.** Use the status and trend colours with their words and the
  monochrome marks in `DESIGN.md`.
- **Language:** Terms of art are fine where the users know them; use plain words for everything else.

### P3. Consistent everywhere

- The same thing always looks, reads and behaves the same: figures, states, chips, series colours, number
  formats and vocabulary.
- **Pipeline status scale:** healthy, no events, idle, not applicable, stray (explained), possible break,
  stray (unexplained), not in use and not in use, rows present, in that order. The parity and recombination
  checks use healthy and possible break from the same scale. Route alignment uses aligned, differs, not
  applicable and not emitted, in that order.
- **`AE-19` trend-state scale:** every theme and bucket trend badge uses the server-assigned `AE-19` enum and
  its canonical sentence-case label and token from `DESIGN.md`:

| Server enum (`TrendState`) | Sentence-case label  | Token                        | Meaning                                                                |
| -------------------------- | -------------------- | ---------------------------- | ---------------------------------------------------------------------- |
| `improving_resolved`       | Improving (resolved) | `trend-improving-resolved`   | Historically elevated rate now down substantially or near zero         |
| `improving_partial`        | Improving (partial)  | `trend-improving-partial`    | Declining trend (`<=0.75×`, `-2pp+`) still above resolved target       |
| `persistent_flat`          | Persistent (flat)    | `trend-persistent-flat`      | Steady across recent and prior windows with no meaningful shift        |
| `worsening_emerging`       | Worsening (emerging) | `trend-worsening-emerging`   | Sustained increase (`>=1.25×`, `+2pp+`) or newly appearing issue       |
| `episodic_spike`           | Episodic spike       | `trend-episodic-spike`       | Short isolated burst (`<=2` elevated days driving `>=50%` of failures) |
| `insufficient_history`     | Insufficient history | `trend-insufficient-history` | Fewer than `20` tasks or fewer than `14` active days in window         |

- Build pages from the shared components in `dashboard/src/components.tsx` and `dashboard/src/charts.tsx`, and
  the tokens in the mirror named in `docs/ux/AGENTS.md`.
- Colour literals in pages and components are defects; colours come from the token mirror.

### P4. The data source owns the logic

- Every number, state, `AE-19` trend classification, verdict sentence and threshold comes from ClickHouse
  views (`daily_anchor_rollups`, `daily_anchor_trends_calendar`, `daily_anchor_trends_active`,
  `task_diagnostics_snapshot`) and the server layer (`dashboard/server/views.ts`,
  `dashboard/server/pipeline.ts`, `dashboard/server.ts`). The UI formats results; it never computes business
  logic, states, verdicts or thresholds (`D04`).
- A calculation found in UI code is a defect to move, not a pattern to copy.

### P5. Privacy and control

- Raw prompt, command, argument and output text never reaches the dashboard: materialisation removes it, and
  the Session view masks prompt detail. No page may show it, even in a tooltip or table cell.
- Screenshots for reviews go to `docs/ux/reviews/captures/`, which git ignores.
- Decisions belong to the user. The UI observes, diagnoses and explains, and never mutates repositories or
  acts irreversibly.

### P6. Built for a standard 1440 desktop viewport, compact and overflow-free

- **Standard desktop reference (`1440 × 900`).** The `2560 × 1440` ultrawide assumption is retired. Layouts
  are designed for a `1440` desktop window with `content-max: 1440px`, and must render with zero horizontal
  overflow at `1024`, `1440` and `1920` widths.
- **Left-anchored content.** The content column starts directly right of the left theme sidebar (separated
  only by `.content` padding) and never floats in the middle of wider monitors. Width beyond `1440px` stays
  open on the right.
- **Compact density over vertical voids.** Keep the top navigation/filter strip `<= 64px` high, replace
  oversized KPI card grids with compact inline metric strips and tables, and size charts to `200–280px` high
  so the verdict, key metrics and primary visual all fit above the `900px` fold.
- **Prose keeps a readable measure.** Verdicts, callouts and notes are capped at about 80 characters a line
  _within their column_.
- **Side-by-side for two or three comparisons; a dense table for more.**
- At `1024px` and below, multi-column grids collapse cleanly without horizontal scroll, keeping L1 first.
  Phones are out of scope.

## Pattern modules

### M1. Every expert term has a definition one step away

- An expert term at L1 has an info marker. Hover, focus or tap shows a one-line plain definition instantly,
  in a styled popover rather than a native `title` tooltip.
- Definitions come from the signal registry, which the panel info note (`InfoNote` in
  `dashboard/src/components.tsx`) renders: definition, formula, and each harness's route and alignment. The
  note opens as an overlay anchored to the panel's `i` marker, so it never pushes the chart or table down.
  The overlay leads with the question and formula, then each harness's alignment and note in plain text;
  per-harness route detail lives one link away on the Glossary page, which is generated from the same registry
  (`/glossary`, `dashboard/src/views/Glossary.tsx`).
- A page never writes its own definition of a term.

### M2. Pages share one structure

- Every diagnostic view follows the same compact order (`D01`):
  1. Compact top bar (`<= 64px`) with the 4-stage navigation and URL-persisted global filters.
  2. Page header with its stated question and a server-supplied closed-template verdict line.
  3. Compact inline metric strip (with `AE-19` trend comparators where applicable) and primary visual or
     exceptions-first table at L1.
  4. Supporting L2 breakdown bands titled as sub-questions, ending with detail tables and L3 drilldown links.
     The Session L3 view is exempt: it opens on its header counts, then its timeline tables.
- The structure is built once in the shared layout, never per page.

### M3. Two-level navigation follows the diagnostic stages

- **Top navigation (4 diagnostic stages):** `Overview | Themes | Actions | Reference` (`D12`).
  - **Overview** (`/overview`, default landing): cross-theme and per-bucket `AE-19` health cockpit
    (`14d vs. prior 42d` state, exceptions first).
  - **Themes**: bucket-stratified telemetry views (`Verification & Guardrails`, `Tools & Environment`,
    `Friction & Intent`, `Context & Caching`, `Effort & Provider`, `Cost & Billing`, `Recurrence`).
  - **Actions**: read-only tracking of findings, proposals, interventions and before/after verification.
  - **Reference**: `Pipeline` (`/pipeline`, moved from default landing), `Pipeline Coverage`, `Session` L3
    drilldowns, and `Glossary`.
- **Left sidebar:** lists the themes or sub-views inside the active top stage.
- Related pages link to each other at the point of need. A warning or worsening bucket links directly to the
  theme view with filters preserved. Every link names its destination: "Open verification details", not "More".

## App principles

### A1. Absent is never zero, and idle days stay honest (`D14` / `D3`)

- A missing value renders "—", and a signal a harness doesn't produce renders the not-applicable notice.
  Absent measurements are **never** fabricated as `0` in a figure, bar or line.
- **Rate and median series** (failure rate, verify rate, cache hit rate, correction rate, latency) plot true
  markers only on active days (`tasks > 0` / `den > 0`), connected across idle calendar days by subtle
  dashed/muted continuity bridges (`chart-idle-bridge`)—never solid interpolation and never zero-drops.
  Operators may also switch `window_mode` to `active` (`last 14 active days vs. prior 42 active days`) so
  quiet days or weekends never hollow out trend baselines.
- **Volume and spend series** (tasks, tool calls, tokens, USD spend) render as calendar bars, naturally empty
  on idle days rather than jagged zero-dropping lines.

### A2. A harness keeps one colour everywhere

- Each harness has one categorical colour on every page, chart, legend and chip. Colour never encodes rank.
- Series that aren't harnesses use their own palette, so a colour never means two things on one screen.

### A3. Every page answers one stated question

- The page header states the question; the closed-template verdict gives the direct answer; each band below it
  is a sub-question the band answers.

### A4. Read-only

- No page writes telemetry, mutates repositories or applies a proposal. `Actions` tracks findings,
  recommendations and before/after intervention evidence strictly in read-only mode; approval and repo
  changes happen outside the dashboard in the CLI workflow.

### A5. Aggregates link to their sessions

- Any row that names a session links to the Session view for it.

### A6. Every panel states its provenance

- Each panel's info note shows the registry definition, formula, and each harness's route and alignment, and
  the panel shows which harnesses contributed rows.

### A7. Ratios aggregate before dividing

- A rate sums its numerator and denominator across rows first, then divides. "All harnesses" is the union of
  the harnesses, never an average of their rates.

### A8. Each page leads to its conclusion

- A reader can go from the page's question to an answer without leaving the page: the verdict and compact L1
  strip answer it at a glance, and the bands below show why.
- Each panel's subtitle says how to read it: what the value measures, its denominator, its period/baseline, and
  which direction is worse when direction has a meaning.
- Comparisons the question asks for sit side by side on a shared scale and unit.
- A caveat (inferred, correlation not cause, partial observability, insufficient history) sits next to the
  figure it qualifies, not in a separate note.

### A9. Language stays as it is

- Existing settled telemetry terms and pipeline state words stay stable. New Dashboard v2 terms (`AE-19`
  trend labels, `project_bucket`, `bucket_class`, `window_mode`) use the exact sentence-case wording defined
  in P3 and `DESIGN.md`.

## Not adopted

- **action-hub (mutating controls):** not adopted because `A4` keeps the dashboard strictly read-only.
  `Actions` tracks diagnostic recommendations and verifies intervention outcomes without mutating target
  repositories or applying proposals.
