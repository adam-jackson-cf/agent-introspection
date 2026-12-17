---
version: alpha
name: Scientific Lab Notebook
description: >
  The design-token contract and visual standard for the Agent Introspection dashboard,
  following the Scientific Lab Notebook light editorial design system (`dashboard/src/tokens.css`).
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
  chart-idle-bridge: "#516660"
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
  theme-safety: "#b91c1c"
  theme-pipeline: "#516660"
typography:
  display-family: "Iowan Old Style, Palatino Linotype, Book Antiqua, Georgia, serif"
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
  figure-md:
    fontFamily: Geist
    fontSize: 1.125rem
    fontWeight: 600
    lineHeight: 1.15
    fontFeature: '"tnum" 1, "lnum" 1'
  figure-sm:
    fontFamily: Geist
    fontSize: 0.9375rem
    fontWeight: 600
    lineHeight: 1.2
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
    backgroundColor: "{colors.chrome}"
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
    backgroundColor: "{colors.chart-idle-bridge}"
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

# Scientific Lab Notebook

## Philosophy

A light-paper, editorial telemetry interface built for calm, high-density diagnosis. Pale
botanical ground (`ink` `#f6f8f7` with a top `ink-wash` gradient), crisp white-paper
panels (`surface` `#fcfdfc`), hairline `rule` dividers (`#d4dfd9`), and emerald `primary`
(`#16795f`) keep chrome quiet so trends, breaks, and regressions stand out immediately.
Display titles use **Iowan Old Style** (serif) for editorial hierarchy; UI copy and
tabular figures use **Geist**; identifiers and commands use **Geist Mono**.

Token values in the YAML frontmatter above mirror `dashboard/src/tokens.css` (single
source of truth for CSS variables) and `dashboard/src/tokens.ts`.

## Surface, Color & Semantic Rules

- **Ground & surfaces:** `ink` (`#f6f8f7`) / `ink-wash` (`#edf3ef`) for page backdrop,
  `chrome` (`#eff3f0`) for the top bar, `surface` (`#fcfdfc`) for panels and highlight
  strips, `paper` (`#f4f7f5`) for subtle inset strips, `raised` (`#e8efe9`) for popovers
  and filter controls, and `shadow` (`#1726231a`) for floating overlays.
- **Typography contrast:** `text` (`#172623`), `text-2` (`#2d423c`), and `muted`
  (`#516660`, minimum allowed text contrast; >=4.5:1 on light surfaces). Minimum font size
  is `12px` (`caption` / `mono`). All figures use tabular lining numerals (`tnum`, `lnum`).
  Labels and headers use sentence case (no tracked all-caps).
- **Status & coverage states:** Always pair color with a monochrome mark and label, never
  color alone. `STATE_MARK` (`dashboard/src/views/pipeline/coverage-model.ts`) defines
  all 10 coverage states (`healthy`, `no events`, `idle`, `not applicable`, `not emitted`,
  `stray (explained)`, `possible break`, `stray (unexplained)`, `not in use`, `not in use,
rows present`).
- **`AE-19` trend states (`dashboard/src/format.ts`, `dashboard/src/contracts.ts`):**

<!-- prettier-ignore -->
| Server enum            | Label                | Token                        | Hex       | Mark |
| ---------------------- | -------------------- | ---------------------------- | --------- | ---- |
| `improving_resolved`   | Improving (resolved) | `trend-improving-resolved`   | `#15803d` | `✓`  |
| `improving_partial`    | Improving (partial)  | `trend-improving-partial`    | `#15803d` | `↗`  |
| `persistent_flat`      | Persistent (flat)    | `trend-persistent-flat`      | `#516660` | `=`  |
| `worsening_emerging`   | Worsening (emerging) | `trend-worsening-emerging`   | `#dc2626` | `▼`  |
| `episodic_spike`       | Episodic spike       | `trend-episodic-spike`       | `#b45309` | `▲`  |
| `insufficient_history` | Insufficient history | `trend-insufficient-history` | `#516660` | `○`  |

- **Categorical & sequential palettes:**
  - `cat-1`..`cat-11` provide high-contrast categorical colors on `surface` (harnesses use
    fixed registry slots via `HARNESS_COLOR`; theme badges use `--color-theme-*`, including
    `--color-theme-safety: #b91c1c`).
  - `seq-effort-1`..`seq-effort-4` run from light sage (`#9eb0a8`) down to deep emerald
    (`#16795f`) for low -> xhigh reasoning effort, with ochre `effort-mixed` (`#b45309`)
    for multi-effort tasks and neutral `other` (`#6c827b`) for unset/unknown values.
  - Never hard-code hex colors in view/chart code; read CSS tokens via `tokens.ts`.

## Information Architecture & Layout

- **3 top-level stages (`dashboard/src/routes.tsx`):**
  - **Overview:** `Summary` (`/overview`) and `Glossary` (`/glossary`).
  - **Themes (8 views):** `Verification`, `Instruction`, `Tools`, `Models`, `Context`,
    `Friction`, `Cost`, `Safety`.
  - **Health:** `Overview` (`/pipeline`) and `Coverage grid` (`/pipeline/coverage`).
  - **Drill-down:** `Session` (`/session?harness=...&session=...`) preserves the caller's
    filters and return-view link.
- **Centered responsive shell (`dashboard/src/styles.css`):** Top navigation bar (`chrome`
  background, `<= 64px` high) and `.app-shell` centered at `content-max: 1380px`, with a
  `168px` left sidebar when the active stage has sub-views. Zero horizontal overflow at
  `1024px`, `1440px`, and `1920px`. Prose capped at `80ch`.
- **Filter bar (`dashboard/src/App.tsx`, `app-parts.tsx`):** Rendered inside `<main>`
  below `<PageHead>` with quick-range segmented pills (`7d`, `14d`, `30d`, `90d`, `180d`)
  plus a collapsed scope-filter popover (`Range` including `24h` / `All time` / `Custom`,
  `Category`, `Project`, `Harness`, `Window mode`, `Unattributed` toggle). The Safety
  `Hygiene` toggle lives inline inside the Safety view (`dashboard/src/views/safety/index.tsx`).
  All filter state persists in the URL.
- **Progressive disclosure (L1 -> L2 -> L3):** Theme and Health views open with uniform
  `<HighlightsStrip>` headline cards (L1 — identical padding, gap, and figure sizing in
  collapsed and expanded states) above tabbed section lenses (`role="tablist"`, L2) and
  links out to `/session` (L3) or `/pipeline/coverage`. Overview omits the 4-card ticker
  strip and opens directly into comparative tabbed lenses (`Portfolio map`, `By harness`,
  `Failure trends`, `Cost & drag`, `Daily trajectories`).

## Enduring UX & Data-Honesty Invariants

1. **Plain-English direction & polarity:** Headline states and tooltips spell out state,
   direction, and whether higher is better or worse without requiring internal jargon.
2. **Idle-day continuity:** Rate and median daily charts plot markers strictly on active
   days (`den > 0`) and bridge idle days with a `1px` dashed `chart-idle-bridge` connector
   (`stroke-dasharray="3 3"`), never solid interpolation or fabricated zeros. Volume
   series render as calendar bars leaving idle days empty.
3. **Denominator, scope & horizon honesty:** Active task scope (`X / Y tasks` with progress
   meter and hover breakdown, using additive root tasks as the common denominator) is
   consolidated in the FilterBar split trigger (`dashboard/src/filter-scope.tsx`), suppressing
   duplicate per-panel `Scope:` badges whenever the bar scope is active while keeping `[Chart]`
   and `[Data]` info icons in each panel header. Every rate displays its sample size (`n=...`),
   dims rates below minimum sample thresholds rather than hiding them, and discloses snapshot
   (`90d`) vs. rollup (`730d`) horizons and per-harness coverage gaps (`CoverageCaveatStrip`).
4. **Evidence-depth grayscale on quadrants & null-honest radars:** All quadrant scatter
   plots encode historical evidence depth via a neutral grayscale ramp + radius (darker and
   larger dots sit in the foreground; low-history dots render hollow in the periphery) so
   green is never overloaded with non-good meaning. Comparison radars keep semantic
   green/slate/red vertex dots vs. median and leave edges strictly open across missing or
   `Not emitted` spokes rather than imputing zero or median.
5. **Token-first economics:** Dashboard `Cost` and `Models` quantify token volume
   (`input_tokens + output_tokens`), cache mix, and duration/rework drag rather than
   aggregate USD estimates (which misrepresent cached tokens and flat-rate subscriptions).
6. **Contextual explainers without clutter:** Panels expose top-right icon popovers
   (`chart` for "How to read this chart", `data` for "About this data") plus dotted-underline
   `HoverTip` definitions on every text trigger with a hover explanation; never rely on
   native `title` tooltips.
7. **Unclipped charts & reliable inspection:** Never trap charts or tables in fixed-height
   vertical scroll containers. Daily and breakdown charts support hover preview plus
   click-to-pin (`Escape` or re-click to clear), and cross-page drill-down links carry
   typed `?tab=`, `?sub=`, and `?focus=` targets with a brief arrival highlight.
8. **Layer-1 dashboard -> Layer-2 CLI boundary:** The dashboard handles interactive triage
   across telemetry; deeper repo-local code-quality extraction (`TH-08`, AST/git churn,
   W3 Jev actions, multivariate drift) lives in `agent-introspection diagnose`.
