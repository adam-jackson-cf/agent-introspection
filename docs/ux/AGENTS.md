# UI and design work

> **Status note (W5 transition):** `DESIGN.md` (dark Instrument Panel token mirror) and
> `dashboard/src/feature-audit.titles.json` (T1 guarded-title test) remain active. `principles.md`
> (specifically `P6`'s `2560×1440` ultrawide rule) and `rubrics/ux-page.yaml` are scheduled to be
> reconciled with `design-web-ui` in **W5** (4-stage top nav + theme left sidebar, standard `1440`
> desktop, compact density, idle-day continuity; see
> [`docs/analysis/architecture-and-implementation-plan.md`](../analysis/architecture-and-implementation-plan.md)).

Read these standards in order, going only as deep as the task needs:

1. [`principles.md`](principles.md): what a page must do (core, pattern modules, and principles). Always read this.
2. [`DESIGN.md`](DESIGN.md): tokens, palettes, components, and layout. Change token values here first, then mirror them in `dashboard/src/tokens.css` (read in code via `dashboard/src/tokens.ts`), and lint after editing: `npx @google/design.md lint docs/ux/DESIGN.md`.
3. [`dashboard/src/feature-audit.titles.json`](../../dashboard/src/feature-audit.titles.json): guarded panel, figure, and section titles.

Grade a changed page with [`rubrics/ux-page.yaml`](rubrics/ux-page.yaml). If this file ever disagrees with those standards, the standards win: fix this file.

## Guarded titles

A guarded title may move to another page or component, but never disappears on its own. To remove one, agree a decided change with the user first: add it to `decisions` in `dashboard/src/feature-audit.titles.json` as `DCn`, then set the title's `removed` to that ID. `dashboard/src/feature-audit.test.ts` enforces this in T1.
