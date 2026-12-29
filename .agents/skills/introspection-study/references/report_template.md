# Agentic Engineering Operations Review — `<YYYY-MM-DD>`

> **Plain-English Orientation (2–3 lines):** Over the past `<N>` days (`<start>` to `<as-of>`), we observed `<X>` interactive requests across `<Y>` coding sessions spanning `<list of harnesses>`. Here, a **harness** is the runtime wrapper connecting a model to files and tools, and an **agent** is the combined harness plus model. Unless noted, figures below cover attributable governed software engineering work and exclude automated test bots, throwaway sandboxes, and unlinked logs.
>
> **Evidence vs. Perspective:** Each section separates **Observed Evidence** (measured telemetry), **Counter-Evidence & Limits** (confounders or thin samples), and **Author Perspective** (subjective engineering calls or hypotheses).
>
> **Writing & Layout Hygiene:** Lead with unified trends across harnesses before naming a single-harness/effort outlier; pair bold-lead claims directly with 1–3 anchor numbers inline (no duplicate "evidence snapshot" boxes); translate raw schema names (`is_clean_interactive`, `bucket_class`, `TH-01..TH-13`, `abandoned_red_verify`) into plain English and tuck technical definitions into the `<details>` glossary below. Keep **Engineering Workflow** separate from **Telemetry & Pipeline Fixes**, and never treat missing instrumentation or broken hooks as good news.

## Snapshot & Data Health

- **Observation window:** `<start>` – `<as-of>` (`<N>` days; recent shift: last `<14 or 30>` days vs. prior `<42 or 60>` days)
- **Harnesses active:** `<e.g., Claude Code, Antigravity CLI, Oh My Pi, Codex>`
- **Filtered out of default metrics:** `<automated bots, evaluation sandboxes, prose workspaces, unattributed logs>`
- **Active data-health warnings:** `<None — all pipeline & completeness checks passed | Exact caveats from doctor + CLI data_caveats>`

## Headline Takeaways (One Concept Each)

1. **`<Single clear finding>`:** `<1–2 anchor numbers inline>`.
2. **`<Single clear finding>`:** `<1–2 anchor numbers inline>`.
3. **`<Single clear finding>`:** `<1–2 anchor numbers inline>`.

## What's Working

Durable strengths confirmed across multiple governed codebases or sessions (no single-session flukes, no blind-spot artifacts):

- **`<Plain-English strength>`:** `<Concrete metric & direction>` — confirmed across `<codebase A>` and `<codebase B>` _(Limit: `<any caveat>`)_.
- **`<Plain-English strength>`:** `<Concrete metric & direction>` — holds after `--include-unattributed` sensitivity check.

## What Shifted Recently & Where Friction Sits

Focus on high-leverage workflow shifts (compaction, sub-agent fan-out vs. sprawl, verification/testing changes, governance evolution) and separate systemic cross-session friction from concentrated spikes:

- **Recent practice shift — `<Plain-English shift>`:** `<Before → After metric, sample size>` _(Counter-evidence / limit: `<confounder or concurrent change>`)_.
- **Systemic friction — `<Plain-English issue>`:** `<Impact, affected harnesses/codebases, trend across all harnesses or specific outlier>`.
- **Concentrated spike — `<Plain-English issue>`:** `<e.g., 4 sessions in repo X drove 62% of alerts; root cause from diagnose session>`.

## Governed Codebases vs. Other Work

Keep maintained software repositories strictly separate from prose, prototypes, and automated runs:

| Work Slice                        | Requests (Sessions) | Post-Edit Verification | Agent Mistakes | Avg. Cost / Request | Key Takeaway      |
| --------------------------------- | ------------------- | ---------------------- | -------------- | ------------------- | ----------------- |
| **Governed codebase: `<repo-a>`** | `<n (s)>`           | `<pct%>`               | `<pct%>`       | `<$x.xx>`           | `<1-line note>`   |
| **Governed codebase: `<repo-b>`** | `<n (s)>`           | `<pct%>`               | `<pct%>`       | `<$x.xx>`           | `<1-line note>`   |
| **All attributed code work**      | `<n (s)>`           | `<pct%>`               | `<pct%>`       | `<$x.xx>`           | `<1-line note>`   |
| **Prose & docs work**             | `<n (s)>`           | `n/a`                  | `<pct%>`       | `<$x.xx>`           | `<1-line note>`   |
| **Sandbox & automation**          | `<n (s)>`           | `<pct%>`               | `<pct%>`       | `<$x.xx>`           | `<kept separate>` |

## Where the Data Is Blind or Unreliable

Never count missing instrumentation or dropped attribution as good news. List every active blind spot here:

- **Attribution sensitivity flips:** `<None | Theme/drift verdict X flipped under --include-unattributed — treat as attribution leakage, not real change>`
- **Harness attribution drops:** `<None | Harness X had Y% unlinked requests in the last 7 days (Z/N)>`
- **Missing command exit codes:** `<None | Harness X ran N shell commands with 0% recorded exit codes — pass rates unmeasured>`
- **Unscanned or low-sample surfaces:** `<Thin cross-harness overlap, unlabelled turns, or low-n slices>`

## Recommended Next Actions

### Engineering Workflow

1. **`<Concrete guardrail or workflow change>`** — Target: `<codebase / habit>` · Basis: `<Observed Evidence | Author Perspective>`.
2. **`<Concrete guardrail or workflow change>`** — Target: `<codebase / check>` · Basis: `<Observed Evidence | Author Perspective>`.

### Telemetry & Pipeline Fixes

1. **`<Fix broken hook / attribution / exit-code capture>`** — Target: `<harness / relay>` · Unblocks: `<what becomes measurable once fixed>`.
2. **`<Follow-up verification>`** — Rerun `agent-introspection doctor` and `bun .agents/skills/introspection-study/scripts/collect_study.ts --as-of <next-date>` to confirm caveats clear.

<details>
<summary>Metric glossary &amp; technical notes</summary>

- **Harness vs. Agent:** A harness is the runtime wrapper connecting a language model to files, terminal commands, and hooks; an agent is the combined harness plus model.
- **Attributable software work:** Interactive root requests linked to a known code or tooling repository (`is_clean_interactive = 1`, `bucket_class` in `code_generation`), excluding spawned sub-agent rows, automated bots, and evaluation sandboxes.
- **Sensitivity diff:** Compares default attributed-only metrics against a bounded `--include-unattributed` run (retaining structural cleanliness) solely to spot verdicts distorted by dropped attribution.
- **Post-edit verification:** Share of source-editing requests that ran a build, typecheck, linter, or test command after the final file edit.
- **Agent mistakes:** Share of graded follow-up turns attributing a correction specifically to an agent error (separate from local environment or tooling friction).
- **Drift checks:** Control-chart and multivariate behavior checks (`diagnose drift`) comparing the recent window against each agent's own prior baseline.

</details>
