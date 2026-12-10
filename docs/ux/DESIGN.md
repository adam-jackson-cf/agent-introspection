---
version: alpha
name: Scientific Lab Notebook
description: >
  The visual standard for the Agent Introspection dashboard, adapted from research-blog's Scientific Lab Notebook (`lab`) light editorial design system.
colors:
  primary: "#16795f"
  ink: "#f6f8f7"
  ink-wash: "#edf3ef"
  chrome: "#eff3f0"
  surface: "#fcfdfc"
  paper: "#f4f7f5"
  raised: "#e8efe9"
  rule: "#d4dfd9"
  rule-strong: "#6c827b"
  text: "#172623"
  text-2: "#2d423c"
  muted: "#516660"
  axis: "#9eb0a8"
  selection: "#e6f2ec"
  primary-soft: "#126650"
  status-healthy: "#15803d"
  status-no-events: "#516660"
  status-idle: "#516660"
  status-not-emitted: "#516660"
  status-stray-explained: "#b45309"
  status-possible-break: "#c2410c"
  status-stray-unexplained: "#b91c1c"
  status-alignment-aligned: "#2d423c"
  status-alignment-differs: "#b45309"
  status-alignment-not-emitted: "#516660"
  trend-improving-resolved: "#15803d"
  trend-improving-partial: "#15803d"
  trend-persistent-flat: "#516660"
  trend-worsening-emerging: "#dc2626"
  trend-episodic-spike: "#b45309"
  trend-insufficient-history: "#516660"
  cat-1: "#16795f"
  cat-2: "#2563eb"
  cat-3: "#7c3aed"
  cat-4: "#d97706"
  cat-5: "#0284c7"
  cat-6: "#e11d48"
  cat-7: "#0d9488"
  cat-8: "#4f46e5"
  cat-9: "#516660"
  cat-10: "#475569"
  cat-11: "#9333ea"
  seq-effort-1: "#9eb0a8"
  seq-effort-2: "#516660"
  seq-effort-3: "#2d423c"
  seq-effort-4: "#16795f"
  effort-mixed: "#b45309"
  other: "#6c827b"
  shadow: "#1726231a"
  theme-verification: "#2563eb"
  theme-instruction: "#7c3aed"
  theme-tools: "#0d9488"
  theme-models: "#4f46e5"
  theme-context: "#0284c7"
  theme-friction: "#e11d48"
  theme-cost: "#d97706"
  theme-pipeline: "#516660"
typography:
  page-title:
    fontFamily: "Iowan Old Style, Palatino Linotype, Book Antiqua, Georgia, serif"
    fontSize: 1.625rem
    fontWeight: 500
    lineHeight: 1.15
    letterSpacing: -0.02em
  band-title:
    fontFamily: "Iowan Old Style, Palatino Linotype, Book Antiqua, Georgia, serif"
    fontSize: 1.125rem
    fontWeight: 500
    lineHeight: 1.25
  panel-title:
    fontFamily: "Iowan Old Style, Palatino Linotype, Book Antiqua, Georgia, serif"
    fontSize: 1.0625rem
    fontWeight: 500
    lineHeight: 1.3
  figure-lg:
    fontFamily: Geist
    fontSize: 1.25rem
    fontWeight: 600
    lineHeight: 1.15
    letterSpacing: -0.02em
    fontFeature: '"tnum" 1, "lnum" 1'
  body-md:
    fontFamily: Geist
    fontSize: 0.875rem
    fontWeight: 400
    lineHeight: 1.5
  label:
    fontFamily: Geist
    fontSize: 0.8125rem
    fontWeight: 500
    lineHeight: 1.4
    fontFeature: '"tnum" 1, "lnum" 1'
  caption:
    fontFamily: Geist
    fontSize: 0.75rem
    fontWeight: 400
    lineHeight: 1.45
    fontFeature: '"tnum" 1, "lnum" 1'
  mono:
    fontFamily: Geist Mono
    fontSize: 0.75rem
    fontWeight: 400
    lineHeight: 1.45
rounded:
  sm: 2px
  md: 3px
  lg: 4px
  pill: 999px
spacing:
  unit: 4px
  xs: 4px
  sm: 8px
  md: 16px
  lg: 24px
  xl: 32px
  gutter: 16px
  page-x: 24px
  band-gap: 24px
  top-nav-max: 64px
  measure: 80ch
  content-max: 1380px
components:
  page:
    backgroundColor: "{colors.ink}"
    textColor: "{colors.text}"
    typography: "{typography.body-md}"
    padding: "{spacing.page-x}"
  top-nav:
    backgroundColor: "{colors.ink}"
    textColor: "{colors.text}"
    typography: "{typography.label}"
    height: 48px
  page-header:
    backgroundColor: "{colors.ink}"
    textColor: "{colors.text}"
    typography: "{typography.page-title}"
  page-question:
    backgroundColor: "{colors.ink}"
    textColor: "{colors.text-2}"
    typography: "{typography.body-md}"
  verdict-bar:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.text}"
    typography: "{typography.body-md}"
    rounded: "{rounded.md}"
    padding: 10px 14px
  band-title:
    backgroundColor: "{colors.ink}"
    textColor: "{colors.text}"
    typography: "{typography.band-title}"
  band-rule:
    backgroundColor: "{colors.rule}"
    height: 1px
  panel:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.text-2}"
    rounded: "{rounded.lg}"
    padding: 14px
  panel-title:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.text}"
    typography: "{typography.panel-title}"
  panel-subtitle:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.muted}"
    typography: "{typography.caption}"
  figure:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.text}"
    typography: "{typography.figure-lg}"
    padding: 12px 14px
  figure-label:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.muted}"
    typography: "{typography.label}"
  popover:
    backgroundColor: "{colors.raised}"
    textColor: "{colors.text}"
    typography: "{typography.caption}"
    rounded: "{rounded.md}"
    padding: 12px
  term-marker:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.primary-soft}"
    typography: "{typography.caption}"
  link:
    backgroundColor: "{colors.ink}"
    textColor: "{colors.primary-soft}"
    typography: "{typography.label}"
  session-id:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.primary-soft}"
    typography: "{typography.mono}"
  nav-item-active:
    backgroundColor: "{colors.selection}"
    textColor: "{colors.text}"
    rounded: "{rounded.md}"
  nav-accent:
    backgroundColor: "{colors.primary}"
    width: 2px
  filter-control:
    backgroundColor: "{colors.raised}"
    textColor: "{colors.text}"
    typography: "{typography.label}"
    rounded: "{rounded.md}"
    padding: 6px 10px
  table-header:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.muted}"
    typography: "{typography.caption}"
  table-cell:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.text-2}"
    typography: "{typography.label}"
  chip-status-healthy:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.status-healthy}"
    typography: "{typography.caption}"
    rounded: "{rounded.pill}"
    padding: 2px 8px
  chip-status-no-events:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.status-no-events}"
    typography: "{typography.caption}"
    rounded: "{rounded.pill}"
    padding: 2px 8px
  chip-status-idle:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.status-idle}"
    typography: "{typography.caption}"
    rounded: "{rounded.pill}"
    padding: 2px 8px
  chip-status-not-emitted:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.status-not-emitted}"
    typography: "{typography.caption}"
    rounded: "{rounded.pill}"
    padding: 2px 8px
  chip-status-stray-explained:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.status-stray-explained}"
    typography: "{typography.caption}"
    rounded: "{rounded.pill}"
    padding: 2px 8px
  chip-status-possible-break:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.status-possible-break}"
    typography: "{typography.caption}"
    rounded: "{rounded.pill}"
    padding: 2px 8px
  chip-status-stray-unexplained:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.status-stray-unexplained}"
    typography: "{typography.caption}"
    rounded: "{rounded.pill}"
    padding: 2px 8px
  chip-alignment-aligned:
    backgroundColor: "{colors.raised}"
    textColor: "{colors.status-alignment-aligned}"
    typography: "{typography.caption}"
    rounded: "{rounded.pill}"
    padding: 2px 8px
  chip-alignment-differs:
    backgroundColor: "{colors.raised}"
    textColor: "{colors.status-alignment-differs}"
    typography: "{typography.caption}"
    rounded: "{rounded.pill}"
    padding: 2px 8px
  chip-alignment-not-emitted:
    backgroundColor: "{colors.raised}"
    textColor: "{colors.status-alignment-not-emitted}"
    typography: "{typography.caption}"
    rounded: "{rounded.pill}"
    padding: 2px 8px
  chip-trend-improving-resolved:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.trend-improving-resolved}"
    typography: "{typography.caption}"
    rounded: "{rounded.pill}"
    padding: 2px 8px
  chip-trend-improving-partial:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.trend-improving-partial}"
    typography: "{typography.caption}"
    rounded: "{rounded.pill}"
    padding: 2px 8px
  chip-trend-persistent-flat:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.trend-persistent-flat}"
    typography: "{typography.caption}"
    rounded: "{rounded.pill}"
    padding: 2px 8px
  chip-trend-worsening-emerging:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.trend-worsening-emerging}"
    typography: "{typography.caption}"
    rounded: "{rounded.pill}"
    padding: 2px 8px
  chip-trend-episodic-spike:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.trend-episodic-spike}"
    typography: "{typography.caption}"
    rounded: "{rounded.pill}"
    padding: 2px 8px
  chip-trend-insufficient-history:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.trend-insufficient-history}"
    typography: "{typography.caption}"
    rounded: "{rounded.pill}"
    padding: 2px 8px
  callout-error:
    backgroundColor: "{colors.raised}"
    textColor: "{colors.status-stray-unexplained}"
    rounded: "{rounded.md}"
    padding: 12px 16px
  not-applicable-notice:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.muted}"
    rounded: "{rounded.md}"
    padding: 12px
  chart-reference-line:
    backgroundColor: "{colors.axis}"
    height: 1px
  chart-idle-bridge:
    backgroundColor: "{colors.axis}"
    height: 1px
  chart-series-cat-1:
    backgroundColor: "{colors.cat-1}"
    height: 2px
  chart-series-cat-2:
    backgroundColor: "{colors.cat-2}"
    height: 2px
  chart-series-cat-3:
    backgroundColor: "{colors.cat-3}"
    height: 2px
  chart-series-cat-4:
    backgroundColor: "{colors.cat-4}"
    height: 2px
  chart-series-cat-5:
    backgroundColor: "{colors.cat-5}"
    height: 2px
  chart-series-cat-6:
    backgroundColor: "{colors.cat-6}"
    height: 2px
  chart-series-cat-7:
    backgroundColor: "{colors.cat-7}"
    height: 2px
  chart-series-cat-8:
    backgroundColor: "{colors.cat-8}"
    height: 2px
  chart-series-cat-9:
    backgroundColor: "{colors.cat-9}"
    height: 2px
  chart-series-cat-10:
    backgroundColor: "{colors.cat-10}"
    height: 2px
  chart-series-cat-11:
    backgroundColor: "{colors.cat-11}"
    height: 2px
  chart-series-seq-effort-1:
    backgroundColor: "{colors.seq-effort-1}"
    height: 2px
  chart-series-seq-effort-2:
    backgroundColor: "{colors.seq-effort-2}"
    height: 2px
  chart-series-seq-effort-3:
    backgroundColor: "{colors.seq-effort-3}"
    height: 2px
  chart-series-seq-effort-4:
    backgroundColor: "{colors.seq-effort-4}"
    height: 2px
  chart-series-effort-mixed:
    backgroundColor: "{colors.effort-mixed}"
    height: 2px
  chart-series-other:
    backgroundColor: "{colors.other}"
    height: 2px
---

# Instrument Panel

## Overview

A dark, quiet instrument panel for one expert reading telemetry: near-black `ink`, one step of `surface` for
panels and one of `raised` for overlays, with violet kept for marks, links and focus. Inter carries everything
at readable sizes, with tabular figures in every number. The data is the only colourful thing on the page:
harness colours are saturated and fixed, `AE-19` trend tokens call out regressions and improvements immediately,
and everything else steps back so a trend or a break is the first thing the eye finds.

## Colors

- **ink `#090a0d`**: the page, top bar and left sidebar. **surface `#13161c`**: panels and inline metric
  strips. **raised `#171a20`**: popovers, filter controls, alignment chips and hover states. Depth comes from
  these steps, not from shadows or gradients.
- **rule `#292d37`**: hairlines between bands and table rows, panel borders, and chart gridlines.
- **axis `#3a404c`**: neutral marks that aren't text: chart baselines, crosshairs, reference lines and dashed
  idle-day continuity bridges.
- **text `#f2f3f5`**, **text-2 `#c3c7d0`**, **muted `#969cab`**: primary, secondary and supporting text.
  Muted is the lowest allowed for any text; it passes 4.5:1 on every background.
- **primary `#8b5cf6`** is the identity colour, for marks only: focus rings, the selected state and
  highlights. It's never used for body text. **selection `#211a33`** marks the active navigation item.
- **primary-soft `#a78bfa`** is for links, session IDs, the info `i` marker and the nav numbers.
- **shadow `#00000073`** is the black at 45% opacity under popovers and chart readouts. It's the only
  translucent colour.

### Status

Status colours always appear with their word and are never decorative. Each passes 4.5:1 on every background.

- **Pipeline coverage** (`STATE_MARK` in `dashboard/src/views/PipelineCoverage.tsx`, states assigned by
  `CoverageState` in `dashboard/server/pipeline.ts`): healthy (routes produce the expected rows), no events
  and idle (nothing to expect in the window), not applicable (the harness never produces this signal), stray
  (explained), possible break (an active harness should have rows but the route has none), stray
  (unexplained), not in use (this machine does not enable the harness) and not in use, rows present (the
  harness is not enabled but rows arrive). Each state keeps its mark: ✓, ○, ○, ·, ≈, !, ✕, – and !. Not
  applicable and not in use use the `status-not-emitted` colour; not in use, rows present uses the warning
  tone. The source parity and "All = Σ harnesses" checks in `dashboard/src/views/Pipeline.tsx` use healthy and
  possible break from this scale.
- **Route alignment** (`Alignment` in `dashboard/src/contracts.ts`): aligned, differs, not applicable and not
  emitted, shown as pills in the panel info note.

### `AE-19` trend states

Trend badges pair a server-assigned `TrendState` (`dashboard/src/contracts.ts`) with a monochrome mark and its
sentence-case label (never colour alone). Every token passes 4.5:1 on `surface` and `raised`:

| Server enum            | Label                | Token                        | Hex       | Mark |
| ---------------------- | -------------------- | ---------------------------- | --------- | ---- |
| `improving_resolved`   | Improving (resolved) | `trend-improving-resolved`   | `#22c55e` | ✓    |
| `improving_partial`    | Improving (partial)  | `trend-improving-partial`    | `#4ade80` | ↓    |
| `persistent_flat`      | Persistent (flat)    | `trend-persistent-flat`      | `#969cab` | →    |
| `worsening_emerging`   | Worsening (emerging) | `trend-worsening-emerging`   | `#ef5350` | ↑    |
| `episodic_spike`       | Episodic spike       | `trend-episodic-spike`       | `#fab219` | ▲    |
| `insufficient_history` | Insufficient history | `trend-insufficient-history` | `#969cab` | ○    |

`insufficient_history` chips carry a dashed `axis` border to distinguish sparse data from `persistent_flat`.

### Charts

- **Harness identity, categorical `cat-1`…`cat-5`, then `cat-9`…`cat-11`**: one slot per harness in registry
  order (`HARNESSES` in `dashboard/src/harnesses.generated.ts`): omp, Codex app-server, Codex CLI, Codex exec,
  Claude Code, Antigravity CLI. `cat-9` (green), `cat-10` (violet) and `cat-11` (red) are spare slots for
  additional harnesses, taken in that order. The eight slots follow the validated categorical order, so
  neighbouring slots stay apart in normal vision and under protanopia and deuteranopia (worst neighbouring
  pair OKLab ΔE 19.3 and 8.4 on `surface`). Slots that are not neighbours can sit close, such as `cat-11`
  beside `cat-2` and the stray (unexplained) status, so a harness series always keeps its legend entry or chip
  label. `HARNESS_COLOR` in `dashboard/src/format.ts` assigns the slots by index and is passed to charts as
  `Series.color`. Colour follows the harness, never its rank.
- **Parts of a total, categorical `cat-6`…`cat-8`**: series that aren't harnesses, such as cached,
  cache-creation and fresh uncached input tokens (`dashboard/src/views/Context.tsx`), interrupt and steer
  (`dashboard/src/views/Friction.tsx`), and verification rates (`dashboard/src/views/Verification.tsx`).
  They are pale so they never read as a harness. These series take `cat-6`…`cat-8` through `SERIES`
  (`dashboard/src/format.ts`, built from `PART_TOKENS`), and a test (`dashboard/src/components.test.tsx`) keeps
  them off the harness slots.
- **Reasoning effort, ordinal `seq-effort-1`…`seq-effort-4`**: low, medium, high, xhigh, a multi-hue ramp from
  violet through sky blue and aqua to pale lime, rising in lightness.
  Neighbouring steps differ in hue as well as lightness so they read apart in a stack (minimum OKLab ΔE 0.157),
  and every step passes 4:1 on `surface` and `raised`. **effort-mixed** (salmon, a warm hue off the cool ramp)
  marks tasks with more than one effort level. Effort series still carry a legend entry, and bars are ordered
  low → xhigh.
- **Idle-day continuity (`A1` / `D3`):**
  - _Rate and median series_ plot markers strictly on active days (`tasks > 0` / `den > 0`) and connect across
    idle calendar days with a 1px dashed `axis` bridge (`chart-idle-bridge`, `stroke-dasharray="3 3"`), never
    solid interpolation and never fabricated zeros.
  - _Volume and spend series_ render as calendar bars, leaving idle days cleanly empty.
- **Legends and chip rows** keep `md` space below a chart legend and `sm` below a contributor chip row, so a
  key never touches the plot or table it labels.
- **Neutral `other`**: unset effort (provider default) and any unknown harness, read from `OTHER_TOKEN` in
  `dashboard/src/tokens.ts`.

A chart colour means the same thing on every page. Categorical colours pass 3:1 on the chart background and
stay distinct from each other. Ordinal ramps keep their lightness order, and a step below 3:1 carries a
non-colour cue. The neutral `other` colour stays low in saturation and distinct from every categorical colour.

Charts sit on `surface`. Gridlines are `rule`, tick labels are `caption` in `muted`, lines are 2px, and every
mark has a hover and focus readout in a `popover`. Charts are compact (`200–280px` high; sparklines `32–48px`)
so tick labels and trends remain readable without inflating vertical negative space.

## Typography

One family: **Inter**, kept from the existing app. It has true tabular lining figures, a large x-height that
holds at the dense sizes an expert dashboard needs, and needs no second face. Session IDs use the system
monospace, because they are identifiers a reader compares character by character.

Body text is 14px (`body-md`) at the root, and nothing is smaller than 12px. Labels and
table headers use sentence case, not tracked capitals.

| Token         | Use                                                                      |
| ------------- | ------------------------------------------------------------------------ |
| `page-title`  | The view title                                                           |
| `band-title`  | Band headings, the sub-questions                                         |
| `panel-title` | Panel titles                                                             |
| `figure-lg`   | Headline figures in compact L1 metric strips                             |
| `body-md`     | The page question, verdict sentence, notices and body text               |
| `label`       | Figure labels, legends, filter labels, table cells, links                |
| `caption`     | Panel subtitles, table headers, chart ticks, chips, popovers, info notes |
| `mono`        | Session IDs and bucket keys                                              |

Numbers always use tabular lining figures (`tnum`, `lnum`), so columns align. Don't highlight one word in a
sentence with colour or italics.

## Layout

The reference window is **1440 × 900** (standard desktop viewport). The layout must render with zero
horizontal overflow across **1024**, **1440**, and **1920** widths.

- **Two-level shell.** A compact top navigation bar (`<= 64px` high) holds the 3 diagnostic stages
  (`Overview | Themes | Reference`) and global filter controls. A left sidebar (`200–220px`) holds
  the themes or sub-views for the active stage.
- **Left-anchored content.** The content column starts immediately right of the left sidebar, separated only
  by the `.content` padding. It is never centred: any width beyond `content-max` (`1440px`) stays open on the
  right.
- **Width cap `content-max` (1440px).** Below the cap, content fills the space beside the sidebar. Content
  runs in **bands** separated by `band-gap` (`24px`) and a hairline `rule`.
- **A 12-column grid** with a `gutter` (`16px`). Typical spans: primary 8 + drivers 4, two comparisons at 6
  each, or three at 4 each. Panels in one row always stretch to the row's height, so a row reads as one block;
  pair panels of similar length rather than shrinking the shorter one.
- **Prose is capped at `measure` (80ch)** inside whatever column it sits in, including the page question and
  verdict line.
- **Fold budget at 900px:** the top bar (`<= 64px`), page header + verdict, compact inline metric strip, and
  primary visual or exceptions-first table fit cleanly without scrolling. Charts are `200–280px` high and as
  wide as their span.
- **At 1024px and below** grids stack cleanly without horizontal overflow, preserving L1-first source order.

Alignment: everything is left-aligned. Numbers are right-aligned in tables.

## Elevation & Depth

Flat: depth comes from the background steps and hairline rules. Panels are flat `surface` with a `rule`
border (no gradient). Only popovers and chart readouts float, on `raised` with a soft shadow.

## Shapes

The radius follows the hierarchy: `sm` for inputs and bars, `md` for callouts, verdict bars, popovers, buttons
and nav items, `lg` for panels, and `pill` for chips.

## Components

- **Page.** `ink` background, `text` colour and `body-md` type. The header holds the view title in
  `page-title`, its question in `body-md` `text-2`, and the server-supplied closed-template `verdict-bar`.
- **Top navigation (`top-nav`).** `<= 64px` high, housing the 3 stage tabs (`Overview`, `Themes`,
  `Reference`) with a 2px `primary` active underline and compact URL-persisted filter controls.
- **Bands.** Each band opens with its sub-question in `band-title`, over a 1px `rule`. When at least one panel
  in the band has the same contributing-harness chips as the band as a whole, the chip row sits once under the
  band heading and only panels that differ repeat their own row; otherwise every panel shows its own row.
- **Panel.** A `surface` container with a `rule` border and `lg` radius: title in `panel-title`, a subtitle in
  `caption` `muted` that says how to read it, the contributing harnesses, then the chart or table. Chip
  details (row counts, route start day) live in the panel's info popover, never in a native `title`.
- **Compact metric strip (`figure`).** Inline horizontal strip divided by 1px `rule` hairlines (avoiding
  heavy nested card grids for scalar KPIs): `figure-label`, value in `figure-lg` with tabular figures, and one
  caption line naming the period or `AE-19` baseline comparator.
- **Exceptions first.** A table whose rows are mostly fine shows a one-line summary computed by the server
  and only its exception rows at L1, with the full table behind a "Show all N" disclosure in place. The server
  decides what an exception is; a table with no server rule shows no exception rows, only its summary.
- **Detail pages.** An L3 page lives at `/<view>/<detail>` and keeps its parent's navigation stage, item,
  filters and data. Its breadcrumb is Stage / parent / title, with the parent as a link. It opens on its own
  answer and links back to its parent.
- **Info marker and popover.** An `i` in `primary-soft` in the panel header opens the registry note as a
  `popover` anchored to it, over the content rather than pushing it down. Contributor details and coverage-cell
  details use the same popover, never a native `title` attribute. Opens on hover, focus and tap; closes on
  Escape.
- **Links.** `primary-soft`; the text says the destination. Session IDs are links in `mono`.
- **Navigation.** The active item uses `selection` with a 2px `primary` accent. Icons are monochrome glyphs,
  not emoji.
- **Focus.** A 2px `primary` ring on every focusable element.
- **Filters.** Controls on `raised`, `label` type, sentence-case labels, kept compact (`project_bucket`,
  `bucket_class`, `harness`, range preset, `window_mode`). Custom range inputs open beside the range select.
  Explanations of a filter sit in an `i` popover right after its control, never as text under it.
- **Tables.** Headers in `caption` `muted`, sentence case; cells in `label` `text-2`; numbers right-aligned;
  `rule` row dividers; sticky header. A capped table says "Showing N of M" above it, and its scroll region is
  focusable and named after its panel. Every column with values sorts from its header (`aria-sort`, a ↕ / ▲ /
  ▼ mark): numbers start largest first, text A to Z, a third click restores the server's order, empty cells
  sort last, and the All row keeps its place.
- **Rates.** Every rate shows its sample size as " · n=…" in `muted`. Below the server's minimum sample
  (`minRateN`, 20) the rate itself is `muted` too; it is never hidden.
- **Status and trend chips.** Pill, caption size, token-coloured mark and sentence-case word. Alignment pills
  sit on `raised`.
- **Callout.** Query errors only, on `raised` with a 3px `status-stray-unexplained` left edge.
- **Not-applicable notice** (`NotApplicableNotice` in `dashboard/src/components.tsx`). A dashed `axis` outline
  on `surface`, `muted` text.
- **Charts.** Transparent background, `rule` gridlines, `muted` ticks, `axis` reference lines, `chart-idle-bridge`
  dashed connectors on rate/median series across idle days, calendar bars on volume/spend series, and hover on
  every mark. Daily charts are `200–280px` high, fit the axis to the data, and are one tab stop: arrow keys
  move the day, Escape clears, and a live region reads the day aloud. A chart drops its own legend when the
  panel's harness chips already name the same series.

## Do's and Don'ts

- **Do** cap prose at 80ch, however wide the column.
- **Do** use tabular figures and one formatter per kind for every number.
- **Do** pair every `AE-19` trend chip with its monochrome mark and sentence-case label.
- **Don't** use emoji as status or navigation icons.
- **Don't** use status or trend colours decoratively or without their word.
- **Don't** hard-code colours in pages, components or chart code. Read tokens from the mirror, which follows
  this file.
- **Don't** wrap simple scalar KPIs in oversized decorative card grids when an inline metric strip or table
  fits tighter.
- **Don't** draw solid interpolation lines or fabricated zero drops across idle days on rate/median charts.
- **Don't** set any text below 12px, or in tracked all-caps.
- **Don't** give a non-harness series a harness colour.
